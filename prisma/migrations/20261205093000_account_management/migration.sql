CREATE TABLE "AccountGroup" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "userId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "AccountGroup_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "AccountGroup_userId_name_key" ON "AccountGroup"("userId", "name");
CREATE TABLE "AccountCheckSettings" (
  "userId" TEXT NOT NULL PRIMARY KEY,
  "checkAfterSave" BOOLEAN NOT NULL DEFAULT true,
  "autoEnableOnPass" BOOLEAN NOT NULL DEFAULT true,
  "periodicEnabled" BOOLEAN NOT NULL DEFAULT false,
  "intervalMinutes" INTEGER NOT NULL DEFAULT 60,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "AccountCheckSettings_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
ALTER TABLE "Account" ADD COLUMN "disabledByCheck" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Account" ADD COLUMN "nextCheckAt" DATETIME;
ALTER TABLE "Account" ADD COLUMN "groupId" TEXT REFERENCES "AccountGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "Account_userId_groupId_idx" ON "Account"("userId", "groupId");
CREATE INDEX "Account_nextCheckAt_idx" ON "Account"("nextCheckAt");
