import type { PrismaClient, Prisma } from "@/generated/prisma/client";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { ContactInputError, parseContactInput } from "./contact-input";
import { ContactVariablesError } from "./contact-variables";

export const CONTACT_IMPORT_MAX_ROWS = 10000;
export const CONTACT_IMPORT_BODY_BYTES = 16 * 1024 * 1024;
export const CONTACT_IMPORT_CHUNK_ROWS = 200;
export type ImportRowResult = { row: number; email: string; status: "new" | "update" | "unchanged" | "invalid" | "failed" | "created" | "updated" | "unknown"; message: string };
type Parsed = ReturnType<typeof parseContactInput>;
type Values = { id: string; email: string; groupId: string | null; name: string | null; customer: string | null; tags: string; variables: string };
type Row = { row: number; email: string; data?: Parsed; error?: string };
const select = { id: true, email: true, groupId: true, name: true, customer: true, tags: true, variables: true } as const;
const identity = (email: string, groupId: string | null) => JSON.stringify([email, groupId]);
const safeError = (error: unknown) => error instanceof ContactInputError || error instanceof ContactVariablesError ? error.message : "本批未确认写入成功，请刷新核对后重试";
function parseRows(input: unknown, strictVariables = false): Row[] {
  if (!Array.isArray(input) || !input.length || input.length > CONTACT_IMPORT_MAX_ROWS) throw new ContactInputError("导入需为非空列表，每批最多10000行");
  // Preserve all-or-nothing rejection of malformed variable objects before writing.
  if (strictVariables) for (const [index, item] of input.entries()) if (item && typeof item === "object" && Object.hasOwn(item, "variables")) {
    try { parseContactInput({ variables: item.variables }); } catch (error) { if (error instanceof ContactVariablesError) throw new ContactInputError(`第${index + 1}行：${error.message}`); throw error; }
  }
  return input.map((item, index) => { try { const data = parseContactInput(item, true); return { row: index + 1, email: data.email!, data }; } catch (error) { return { row: index + 1, email: typeof item?.email === "string" ? item.email.slice(0, 320) : "", error: safeError(error) }; } });
}
export async function readContactImportBody(request: Request): Promise<unknown> {
  const length = request.headers.get("content-length");
  if (length && Number(length) > CONTACT_IMPORT_BODY_BYTES) throw new ContactInputError("导入数据超过16MiB，请拆分文件", 413);
  if (!request.body) throw new ContactInputError("未提供导入数据");
  const reader = request.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
  try { for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.byteLength; if (size > CONTACT_IMPORT_BODY_BYTES) { await reader.cancel(); throw new ContactInputError("导入数据超过16MiB，请拆分文件", 413); } chunks.push(value); } } finally { reader.releaseLock(); }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); } catch { throw new ContactInputError("导入JSON格式无效"); }
}
function conflict(error: unknown, seen = new Set<object>()): boolean {
  if (!error || typeof error !== "object" || seen.has(error)) return false; seen.add(error);
  const item = error as Record<string, unknown>;
  return [item.code, item.originalCode].some(code => typeof code === "string" && /^(P1008|P2034|SQLITE_BUSY.*|SQLITE_LOCKED.*|40001|40P01)$/.test(code)) || [item.cause, item.meta, item.driverAdapterError].some(value => conflict(value, seen));
}
async function inTransaction<T>(db: PrismaClient, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  const end = Date.now() + 15000;
  for (let attempt = 0; ; attempt++) {
    try { return await db.$transaction(work, { maxWait: 5000, timeout: 10000 }); }
    catch (error) { if (!conflict(error) || attempt >= 8 || Date.now() >= end) throw error; await delay(15 + attempt * 15); }
  }
}
async function lookup(db: PrismaClient | Prisma.TransactionClient, userId: string, rows: Row[]) {
  const groupIds = [...new Set(rows.flatMap(row => row.data?.groupId ? [row.data.groupId] : []))], groups = new Set<string>();
  for (let offset = 0; offset < groupIds.length; offset += CONTACT_IMPORT_CHUNK_ROWS) for (const group of await db.contactGroup.findMany({ where: { userId, id: { in: groupIds.slice(offset, offset + CONTACT_IMPORT_CHUNK_ROWS) } }, select: { id: true } })) groups.add(group.id);
  const byGroup = new Map<string | null, Set<string>>();
  for (const row of rows) if (row.data) { const groupId = row.data.groupId ?? null; if (groupId && !groups.has(groupId)) continue; const emails = byGroup.get(groupId) ?? new Set<string>(); emails.add(row.email); byGroup.set(groupId, emails); }
  const existing = new Map<string, Values>();
  for (const [groupId, emailSet] of byGroup) {
    const emails = [...emailSet];
    for (let offset = 0; offset < emails.length; offset += CONTACT_IMPORT_CHUNK_ROWS) {
      const contacts = await db.contact.findMany({ where: { userId, groupId, email: { in: emails.slice(offset, offset + CONTACT_IMPORT_CHUNK_ROWS) } }, select, orderBy: { id: "asc" } });
      for (const contact of contacts) { const key = identity(contact.email, groupId); if (!existing.has(key)) existing.set(key, contact); }
    }
  }
  return { groups, existing };
}
function planRows(rows: Row[], state: Awaited<ReturnType<typeof lookup>>) {
  const results: ImportRowResult[] = [], creates = new Map<string, Values>(), updates = new Map<string, Partial<Values>>();
  for (const row of rows) {
    if (!row.data || row.error) { results.push({ row: row.row, email: row.email, status: "invalid", message: row.error || "本行格式无效" }); continue; }
    const groupId = row.data.groupId ?? null;
    if (groupId && !state.groups.has(groupId)) { results.push({ row: row.row, email: row.email, status: "invalid", message: "分组不存在或不属于当前账号，请重新选择" }); continue; }
    const key = identity(row.email, groupId), existing = state.existing.get(key);
    const supplied = Object.fromEntries(Object.entries(row.data).filter(([field]) => !["email", "groupId"].includes(field))) as Partial<Values>;
    if (!existing) {
      const created: Values = { id: randomUUID(), email: row.email, groupId, name: null, customer: null, tags: "[]", variables: "{}", ...supplied };
      creates.set(key, created); state.existing.set(key, created);
      results.push({ row: row.row, email: row.email, status: "new", message: "新增联系人" });
    } else {
      const changes = Object.fromEntries(Object.entries(supplied).filter(([field, value]) => existing[field as keyof Values] !== value)) as Partial<Values>;
      const changed = Object.keys(changes).length > 0;
      if (changed) { const next = { ...existing, ...changes }; state.existing.set(key, next); if (creates.has(key)) creates.set(key, next); else updates.set(existing.id, { ...updates.get(existing.id), ...changes }); }
      results.push({ row: row.row, email: row.email, status: changed ? "update" : "unchanged", message: changed ? "更新同邮箱同分组联系人的已提供字段" : "已提供字段与原值相同，将跳过" });
    }
  }
  return { results, creates, updates };
}
export async function inspectContactImport(db: PrismaClient, userId: string, input: unknown) {
  const rows = parseRows(input), plan = planRows(rows, await lookup(db, userId, rows));
  return { total: rows.length, newCount: plan.results.filter(row => row.status === "new").length, updateCount: plan.results.filter(row => row.status === "update").length, unchangedCount: plan.results.filter(row => row.status === "unchanged").length, invalidCount: plan.results.filter(row => row.status === "invalid").length, rows: plan.results, previewOnly: true };
}
export async function executeContactImport(db: PrismaClient, userId: string, input: unknown) {
  const rows = parseRows(input, true), results: ImportRowResult[] = [];
  async function writeChunk(chunk: Row[]): Promise<boolean> {
    try {
      const committed = await inTransaction(db, async tx => {
        await tx.user.update({ where: { id: userId }, data: { id: userId } });
        const state = await lookup(tx, userId, chunk);
        const originals = new Map([...state.existing.values()].map(value => [value.id, value]));
        const plan = planRows(chunk, state);
        if (plan.creates.size) await tx.contact.createMany({ data: [...plan.creates.values()].map(value => ({ ...value, userId })) });
        for (const [id, data] of plan.updates) {
          const original = originals.get(id)!;
          const changed = await tx.contact.updateMany({ where: { ...original, userId }, data });
          if (changed.count !== 1) throw new ContactInputError("联系人在导入期间已变化，本批未写入，请重新预检", 409);
        }
        return plan.results.map(row => ({ ...row, status: row.status === "new" ? "created" as const : row.status === "update" ? "updated" as const : row.status === "invalid" ? "failed" as const : row.status, message: row.status === "new" ? "已新增" : row.status === "update" ? "已更新提供的字段" : row.status === "invalid" ? row.message : "相同内容已跳过" }));
      });
      results.push(...committed); return true;
    } catch (error) {
      const code = (error as { code?: string })?.code;
      // Only data errors with a confirmed rollback may be retried on smaller chunks.
      if (["P2002", "P2003", "P2025"].includes(code || "") && chunk.length > 1) {
        const middle = Math.ceil(chunk.length / 2);
        if (!await writeChunk(chunk.slice(0, middle))) { for (const row of chunk.slice(middle)) results.push({ row: row.row, email: row.email, status: "failed", message: "前一批结果未确认，本行尚未提交" }); return false; }
        return writeChunk(chunk.slice(middle));
      }
      const known = error instanceof ContactInputError || ["P2002", "P2003", "P2025"].includes(code || "") || conflict(error);
      for (const row of chunk) results.push({ row: row.row, email: row.email, status: known ? "failed" : "unknown", message: safeError(error) });
      return known;
    }
  }
  for (let offset = 0; offset < rows.length; offset += CONTACT_IMPORT_CHUNK_ROWS) {
    if (!await writeChunk(rows.slice(offset, offset + CONTACT_IMPORT_CHUNK_ROWS))) {
      for (const row of rows.slice(offset + CONTACT_IMPORT_CHUNK_ROWS)) results.push({ row: row.row, email: row.email, status: "failed", message: "前一批结果未确认，本行尚未提交" });
      break;
    }
  }
  const count = (status: string) => results.filter(row => row.status === status).length;
  const created = count("created"), updated = count("updated"), unchanged = count("unchanged"), failed = count("failed"), unknown = count("unknown");
  return { imported: created + updated, skipped: unchanged + failed + unknown, total: rows.length, created, updated, unchanged, failed, unknown, results, errors: results.filter(row => ["failed", "unknown"].includes(row.status)).map(row => `第${row.row}行：${row.message}`) };
}
