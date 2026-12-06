import type { PrismaClient } from "@/generated/prisma/client";
import { randomInt } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

function isTransactionConflict(error: unknown, seen = new Set<object>()): boolean {
  if (!error || typeof error !== "object" || seen.has(error)) return false;
  seen.add(error);
  const detail = error as Record<string, unknown>;
  for (const code of [detail.code, detail.originalCode]) {
    if (typeof code === "string" &&
        (/^P(?:1008|2028|2034)$/.test(code) || /^SQLITE_(?:BUSY|LOCKED)(?:_|$)/.test(code))) return true;
  }
  // Driver adapters may wrap SQLITE_BUSY under meta.driverAdapterError.cause.
  return [detail.cause, detail.meta, detail.driverAdapterError].some((cause) => isTransactionConflict(cause, seen));
}

type ContactValues = {
  name?: string | null;
  tags?: string;
  variables?: string;
  customer?: string | null;
};

/** Serializes ungrouped imports across requests/processes without a schema migration. */
export async function importContactWithOutcome(
  db: PrismaClient,
  userId: string,
  email: string,
  create: ContactValues,
  update: ContactValues,
  groupId: string | null = null,
) {
  const deadline = Date.now() + 10000;
  let lastConflict: unknown;
  for (let attempt = 0; ; attempt++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw lastConflict ?? new Error("联系人导入事务等待超时");
    try {
      return await db.$transaction(async (tx) => {
        // A real write holds the PG user-row lock / SQLite writer lock until commit.
        // SQLite's adapter must use a short busy timeout so this event loop can commit.
        await tx.user.update({ where: { id: userId }, data: { id: userId } });
        const existing = await tx.contact.findFirst({
          where: { userId, email, groupId },
          orderBy: { id: "asc" },
        });
        if (existing) {
          const changed = Object.entries(update).some(([key, value]) => value !== undefined && existing[key as keyof typeof existing] !== value);
          if (!changed) return { contact: existing, outcome: "unchanged" as const };
          return { contact: await tx.contact.update({ where: { id: existing.id, userId, groupId }, data: update }), outcome: "updated" as const };
        }
        return { contact: await tx.contact.create({ data: { ...create, userId, email, groupId } }), outcome: "created" as const };
      }, { maxWait: Math.max(1, Math.floor(remaining / 2)), timeout: Math.max(1, Math.floor(remaining / 2)) });
    } catch (error) {
      // Retry only after $transaction has rolled back and released its database lock.
      const backoff = randomInt(10, 81);
      if (attempt >= 8 || !isTransactionConflict(error) || Date.now() + backoff >= deadline) throw error;
      lastConflict = error;
      await delay(backoff);
    }
  }
}

export async function importUngroupedContact(db: PrismaClient, userId: string, email: string, create: ContactValues, update: ContactValues) {
  return (await importContactWithOutcome(db, userId, email, create, update)).contact;
}
