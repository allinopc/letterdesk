import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import { ContactSelectionError, getContactSelection, MAX_CONTACT_SELECTION, readContactFilters } from "@/lib/contact-query";

export async function POST(request: NextRequest) {
  try {
    const user = await requireAuth();
    // Bound streamed bodies too: a large current selection must never be an unbounded JSON allocation.
    if (!request.body) return NextResponse.json({ error: "缺少选择条件" }, { status: 400 });
    const reader = request.body.getReader(); const chunks: Uint8Array[] = []; let bytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read(); if (done) break;
        bytes += value.byteLength;
        if (bytes > 8 * 1024 * 1024) { await reader.cancel(); return NextResponse.json({ error: "选择请求超过8MB限制，请缩小范围" }, { status: 413 }); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return NextResponse.json({ error: "选择请求格式错误" }, { status: 400 }); }
    if (!body || typeof body !== "object" || Array.isArray(body) || !body.filters || typeof body.filters !== "object" || Array.isArray(body.filters)) return NextResponse.json({ error: "选择条件格式错误" }, { status: 400 });
    const selectedIds = body.selectedIds;
    if (selectedIds !== undefined && (!Array.isArray(selectedIds) || selectedIds.length > MAX_CONTACT_SELECTION || selectedIds.some((id: unknown) => typeof id !== "string" || id.length > 128))) return NextResponse.json({ error: `选择ID须为不超过${MAX_CONTACT_SELECTION}项的数组` }, { status: 400 });
    return NextResponse.json(await getContactSelection(prisma, user.id, readContactFilters(body.filters), selectedIds));
  } catch (error) {
    if (error instanceof ContactSelectionError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: error instanceof Error && error.message === "Unauthorized" ? "未登录" : "读取匹配选择失败" }, { status: error instanceof Error && error.message === "Unauthorized" ? 401 : 500 });
  }
}
