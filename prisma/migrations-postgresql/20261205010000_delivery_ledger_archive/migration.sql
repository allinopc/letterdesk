ALTER TABLE "SendRecord" ADD COLUMN "archivedAt" TIMESTAMP(3);
CREATE INDEX "SendRecord_userId_archivedAt_sentAt_idx" ON "SendRecord"("userId", "archivedAt", "sentAt" DESC);
