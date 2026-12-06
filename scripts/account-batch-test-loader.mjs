import "./security-test-loader.mjs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@prisma/") && context.parentURL?.startsWith("file:")) {
      const parent = fileURLToPath(context.parentURL).replaceAll("\\", "/");
      if (parent.includes("/email-security-db-account-batch-")) {
        return nextResolve(specifier, { ...context, parentURL: new URL("../package.json", import.meta.url).href });
      }
    }
    return nextResolve(specifier, context);
  },
});
