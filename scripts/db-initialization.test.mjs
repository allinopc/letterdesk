import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const require = createRequire(import.meta.url);
const source = readFileSync(new URL("../src/lib/db.ts", import.meta.url), "utf8");
function loadDatabase(environment) {
  const calls = [];
  class PrismaClient {
    constructor(options) {
      calls.push({ type: "client", options });
      this.account = { count: () => 6 };
    }
    $transaction(work) { assert.ok(this instanceof PrismaClient); return work(this); }
    $disconnect() { assert.ok(this instanceof PrismaClient); return "disconnected"; }
  }
  const loadOptional = (name) => {
    calls.push({ type: "adapter", name });
    if (name === "@prisma/adapter-pg") return { PrismaPg: class { constructor(options) { this.options = options; } } };
    if (name === "@prisma/adapter-better-sqlite3") return { PrismaBetterSqlite3: class { constructor(options) { this.options = options; } } };
    throw new Error("Unexpected optional dependency");
  };
  const input = source.replaceAll("import.meta.url", JSON.stringify(import.meta.url));
  const compiled = ts.transpileModule(input, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  vm.runInNewContext(compiled, {
    exports, process: { env: { ...environment } },
    require: (name) => name === "node:module" ? { createRequire: () => loadOptional } : name === "@/generated/prisma/client" ? { PrismaClient } : require(name),
  });
  return { prisma: exports.prisma, calls };
}

test("offline route imports do not construct Prisma or load either database adapter", () => {
  const { prisma, calls } = loadDatabase({ NODE_ENV: "production" });
  assert.equal(typeof prisma, "object");
  assert.deepEqual(calls, []);
  assert.throws(() => prisma.account, /DATABASE_URL is required/);
  assert.deepEqual(calls, []);
});

for (const [url, adapter] of [
  ["file:/isolated/test.db", "@prisma/adapter-better-sqlite3"],
  ["postgresql://synthetic:password@127.0.0.1/test", "@prisma/adapter-pg"],
]) {
  test(`runtime selects only ${adapter} and preserves Prisma method receivers`, () => {
    const { prisma, calls } = loadDatabase({ NODE_ENV: "production", DATABASE_URL: url });
    assert.deepEqual(calls, []);
    assert.equal(prisma.account.count(), 6);
    assert.equal(prisma.$transaction((tx) => tx.account.count()), 6);
    assert.equal(prisma.$disconnect(), "disconnected");
    assert.deepEqual(calls.filter((call) => call.type === "adapter").map((call) => call.name), [adapter]);
    assert.equal(calls.filter((call) => call.type === "client").length, 1);
  });
}

test("invalid database protocols fail closed before loading a driver", () => {
  const { prisma, calls } = loadDatabase({ NODE_ENV: "production", DATABASE_URL: "https://example.invalid/db" });
  assert.throws(() => prisma.account, /supported SQLite or PostgreSQL/);
  assert.deepEqual(calls, []);
});
