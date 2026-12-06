// Run with Node >=22.22: node --import ./scripts/typescript-loader.mjs scripts/migrate-credentials.mjs [--apply]
// Defaults to dry-run. Supply DATABASE_URL and CREDENTIAL_ENCRYPTION_KEY through the environment.
import { migrateCredentials } from "../src/lib/credential-migration.ts";

if (!process.env.DATABASE_URL || !process.argv.slice(2).every((arg) => arg === "--apply")) {
  console.error("请显式设置 DATABASE_URL；仅支持 --apply 参数，默认仅检查，不写入。");
  process.exitCode = 1;
} else {
  const { prisma } = await import("../src/lib/db.ts");
  try {
    console.log(JSON.stringify(await migrateCredentials(prisma, process.argv.includes("--apply"))));
  } catch {
    console.error("凭据迁移失败，请检查配置及数据库，修复后可安全重跑。未输出任何凭据。");
    process.exitCode = 1;
  } finally { await prisma.$disconnect(); }
}
