import { NextResponse } from "next/server";

// Keep a side-effect-free retirement response for old clients and bookmarks.
export async function POST() {
  return NextResponse.json({ error: "AI介绍信功能已移除" }, { status: 410, headers: { "Cache-Control": "no-store" } });
}
