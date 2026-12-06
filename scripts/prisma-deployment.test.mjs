import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(project, "node_modules/prisma/build/index.js");
const require = createRequire(import.meta.url);

function fixture(t, provider) {
  // Under node_modules so Prisma config resolves installed dependencies without
  // a Windows junction that can stay locked during fixture cleanup.
  const root = mkdtempSync(path.join(project, "node_modules/.email-prisma-deployment-"));
  if (process.env.DEPLOY_TEST_KEEP_FIXTURES === "1") {
    t.diagnostic(`retained fixture: ${root}`);
  } else {
    t.after(() => rmSync(root, { recursive: true, force: true }));
  }
  mkdirSync(path.join(root, "scripts"));
  cpSync(path.join(project, "prisma"), path.join(root, "prisma"), { recursive: true });
  cpSync(path.join(project, "scripts/deployment-config.mjs"), path.join(root, "scripts/deployment-config.mjs"));
  cpSync(path.join(project, "prisma.config.ts"), path.join(root, "prisma.config.ts"));
  const env = { ...process.env, DATABASE_URL: "", PRISMA_SCHEMA_FILE: provider === "sqlite" ? "prisma/schema.sqlite.prisma" : "prisma/schema.prisma", DOTENV_CONFIG_PATH: path.join(root, "does-not-exist.env"), PRISMA_HIDE_UPDATE_MESSAGE: "1" };
  for (const name of Object.keys(env)) if (name.startsWith("DOTENV_CONFIG_") && name !== "DOTENV_CONFIG_PATH") delete env[name];
  const run = (args) => spawnSync(process.execPath, [cli, ...args], { cwd: root, env, encoding: "utf8", timeout: 60_000 });
  return { root, env, run };
}

for (const provider of ["sqlite", "postgresql"]) {
  test(`${provider}: actual Prisma 7 CLI validate/generate require no database URL`, (t) => {
    const f = fixture(t, provider);
    for (const command of ["validate", "generate"]) {
      const result = f.run([command]);
      assert.equal(result.status, 0, result.stderr || result.stdout);
    }
    assert.equal(existsSync(path.join(f.root, "src/generated/prisma/client.ts")), true);
    const diff = f.run(["migrate", "diff", "--from-empty", "--to-schema", f.env.PRISMA_SCHEMA_FILE, "--script", "--exit-code"]);
    assert.equal(diff.status, 2, diff.stderr || diff.stdout);
    assert.match(diff.stdout, /CREATE TABLE "User"/);
    assert.match(diff.stdout, /"dedupeKey"/);
  });
}

test("SQLite: actual migrate deploy preserves old rows and upgrades legacy sending/schedules", (t) => {
  const f = fixture(t, "sqlite");
  const queueMigration = "20261020120000_durable_send_queue";
  const directory = path.join(f.root, "prisma/migrations");
  // Avoid filesystem deletion: the temporary old config points to a history
  // containing only the first three migration directories and its lock file.
  const legacy = path.join(f.root, "prisma/legacy-migrations");
  mkdirSync(legacy);
  for (const name of readdirSync(directory)) if (name === "migration_lock.toml" || name < queueMigration) cpSync(path.join(directory, name), path.join(legacy, name), { recursive: true });
  const originalConfig = path.join(f.root, "prisma.config.ts");
  const legacyConfig = path.join(f.root, "legacy.config.ts");
  const { writeFileSync } = require("node:fs");
  writeFileSync(legacyConfig, 'import "dotenv/config"; import {defineConfig} from "prisma/config"; export default defineConfig({schema:"prisma/schema.sqlite.prisma",migrations:{path:"prisma/legacy-migrations"},datasource:{url:process.env.DATABASE_URL||""}});');
  f.env.DATABASE_URL = `file:${path.join(f.root, "legacy.db")}`;
  const old = f.run(["migrate", "deploy", "--config", legacyConfig]);
  assert.equal(old.status, 0, old.stderr || old.stdout);
  const Database = require("better-sqlite3");
  let db = new Database(path.join(f.root, "legacy.db"));
  db.exec(`INSERT INTO "User" ("id","email","password","updatedAt") VALUES ('legacy-user','fake@example.invalid','fake-password',CURRENT_TIMESTAMP);
INSERT INTO "Task" ("id","userId","name","status","scheduledAt","updatedAt") VALUES
('sending','legacy-user','Sending','sending',NULL,CURRENT_TIMESTAMP),
('scheduled','legacy-user','Scheduled','draft','2030-01-02T12:00:00Z',CURRENT_TIMESTAMP),
('unzoned','legacy-user','Unzoned','pending','2030-01-02T12:00:00',CURRENT_TIMESTAMP),
('draft','legacy-user','Draft','draft',NULL,CURRENT_TIMESTAMP);
INSERT INTO "SendRecord" ("id","userId","taskId","contactEmail","status") VALUES ('old-record','legacy-user','sending','fake@example.invalid','success');`);
  db.close();
  const upgrade = f.run(["migrate", "deploy", "--config", originalConfig]);
  assert.equal(upgrade.status, 0, upgrade.stderr || upgrade.stdout);
  db = new Database(path.join(f.root, "legacy.db"));
  try {
    const tasks = Object.fromEntries(db.prepare('SELECT * FROM "Task"').all().map((row) => [row.id, row]));
    assert.equal(tasks.sending.leaseOwner, "legacy-recovery");
    assert.ok(tasks.sending.leaseUntil);
    assert.equal(tasks.scheduled.status, "scheduled");
    assert.ok(tasks.scheduled.nextRunAt);
    assert.equal(tasks.unzoned.status, "needs_review");
    assert.equal(tasks.draft.status, "draft");
    const record = db.prepare('SELECT * FROM "SendRecord" WHERE id=?').get("old-record");
    assert.equal(record.status, "success");
    assert.equal(record.dedupeKey, null);
    for (const field of ["smtpCode", "smtpResponseCode", "smtpPhase", "smtpResponse", "smtpMessageId", "deliveryChannel"]) assert.equal(record[field], null, `old rows must not gain fabricated ${field}`);
    assert.equal(db.prepare('SELECT count(*) as n FROM "User"').get().n, 1);
  } finally { db.close(); }
});

test("SQLite: actual migrate deploy supports fresh install and repeated startup", (t) => {
  const f = fixture(t, "sqlite");
  f.env.DATABASE_URL = "file:./isolated.db";
  const first = f.run(["migrate", "deploy"]);
  assert.equal(first.status, 0, first.stderr || first.stdout);
  assert.equal(existsSync(path.join(f.root, "isolated.db")), true);
  const second = f.run(["migrate", "deploy"]);
  assert.equal(second.status, 0, second.stderr || second.stdout);
  assert.match(second.stdout, /No pending migrations/);
  const diff = f.run(["migrate", "diff", "--from-config-datasource", "--to-schema", "prisma/schema.sqlite.prisma", "--exit-code"]);
  assert.equal(diff.status, 0, diff.stderr || diff.stdout);
});
