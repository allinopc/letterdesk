import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";
import ts from "typescript";
import * as pagination from "../src/lib/list-pagination.ts";
import * as contactOperations from "../src/lib/contact-operations.ts";

const contacts = Array.from({ length: 3978 }, (_, index) => ({ id: `contact-${index}`, name: `Contact ${index}`, email: `contact${index}@example.invalid`, tags: '["customer"]', customer: "Synthetic", groupId: null, createdAt: "2026-12-03T00:00:00Z" }));
const interactions = contacts.map((contact, index) => ({ contactEmail: contact.email, contactName: contact.name, customer: contact.customer, opens: index, clicks: index % 3, lastOpenedAt: null, lastClickedAt: null, lastClickUrl: null }));
const tracking = { summary: { sent: 5998, opened: 6, openRate: 6 / 5998, totalClicks: 0, clickedContacts: 0, clickRate: 0 }, contacts: interactions, perTask: [], tasks: [] };

function harness(relativeFile, respond) {
  const state = [], effects = [], timers = new Map(), requests = [];
  let cursor = 0, timerId = 0;
  const react = {
    useState(initial) { const index = cursor++; if (!(index in state)) state[index] = typeof initial === "function" ? initial() : initial; return [state[index], (next) => { state[index] = typeof next === "function" ? next(state[index]) : next; }]; },
    useRef(initial) { const index = cursor++; if (!(index in state)) state[index] = { current: initial }; return state[index]; },
    useMemo(work) { cursor++; return work(); },
    useCallback(callback, dependencies) { const index = cursor++; if (!state[index] || dependencies.some((value, i) => value !== state[index].dependencies[i])) state[index] = { callback, dependencies }; return state[index].callback; },
    useEffect(effect, dependencies) { const index = cursor++; if (!state[index] || dependencies.some((value, i) => value !== state[index].dependencies[i])) { state[index]?.cleanup?.(); state[index] = { dependencies }; effects.push(() => { state[index].cleanup = effect(); }); } },
  };
  const jsx = (type, props) => ({ type, props: props || {} });
  const source = ts.transpileModule(readFileSync(new URL(relativeFile, import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const testModule = { exports: {} };
  vm.runInNewContext(source, {
    module: testModule, exports: testModule.exports, console, AbortController, AbortSignal, URLSearchParams, queueMicrotask,
    window: { setTimeout(callback, delay) { const id = ++timerId; timers.set(id, { callback, delay }); return id; }, clearTimeout(id) { timers.delete(id); }, addEventListener() {}, removeEventListener() {} },
    setTimeout(callback, delay) { const id = ++timerId; timers.set(id, { callback, delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
    require(name) {
      if (name === "react") return react;
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
      if (name === "@/lib/list-pagination") return pagination;
      if (name === "@/lib/contact-operations") return contactOperations;
      if (name === "@/components/contact-editor") return { ContactEditor: "ContactEditor", contactTags: raw => JSON.parse(raw || "[]"), contactJson: async (url, options = {}) => { requests.push({ url, signal: options.signal }); return respond(url, options); } };
      if (name === "sonner") return { toast: { error() {}, success() {}, warning() {} } };
      if (name === "@/lib/utils") return { cn: (...parts) => parts.filter(Boolean).join(" ") };
      if (name === "@/components/ui/button") return { Button: "Button", buttonVariants: () => "button" };
      return new Proxy({}, { get: (_target, key) => key === "__esModule" ? true : String(key) });
    },
    fetch: async (url, options = {}) => { requests.push({ url, signal: options.signal }); return { ok: true, status: 200, json: async () => respond(url, options) }; },
  });
  const render = () => { cursor = 0; return testModule.exports.default(); };
  const findAll = (node, predicate) => !node || typeof node !== "object" ? [] : Array.isArray(node) ? node.flatMap((child) => findAll(child, predicate)) : [...(predicate(node) ? [node] : []), ...findAll(node.props?.children, predicate)];
  const text = (node) => typeof node === "string" || typeof node === "number" ? String(node) : Array.isArray(node) ? node.map(text).join("") : node?.props ? text(node.props.children) : "";
  const all = (type) => findAll(render(), (node) => node.type === type);
  const flush = async () => { for (let pass = 0; pass < 6; pass++) { render(); while (effects.length) effects.shift()(); for (const [id, timer] of [...timers]) { timers.delete(id); timer.callback(); } for (let i = 0; i < 12; i++) await Promise.resolve(); } };
  return { render, all, text, requests, flush, timers, unmount() { for (const item of state) item?.cleanup?.(); } };
}

test("pagination visits every record exactly once and clamps pages after a list shrinks", () => {
  const seen = [];
  for (let page = 1; page <= Math.ceil(3978 / 50); page++) {
    const range = pagination.getListPage(3978, page, 50);
    seen.push(...contacts.slice(range.offset, range.end).map((contact) => contact.id));
    assert.ok(range.end - range.offset <= 50);
  }
  assert.equal(new Set(seen).size, 3978);
  assert.equal(seen.length, 3978);
  assert.equal(pagination.getListPage(3, 80, 50).page, 1);
  assert.equal(pagination.getListPage(0, -4, 5000).pageSize, 50);
});

const respondContacts = (url, options = {}) => {
  if (url === "/api/groups") return [];
  if (url === "/api/contacts/facets") return { tags: ["customer"] };
  if (url === "/api/contacts/selection") { const body = JSON.parse(options.body), matching = contacts.filter(contact => !body.filters.search || contact.name.toLowerCase().includes(body.filters.search.toLowerCase())); return body.selectedIds ? { matchingSelectedIds: matching.filter(contact => body.selectedIds.includes(contact.id)).map(contact => contact.id), total: matching.length } : { ids: matching.map(contact => contact.id), total: matching.length }; }
  const params = new URLSearchParams(url.split("?")[1]), matching = contacts.filter(contact => !params.get("search") || contact.name.toLowerCase().includes(params.get("search").toLowerCase())), size = Number(params.get("pageSize") || 50), current = Number(params.get("page") || 1);
  return { data: matching.slice((current - 1) * size, current * size), total: matching.length, totalAll: contacts.length, page: current, pageSize: size, totalPages: Math.ceil(matching.length / size) };
};
test("contacts request bounded server pages while select-all still covers all matching contacts", async () => {
  const page = harness("../src/app/contacts/page.tsx", respondContacts);
  page.render(); await page.flush();
  const body = page.all("TableBody")[0];
  assert.equal(body.props.children.length, 50);
  const selectAll = page.all("Button").find(node => page.text(node).startsWith("选择全部匹配"));
  selectAll.props.onClick(); await page.flush();
  assert.equal(page.all("Checkbox").find((node) => node.props["aria-label"])?.props.checked, true);
  assert.ok(page.text(page.render()).includes("3978"));
  const navigator = page.all("ListPagination")[0]; navigator.props.onPageChange(2); await page.flush();
  assert.equal(page.all("TableBody")[0].props.children[0].props.children[2].props.children, "contact50@example.invalid");
  assert.equal(page.all("Checkbox")[1].props.checked, true);
  navigator.props.onPageSizeChange(100); await page.flush();
  assert.equal(page.all("TableBody")[0].props.children.length, 100);
  page.unmount();
});

test("server search covers all contacts without reloading unchanged groups", async () => {
  const page = harness("../src/app/contacts/page.tsx", respondContacts);
  page.render(); await page.flush();
  const initial = page.requests.length;
  page.all("Input").find(node => node.props["aria-label"] === "搜索联系人").props.onChange({ target: { value: "Contact 3977" } });
  page.render(); await page.flush();
  assert.ok(page.requests.length > initial);
  assert.ok(page.requests.some(request => request.url.includes("search=Contact+3977")));
  const body = page.all("TableBody")[0]; assert.equal(body.props.children.length, 1);
  assert.equal(body.props.children[0].props.children[2].props.children, "contact3977@example.invalid");
  assert.equal(page.requests.filter(request => request.url === "/api/groups").length, 1);
  page.unmount(); assert.equal(page.requests.at(-1).signal.aborted, true);
});

test("tracking requests bounded server pages while preserving full summary and total", async () => {
  const page = harness("../src/app/tracking/page.tsx", url => { const params = new URLSearchParams(url.split("?")[1]), size = Number(params.get("pageSize") || 50), current = Number(params.get("page") || 1); return { ...tracking, contacts: interactions.slice((current - 1) * size, current * size), totalContacts: interactions.length, page: current, pageSize: size, totalPages: Math.ceil(interactions.length / size), totalTasks: 0, perTaskLimit: 200 }; });
  page.render(); await page.flush();
  assert.equal(page.all("TableBody")[0].props.children.length, 50);
  assert.ok(page.text(page.render()).includes("5998"));
  const navigator = page.all("ListPagination")[0];
  assert.equal(navigator.props.total, 3978);
  navigator.props.onPageChange(80); await page.flush();
  assert.equal(page.all("TableBody")[0].props.children.length, 28);
  assert.equal(page.requests.length, 2);
  assert.ok(page.requests[1].url.includes("page=80"));
  page.unmount();
  assert.equal(page.requests[0].signal.aborted, true);
});
