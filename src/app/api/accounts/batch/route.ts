import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import {
  MAX_BATCH_REQUEST_BYTES,
  normalizeEmail,
  prepareBatchRows,
  type PreparedBatchRow,
  type ResolvedAccountBatchRow,
} from "@/lib/account-batch";
import {
  assertCredentialEncryptionReady,
  CredentialError,
  encryptCredential,
} from "@/lib/credentials";

import { assertAccountGroup } from "@/lib/account-groups";
import { transaction } from "@/lib/send-queue/types";
import { scheduleAccountCheck } from "@/lib/account-check-policy";

export const runtime = "nodejs";

type BatchResult = {
  row: number;
  status: "created" | "skipped" | "invalid" | "failed";
  email?: string;
  id?: string;
  message: string;
};

class BatchRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BatchRequestError";
  }
}

async function readBoundedJson(request: Request): Promise<unknown> {
  if (!request.body) throw new BatchRequestError("请求体不能为空");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BATCH_REQUEST_BYTES) {
        await reader.cancel();
        throw new BatchRequestError("请求体超过256KiB限制");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  let text: string;
  try {
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new BatchRequestError("请求体必须是有效UTF-8 JSON");
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new BatchRequestError("请求格式错误");
  }
}

function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const value = (error as { code?: unknown }).code;
  return typeof value === "string" ? value : undefined;
}

function resultForInvalid(row: PreparedBatchRow): BatchResult {
  return {
    row: row.row,
    status: row.duplicate ? "skipped" : "invalid",
    ...(row.email ? { email: row.email } : {}),
    message: row.duplicate ? "本批次邮箱重复，已跳过" : row.errors.slice(0, 3).join("；"),
  };
}

function createData(userId: string, row: ResolvedAccountBatchRow) {
  return {
    userId,
    name: row.name,
    email: row.email,
    host: row.host,
    port: row.port,
    secure: row.secure,
    authUser: row.authUser,
    authPass: encryptCredential(row.authPass, { userId, purpose: "smtp" }),
    replyTo: row.replyTo,
    dailyLimit: row.dailyLimit,
    hourlyLimit: row.hourlyLimit,
    sendInterval: row.sendInterval,
    weight: row.weight,
    enabled: row.enabled,
  };
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireAuth();
    if (!user?.id) throw new Error("Unauthorized");
    const body = await readBoundedJson(request);
    const prepared = prepareBatchRows(body);
    if (prepared.topLevelErrors.length) {
      return NextResponse.json({ error: prepared.topLevelErrors.slice(0, 5).join("；") }, { status: 400 });
    }

    const selectedGroup = (body as { groupId?: unknown }).groupId;
    const groupId = selectedGroup === undefined ? undefined : await assertAccountGroup(prisma, user.id, selectedGroup);
    // Fail before the first database write when the encryption key is unavailable.
    assertCredentialEncryptionReady();
    const existing = await prisma.account.findMany({
      where: { userId: user.id },
      select: { email: true },
    });
    const existingEmails = new Set(existing.map((account) => normalizeEmail(account.email)));
    const results: BatchResult[] = [];
    let created = 0;
    let skipped = 0;
    let failed = 0;

    for (const row of prepared.rows) {
      if (!row.resolved) {
        const result = resultForInvalid(row);
        results.push(result);
        if (result.status === "skipped") skipped++;
        else failed++;
        continue;
      }
      const email = row.resolved.email;
      if (existingEmails.has(email)) {
        results.push({ row: row.row, status: "skipped", email, message: "发件账号已存在，未覆盖" });
        skipped++;
        continue;
      }
      try {
        const data = createData(user.id, row.resolved);
        const account = await transaction(prisma, async tx => {
          await tx.user.update({ where: { id: user.id }, data: { id: user.id } });
          if (groupId) await assertAccountGroup(tx, user.id, groupId);
          const created = await tx.account.create({ data: { ...data, ...(groupId !== undefined ? { groupId } : {}) } });
          await scheduleAccountCheck(tx, user.id, created.id);
          return created;
        });
        existingEmails.add(email);
        results.push({ row: row.row, status: "created", email, id: account.id, message: "已创建" });
        created++;
      } catch (error) {
        if (errorCode(error) === "P2002") {
          existingEmails.add(email);
          results.push({ row: row.row, status: "skipped", email, message: "发件账号已存在，未覆盖" });
          skipped++;
        } else {
          results.push({ row: row.row, status: "failed", email, message: "保存失败，请稍后重试" });
          failed++;
        }
      }
    }
    const submittedRows = (body as { rows: unknown[] }).rows;
    const secrets = submittedRows.flatMap((row) => {
      if (!row || typeof row !== "object") return [];
      const secret = (row as { authPass?: unknown }).authPass;
      return typeof secret === "string" && secret ? [secret, secret.toLowerCase()] : [];
    });
    const safeResults = results.map((result) => {
      const safe = { ...result };
      if (safe.email && secrets.some((secret) => safe.email!.includes(secret))) delete safe.email;
      return safe;
    });
    return NextResponse.json({ total: prepared.rows.length, created, skipped, failed, results: safeResults });
  } catch (error) {
    if (error instanceof CredentialError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof BatchRequestError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    const err = error as Error;
    if (err?.message === "Unauthorized") return NextResponse.json({ error: "未登录" }, { status: 401 });
    return NextResponse.json({ error: "批量保存发件账号失败" }, { status: 500 });
  }
}
