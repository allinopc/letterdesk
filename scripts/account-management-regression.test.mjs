import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

await test("retired AI introduction endpoint is unavailable and does not need authentication or call external AI", async () => {
  const route = await import("../src/app/api/ai/intro-letter/route.ts");
  const previous = globalThis.fetch; let outbound = 0; globalThis.fetch = async () => { outbound++; throw new Error("must not call external service"); };
  try {
    const response = await route.POST();
    assert.equal(response.status, 410); assert.match((await response.json()).error, /移除|停用/); assert.equal(outbound, 0);
    const contacts = readFileSync(new URL("../src/app/contacts/page.tsx", import.meta.url), "utf8");
    assert.equal(/\/ai-intro|AI介绍信|为.*写AI/.test(contacts), false);
    const settings = readFileSync(new URL("../src/app/settings/page.tsx", import.meta.url), "utf8");
    assert.equal(settings.includes("AI 写作设置"), false);
    assert.equal(readFileSync(new URL("../src/lib/ai.ts", import.meta.url), "utf8").includes("generateIntroLetter"), false);
  } finally { globalThis.fetch = previous; }
});

await test("connection reset, network timeout and temporary DNS errors remain unknown rather than invalidating an account", async () => {
  process.env.JWT_SECRET = "synthetic-account-management-secret-at-least-32";
  const { safeConnectionCheck } = await import("../src/lib/account-check.ts");
  const account = { id: "a", userId: "u", email: "sender@example.invalid", host: "smtp.example.invalid", port: 465, secure: true, authUser: "synthetic", authPass: "synthetic" };
  for (const code of ["ETIMEDOUT", "ECONNRESET", "EPIPE", "EAI_AGAIN", "ENETUNREACH"]) {
    const result = safeConnectionCheck(account, { success: false, status: "failed", uncertain: false, smtp: { phase: "CONNECT", code } });
    assert.equal(result.state, "unknown", code);
  }
  assert.equal(safeConnectionCheck(account, { success: false, status: "failed", uncertain: false, smtp: { phase: "AUTH", code: "EAUTH", responseCode: 535 } }).state, "failed");
  assert.equal(safeConnectionCheck(account, { success: false, status: "failed", uncertain: false, smtp: { phase: "AUTH", code: "EAUTH", responseCode: 454 } }).state, "unknown");
});
