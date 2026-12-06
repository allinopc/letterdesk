import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAdmin } from "@/lib/auth";

export async function GET(request: NextRequest) {
  try {
    await requireAdmin();
    const { searchParams } = new URL(request.url);
    const status = searchParams.get("status");
    const rawPage = searchParams.get("page") ?? "1";
    const rawPageSize = searchParams.get("pageSize") ?? "20";
    if (!/^\d+$/.test(rawPage) || !/^\d+$/.test(rawPageSize)) return NextResponse.json({ error: "分页参数无效" }, { status: 400 });
    const page = Number(rawPage), pageSize = Number(rawPageSize);
    if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) return NextResponse.json({ error: "分页范围无效" }, { status: 400 });
    if (status && !["queued", "sending", "sent", "failed", "unknown"].includes(status)) return NextResponse.json({ error: "发送状态无效" }, { status: 400 });

    const where: Record<string, unknown> = {};
    if (status) where.status = status;

    const [records, total] = await Promise.all([
      prisma.sendRecord.findMany({
        where,
        orderBy: [{ sentAt: "desc" }, { id: "desc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: { id: true, userId: true, taskId: true, contactEmail: true, contactName: true, customer: true,
          accountEmail: true, status: true, sentAt: true, errorMessage: true, smtpCode: true,
          smtpResponseCode: true, smtpPhase: true, smtpResponse: true, smtpMessageId: true, deliveryChannel: true,
          user: { select: { email: true, name: true } }, task: { select: { name: true } } },
      }),
      prisma.sendRecord.count({ where }),
    ]);

    return NextResponse.json({
      data: records,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    });
  } catch (error) {
    const err = error as Error;
    if (err?.message === "Unauthorized") {
      return NextResponse.json({ error: "未登录" }, { status: 401 });
    }
    if (err?.message === "Forbidden") {
      return NextResponse.json({ error: "无权限" }, { status: 403 });
    }
    return NextResponse.json({ error: "获取发送记录失败" }, { status: 500 });
  }
}
