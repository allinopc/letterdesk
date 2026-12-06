import assert from "node:assert/strict";
import test from "node:test";
import { parseAccountBatchMatrix, parseAccountBatchText, BATCH_LIMITS } from "../src/lib/account-batch-parser.ts";
import { prepareBatchRows } from "../src/lib/account-batch.ts";
import * as sharedBatch from "../src/lib/account-batch.ts";
import * as parser from "../src/lib/account-batch-parser.ts";
import * as interval from "../src/lib/account-interval.ts";
import * as smtpProviders from "../src/lib/smtp-providers.ts";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const settingsModule = { exports: {} };
vm.runInNewContext(ts.transpileModule(readFileSync(new URL("../src/components/account-check-settings.tsx", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText, { module: settingsModule, exports: settingsModule.exports, require: () => ({}) });
const checkSettings = settingsModule.exports;

function dialogHarness() {
  const values = [], effects = [], timers = new Map(); let cursor = 0, timerId = 0; let sentBody;
  const setTimer = (callback, delay) => { const id = ++timerId; timers.set(id, { callback, delay }); return id; };
  const clearTimer = (id) => timers.delete(id);
  const react = {
    useState(initial) { const index = cursor++; if (!(index in values)) values[index] = initial; return [values[index], (next) => { values[index] = typeof next === "function" ? next(values[index]) : next; }]; },
    useRef(initial) { const index = cursor++; if (!(index in values)) values[index] = { current: initial }; return values[index]; },
    useEffect(callback, deps) { const index = cursor++; if (!values[index] || deps.some((value, i) => value !== values[index].deps[i])) { values[index]?.cleanup?.(); values[index] = { deps }; effects.push(() => { values[index].cleanup = callback(); }); } },
  };
  const jsx = (type, props) => ({ type, props: props || {} });
  const source = ts.transpileModule(readFileSync(new URL("../src/components/account-batch-dialog.tsx", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const testModule = { exports: {} };
  vm.runInNewContext(source, { module: testModule, exports: testModule.exports, TextEncoder, AbortSignal, console, window: { setTimeout: setTimer, clearTimeout: clearTimer, addEventListener() {}, removeEventListener() {} }, require(name) {
    if (name === "react") return react;
    if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
    if (name === "@/lib/account-batch") return sharedBatch;
    if (name === "@/lib/account-batch-parser") return parser;
    if (name === "@/lib/account-interval") return interval;
    if (name === "@/lib/smtp-providers") return smtpProviders;
    if (name === "@/components/account-check-settings") return checkSettings;
    return new Proxy({}, { get: (_, key) => String(key) });
  }, fetch: async (_url, options) => { sentBody = JSON.parse(options.body); return { ok: false, status: 503 }; } });
  function render() { cursor = 0; return testModule.exports.AccountBatchDialog({ onImported() {} }); }
  function all(node, predicate) {
    if (!node || typeof node !== "object") return [];
    if (Array.isArray(node)) return node.flatMap((child) => all(child, predicate));
    return [...(predicate(node) ? [node] : []), ...all(node.props?.children, predicate)];
  }
  const byId = (id) => all(render(), (node) => node.props.id === id)[0];
  const text = (node) => typeof node === "string" || typeof node === "number" ? String(node) : Array.isArray(node) ? node.map(text).join("") : node?.props ? text(node.props.children) : "";
  const button = (label) => all(render(), (node) => node.type === "Button" && text(node).includes(label))[0];
  async function flush() { while (effects.length) effects.shift()(); for (let i = 0; i < 30; i++) await Promise.resolve(); }
  async function parseDebounced() { render(); await flush(); const pending = [...timers].filter(([, timer]) => timer.delay === 300); assert.equal(pending.length, 1, "input must schedule exactly one debounce"); assert.equal(sentBody, undefined, "automatic parsing must not write"); for (const [id, timer] of pending) { timers.delete(id); timer.callback(); } await flush(); }
  return { render, byId, button, flush, parseDebounced, all, text: () => text(render()), body: () => sentBody };
}

async function readyDialog() {
  const ui = dialogHarness();
  const root = ui.render(); root.props.children.find(node => node.type === "Dialog").props.onOpenChange(true);
  ui.byId("batch-raw").props.onChange({ target: { value: "email,authPass,host\na@example.com, ORIGINAL-SYNTHETIC ,smtp.row.example.com" } });
  await ui.parseDebounced();
  assert.equal(ui.byId("batch-raw").props.value, "email,authPass,host\na@example.com, ORIGINAL-SYNTHETIC ,smtp.row.example.com");
  const shared = ui.all(ui.render(), (node) => node.type === "input" && node.props.type === "checkbox" && !node.props.id)[0];
  shared.props.onChange({ target: { checked: true } });
  ui.byId("batch-host").props.onChange({ target: { value: "smtp.shared.example.com" } });
  return ui;
}

test("CSV quoted secrets retain commas, quotes, spaces and colons exactly", async () => {
  const result = await parseAccountBatchText('email,authPass\r\na@example.com,"  key,:""value""  "', "csv");
  assert.deepEqual(result.issues, []);
  assert.equal(result.rows[0].authPass, '  key,:"value"  ');
});
test("TSV from Excel supports Chinese aliases and typed overrides", async () => {
  const result = await parseAccountBatchText("邮箱\t授权码\t端口\t加密\t启用\na@example.com\t  code  \t587\t否\tfalse", "tsv");
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.rows[0], { email: "a@example.com", authPass: "  code  ", port: 587, secure: false, enabled: false });
});
test("headerless shortcut only accepts exactly two columns", async () => {
  assert.equal((await parseAccountBatchText("a@example.com,key:with spaces", "csv")).rows[0].authPass, "key:with spaces");
  assert.equal(parseAccountBatchMatrix([["a@example.com", "key", "extra"]]).rows.length, 0);
});
test("unknown or duplicate headers fail without reflecting secret content", () => {
  const secret = "never-reflect-this-secret";
  for (const matrix of [[["email", "authPass", secret], ["a@example.com", secret, secret]], [["email", "授权码", "authPass"], ["a@example.com", secret, secret]]]) {
    const result = parseAccountBatchMatrix(matrix);
    assert.equal(result.rows.length, 0);
    assert.ok(result.issues.length);
    assert.equal(JSON.stringify(result.issues).includes(secret), false);
  }
});
test("limits, incomplete quotes and unsupported formats are rejected", async () => {
  assert.ok(parseAccountBatchMatrix(Array.from({ length: 101 }, () => ["a@example.com", "code"])).issues.length);
  assert.ok(parseAccountBatchMatrix([["a@example.com", "x".repeat(BATCH_LIMITS.cellLength + 1)]]).issues.length);
  assert.ok((await parseAccountBatchText('a@example.com,"unfinished', "csv")).issues.length);
  assert.ok((await parseAccountBatchText("a@example.com code", "csv")).issues.length);
});
test("blank rows and UTF-8 BOM do not alter credentials", async () => {
  const result = await parseAccountBatchText("\uFEFF邮箱,授权码\r\n\r\na@example.com, x \r\n", "csv");
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].authPass, " x ");
});
test("header-like credentials do not turn a headerless data row into headers", async () => {
  const result = await parseAccountBatchText("a@example.com,密码", "csv");
  assert.deepEqual(result.issues, []);
  assert.equal(result.rows[0].authPass, "密码");
});
test("numeric Excel credentials are rejected instead of silently changing formatting", () => {
  const result = parseAccountBatchMatrix([["email", "authPass"], ["a@example.com", 123456]]);
  assert.ok(result.issues.length);
  assert.equal(result.rows[0].authPass, undefined);
});
test("parser canonical output matches shared defaults and duplicate contract", async () => {
  const parsed = await parseAccountBatchText("email,authPass,host,enabled\nA@example.com,  code  ,smtp.example.com,false\na@example.com,second,smtp.example.com,false", "csv");
  assert.deepEqual(parsed.issues, []);
  const prepared = prepareBatchRows({ defaults: { port: 465, secure: true, enabled: false }, rows: parsed.rows });
  assert.deepEqual(prepared.topLevelErrors, []);
  assert.equal(prepared.rows[0].resolved.authPass, "  code  ");
  assert.equal(prepared.rows[0].resolved.name, "a");
  assert.equal(prepared.rows[0].resolved.authUser, "a@example.com");
  assert.equal(prepared.rows[0].resolved.dailyLimit, 500);
  assert.equal(prepared.rows[0].resolved.enabled, false);
  assert.equal(prepared.rows[1].duplicate, true);
});
test("shared credential validation errors never expose credential values", async () => {
  const parsed = await parseAccountBatchText("a@example.com,enc:should-stay-private", "csv");
  const prepared = prepareBatchRows({ defaults: { host: "smtp.example.com" }, rows: parsed.rows });
  assert.ok(prepared.rows[0].errors.length);
  assert.equal(JSON.stringify(prepared.rows[0].errors).includes("should-stay-private"), false);
});
test("dialog controlled override survives preview/back and clearing restores original submitted credential", async () => {
  const ui = await readyDialog();
  ui.byId("batch-secret-0").props.onChange({ target: { value: "REPLACED-SYNTHETIC" } });
  assert.equal(ui.byId("batch-secret-0").props.value, "REPLACED-SYNTHETIC");
  ui.button("预览").props.onClick();
  assert.equal(ui.body(), undefined, "preview must not write or test SMTP");
  ui.button("返回修正").props.onClick(); ui.render(); await ui.flush();
  assert.equal(ui.byId("batch-secret-0").props.value, "REPLACED-SYNTHETIC");
  ui.byId("batch-secret-0").props.onChange({ target: { value: "" } });
  assert.equal(ui.byId("batch-secret-0").props.value, "");
  ui.button("预览").props.onClick();
  ui.byId("batch-confirm").props.onChange({ target: { checked: true } });
  await ui.button("确认添加").props.onClick();
  assert.equal(ui.body().rows[0].authPass, " ORIGINAL-SYNTHETIC ");
});
test("dialog nonempty override is the exact credential submitted", async () => {
  const ui = await readyDialog();
  ui.byId("batch-secret-0").props.onChange({ target: { value: "  REPLACED-SYNTHETIC  " } });
  ui.button("预览").props.onClick();
  ui.byId("batch-confirm").props.onChange({ target: { checked: true } });
  await ui.button("确认添加").props.onClick();
  assert.equal(ui.body().rows[0].authPass, "  REPLACED-SYNTHETIC  ");
});
test("dialog clearing a row host removes its override and resolves shared SMTP host", async () => {
  const ui = await readyDialog();
  ui.byId("batch-host-0").props.onChange({ target: { value: "   " } });
  ui.button("预览").props.onClick();
  ui.byId("batch-confirm").props.onChange({ target: { checked: true } });
  await ui.button("确认添加").props.onClick();
  assert.equal(Object.hasOwn(ui.body().rows[0], "host"), false);
  assert.equal(prepareBatchRows(ui.body()).rows[0].resolved.host, "smtp.shared.example.com");
});
test("秒级导入准确转换并保留旧毫秒列语义", async () => {
  for (const header of ["sendInterval", "发送间隔", "发送间隔(ms)", "发送间隔（ms）"]) {
    const parsed = await parseAccountBatchText(`email,authPass,${header}\na@example.com,synthetic,1500`, "csv");
    assert.deepEqual(parsed.issues, []);
    assert.equal(parsed.rows[0].sendInterval, 1500);
  }
  for (const header of ["sendIntervalSeconds", "发送间隔(秒)", "发送间隔（秒）"]) {
    for (const [value, milliseconds] of [["3", 3000], ["1.5", 1500], ["1.001", 1001], ["1.007", 1007], ["86400", 86400000]]) {
      const parsed = parseAccountBatchMatrix([["email", "authPass", header], ["a@example.com", "synthetic", value]]);
      assert.deepEqual(parsed.issues, []);
      assert.equal(parsed.rows[0].sendInterval, milliseconds);
      assert.equal(Object.hasOwn(parsed.rows[0], "sendIntervalSeconds"), false);
      assert.deepEqual(prepareBatchRows({ defaults: { host: "smtp.example.com" }, rows: parsed.rows }).rows[0].errors, []);
    }
  }
});
test("秒与毫秒间隔列不可重复且错误不反射机密", () => {
  for (const headers of [["sendInterval", "sendIntervalSeconds"], ["发送间隔(秒)", "发送间隔"], ["发送间隔（秒）", "sendIntervalSeconds"]]) {
    const parsed = parseAccountBatchMatrix([["email", "authPass", ...headers], ["a@example.com", "synthetic-private", "1.5", "1500"]]);
    assert.equal(parsed.rows.length, 0);
    assert.match(parsed.issues[0].message, /重复/);
    assert.equal(JSON.stringify(parsed.issues).includes("synthetic-private"), false);
  }
  for (const invalid of ["NaN", "0", "0.999", "86400.001", "1.0001", "1e1", "-1"]) {
    const parsed = parseAccountBatchMatrix([["email", "authPass", "sendIntervalSeconds"], ["a@example.com", "synthetic-private", invalid]]);
    assert.ok(parsed.issues.length, invalid);
    assert.equal(parsed.rows[0].sendInterval, undefined);
    assert.equal(JSON.stringify(parsed.issues).includes("synthetic-private"), false);
  }
});
test("批量默认秒间隔经预览提交仍为整数毫秒", async () => {
  for (const [value, milliseconds] of [["3", 3000], ["1.5", 1500], ["1.001", 1001], ["1.007", 1007], ["86400", 86400000]]) {
    const ui = await readyDialog();
    ui.byId("batch-sendIntervalSeconds").props.onChange({ target: { value } });
    ui.button("预览").props.onClick();
    assert.ok(ui.text().includes(`间隔 ${value} 秒`));
    ui.byId("batch-confirm").props.onChange({ target: { checked: true } });
    await ui.button("确认添加").props.onClick();
    assert.equal(ui.body().defaults.sendInterval, milliseconds);
    assert.equal(Object.hasOwn(ui.body().defaults, "sendIntervalSeconds"), false);
  }
});
test("批量默认秒间隔无效时在预览前阻止且不发请求", async () => {
  for (const value of ["", "NaN", "0.999", "86400.001", "1.0001", "1e1"]) {
    const ui = await readyDialog();
    ui.byId("batch-sendIntervalSeconds").props.onChange({ target: { value } });
    ui.button("预览").props.onClick();
    assert.ok(ui.text().includes(interval.ACCOUNT_INTERVAL_ERROR), value);
    assert.equal(ui.byId("batch-confirm"), undefined);
    assert.equal(ui.body(), undefined);
  }
});

test("numeric and boolean parse errors identify fields without values", () => {
  const result = parseAccountBatchMatrix([["email", "authPass", "port", "secure"], ["a@example.com", "private", "private-port", "private-bool"]]);
  assert.equal(result.issues.length, 2);
  assert.equal(JSON.stringify(result.issues).includes("private"), false);
});
