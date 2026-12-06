import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

const run = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
for (const scenario of [
  { zone: "Asia/Shanghai", now: "2026-12-03T04:00:00Z" },
  { zone: "America/New_York", now: "2026-03-10T12:00:00Z" },
  { zone: "America/New_York", now: "2026-11-03T12:00:00Z" },
]) {
  test(`read optimizations preserve original responses in ${scenario.zone} at ${scenario.now}`, async () => {
    const result = await run(process.execPath, [
      "--import", pathToFileURL(resolve(root, "scripts/db-test-loader.mjs")).href,
      resolve(root, "scripts/performance-workload.mjs"),
    ], {
      cwd: root,
      env: { ...process.env, PERF_TIMEZONE: scenario.zone, PERF_NOW: scenario.now,
        PERF_VALIDATE: "1", PERF_RECORDS: "1200", PERF_CONTACTS: "400", PERF_IMPLEMENTATION: "after",
        PERF_OUTPUT: "", PERF_COMPARE: "", PERF_SOURCE_ROOT: "src" },
      timeout: 60000,
      maxBuffer: 2 * 1024 * 1024,
    });
    const verification = result.stdout.split(/\r?\n/).find((line) => line.startsWith('{"verification"'));
    assert.ok(verification, result.stdout);
    assert.deepEqual(JSON.parse(verification), { verification: "passed", cases: 12, timezone: scenario.zone, fixedNow: scenario.now });
  });
}
