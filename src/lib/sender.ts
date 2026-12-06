import { prisma } from "./db";
import { sendEmail } from "./mailer";
import { parseStoredAttachments, resolveAttachments, validateAttachmentReferences } from "./attachments";
import { injectTracking, getTrackingBaseUrl } from "./tracking";
import { createSendQueue } from "./send-queue/engine";
import { QueueError } from "./send-queue/types";
import { confirmStoredTask } from "./task-workflow";

export const sendQueue = createSendQueue({
  db: prisma, transport: sendEmail,
  resolveAttachments: (userId, refs) => resolveAttachments(userId, refs),
  track: (html, id) => injectTracking(html, id, getTrackingBaseUrl()),
  log: (event, fields) => console.info(JSON.stringify({ event, ...fields })),
});
export async function startTaskSend(taskId: string, userId: string, previewToken?: unknown) {
  const task = await prisma.task.findFirst({ where: { id: taskId, userId } });
  if (!task) throw new QueueError("任务不存在", 404);
  // Persisted attachment references remain untrusted; transport receives only approved Buffers.
  await validateAttachmentReferences(userId, parseStoredAttachments(task.attachments || "[]"));
  return sendQueue.start(taskId, userId, (tx, current) => confirmStoredTask(tx, current, previewToken));
}
export async function stopTaskSend(taskId: string, userId: string, action: "pause" | "stop" = "stop") {
  return sendQueue.control(taskId, userId, action);
}
const scannerGlobal = globalThis as typeof globalThis & { emailScanner?: ReturnType<typeof setInterval> };
export function startSendScanner() {
  if (process.env.SEND_QUEUE_DISABLED === "1" || scannerGlobal.emailScanner) return;
  const interval = Number(process.env.SEND_QUEUE_TICK_MS || 1000);
  if (!Number.isInteger(interval) || interval < 100 || interval > 60000) throw new Error("SEND_QUEUE_TICK_MS必须为100..60000毫秒");
  let busy = false;
  const scan = async () => {
    if (busy) return;
    busy = true;
    try { await sendQueue.dispatch(); }
    catch { console.error(JSON.stringify({ event: "send_scanner_failed" })); }
    finally { busy = false; }
  };
  scannerGlobal.emailScanner = setInterval(() => { void scan(); }, interval);
  scannerGlobal.emailScanner.unref?.();
  void scan();
}
