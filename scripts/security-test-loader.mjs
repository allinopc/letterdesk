import { registerHooks } from "node:module";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve as resolvePath, dirname } from "node:path";
import ts from "typescript";

const root = resolvePath(dirname(fileURLToPath(import.meta.url)), "..");
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/server") specifier = "next/server.js";
    if (specifier === "@/lib/db" || specifier === "./db") return { url: "test:db", shortCircuit: true };
    if (specifier === "@/lib/auth") return { url: "test:auth", shortCircuit: true };
    if (specifier.startsWith("@/")) specifier = pathToFileURL(resolvePath(root, "src", specifier.slice(2))).href;
    if (specifier.startsWith("file:") || specifier.startsWith(".")) {
      const url = new URL(specifier, context.parentURL);
      if (!/\.[cm]?[jt]sx?$/.test(url.pathname) && existsSync(fileURLToPath(url) + ".ts")) {
        return { url: url.href + ".ts", shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "test:db") return { format: "module", source: "export const prisma = globalThis.__securityDb;", shortCircuit: true };
    if (url === "test:auth") return { format: "module", source: "export async function requireAuth() { return globalThis.__securityUser; }", shortCircuit: true };
    if (url.endsWith(".ts") && !url.includes("node_modules")) {
      const source = ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      }).outputText;
      return { format: "module", source, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});
