import { createHash } from "node:crypto";
import type { PrismaClient, Prisma, SendRecord } from "@/generated/prisma/client";
import { QueueError, normalizeEmail, transaction, type Payload } from "./send-queue/types";
import { dedupeKey } from "./send-queue/snapshot";
import { issuePreviewToken, validatePreviewToken } from "./task-preflight";
import { validateAttachmentReferences, parseAttachmentReferences } from "./attachments";
import { createTemplatePreview, escapeTemplateHtml } from "./template-content";
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const claimId = (userId: string, recordId: string) => "taskretry_source_" + digest([userId, recordId]).slice(0, 40);
const requestReceipt = (userId: string, requestId: string) => "taskretry_request_" + digest([userId, requestId]).slice(0, 40);
function readInput(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new QueueError("重发参数必须为对象");
  const body = input as Record<string, unknown>;
  if (Object.keys(body).some(key => !["accountIds", "previewToken", "requestId"].includes(key))) throw new QueueError("重发包含不支持的参数");
  if (!Array.isArray(body.accountIds) || !body.accountIds.length || body.accountIds.length > 100 || body.accountIds.some(id => typeof id !== "string" || !id || id.length > 200) || new Set(body.accountIds).size !== body.accountIds.length) throw new QueueError("请选择1–100个不重复的发件账号");
  return { accountIds: body.accountIds as string[], previewToken: body.previewToken, requestId: body.requestId };
}
function frozenPayload(record: Pick<SendRecord, "payload">): Payload | null {
  try {
    if (!record.payload || record.payload.length > 2 * 1024 * 1024) return null;
    const payload: Payload = JSON.parse(record.payload);
    if (!payload || typeof payload !== "object" || typeof payload.subject !== "string" || !payload.subject.trim() || /[\r\n\x00]/.test(payload.subject) || typeof payload.html !== "string" || typeof payload.text !== "string" || !(payload.html.trim() || payload.text.trim()) || typeof payload.footerHtml !== "string" || typeof payload.unsubscribeLink !== "boolean" || (payload.replyTo !== undefined && typeof payload.replyTo !== "string")) return null;
    parseAttachmentReferences(payload.attachments);
    return payload;
  } catch { return null; }
}
async function prepare(tx: Prisma.TransactionClient | PrismaClient, userId: string, taskId: string, input: unknown, now = new Date()) {
  const body = readInput(input), task = await tx.task.findFirst({ where: { id: taskId, userId } });
  if (!task) throw new QueueError("任务不存在", 404);
  if (task.leaseOwner || ["queued", "sending", "scheduled", "quota_waiting"].includes(task.status)) throw new QueueError("请先暂停并等待原任务在途发送结束后，再核对失败重发", 409);
  const accounts = await tx.account.findMany({ where: { userId, id: { in: body.accountIds }, enabled: true }, orderBy: { id: "asc" } });
  if (accounts.length !== body.accountIds.length) throw new QueueError("所选账号不存在、不属于本人或已停用", 409);
  const proxyIds = [...new Set(accounts.flatMap(account => account.proxyId ? [account.proxyId] : []))];
  if (proxyIds.length && await tx.proxyEndpoint.count({ where: { id: { in: proxyIds }, userId, enabled: true } }) !== proxyIds.length) throw new QueueError("所选账号有关联代理已停用，请先处理", 409);
  const blacklist = await tx.blacklist.findMany({ where: { userId }, select: { type: true, value: true } });
  const blockedEmails = new Set(blacklist.filter(row => row.type === "email").map(row => normalizeEmail(row.value))), blockedDomains = new Set(blacklist.filter(row => row.type === "domain").map(row => normalizeEmail(row.value)));
  const ancestry: string[] = [taskId];
  for (let depth = 0; depth < 20; depth++) {
    const links = await tx.auditLog.findMany({ where: { userId, action: "task_failed_retry_created", detail: { contains: `\"retryTaskId\":\"${ancestry[ancestry.length - 1]}\"` } }, select: { detail: true }, take: 2 });
    let parent: string | undefined;
    for (const link of links) { try { const value = JSON.parse(link.detail || "{}"); if (value.retryTaskId === ancestry[ancestry.length - 1] && typeof value.sourceTaskId === "string" && !ancestry.includes(value.sourceTaskId)) parent = value.sourceTaskId; } catch { /* Ignore unrelated legacy audit entries. */ } }
    if (!parent) break;
    if (depth === 19) throw new QueueError("重发链过长，请人工核对历史发送后重新建立任务", 409);
    ancestry.push(parent);
  }
  const lineageTaskIds = new Set(ancestry), queue = [...ancestry];
  for (let index = 0; index < queue.length; index++) {
    if (queue.length > 100) throw new QueueError("关联重发任务过多，请人工核对后继续", 409);
    const links = await tx.auditLog.findMany({ where: { userId, action: "task_failed_retry_created", detail: { contains: `\"sourceTaskId\":\"${queue[index]}\"` } }, select: { detail: true } });
    for (const link of links) { try { const value = JSON.parse(link.detail || "{}"); if (value.sourceTaskId === queue[index] && typeof value.retryTaskId === "string" && !lineageTaskIds.has(value.retryTaskId)) { lineageTaskIds.add(value.retryTaskId); queue.push(value.retryTaskId); } } catch { /* Ignore invalid legacy audit entries. */ } }
  }
  const failed = await tx.sendRecord.findMany({ where: { taskId, userId, status: "failed" }, orderBy: [{ sentAt: "desc" }, { id: "desc" }], take: 10001 });
  if (failed.length > 10000) throw new QueueError("失败记录超过10000条，请先按名单分批建立新任务");
  const unsafe = await tx.sendRecord.findMany({ where: { taskId: { in: [...lineageTaskIds] }, userId, status: { in: ["success", "unknown", "sending", "pending", "queued"] } }, select: { contactEmail: true } });
  const unsafeEmails = new Set(unsafe.map(row => normalizeEmail(row.contactEmail))), selected = new Set<string>();
  const claimed = new Set<string>();
  for (let offset = 0; offset < failed.length; offset += 200) for (const row of await tx.auditLog.findMany({ where: { userId, id: { in: failed.slice(offset, offset + 200).map(row => claimId(userId, row.id)) } }, select: { id: true } })) claimed.add(row.id);
  const excluded = { unsafe: 0, duplicate: 0, alreadyRetried: 0, blacklisted: 0, missingSnapshot: 0, invalidEmail: 0 };
  const records: { record: SendRecord; payload: Payload }[] = [];
  for (const record of failed) {
    const email = normalizeEmail(record.contactEmail);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { excluded.invalidEmail++; continue; }
    if (unsafeEmails.has(email)) { excluded.unsafe++; continue; }
    if (selected.has(email)) { excluded.duplicate++; continue; }
    selected.add(email);
    if (claimed.has(claimId(userId, record.id))) { excluded.alreadyRetried++; continue; }
    if (blockedEmails.has(email) || blockedDomains.has(email.split("@")[1])) { excluded.blacklisted++; continue; }
    const payload = frozenPayload(record);
    if (!payload) { excluded.missingSnapshot++; continue; }
    records.push({ record, payload });
  }
  const attachmentSets = new Map(records.map(item => [JSON.stringify(item.payload.attachments), item.payload.attachments]));
  for (const refs of attachmentSets.values()) await validateAttachmentReferences(userId, refs);
  const fingerprint = digest({ sourceTaskId: task.id, sourceState: task.status, recipients: records.map(({ record }) => [record.id, record.contactEmail, record.payload, record.variablesSnapshot]), excluded, blacklist: blacklist.map(row => [row.type, row.value]).sort(), accounts: accounts.map(a => [a.id, a.updatedAt, a.quotaVersion, a.enabled, a.email, a.host, a.port, a.secure, a.authUser, digest(a.authPass), a.proxyId, digest(a.proxyConfig), a.dailyLimit, a.hourlyLimit, a.sendInterval, a.weight]) });
  return { task, body, records, fingerprint, response: { sourceTaskId: task.id, sourceName: task.name, failedCount: failed.length, eligibleCount: records.length, excluded, accounts: accounts.map(account => ({ id: account.id, name: account.name, email: account.email })), previewToken: issuePreviewToken(userId, fingerprint, now), samples: records.slice(0, 3).map(({ record, payload }) => ({ email: record.contactEmail, subject: payload.subject, html: createTemplatePreview((payload.html.trim() ? payload.html : `<pre>${escapeTemplateHtml(payload.text)}</pre>`) + payload.footerHtml) })), message: "仅包含明确失败且有原内容快照的收件人；创建草稿不会发送。原记录保留，成功、未知、在途、已重发与黑名单联系人均排除。" } };
}
export async function previewTaskRetry(db: PrismaClient, userId: string, taskId: string, input: unknown) { return (await prepare(db, userId, taskId, input)).response; }
export async function createTaskRetry(db: PrismaClient, userId: string, taskId: string, input: unknown) {
  const body = readInput(input);
  if (typeof body.requestId !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(body.requestId)) throw new QueueError("请提供稳定的重发请求标识");
  const requestId = body.requestId, newTaskId = "retry_" + digest([userId, requestId]).slice(0, 40), receiptId = requestReceipt(userId, requestId), configDigest = digest([taskId, [...body.accountIds].sort()]);
  return transaction(db, async tx => {
    await tx.user.update({ where: { id: userId }, data: { id: userId } });
    const receipt = await tx.auditLog.findUnique({ where: { id: receiptId, userId } });
    if (receipt) {
      let detail; try { detail = JSON.parse(receipt.detail || "{}"); } catch { throw new QueueError("原请求记录无效，请核对任务", 409); }
      if (detail.configDigest !== configDigest) throw new QueueError("同一请求标识不能用于不同的重发配置", 409);
      const existing = await tx.task.findFirst({ where: { id: newTaskId, userId } });
      if (!existing) throw new QueueError("原重发任务已删除，此请求不能重复创建，请核对历史投递", 409);
      return { task: existing, replayed: true };
    }
    const locked = await tx.task.updateMany({ where: { id: taskId, userId, leaseOwner: null, status: { notIn: ["queued", "sending", "scheduled", "quota_waiting"] } }, data: { updatedAt: new Date() } });
    if (!locked.count) throw new QueueError("原任务仍在排队或发送，请先暂停后重试", 409);
    const prepared = await prepare(tx, userId, taskId, body);
    if (!validatePreviewToken(body.previewToken, userId, prepared.fingerprint)) throw new QueueError("失败名单或发件配置已变化，或核对已过期，请重新预检", 409);
    if (!prepared.records.length) throw new QueueError("没有可安全重发的明确失败联系人", 409);
    const now = new Date(), source = prepared.task;
    const task = await tx.task.create({ data: { id: newTaskId, userId, name: `${source.name.slice(0, 170)} · 失败重发`, status: "draft", accountIds: JSON.stringify(body.accountIds), strategy: source.strategy, sendInterval: source.sendInterval, maxThreads: source.maxThreads, footerHtml: source.footerHtml, unsubscribeLink: source.unsubscribeLink, snapshotAt: now, totalCount: prepared.records.length, nextRunAt: null } });
    for (let offset = 0; offset < prepared.records.length; offset += 100) {
      const part = prepared.records.slice(offset, offset + 100);
      await tx.sendRecord.createMany({ data: part.map(({ record }) => ({ id: "retryrecord_" + digest([newTaskId, record.id]).slice(0, 40), userId, taskId: newTaskId, contactEmail: normalizeEmail(record.contactEmail), contactName: record.contactName, customer: record.customer, status: "queued", dedupeKey: dedupeKey(newTaskId, record.contactEmail), payload: record.payload, variablesSnapshot: record.variablesSnapshot })) });
      await tx.auditLog.createMany({ data: part.map(({ record }) => ({ id: claimId(userId, record.id), userId, action: "task_failed_record_retried", detail: JSON.stringify({ sourceTaskId: taskId, sourceRecordId: record.id, retryTaskId: newTaskId }) })) });
    }
    await tx.auditLog.create({ data: { id: receiptId, userId, action: "task_failed_retry_created", detail: JSON.stringify({ sourceTaskId: taskId, retryTaskId: newTaskId, configDigest, recipients: prepared.records.length }) } });
    return { task, replayed: false };
  });
}
