import nodemailer from "nodemailer";
import { escapeHtml } from "./outreach-guards";
import { unsubscribeToken } from "./deliverability";

const BANNER_URL = "https://hkayncdowejgiadehrto.supabase.co/storage/v1/object/public/assets/voyager-banner.png";

interface SendEmailParams {
  to: string;
  subject: string;
  body: string;
}

export async function sendEmail({ to, subject, body }: SendEmailParams) {
  const transporter = nodemailer.createTransport({
    service: "gmail",
    auth: {
      user: process.env.GMAIL_ADDRESS,
      pass: process.env.GMAIL_APP_PASSWORD,
    },
  });

  const fromAddress = process.env.GMAIL_ADDRESS!;
  const senderName = process.env.SENDER_NAME || "Jacob Ribbe";

  // One-click unsubscribe (RFC 8058) — required for Gmail/Yahoo bulk compliance. The One-Click
  // POST header is only valid with a real https endpoint, so we add it ONLY when APP_URL is set
  // (a public deploy URL); otherwise fall back to mailto-only (also valid, RFC 2369).
  const appUrl = (process.env.APP_URL || "").replace(/\/$/, "");
  const headers: Record<string, string> = {};
  let unsubscribeUrl: string | null = null;
  if (appUrl) {
    const tok = unsubscribeToken(to, process.env.UNSUBSCRIBE_SECRET || "dev-secret");
    unsubscribeUrl = `${appUrl}/api/unsubscribe?e=${encodeURIComponent(to)}&t=${tok}`;
    headers["List-Unsubscribe"] = `<${unsubscribeUrl}>, <mailto:${fromAddress}?subject=unsubscribe>`;
    headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
  } else {
    headers["List-Unsubscribe"] = `<mailto:${fromAddress}?subject=unsubscribe>`;
  }

  const info = await transporter.sendMail({
    from: `${senderName} <${fromAddress}>`,
    replyTo: `${senderName} <${fromAddress}>`,
    to,
    subject,
    // Plain text alternative — critical for spam filters
    text: body,
    html: formatEmailHtml(body, {
      showBanner: process.env.EMAIL_SHOW_BANNER === "true",
      unsubscribeUrl,
    }),
    headers,
  });

  // Return delivery info so the caller can detect synchronous rejections (bounces).
  // accepted/rejected are normalized to strings (SMTP transport returns email strings).
  return {
    id: info.messageId,
    accepted: (info.accepted || []).map(String),
    rejected: (info.rejected || []).map(String),
    response: info.response,
  };
}

function formatEmailHtml(
  body: string,
  opts: { showBanner: boolean; unsubscribeUrl: string | null },
): string {
  const signOffPattern = /^(Best|Cheers|Thanks|Warm regards|Regards|All the best),?\s*$/im;
  const match = body.match(signOffPattern);

  let mainBody: string;
  let signature: string;

  if (match && match.index !== undefined) {
    mainBody = body.slice(0, match.index).trimEnd();
    const sigRaw = body.slice(match.index).trim();
    signature = buildSignature(sigRaw);
  } else {
    mainBody = body;
    signature = "";
  }

  // Banner OFF by default: a full-width remote image on a cold first-touch is a marketing/spam
  // fingerprint and wrecks the text-to-image ratio. Enable (EMAIL_SHOW_BANNER=true) only for
  // warm/branded follow-ups where the recipient already engaged.
  const banner = opts.showBanner
    ? `<div style="border-top: 1px solid #e0e0e0; padding-top: 16px; margin-top: 24px;">
        <img src="${BANNER_URL}" alt="Voyager Publishing" style="width: 100%; max-width: 600px; border-radius: 6px;" />
      </div>`
    : "";

  // Subtle functional opt-out (the List-Unsubscribe header is the primary mechanism Gmail surfaces).
  const unsub = opts.unsubscribeUrl
    ? `<div style="margin-top: 22px; font-size: 11px; color: #b0b0b0;">
        Not the right contact? <a href="${opts.unsubscribeUrl}" style="color: #b0b0b0;">Unsubscribe</a>.
      </div>`
    : "";

  return `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 15px; line-height: 1.6; color: #1a1a1a; max-width: 600px;">
      ${escapeHtml(mainBody).replace(/\n/g, "<br/>")}
      ${signature}
      ${banner}
      ${unsub}
    </div>
  `;
}

function buildSignature(sigBlock: string): string {
  const lines = sigBlock.split("\n").map((l) => l.trim()).filter(Boolean);

  const signOff = lines[0] || "Best,";
  const name = lines[1] || "";
  const title = lines[2] || "";
  const contact = lines[3] || "";

  return `
    <div style="margin-top: 28px; padding-top: 20px; border-top: 1px solid #eee;">
      <p style="margin: 0 0 6px 0; color: #555; font-size: 13px; font-style: italic;">${escapeHtml(signOff)}</p>
      <p style="margin: 0 0 2px 0; font-size: 13px; font-style: italic; color: #777;">${escapeHtml(name)}</p>
      ${title ? `<p style="margin: 0 0 2px 0; font-size: 13px; font-style: italic; color: #777;">${escapeHtml(title)}</p>` : ""}
      ${contact ? `<p style="margin: 0; font-size: 13px; font-style: italic; color: #999; letter-spacing: 0.3px;">${escapeHtml(contact)}</p>` : ""}
    </div>
  `;
}
