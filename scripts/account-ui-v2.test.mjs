import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import vm from "node:vm";
import { test } from "node:test";
import ts from "typescript";

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "..");
const settings = { checkAfterSave: true, autoEnableOnPass: true, periodicEnabled: false, intervalMinutes: 60 };
const all = (node, predicate) => !node || typeof node !== "object" ? [] : Array.isArray(node) ? node.flatMap((item) => all(item, predicate)) : [...(predicate(node) ? [node] : []), ...all(node.props?.children, predicate)];
const text = (node) => typeof node === "string" || typeof node === "number" ? String(node) : Array.isArray(node) ? node.map(text).join("") : node?.props ? text(node.props.children) : "";
function harness(file, exportName, props = {}, fetcher = async () => ({ ok: true, json: async () => [] })) {
  let cursor = 0, timerId = 0;
  const states = [], effects = [], timers = new Map(), modules = new Map(), calls = [];
  const react = {
    useState(initial) { const i = cursor++; if (!(i in states)) states[i] = typeof initial === "function" ? initial() : initial; return [states[i], (next) => { states[i] = typeof next === "function" ? next(states[i]) : next; }]; },
    useRef(initial) { const i = cursor++; if (!(i in states)) states[i] = { current: initial }; return states[i]; },
    useMemo(callback) { cursor++; return callback(); },
    useCallback(callback, deps) { const i = cursor++; if (!states[i] || deps.some((value, j) => value !== states[i].deps[j])) states[i] = { callback, deps }; return states[i].callback; },
    useEffect(callback, deps) { const i = cursor++; if (!states[i] || deps.some((value, j) => value !== states[i].deps[j])) { states[i]?.cleanup?.(); states[i] = { deps }; effects.push(() => { states[i].cleanup = callback(); }); } },
  };
  const setTimer = (callback, delay) => { const id = ++timerId; timers.set(id, { callback, delay }); return id; };
  const clearTimer = (id) => timers.delete(id);
  const jsx = (type, elementProps) => ({ type, props: elementProps ?? {} });
  function load(relative) {
    const filename = path.resolve(root, relative);
    if (modules.has(filename)) return modules.get(filename).exports;
    const testModule = { exports: {} }; modules.set(filename, testModule);
    const source = ts.transpileModule(readFileSync(filename, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
    vm.runInNewContext(source, { module: testModule, exports: testModule.exports, console, URL, Date, TextEncoder, AbortController, AbortSignal, setTimeout: setTimer, clearTimeout: clearTimer,
      window: { setTimeout: setTimer, clearTimeout: clearTimer, addEventListener() {}, removeEventListener() {} }, document: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} },
      fetch: async (url, options) => { calls.push({ url, options }); return fetcher(url, options); },
      require(name) {
        if (name === "react") return react;
        if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
        if (name === "sonner") return { toast: { error() {}, success() {}, warning() {}, info() {} } };
        if (name === "@/components/account-proxy-fields") return { proxyLabel: () => "直连" };
        if (name.startsWith("@/lib/")) return load(`src/${name.slice(2)}.ts`);
        if (name.startsWith(".")) return load(`${path.relative(root, path.resolve(path.dirname(filename), name))}.ts`);
        if (["@/components/account-check-settings", "@/components/account-check-result"].includes(name)) return load(`src/${name.slice(2)}.tsx`);
        if (!name.startsWith("@/") && name !== "lucide-react") return require(name);
        return new Proxy({}, { get: (_target, key) => key === "__esModule" ? true : String(key) });
      },
    }, { filename });
    return testModule.exports;
  }
  const component = load(file);
  const render = () => { cursor = 0; return component[exportName](props); };
  const flush = async () => { while (effects.length) effects.shift()(); for (let i = 0; i < 30; i++) await Promise.resolve(); };
  const field = (id) => all(render(), (node) => node.props?.id === id)[0];
  const button = (label) => all(render(), (node) => node.type === "Button" && text(node) === label)[0];
  return { render, flush, field, button, calls, timers, component, text: () => text(render()), async runTimers(delay) { const matching = [...timers].filter(([, item]) => item.delay === delay); for (const [id, item] of matching) { timers.delete(id); item.callback(); } await flush(); } };
}
const account = { id: "a1", name: "合成账号", email: "user@qq.com", host: "smtp.qq.com", port: 465, secure: true, authUser: "user@qq.com", hasAuthPass: true, replyTo: null, dailyLimit: 500, hourlyLimit: 50, sendInterval: 3000, weight: 1, enabled: false, todaySent: 0, createdAt: "2026-12-05T00:00:00Z", groupId: null, provider: { id: "qq", label: "QQ邮箱" } };

