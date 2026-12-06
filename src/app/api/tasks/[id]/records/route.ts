import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import { QueueError } from "@/lib/send-queue/types";
import { taskError } from "@/lib/send-queue/http";
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireAuth(), { id } = await params;
    if (!await prisma.task.count({ where: { id, userId: user.id } })) throw new QueueError("任务不存在", 404);
    const query = new URL(request.url).searchParams, status = query.get("status") || "", search = (query.get("search") || "").trim().slice(0, 200), page = Number(query.get("page") || "1"), pageSize = Number(query.get("pageSize") || "25");
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new QueueError("分页参数无效");
    if (status && !["queued", "sending", "pending", "success", "failed", "unknown"].includes(status)) throw new QueueError("记录状态无效");
    const where = { taskId: id, userId: user.id, ...(status ? { status } : {}), ...(search ? { OR: [{ contactEmail: { contains: search } }, { contactName: { contains: search } }, { errorMessage: { contains: search } }] } : {}) };
    const [total, data] = await prisma.$transaction([prisma.sendRecord.count({ where }), prisma.sendRecord.findMany({ where, orderBy: [{ sentAt: "desc" }, { id: "desc" }], skip: (page - 1) * pageSize, take: pageSize, select: { id: true, contactEmail: true, contactName: true, customer: true, accountEmail: true, status: true, errorMessage: true, deliveryChannel: true, smtpCode: true, smtpResponseCode: true, smtpPhase: true, smtpResponse: true, smtpMessageId: true, sentAt: true, archivedAt: true } })]);
    return NextResponse.json({ data, total, page, pageSize, totalPages: Math.ceil(total / pageSize) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return taskError(error); }
}
