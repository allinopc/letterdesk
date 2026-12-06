import "dotenv/config";
import { defineConfig } from "prisma/config";
import { databaseConfig } from "./scripts/deployment-config.mjs";

const database = databaseConfig();

export default defineConfig({
  schema: database.schema,
  migrations: { path: database.migrations },
  // Empty is deliberate: generate works offline, no placeholder server is used.
  // Prisma 7.8 schema-only diff also requires the datasource object to exist.
  datasource: { url: database.url ?? "" },
});
