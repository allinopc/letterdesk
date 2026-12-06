import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import vm from "node:vm";
import ts from "typescript";
import { readFileSync } from "node:fs";
const execute = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const directory = await mkdtemp(join(tmpdir(), "email-security-db-contact-pages-"));
const dbUrl = `file:${join(directory, "contacts.db").replaceAll("\\", "/")}`;
process.env.DATABASE_URL = dbUrl;
process.env.DOTENV_CONFIG_PATH = join(directory, "missing.env");
process.env.SEND_QUEUE_DISABLED = "1";
let db, list, item, selection, facets, query;
const owner = "contacts-owner", foreign = "contacts-foreign";
const request = params => new Request(`http://localhost/api/contacts?${new URLSearchParams(params)}`);
const select = body => selection.POST(new Request("http://localhost/api/contacts/selection", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
const variables = JSON.stringify({ 产品: "x".repeat(16000), legacy: { keep: true } });

before(async () => {
  const schema = (await readFile(join(root, "prisma/schema.sqlite.prisma"), "utf8")).replace(/output\s*=\s*"\.\.\/src\/generated\/prisma"/, 'output = "./client"');
  await writeFile(join(directory, "schema.prisma"), schema);
  await writeFile(join(directory, "prisma.config.mjs"), `export default ${JSON.stringify({ schema: join(directory, "schema.prisma"), datasource: { url: dbUrl } })}`);
  for (const command of [["generate"], ["db", "push"]]) await execute(process.execPath, [join(root, "node_modules/prisma/build/index.js"), ...command, "--config", join(directory, "prisma.config.mjs")], { cwd: directory, env: process.env, timeout: 60000, maxBuffer: 2 * 1024 * 1024 });
  const { PrismaClient } = await import(pathToFileURL(join(directory, "client/client.ts")).href);
  db = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: dbUrl, timeout: 100 }) });
  for (const id of [owner, foreign]) await db.user.create({ data: { id, email: `${id}@example.invalid`, password: "synthetic" } });
  await db.contactGroup.create({ data: { id: "contact-group", userId: owner, name: "Synthetic" } });
  await db.contact.createMany({ data: Array.from({ length: 1123 }, (_, index) => ({ id: `contact-${String(index).padStart(4, "0")}`, userId: owner, email: `contact${index}@example.invalid`, name: index === 1122 ? "ÉCOLE ΙΣΤΑΝБУЛ" : `Contact ${index}`, customer: index === 1121 ? "客户İSTANBUL" : "Synthetic", groupId: index % 2 ? "contact-group" : null, tags: JSON.stringify(index % 3 ? ["wholesale"] : ["sale", "中文"]), variables, createdAt: new Date("2026-12-01T00:00:00Z") })) });
  await db.contact.create({ data: { id: "foreign-contact", userId: foreign, email: "foreign@example.invalid", name: "ÉCOLE", tags: '["private-tag"]', variables } });
  globalThis.__securityDb = db; globalThis.__securityUser = { id: owner };
  list = await import("../src/app/api/contacts/route.ts");
  item = await import("../src/app/api/contacts/[id]/route.ts");
  selection = await import("../src/app/api/contacts/selection/route.ts");
  facets = await import("../src/app/api/contacts/facets/route.ts");
  query = await import("../src/lib/contact-query.ts");
});
after(async () => { await db?.$disconnect(); console.log(`Synthetic contact pagination fixtures retained: ${directory}`); });

