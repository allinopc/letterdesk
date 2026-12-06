CREATE TABLE "ProxyEndpoint" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "userId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "note" TEXT NOT NULL DEFAULT '',
  "config" TEXT NOT NULL,
  "identityKey" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "version" INTEGER NOT NULL DEFAULT 0,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "ProxyEndpoint_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ProxyEndpoint_id_userId_key" ON "ProxyEndpoint"("id", "userId");
CREATE UNIQUE INDEX "ProxyEndpoint_userId_identityKey_key" ON "ProxyEndpoint"("userId", "identityKey");
CREATE INDEX "ProxyEndpoint_userId_createdAt_idx" ON "ProxyEndpoint"("userId", "createdAt");
ALTER TABLE "Account" ADD COLUMN "proxyId" TEXT REFERENCES "ProxyEndpoint"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "Account_userId_proxyId_idx" ON "Account"("userId", "proxyId");
