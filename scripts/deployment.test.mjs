import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { databaseConfig } from "./deployment-config.mjs";

const require = createRequire(import.meta.url);
const scripts = path.dirname(fileURLToPath(import.meta.url));
const valid = {
  JWT_SECRET: "test-jwt-secret-at-least-32-characters",
  CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  PRISMA_SCHEMA_FILE: "prisma/schema.sqlite.prisma",
  DATABASE_URL: "file:./data/test.db",
  PORT: "5051",
};

function fixture(t, overrides = {}, dotenv = false) {
  const root = mkdtempSync(path.join(tmpdir(), "email-deployment-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ["scripts", "prisma", "src/generated/prisma/internal", "node_modules/prisma/build", "node_modules/next/dist/bin"]) {
    mkdirSync(path.join(root, dir), { recursive: true });
  }
  for (const name of ["start.mjs", "deployment-config.mjs", "baseline-postgresql.mjs"]) cpSync(path.join(scripts, name), path.join(root, "scripts", name));
  const dotenvRoot = path.resolve(path.dirname(require.resolve("dotenv")), "..");
  cpSync(dotenvRoot, path.join(root, "node_modules/dotenv"), { recursive: true });
  writeFileSync(path.join(root, "prisma/schema.sqlite.prisma"), 'datasource db {\n provider = "sqlite"\n}\n');
  writeFileSync(path.join(root, "prisma/schema.prisma"), 'datasource db {\n provider = "postgresql"\n}\n');
  const generatedProvider = overrides.PRISMA_SCHEMA_FILE === "prisma/schema.prisma" ? "postgresql" : "sqlite";
  writeFileSync(path.join(root, "src/generated/prisma/internal/class.ts"), JSON.stringify({ activeProvider: generatedProvider }));
  const event = "require('node:fs').appendFileSync(process.env.DEPLOY_TEST_EVENTS, JSON.stringify({stage, args:process.argv.slice(2), schema:process.env.PRISMA_SCHEMA_FILE, url:process.env.DATABASE_URL, port:process.env.PORT})+'\\n');";
  writeFileSync(path.join(root, "node_modules/prisma/build/index.js"), `const stage='migrate';${event}process.exit(Number(process.env.DEPLOY_TEST_MIGRATION_EXIT||0));`);
  writeFileSync(path.join(root, "node_modules/next/dist/bin/next.js"), `const stage='next';${event}process.exit(Number(process.env.DEPLOY_TEST_NEXT_EXIT||0));`);
  const env = { ...process.env, ...valid, ...overrides, DEPLOY_TEST_EVENTS: path.join(root, "events.jsonl") };
  // Do not let inherited dotenv options point to a real user file.
  for (const name of Object.keys(env)) if (name.startsWith("DOTENV_CONFIG_")) delete env[name];
  if (dotenv) {
    writeFileSync(path.join(root, ".env"), Object.entries(valid).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join("\n"));
    for (const name of Object.keys(valid)) delete env[name];
  }
  const events = () => {
    try { return readFileSync(env.DEPLOY_TEST_EVENTS, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse); }
    catch (error) { if (error.code === "ENOENT") return []; throw error; }
  };
  const run = (args = []) => spawnSync(process.execPath, [...args, path.join(root, "scripts/start.mjs")], { cwd: root, env, encoding: "utf8", timeout: 10_000 });
  return { root, env, events, run };
}

for (const [name, overrides, message] of [
  ["missing JWT", { JWT_SECRET: "" }, /JWT_SECRET/],
  ["short JWT", { JWT_SECRET: "short" }, /JWT_SECRET/],
  ["missing encryption key", { CREDENTIAL_ENCRYPTION_KEY: "" }, /CREDENTIAL_ENCRYPTION_KEY/],
  ["noncanonical encryption key", { CREDENTIAL_ENCRYPTION_KEY: "a".repeat(44) }, /CREDENTIAL_ENCRYPTION_KEY/],
  ["reused encryption key", { JWT_SECRET: valid.CREDENTIAL_ENCRYPTION_KEY }, /independent/],
  ["missing database URL", { DATABASE_URL: "" }, /DATABASE_URL/],
  ["provider mismatch", { DATABASE_URL: "postgresql://test:fake@127.0.0.1:5432/test" }, /SQLite/],
  ["postgres schema with SQLite URL", { PRISMA_SCHEMA_FILE: "prisma/schema.prisma" }, /PostgreSQL/],
  ["invalid port", { PORT: "5051; touch injected" }, /PORT/],
  ["out of range port", { PORT: "65536" }, /PORT/],
  ["zero port", { PORT: "0" }, /PORT/],
]) {
  test(`${name} exits before migration or server`, (t) => {
    const f = fixture(t, overrides);
    const result = f.run();
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, message);
    assert.deepEqual(f.events(), []);
  });
}

test("real entrypoint loads .env and starts only after SQLite migrate deploy", (t) => {
  const f = fixture(t, {}, true);
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  const events = f.events();
  assert.deepEqual(events.map((event) => event.stage), ["migrate", "next"]);
  assert.deepEqual(events[0].args, ["migrate", "deploy", "--schema", path.join(f.root, "prisma/schema.sqlite.prisma")]);
  assert.deepEqual(events[1].args, ["start", "-p", "5051"]);
  assert.equal(events[0].url, `file:${path.join(f.root, "data/test.db")}`);
});

