import type { Account } from "../../generated/prisma/client";
import type { QueueTask, QueueTx } from "./types";
import { nextShanghaiMidnight, shanghaiDateKey } from "../account-usage";

export function quotaAvailability(account: Account, now: Date) {
  const hour = now.toISOString().slice(0, 13);
  const day = shanghaiDateKey(now);
  const daily = account.todaySentDate === day ? account.todaySent : 0;
  const hourly = account.hourlyWindow === hour ? account.hourlySent : 0;
  const nextDay = nextShanghaiMidnight(now).getTime();
  const nextHour = Date.parse(`${hour}:00:00.000Z`) + 3600000;
  let availableAt = now.getTime();
  if (account.dailyLimit <= 0 || daily >= account.dailyLimit) availableAt = Math.max(availableAt, nextDay);
  if (account.hourlyLimit <= 0 || hourly >= account.hourlyLimit) availableAt = Math.max(availableAt, nextHour);
  if (account.nextAvailableAt) availableAt = Math.max(availableAt, account.nextAvailableAt.getTime());
  if (account.sendOwner && account.sendLeaseUntil) availableAt = Math.max(availableAt, account.sendLeaseUntil.getTime());
  return { day, hour, daily, hourly, availableAt, remaining: Math.min(account.dailyLimit - daily, account.hourlyLimit - hourly) };
}

export async function reserveAccount(tx: QueueTx, task: QueueTask, now: Date, owner: string, leaseUntil: Date) {
  const ids: string[] = JSON.parse(task.accountIds);
  await tx.user.update({ where: { id: task.userId }, data: { id: task.userId } });
  const accounts = await tx.account.findMany({ where: { userId: task.userId, enabled: true, id: { in: ids } } });
  const ordered = ids.map((id) => accounts.find((a) => a.id === id)).filter((a): a is Account => !!a);
  const states = ordered.map((account, index) => ({ account, index, ...quotaAvailability(account, now) }));
  const available = states.filter((s) => s.availableAt <= now.getTime() && s.remaining > 0);
  if (task.strategy === "optimal") available.sort((a, b) => b.remaining - a.remaining || a.index - b.index);
  else if (task.strategy === "weighted") {
    const weight = available.reduce((sum, s) => sum + Math.max(1, s.account.weight), 0);
    let draw = Math.random() * weight;
    const picked = available.findIndex((s) => (draw -= Math.max(1, s.account.weight)) < 0);
    if (picked > 0) available.unshift(...available.splice(picked, 1));
  } else available.sort((a, b) => ((a.index - task.accountCursor + ids.length) % ids.length) - ((b.index - task.accountCursor + ids.length) % ids.length));
  for (const item of available) {
    const { account, day, hour, daily, hourly } = item;
    if (account.proxyId && !await tx.proxyEndpoint.count({ where: { id: account.proxyId, userId: task.userId, enabled: true } })) continue;
    const interval = Math.max(1000, account.sendInterval, task.sendInterval);
    const reserved = await tx.account.updateMany({ where: { id: account.id, userId: task.userId, enabled: true, quotaVersion: account.quotaVersion, email: account.email, host: account.host, port: account.port, secure: account.secure, authUser: account.authUser, authPass: account.authPass, proxyId: account.proxyId ?? null, proxyConfig: account.proxyConfig ?? null, dailyLimit: account.dailyLimit, hourlyLimit: account.hourlyLimit, sendInterval: account.sendInterval,
      OR: [{ sendOwner: null }, { sendLeaseUntil: { lte: now } }] }, data: {
      todaySentDate: day, todaySent: daily + 1, hourlyWindow: hour, hourlySent: hourly + 1,
      quotaVersion: { increment: 1 }, nextAvailableAt: new Date(now.getTime() + interval),
      sendOwner: owner, sendLeaseUntil: leaseUntil,
    } });
    if (reserved.count) {
      await tx.task.update({ where: { id: task.id }, data: { accountCursor: (item.index + 1) % ids.length } });
      // Reservations include failed/unknown attempts. Releasing them could overrun a provider limit after an ambiguous result.
      return { account, interval, nextAt: now };
    }
  }
  const earliest = states.length ? Math.min(...states.map((s) => s.availableAt > now.getTime() ? s.availableAt : now.getTime() + 1000)) : now.getTime() + 60000;
  return { account: null, interval: 1000, nextAt: new Date(earliest) };
}