await test("新号匹配平台，手工连接值保留，已有账号换邮箱不覆盖，分组进入保存请求", async () => {
  const saved = [];
  const ui = harness("src/components/account-editor.tsx", "AccountEditor", { account: null, groups: [{ id: "g1", name: "业务" }], checkSettings: { ...settings, checkAfterSave: false }, onClose() {}, onSaved: async (...args) => saved.push(args) }, async (_url, options) => ({ ok: true, json: async () => ({ ...account, ...JSON.parse(options.body) }) }));
  assert.equal(ui.field("account-host").props.value, "");
  ui.field("account-email").props.onChange({ target: { value: "a@outlook.com" } });
  assert.equal(ui.field("account-host").props.value, "smtp-mail.outlook.com");
  assert.equal(ui.field("account-port").props.value, "587");
  assert.equal(ui.field("account-secure").props.checked, false);
  assert.match(ui.text(), /OAuth/);
  ui.field("account-host").props.onChange({ target: { value: "smtp.custom.invalid" } });
  ui.field("account-email").props.onChange({ target: { value: "next@qq.com" } });
  assert.equal(ui.field("account-host").props.value, "smtp.custom.invalid");
  assert.equal(ui.field("account-name").props.value, "next@qq.com");
  ui.field("account-group").props.onChange({ target: { value: "g1" } });
  ui.field("account-authPass").props.onChange({ target: { value: "synthetic-secret" } });
  await all(ui.render(), (node) => node.type === "form")[0].props.onSubmit({ preventDefault() {} });
  assert.equal(JSON.parse(ui.calls[0].options.body).groupId, "g1");
  assert.equal(saved[0][1], false);
  const edit = harness("src/components/account-editor.tsx", "AccountEditor", { account, onClose() {}, onSaved: async () => {} });
  edit.field("account-email").props.onChange({ target: { value: "user@icloud.com" } });
  assert.equal(edit.field("account-host").props.value, "smtp.qq.com");
  assert.equal(edit.field("account-authPass").props.value, "");
  edit.field("account-provider").props.onChange({ target: { value: "icloud" } });
  assert.equal(edit.field("account-port").props.value, "587");
});

await test("粘贴300ms自动解析保草稿，预览不写，默认不盖587，返回修正保留替换授权码", async () => {
  const ui = harness("src/components/account-batch-dialog.tsx", "AccountBatchDialog", { onImported() {}, checkSettings: settings, groups: [{ id: "g1", name: "业务" }] });
  all(ui.render(), (node) => node.type === "Dialog")[0].props.onOpenChange(true);
  const raw = "邮箱\t授权码\nuser@icloud.com\tsynthetic-code";
  ui.field("batch-raw").props.onChange({ target: { value: raw } });
  ui.render(); await ui.flush();
  assert.equal(ui.calls.length, 0);
  assert.ok([...ui.timers.values()].some((timer) => timer.delay === 300));
  await ui.runTimers(300);
  assert.equal(ui.field("batch-raw").props.value, raw);
  assert.match(ui.text(), /已识别 1 行/);
  ui.field("batch-secret-0").props.onChange({ target: { value: "replacement-secret" } });
  ui.button("预览 1 个账号").props.onClick();
  assert.match(ui.text(), /smtp.mail.me.com:587/);
  assert.equal(ui.text().includes("synthetic-code"), false);
  assert.equal(ui.text().includes("replacement-secret"), false);
  assert.equal(ui.calls.length, 0);
  ui.button("返回修正").props.onClick(); ui.render(); await ui.flush();
  assert.equal(ui.field("batch-secret-0").props.value, "replacement-secret");
  await ui.field("batch-file").props.onChange({ target: { value: "invalid", files: [{ name: "bad.csv", size: 8, text: async () => "邮箱,未知列\na@qq.com,x" }] } });
  await ui.flush();
  assert.equal(ui.field("batch-raw").props.value, raw);
  assert.equal(ui.field("batch-secret-0").props.value, "replacement-secret");
  assert.equal([...ui.timers.values()].some((timer) => timer.delay === 300), false);
  ui.field("batch-group").props.onChange({ target: { value: "g1" } });
  ui.button("预览 1 个账号").props.onClick();
  ui.field("batch-auto-check").props.onChange({ target: { checked: false } });
  ui.field("batch-confirm").props.onChange({ target: { checked: true } });
  await ui.button("确认添加 1 个账号").props.onClick();
  const body = JSON.parse(ui.calls[0].options.body);
  assert.equal(body.groupId, "g1");
  assert.equal(Object.hasOwn(body.defaults, "host"), false);
  assert.equal(Object.hasOwn(body.defaults, "port"), false);
  assert.equal(Object.hasOwn(body.defaults, "secure"), false);
});

