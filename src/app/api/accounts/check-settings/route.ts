import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import { getAccountCheckPolicy, parseAccountCheckPolicy, updateAccountCheckPolicy } from "@/lib/account-check-policy";

export const runtime = "nodejs";
const MAX_BODY_BYTES = 64 * 1024;

async function readBoundedJson(request: Request): Promise<unknown> {
  if (!request.body) throw new Error("EMPTY");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel();
        throw new Error("TOO_LARGE");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch { throw new Error("INVALID_JSON"); }
}

function fail(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  if (message === "Unauthorized") return NextResponse.json({ error: "未登录" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  if (message === "EMPTY") return NextResponse.json({ error: "请求体不能为空" }, { status: 400, headers: { "Cache-Control": "no-store" } });
  if (message === "TOO_LARGE") return NextResponse.json({ error: "请求体超过64KiB限制" }, { status: 413, headers: { "Cache-Control": "no-store" } });
  if (message === "INVALID_JSON") return NextResponse.json({ error: "请求格式错误" }, { status: 400, headers: { "Cache-Control": "no-store" } });
  return NextResponse.json({ error: "账号检测设置读取失败" }, { status: 500, headers: { "Cache-Control": "no-store" } });
}

export async function GET() {
  try {
    const user = await requireAuth();
    return NextResponse.json(await getAccountCheckPolicy(prisma, user.id), { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return fail(error); }
}

export async function PUT(request: NextRequest) {
  try {
    const user = await requireAuth();
    const parsed = parseAccountCheckPolicy(await readBoundedJson(request));
    if (!parsed) return NextResponse.json({ error: "检测设置格式无效；周期范围为15至1440分钟" }, { status: 400, headers: { "Cache-Control": "no-store" } });
    return NextResponse.json(await updateAccountCheckPolicy(prisma, user.id, parsed), { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return fail(error); }
}