test("PostgreSQL startup uses migrate deploy and the PG migration directory", (t) => {
  const overrides = { PRISMA_SCHEMA_FILE: "prisma/schema.prisma", DATABASE_URL: "postgresql://test:fake@127.0.0.1:5432/test" };
  const f = fixture(t, overrides);
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  const config = databaseConfig({ ...valid, ...overrides }, f.root);
  assert.equal(config.migrations, path.join(f.root, "prisma/migrations-postgresql"));
  assert.deepEqual(f.events()[0].args.slice(0, 2), ["migrate", "deploy"]);
  assert.equal(f.events()[0].schema, config.schema);
});

test("failed migration propagates exit code and never starts Next", (t) => {
  const f = fixture(t, { DEPLOY_TEST_MIGRATION_EXIT: "17" });
  const result = f.run();
  assert.equal(result.status, 17, result.stderr);
  assert.deepEqual(f.events().map((event) => event.stage), ["migrate"]);
  assert.match(result.stderr, /server was not started/);
});

test("generated client provider mismatch blocks migration and Next", (t) => {
  const f = fixture(t);
  writeFileSync(path.join(f.root, "src/generated/prisma/internal/class.ts"), JSON.stringify({ activeProvider: "postgresql" }));
  const result = f.run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Generated Prisma client provider/);
  assert.deepEqual(f.events(), []);
});

test("Next exit code is preserved", (t) => {
  const f = fixture(t, { DEPLOY_TEST_NEXT_EXIT: "23" });
  assert.equal(f.run().status, 23);
});

for (const phase of ["migrate", "next"]) {
  test(`SIGTERM during ${phase} is forwarded and startup waits for child close`, async (t) => {
    const f = fixture(t);
    const preload = path.join(f.root, "signal-preload.cjs");
    // Windows does not deliver POSIX SIGTERM handlers via kill; emit it inside the
    // real entrypoint process and mock spawn's lifecycle to verify forwarding/wait.
    writeFileSync(preload, `
const {EventEmitter}=require('node:events');
const fs=require('node:fs');
const cp=require('node:child_process');
const record=value=>fs.appendFileSync(process.env.DEPLOY_TEST_EVENTS,JSON.stringify(value)+'\\n');
cp.spawn=(command,args,options)=>{
  const stage=args[0].includes('prisma')?'migrate':'next';
  record({stage,shell:options.shell});
  const child=new EventEmitter();
  child.kill=signal=>{record({forwarded:signal});setTimeout(()=>{record({closed:true});child.emit('close',null,signal)},60);return true};
  setTimeout(()=>{if(stage===${JSON.stringify(phase)})process.emit('SIGTERM');else child.emit('close',0,null)},10);
  return child;
};
require('node:module').syncBuiltinESMExports();
`);
    const result = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ["--require", preload, path.join(f.root, "scripts/start.mjs")], { cwd: f.root, env: f.env, stdio: "pipe" });
      let stderr = "";
      child.stderr.on("data", (data) => { stderr += data; });
      const timer = setTimeout(() => { child.kill(); reject(new Error("startup did not terminate")); }, 5_000);
      child.once("error", reject);
      child.once("close", (code) => { clearTimeout(timer); resolve({ code, stderr }); });
    });
    assert.equal(result.code, 143, result.stderr);
    const events = f.events();
    assert.deepEqual(events.filter((event) => event.stage).map((event) => event.stage), phase === "migrate" ? ["migrate"] : ["migrate", "next"]);
    assert.ok(events.filter((event) => event.stage).every((event) => event.shell === false));
    assert.deepEqual(events.slice(-2), [{ forwarded: "SIGTERM" }, { closed: true }]);
  });
}

for (const diffCode of [0, 1, 2]) {
  test(`manual PG baseline diff exit ${diffCode} ${diffCode === 0 ? "resolves old migration only" : "never resolves migration"}`, (t) => {
    const f = fixture(t, { PRISMA_SCHEMA_FILE: "prisma/schema.prisma", DATABASE_URL: "postgresql://test:fake@127.0.0.1:5432/test" });
    writeFileSync(path.join(f.root, "node_modules/prisma/build/index.js"), `const fs=require('node:fs');const args=process.argv.slice(2);fs.appendFileSync(process.env.DEPLOY_TEST_EVENTS,JSON.stringify({args})+'\\n');process.exit(args[1]==='diff'?${diffCode}:0);`);
    const result = spawnSync(process.execPath, [path.join(f.root, "scripts/baseline-postgresql.mjs"), "--confirm-backup-and-stopped-writes"], { cwd: f.root, env: f.env, encoding: "utf8", timeout: 5_000 });
    assert.equal(result.status, diffCode, result.stderr);
    const events = f.events();
    assert.equal(events.length, diffCode === 0 ? 2 : 1);
    assert.deepEqual(events[0].args.slice(0, 3), ["migrate", "diff", "--from-config-datasource"]);
    if (diffCode === 0) assert.deepEqual(events[1].args, ["migrate", "resolve", "--applied", "0_init"]);
  });
}

test("offline Prisma configuration has no placeholder connection URL", (t) => {
  const f = fixture(t);
  const config = databaseConfig({ DATABASE_URL: "", PRISMA_SCHEMA_FILE: "prisma/schema.prisma" }, f.root);
  assert.equal(config.url, undefined);
  assert.equal(config.provider, "postgresql");
});
