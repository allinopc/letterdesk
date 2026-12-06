import assert from "node:assert/strict";
import { test } from "node:test";

await test("task preflight shares recipient exclusions and reports actual rules without a score", async () => {
  const { selectRecipients } = await import("../src/lib/send-queue/plan.ts");
  const contacts = [
    { id: "1", email: "blocked@example.test", tags: '["keep"]' },
    { id: "2", email: "skip@example.test", tags: "[]" },
    { id: "3", email: " FIRST@example.test ", tags: '["keep"]' },
    { id: "4", email: "first@example.test", tags: '["keep"]' },
    { id: "5", email: "invalid", tags: '["keep"]' },
  ];
  const result = selectRecipients(contacts, [{ type: "email", value: "blocked@example.test" }], ["keep"]);
  assert.deepEqual(result.summary, { matched: 5, eligible: 1, duplicate: 1, blacklisted: 1, tagExcluded: 1, invalid: 1 });
  assert.equal(result.recipients[0].email.trim().toLowerCase(), "first@example.test");
});

await test("preview confirmation tokens bind account, content, recipient state, identity and expire", async () => {
  process.env.JWT_SECRET = "synthetic-task-preflight-key-at-least-32-characters";
  const { issuePreviewToken, validatePreviewToken } = await import("../src/lib/task-preflight.ts");
  const now = new Date("2026-12-04T10:00:00Z");
  const token = issuePreviewToken("owner", "digest-a", now);
  assert.equal(validatePreviewToken(token, "owner", "digest-a", now), true);
  assert.equal(validatePreviewToken(token, "foreign", "digest-a", now), false);
  assert.equal(validatePreviewToken(token, "owner", "digest-b", now), false);
  assert.equal(validatePreviewToken(token + "x", "owner", "digest-a", now), false);
  assert.equal(validatePreviewToken(token, "owner", "digest-a", new Date(+now + 11 * 60 * 1000)), false);
});
