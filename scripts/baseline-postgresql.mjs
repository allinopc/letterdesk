// Explicit, manual adoption for legacy PostgreSQL databases created by db push.
// Never called by start.mjs; take and restore-test a backup before using this.
import "dotenv/config";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { databaseConfig, projectRoot } from "./deployment-config.mjs";

const require = createRequire(import.meta.url);
let child;
let stopping = false;
let forceStop;
const stop = (signal) => {
  if (stopping) return;
  stopping = true;
  process.exitCode = signal === "SIGINT" ? 130 : 143;
  child?.kill(signal);
  forceStop = setTimeout(() => child?.kill("SIGKILL"), 30_000);
  forceStop.unref();
};
const onTerm = () => stop("SIGTERM");
const onInt = () => stop("SIGINT");
process.on("SIGTERM", onTerm);
process.on("SIGINT", onInt);

try {
  if (process.argv.slice(2).join(" ") !== "--confirm-backup-and-stopped-writes") {
    throw new Error("Usage: node scripts/baseline-postgresql.mjs --confirm-backup-and-stopped-writes (backup restored in isolation; sending and writes stopped)");
  }
  const database = databaseConfig();
  if (database.provider !== "postgresql" || !database.url) {
    throw new Error("Explicit PostgreSQL PRISMA_SCHEMA_FILE and DATABASE_URL are required");
  }
  const env = { ...process.env, PRISMA_SCHEMA_FILE: database.schema, DATABASE_URL: database.url };
  const run = (args) => new Promise((resolve, reject) => {
    child = spawn(process.execPath, [require.resolve("prisma/build/index.js"), ...args], { cwd: projectRoot, env, stdio: "inherit", shell: false });
    child.once("error", () => reject(new Error("Unable to start Prisma CLI")));
    child.once("close", (code, signal) => {
      child = undefined;
      clearTimeout(forceStop);
      resolve(stopping ? process.exitCode : signal ? 1 : code ?? 1);
    });
  });
  console.log("[baseline] verifying live schema matches the committed pre-queue baseline");
  const diffCode = await run(["migrate", "diff", "--from-config-datasource", "--to-schema", path.join(projectRoot, "prisma/migrations-postgresql/baseline.prisma"), "--exit-code"]);
  if (diffCode !== 0 || stopping) {
    process.exitCode = diffCode || process.exitCode || 1;
    console.error("[baseline] schema differs or verification failed; no migration was marked applied");
  } else {
    console.log("[baseline] old schema verified; marking only 0_init as applied");
    process.exitCode = await run(["migrate", "resolve", "--applied", "0_init"]);
    if (process.exitCode === 0) console.log("[baseline] now run prisma migrate deploy to apply pending upgrades; do not resolve queue migrations");
  }
} catch (error) {
  console.error(`[baseline] ${error instanceof Error ? error.message : "failed"}`);
  process.exitCode = 1;
} finally {
  clearTimeout(forceStop);
  process.removeListener("SIGTERM", onTerm);
  process.removeListener("SIGINT", onInt);
}
