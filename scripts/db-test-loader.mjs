// Test-only TypeScript/alias support. Never imports application db.ts or .env.
import "./security-test-loader.mjs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    // A generated client under the OS temp directory must still use this project's
    // installed Prisma runtime, without writing into src/generated or node_modules.
    if (specifier.startsWith("@prisma/") && context.parentURL?.startsWith("file:")) {
      const parent = fileURLToPath(context.parentURL).replaceAll("\\", "/");
      if (parent.includes("/email-security-db-")) {
        return nextResolve(specifier, { ...context, parentURL: new URL("../package.json", import.meta.url).href });
      }
    }
    return nextResolve(specifier, context);
  },
});
