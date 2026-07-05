import { ImapFlow } from "imapflow";
import { createClient } from "@supabase/supabase-js";
import { parseBounceNotice } from "@/lib/deliverability";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
);

interface ReplyMatch {
  outreachId: string;
  artistId: string | null;
  artistName: string;
  fromEmail: string;
  receivedAt: Date;
}

export async function checkForReplies(): Promise<{ matches: ReplyMatch[]; debug: string }> {
  const debugLog: string[] = [];
  const matches: ReplyMatch[] = [];
  const bounces: { outreachId: string; artistId: string | null; email: string }[] = [];

  const gmailAddr = process.env.GMAIL_ADDRESS;
  const gmailPass = process.env.GMAIL_APP_PASSWORD;

  if (!gmailAddr || !gmailPass) {
    return { matches, debug: "Gmail credentials not set" };
  }

  // Get all outreach records that are still "sent"
  const { data: pendingOutreach, error: dbError } = await supabase
    .from("outreach")
    .select("id, artist_id, to_email, subject, artist:artists(name)")
    .eq("status", "sent");

  if (dbError) {
    return { matches, debug: `DB error: ${dbError.message}` };
  }

  if (!pendingOutreach || pendingOutreach.length === 0) {
    return { matches, debug: "No pending outreach with status 'sent'" };
  }

  debugLog.push(`Found ${pendingOutreach.length} pending outreach records`);

  // Get unique recipient emails to search for
  const recipientEmails = [...new Set(pendingOutreach.map((o) => o.to_email.toLowerCase()))];
  debugLog.push(`Searching for replies from: ${recipientEmails.join(", ")}`);

  // Build lookup map
  const outreachByEmail = new Map<string, typeof pendingOutreach>();
  for (const o of pendingOutreach) {
    const email = o.to_email.toLowerCase();
    if (!outreachByEmail.has(email)) outreachByEmail.set(email, []);
    outreachByEmail.get(email)!.push(o);
  }

  const client = new ImapFlow({
    host: "imap.gmail.com",
    port: 993,
    secure: true,
    auth: { user: gmailAddr, pass: gmailPass },
    logger: false,
  });

  try {
    await client.connect();
    debugLog.push("IMAP connected");

    const lock = await client.getMailboxLock("INBOX");
    try {
      // Search for replies from each outreach recipient individually
      for (const recipientEmail of recipientEmails) {
        try {
          const searchResults = await client.search({
            from: recipientEmail,
            since: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000), // last 30 days
          });

          if (!searchResults || (Array.isArray(searchResults) && searchResults.length === 0)) {
            debugLog.push(`No inbox messages from ${recipientEmail}`);
            continue;
          }

          const seqNums = Array.isArray(searchResults) ? searchResults : [searchResults];
          debugLog.push(`Found ${seqNums.length} message(s) from ${recipientEmail}`);

          const matchingOutreach = outreachByEmail.get(recipientEmail);
          if (!matchingOutreach) continue;

          // Fetch subjects of all messages from this sender to match against specific outreach
          const inboxSubjects: { subject: string; date: Date }[] = [];
          for await (const msg of client.fetch(seqNums, { envelope: true })) {
            if (msg.envelope?.subject) {
              inboxSubjects.push({
                subject: msg.envelope.subject.toLowerCase(),
                date: msg.envelope.date || new Date(),
              });
            }
          }

          // Match each outreach individually by subject — only mark the one they actually replied to
          for (const outreach of matchingOutreach) {
            const outreachSubject = outreach.subject.toLowerCase();
            // Check if any inbox message subject contains "re:" + the outreach subject
            const reply = inboxSubjects.find((m) =>
              m.subject.includes("re:") && m.subject.includes(outreachSubject.slice(0, 30))
            );

            if (reply) {
              const artistData = outreach.artist as unknown as { name: string } | null;
              matches.push({
                outreachId: outreach.id,
                artistId: outreach.artist_id,
                artistName: artistData?.name || "Unknown",
                fromEmail: recipientEmail,
                receivedAt: reply.date,
              });
              debugLog.push(`Matched reply for outreach "${outreach.subject}" from ${recipientEmail}`);
            }
          }
        } catch (searchErr) {
          debugLog.push(`Search error for ${recipientEmail}: ${searchErr}`);
        }
      }

      // ── Async bounce (NDR) detection — Gmail accepts-then-bounces, so dead addresses
      //    surface as Mailer-Daemon failure notices. Mark them bounced + suppress (never retry). ──
      try {
        const ndrSeq = await client.search({
          from: "mailer-daemon",
          since: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
        });
        const ndrNums = !ndrSeq ? [] : Array.isArray(ndrSeq) ? ndrSeq : [ndrSeq];
        if (ndrNums.length) {
          debugLog.push(`Scanning ${ndrNums.length} possible bounce notice(s)`);
          for await (const msg of client.fetch(ndrNums, { envelope: true, source: true })) {
            const parsed = parseBounceNotice({
              from: msg.envelope?.from?.map((a) => a.address).join(",") || "",
              subject: msg.envelope?.subject || "",
              text: msg.source ? msg.source.toString() : "",
            });
            if (parsed.isBounce && parsed.failedRecipient) {
              const hit = outreachByEmail.get(parsed.failedRecipient);
              if (hit) {
                for (const o of hit) {
                  bounces.push({ outreachId: o.id, artistId: o.artist_id, email: parsed.failedRecipient });
                }
              }
            }
          }
        }
      } catch (ndrErr) {
        debugLog.push(`NDR scan error: ${ndrErr}`);
      }
    } finally {
      lock.release();
    }

    debugLog.push(`Total matches: ${matches.length}`);

    // Update matched records
    for (const match of matches) {
      await supabase
        .from("outreach")
        .update({ status: "responded", responded_at: match.receivedAt.toISOString() })
        .eq("id", match.outreachId);

      if (match.artistId) {
        await supabase
          .from("artists")
          .update({ status: "responded", updated_at: new Date().toISOString() })
          .eq("id", match.artistId);

        await supabase.from("activity_log").insert({
          artist_id: match.artistId,
          action: "Artist responded to outreach",
          details: `Reply received from ${match.fromEmail}`,
        });
      }
    }

    // Process detected bounces: mark outreach bounced, suppress the address, log it.
    const bouncedEmails = new Set<string>();
    for (const b of bounces) {
      await supabase.from("outreach").update({ status: "bounced" }).eq("id", b.outreachId);
      if (!bouncedEmails.has(b.email)) {
        bouncedEmails.add(b.email);
        await supabase
          .from("suppressions")
          .upsert({ email: b.email, reason: "hard_bounce" }, { onConflict: "email" })
          .then(() => {}, () => {});
        if (b.artistId) {
          await supabase.from("activity_log").insert({
            artist_id: b.artistId,
            action: "Email bounced",
            details: `Bounce notice received for ${b.email} — suppressed (won't retry)`,
          });
        }
      }
    }
    if (bounces.length) debugLog.push(`Marked ${bouncedEmails.size} address(es) bounced + suppressed`);

    return { matches, debug: debugLog.join(" | ") };
  } catch (error) {
    debugLog.push(`IMAP error: ${error}`);
    return { matches, debug: debugLog.join(" | ") };
  } finally {
    await client.logout().catch(() => {});
  }
}
