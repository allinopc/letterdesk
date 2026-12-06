import { createHash } from "node:crypto";
import type { PrismaClient, ProxyEndpoint, Prisma } from "@/generated/prisma/client";
import { CredentialError } from "./credentials";
import { storeAccountProxy, publicAccountProxy, type AccountProxyInput } from "./account-proxy";
import { transaction, type QueueTx } from "./send-queue/types";

export class ProxyLibraryError extends Error { constructor(message: string, public status = 400) { super(message); } }
const fail = (text: string, status = 400): never => { throw new ProxyLibraryError(text, status); };
type ProxyInput = AccountProxyInput & { name?: string; note?: string; enabled?: boolean; version?: number };
export function proxyIdentity(config: string): string {
  const metadata = publicAccountProxy({ proxyConfig: config });
  if (!metadata) return fail("代理配置不能为空");
  return createHash("sha256").update(JSON.stringify([metadata.protocol, metadata.host, metadata.port, metadata.username])).digest("hex");
}
export function proxyPublic(row: ProxyEndpoint, accountCount = 0) {
  const metadata = publicAccountProxy({ proxyConfig: row.config });
  if (!metadata) return fail("已保存的代理配置不可用");
  return { id: row.id, name: row.name, note: row.note, enabled: row.enabled, version: row.version, ...metadata, accountCount, createdAt: row.createdAt, updatedAt: row.updatedAt };
}
function validate(value: unknown, partial = false): ProxyInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) return fail("代理信息必须是JSON对象");
  const input = value as ProxyInput;
  if (Object.keys(input).some(k => !["name", "note", "enabled", "version", "protocol", "host", "port", "username", "password", "clearPassword"].includes(k))) return fail("包含不支持的代理字段");
  if ((!partial || input.name !== undefined) && (typeof input.name !== "string" || !input.name.trim() || input.name.length > 200)) return fail("代理名称为必填，最多200字符");
  if (input.note !== undefined && (typeof input.note !== "string" || input.note.length > 2000)) return fail("备注最多2000字符");
  if (input.enabled !== undefined && typeof input.enabled !== "boolean") return fail("启用状态必须是布尔值");
  if (input.version !== undefined && (!Number.isInteger(input.version) || input.version < 0)) return fail("代理版本无效");
  return input;
}
function configFor(input: ProxyInput, userId: string, previous?: string) {
  const old = previous ? publicAccountProxy({ proxyConfig: previous }) : null;
  const result = storeAccountProxy({ protocol: input.protocol ?? old?.protocol, host: input.host ?? old?.host, port: input.port ?? old?.port, username: input.username ?? old?.username ?? "", ...(input.password !== undefined ? { password: input.password } : {}), ...(input.clearPassword !== undefined ? { clearPassword: input.clearPassword } : {}) }, userId, previous);
  if (!result) return fail("代理配置不能为空");
  return result;
}
export async function listProxies(db: PrismaClient, userId: string) {
  const rows = await db.proxyEndpoint.findMany({ where: { userId }, orderBy: [{ createdAt: "desc" }, { id: "asc" }], include: { _count: { select: { accounts: true } } } });
  return rows.map(row => proxyPublic(row, row._count.accounts));
}
export async function createProxy(tx: QueueTx, userId: string, value: unknown) {
  const input = validate(value), config = configFor(input, userId);
  const identityKey = proxyIdentity(config);
  if (await tx.proxyEndpoint.findUnique({ where: { userId_identityKey: { userId, identityKey } } })) return fail("相同协议、地址、端口和用户名的代理已存在，未覆盖原凭据", 409);
  return tx.proxyEndpoint.create({ data: { userId, name: input.name!.trim(), note: input.note ?? "", enabled: input.enabled ?? true, config, identityKey } });
}
export async function updateProxy(db: PrismaClient, userId: string, id: string, value: unknown) {
  const input = validate(value, true);
  if (input.version === undefined) return fail("请刷新后提交代理版本", 409);
  return transaction(db, async tx => {
    await tx.user.update({ where: { id: userId }, data: { id: userId } });
    const old = await tx.proxyEndpoint.findUnique({ where: { id, userId } });
    if (!old) return fail("代理不存在", 404);
    if (old.version !== input.version) return fail("代理已被修改，请刷新核对后重试", 409);
    const config = configFor(input, userId, old.config), enabled = input.enabled ?? old.enabled;
    const connectionChanged = config !== old.config, disabling = old.enabled && !enabled;
    const count = await tx.account.count({ where: { userId, proxyId: id } });
    if (connectionChanged || disabling) {
      const accounts = await tx.account.findMany({ where: { userId, proxyId: id }, select: { id: true } });
      // Acquire account-row locks before the lease check, the same order used by reservation after its user lock.
      if (accounts.length) await tx.account.updateMany({ where: { userId, id: { in: accounts.map(account => account.id) } }, data: { proxyId: id } });
      if (await tx.account.count({ where: { userId, proxyId: id, sendOwner: { not: null }, sendLeaseUntil: { gt: new Date() } } })) return fail("关联邮箱有在途发送，请等待结束后修改代理", 409);
    }
    const changed = await tx.proxyEndpoint.updateMany({ where: { id, userId, version: input.version }, data: { ...(input.name !== undefined ? { name: input.name.trim() } : {}), ...(input.note !== undefined ? { note: input.note } : {}), enabled, config, identityKey: proxyIdentity(config) === proxyIdentity(old.config) ? old.identityKey : proxyIdentity(config), version: { increment: 1 } } });
    if (!changed.count) return fail("代理状态已变化，请刷新", 409);
    if (connectionChanged || disabling) await tx.account.updateMany({ where: { userId, proxyId: id }, data: { ...(connectionChanged ? { proxyConfig: config } : {}), ...(disabling ? { enabled: false } : {}) } });
    return proxyPublic((await tx.proxyEndpoint.findUniqueOrThrow({ where: { id } })), count);
  });
}
export async function deleteProxy(db: PrismaClient, userId: string, id: string, version: number) {
  if (!Number.isInteger(version) || version < 0) return fail("请刷新后提交代理版本", 409);
  return transaction(db, async tx => {
    await tx.user.update({ where: { id: userId }, data: { id: userId } });
    const row = await tx.proxyEndpoint.findUnique({ where: { id, userId } });
    if (!row) return fail("代理不存在", 404);
    if (row.version !== version) return fail("代理已被修改，请刷新核对", 409);
    if (await tx.account.count({ where: { userId, proxyId: id } })) return fail("代理仍有关联邮箱，请先在发件账号中明确解绑或改绑后再删除", 409);
    await tx.proxyEndpoint.delete({ where: { id, userId, version } });
    return { success: true };
  });
}
export async function proxyBinding(tx: QueueTx, userId: string, proxyId: string | null) {
  if (proxyId === null) return { proxyId: null, proxyConfig: null };
  const row = await tx.proxyEndpoint.findUnique({ where: { id: proxyId, userId } });
  if (!row) return fail("所选代理不存在或无权使用", 404);
  if (!row.enabled) return fail("所选代理已停用，请启用代理后再绑定", 409);
  return { proxyId: row.id, proxyConfig: row.config };
}
export async function assertAccountProxyEnabled(tx: QueueTx, userId: string, proxyId?: string | null) {
  if (proxyId) {
    const row = await tx.proxyEndpoint.findUnique({ where: { id: proxyId, userId } });
    if (!row || !row.enabled) return fail("关联代理不可用或已停用，不能启用该邮箱账号", 409);
  }
}
export async function migrateInlineProxies(db: PrismaClient) {
  const rows = await db.account.findMany({ where: { proxyId: null, proxyConfig: { not: null } }, select: { id: true, userId: true, proxyConfig: true } });
  let migrated = 0;
  for (const row of rows) {
    if (!row.proxyConfig) continue;
    const legacyConfig = row.proxyConfig;
    await transaction(db, async tx => {
      await tx.user.update({ where: { id: row.userId }, data: { id: row.userId } });
      const current = await tx.account.findUnique({ where: { id: row.id, userId: row.userId } });
      if (!current || current.proxyId || current.proxyConfig !== row.proxyConfig) return;
      if (current.sendOwner && current.sendLeaseUntil && current.sendLeaseUntil > new Date()) return fail("代理入库迁移遇到在途发送，请先暂停并等待", 409);
      const metadata = publicAccountProxy({ proxyConfig: legacyConfig });
      if (!metadata) return;
      const identity = proxyIdentity(legacyConfig), existing = await tx.proxyEndpoint.findUnique({ where: { userId_identityKey: { userId: row.userId, identityKey: identity } } });
      // Keep distinct stored credentials rather than merging different legacy proxy secrets.
      const key = existing && existing.config !== legacyConfig ? identity + ":" + createHash("sha256").update(legacyConfig).digest("hex") : identity;
      let endpoint = await tx.proxyEndpoint.findUnique({ where: { userId_identityKey: { userId: row.userId, identityKey: key } } });
      if (!endpoint) endpoint = await tx.proxyEndpoint.create({ data: { userId: row.userId, identityKey: key, config: row.proxyConfig!, name: `原账号代理 ${metadata.host}:${metadata.port}`, note: "由原有邮箱代理配置入库，保留原认证信息", enabled: true } });
      const changed = await tx.account.updateMany({ where: { id: row.id, userId: row.userId, proxyId: null, proxyConfig: row.proxyConfig }, data: { proxyId: endpoint.id, updatedAt: current.updatedAt } });
      migrated += changed.count;
    });
  }
  return { migrated };
}
export function proxyHttpError(error: unknown) {
  if (error instanceof ProxyLibraryError || error instanceof CredentialError) return { error: error.message, status: error.status };
  const code = (error as Prisma.PrismaClientKnownRequestError)?.code;
  if (["P2002", "P2003", "P2025"].includes(code)) return { error: "代理重复、仍被引用或状态已变化，请刷新核对后重试", status: 409 };
  if (error instanceof SyntaxError) return { error: "请求格式错误", status: 400 };
  if ((error as Error)?.message === "Unauthorized") return { error: "未登录", status: 401 };
  return { error: "代理操作未完成，请刷新核对后重试", status: 500 };
}
