import { NextRequest, NextResponse } from "next/server";
import { sendEmail } from "@/lib/email";

/**
 * Mail-tester harness. POST { address } where address is a one-time inbox from
 * https://www.mail-tester.com — sends a representative email, then view the score there
 * (aim 9-10/10; confirm SPF, DKIM, DMARC all PASS). Bypasses the suppression/cap gates
 * intentionally because it targets a disposable test inbox, not a prospect.
 */
export async function POST(req: NextRequest) {
  const { address } = await req.json();
  if (!address || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address)) {
    return NextResponse.json(
      { error: "Provide a test address from mail-tester.com (visit the site to get a one-time address)" },
      { status: 400 },
    );
  }
  try {
    await sendEmail({
      to: address,
      subject: "Voyager deliverability check",
      body: `Hi there,

This is a deliverability test from the Voyager outreach tool — it verifies SPF, DKIM, DMARC alignment and content scoring against a real inbox.

Best,
Jacob Ribbe
A&R / Artist Scout | Voyager Publishing`,
    });
    return NextResponse.json({
      success: true,
      next: "Open mail-tester.com to view the score. Target 9-10/10 and confirm SPF + DKIM + DMARC all PASS before any real volume.",
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Test send failed" }, { status: 500 });
  }
}
