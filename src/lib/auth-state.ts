import { createHash, createHmac, randomInt } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { PrismaClient } from "@/generated/prisma/client";

export class AuthStateError extends Error {
  constructor(message: string, public readonly status = 503, public readonly retryAfter?: number) { super(message); }
}
function retryable(error: unknown, seen = new Set<object>()): boolean {
  if (!error || typeof error !== "object" || seen.has(error)) return false;
  seen.add(error);
  const value = error as Record<string, unknown>;
  if ([value.code, value.originalCode].some(code => typeof code === "string" && (/^P(?:1008|2002|2028|2034)$/.test(code) || /^SQLITE_(?:BUSY|LOCKED)/.test(code)))) return true;
  return [value.cause, value.meta, value.driverAdapterError].some(cause => retryable(cause, seen));
}
async function retry<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await work(); }
    catch (error) { if (attempt >= 5 || !retryable(error)) throw error; await delay(randomInt(10, 61)); }
  }
}

// One shared database counter limits every process. Forwarded IP headers are not
// trusted as client identity; the global cap also bounds arbitrary-email attacks.
export async function consumeAuthLimit(db: PrismaClient, action: "login" | "register", identity?: string, now = new Date()) {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) throw new AuthStateError("认证服务暂时不可用，请稍后重试");
  const windowMs = (identity || action === "register") ? 15 * 60 * 1000 : 60 * 1000;
  const maximum = identity ? 10 : action === "register" ? 10 : 120;
  const start = Math.floor(now.getTime() / windowMs) * windowMs, end = start + windowMs;
  const digest = createHmac("sha256", secret).update(`${action}\0${identity ? "identity" : "global"}\0${identity?.toLowerCase() || ""}`).digest("hex");
  const key = `${start}:${digest}`;
  const row = await retry(() => db.authRateLimit.upsert({ where: { key }, create: { key, count: 1, expiresAt: new Date(end) }, update: { count: { increment: 1 } } }));
  if (!identity) {
    // Expired entries contain no still-effective limit or session information.
    await retry(() => db.authRateLimit.deleteMany({ where: { expiresAt: { lt: now } } }));
    await retry(() => db.sessionRevocation.deleteMany({ where: { expiresAt: { lt: now } } }));
  }
  if (row.count > maximum) throw new AuthStateError(action === "register" ? "注册请求过于频繁，请稍后重试" : "登录尝试过于频繁，请稍后重试", 429, Math.max(1, Math.ceil((end - now.getTime()) / 1000)));
}

export function sessionTokenHash(token: string) { return createHash("sha256").update(token).digest("hex"); }
export async function isSessionRevoked(db: PrismaClient, token: string, now = new Date()) {
  const row = await db.sessionRevocation.findUnique({ where: { tokenHash: sessionTokenHash(token) }, select: { expiresAt: true } });
  return !!row && row.expiresAt > now;
}
export async function revokeSession(db: PrismaClient, token: string, userId: string, expiresAt: number, now = new Date()) {
  if (!Number.isFinite(expiresAt) || expiresAt <= now.getTime()) return;
  const tokenHash = sessionTokenHash(token);
  await retry(() => db.$transaction(async tx => {
    // Share the user-row lock with deletion; absent users cannot authenticate anyway.
    const locked = await tx.user.updateMany({ where: { id: userId }, data: { id: userId } });
    if (!locked.count) return;
    await tx.sessionRevocation.upsert({ where: { tokenHash }, create: { tokenHash, userId, expiresAt: new Date(expiresAt) }, update: {} });
  }, { maxWait: 3000, timeout: 5000 }));
}

export function assertAuthOrigin(request: Request) {
  if (request.headers.get("sec-fetch-site") === "cross-site") throw new AuthStateError("此请求来源不受支持，请从登录页面重试", 403);
  const origin = request.headers.get("origin");
  if (!origin) return;
  const requestUrl = new URL(request.url), allowed = new Set([requestUrl.origin]);
  // Next may use its internal hostname in request.url. The HTTP Host header is
  // controlled by the browser's destination, unlike spoofable forwarded headers.
  const host = request.headers.get("host");
  if (host && !/[\s/\\@#?]/.test(host)) {
    try { allowed.add(new URL(`${requestUrl.protocol}//${host}`).origin); } catch { /* Ignore malformed authority. */ }
  }
  try { if (process.env.APP_URL) allowed.add(new URL(process.env.APP_URL).origin); } catch { /* Only actual request origins remain allowed. */ }
  if (!allowed.has(origin)) throw new AuthStateError("此请求来源不受支持，请从登录页面重试", 403);
}
