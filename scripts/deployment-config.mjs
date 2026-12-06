import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Shared by the Prisma CLI and startup: never infer a provider from a fallback URL.
export function databaseConfig(env = process.env, root = projectRoot) {
  const schema = env.PRISMA_SCHEMA_FILE?.trim() || "prisma/schema.prisma";
  const schemaPath = path.resolve(root, schema);
  const source = readFileSync(schemaPath, "utf8");
  const provider = source.match(/datasource\s+\w+\s*\{[^}]*\bprovider\s*=\s*"([^"]+)"/s)?.[1];
  if (provider !== "sqlite" && provider !== "postgresql") {
    throw new Error("PRISMA_SCHEMA_FILE must select a SQLite or PostgreSQL datasource");
  }

  let url = env.DATABASE_URL?.trim() || undefined;
  if (url) {
    if (provider === "sqlite") {
      if (!url.startsWith("file:") || !url.slice(5) || url === "file::memory:") {
        throw new Error("DATABASE_URL must be a persistent file: URL for the SQLite schema");
      }
      // Resolve against the application root for both Prisma and the runtime adapter.
      url = `file:${path.resolve(root, url.slice(5))}`;
    } else {
      let parsed;
      try {
        parsed = new URL(url);
      } catch {
        throw new Error("DATABASE_URL must be a valid PostgreSQL URL for the PostgreSQL schema");
      }
      if (!["postgres:", "postgresql:"].includes(parsed.protocol) || !parsed.hostname || parsed.pathname.length < 2) {
        throw new Error("DATABASE_URL must be a PostgreSQL URL with a database name for the PostgreSQL schema");
      }
    }
  }

  return {
    schema: schemaPath,
    provider,
    url,
    migrations: path.resolve(root, provider === "sqlite" ? "prisma/migrations" : "prisma/migrations-postgresql"),
  };
}

export function validateStartup(env = process.env, root = projectRoot) {
  const database = databaseConfig(env, root);
  if (!database.url) throw new Error("DATABASE_URL is required");
  const generated = readFileSync(path.join(root, "src/generated/prisma/internal/class.ts"), "utf8");
  const generatedProvider = generated.match(/"activeProvider"\s*:\s*"([^"]+)"/)?.[1];
  if (generatedProvider !== database.provider) {
    throw new Error("Generated Prisma client provider does not match PRISMA_SCHEMA_FILE; regenerate and rebuild for the selected provider");
  }
  if (!env.JWT_SECRET || env.JWT_SECRET.trim().length < 32) {
    throw new Error("JWT_SECRET is required and must contain at least 32 characters");
  }
  const key = env.CREDENTIAL_ENCRYPTION_KEY || "";
  if (!/^[A-Za-z0-9+/]{43}=$/.test(key) || Buffer.from(key, "base64").length !== 32 || Buffer.from(key, "base64").toString("base64") !== key) {
    throw new Error("CREDENTIAL_ENCRYPTION_KEY must be a canonical base64-encoded random 32-byte key");
  }
  if (key === env.JWT_SECRET) {
    throw new Error("CREDENTIAL_ENCRYPTION_KEY must be independent of JWT_SECRET");
  }
  const port = env.PORT ?? "5051";
  if (!/^[0-9]+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535");
  }
  return { ...database, port: String(Number(port)) };
}
