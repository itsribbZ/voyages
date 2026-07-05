import { NextResponse } from "next/server";
import { checkForReplies } from "@/lib/gmail-replies";

export async function POST() {
  try {
    const { matches, debug } = await checkForReplies();
    return NextResponse.json({
      found: matches.length,
      debug,
      replies: matches.map((m) => ({
        artist: m.artistName,
        from: m.fromEmail,
        receivedAt: m.receivedAt,
      })),
    });
  } catch (error) {
    console.error("Reply check error:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to check replies" },
      { status: 500 }
    );
  }
}
