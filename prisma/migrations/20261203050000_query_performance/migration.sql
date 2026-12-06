-- Tenant-scoped list/order and time-range access paths. No data changes.
CREATE INDEX "Contact_userId_createdAt_idx" ON "Contact"("userId", "createdAt" DESC);
CREATE INDEX "Contact_userId_groupId_email_idx" ON "Contact"("userId", "groupId", "email");
CREATE INDEX "SendRecord_userId_sentAt_idx" ON "SendRecord"("userId", "sentAt" DESC);
