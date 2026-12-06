import { prisma } from "./db";
import { checkSavedAccount } from "./account-check";
import type { PrismaClient } from "@/generated/prisma/client";

const PROCESS_LIMIT = 2;
const SCAN_INTERVAL_MS = 30_000;

type SchedulerOptions = {
  db: PrismaClient;
  check: typeof checkSavedAccount;
  now?: () => Date;
  intervalMs?: number;
  concurrency?: number;
};

export function createAccountCheckScheduler({ db, check, now = () => new Date(), intervalMs = SCAN_INTERVAL_MS, concurrency = PROCESS_LIMIT }: SchedulerOptions) {
  const active = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let started = false;
  let scanning = false;

  async function claim(account: { id: string; userId: string; nextCheckAt: Date | null }) {
    const currentTime = now();
    const settings = await db.accountCheckSettings.findUnique({ where: { userId: account.userId } });
    if (!settings?.periodicEnabled) return false;
    const delay = Math.max(15, Math.min(1440, settings.intervalMinutes));
    const claimed = await db.account.updateMany({
      where: {
        id: account.id,
        userId: account.userId,
        user: { accountCheckSettings: { is: { periodicEnabled: true } } },
        nextCheckAt: account.nextCheckAt,
        OR: [{ enabled: true }, { disabledByCheck: true }],
        AND: [{ nextCheckAt: { lte: currentTime } }],
      },
      data: { nextCheckAt: new Date(currentTime.getTime() + delay * 60_000) },
    });
    return claimed.count === 1;
  }

  async function runOne(account: { id: string; userId: string; nextCheckAt: Date | null }) {
    const key = `${account.userId}:${account.id}`;
    try {
      if (!await claim(account)) return;
      await check(db, account.userId, account.id, { automatic: true });
    } catch {
      // A later bounded scan retries after transient database and SMTP errors.
    } finally {
      active.delete(key);
    }
  }

  async function scan() {
    if (scanning) return;
    scanning = true;
    try {
      const room = concurrency - active.size;
      if (room <= 0) return;
      const currentTime = now();
      const accounts = await db.account.findMany({
        where: {
          nextCheckAt: { lte: currentTime },
          user: { accountCheckSettings: { is: { periodicEnabled: true } } },
          OR: [{ enabled: true }, { disabledByCheck: true }],
        },
        orderBy: { nextCheckAt: "asc" },
        take: Math.max(room * 4, 8),
        select: { id: true, userId: true, nextCheckAt: true },
      });
      for (const account of accounts) {
        if (active.size >= concurrency) break;
        const key = `${account.userId}:${account.id}`;
        if (active.has(key)) continue;
        active.add(key);
        void runOne(account);
      }
    } catch {
      // A later bounded scan retries after transient database failures.
    } finally {
      scanning = false;
      if (started) {
        timer = setTimeout(() => { void scan(); }, intervalMs);
        timer.unref?.();
      }
    }
  }

  return {
    scan,
    stop() { started = false; if (timer) clearTimeout(timer); timer = null; },
    start() { if (started) return; started = true; void scan(); },
    get activeCount() { return active.size; },
  };
}

const scheduler = createAccountCheckScheduler({ db: prisma, check: checkSavedAccount });
export function startAccountCheckScheduler() {
  if (process.env.SEND_QUEUE_DISABLED === "1" || process.env.ACCOUNT_CHECK_DISABLED === "1") return;
  scheduler.start();
}
