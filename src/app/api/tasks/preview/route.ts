import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import { readTemplateRequest } from "@/lib/template-input";
import { prepareTaskPreview } from "@/lib/task-preflight";
import { QueueError, transaction } from "@/lib/send-queue/types";
import { taskError } from "@/lib/send-queue/http";

export async function POST(request: Request) {
  try {
    const user = await requireAuth();
    const input = await readTemplateRequest(request);
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new QueueError("请提供任务核对配置");
    const taskId = "taskId" in input ? input.taskId : undefined;
    if (taskId !== undefined && (typeof taskId !== "string" || taskId.length > 200)) throw new QueueError("任务参数无效");
    const response = await transaction(prisma, async tx => {
      const existing = typeof taskId === "string" ? await tx.task.findFirst({ where: { id: taskId, userId: user.id } }) : undefined;
      if (taskId && !existing) throw new QueueError("任务不存在", 404);
      if (existing?.snapshotAt) throw new QueueError("该任务内容已冻结，请在任务记录中核对既有发送结果", 409);
      return (await prepareTaskPreview(tx, user.id, input, existing || undefined)).response;
    });
    return NextResponse.json(response, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return taskError(error); }
}