await test("部分导入失败保留未添加行草稿，成功与重复行不再保留授权码", async () => {
  const ui = harness("src/components/account-batch-dialog.tsx", "AccountBatchDialog", { onImported() {}, checkSettings: { ...settings, checkAfterSave: false } }, async () => ({ ok: true, json: async () => ({ total: 2, created: 1, skipped: 0, failed: 1, results: [{ row: 1, status: "created", id: "a-created", email: "one@qq.com", message: "added" }, { row: 2, status: "failed", email: "two@qq.com", message: "failed" }] }) }));
  all(ui.render(), (node) => node.type === "Dialog")[0].props.onOpenChange(true);
  ui.field("batch-raw").props.onChange({ target: { value: "one@qq.com\tfirst-secret\ntwo@qq.com\tsecond-secret" } });
  ui.render(); await ui.flush(); await ui.runTimers(300);
  ui.button("预览 2 个账号").props.onClick();
  ui.field("batch-confirm").props.onChange({ target: { checked: true } });
  await ui.button("确认添加 2 个账号").props.onClick();
  assert.match(ui.text(), /仅未添加行的草稿/);
  ui.button("修正未添加的 1 行").props.onClick();
  assert.equal(ui.field("batch-email-0").props.value, "two@qq.com");
  assert.equal(ui.field("batch-raw").props.value, "");
  ui.button("预览 1 个账号").props.onClick();
  assert.match(ui.text(), /two@qq.com/);
  assert.equal(ui.text().includes("one@qq.com"), false);
  assert.equal(ui.text().includes("second-secret"), false);
});

await test("全选checked=true，部分选择indeterminate，分组/平台过滤兼容隐藏选择", async () => {
  const ui = harness("src/app/accounts/page.tsx", "default", {}, async (url) => ({ ok: true, json: async () => url === "/api/accounts" ? [account, { ...account, id: "a2", name: "另一个", email: "other@gmail.com", groupId: "g1", group: { id: "g1", name: "业务" }, provider: { id: "gmail", label: "Gmail" } }] : url === "/api/accounts/check-settings" ? settings : url === "/api/account-groups" ? [{ id: "g1", name: "业务" }] : [] }));
  ui.render(); await ui.flush();
  const headers = all(ui.render(), node => node.type === "th");
  assert.equal(headers.length, 8);
  assert.match(text(headers[5]), /最近活动.*北京时间/);
  for (const row of all(ui.render(), node => node.type === "tr")) {
    const cells = all(row, node => node.type === "td");
    if (!cells.length) continue;
    assert.equal(cells.length, 8);
    assert.equal(all(cells[5], node => typeof node.type === "function" && node.type.name === "AccountActivityTime").length, 2);
    assert.match(text(cells[5]), /上次可用性检测.*上次发件成功/);
    assert.equal(all(cells[3], node => typeof node.type === "function" && node.type.name === "AccountActivityTime").length, 0);
    assert.equal(all(cells[4], node => typeof node.type === "function" && node.type.name === "AccountCheckResult")[0].props.showTime, false);
  }
  const selectAll = () => all(ui.render(), (node) => node.props?.["aria-label"] === "选择当前页账号")[0];
  selectAll().props.onChange();
  assert.equal(selectAll().props.checked, true);
  assert.equal(selectAll().props["aria-checked"], true);
  assert.ok(ui.button("取消选择本页"));
  all(ui.render(), (node) => node.props?.["aria-label"] === "选择 合成账号")[0].props.onChange();
  assert.equal(selectAll().props.checked, false);
  const element = {}; selectAll().props.ref(element);
  assert.equal(element.indeterminate, true);
  assert.equal(selectAll().props["aria-checked"], "mixed");
  ui.field("account-group-filter").props.onChange({ target: { value: "none" } });
  assert.match(ui.text(), /筛选外隐藏 1/);
  ui.field("account-provider-filter").props.onChange({ target: { value: "qq" } });
  assert.match(ui.text(), /匹配 1 \/ 总计 2/);
});

