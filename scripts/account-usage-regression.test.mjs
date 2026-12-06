import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as interval from "../src/lib/account-interval.ts";
import * as accountBatch from "../src/lib/account-batch.ts";
import * as smtpProviders from "../src/lib/smtp-providers.ts";

function loadComponent(relativePath, dependencies, globals = {}) {
  const testModule = { exports: {} };
  const jsx = (type, props) => ({ type, props: props || {} });
  const source = ts.transpileModule(readFileSync(new URL(relativePath, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  vm.runInNewContext(source, {
    module: testModule, exports: testModule.exports, console, AbortController, AbortSignal, ...globals,
    require(name) {
      if (Object.hasOwn(dependencies, name)) return dependencies[name];
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
      return new Proxy({}, { get: (_target, key) => key === "__esModule" ? true : String(key) });
    },
  });
  return testModule.exports;
}
const checkSettings = loadComponent("../src/components/account-check-settings.tsx", {});
const accountCheck = loadComponent("../src/components/account-check-result.tsx", {});
const accountProxyFields = loadComponent("../src/components/account-proxy-fields.tsx", { "@/lib/account-batch": accountBatch }, { TextEncoder });

const RealDate = Date;
let now = RealDate.parse("2026-12-03T16:00:00.000Z");
globalThis.Date = class extends RealDate {
  constructor(...args) { super(...(args.length ? args : [now])); }
  static now() { return now; }
};
const rows = [
  { id: "old", userId: "owner", authPass: "synthetic-private-password", todaySent: 200, todaySentDate: "2026-11-26", dailyLimit: 200 },
  { id: "current", userId: "owner", authPass: "synthetic-private-password", todaySent: 7, todaySentDate: "2026-12-04", dailyLimit: 200 },
  { id: "disabled", userId: "owner", authPass: "", enabled: false, todaySent: 12, todaySentDate: null, dailyLimit: 200 },
  { id: "other", userId: "other", authPass: "other-private-password", todaySent: 9, todaySentDate: "2026-12-04", dailyLimit: 200 },
].map((row) => ({ ...row, email: `${row.id}@example.invalid`, host: "smtp.example.invalid", groupId: null, group: null, disabledByCheck: false }));
globalThis.__securityUser = { id: "owner" };
globalThis.__securityDb = {
  auditLog: { async findMany() { return []; } },
  sendRecord: { async groupBy({ where }) { assert.equal(where.userId, "owner"); assert.equal(where.status, "success"); assert.ok(Array.isArray(where.accountEmail.in)); return []; } },
  account: {
    async findMany({ where }) { return rows.filter(row => row.userId === where.userId); },
    async findUnique({ where }) { return rows.find(row => row.id === where.id && row.userId === where.userId) || null; },
    async count({ where }) { return rows.filter(row => row.userId === where.userId).length; },
    async aggregate({ where }) { return { _sum: { todaySent: rows.filter(row => row.userId === where.userId && row.todaySentDate === where.todaySentDate).reduce((sum, row) => sum + row.todaySent, 0) } }; },
  },
  contact: { async count() { return 0; } },
  template: { async count() { return 0; } },
  task: { async groupBy() { return []; } },
  async $queryRaw() { return [{ day0: 0, day1: 0, day2: 0, day3: 0, day4: 0, day5: 0, day6: 0 }]; },
  async $transaction(work) { return work(this); },
};
const accounts = await import("../src/app/api/accounts/route.ts");
const account = await import("../src/app/api/accounts/[id]/route.ts");
const { quotaAvailability } = await import("../src/lib/send-queue/quota.ts");
const { publicAccount } = await import("../src/lib/account-usage.ts");
const statsRoute = await import("../src/app/api/stats/route.ts");

await test("account list/detail report only the current Beijing day's usage without mutating stored quotas", async () => {
  now = RealDate.parse("2026-12-03T16:00:00.000Z");
  const before = JSON.stringify(rows);
  const response = await accounts.GET();
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.map(row => [row.id, row.todaySent]), [["old", 0], ["current", 7], ["disabled", 0]]);
  for (const row of body) {
    assert.equal(row.todaySentDate, "2026-12-04");
    assert.equal(row.usageResetAt, "2026-12-04T16:00:00.000Z");
    assert.equal(row.usageTimeZone, "Asia/Shanghai");
    assert.equal("authPass" in row, false);
  }
  assert.equal(JSON.stringify(body).includes("private-password"), false);
  const detail = await account.GET(null, { params: Promise.resolve({ id: "old" }) });
  assert.equal((await detail.json()).todaySent, 0);
  assert.equal((await account.GET(null, { params: Promise.resolve({ id: "other" }) })).status, 404);
  const statsResponse = await statsRoute.GET();
  const statsBefore = await statsResponse.json();
  assert.equal(statsResponse.status, 200, JSON.stringify(statsBefore));
  assert.equal(statsBefore.todaySent, 7);
  assert.equal(JSON.stringify(rows), before, "reads must not erase reservations or race the sending worker");
});

await test("quota resets at Beijing midnight, not UTC midnight; same-day and hourly limits remain enforced", () => {
  const sender = { ...rows[0], todaySent: 200, todaySentDate: "2026-12-03", dailyLimit: 200, hourlyLimit: 50, hourlySent: 0, hourlyWindow: null };
  const before = quotaAvailability(sender, new Date("2026-12-03T15:59:59.999Z"));
  assert.equal(before.daily, 200);
  assert.equal(before.availableAt, RealDate.parse("2026-12-03T16:00:00.000Z"));
  const after = quotaAvailability(sender, new Date("2026-12-03T16:00:00.000Z"));
  assert.equal(after.daily, 0);
  assert.equal(after.day, "2026-12-04");
  const sameDay = { ...sender, todaySentDate: "2026-12-04", todaySent: 17 };
  assert.equal(quotaAvailability(sameDay, new Date("2026-12-04T00:00:00.000Z")).daily, 17);
  const hourly = quotaAvailability({ ...sameDay, hourlySent: 50, hourlyWindow: "2026-12-04T00" }, new Date("2026-12-04T00:01:00Z"));
  assert.equal(hourly.availableAt, RealDate.parse("2026-12-04T01:00:00Z"));
});

await test("usage handles year changes and nullable dates, preserving same-day reservations and source objects", () => {
  const sender = { authPass: "secret", todaySent: 3, todaySentDate: "2026-12-31", sendOwner: "private-owner" };
  const before = JSON.stringify(sender);
  const lastDay = publicAccount(sender, new Date("2026-12-31T15:59:59Z"));
  assert.equal(lastDay.todaySent, 3);
  assert.equal(lastDay.usageResetAt, "2026-12-31T16:00:00.000Z");
  const nextYear = publicAccount(sender, new Date("2026-12-31T16:00:00Z"));
  assert.equal(nextYear.todaySent, 0);
  assert.equal(nextYear.todaySentDate, "2027-01-01");
  assert.equal(nextYear.usageResetAt, "2027-01-01T16:00:00.000Z");
  assert.equal("sendOwner" in nextYear, false);
  assert.equal(publicAccount({ authPass: "", todaySent: 10, todaySentDate: null }).todaySent, 0);
  assert.equal(JSON.stringify(sender), before);
});

await test("open accounts page refreshes across midnight and on focus, cancels requests and cleans up timers", async () => {
  now = RealDate.parse("2026-12-03T15:59:59Z");
  let requests = 0, cursor = 0, timerId = 0;
  const state = [], effects = [], timers = new Map(), windowEvents = new Map(), documentEvents = new Map();
  const react = {
    useState(initial) { const index = cursor++; if (!(index in state)) state[index] = typeof initial === "function" ? initial() : initial; return [state[index], next => { state[index] = typeof next === "function" ? next(state[index]) : next; }]; },
    useRef(initial) { const index = cursor++; if (!(index in state)) state[index] = { current: initial }; return state[index]; },
    useMemo(work) { cursor++; return work(); },
    useCallback(callback, deps) { const index = cursor++; if (!state[index] || deps.some((value, i) => value !== state[index].deps[i])) state[index] = { callback, deps }; return state[index].callback; },
    useEffect(effect, deps) { const index = cursor++; if (!state[index] || deps.some((value, i) => value !== state[index].deps[i])) { state[index]?.cleanup?.(); state[index] = { deps }; effects.push(() => { state[index].cleanup = effect(); }); } },
  };
  const jsx = (type, props) => ({ type, props: props || {} });
  const testModule = { exports: {} };
  const response = () => [{ ...rows[0], name: "Synthetic", email: "synthetic@example.invalid", host: "smtp.example.invalid", authUser: "synthetic", sendInterval: 1500, ...publicAccount({ ...rows[0], todaySent: 5, todaySentDate: "2026-12-03" }) }];
  const signals = [];
  const setTimer = (callback, delay) => { const id = ++timerId; timers.set(id, { callback, delay }); return id; };
  const clearTimer = id => timers.delete(id);
  const browserWindow = { setTimeout: setTimer, clearTimeout: clearTimer, addEventListener: (name, handler) => windowEvents.set(name, handler), removeEventListener: name => windowEvents.delete(name) };
  const browserDocument = { visibilityState: "visible", addEventListener: (name, handler) => documentEvents.set(name, handler), removeEventListener: name => documentEvents.delete(name) };
  const source = ts.transpileModule(readFileSync(new URL("../src/app/accounts/page.tsx", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  vm.runInNewContext(source, {
    module: testModule, exports: testModule.exports, Date: globalThis.Date, console, AbortController, AbortSignal,
    window: browserWindow, document: browserDocument, setTimeout: setTimer, clearTimeout: clearTimer,
    require(name) {
      if (name === "react") return react;
      if (name === "@/lib/account-interval") return interval;
      if (name === "@/lib/smtp-providers") return smtpProviders;
      if (name === "@/components/account-check-settings") return checkSettings;
      if (name === "@/components/account-check-result") return accountCheck;
      if (name === "@/components/account-proxy-fields") return accountProxyFields;
      if (name === "@/lib/account-usage") return { nextShanghaiMidnight: (date) => new Date(Date.parse(`${new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(date)}T00:00:00+08:00`) + 86400000) };
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
      if (name === "sonner") return { toast: { error() {}, success() {} } };
      return new Proxy({}, { get: (_target, key) => key === "__esModule" ? true : String(key) });
    },
    fetch: async (_url, options) => { if (["/api/proxies", "/api/account-groups"].includes(_url)) return { ok: true, json: async () => [] }; if (_url === "/api/accounts/check-settings") return { ok: true, json: async () => checkSettings.DEFAULT_CHECK_SETTINGS }; assert.equal(_url, "/api/accounts"); requests++; signals.push(options.signal); assert.equal(options.cache, "no-store"); return { ok: true, json: async () => response() }; },
  });
  const render = () => { cursor = 0; return testModule.exports.default(); };
  const flush = async () => { while (effects.length) effects.shift()(); for (let index = 0; index < 20; index++) await Promise.resolve(); };
  const all = (node, type) => !node || typeof node !== "object" ? [] : Array.isArray(node) ? node.flatMap(child => all(child, type)) : [...(node.type === type ? [node] : []), ...all(node.props?.children, type)];
  const text = node => typeof node === "string" || typeof node === "number" ? String(node) : Array.isArray(node) ? node.map(text).join("") : node?.props ? text(node.props.children) : "";
  render(); await flush();
  const usageBefore = all(render(), "CardContent").map(text).join("");
  assert.ok(usageBefore.includes("5 / 200"));
  const timer = [...timers.entries()].sort((a, b) => a[1].delay - b[1].delay)[0];
  assert.ok(timer && timer[1].delay <= 1500, "must schedule the next midnight without waiting for another send");
  timers.delete(timer[0]); now += 1200; await timer[1].callback(); await flush();
  assert.ok(all(render(), "CardContent").map(text).join("").includes("0 / 200"));
  assert.equal(requests, 2);
  assert.equal(typeof windowEvents.get("focus"), "function");
  await windowEvents.get("focus")(); await flush(); assert.equal(requests, 3);
  browserDocument.visibilityState = "hidden";
  await documentEvents.get("visibilitychange")(); await flush(); assert.equal(requests, 3);
  browserDocument.visibilityState = "visible";
  await documentEvents.get("visibilitychange")(); await flush(); assert.equal(requests, 4);
  for (const entry of state) entry?.cleanup?.();
  assert.equal(timers.size, 0);
  assert.equal(windowEvents.size, 0);
  assert.equal(documentEvents.size, 0);
  assert.equal(signals.at(-1).aborted, true);
});
function accountFormHarness(milliseconds = 1500, { create = false } = {}) {
  const values = []; let cursor = 0, closed = 0, prevented = 0;
  const writes = [], errors = [], saved = [], focused = [];
  const syntheticAccount = { id: "synthetic-account", name: "合成账号", email: "a@example.com", host: "smtp.example.com", port: 465, secure: true, authUser: "a@example.com", hasAuthPass: true, replyTo: null, dailyLimit: 500, hourlyLimit: 50, sendInterval: milliseconds, weight: 1, enabled: false, todaySent: 0, todaySentDate: "2026-12-04", createdAt: "2026-12-04T00:00:00Z" };
  const account = create ? null : syntheticAccount;
  const react = {
    useState(initial) { const index = cursor++; if (!(index in values)) values[index] = typeof initial === "function" ? initial() : initial; return [values[index], next => { values[index] = typeof next === "function" ? next(values[index]) : next; }]; },
    useRef(initial) { const index = cursor++; if (!(index in values)) values[index] = { current: initial }; return values[index]; },
    useEffect() { cursor++; },
  };
  const component = loadComponent("../src/components/account-editor.tsx", {
    react, "@/lib/account-interval": interval, "@/lib/account-batch": accountBatch, "@/lib/smtp-providers": smtpProviders, "@/components/account-check-settings": checkSettings, "@/components/account-proxy-fields": accountProxyFields,
    sonner: { toast: { error(message) { errors.push(message); }, success() {}, warning() {} } },
  }, {
    fetch: async (url, options) => {
      const body = JSON.parse(options.body);
      writes.push({ url, method: options.method, body });
      const publicFields = { ...body };
      delete publicFields.authPass;
      return { ok: true, json: async () => ({ ...syntheticAccount, ...publicFields, id: create ? "synthetic-created" : syntheticAccount.id }) };
    },
  });
  const all = (node, predicate) => !node || typeof node !== "object" ? [] : Array.isArray(node) ? node.flatMap(child => all(child, predicate)) : [...(predicate(node) ? [node] : []), ...all(node.props?.children, predicate)];
  const text = node => typeof node === "string" || typeof node === "number" ? String(node) : Array.isArray(node) ? node.map(text).join("") : node?.props ? text(node.props.children) : "";
  const render = () => {
    cursor = 0;
    const tree = component.AccountEditor({ account, onClose() { closed++; }, async onSaved(value, autoCheck) { saved.push({ account: value, autoCheck }); } });
    const form = all(tree, node => node.type === "form")[0];
    form.props.ref.current = { querySelector: selector => ({ focus() { focused.push(selector); } }) };
    return tree;
  };
  const field = name => all(render(), node => node.props.id === `account-${name}`)[0];
  return {
    writes, errors, saved, focused, text: () => text(render()),
    input: () => field("sendIntervalSeconds"), password: () => field("authPass"), enabled: () => field("enabled"),
    change(name, value) { field(name).props.onChange({ target: { value } }); },
    save: () => all(render(), node => node.type === "form")[0].props.onSubmit({ preventDefault() { prevented++; } }),
    prevented: () => prevented, closed: () => closed,
  };
}

await test("账号旧毫秒间隔编辑显示秒并原值保存，密码留空保持流程", async () => {
  for (const milliseconds of [1000, 1001, 1007, 1500, 3000, 86399999, 86400000]) {
    const ui = accountFormHarness(milliseconds);
    assert.equal(ui.input().props.value, String(milliseconds / 1000));
    assert.equal(ui.password().props.value, "");
    assert.ok(ui.text().includes("留空保持原密码"));
    await ui.save();
    assert.equal(ui.writes.length, 1);
    assert.equal(ui.writes[0].method, "PUT");
    assert.equal(ui.writes[0].body.sendInterval, milliseconds);
    assert.equal(Object.hasOwn(ui.writes[0].body, "authPass"), false, "empty password must not be sent or replace the stored credential");
    assert.equal(Object.hasOwn(ui.writes[0].body, "sendIntervalSeconds"), false);
    assert.equal(ui.writes[0].url, "/api/accounts/synthetic-account");
    assert.equal(ui.saved.length, 1);
    assert.equal(ui.saved[0].autoCheck, false, "unchanged connection fields must not trigger a test");
    assert.equal(ui.prevented(), 1);
    assert.equal(ui.closed(), 1);
  }
});
await test("新账号默认3秒且有效秒输入准确转整数毫秒", async () => {
  for (const [value, milliseconds] of [["3", 3000], ["1.5", 1500], ["1.001", 1001], ["1.007", 1007], ["86400", 86400000]]) {
    const ui = accountFormHarness(undefined, { create: true });
    assert.equal(ui.input().props.value, "3");
    assert.equal(ui.enabled().props.checked, false);
    for (const [field, fieldValue] of Object.entries({ name: "合成新账号", email: "new@example.com", host: "smtp.example.com", authUser: "new@example.com", authPass: "synthetic-new-password" })) ui.change(field, fieldValue);
    ui.input().props.onChange({ target: { value } });
    await ui.save();
    assert.equal(ui.writes.length, 1);
    assert.equal(ui.writes[0].url, "/api/accounts");
    assert.equal(ui.writes[0].method, "POST");
    assert.equal(ui.writes[0].body.sendInterval, milliseconds);
    assert.equal(ui.writes[0].body.enabled, false);
    assert.equal(ui.writes[0].body.authPass, "synthetic-new-password");
    assert.equal(Object.hasOwn(ui.writes[0].body, "sendIntervalSeconds"), false);
    assert.equal(ui.saved.length, 1);
    assert.equal(ui.saved[0].account.id, "synthetic-created");
    assert.equal(ui.saved[0].autoCheck, true);
    assert.equal(ui.prevented(), 1);
  }
});
await test("账号空值非数字越界与超过三位小数会在请求前阻止", async () => {
  for (const value of ["", "NaN", "Infinity", "0", "0.999", "-1", "86400.001", "86401", "1.0001", "1e1"]) {
    const ui = accountFormHarness();
    ui.input().props.onChange({ target: { value } });
    await ui.save();
    assert.equal(ui.writes.length, 0, value);
    assert.equal(ui.input().props["aria-invalid"], true, value);
    assert.ok(ui.text().includes(interval.ACCOUNT_INTERVAL_ERROR), value);
    assert.deepEqual(ui.focused, ["#account-sendIntervalSeconds"], value);
    assert.equal(ui.saved.length, 0, value);
    assert.equal(ui.closed(), 0, value);
    assert.equal(ui.prevented(), 1, value);
  }
});
await test("毫秒秒转换跨全范围采样及小数边界精确往返", () => {
  for (const milliseconds of [1000, 1001, 1007, 1010, 1099, 1100, 1999, 2000, 86399999, 86400000]) {
    assert.equal(interval.accountIntervalSecondsToMs(interval.accountIntervalMsToSeconds(milliseconds)), milliseconds);
  }
  for (let milliseconds = 1000; milliseconds <= 86400000; milliseconds += 997) {
    const restored = interval.accountIntervalSecondsToMs(interval.accountIntervalMsToSeconds(milliseconds));
    if (restored !== milliseconds) assert.equal(restored, milliseconds);
  }
});
globalThis.Date = RealDate;
