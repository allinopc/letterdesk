import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import { accountConnectionChecks, accountSuccessfulSendTimes, checkSavedAccount, enableCheckedAccount, AccountCheckError } from "@/lib/account-check";
import { validateAccountInput } from "@/lib/account-input";
import { CredentialError, credentialForStorage } from "@/lib/credentials";
import { publicAccount } from "@/lib/account-usage";
import { storeAccountProxy } from "@/lib/account-proxy";
import { assertAccountProxyEnabled, proxyBinding, ProxyLibraryError } from "@/lib/proxy-library";
import { transaction } from "@/lib/send-queue/types";
import { assertAccountGroup } from "@/lib/account-groups";
import { classifySmtpAccount } from "@/lib/smtp-providers";
import { scheduleAccountCheck } from "@/lib/account-check-policy";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireAuth();
    const { id } = await params;
    const account = await prisma.account.findUnique({ where: { id, userId: user.id }, include: { proxyEndpoint: { select: { name: true, enabled: true } }, group: { select: { id: true, name: true } } } });
    if (!account) {
      return NextResponse.json({ error: "Account not found" }, { status: 404 });
    }
    const [checks, successfulSendTimes] = await Promise.all([
      accountConnectionChecks(prisma, user.id, [account]),
      accountSuccessfulSendTimes(prisma, user.id, [account]),
    ]);
    return NextResponse.json({ ...publicAccount(account, new Date()), provider: classifySmtpAccount(account), connectionCheck: checks.get(account.id), lastSuccessfulSendAt: successfulSendTimes.get(account.email) ?? null }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const err = error as Error;
    if (error instanceof ProxyLibraryError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof AccountCheckError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof CredentialError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof SyntaxError) return NextResponse.json({ error: "请求格式错误" }, { status: 400 });
    if ((error as { code?: string }).code === "P2025") return NextResponse.json({ error: "账号配置或状态已变化，请刷新核对后重试" }, { status: 409 });
    if (err?.message === "Unauthorized") {
      return NextResponse.json({ error: "未登录" }, { status: 401 });
    }
    return NextResponse.json(
      { error: "Failed to fetch account" },
      { status: 500 }
    );
  }
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireAuth();
    const { id } = await params;
    const body = await request.json();
    validateAccountInput(body);
    const { name, email, host, port, secure, authUser, authPass, replyTo, dailyLimit, hourlyLimit, sendInterval, weight, enabled } = body;

    const existing = await prisma.account.findUnique({ where: { id, userId: user.id } });
    if (!existing) {
      return NextResponse.json({ error: "Account not found" }, { status: 404 });
    }

    if (existing.sendOwner && existing.sendLeaseUntil && existing.sendLeaseUntil > new Date()) throw new AccountCheckError("该账号有在途发送，请等待结束后修改", 409);
    if (body.requirePassedCheck !== undefined && typeof body.requirePassedCheck !== "boolean") throw new AccountCheckError("检测条件参数无效");
    if (body.requirePassedCheck === true) {
      if (body.enabled !== true || Object.keys(body).some(key => !["enabled", "requirePassedCheck"].includes(key))) throw new AccountCheckError("批量启用只接受启用状态，不得同时修改连接配置");
      const account = await enableCheckedAccount(prisma, user.id, id);
      const checks = await accountConnectionChecks(prisma, user.id, [account]);
      return NextResponse.json({ ...publicAccount(account), connectionCheck: checks.get(id) }, { headers: { "Cache-Control": "no-store" } });
    }
    if (body.clearAuthPass !== undefined && typeof body.clearAuthPass !== "boolean") throw new CredentialError("clearAuthPass 必须是布尔值", 400);
    const storedPass = credentialForStorage(authPass, { userId: user.id, purpose: "smtp" }, existing.authPass, body.clearAuthPass === true);
    if (!storedPass && (enabled ?? existing.enabled)) throw new CredentialError("清除SMTP密码前请禁用账号，启用账号必须配置密码", 400);
    const data = {
        ...(name !== undefined && { name }),
        ...(email !== undefined && { email }),
        ...(host !== undefined && { host }),
        ...(port !== undefined && { port }),
        ...(secure !== undefined && { secure }),
        ...(authUser !== undefined && { authUser }),
        authPass: storedPass,
        ...(Object.hasOwn(body, "proxy") ? { proxyConfig: storeAccountProxy(body.proxy, user.id, existing.proxyConfig), proxyId: null } : {}),
        ...(replyTo !== undefined && { replyTo }),
        ...(dailyLimit !== undefined && { dailyLimit }),
        ...(hourlyLimit !== undefined && { hourlyLimit }),
        ...(sendInterval !== undefined && { sendInterval }),
        ...(weight !== undefined && { weight }),
        ...(enabled !== undefined && { enabled, disabledByCheck: false }),
    };
    const account = await transaction(prisma, async tx => {
      // All edits share the reservation/proxy/check user lock, including direct SMTP accounts.
      await tx.user.update({ where: { id: user.id }, data: { id: user.id } });
      const current = await tx.account.findUnique({ where: { id, userId: user.id } });
      if (!current) throw new AccountCheckError("账号不存在", 404);
      const now = new Date();
      if (current.sendOwner && current.sendLeaseUntil && current.sendLeaseUntil > now) throw new AccountCheckError("账号有在途发送，请等待结束", 409);
      if (current.updatedAt.getTime() !== existing.updatedAt.getTime() || current.quotaVersion !== existing.quotaVersion ||
          current.email !== existing.email || current.host !== existing.host || current.port !== existing.port || current.secure !== existing.secure ||
          current.authUser !== existing.authUser || current.authPass !== existing.authPass || current.replyTo !== existing.replyTo ||
          current.enabled !== existing.enabled || current.proxyId !== existing.proxyId || current.proxyConfig !== existing.proxyConfig) throw new AccountCheckError("账号配置或状态已变化，请刷新核对", 409);
      const binding = Object.hasOwn(body, "proxyId") ? await proxyBinding(tx, user.id, body.proxyId!) : {};
      const groupData = Object.hasOwn(body, "groupId") ? { groupId: await assertAccountGroup(tx, user.id, body.groupId) } : {};
      if ((enabled ?? current.enabled) && !Object.hasOwn(body, "proxy")) await assertAccountProxyEnabled(tx, user.id, Object.hasOwn(binding, "proxyId") ? (binding as { proxyId: string | null }).proxyId : current.proxyId);
      const changed = await tx.account.updateMany({ where: {
        id, userId: user.id, updatedAt: current.updatedAt, quotaVersion: current.quotaVersion, enabled: current.enabled,
        email: current.email, host: current.host, port: current.port, secure: current.secure,
        authUser: current.authUser, authPass: current.authPass, replyTo: current.replyTo,
        proxyConfig: current.proxyConfig, proxyId: current.proxyId,
        OR: [{ sendOwner: null }, { sendLeaseUntil: { lte: now } }],
      }, data: { ...data, ...binding, ...groupData, quotaVersion: { increment: 1 } } });
      if (!changed.count) throw new AccountCheckError("账号配置或状态已变化，请刷新核对", 409);
      await scheduleAccountCheck(tx, user.id, id);
      return tx.account.findUniqueOrThrow({ where: { id, userId: user.id }, include: { group: { select: { id: true, name: true } } } });
    });
    const checks = await accountConnectionChecks(prisma, user.id, [account]);
    return NextResponse.json({ ...publicAccount(account, new Date()), provider: classifySmtpAccount(account), connectionCheck: checks.get(account.id) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const err = error as Error;
    if (error instanceof ProxyLibraryError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof AccountCheckError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof CredentialError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof SyntaxError) return NextResponse.json({ error: "请求格式错误" }, { status: 400 });
    if ((error as { code?: string }).code === "P2025") return NextResponse.json({ error: "账号配置或状态已变化，请刷新核对后重试" }, { status: 409 });
    if (err?.message === "Unauthorized") {
      return NextResponse.json({ error: "未登录" }, { status: 401 });
    }
    return NextResponse.json(
      { error: "Failed to update account" },
      { status: 500 }
    );
  }
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireAuth();
    const { id } = await params;
    await transaction(prisma, async tx => {
      await tx.user.update({ where: { id: user.id }, data: { id: user.id } });
      const current = await tx.account.findUnique({ where: { id, userId: user.id } });
      if (!current) throw new AccountCheckError("账号不存在", 404);
      const now = new Date();
      if (current.sendOwner && current.sendLeaseUntil && current.sendLeaseUntil > now) throw new AccountCheckError("该账号有在途发送，请等待结束后删除", 409);
      const deleted = await tx.account.deleteMany({ where: {
        id, userId: user.id, quotaVersion: current.quotaVersion, updatedAt: current.updatedAt,
        OR: [{ sendOwner: null }, { sendLeaseUntil: { lte: now } }],
      } });
      if (!deleted.count) throw new AccountCheckError("账号状态已变化，请刷新核对后重试", 409);
    });
    return NextResponse.json({ success: true });
  } catch (error) {
    const err = error as Error;
    if (error instanceof ProxyLibraryError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof AccountCheckError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof CredentialError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof SyntaxError) return NextResponse.json({ error: "请求格式错误" }, { status: 400 });
    if ((error as { code?: string }).code === "P2025") return NextResponse.json({ error: "账号配置或状态已变化，请刷新核对后重试" }, { status: 409 });
    if (err?.message === "Unauthorized") {
      return NextResponse.json({ error: "未登录" }, { status: 401 });
    }
    return NextResponse.json(
      { error: "Failed to delete account" },
      { status: 500 }
    );
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireAuth();
    const { id } = await params;
    const { searchParams } = new URL(request.url);
    const action = searchParams.get("action");

    if (action !== "test") {
      return NextResponse.json({ error: "Invalid action" }, { status: 400 });
    }

    const account = await prisma.account.findUnique({ where: { id, userId: user.id }, include: { proxyEndpoint: { select: { name: true, enabled: true } }, group: { select: { id: true, name: true } } } });
    if (!account) {
      return NextResponse.json({ error: "Account not found" }, { status: 404 });
    }

    const result = await checkSavedAccount(prisma, user.id, id);
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const err = error as Error;
    if (error instanceof ProxyLibraryError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof AccountCheckError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof CredentialError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof SyntaxError) return NextResponse.json({ error: "请求格式错误" }, { status: 400 });
    if ((error as { code?: string }).code === "P2025") return NextResponse.json({ error: "账号配置或状态已变化，请刷新核对后重试" }, { status: 409 });
    if (err?.message === "Unauthorized") {
      return NextResponse.json({ error: "未登录" }, { status: 401 });
    }
    return NextResponse.json(
      { error: "Connection test failed" },
      { status: 500 }
    );
  }
}
