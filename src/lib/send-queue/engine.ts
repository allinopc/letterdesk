import { randomUUID } from "node:crypto";
import { AttachmentError } from "../attachments";
import { snapshot, refreshCounts } from "./snapshot";
import { reserveAccount, quotaAvailability } from "./quota";
import { QueueError, transaction, runnableStatuses, editableStatuses, type QueueOptions, type Payload, type QueueTask } from "./types";

export function createSendQueue(options: QueueOptions) {
  const { db } = options;
  const clock = options.clock || (() => new Date());
  const leaseMs = options.leaseMs || 22 * 60 * 1000;
  const transportTimeoutMs = options.transportTimeoutMs || 20 * 60 * 1000 + 5000;
  if (leaseMs <= transportTimeoutMs) throw new Error("发送租约必须长于传输超时");
  const log = options.log || (() => {});
  const maxConcurrentTasks = options.maxConcurrentTasks ?? 5;
  if (!Number.isInteger(maxConcurrentTasks) || maxConcurrentTasks < 1 || maxConcurrentTasks > 100) throw new Error("发送任务并发必须为1..100");
  const inFlight = new Map<string, Promise<boolean>>();
  let scanning: Promise<void> | undefined;
  const ownerWhere = (task: QueueTask, owner: string) => ({ id: task.id, userId: task.userId, leaseOwner: owner });

  async function start(taskId: string, userId: string, confirm?: (tx: import("./types").QueueTx, task: QueueTask) => Promise<import("./plan").MailPlan | void>) {
    return transaction(db, async (tx) => {
      // Acquire the same task-row write lock used by edit/delete before reading its configuration.
      await tx.task.updateMany({ where: { id: taskId, userId }, data: { updatedAt: clock() } });
      const task = await tx.task.findFirst({ where: { id: taskId, userId } });
      if (!task) throw new QueueError("任务不存在", 404);
      if (runnableStatuses.includes(task.status)) return task;
      if (["completed", "failed", "needs_review"].includes(task.status)) throw new QueueError("请先安全重置任务；既有成功和未知记录不会重发", 409);
      if (task.leaseOwner) throw new QueueError("任务仍有在途发送，请稍后继续", 409);
      const now = clock();
      const when = task.scheduledAt ? new Date(task.scheduledAt) : now;
      if (!Number.isFinite(when.getTime())) throw new QueueError("定时时间无效");
      const ids: string[] = JSON.parse(task.accountIds);
      if (!ids.length || new Set(ids).size !== ids.length || await tx.account.count({ where: { id: { in: ids }, userId, enabled: true } }) !== ids.length) {
        throw new QueueError("请选择本人已启用的发件账号");
      }
      const changed = await tx.task.updateMany({ where: { id: taskId, userId, leaseOwner: null, status: task.status },
        data: { status: when > now ? "scheduled" : "queued", nextRunAt: when > now ? when : now } });
      if (!changed.count) throw new QueueError("任务状态已改变，请刷新后重试", 409);
      const plan = !task.snapshotAt && confirm ? await confirm(tx, task) : undefined;
      await snapshot(tx, task, now, plan || undefined);
      return (await tx.task.findUnique({ where: { id: taskId } }))!;
    });
  }

  async function control(taskId: string, userId: string, action: "pause" | "stop" | "reset") {
    return transaction(db, async (tx) => {
      const task = await tx.task.findFirst({ where: { id: taskId, userId } });
      if (!task) throw new QueueError("任务不存在", 404);
      if (action === "reset" && (task.leaseOwner || runnableStatuses.includes(task.status))) throw new QueueError("请先暂停并等待在途发送结束", 409);
      if (action !== "reset" && ![...runnableStatuses, "paused", "stopped"].includes(task.status)) throw new QueueError("任务当前状态不能暂停或停止", 409);
      const status = action === "pause" ? "paused" : action === "stop" ? "stopped" : "draft";
      const changed = await tx.task.updateMany({ where: { id: taskId, userId, status: task.status, leaseOwner: task.leaseOwner },
        data: { status, nextRunAt: null, ...(action === "reset" ? { scheduledAt: null } : {}) } });
      if (!changed.count) throw new QueueError("任务状态已改变，请刷新后重试", 409);
      return (await tx.task.findUnique({ where: { id: taskId } }))!;
    });
  }

  async function recover() {
    const now = clock();
    const expired = await db.task.findMany({ where: { leaseOwner: { not: null }, leaseUntil: { lte: now } }, take: 100 });
    for (const task of expired) await transaction(db, async (tx) => {
      // The conditional write serializes recovery with heartbeats and state mutations.
      const changed = await tx.task.updateMany({ where: { id: task.id, status: task.status, leaseOwner: task.leaseOwner, leaseUntil: { lte: now } },
        data: { leaseOwner: null, leaseUntil: null, ...(task.status === "sending" ? { status: "queued", nextRunAt: now } : {}) } });
      if (!changed.count) return;
      await tx.sendRecord.updateMany({ where: { taskId: task.id, userId: task.userId, status: { in: ["sending", "pending"] } },
        data: { status: "unknown", errorMessage: "执行租约过期，SMTP结果未知，需人工核对", deliveryChannel: "smtp", smtpCode: "LEASE_EXPIRED", smtpPhase: "UNKNOWN" } });
      await refreshCounts(tx, task.id, task.userId);
      log("send_lease_recovered", { taskId: task.id });
    });
  }

  async function deliver(task: QueueTask, owner: string, recordId: string, account: NonNullable<Awaited<ReturnType<typeof reserveAccount>>["account"]>, interval: number) {
    let outcome: "success" | "failed" | "unknown" = "unknown";
    let detail = "SMTP结果未知，需人工核对";
    let diagnosis: { channel: string; code: string | null; responseCode: number | null; phase: string | null; response: string | null; messageId: string | null } = { channel: "smtp", code: null, responseCode: null, phase: null, response: null, messageId: null };
    let timedOut = false;
    let dispatched = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const row = await db.sendRecord.findUniqueOrThrow({ where: { id: recordId } });
      const payload: Payload = JSON.parse(row.payload!);
      const attachments = await options.resolveAttachments(task.userId, payload.attachments);
      // A recipient may be blocked after the campaign snapshot was created.
      const blacklist = await db.blacklist.findMany({ where: { userId: task.userId } });
      const email = row.contactEmail.trim().toLowerCase();
      const domain = email.split("@")[1];
      if (blacklist.some((entry) => (entry.type === "email" && entry.value.trim().toLowerCase() === email) ||
          (entry.type === "domain" && entry.value.trim().toLowerCase() === domain))) {
        outcome = "failed";
        detail = "收件人在发送前已加入黑名单，未调用SMTP";
        diagnosis = { channel: "preflight", code: "RECIPIENT_BLACKLISTED", responseCode: null, phase: "PREFLIGHT", response: null, messageId: null };
        return;
      }
      // Pause/stop is persisted before this final dispatch authorization. It cannot recall an already authorized SMTP call.
      const authorized = await db.task.count({ where: { ...ownerWhere(task, owner), status: "sending", leaseUntil: { gt: clock() } } });
      if (!authorized) {
        await db.sendRecord.updateMany({ where: { id: recordId, attemptOwner: owner, status: "sending" }, data: { status: "queued", attemptOwner: null } });
        return;
      }
      // Reservation pins the connection until SMTP dispatch; stale/disabled/lost leases never send.
      const accountAuthorized = await db.account.count({ where: {
        id: account.id, userId: task.userId, enabled: true, sendOwner: owner, sendLeaseUntil: { gt: clock() },
        email: account.email, host: account.host, port: account.port, secure: account.secure,
        authUser: account.authUser, authPass: account.authPass, replyTo: account.replyTo,
        proxyId: account.proxyId ?? null, proxyConfig: account.proxyConfig ?? null,
      } });
      if (!accountAuthorized || (account.proxyId && !await db.proxyEndpoint.count({ where: { id: account.proxyId, userId: task.userId, enabled: true } }))) {
        outcome = "failed";
        detail = "发件账号已停用、连接配置变化或发送租约失效，未调用SMTP";
        diagnosis = { channel: "preflight", code: "ACCOUNT_DISPATCH_INVALID", responseCode: null, phase: "PREFLIGHT", response: null, messageId: null };
        return;
      }
      let html = payload.html + payload.footerHtml;
      if (payload.unsubscribeLink) html += `<br/><p>如不想再收到邮件，请<a href="mailto:${encodeURIComponent(account.email)}?subject=unsubscribe">申请退订</a></p>`;
      const trackedHtml = options.track(html, recordId);
      dispatched = true;
      const result = await Promise.race([
        options.transport(account, row.contactEmail, payload.subject, trackedHtml, payload.text, payload.replyTo, attachments),
        new Promise<never>((_, reject) => { timer = setTimeout(() => { timedOut = true; reject(new Error("transport_timeout")); }, transportTimeoutMs); }),
      ]);
      if (!["success", "failed", "unknown"].includes(result.status) || !result.smtp || result.success !== (result.status === "success") || result.uncertain !== (result.status === "unknown") ||
          (result.status === "success" && (result.smtp.phase !== "DATA" || !result.smtp.responseCode || result.smtp.responseCode < 200 || result.smtp.responseCode >= 300 || !result.smtp.messageId))) {
        throw new Error("transport_result_unconfirmed");
      }
      diagnosis = { channel: result.smtp.phase === "PREFLIGHT" ? "preflight" : "smtp", code: result.smtp.code || null, responseCode: result.smtp.responseCode || null, phase: result.smtp.phase || null, response: result.smtp.response || null, messageId: result.smtp.messageId || null };
      outcome = result.status;
      detail = result.status === "success" ? "" : result.error || (result.status === "unknown" ? "SMTP结果未知，需人工核对" : "SMTP明确拒绝，请根据诊断码排查");
    } catch {
      // Raw exceptions may contain addresses, MIME, or credentials; persist only bounded enums.
      outcome = dispatched ? "unknown" : "failed";
      detail = dispatched ? "发送结果无法确认，需人工核对" : "附件或内容准备失败，尚未调用SMTP";
      diagnosis = { channel: dispatched ? "smtp" : "preflight", code: timedOut ? "TRANSPORT_TIMEOUT" : dispatched ? "TRANSPORT_UNEXPECTED" : "PREFLIGHT_FAILED", responseCode: null, phase: dispatched ? "UNKNOWN" : "PREFLIGHT", response: null, messageId: null };
    } finally {
      if (timer) clearTimeout(timer);
      await transaction(db, async (tx) => {
        await tx.sendRecord.updateMany({ where: { id: recordId, attemptOwner: owner, status: "sending" },
          data: { status: outcome, errorMessage: detail || null, deliveryChannel: diagnosis.channel, smtpCode: diagnosis.code, smtpResponseCode: diagnosis.responseCode, smtpPhase: diagnosis.phase, smtpResponse: diagnosis.response, smtpMessageId: diagnosis.messageId, sentAt: clock() } });
        // Unknown sends retain their account lease, allowing a late SMTP call to settle before account reuse.
        await tx.account.updateMany({ where: { id: account.id, userId: task.userId, sendOwner: owner }, data: {
          ...(outcome !== "unknown" && !timedOut ? { sendOwner: null, sendLeaseUntil: null } : {}),
          nextAvailableAt: new Date(clock().getTime() + interval), quotaVersion: { increment: 1 },
        } });
      });
      log("send_attempt_finished", { taskId: task.id, recordId, outcome });
    }
  }

  async function executeRun(taskId: string) {
    const owner = randomUUID(), now = clock();
    const leaseUntil = new Date(now.getTime() + leaseMs);
    const task = await transaction(db, async (tx) => {
      const claimed = await tx.task.updateMany({ where: { id: taskId, status: { in: ["queued", "scheduled", "quota_waiting"] },
        nextRunAt: { lte: now }, leaseOwner: null }, data: { status: "sending", leaseOwner: owner, leaseUntil } });
      if (!claimed.count) return null;
      const row = await tx.task.findUniqueOrThrow({ where: { id: taskId } });
      await snapshot(tx, row, now);
      return row;
    }).catch(async (error: unknown) => {
      if (error instanceof QueueError || error instanceof AttachmentError || error instanceof SyntaxError) {
        await db.task.updateMany({ where: { id: taskId, status: { in: ["queued", "scheduled", "quota_waiting"] }, leaseOwner: null },
          data: { status: "needs_review", nextRunAt: null } });
        log("send_snapshot_invalid", { taskId });
        return null;
      }
      throw error;
    });
    if (!task) return false;
    const heartbeat = setInterval(() => {
      const until = new Date(clock().getTime() + leaseMs);
      void Promise.all([
        db.task.updateMany({ where: ownerWhere(task, owner), data: { leaseUntil: until } }),
        db.account.updateMany({ where: { userId: task.userId, sendOwner: owner }, data: { sendLeaseUntil: until } }),
      ]).catch(() => log("send_heartbeat_failed", { taskId }));
    }, Math.min(30000, Math.max(1000, Math.floor(leaseMs / 3))));
    heartbeat.unref?.();
    try {
      const batch = await transaction(db, async (tx) => {
        const locked = await tx.task.updateMany({ where: { ...ownerWhere(task, owner), status: "sending", leaseUntil: { gt: clock() } }, data: { leaseUntil: new Date(clock().getTime() + leaseMs) } });
        if (!locked.count) return [];
        const records = await tx.sendRecord.findMany({ where: { taskId, userId: task.userId, status: "queued", dedupeKey: { not: null } }, orderBy: { id: "asc" }, take: Math.min(5, Math.max(1, task.maxThreads)) });
        const reserved = [];
        for (const record of records) {
          const current = await tx.task.findUniqueOrThrow({ where: { id: taskId } });
          const quota = await reserveAccount(tx, current, clock(), owner, new Date(clock().getTime() + leaseMs));
          if (!quota.account) {
            await tx.task.updateMany({ where: { ...ownerWhere(task, owner), status: "sending" }, data: { nextRunAt: quota.nextAt } });
            break;
          }
          await tx.sendRecord.update({ where: { id: record.id }, data: { status: "sending", attemptOwner: owner, accountEmail: quota.account.email } });
          reserved.push({ recordId: record.id, account: quota.account, interval: quota.interval });
        }
        return reserved;
      });
      const deliveries = await Promise.allSettled(batch.map((item) => deliver(task, owner, item.recordId, item.account, item.interval)));
      if (deliveries.some(result => result.status === "rejected")) throw new Error("send_persistence_failed");
      await transaction(db, async (tx) => {
        const locked = await tx.task.updateMany({ where: ownerWhere(task, owner), data: { leaseUntil: new Date(clock().getTime() + leaseMs) } });
        if (!locked.count) return;
        const counts = await refreshCounts(tx, taskId, task.userId);
        const current = await tx.task.findUniqueOrThrow({ where: { id: taskId } });
        let nextRunAt: Date | null = null;
        if (counts.queued) {
          const ids: string[] = JSON.parse(current.accountIds);
          const accounts = await tx.account.findMany({ where: { userId: task.userId, enabled: true, id: { in: ids } } });
          nextRunAt = new Date(accounts.length ? Math.min(...accounts.map((account) => quotaAvailability(account, clock()).availableAt)) : clock().getTime() + 60000);
        }
        const status = counts.queued ? "quota_waiting" : counts.unknown ? "needs_review" : counts.failed ? "failed" : "completed";
        await tx.task.updateMany({ where: { ...ownerWhere(task, owner), status: "sending" }, data: { status, nextRunAt } });
        await tx.task.updateMany({ where: ownerWhere(task, owner), data: { leaseOwner: null, leaseUntil: null } });
      });
    } catch {
      // Leave the lease/records intact on persistence failure. Recovery turns sending into unknown, never queued.
      log("send_worker_failed", { taskId });
    } finally { clearInterval(heartbeat); }
    return true;
  }

  function run(taskId: string): Promise<boolean> {
    const active = inFlight.get(taskId);
    if (active) return active;
    if (inFlight.size >= maxConcurrentTasks) return Promise.resolve(false);
    const work = executeRun(taskId).catch(() => {
      log("send_claim_failed", { taskId });
      return false;
    }).finally(() => { inFlight.delete(taskId); });
    inFlight.set(taskId, work);
    return work;
  }

  function dispatch(): Promise<void> {
    if (scanning) return scanning;
    scanning = (async () => {
      await recover();
      const capacity = maxConcurrentTasks - inFlight.size;
      if (capacity <= 0) return;
      const due = await db.task.findMany({ where: { status: { in: ["queued", "scheduled", "quota_waiting"] }, leaseOwner: null, nextRunAt: { lte: clock() }, ...(inFlight.size ? { id: { notIn: [...inFlight.keys()] } } : {}) }, orderBy: { nextRunAt: "asc" }, take: capacity });
      for (const task of due) void run(task.id);
    })().finally(() => { scanning = undefined; });
    return scanning;
  }

  async function drain() { await Promise.all([...inFlight.values()]); }
  async function tick() {
    await dispatch();
    // Preserve the synchronous test/manual-worker contract; the scanner only awaits dispatch.
    await drain();
  }
  async function mutate(taskId: string, userId: string, work: (tx: import("./types").QueueTx, task: QueueTask) => Promise<unknown>) {
    return transaction(db, async (tx) => {
      const locked = await tx.task.updateMany({ where: { id: taskId, userId, leaseOwner: null, status: { in: editableStatuses } }, data: { updatedAt: clock() } });
      if (!locked.count) throw new QueueError("任务不存在或仍在排队/发送，请先暂停并等待在途发送结束", 409);
      const task = await tx.task.findUniqueOrThrow({ where: { id: taskId } });
      return work(tx, task);
    });
  }
  return { start, control, tick, dispatch, drain, run, recover, mutate };
}
