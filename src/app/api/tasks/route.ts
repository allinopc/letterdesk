import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import { persistTaskWorkflow } from "@/lib/task-workflow";
import { validateTaskInput } from "@/lib/send-queue/validation";
import { transaction } from "@/lib/send-queue/types";
import { taskError } from "@/lib/send-queue/http";
import { QueueError } from "@/lib/send-queue/types";

export async function GET(request: NextRequest) {
  try {
    const user = await requireAuth();
    const params = new URL(request.url).searchParams;
    const page = Number(params.get("page") || 1), limit = Number(params.get("limit") || 100);
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(limit) || limit < 1 || limit > 100) throw new QueueError("分页参数无效");
    const search = (params.get("search") || "").trim().slice(0, 200), status = params.get("status") || "";
    if (status && !["draft", "ready", "pending", "queued", "sending", "scheduled", "quota_waiting", "paused", "stopped", "completed", "failed", "needs_review"].includes(status)) throw new QueueError("任务状态无效");
    const where = { userId: user.id, ...(search ? { name: { contains: search } } : {}), ...(status ? { status } : {}) };
    if (params.get("paged") === "true") {
      const [tasks, total] = await prisma.$transaction([prisma.task.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * limit, take: limit }), prisma.task.count({ where })]);
      return NextResponse.json({ data: tasks, total, page, pageSize: limit, totalPages: Math.ceil(total / limit) }, { headers: { "Cache-Control": "no-store" } });
    }
    const tasks = await prisma.task.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * limit, take: limit });
    return NextResponse.json(tasks, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return taskError(error); }
}
export async function POST(request: NextRequest) {
  try {
    const user = await requireAuth();
    const input: unknown = await request.json();
    await validateTaskInput(prisma, user.id, input);
    const task = await transaction(prisma, tx => persistTaskWorkflow(tx, user.id, input));
    return NextResponse.json(task, { status: 201 });
  } catch (error) { return taskError(error); }
}
