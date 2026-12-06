import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { isValidTrackingSignature } from "@/lib/tracking";

function isAllowedTarget(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      Boolean(url.hostname) &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

// 点击追踪：验证绑定 SendRecord.id + 原始 URL 的签名，记录点击后再跳转。
// 公开端点（收件人点击邮件中的改写链接）。
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const sendRecordId = searchParams.get("t");
  const target = searchParams.get("u");
  const signature = searchParams.get("s");

  // 旧的无签名链接、缺字段和非 http(s) 目标均拒绝，不提供开放重定向兜底。
  if (
    !sendRecordId ||
    !target ||
    !signature ||
    !isAllowedTarget(target) ||
    !isValidTrackingSignature(sendRecordId, target, signature)
  ) {
    return NextResponse.json({ error: "Invalid tracking link" }, { status: 400 });
  }

  let sendRecord;
  try {
    sendRecord = await prisma.sendRecord.findUnique({
      where: { id: sendRecordId },
    });
  } catch {
    return NextResponse.json({ error: "Tracking unavailable" }, { status: 500 });
  }

  if (!sendRecord) {
    return NextResponse.json({ error: "Tracking record not found" }, { status: 404 });
  }

  try {
    await prisma.sendRecord.update({
      where: { id: sendRecordId },
      data: {
        clickCount: { increment: 1 },
        clickedAt: sendRecord.clickedAt ?? new Date(),
        lastClickUrl: target,
      },
    });
  } catch {
    // 不报告成功跳转，避免数据库写入失败却让调用方误以为点击已记录。
    return NextResponse.json({ error: "Tracking unavailable" }, { status: 500 });
  }

  return NextResponse.redirect(target, 302);
}
