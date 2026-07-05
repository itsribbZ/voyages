import { NextResponse } from "next/server";

export async function GET() {
  const configured = !!(process.env.GMAIL_ADDRESS && process.env.GMAIL_APP_PASSWORD);
  return NextResponse.json({
    configured,
    email: configured ? process.env.GMAIL_ADDRESS : null,
  });
}
