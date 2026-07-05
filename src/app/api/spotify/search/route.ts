import { NextRequest, NextResponse } from "next/server";
import { searchArtist } from "@/lib/spotify";

export async function POST(req: NextRequest) {
  const { name } = await req.json();

  if (!name) {
    return NextResponse.json({ error: "name is required" }, { status: 400 });
  }

  try {
    const results = await searchArtist(name);
    return NextResponse.json({ artists: results });
  } catch (error) {
    console.error("Spotify search error:", error);
    return NextResponse.json({ error: "Spotify search failed" }, { status: 500 });
  }
}
