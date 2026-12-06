import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import { updateBulkAccountSettings } from "@/lib/account-bulk-settings";
import { readTestMailRequest } from "@/lib/test-mail";
import { QueueError } from "@/lib/send-queue/types";
import { CredentialError } from "@/lib/credentials";
export async function POST(request: Request) {
  try {
    const user = await requireAuth();
    return NextResponse.json(await updateBulkAccountSettings(prisma, user.id, await readTestMailRequest(request)), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof CredentialError || error instanceof QueueError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof Error && error.message === "Unauthorized") return NextResponse.json({ error: "未登录" }, { status: 401 });
    return NextResponse.json({ error: "批量参数修改未完成，请刷新核对后再重试" }, { status: 500 });
  }
}
