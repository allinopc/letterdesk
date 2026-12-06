import type { PrismaClient, Account, Setting } from "@/generated/prisma/client";
import { assertCredentialEncryptionReady, decryptCredential, encryptCredential } from "./credentials";
import { parseSettings } from "./credential-settings";

export async function migrateCredentials(db: PrismaClient, apply = false) {
  assertCredentialEncryptionReady();
  const result = { accounts: 0, settings: 0, applied: apply };
  let cursor: string | undefined;
  while (true) {
    const rows: Account[] = await db.account.findMany({ orderBy: { id: "asc" }, take: 100, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) });
    if (!rows.length) break;
    for (const row of rows) {
      if (row.authPass.startsWith("enc:")) { decryptCredential(row.authPass, { userId: row.userId, purpose: "smtp" }); continue; }
      if (!row.authPass) continue;
      const encrypted = encryptCredential(row.authPass, { userId: row.userId, purpose: "smtp" });
      if (apply) {
        const changed = await db.account.updateMany({ where: { id: row.id, userId: row.userId, authPass: row.authPass }, data: { authPass: encrypted } });
        result.accounts += changed.count;
      } else result.accounts++;
    }
    cursor = rows[rows.length - 1].id;
  }
  cursor = undefined;
  while (true) {
    const rows: Setting[] = await db.setting.findMany({ orderBy: { id: "asc" }, take: 100, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) });
    if (!rows.length) break;
    for (const row of rows) {
      const settings = parseSettings(row.data);
      if (typeof settings.aiApiKey !== "string" || !settings.aiApiKey) continue;
      if (settings.aiApiKey.startsWith("enc:")) { decryptCredential(settings.aiApiKey, { userId: row.userId, purpose: "ai" }); continue; }
      settings.aiApiKey = encryptCredential(settings.aiApiKey, { userId: row.userId, purpose: "ai" });
      if (apply) {
        const changed = await db.setting.updateMany({ where: { id: row.id, userId: row.userId, data: row.data }, data: { data: JSON.stringify(settings) } });
        result.settings += changed.count;
      } else result.settings++;
    }
    cursor = rows[rows.length - 1].id;
  }
  return result;
}
