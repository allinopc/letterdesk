import { Prisma, type PrismaClient } from "@/generated/prisma/client";

// Keep the existing record-based rates (including opens/clicks on non-success records).
export function trackingPagination(params: URLSearchParams) {
  const paged = params.has("page") || params.has("pageSize");
  const integer = (value: string | null, fallback: number, max: number) => {
    const n = Number(value);
    return value && Number.isSafeInteger(n) && n > 0 ? Math.min(n, max) : fallback;
  };
  return { paged, page: integer(params.get("page"), 1, 1_000_000), pageSize: integer(params.get("pageSize"), 50, 100) };
}

type Count = number | bigint | null;
type SummaryRow = { sent: Count; opened: Count; totalClicks: Count; clickedContacts: Count; totalContacts: Count; totalTasks: Count };
type TaskRow = { taskId: string; sent: Count; opened: Count; clicks: Count };
type ContactAggregate = { emailKey: string; opens: Count; clicks: Count; headId: string; openedId: string | null; clickedId: string | null };
const number = (value: Count) => Number(value || 0);

async function queryLegacyTracking(db: PrismaClient, userId: string, taskId: string | undefined) {
  // Preserve the unpaged compatibility contract without sending every contact through
  // window functions and dozens of hydration round trips. The application uses pages.
  const records = await db.sendRecord.findMany({ where: { userId, ...(taskId ? { taskId } : {}) }, select: { taskId: true, contactEmail: true, contactName: true, customer: true, status: true, openedAt: true, openCount: true, clickedAt: true, clickCount: true, lastClickUrl: true }, orderBy: { sentAt: "desc" } });
  const tasks = await db.task.findMany({ where: { userId }, select: { id: true, name: true }, orderBy: { createdAt: "desc" } });
  const names = new Map(tasks.map(task => [task.id, task.name]));
  const taskMap = new Map<string, { taskId: string; taskName: string; sent: number; opened: number; clicks: number }>();
  const contacts = new Map<string, { contactEmail: string; contactName: string | null; customer: string | null; opens: number; lastOpenedAt: string | null; clicks: number; lastClickedAt: string | null; lastClickUrl: string | null }>();
  let sent = 0, opened = 0, totalClicks = 0, clickedContacts = 0;
  for (const record of records) {
    if (record.status === "success") sent++;
    if (record.openedAt) opened++;
    totalClicks += record.clickCount || 0;
    if (record.clickCount > 0) clickedContacts++;
    const task = taskMap.get(record.taskId) ?? { taskId: record.taskId, taskName: names.get(record.taskId) || record.taskId.slice(0, 8), sent: 0, opened: 0, clicks: 0 };
    if (record.status === "success") task.sent++;
    if (record.openedAt) task.opened++;
    task.clicks += record.clickCount || 0; taskMap.set(record.taskId, task);
    const key = record.contactEmail.toLowerCase();
    const contact = contacts.get(key) ?? { contactEmail: record.contactEmail, contactName: record.contactName, customer: record.customer, opens: 0, lastOpenedAt: null, clicks: 0, lastClickedAt: null, lastClickUrl: null };
    contact.opens += record.openCount || 0; contact.clicks += record.clickCount || 0;
    const openTime = record.openedAt?.toISOString(), clickTime = record.clickedAt?.toISOString();
    if (openTime && (!contact.lastOpenedAt || openTime > contact.lastOpenedAt)) contact.lastOpenedAt = openTime;
    if (clickTime && (!contact.lastClickedAt || clickTime > contact.lastClickedAt)) { contact.lastClickedAt = clickTime; contact.lastClickUrl = record.lastClickUrl; }
    contacts.set(key, contact);
  }
  const rows = [...contacts.values()].sort((a, b) => b.clicks - a.clicks || b.opens - a.opens || a.contactEmail.localeCompare(b.contactEmail));
  return { summary: { sent, opened, openRate: sent ? opened / sent : 0, totalClicks, clickedContacts, clickRate: sent ? clickedContacts / sent : 0 }, perTask: [...taskMap.values()], contacts: rows, tasks: tasks.slice(0, 200), totalContacts: rows.length, page: 1, pageSize: Math.max(1, rows.length), totalPages: 1, totalTasks: taskMap.size, perTaskLimit: taskMap.size };
}
export async function queryTracking(db: PrismaClient, userId: string, taskId: string | undefined, pagination: ReturnType<typeof trackingPagination>) {
  if (!pagination.paged) return queryLegacyTracking(db, userId, taskId);
  const scope = Prisma.sql`"userId" = ${userId}${taskId ? Prisma.sql` AND "taskId" = ${taskId}` : Prisma.empty}`;
  // SQLite installations may contain Prisma epoch milliseconds and ISO strings together.
  // Normalize only sort expressions; hydrate actual date fields through Prisma's DateTime mapping.
  const sqlite = process.env.DATABASE_URL?.trim().startsWith("file:");
  const dateOrder = (column: "sentAt" | "openedAt" | "clickedAt") => {
    const field = Prisma.raw(`"${column}"`);
    return sqlite
      ? Prisma.sql`CASE WHEN typeof(${field}) IN ('integer', 'real') THEN ${field} / 86400000.0 + 2440587.5 ELSE julianday(${field}) END`
      : field;
  };
  return db.$transaction(async (tx) => {
    const [raw] = await tx.$queryRaw<SummaryRow[]>(Prisma.sql`
      SELECT COALESCE(SUM(CASE WHEN "status" = 'success' THEN 1 ELSE 0 END), 0) AS "sent",
        COUNT("openedAt") AS "opened", COALESCE(SUM("clickCount"), 0) AS "totalClicks",
        COALESCE(SUM(CASE WHEN "clickCount" > 0 THEN 1 ELSE 0 END), 0) AS "clickedContacts",
        COUNT(DISTINCT LOWER("contactEmail")) AS "totalContacts", COUNT(DISTINCT "taskId") AS "totalTasks"
      FROM "SendRecord" WHERE ${scope}`);
    const totalContacts = number(raw.totalContacts);
    const pageSize = pagination.paged ? pagination.pageSize : Math.max(1, totalContacts);
    const totalPages = Math.max(1, Math.ceil(totalContacts / pageSize));
    const page = Math.min(pagination.page, totalPages);
    const tasks = await tx.$queryRaw<TaskRow[]>(Prisma.sql`
      SELECT "taskId", SUM(CASE WHEN "status" = 'success' THEN 1 ELSE 0 END) AS "sent",
        COUNT("openedAt") AS "opened", SUM("clickCount") AS "clicks"
      FROM "SendRecord" WHERE ${scope} GROUP BY "taskId"
      ORDER BY MAX(${dateOrder("sentAt")}) DESC, "taskId" ASC LIMIT 200`);
    const aggregates = await tx.$queryRaw<ContactAggregate[]>(Prisma.sql`
      WITH grouped AS (
        SELECT LOWER("contactEmail") AS "emailKey", SUM("openCount") AS "opens", SUM("clickCount") AS "clicks"
        FROM "SendRecord" WHERE ${scope} GROUP BY LOWER("contactEmail")
        ORDER BY "clicks" DESC, "opens" DESC, "emailKey" ASC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
      ), ranked AS (
        SELECT "id", LOWER("contactEmail") AS "emailKey", "openedAt", "clickedAt",
          ROW_NUMBER() OVER (PARTITION BY LOWER("contactEmail") ORDER BY ${dateOrder("sentAt")} DESC, "id" ASC) AS "headRank",
          ROW_NUMBER() OVER (PARTITION BY LOWER("contactEmail") ORDER BY ${dateOrder("openedAt")} DESC NULLS LAST, ${dateOrder("sentAt")} DESC, "id" ASC) AS "openRank",
          ROW_NUMBER() OVER (PARTITION BY LOWER("contactEmail") ORDER BY ${dateOrder("clickedAt")} DESC NULLS LAST, ${dateOrder("sentAt")} DESC, "id" ASC) AS "clickRank"
        FROM "SendRecord" WHERE ${scope} AND LOWER("contactEmail") IN (SELECT "emailKey" FROM grouped)
      ) SELECT grouped."emailKey", grouped."opens", grouped."clicks",
        MAX(CASE WHEN "headRank" = 1 THEN "id" END) AS "headId",
        MAX(CASE WHEN "openRank" = 1 AND "openedAt" IS NOT NULL THEN "id" END) AS "openedId",
        MAX(CASE WHEN "clickRank" = 1 AND "clickedAt" IS NOT NULL THEN "id" END) AS "clickedId"
      FROM ranked JOIN grouped ON ranked."emailKey" = grouped."emailKey"
      GROUP BY grouped."emailKey", grouped."opens", grouped."clicks"
      ORDER BY grouped."clicks" DESC, grouped."opens" DESC, grouped."emailKey" ASC`);
    const ids = [...new Set(aggregates.flatMap((row) => [row.headId, row.openedId, row.clickedId].filter((id): id is string => !!id)))];
    const [details, names, tasksList] = await Promise.all([
      (async () => {
        const rows = [];
        for (let offset = 0; offset < ids.length; offset += 500) {
          rows.push(...await tx.sendRecord.findMany({ where: { userId, ...(taskId ? { taskId } : {}), id: { in: ids.slice(offset, offset + 500) } }, select: { id: true, contactEmail: true, contactName: true, customer: true, openedAt: true, clickedAt: true, lastClickUrl: true } }));
        }
        return rows;
      })(),
      tx.task.findMany({ where: { userId, id: { in: tasks.map((task) => task.taskId) } }, select: { id: true, name: true } }),
      tx.task.findMany({ where: { userId }, select: { id: true, name: true }, orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: 200 }),
    ]);
    const byId = new Map(details.map((record) => [record.id, record]));
    const byTask = new Map(names.map((task) => [task.id, task.name]));
    const sent = number(raw.sent), opened = number(raw.opened), clickedContacts = number(raw.clickedContacts);
    return {
      summary: { sent, opened, openRate: sent > 0 ? opened / sent : 0, totalClicks: number(raw.totalClicks), clickedContacts, clickRate: sent > 0 ? clickedContacts / sent : 0 },
      perTask: tasks.map((task) => ({ taskId: task.taskId, taskName: byTask.get(task.taskId) || task.taskId.slice(0, 8), sent: number(task.sent), opened: number(task.opened), clicks: number(task.clicks) })),
      contacts: aggregates.map((row) => {
        const head = byId.get(row.headId)!;
        return { contactEmail: head.contactEmail, contactName: head.contactName, customer: head.customer, opens: number(row.opens), clicks: number(row.clicks), lastOpenedAt: row.openedId ? byId.get(row.openedId)?.openedAt?.toISOString() || null : null, lastClickedAt: row.clickedId ? byId.get(row.clickedId)?.clickedAt?.toISOString() || null : null, lastClickUrl: row.clickedId ? byId.get(row.clickedId)?.lastClickUrl ?? null : null };
      }),
      tasks: tasksList, totalContacts, page, pageSize, totalPages, totalTasks: number(raw.totalTasks), perTaskLimit: 200,
    };
  }, { timeout: 15000 });
}