test("real SQLite pages are stable, bounded and omit large variables while legacy GET and detail retain them", async () => {
  const first = await (await list.GET(request({ page: "1", pageSize: "50" }))).json();
  const second = await (await list.GET(request({ page: "2", pageSize: "50" }))).json();
  assert.equal(first.total, 1123); assert.equal(first.totalAll, 1123); assert.equal(first.totalPages, 23);
  assert.equal(first.data.length, 50); assert.equal(second.data.length, 50);
  assert.equal(first.data[0].id, "contact-1122"); assert.equal(second.data[0].id, "contact-1072");
  assert.equal(new Set([...first.data, ...second.data].map(row => row.id)).size, 100);
  assert.ok(first.data.every(row => !Object.hasOwn(row, "variables") && !Object.hasOwn(row, "userId")));
  assert.ok(JSON.stringify(first).length < 20000);
  const bounded = await (await list.GET(request({ page: "1", pageSize: "100000" }))).json(); assert.equal(bounded.data.length, 100);
  const detail = await (await item.GET(null, { params: Promise.resolve({ id: first.data[0].id }) })).json(); assert.equal(detail.variables, variables);
  const renamed = await item.PUT(new Request("http://localhost/api/contacts/contact-1122", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "ÉCOLE ΙΣΤΑΝБУЛ renamed" }) }), { params: Promise.resolve({ id: first.data[0].id }) });
  assert.equal(renamed.status, 200); assert.equal((await renamed.json()).variables, variables);
  const legacy = await (await list.GET(request({ search: "contact1120@" }))).json(); assert.ok(Array.isArray(legacy)); assert.equal(legacy[0].variables, variables);
});

test("backend filters preserve Unicode locale folding, literal punctuation, none group and exact JSON tags across chunks", async () => {
  for (const search of ["école", "ιστανб", "i̇stanbul", "%", "_"]) {
    const expected = (await db.contact.findMany({ where: { userId: owner }, select: { id: true, name: true, email: true, customer: true } })).filter(row => [row.name, row.email, row.customer].some(value => value?.toLocaleLowerCase().includes(search.toLocaleLowerCase())));
    const body = await (await list.GET(request({ page: "1", search }))).json(); assert.equal(body.total, expected.length, search);
  }
  const params = { page: "2", pageSize: "25", groupId: "none", tag: "sale" };
  const result = await (await list.GET(request(params))).json();
  assert.equal(result.total, 188); assert.equal(result.page, 2); assert.equal(result.data.length, 25);
  assert.ok(result.data.every(row => row.groupId === null && JSON.parse(row.tags).includes("sale")));
  const clamped = await (await list.GET(request({ ...params, page: "999" }))).json(); assert.equal(clamped.page, 8); assert.equal(clamped.data.length, 13);
  assert.equal((await (await list.GET(request({ page: "1", tag: "sal" }))).json()).total, 0);
});

test("selection snapshots cover every matching page without bodies and selected counts exclude foreign and filtered IDs", async () => {
  const filters = { search: "contact", groupId: "none", tag: "sale" };
  const snapshot = await (await select({ filters })).json(); assert.equal(snapshot.ids.length, 188); assert.equal(snapshot.total, 188);
  assert.deepEqual(Object.keys(snapshot).sort(), ["ids", "total"]);
  const counts = await (await select({ filters, selectedIds: [snapshot.ids[0], snapshot.ids.at(-1), "foreign-contact", "contact-0001", "missing"] })).json();
  assert.deepEqual(counts.matchingSelectedIds, [snapshot.ids[0], snapshot.ids.at(-1)]);
  assert.equal((await select({ filters, selectedIds: Array(100001).fill("id") })).status, 400);
  assert.equal((await select({ filters, selectedIds: [42] })).status, 400);
  const tags = await (await facets.GET()).json(); assert.deepEqual(new Set(tags.tags), new Set(["sale", "wholesale", "中文"]));
  globalThis.__securityUser = { id: foreign };
  const other = await (await list.GET(request({ page: "1" }))).json(); assert.equal(other.total, 1); assert.equal(other.data[0].id, "foreign-contact");
  assert.deepEqual((await (await select({ filters: {} })).json()).ids, ["foreign-contact"]);
  assert.deepEqual((await (await facets.GET()).json()).tags, ["private-tag"]);
  globalThis.__securityUser = { id: owner };
});

