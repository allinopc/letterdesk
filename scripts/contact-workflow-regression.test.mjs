import assert from "node:assert/strict";
import { test } from "node:test";
await test("contact batch reports only confirmed HTTP success and preserves failed or unknown targets", async () => {
  const { runContactBatch, selectionCounts } = await import("../src/lib/contact-operations.ts");
  const ids = ["ok", "denied", "network"];
  const results = await runContactBatch(ids, async id => { if (id === "network") throw new Error("connection lost"); return new Response(JSON.stringify({ error: "拒绝" }), { status: id === "ok" ? 200 : 409 }); });
  assert.deepEqual(results.map(row => [row.id, row.status]), [["ok", "success"], ["denied", "failed"], ["network", "unknown"]]);
  assert.deepEqual(selectionCounts(new Set(ids), ["ok", "denied"], ["ok"]), { total: 3, matching: 2, onPage: 1, hidden: 1 });
});
await test("contact form normalizes no-group sentinel, checks email and leaves omitted variables untouched", async () => {
  const { parseContactInput } = await import("../src/lib/contact-input.ts");
  assert.deepEqual(parseContactInput({ email: " user@example.test ", groupId: "none" }), { email: "user@example.test", groupId: null });
  assert.throws(() => parseContactInput({ email: "invalid" }));
  assert.equal(Object.hasOwn(parseContactInput({ name: "新名" }), "variables"), false);
  assert.throws(() => parseContactInput({ tags: [7] }));
});