await test("检测成功仅按API标识展示自动启用，未知不宣称改状态", async () => {
  for (const autoEnabled of [true, false]) {
    const ui = harness("src/components/account-check-result.tsx", "AccountCheckResult", {}, async () => ({ ok: true, json: async () => ({ success: true, connectionCheck: { state: "passed", message: "连接通过", autoEnabled }, autoEnabled }) }));
    const result = await ui.component.testAccountConnection("synthetic-id");
    assert.equal(result.autoEnabled, autoEnabled);
    assert.equal(result.check.autoEnabled, autoEnabled);
    assert.match(result.message, autoEnabled ? /已自动启用/ : /保持不变/);
  }
  const unknown = harness("src/components/account-check-result.tsx", "AccountCheckResult", {}, async () => { throw new Error(); });
  const result = await unknown.component.testAccountConnection("synthetic-id");
  assert.equal(result.check.state, "unknown"); assert.equal(result.autoEnabled, false);
});

await test("账号时间按北京时间显示，空记录不造时间，紧凑检测区与检测中仍保留上次完成时间", () => {
  const value = "2026-12-05T18:03:04Z";
  const time = harness("src/components/account-check-result.tsx", "AccountActivityTime", { value, empty: "暂无记录" });
  assert.match(time.text(), /2026\/12\/06 02:03:04/);
  assert.equal(time.render().props.dateTime, "2026-12-05T18:03:04.000Z");
  for (const missing of [null, undefined, "invalid"]) assert.equal(harness("src/components/account-check-result.tsx", "AccountActivityTime", { value: missing, empty: "暂无记录" }).text(), "暂无记录");
  for (const busy of [true, false]) {
    const result = harness("src/components/account-check-result.tsx", "AccountCheckResult", { check: { state: "stale", checkedAt: value, message: "配置变化" }, compact: true, busy });
    assert.match(result.text(), /上次可用性检测时间/);
    assert.equal(all(result.render(), node => typeof node.type === "function" && node.type.name === "AccountActivityTime")[0].props.value, value);
    const hidden = harness("src/components/account-check-result.tsx", "AccountCheckResult", { check: { state: "stale", checkedAt: value, message: "配置变化" }, compact: true, busy, showTime: false });
    assert.equal(all(hidden.render(), node => typeof node.type === "function" && node.type.name === "AccountActivityTime").length, 0);
    assert.match(hidden.text(), busy ? /检测中/ : /配置已变更/);
  }
});

await test("定期检测必须显式勾选后保存，读取与打开设置不写配置或发起SMTP", async () => {
  const changed = [];
  const ui = harness("src/components/account-check-settings.tsx", "AccountCheckSettings", { value: settings, onChanged: (value) => changed.push(value) }, async (_url, options) => ({ ok: true, json: async () => JSON.parse(options.body) }));
  all(ui.render(), (node) => node.type === "Dialog")[0].props.onOpenChange(true);
  assert.equal(ui.calls.length, 0);
  const periodic = all(ui.render(), (node) => node.type === "label" && text(node).startsWith("定期检测"))[0];
  const checkbox = all(periodic, (node) => node.type === "input")[0];
  assert.equal(checkbox.props.checked, false);
  checkbox.props.onChange({ target: { checked: true } });
  ui.field("check-interval").props.onChange({ target: { value: "120" } });
  assert.equal(ui.calls.length, 0);
  await ui.button("保存设置").props.onClick();
  assert.equal(ui.calls.length, 1);
  assert.equal(ui.calls[0].url, "/api/accounts/check-settings");
  assert.equal(JSON.parse(ui.calls[0].options.body).periodicEnabled, true);
  assert.equal(changed[0].intervalMinutes, 120);
});
