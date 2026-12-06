CREATE TABLE "AccountGroup" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AccountGroup_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "AccountGroup_userId_name_key" ON "AccountGroup"("userId", "name");
ALTER TABLE "AccountGroup" ADD CONSTRAINT "AccountGroup_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE TABLE "AccountCheckSettings" (
  "userId" TEXT NOT NULL,
  "checkAfterSave" BOOLEAN NOT NULL DEFAULT true,
  "autoEnableOnPass" BOOLEAN NOT NULL DEFAULT true,
  "periodicEnabled" BOOLEAN NOT NULL DEFAULT false,
  "intervalMinutes" INTEGER NOT NULL DEFAULT 60,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AccountCheckSettings_pkey" PRIMARY KEY ("userId")
);
ALTER TABLE "AccountCheckSettings" ADD CONSTRAINT "AccountCheckSettings_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Account" ADD COLUMN "disabledByCheck" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Account" ADD COLUMN "nextCheckAt" TIMESTAMP(3);
ALTER TABLE "Account" ADD COLUMN "groupId" TEXT;
ALTER TABLE "Account" ADD CONSTRAINT "Account_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "AccountGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "Account_userId_groupId_idx" ON "Account"("userId", "groupId");
CREATE INDEX "Account_nextCheckAt_idx" ON "Account"("nextCheckAt");
