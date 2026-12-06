ALTER TABLE "SendRecord" ADD COLUMN "archivedAt" DATETIME;
CREATE INDEX "SendRecord_userId_archivedAt_sentAt_idx" ON "SendRecord"("userId", "archivedAt", "sentAt" DESC);
