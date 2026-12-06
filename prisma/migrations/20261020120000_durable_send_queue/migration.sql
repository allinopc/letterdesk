-- Additive SQLite migration. Existing records and tracking IDs are preserved.
ALTER TABLE "Account" ADD COLUMN "hourlySent" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Account" ADD COLUMN "hourlyWindow" TEXT;
ALTER TABLE "Account" ADD COLUMN "quotaVersion" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Account" ADD COLUMN "nextAvailableAt" DATETIME;
ALTER TABLE "Account" ADD COLUMN "sendOwner" TEXT;
ALTER TABLE "Account" ADD COLUMN "sendLeaseUntil" DATETIME;
ALTER TABLE "Task" ADD COLUMN "nextRunAt" DATETIME;
ALTER TABLE "Task" ADD COLUMN "leaseOwner" TEXT;
ALTER TABLE "Task" ADD COLUMN "leaseUntil" DATETIME;
ALTER TABLE "Task" ADD COLUMN "snapshotAt" DATETIME;
ALTER TABLE "Task" ADD COLUMN "accountCursor" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Task" ADD COLUMN "unknownCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "SendRecord" ADD COLUMN "dedupeKey" TEXT;
ALTER TABLE "SendRecord" ADD COLUMN "payload" TEXT;
ALTER TABLE "SendRecord" ADD COLUMN "variablesSnapshot" TEXT;
ALTER TABLE "SendRecord" ADD COLUMN "attemptOwner" TEXT;
CREATE UNIQUE INDEX "SendRecord_dedupeKey_key" ON "SendRecord"("dedupeKey");
CREATE INDEX "Task_status_nextRunAt_idx" ON "Task"("status", "nextRunAt");
CREATE INDEX "Task_leaseUntil_idx" ON "Task"("leaseUntil");
CREATE INDEX "SendRecord_taskId_status_idx" ON "SendRecord"("taskId", "status");
-- A pre-migration running task is an explicit send intent; recovery treats its in-flight rows as unknown.
UPDATE "Task" SET "leaseOwner" = 'legacy-recovery', "leaseUntil" = '1970-01-01 00:00:00' WHERE "status" = 'sending';
-- Explicit legacy schedules with a timezone can resume. Unzoned legacy local times require review.
UPDATE "Task" SET "status" = 'scheduled', "nextRunAt" = datetime("scheduledAt")
WHERE "status" IN ('draft', 'pending') AND "scheduledAt" IS NOT NULL
AND julianday("scheduledAt") IS NOT NULL
AND ("scheduledAt" GLOB '*Z' OR "scheduledAt" GLOB '*[+-][0-9][0-9]:[0-9][0-9]');
UPDATE "Task" SET "status" = 'needs_review'
WHERE "status" IN ('draft', 'pending') AND "scheduledAt" IS NOT NULL;
-- Ordinary pending/draft tasks without schedules are intentionally not auto-enqueued.
