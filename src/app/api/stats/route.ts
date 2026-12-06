import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import { Prisma } from "@/generated/prisma/client";
import { shanghaiDateKey } from "@/lib/account-usage";

export async function GET() {
  try {
    const user = await requireAuth();
    const now = new Date();
    const today = shanghaiDateKey(now);
    // Preserve the existing local-midnight cutoff and UTC output labels, including DST.
    const sevenDaysAgo = new Date(now);
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6);
    sevenDaysAgo.setHours(0, 0, 0, 0);
    const dates = [...new Set(Array.from({ length: 7 }, (_, index) => {
      const date = new Date(sevenDaysAgo);
      date.setDate(date.getDate() + index);
      return date.toISOString().split("T")[0];
    }))];
    const ranges = dates.map((date) => ({
      start: new Date(Math.max(Date.parse(`${date}T00:00:00Z`), sevenDaysAgo.getTime())),
      end: new Date(Date.parse(`${date}T00:00:00Z`) + 86400000),
    }));
    const bins = ranges.map((range, index) => Prisma.sql`COUNT(CASE WHEN "sentAt" >= ${range.start} AND "sentAt" < ${range.end} THEN 1 END) AS ${Prisma.raw(`"day${index}"`)}`);
    const [totalContacts, totalAccounts, totalTemplates, tasks, accounts, trendCounts] = await Promise.all([
      prisma.contact.count({ where: { userId: user.id } }),
      prisma.account.count({ where: { userId: user.id } }),
      prisma.template.count({ where: { userId: user.id } }),
      prisma.task.groupBy({ by: ["status"], where: { userId: user.id, status: { in: ["sending", "completed"] } }, _count: true }),
      prisma.account.aggregate({ where: { userId: user.id, todaySentDate: today }, _sum: { todaySent: true } }),
      prisma.$queryRaw<Record<string, bigint | number>[]>(Prisma.sql`SELECT ${Prisma.join(bins)} FROM "SendRecord"
        WHERE "userId" = ${user.id} AND "sentAt" >= ${sevenDaysAgo} AND "sentAt" < ${ranges.at(-1)!.end}`),
    ]);
    const activeTasks = tasks.find((task) => task.status === "sending")?._count || 0;
    const completedTasks = tasks.find((task) => task.status === "completed")?._count || 0;
    const todaySent = accounts._sum.todaySent || 0;
    const trend = dates.map((date, index) => ({ date, count: Number(trendCounts[0]?.[`day${index}`] || 0) }));

    return NextResponse.json({
      totalContacts,
      totalAccounts,
      totalTemplates,
      activeTasks,
      completedTasks,
      todaySent,
      trend,
    });
  } catch (error) {
    const err = error as Error;
    if (err?.message === "Unauthorized") {
      return NextResponse.json({ error: "未登录" }, { status: 401 });
    }
    return NextResponse.json(
      { error: "Failed to fetch stats" },
      { status: 500 }
    );
  }
}
