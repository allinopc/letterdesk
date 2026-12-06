# syntax=docker/dockerfile:1

# PostgreSQL by default; Compose overrides this at build time for SQLite.
ARG PRISMA_SCHEMA_FILE=prisma/schema.prisma

# ============================================================
# 阶段 1：生产构建（Prisma generate + next build）
# ============================================================
FROM node:22-slim AS builder
WORKDIR /app
# Each stage redeclares the global ARG so the generated client and runtime agree.
ARG PRISMA_SCHEMA_FILE
ENV PRISMA_SCHEMA_FILE=$PRISMA_SCHEMA_FILE
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
# SMTP regression tests generate an ephemeral certificate instead of storing a key.
RUN apt-get -o Acquire::Retries=3 update && apt-get -o Acquire::Retries=3 install -y --no-install-recommends openssl \
    && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
# postinstall may generate Prisma: provide its offline config and selected schema.
COPY prisma ./prisma
COPY prisma.config.ts ./prisma.config.ts
COPY scripts/deployment-config.mjs ./scripts/deployment-config.mjs
RUN npm ci
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

# Preserve installed native binaries and Prisma engines while removing build tools.
FROM builder AS production-dependencies
RUN npm prune --omit=dev --ignore-scripts --no-audit --no-fund

# ============================================================
# 阶段 2：运行镜像
# ============================================================
FROM node:22-slim AS runner
WORKDIR /app
ARG PRISMA_SCHEMA_FILE
ENV NODE_ENV=production
ENV PORT=5051
# DATABASE_URL and keys must be supplied at runtime; no conflicting SQLite default.
ENV NEXT_TELEMETRY_DISABLED=1

# 安装 openssl（Prisma 引擎依赖，消除 libssl 版本警告）
RUN apt-get update && apt-get install -y --no-install-recommends openssl \
    && rm -rf /var/lib/apt/lists/*

# 数据库文件持久化目录：PocketBay 挂载 /data 持久卷（跨更新保留）；本地 docker-compose 用 environment 覆盖为 /app/data
RUN mkdir -p /data

# 运行时同样透传 PRISMA_SCHEMA_FILE（本地 compose 会设为 sqlite；平台不传则使用默认 postgresql schema）
ENV PRISMA_SCHEMA_FILE=$PRISMA_SCHEMA_FILE

# 只复制正式运行依赖，保留已编译SQLite模块及Prisma迁移引擎。
COPY --from=production-dependencies /app/node_modules ./node_modules
# Explicit credential migration commands transpile trusted server-side TypeScript.
COPY --from=builder /app/node_modules/typescript ./node_modules/typescript

# 复制运行所需文件
COPY --from=builder /app/.next ./.next
COPY --from=builder /app/public ./public
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/package.json ./package.json
# Keep the selected license and upstream attribution with runtime distributions.
COPY --from=builder /app/LICENSE /app/LICENSE-MIT /app/NOTICE ./
COPY --from=builder /app/prisma.config.ts ./prisma.config.ts
COPY --from=builder /app/src/generated ./src/generated
# Credential rotation and backup validation are explicit server-side admin commands.
COPY --from=builder /app/src/lib ./src/lib
COPY --from=builder /app/scripts ./scripts

EXPOSE 5051

# Node is PID 1 and forwards termination signals to Prisma/Next, waiting for exit.
# .next contains the compiled instrumentation and sender worker chunks.
CMD ["node", "scripts/start.mjs"]
