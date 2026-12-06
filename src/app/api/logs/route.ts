import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import { escapeLogSearchPattern, nextShanghaiDateStart, parseShanghaiDateStart } from "@/lib/log-filters";

const VALID_STATUSES = ["success", "failed", "unknown", "queued", "sending", "pending"];
const PROCESSED_STATUSES = ["success", "failed", "unknown"];
const ACTIVE_STATUSES = ["queued", "sending", "pending"];

export async function GET(request: NextRequest) {
  try {
    const user = await requireAuth();
    const { searchParams } = new URL(request.url);
    const taskId = searchParams.get("taskId")?.trim() || "";
    const status = searchParams.get("status")?.trim() || "";
    const search = searchParams.get("search")?.trim().slice(0, 200) || "";
    const dateFrom = parseShanghaiDateStart(searchParams.get("dateFrom"));
    const dateTo = parseShanghaiDateStart(searchParams.get("dateTo"));
    const page = Number(searchParams.get("page") || "1");
    const pageSize = Number(searchParams.get("pageSize") || "20");
    const archivedParam = searchParams.get("archived");
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) return NextResponse.json({ error: "分页参数无效，每页应为1–100条" }, { status: 400 });
    if (status && !VALID_STATUSES.includes(status)) return NextResponse.json({ error: "记录状态无效" }, { status: 400 });
    if (archivedParam !== null && archivedParam !== "true" && archivedParam !== "false") return NextResponse.json({ error: "归档筛选参数无效" }, { status: 400 });
    if (dateFrom === null || dateTo === null) return NextResponse.json({ error: "日期格式无效，请使用YYYY-MM-DD" }, { status: 400 });
    if (dateFrom && dateTo && dateFrom.getTime() > dateTo.getTime()) return NextResponse.json({ error: "开始日期不能晚于结束日期" }, { status: 400 });

    const where: Record<string, unknown> = {
      userId: user.id,
      archivedAt: archivedParam === "true" ? { not: null } : null,
    };
    if (taskId) where.taskId = taskId;
    if (status) where.status = status;
    if (search) {
      const pattern = escapeLogSearchPattern(search.toLowerCase());
      const fields = ["contactEmail", "contactName", "customer", "accountEmail", "taskId", "errorMessage", "smtpMessageId", "smtpCode", "smtpPhase", "smtpResponse"];
      const matches = fields.map(field => Prisma.sql`LOWER(${Prisma.raw(`"${field}"`)}) LIKE ${pattern} ESCAPE '!'`);
      const isSqlite = process.env.DATABASE_URL?.trim().startsWith("file:");
      const timestamp = isSqlite ? Prisma.sql`CASE WHEN typeof("sentAt") IN ('integer','real') THEN "sentAt" / 86400000.0 + 2440587.5 ELSE julianday("sentAt") END` : Prisma.sql`"sentAt"`;
      const instant = (date: Date) => isSqlite ? Prisma.sql`julianday(${date.toISOString()})` : Prisma.sql`${date}`;
      const clauses = [Prisma.sql`"userId" = ${user.id}`, archivedParam === "true" ? Prisma.sql`"archivedAt" IS NOT NULL` : Prisma.sql`"archivedAt" IS NULL`, Prisma.sql`(${Prisma.join(matches, " OR ")})`, ...(taskId ? [Prisma.sql`"taskId" = ${taskId}`] : []), ...(status ? [Prisma.sql`"status" = ${status}`] : []), ...(dateFrom ? [Prisma.sql`${timestamp} >= ${instant(dateFrom)}`] : []), ...(dateTo ? [Prisma.sql`${timestamp} < ${instant(nextShanghaiDateStart(dateTo))}`] : [])];
      const scope = Prisma.join(clauses, " AND ");
      const [counts, ids] = await Promise.all([
        prisma.$queryRaw<{ total: number | bigint }[]>(Prisma.sql`SELECT COUNT(*) AS "total" FROM "SendRecord" WHERE ${scope}`),
        prisma.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT "id" FROM "SendRecord" WHERE ${scope} ORDER BY ${timestamp} DESC, "id" DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`),
      ]);
      const records = ids.length ? await prisma.sendRecord.findMany({ where: { userId: user.id, id: { in: ids.map(row => row.id) } }, select: { id: true, taskId: true, contactEmail: true, contactName: true, customer: true, accountEmail: true, status: true, errorMessage: true, deliveryChannel: true, smtpCode: true, smtpResponseCode: true, smtpPhase: true, smtpResponse: true, smtpMessageId: true, sentAt: true } }) : [];
      const byId = new Map(records.map(row => [row.id, row]));
      const total = Number(counts[0]?.total || 0);
      return NextResponse.json({ data: ids.flatMap(row => byId.has(row.id) ? [byId.get(row.id)!] : []), total, page, pageSize, totalPages: Math.ceil(total / pageSize) });
    }
    if (dateFrom || dateTo) {
      where.sentAt = {
        ...(dateFrom ? { gte: dateFrom } : {}),
        ...(dateTo ? { lt: nextShanghaiDateStart(dateTo) } : {}),
      };
    }

    const [records, total] = await Promise.all([
      prisma.sendRecord.findMany({
        where,
        orderBy: [{ sentAt: "desc" }, { id: "desc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: { id: true, taskId: true, contactEmail: true, contactName: true, customer: true, accountEmail: true,
          status: true, errorMessage: true, deliveryChannel: true, smtpCode: true, smtpResponseCode: true,
          smtpPhase: true, smtpResponse: true, smtpMessageId: true, sentAt: true },
      }),
      prisma.sendRecord.count({ where }),
    ]);

    return NextResponse.json({ data: records, total, page, pageSize, totalPages: Math.ceil(total / pageSize) });
  } catch (error) {
    const err = error as Error;
    if (err?.message === "Unauthorized") return NextResponse.json({ error: "未登录" }, { status: 401 });
    return NextResponse.json({ error: "获取日志失败" }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const user = await requireAuth();
    const { searchParams } = new URL(request.url);
    const taskId = searchParams.get("taskId")?.trim();
    const where = {
      userId: user.id,
      archivedAt: null,
      ...(taskId ? { taskId } : {}),
    };
    const [archivedResult, skippedActive] = await prisma.$transaction([
      prisma.sendRecord.updateMany({ where: { ...where, status: { in: PROCESSED_STATUSES } }, data: { archivedAt: new Date() } }),
      prisma.sendRecord.count({ where: { ...where, status: { in: ACTIVE_STATUSES } } }),
    ]);
    return NextResponse.json({ success: true, archived: archivedResult.count, skippedActive });
  } catch (error) {
    const err = error as Error;
    if (err?.message === "Unauthorized") return NextResponse.json({ error: "未登录" }, { status: 401 });
    return NextResponse.json({ error: "归档日志失败" }, { status: 500 });
  }
}
