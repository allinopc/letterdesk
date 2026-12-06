import { createHash } from "node:crypto";
import { validateTaskInput } from "./send-queue/validation";
import { snapshot } from "./send-queue/snapshot";
import { assertTaskConfirmation, prepareTaskPreview, taskIntent } from "./task-preflight";
import { QueueError, type QueueTask, type QueueTx } from "./send-queue/types";

export async function persistTaskWorkflow(tx: QueueTx, userId: string, input: unknown, existing?: QueueTask, now = new Date()) {
  const intent = taskIntent(input);
  const rawKey = input && typeof input === "object" && "requestId" in input ? input.requestId : undefined;
  if (rawKey !== undefined && (typeof rawKey !== "string" || !/^[a-zA-Z0-9-]{16,100}$/.test(rawKey))) throw new QueueError("请求标识无效，请重新打开任务编辑器");
  const stableId = !existing && typeof rawKey === "string" ? "task_" + createHash("sha256").update(userId + "\0" + rawKey).digest("hex").slice(0, 40) : undefined;
  if (stableId) {
    await tx.user.update({ where: { id: userId }, data: { id: userId } });
    const prior = await tx.task.findFirst({ where: { id: stableId, userId } });
    if (prior) {
      const incoming = await validateTaskInput(tx, userId, input);
      const same = Object.entries(incoming).every(([key, value]) => prior[key as keyof QueueTask] === value);
      if (!same || (intent === "draft" ? prior.status !== "draft" : !prior.snapshotAt)) throw new QueueError("该提交已保存为任务，请刷新任务列表核对后编辑；不同内容不能复用同一提交", 409);
      return prior;
    }
  }
  if (existing?.snapshotAt) throw new QueueError("任务已有发送快照，请创建新任务以修改内容或收件人", 409);
  if (intent === "draft") {
    const data = await validateTaskInput(tx, userId, input, existing);
    return existing ? tx.task.update({ where: { id: existing.id, userId }, data: { ...data, status: "draft", nextRunAt: null } }) : tx.task.create({ data: { ...data, ...(stableId ? { id: stableId } : {}), userId, status: "draft", nextRunAt: null } });
  }
  const prepared = await prepareTaskPreview(tx, userId, input, existing, now);
  assertTaskConfirmation(prepared, input, userId, now);
  const status = intent === "schedule" ? "scheduled" : "queued";
  const nextRunAt = intent === "schedule" ? new Date(prepared.data.scheduledAt!) : now;
  const task = existing ? await tx.task.update({ where: { id: existing.id, userId }, data: { ...prepared.data, status, nextRunAt } }) : await tx.task.create({ data: { ...prepared.data, ...(stableId ? { id: stableId } : {}), userId, status, nextRunAt } });
  await snapshot(tx, task, now, prepared.plan);
  return tx.task.findUniqueOrThrow({ where: { id: task.id } });
}
export async function confirmStoredTask(tx: QueueTx, task: QueueTask, previewToken: unknown) {
  const input = { ...task, accountIds: JSON.parse(task.accountIds), tagFilter: JSON.parse(task.tagFilter || "[]"), attachments: JSON.parse(task.attachments), intent: task.scheduledAt ? "schedule" : "start", previewToken };
  const prepared = await prepareTaskPreview(tx, task.userId, input, task);
  assertTaskConfirmation(prepared, input, task.userId);
  return prepared.plan;
}
