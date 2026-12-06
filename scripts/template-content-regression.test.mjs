import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { renderTemplateContent, extractTemplateVariables, composeTemplateEmail, createTemplatePreview, templateContentWarnings, htmlToPlainText, isValidTemplateVariableName } from "../src/lib/template-content.ts";
import { parseTemplateInput, readTemplateRequest, TemplateInputError } from "../src/lib/template-input.ts";
import { DEFAULT_TEMPLATES } from "../src/lib/default-templates.ts";
import { candidateLines, parseCandidateVariables, parseSubjectVariants, mergeCandidateVariables, selectCandidateValues } from "../src/lib/template-candidates.ts";
import { candidateRandomIndex } from "../src/lib/send-queue/snapshot.ts";
import { transaction } from "../src/lib/send-queue/types.ts";

await test("the sending snapshot uses the shared renderer for standard and legacy braces", () => {
  const snapshot = readFileSync(new URL("../src/lib/send-queue/plan.ts", import.meta.url), "utf8");
  assert.match(snapshot, /import \{ renderTemplateContent,/);
  assert.equal((snapshot.match(/renderTemplateContent\(/g) || []).length, 3);
  assert.equal(renderTemplateContent("您好，{{name}}；联系 {email}", { name: "林先生", email: "a@example.invalid" }), "您好，林先生；联系 a@example.invalid");
});

await test("variables are Unicode aware, deduplicated, not recursive and do not mistake CSS or JSON for tokens", () => {
  const source = 'Hi {{name}} {email} {{ 姓名 }} {{name}} <style>p{color:red} body { font-size:16px; }</style> {"key": "value"}';
  assert.deepEqual(extractTemplateVariables(source), ["name", "email", "姓名"]);
  assert.equal(renderTemplateContent("{{name}} {{missing}}", { name: "{{email}}", email: "private@example.invalid" }), "{{email}} {{missing}}");
  assert.equal(renderTemplateContent("{{name}}", { name: '<img src=x onerror="alert(1)">' }, true), "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
  assert.equal(renderTemplateContent("{toString}", {}), "{toString}");
});

await test("custom variable names match tokens and remain usable after a template save", () => {
  for (const key of ["职位", "productName", "订单.编号-1", "_code", "名".repeat(80), "𠮷姓名"]) {
    assert.equal(isValidTemplateVariableName(key), true);
    assert.deepEqual(extractTemplateVariables(`{{${key}}}`), [key]);
    const parsed = parseTemplateInput({ name: "自定义变量", subject: `主题 {{${key}}}`, htmlContent: `<p>{{${key}}}</p>`, textContent: `内容 {{${key}}}` });
    assert.deepEqual(JSON.parse(parsed.variables), [key]);
    assert.equal(renderTemplateContent(parsed.textContent, { [key]: "真实字段值" }), "内容 真实字段值");
  }
  for (const key of ["", "1name", "bad key", "{{name}}", "a:b", "a/b", "a\n", "名".repeat(81)]) assert.equal(isValidTemplateVariableName(key), false);
});

await test("HTML attribute substitution cannot create new attributes or dangerous URLs, while CSS braces remain literal", () => {
  const source = '<style>p::after{content:"{name}"}</style><p style="--label:\'{name}\';">{{name}}</p><img alt={{name}}><a href={{actionUrl}}>link</a>';
  const rendered = renderTemplateContent(source, { name: 'x onerror=alert(1) " >', actionUrl: 'javascript:alert(1)' }, true);
  assert.ok(rendered.includes('content:"{name}"')); assert.ok(rendered.includes("--label:'{name}'"));
  assert.ok(rendered.includes('alt="x onerror=alert(1) &quot; &gt;"')); assert.ok(rendered.includes('href="#"'));
  assert.deepEqual(extractTemplateVariables('<style>p{content:"{name}"}</style><div style="--x:{email}">{{customer}}</div>'), ["customer"]);
  const preview = createTemplatePreview('<svg><a xlink:href="https://example.invalid/track" tabindex="0">go<img src=https://example.invalid/x><style>@import "https://example.invalid/style";</style>');
  assert.equal(/xlink:href|tabindex|src=https|<svg/i.test(preview), false);
});

await test("simple composer emits compatible email layout and plain text but no raw HTML or unsafe URL schemes", () => {
  const composed = composeTemplateEmail('# 项目说明\n\n{{name}}，您好。\n\n- **清晰**的要点\n- [资料](https://example.invalid/path?a=1&b=2)\n\n<script>alert(1)</script>\n\n[不安全](javascript:alert(1))', { signature: "真实发件人\n公司名称", actionLabel: "了解详情", actionUrl: "https://example.invalid/details" });
  assert.match(composed.htmlContent, /table role="presentation"/); assert.match(composed.htmlContent, /max-width:600px/);
  assert.match(composed.htmlContent, /<strong>清晰<\/strong>/);
  assert.equal(composed.htmlContent.includes("<script>"), false); assert.equal(composed.htmlContent.includes('href="javascript:'), false);
  assert.ok(composed.textContent.includes("{{name}}")); assert.ok(composed.textContent.includes("https://example.invalid/path?a=1&b=2"));
  assert.ok(composed.textContent.includes("真实发件人")); assert.equal(htmlToPlainText("<style>.x{}</style><p>甲&nbsp;&amp;乙<br>第二行</p>"), "甲 &乙\n第二行");
});

await test("preview has first-document deny-by-default CSP and removes navigation/resource/script tags", () => {
  const input = '<meta http-equiv="refresh" content="0;url=https://example.invalid"><base href="https://example.invalid"><script>parent.stolen=1</script><img src="https://example.invalid/pixel"><a href="https://example.invalid/go" target="_top">test</a><iframe src="https://example.invalid"></iframe><form action="https://example.invalid"><input></form>';
  const output = createTemplatePreview(input);
  assert.ok(output.indexOf("Content-Security-Policy") < output.indexOf("<body>"));
  assert.ok(output.includes("default-src &#39;none&#39;")); assert.ok(output.includes("connect-src &#39;none&#39;"));
  assert.equal(/<script|<iframe|<form|<base|http-equiv="refresh"/i.test(output), false);
  assert.equal(/href=|target=|srcdoc=/i.test(output), false);
  assert.ok(output.includes("img-src data:"));
  const cssExternal = createTemplatePreview('<style>@im\\70ort "https://template-external.invalid/css";</style><p style="background:u\\72l(https://template-external.invalid/pixel)">safe</p>');
  assert.equal(cssExternal.includes("template-external.invalid"), false);
});

await test("all six optional presets use honest editable content and consistent HTML/text variable sets", () => {
  assert.equal(DEFAULT_TEMPLATES.length, 6); assert.equal(new Set(DEFAULT_TEMPLATES.map(preset => preset.name)).size, 6);
  for (const preset of DEFAULT_TEMPLATES) {
    assert.match(preset.subject, /\{\{name\}\}/); assert.match(preset.htmlContent, /href="\{\{actionUrl\}\}"/);
    assert.equal(/2026-09-30|5折|linear-gradient|href="\{\{email\}\}"/.test(preset.htmlContent), false);
    assert.deepEqual(extractTemplateVariables(preset.htmlContent).sort(), extractTemplateVariables(preset.textContent).sort());
    assert.ok(new TextEncoder().encode(preset.htmlContent).byteLength < 100 * 1024);
  }
});

await test("template input accepts plain-only drafts and preserves original HTML byte-for-byte", () => {
  const raw = '<!-- custom -->\r\n<style>body{color:red}</style>\r\n<p>{{name}}</p>';
  const existing = { name: "旧模板", subject: "主题", category: null, htmlContent: raw, textContent: "independent" };
  const unchanged = parseTemplateInput({ name: "新名称", userId: "foreign", variables: ["invented"] }, existing);
  assert.equal(unchanged.htmlContent, raw); assert.equal(unchanged.textContent, "independent");
  assert.deepEqual(JSON.parse(unchanged.variables), ["name"]); assert.equal("userId" in unchanged, false);
  const plain = parseTemplateInput({ name: "纯文本", subject: "Hello {{name}}", htmlContent: "", textContent: "正文 {email}" });
  assert.equal(plain.htmlContent, ""); assert.deepEqual(JSON.parse(plain.variables), ["name", "email"]);
  for (const invalid of [{ name: "" }, { subject: " " }, { subject: "header\r\ninjection" }, { htmlContent: 7 }, { textContent: {} }, { htmlContent: "", textContent: "" }]) assert.throws(() => parseTemplateInput(invalid, existing), TemplateInputError);
});

await test("template request ingestion bounds chunked bodies and returns explicit JSON errors", async () => {
  await assert.rejects(readTemplateRequest(new Request("http://localhost", { method: "POST", body: "{" })), error => error.status === 400);
  const request = new Request("http://localhost", { method: "POST", body: '"' + "x".repeat(512 * 1024) + '"' });
  await assert.rejects(readTemplateRequest(request), error => error.status === 413);
  const parsed = await readTemplateRequest(new Request("http://localhost", { method: "POST", body: '{"name":"合法"}' }));
  assert.deepEqual(parsed, { name: "合法" });
});

await test("candidate validation accepts Unicode and line values while rejecting duplicates, reserved keys and invalid modes", () => {
  assert.deepEqual(candidateLines(" 甲 \r\n\r\n乙\r丙\n  "), [" 甲 ", "乙", "丙"]);
  const global = parseCandidateVariables([{ key: "问候", mode: "sequential", values: [" 甲 ", "乙"] }]);
  const local = parseCandidateVariables([{ key: "问候", mode: "random", values: ["局部"] }, { key: "toString", mode: "sequential", values: ["普通文字"] }]);
  const merged = mergeCandidateVariables(global, local);
  assert.deepEqual(selectCandidateValues(merged, 2, () => 0), { 问候: "局部", toString: "普通文字" });
  for (const invalid of [[...global, ...global], [{ key: "name", mode: "random", values: ["x"] }], [{ key: "值", mode: "other", values: ["x"] }], [{ key: "值", mode: "random", values: ["\n"] }], [{ key: "值", mode: "random", values: [] }]]) assert.throws(() => parseCandidateVariables(invalid));
  assert.throws(() => parseSubjectVariants(["a\nb"])); assert.throws(() => selectCandidateValues(global, -1, () => 0));
});

await test("deterministic random selection remains stable when a database transaction is retried", async () => {
  let attempt = 0; const choices = [];
  const db = { $transaction: async (work) => { const result = await work({}); if (attempt++ === 0) throw Object.assign(new Error("retry"), { code: "P2034" }); return result; } };
  const chosen = await transaction(db, async () => { const value = candidateRandomIndex("task-unique", " PERSON@EXAMPLE.TEST ", "问候", 7); choices.push(value); return value; });
  assert.equal(choices.length, 2); assert.equal(choices[0], choices[1]); assert.equal(chosen, choices[0]);
  const draws = new Set(Array.from({ length: 100 }, (_, index) => candidateRandomIndex("task-unique", `p${index}@example.test`, "问候", 7)));
  assert.ok(draws.size > 1); assert.throws(() => candidateRandomIndex("t", "e", "k", 0));
});

await test("candidate arrays and all rotated subjects persist through partial edits without replacing legacy content", () => {
  const candidates = [{ key: "问候", mode: "sequential", values: ["您好", "你好"] }];
  const parsed = parseTemplateInput({ name: "轮换", subject: "旧主题", subjectVariants: ["一 {{问候}}", "二 {{职位}}"], candidateVariables: candidates, htmlContent: "<p>{{问候}}</p>", textContent: "{{问候}}" });
  assert.equal(parsed.subject, "一 {{问候}}");
  assert.deepEqual(JSON.parse(parsed.subjectVariants), ["一 {{问候}}", "二 {{职位}}"]);
  assert.deepEqual(JSON.parse(parsed.candidateVariables), candidates);
  assert.deepEqual(JSON.parse(parsed.variables), ["问候", "职位"]);
  const renamed = parseTemplateInput({ name: "重命名" }, parsed);
  assert.equal(renamed.subjectVariants, parsed.subjectVariants);
  assert.equal(renamed.candidateVariables, parsed.candidateVariables);
  const oldClient = parseTemplateInput({ subject: "更新首主题" }, parsed);
  assert.deepEqual(JSON.parse(oldClient.subjectVariants), ["更新首主题", "二 {{职位}}"]);
  for (const change of [{ candidateVariables: "[]" }, { candidateVariables: [{ key: "name", mode: "random", values: ["x"] }] }, { subjectVariants: ["bad\r\nheader"] }]) assert.throws(() => parseTemplateInput(change, parsed), TemplateInputError);
});

await test("content checks warn for tracking images, missing plain text and recipient-email action links", () => {
  const warnings = templateContentWarnings({ name: "x", subject: "{{name}}", category: "营销", htmlContent: '<a href="{{email}}">go</a><img src="https://example.invalid/x"><script>bad()</script>', textContent: "" });
  assert.ok(warnings.some(w => w.includes("纯文本"))); assert.ok(warnings.some(w => w.includes("收件人邮箱")));
  assert.ok(warnings.some(w => w.includes("图片"))); assert.ok(warnings.some(w => w.includes("脚本")));
});
