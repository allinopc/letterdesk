import { prisma } from "@/lib/db";

export type ContactFilters = { search: string; groupId: string; tag: string };
type ContactDb = Pick<typeof prisma, "contact">;
export const MAX_CONTACT_SELECTION = 100_000;
const CHUNK_SIZE = 500;
export const contactOrder = [{ createdAt: "desc" }, { id: "desc" }] as const;
export const contactSummary = { id: true, name: true, email: true, customer: true, tags: true, groupId: true, createdAt: true } as const;

export function readContactFilters(value: URLSearchParams | Record<string, unknown>): ContactFilters {
  const get = (key: string) => value instanceof URLSearchParams ? value.get(key) : value[key];
  return { search: typeof get("search") === "string" ? (get("search") as string).trim() : "", groupId: typeof get("groupId") === "string" ? get("groupId") as string : "", tag: typeof get("tag") === "string" ? get("tag") as string : "" };
}
export function contactWhere(userId: string, filters: ContactFilters) {
  return { userId, ...(filters.groupId ? { groupId: filters.groupId === "none" ? null : filters.groupId } : {}) };
}
export function readContactTags(raw: string): string[] {
  try { const value: unknown = JSON.parse(raw); return Array.isArray(value) ? value.filter((tag): tag is string => typeof tag === "string") : []; } catch { return []; }
}

/** SQLite lower() is ASCII-only, unlike JS locale folding. Scan bounded projections
 * server-side for identical Unicode and exact JSON-tag semantics on both providers.
 * No variables or contact bodies enter this filtering pass. */
export async function walkContactMatches(db: ContactDb, userId: string, filters: ContactFilters, visit: (id: string) => void) {
  const lower = filters.search.toLocaleLowerCase();
  let cursor: { id: string; createdAt: Date } | undefined;
  for (;;) {
    const rows = await db.contact.findMany({
      where: { ...contactWhere(userId, filters), ...(cursor ? { OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }] } : {}) },
      select: { id: true, createdAt: true, ...(lower ? { name: true, email: true, customer: true } : {}), ...(filters.tag ? { tags: true } : {}) },
      orderBy: [...contactOrder], take: CHUNK_SIZE,
    });
    for (const row of rows) {
      if (lower && ![row.name, row.email, row.customer].some(value => value?.toLocaleLowerCase().includes(lower))) continue;
      if (filters.tag && !readContactTags(row.tags).includes(filters.tag)) continue;
      visit(row.id);
    }
    if (rows.length < CHUNK_SIZE) break;
    cursor = rows[rows.length - 1];
  }
}

export async function getContactPage(db: ContactDb, userId: string, filters: ContactFilters, requestedPage: number, pageSize: number) {
  const totalAll = await db.contact.count({ where: { userId } });
  let total: number, page: number, data;
  if (!filters.search && !filters.tag) {
    total = await db.contact.count({ where: contactWhere(userId, filters) });
    page = Math.min(requestedPage, Math.max(1, Math.ceil(total / pageSize)));
    data = await db.contact.findMany({ where: contactWhere(userId, filters), select: contactSummary, orderBy: [...contactOrder], skip: (page - 1) * pageSize, take: pageSize });
  } else {
    // Keep only the requested page plus the final page when clamping after deletes.
    total = 0; const requested: string[] = [], last: string[] = [];
    const offset = (requestedPage - 1) * pageSize;
    await walkContactMatches(db, userId, filters, id => {
      if (total >= offset && requested.length < pageSize) requested.push(id);
      if (total % pageSize === 0) last.length = 0;
      last.push(id); total++;
    });
    page = Math.min(requestedPage, Math.max(1, Math.ceil(total / pageSize)));
    const ids = page === requestedPage ? requested : last;
    data = ids.length ? await db.contact.findMany({ where: { userId, id: { in: ids } }, select: contactSummary, orderBy: [...contactOrder], take: pageSize }) : [];
  }
  return { data, total, totalAll, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}

export class ContactSelectionError extends Error { status = 413; }
export async function getContactSelection(db: ContactDb, userId: string, filters: ContactFilters, selectedIds?: string[]) {
  const ids: string[] = [];
  const selected = selectedIds ? new Set(selectedIds) : undefined;
  let total = 0;
  await walkContactMatches(db, userId, filters, id => {
    total++;
    if (!selected || selected.has(id)) {
      if (ids.length >= MAX_CONTACT_SELECTION) throw new ContactSelectionError(`匹配选择超过 ${MAX_CONTACT_SELECTION} 项，请缩小筛选范围。`);
      ids.push(id);
    }
  });
  return selected ? { matchingSelectedIds: ids, total } : { ids, total };
}

export async function getContactTags(db: ContactDb, userId: string) {
  const tags = new Set<string>(); let cursor: string | undefined;
  for (;;) {
    const rows = await db.contact.findMany({ where: { userId }, select: { id: true, tags: true }, orderBy: { id: "asc" }, take: CHUNK_SIZE, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) });
    for (const row of rows) for (const tag of readContactTags(row.tags)) tags.add(tag);
    if (rows.length < CHUNK_SIZE) break;
    cursor = rows[rows.length - 1].id;
  }
  return [...tags].sort((a, b) => a.localeCompare(b, "zh-CN"));
}
