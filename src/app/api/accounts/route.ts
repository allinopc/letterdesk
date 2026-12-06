import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import { validateAccountInput } from "@/lib/account-input";
import { CredentialError, encryptCredential } from "@/lib/credentials";
import { publicAccount } from "@/lib/account-usage";
import { accountConnectionChecks, accountSuccessfulSendTimes } from "@/lib/account-check";
import { storeAccountProxy } from "@/lib/account-proxy";
import { proxyBinding, ProxyLibraryError } from "@/lib/proxy-library";
import { transaction } from "@/lib/send-queue/types";
import { assertAccountGroup } from "@/lib/account-groups";
import { detectSmtpProvider, classifySmtpAccount } from "@/lib/smtp-providers";
import { scheduleAccountCheck } from "@/lib/account-check-policy";

export async function GET() {
  try {
    const user = await requireAuth();
    const accounts = await prisma.account.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
      include: { proxyEndpoint: { select: { name: true, enabled: true } }, group: { select: { id: true, name: true } } },
    });
    const now = new Date();
    const [checks, successfulSendTimes] = await Promise.all([
      accountConnectionChecks(prisma, user.id, accounts),
      accountSuccessfulSendTimes(prisma, user.id, accounts),
    ]);
    return NextResponse.json(accounts.map((account) => ({ ...publicAccount(account, now), provider: classifySmtpAccount(account), connectionCheck: checks.get(account.id), lastSuccessfulSendAt: successfulSendTimes.get(account.email) ?? null })), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const err = error as Error;
    if (error instanceof ProxyLibraryError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof CredentialError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof SyntaxError) return NextResponse.json({ error: "请求格式错误" }, { status: 400 });
    if (err?.message === "Unauthorized") {
      return NextResponse.json({ error: "未登录" }, { status: 401 });
    }
    return NextResponse.json(
      { error: "Failed to fetch accounts" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireAuth();
    const incoming = await request.json();
    const preset = typeof incoming?.email === "string" ? detectSmtpProvider(incoming.email) : null;
    const explicitHost = typeof incoming?.host === "string" && incoming.host.trim();
    const body = incoming && typeof incoming === "object" && !Array.isArray(incoming) ? { ...incoming, name: incoming.name ?? incoming.email?.split("@")[0], authUser: incoming.authUser ?? incoming.email, host: incoming.host ?? preset?.host, port: incoming.port ?? (!explicitHost || incoming.host === preset?.host ? preset?.port : undefined) ?? 465, secure: incoming.secure ?? (!explicitHost || incoming.host === preset?.host ? preset?.secure : undefined) ?? true } : incoming;
    validateAccountInput(body);
    const { name, email, host, port, secure, authUser, authPass, replyTo, dailyLimit, hourlyLimit, sendInterval, weight, enabled } = body;

    if (!name || !email || !host || !authUser || !authPass) {
      return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
    }

    const data = {
        userId: user.id,
        name,
        email,
        host,
        port: port ?? 465,
        secure: secure ?? true,
        authUser,
        authPass: encryptCredential(authPass, { userId: user.id, purpose: "smtp" }),
        ...(Object.hasOwn(body, "proxy") ? { proxyConfig: storeAccountProxy(body.proxy, user.id) } : {}),
        replyTo: replyTo ?? null,
        dailyLimit: dailyLimit ?? 500,
        hourlyLimit: hourlyLimit ?? 50,
        sendInterval: sendInterval ?? 3000,
        weight: weight ?? 1,
        enabled: enabled ?? true,
    };
    const account = await transaction(prisma, async tx => {
      await tx.user.update({ where: { id: user.id }, data: { id: user.id } });
      const groupId = await assertAccountGroup(tx, user.id, body.groupId);
      const created = await tx.account.create({ data: { ...data, groupId, ...(Object.hasOwn(body, "proxyId") ? await proxyBinding(tx, user.id, body.proxyId!) : {}) } });
      await scheduleAccountCheck(tx, user.id, created.id);
      return tx.account.findUniqueOrThrow({ where: { id: created.id, userId: user.id }, include: { group: { select: { id: true, name: true } } } });
    });
    return NextResponse.json(publicAccount(account), { status: 201 });
  } catch (error) {
    const err = error as Error;
    if (error instanceof ProxyLibraryError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof CredentialError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof SyntaxError) return NextResponse.json({ error: "请求格式错误" }, { status: 400 });
    if (err?.message === "Unauthorized") {
      return NextResponse.json({ error: "未登录" }, { status: 401 });
    }
    return NextResponse.json(
      { error: "Failed to create account" },
      { status: 500 }
    );
  }
}
