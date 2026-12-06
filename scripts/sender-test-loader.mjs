import { registerHooks } from "node:module";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, resolve } from "node:path";
import ts from "typescript";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("@prisma/client/")) return next(specifier, { ...context, parentURL: pathToFileURL(resolve(root, "scripts/sender-test-loader.mjs")).href });
    if (specifier === "next/server") specifier = "next/server.js";
    if (specifier === "@/lib/db") return { url: "sender-test:db", shortCircuit: true };
    if (specifier === "@/lib/auth") return { url: "sender-test:auth", shortCircuit: true };
    if (specifier === "@/lib/sender") return { url: "sender-test:sender", shortCircuit: true };
    if (specifier.startsWith("@/")) specifier = pathToFileURL(resolve(root, "src", specifier.slice(2))).href;
    if (specifier.startsWith("file:") || specifier.startsWith(".")) {
      const url = new URL(specifier, context.parentURL);
      if (!/\.[cm]?[jt]sx?$/.test(url.pathname) && existsSync(fileURLToPath(url) + ".ts")) return { url: url.href + ".ts", shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === "sender-test:db") return { format: "module", source: "export const prisma = globalThis.__senderTestDb;", shortCircuit: true };
    if (url === "sender-test:auth") return { format: "module", source: "export async function requireAuth() { return globalThis.__senderTestUser; }", shortCircuit: true };
    if (url === "sender-test:sender") return { format: "module", source: `import { confirmStoredTask } from ${JSON.stringify(pathToFileURL(resolve(root, "src/lib/task-workflow.ts")).href)}; export const sendQueue=globalThis.__senderTestQueue; export const startTaskSend=(id,u,token)=>sendQueue.start(id,u,(tx,task)=>confirmStoredTask(tx,task,token)); export const stopTaskSend=(id,u,a)=>sendQueue.control(id,u,a);`, shortCircuit: true };
    if (url.endsWith(".ts")) return { format: "module", source: ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    }).outputText, shortCircuit: true };
    return next(url, context);
  },
});
