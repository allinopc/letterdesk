-- Additive PostgreSQL migration generated from the old baseline to the durable queue schema.
-- Existing rows and tracking IDs are retained; nullable dedupe keys allow historical duplicates.
ALTER TABLE "Account" ADD COLUMN "hourlySent" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "hourlyWindow" TEXT,
ADD COLUMN "nextAvailableAt" TIMESTAMP(3),
ADD COLUMN "quotaVersion" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "sendLeaseUntil" TIMESTAMP(3),
ADD COLUMN "sendOwner" TEXT;

ALTER TABLE "Task" ADD COLUMN "accountCursor" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "leaseOwner" TEXT,
ADD COLUMN "leaseUntil" TIMESTAMP(3),
ADD COLUMN "nextRunAt" TIMESTAMP(3),
ADD COLUMN "snapshotAt" TIMESTAMP(3),
ADD COLUMN "unknownCount" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "SendRecord" ADD COLUMN "attemptOwner" TEXT,
ADD COLUMN "dedupeKey" TEXT,
ADD COLUMN "payload" TEXT,
ADD COLUMN "variablesSnapshot" TEXT;

CREATE INDEX "Task_status_nextRunAt_idx" ON "Task"("status", "nextRunAt");
CREATE INDEX "Task_leaseUntil_idx" ON "Task"("leaseUntil");
CREATE UNIQUE INDEX "SendRecord_dedupeKey_key" ON "SendRecord"("dedupeKey");
CREATE INDEX "SendRecord_taskId_status_idx" ON "SendRecord"("taskId", "status");

-- A pre-upgrade running task represents explicit intent; in-flight outcomes require review.
UPDATE "Task" SET "leaseOwner" = 'legacy-recovery', "leaseUntil" = TIMESTAMP '1970-01-01 00:00:00'
WHERE "status" = 'sending';

-- Invalid or unzoned legacy schedules must never silently become immediate sends.
DO $$
DECLARE item RECORD;
BEGIN
  FOR item IN SELECT "id", "scheduledAt" FROM "Task"
    WHERE "status" IN ('draft', 'pending') AND "scheduledAt" IS NOT NULL
  LOOP
    IF item."scheduledAt" ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$' THEN
      BEGIN
        UPDATE "Task" SET "status" = 'scheduled',
          "nextRunAt" = item."scheduledAt"::timestamptz AT TIME ZONE 'UTC'
        WHERE "id" = item."id";
      EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format OR invalid_parameter_value THEN
        UPDATE "Task" SET "status" = 'needs_review' WHERE "id" = item."id";
      END;
    ELSE
      UPDATE "Task" SET "status" = 'needs_review' WHERE "id" = item."id";
    END IF;
  END LOOP;
END $$;
