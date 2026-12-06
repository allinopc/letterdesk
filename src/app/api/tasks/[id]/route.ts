import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import { sendQueue, startTaskSend, stopTaskSend } from "@/lib/sender";
import { persistTaskWorkflow } from "@/lib/task-workflow";
import { validateTaskInput } from "@/lib/send-queue/validation";
import { taskError } from "@/lib/send-queue/http";
import { QueueError } from "@/lib/send-queue/types";

type Context = { params: Promise<{ id: string }> };
export async function GET(_request: NextRequest, { params }: Context) {
  try {
    const user = await requireAuth(), { id } = await params;
    const task = await prisma.task.findFirst({ where: { id, userId: user.id } });
    if (!task) throw new QueueError("任务不存在", 404);
    return NextResponse.json(task);
  } catch (error) { return taskError(error); }
}
export async function PUT(request: NextRequest, { params }: Context) {
  try {
    const user = await requireAuth(), { id } = await params;
    const existing = await prisma.task.findFirst({ where: { id, userId: user.id } });
    if (!existing) throw new QueueError("任务不存在", 404);
    const input: unknown = await request.json();
    await validateTaskInput(prisma, user.id, input, existing);
    const task = await sendQueue.mutate(id, user.id, (tx, current) => persistTaskWorkflow(tx, user.id, input, current));
    return NextResponse.json(task);
  } catch (error) { return taskError(error); }
}
export async function DELETE(_request: NextRequest, { params }: Context) {
  try {
    const user = await requireAuth(), { id } = await params;
    await sendQueue.mutate(id, user.id, (tx) => tx.task.delete({ where: { id, userId: user.id } }));
    return NextResponse.json({ success: true });
  } catch (error) { return taskError(error); }
}
export async function POST(request: NextRequest, { params }: Context) {
  try {
    const user = await requireAuth(), { id } = await params;
    const action = new URL(request.url).searchParams.get("action");
    let task;
    if (action === "start" || action === "resume") {
      const input = request.body ? await request.json() as Record<string, unknown> : {};
      // Attachment checks stay before confirmation to preserve their specific diagnostics.
      task = await startTaskSend(id, user.id, input.previewToken);
    }
    else if (action === "pause" || action === "stop") task = await stopTaskSend(id, user.id, action);
    else if (action === "reset") task = await sendQueue.control(id, user.id, "reset");
    else throw new QueueError("无效操作，仅支持start/resume/pause/stop/reset");
    return NextResponse.json({ success: true, ...task });
  } catch (error) { return taskError(error); }
}
