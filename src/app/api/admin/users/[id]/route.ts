import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAdmin } from "@/lib/auth";
import { trackingPagination } from "@/lib/tracking-query";

// 管理员查看指定用户的详情：基本信息 + 联系人 + 绑定发件邮箱(账号) + 统计
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await requireAdmin();
    const { id } = await params;

    const user = await prisma.user.findUnique({
      where: { id },
      select: { id: true, email: true, name: true, role: true, createdAt: true },
    });
    if (!user) {
      return NextResponse.json({ error: "用户不存在" }, { status: 404 });
    }

    const query = new URL(req.url).searchParams;
    const options = (prefix: string) => trackingPagination(new URLSearchParams({ page: query.get(`${prefix}Page`) || query.get("page") || "1", pageSize: query.get(`${prefix}PageSize`) || query.get("pageSize") || "50" }));
    const [accountCount, contactCount] = await Promise.all([
      prisma.account.count({ where: { userId: id } }),
      prisma.contact.count({ where: { userId: id } }),
    ]);
    const meta = (total: number, prefix: string) => {
      const { pageSize, page: requested } = options(prefix);
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      return { total, page: Math.min(requested, totalPages), pageSize, totalPages };
    };
    const accountsPagination = meta(accountCount, "account"), contactsPagination = meta(contactCount, "contact");
    // 只显式选择展示字段，绝不返回密码和代理配置。
    const accounts = await prisma.account.findMany({
      where: { userId: id },
      select: {
        id: true,
        name: true,
        email: true,
        host: true,
        port: true,
        secure: true,
        replyTo: true,
        dailyLimit: true,
        hourlyLimit: true,
        enabled: true,
        todaySent: true,
        createdAt: true,
      },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      skip: (accountsPagination.page - 1) * accountsPagination.pageSize,
      take: accountsPagination.pageSize,
    });

    // 联系人（附所属分组名）
    const contacts = await prisma.contact.findMany({
      where: { userId: id },
      select: {
        id: true,
        name: true,
        email: true,
        customer: true,
        tags: true,
        groupId: true,
        group: { select: { name: true } },
        createdAt: true,
        ...(query.get("includeVariables") === "1" ? { variables: true } : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      skip: (contactsPagination.page - 1) * contactsPagination.pageSize,
      take: contactsPagination.pageSize,
    });

    // 统计
    const [groupCount, templateCount, taskCount, sendRecordCount] =
      await Promise.all([
        prisma.contactGroup.count({ where: { userId: id } }),
        prisma.template.count({ where: { userId: id } }),
        prisma.task.count({ where: { userId: id } }),
        prisma.sendRecord.count({ where: { userId: id } }),
      ]);

    return NextResponse.json({
      user,
      accounts,
      contacts,
      accountsPagination,
      contactsPagination,
      stats: {
        accountCount,
        contactCount,
        groupCount,
        templateCount,
        taskCount,
        sendRecordCount,
      },
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const err = error as Error;
    if (err?.message === "Unauthorized") {
      return NextResponse.json({ error: "未登录" }, { status: 401 });
    }
    if (err?.message === "Forbidden") {
      return NextResponse.json({ error: "无权限" }, { status: 403 });
    }
    return NextResponse.json({ error: "获取用户详情失败" }, { status: 500 });
  }
}
