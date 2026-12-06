import { createRequire } from "node:module";
import { PrismaClient } from "@/generated/prisma/client";

const requireOptional = createRequire(import.meta.url);

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

function createClient() {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) throw new Error("DATABASE_URL is required before accessing the database");
  if (!url.startsWith("file:") && !url.startsWith("postgresql://") && !url.startsWith("postgres://")) {
    throw new Error("DATABASE_URL must use a supported SQLite or PostgreSQL URL");
  }

  // 平台托管 PostgreSQL：使用 @prisma/adapter-pg 驱动适配器（纯 JS，无需编译）。
  // 用变量包裹包名，防止打包器在构建期静态解析该依赖——即便本地未安装也不影响构建，
  // 运行时容器已安装则正常加载。
  if (url.startsWith("postgresql://") || url.startsWith("postgres://")) {
    const pgPkg = "@prisma/adapter-pg";
    const { PrismaPg } = requireOptional(pgPkg);
    const adapter = new PrismaPg({
      connectionString: url,
      // 平台侧另有代理连接池，应用侧每个进程少量连接即可
      max: 5,
    });
    return new PrismaClient({ adapter });
  }

  // 本地 / 开发：SQLite（better-sqlite3 驱动适配器）。
  // 仅本地 Docker 会走到这里，平台走 postgres 分支，故按需 require，
  // 避免平台因缺少原生编译依赖（better-sqlite3）而安装/构建失败。
  // 用变量包裹包名，防止打包器在构建期静态解析该可选依赖（平台未安装也不应报错）。
  const sqlitePkg = "@prisma/adapter-better-sqlite3";
  // Load the optional native driver only for SQLite deployments.
  const { PrismaBetterSqlite3 } = requireOptional(sqlitePkg);
  const dbPath = url.replace(/^file:/, "");
  // Yield lock contention to bounded application retries instead of blocking the Node event loop.
  const adapter = new PrismaBetterSqlite3({ url: `file:${dbPath}`, timeout: 100 });
  return new PrismaClient({ adapter });
}

let client: PrismaClient | undefined = globalForPrisma.prisma;
function getClient(): PrismaClient {
  if (!client) {
    client = createClient();
    if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = client;
  }
  return client;
}

// Route modules are imported during offline production builds. Delay adapter and
// connection initialization until a database member is actually used at runtime.
export const prisma = new Proxy({} as PrismaClient, {
  get(_target, property) {
    const active = getClient();
    const value = Reflect.get(active, property, active);
    return typeof value === "function" ? value.bind(active) : value;
  },
});
