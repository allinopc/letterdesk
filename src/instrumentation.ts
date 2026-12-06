export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NEXT_PHASE !== "phase-production-build") {
    const [{ prisma }, { migrateInlineProxies }] = await Promise.all([import("./lib/db"), import("./lib/proxy-library")]);
    await migrateInlineProxies(prisma);
    const { startAccountCheckScheduler } = await import("./lib/account-check-scheduler");
    startAccountCheckScheduler();
    if (process.env.SEND_QUEUE_DISABLED !== "1") {
      const { startSendScanner } = await import("./lib/sender");
      startSendScanner();
    }
  }
}
