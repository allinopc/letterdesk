import assert from "node:assert/strict";
import { test } from "node:test";

const { DEFAULT_ACCOUNT_CHECK_POLICY, parseAccountCheckPolicy } = await import("../src/lib/account-check-policy.ts");

test("account check policy defaults periodic checks off without external connection", () => {
  assert.deepEqual(DEFAULT_ACCOUNT_CHECK_POLICY, {
    checkAfterSave: true,
    autoEnableOnPass: true,
    periodicEnabled: false,
    intervalMinutes: 60,
  });
});

test("account check policy accepts only strict booleans and 15 to 1440 minute intervals", () => {
  assert.deepEqual(parseAccountCheckPolicy(DEFAULT_ACCOUNT_CHECK_POLICY), DEFAULT_ACCOUNT_CHECK_POLICY);
  for (const invalid of [
    null,
    [],
    { ...DEFAULT_ACCOUNT_CHECK_POLICY, checkAfterSave: 1 },
    { ...DEFAULT_ACCOUNT_CHECK_POLICY, autoEnableOnPass: "true" },
    { ...DEFAULT_ACCOUNT_CHECK_POLICY, periodicEnabled: 0 },
    { ...DEFAULT_ACCOUNT_CHECK_POLICY, intervalMinutes: 14 },
    { ...DEFAULT_ACCOUNT_CHECK_POLICY, intervalMinutes: 1441 },
    { ...DEFAULT_ACCOUNT_CHECK_POLICY, intervalMinutes: 15.5 },
    { ...DEFAULT_ACCOUNT_CHECK_POLICY, intervalMinutes: "60" },
  ]) assert.equal(parseAccountCheckPolicy(invalid), null);
});
