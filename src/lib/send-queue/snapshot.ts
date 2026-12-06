import { createHash } from "node:crypto";
import { parseStoredAttachments, parseAttachmentReferences } from "../attachments";
import { normalizeEmail, type QueueTask, type QueueTx, type Payload, QueueError } from "./types";
import { buildMailPlan, renderPlannedEmail, type MailPlan } from "./plan";
export { candidateRandomIndex } from "./plan";

export function dedupeKey(taskId: string, email: string) {
  return createHash("sha256").update(`${taskId}\0${normalizeEmail(email)}`).digest("hex");
}
export async function snapshot(tx: QueueTx, task: QueueTask, now: Date, confirmedPlan?: MailPlan) {
  if (task.snapshotAt) return;
  const attachments = parseAttachmentReferences(parseStoredAttachments(task.attachments));
  const history = await tx.sendRecord.findMany({ where: { taskId: task.id, userId: task.userId }, orderBy: { id: "asc" } });
  const byEmail = new Map<string, (typeof history)[number]>();
  const rank: Record<string, number> = { success: 5, unknown: 4, sending: 4, pending: 4, failed: 3, queued: 1 };
  for (const item of history) {
    const email = normalizeEmail(item.contactEmail), prior = byEmail.get(email);
    if (!prior || (rank[item.status] || 4) > (rank[prior.status] || 4)) byEmail.set(email, item);
  }
  const plan = confirmedPlan && history.length === 0 ? confirmedPlan : await buildMailPlan(tx, task, byEmail.keys());
  if (plan.summary.invalid) throw new QueueError(`选中联系人存在${plan.summary.invalid}个无效邮箱，请核对后继续`);
  // Historical in-flight sends have no provable delivery outcome. Never automatically retry them.
  await tx.sendRecord.updateMany({ where: { taskId: task.id, userId: task.userId, status: { in: ["pending", "sending"] } },
    data: { status: "unknown", errorMessage: "历史发送结果未知，需人工核对", deliveryChannel: "smtp", smtpCode: "HISTORICAL_OUTCOME_UNKNOWN", smtpPhase: "UNKNOWN" } });
  for (const [email, item] of byEmail) {
    const status = ["success", "failed", "queued"].includes(item.status) ? item.status : "unknown";
    await tx.sendRecord.update({ where: { id: item.id }, data: { dedupeKey: dedupeKey(task.id, email), status } });
  }
  for (const [ordinal, contact] of plan.recipients.entries()) {
    const rendered = renderPlannedEmail(plan, contact, ordinal, task.id);
    const payload: Payload = { subject: rendered.subject, html: rendered.html, text: rendered.text, attachments, footerHtml: task.footerHtml, unsubscribeLink: task.unsubscribeLink };
    await tx.sendRecord.create({ data: { userId: task.userId, taskId: task.id, contactEmail: rendered.email,
      contactName: contact.name, customer: contact.customer, status: "queued", dedupeKey: dedupeKey(task.id, rendered.email),
      payload: JSON.stringify(payload), variablesSnapshot: JSON.stringify(rendered.variables) } });
  }
  await tx.sendRecord.updateMany({ where: { taskId: task.id, userId: task.userId, status: "queued", payload: null },
    data: { status: "unknown", errorMessage: "历史记录缺少内容快照，需人工核对" } });
  await tx.task.update({ where: { id: task.id }, data: { snapshotAt: now } });
  await refreshCounts(tx, task.id, task.userId);
}
export async function refreshCounts(tx: QueueTx, taskId: string, userId: string) {
  const counts = await tx.sendRecord.groupBy({ by: ["status"], where: { taskId, userId, dedupeKey: { not: null } }, _count: true });
  const count = (status: string) => counts.find(c => c.status === status)?._count || 0;
  await tx.task.update({ where: { id: taskId }, data: { totalCount: counts.reduce((sum, c) => sum + c._count, 0), sentCount: count("success"), failCount: count("failed"), unknownCount: count("unknown") } });
  return { queued: count("queued"), unknown: count("unknown"), failed: count("failed") };
}