function pageHarness(respond) {
  const state = [], effects = [], timers = new Map(), requests = []; let cursor = 0, timerId = 0;
  const react = {
    useState(initial) { const index = cursor++; if (!(index in state)) state[index] = typeof initial === "function" ? initial() : initial; return [state[index], next => { state[index] = typeof next === "function" ? next(state[index]) : next; }]; },
    useRef(initial) { const index = cursor++; if (!(index in state)) state[index] = { current: initial }; return state[index]; },
    useCallback(callback, dependencies) { const index = cursor++; if (!state[index] || dependencies.some((value, i) => value !== state[index].dependencies[i])) state[index] = { callback, dependencies }; return state[index].callback; },
    useEffect(effect, dependencies) { const index = cursor++; if (!state[index] || dependencies.some((value, i) => value !== state[index].dependencies[i])) { state[index]?.cleanup?.(); state[index] = { dependencies }; effects.push(() => { state[index].cleanup = effect(); }); } },
  };
  const jsx = (type, props) => ({ type, props: props || {} }); const testModule = { exports: {} };
  const source = ts.transpileModule(readFileSync(new URL("../src/app/contacts/page.tsx", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  vm.runInNewContext(source, {
    module: testModule, exports: testModule.exports, console, AbortController, AbortSignal, URLSearchParams,
    setTimeout(callback, delay) { const id = ++timerId; timers.set(id, { callback, delay }); return id; }, clearTimeout(id) { timers.delete(id); },
    require(name) {
      if (name === "react") return react;
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
      if (name === "@/lib/list-pagination") return { DEFAULT_LIST_PAGE_SIZE: 50 };
      if (name === "@/components/contact-editor") return { ContactEditor: "ContactEditor", contactTags: raw => JSON.parse(raw || "[]"), contactJson: async (url, options = {}) => { requests.push({ url, options }); return respond(url, options); } };
      if (name === "sonner") return { toast: { error() {}, info() {}, success() {} } };
      return new Proxy({}, { get: (_target, key) => key === "__esModule" ? true : String(key) });
    },
  });
  const render = () => { cursor = 0; return testModule.exports.default(); };
  const find = (node, type) => !node || typeof node !== "object" ? [] : Array.isArray(node) ? node.flatMap(child => find(child, type)) : [...(node.type === type ? [node] : []), ...find(node.props?.children, type)];
  const text = node => typeof node === "string" || typeof node === "number" ? String(node) : Array.isArray(node) ? node.map(text).join("") : node?.props ? text(node.props.children) : "";
  const flush = async () => { for (let pass = 0; pass < 8; pass++) { render(); while (effects.length) effects.shift()(); for (const [id, timer] of [...timers]) { timers.delete(id); timer.callback(); } for (let i = 0; i < 10; i++) await Promise.resolve(); } };
  return { render, text, requests, flush, all: type => find(render(), type), unmount() { for (const item of state) item?.cleanup?.(); } };
}

test("page loads summaries only, requests all-match IDs on demand, preserves hidden selection and fetches variables for editing", async () => {
  const rows = Array.from({ length: 1123 }, (_, index) => ({ id: `row-${index}`, email: `row${index}@example.invalid`, name: `Row ${index}`, customer: null, tags: '[]', groupId: null, createdAt: "2026-12-01T00:00:00Z" }));
  const page = pageHarness((url, options) => {
    if (url === "/api/groups") return [];
    if (url === "/api/contacts/facets") return { tags: [] };
    if (url === "/api/contacts/selection") { const body = JSON.parse(options.body); const matches = rows.filter(row => !body.filters.search || row.name.toLocaleLowerCase().includes(body.filters.search.toLocaleLowerCase())); return body.selectedIds ? { matchingSelectedIds: matches.filter(row => body.selectedIds.includes(row.id)).map(row => row.id), total: matches.length } : { ids: matches.map(row => row.id), total: matches.length }; }
    if (!url.includes("?")) return { ...rows.find(row => url.endsWith(row.id)), variables };
    const params = new URLSearchParams(url.split("?")[1]); const matches = rows.filter(row => !params.get("search") || row.name.toLocaleLowerCase().includes(params.get("search").toLocaleLowerCase())); const size = Number(params.get("pageSize")), current = Number(params.get("page"));
    return { data: matches.slice((current - 1) * size, current * size), total: matches.length, totalAll: rows.length, page: current, pageSize: size, totalPages: Math.ceil(matches.length / size) };
  });
  await page.flush(); assert.equal(page.all("TableBody")[0].props.children.length, 50);
  assert.equal(page.requests.filter(entry => entry.url === "/api/contacts/selection").length, 0);
  assert.ok(page.requests.some(entry => entry.url.startsWith("/api/contacts?page=1&pageSize=50")));
  page.all("Button").find(node => page.text(node).startsWith("选择全部匹配")).props.onClick(); await page.flush();
  assert.ok(page.text(page.render()).includes("已选 1123")); assert.equal(page.all("Checkbox")[1].props.checked, true);
  page.all("ListPagination")[0].props.onPageChange(2); await page.flush();
  assert.equal(page.all("TableBody")[0].props.children[0].props.children[2].props.children, "row50@example.invalid"); assert.equal(page.all("Checkbox")[1].props.checked, true);
  page.all("Input").find(node => node.props["aria-label"] === "搜索联系人").props.onChange({ target: { value: "Row 1122" } }); await page.flush();
  assert.equal(page.all("TableBody")[0].props.children.length, 1); assert.ok(page.text(page.render()).includes("筛选外隐藏 1122"));
  assert.equal(page.requests.filter(entry => entry.url === "/api/groups").length, 1); assert.equal(page.requests.filter(entry => entry.url === "/api/contacts/facets").length, 1);
  page.all("Button").find(node => page.text(node) === "编辑").props.onClick(); await page.flush(); assert.equal(page.all("ContactEditor")[0].props.contact.variables, variables);
  page.unmount(); assert.ok(page.requests.filter(entry => entry.options.signal).every(entry => entry.options.signal.aborted));
});

test("page ignores stale responses from old filters and old editor detail", async () => {
  const pending = []; let defer = false;
  const row = { id: "a", name: "old", email: "old@example.invalid", tags: "[]", groupId: null, createdAt: "2026-12-01T00:00:00Z" };
  const page = pageHarness(url => {
    if (url === "/api/groups") return [];
    if (url === "/api/contacts/facets") return { tags: [] };
    if (url.startsWith("/api/contacts?")) {
      if (defer) return new Promise(resolve => pending.push({ url, resolve }));
      return { data: [row], total: 1, totalAll: 1, page: 1, pageSize: 50, totalPages: 1 };
    }
    return new Promise(resolve => pending.push({ url, resolve }));
  });
  await page.flush(); page.all("Button").find(node => page.text(node) === "编辑").props.onClick(); await page.flush();
  page.all("Button").find(node => page.text(node) === "添加联系人").props.onClick(); pending.find(entry => entry.url === "/api/contacts/a").resolve({ ...row, variables }); await page.flush();
  assert.equal(page.all("ContactEditor")[0].props.contact, null);
  defer = true;
  const search = value => page.all("Input").find(node => node.props["aria-label"] === "搜索联系人").props.onChange({ target: { value } });
  search("first"); await page.flush(); search("latest"); await page.flush();
  const response = name => ({ data: [{ ...row, name }], total: 1, totalAll: 1, page: 1, pageSize: 50, totalPages: 1 });
  pending.find(entry => entry.url.includes("search=latest")).resolve(response("latest")); await page.flush();
  pending.find(entry => entry.url.includes("search=first")).resolve(response("first")); await page.flush();
  assert.equal(page.all("TableBody")[0].props.children[0].props.children[1].props.children, "latest"); page.unmount();
});

test("selection refuses an oversized snapshot explicitly rather than silently truncating", async () => {
  let chunk = 0;
  const fake = { contact: { findMany: async () => chunk++ < 201 ? Array.from({ length: 500 }, (_, index) => ({ id: `synthetic-${chunk}-${index}`, createdAt: new Date(0) })) : [] } };
  await assert.rejects(query.getContactSelection(fake, owner, { search: "", tag: "", groupId: "" }), error => error.status === 413 && /100000/.test(error.message));
});
