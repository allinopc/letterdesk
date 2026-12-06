import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import { enqueueTestMail, readTestMailRequest } from "@/lib/test-mail";
import { QueueError } from "@/lib/send-queue/types";
import { CredentialError } from "@/lib/credentials";
import { ProxyLibraryError } from "@/lib/proxy-library";

export async function POST(request: NextRequest) {
  try {
    const user = await requireAuth();
    const result = await enqueueTestMail(prisma, user.id, await readTestMailRequest(request));
    return NextResponse.json({ accepted: true, ...result, message: result.replayed ? "已返回原测试邮件状态，未重复创建；请在任务及发送记录中核对结果" : "测试邮件已进入受控发送队列，尚不代表SMTP已接受或送达；请在任务及发送记录中核对" }, { status: 202, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof QueueError || error instanceof CredentialError || error instanceof ProxyLibraryError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof Error && error.message === "Unauthorized") return NextResponse.json({ error: "未登录" }, { status: 401 });
    return NextResponse.json({ error: "测试邮件入队未确认，请沿用相同requestId核对后重试" }, { status: 500 });
  }
}
