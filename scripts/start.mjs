// Production entrypoint: validate configuration, deploy migrations, then start Next.
import "dotenv/config";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { projectRoot, validateStartup } from "./deployment-config.mjs";

const require = createRequire(import.meta.url);
let child;
let stoppingSignal;
let forceStop;

function stop(signal) {
  if (stoppingSignal) return;
  stoppingSignal = signal;
  process.exitCode = signal === "SIGINT" ? 130 : 143;
  if (child) {
    console.log(`[start] forwarding ${signal}; waiting for child exit`);
    child.kill(signal);
    forceStop = setTimeout(() => child?.kill("SIGKILL"), 30_000);
    forceStop.unref();
  }
}

const onTerm = () => stop("SIGTERM");
const onInt = () => stop("SIGINT");
process.on("SIGTERM", onTerm);
process.on("SIGINT", onInt);

async function run(entrypoint, args, env, stage) {
  if (stoppingSignal) return process.exitCode;
  console.log(`[start] ${stage}`);
  return new Promise((resolve, reject) => {
    child = spawn(process.execPath, [entrypoint, ...args], {
      cwd: projectRoot,
      env,
      stdio: "inherit",
      shell: false,
    });
    child.once("error", () => reject(new Error(`${stage}: could not spawn child process`)));
    child.once("close", (code, signal) => {
      child = undefined;
      clearTimeout(forceStop);
      if (stoppingSignal) return resolve(process.exitCode);
      if (signal) return reject(new Error(`${stage}: terminated by ${signal}`));
      resolve(code ?? 1);
    });
  });
}

try {
  const config = validateStartup();
  const env = {
    ...process.env,
    DATABASE_URL: config.url,
    PRISMA_SCHEMA_FILE: config.schema,
    PORT: config.port,
  };
  const migrationCode = await run(
    require.resolve("prisma/build/index.js"),
    ["migrate", "deploy", "--schema", config.schema],
    env,
    `migrate deploy (${config.provider})`,
  );
  if (migrationCode !== 0 || stoppingSignal) {
    process.exitCode = migrationCode || process.exitCode || 1;
    if (!stoppingSignal) console.error("[start] migration failed; server was not started");
  } else {
    process.exitCode = await run(
      require.resolve("next/dist/bin/next"),
      ["start", "-p", config.port],
      env,
      "next start",
    );
  }
} catch (error) {
  console.error(`[start] ${error instanceof Error ? error.message : "startup failed"}`);
  process.exitCode = 1;
} finally {
  clearTimeout(forceStop);
  process.removeListener("SIGTERM", onTerm);
  process.removeListener("SIGINT", onInt);
}
