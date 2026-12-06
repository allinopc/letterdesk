import type { PrismaClient } from "@/generated/prisma/client";
import { createProxy, ProxyLibraryError, proxyIdentity } from "./proxy-library";
import { storeAccountProxy, publicAccountProxy } from "./account-proxy";
import { transaction } from "./send-queue/types";

type ImportResult = { row: number; status: "ready" | "created" | "invalid" | "duplicate" | "failed"; id?: string; name?: string; protocol?: string; host?: string; port?: number; username?: string; hasPassword?: boolean; message: string };
export async function importProxies(db: PrismaClient, userId: string, value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ProxyLibraryError("请求必须为JSON对象");
  const body = value as Record<string, unknown>;
  if (Object.keys(body).some(k => !["rows", "preview"].includes(k)) || !Array.isArray(body.rows) || !body.rows.length || body.rows.length > 1000 || typeof body.preview !== "boolean") throw new ProxyLibraryError("需提供1–1000条代理及明确的预览或导入操作");
  const existing = new Set((await db.proxyEndpoint.findMany({ where: { userId }, select: { identityKey: true } })).map(row => row.identityKey));
  const seen = new Set<string>(), results: ImportResult[] = [];
  for (const [index, candidate] of body.rows.entries()) {
    const row = index + 1;
    try {
      if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) throw new ProxyLibraryError("本行需为代理字段对象");
      const input = candidate as Record<string, unknown>;
      if (Object.keys(input).some(k => !["name", "protocol", "host", "port", "username", "password", "note", "enabled"].includes(k))) throw new ProxyLibraryError("本行包含不支持的字段");
      if (input.name !== undefined && (typeof input.name !== "string" || input.name.length > 200)) throw new ProxyLibraryError("名称格式无效或超过200字符");
      if (input.note !== undefined && (typeof input.note !== "string" || input.note.length > 2000)) throw new ProxyLibraryError("备注格式无效或超过2000字符");
      if (input.enabled !== undefined && typeof input.enabled !== "boolean") throw new ProxyLibraryError("启用状态需为布尔值");
      const config = storeAccountProxy({ protocol: input.protocol, host: input.host, port: input.port, ...(input.username !== undefined ? { username: input.username } : {}), ...(input.password !== undefined ? { password: input.password } : {}) }, userId)!;
      const metadata = publicAccountProxy({ proxyConfig: config })!, identityKey = proxyIdentity(config), name = typeof input.name === "string" && input.name.trim() ? input.name.trim() : `${metadata.host}:${metadata.port}`;
      const safe = { row, name, ...metadata };
      if (existing.has(identityKey) || seen.has(identityKey)) { results.push({ ...safe, status: "duplicate", message: "相同代理已存在或本批次重复，已跳过且不覆盖原密码" }); continue; }
      seen.add(identityKey);
      if (body.preview) { results.push({ ...safe, status: "ready", message: "格式有效，确认后新建；未检测代理" }); continue; }
      try {
        const created = await transaction(db, async tx => {
          await tx.user.update({ where: { id: userId }, data: { id: userId } });
          return createProxy(tx, userId, { ...input, name });
        });
        existing.add(identityKey); results.push({ ...safe, id: created.id, status: "created", message: "已入库，未自动检测或分配邮箱" });
      } catch (error) {
        if ((error as { code?: string }).code === "P2002" || error instanceof ProxyLibraryError && error.status === 409) results.push({ ...safe, status: "duplicate", message: "代理已由其它请求入库，已跳过且不覆盖原密码" });
        else results.push({ ...safe, status: "failed", message: "本行保存失败，请核对代理库后重试；未显示认证内容" });
      }
    } catch { results.push({ row, status: "invalid", message: "本行字段或代理认证格式无效，请核对名称、协议、主机、端口和认证；未显示原始内容" }); }
  }
  const count = (status: ImportResult["status"]) => results.filter(row => row.status === status).length;
  return { total: results.length, valid: count("ready"), created: count("created"), invalid: count("invalid"), duplicate: count("duplicate"), failed: count("failed"), results };
}
export async function readProxyImportBody(request: Request) {
  if (!request.body) throw new ProxyLibraryError("请求体不能为空");
  const reader = request.body.getReader(), chunks: Uint8Array[] = []; let total = 0;
  try {
    while (true) { const { done, value } = await reader.read(); if (done) break; total += value.length; if (total > 1024 * 1024) { await reader.cancel(); throw new ProxyLibraryError("一次导入请求最多1MiB，请拆分", 413); } chunks.push(value); }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } finally { reader.releaseLock(); }
}
