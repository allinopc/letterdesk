import { readPublicAccountProxy, type SafeAccountProxy } from "./account-proxy-public";

export const ACCOUNT_USAGE_TIME_ZONE = "Asia/Shanghai" as const;

export function shanghaiDateKey(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: ACCOUNT_USAGE_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function nextShanghaiMidnight(now = new Date()): Date {
  const day = shanghaiDateKey(now);
  return new Date(Date.parse(`${day}T00:00:00.000+08:00`) + 86400000);
}

export function currentAccountUsage(account: { todaySent: number; todaySentDate: string | null }, now = new Date()) {
  const day = shanghaiDateKey(now);
  return { todaySent: account.todaySentDate === day ? account.todaySent : 0, todaySentDate: day, usageTimeZone: ACCOUNT_USAGE_TIME_ZONE, usageResetAt: nextShanghaiMidnight(now).toISOString() };
}

export function publicAccount<T extends { authPass: string; todaySent: number; todaySentDate: string | null; proxyConfig?: string | null; proxyEndpoint?: { name: string; enabled: boolean } | null }>(account: T, now = new Date()): Omit<T, "authPass" | "todaySent" | "todaySentDate" | "sendOwner" | "sendLeaseUntil" | "sendLeaseToken" | "proxyConfig" | "proxyEndpoint"> & ReturnType<typeof currentAccountUsage> & { hasAuthPass: boolean; proxy: SafeAccountProxy | null; proxyName: string | null; proxyEnabled: boolean } {
  const { authPass, ...safe } = account;
  const { todaySent, todaySentDate, usageTimeZone, usageResetAt } = currentAccountUsage(account, now);
  const output = { ...safe, todaySent, todaySentDate, usageTimeZone, usageResetAt, hasAuthPass: Boolean(authPass), proxy: readPublicAccountProxy(account.proxyConfig), proxyName: account.proxyEndpoint?.name ?? null, proxyEnabled: account.proxyEndpoint?.enabled ?? true } as unknown as Omit<T, "authPass" | "todaySent" | "todaySentDate" | "sendOwner" | "sendLeaseUntil" | "sendLeaseToken" | "proxyConfig" | "proxyEndpoint"> & ReturnType<typeof currentAccountUsage> & { hasAuthPass: boolean; proxy: SafeAccountProxy | null; proxyName: string | null; proxyEnabled: boolean };
  for (const key of ["sendOwner", "sendLeaseUntil", "sendLeaseToken", "proxyConfig", "proxyEndpoint"]) Reflect.deleteProperty(output, key);
  return output;
}
