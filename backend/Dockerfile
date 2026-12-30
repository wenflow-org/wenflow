FROM node:22.23.4-slim AS builder

RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY backend/package.json backend/package-lock.json ./
# 共享契约包以 file:../packages/contracts 被引用：WORKDIR=/app → 解析到 /packages/contracts
COPY packages/contracts/ /packages/contracts/
# 链接依赖不会自动安装契约包自身依赖；schemas 子入口运行时 require('zod')，必须单独 npm ci
# sqlite3@6 的 napi 预编译二进制要求 GLIBC_2.38，而 builder/runtime 同为 node:22.23.4-slim
# （Debian bookworm / glibc 2.36），直接下载预编译包会让 runtime 加载失败：
# `ERR_DLOPEN_FAILED: libm.so.6: version GLIBC_2.38 not found`（备份/还原/vacuum CLI 依赖 sqlite3）。
# 处理：在 builder 强制从源码重编 sqlite3，链接与 runtime 相同的 glibc。node-gyp@12 自行下载解包
# headers 在当前环境报 `extract needs input or file`，故先用 node fetch + 系统 tar 预取同版本 headers，
# 再显式 `npm rebuild sqlite3 --build-from-source --nodedir=...`（builder 已装 python3/make/g++；
# 仅靠 npm_config_build_from_source 环境变量在 npm ci 下不生效，实测仍留下预编译二进制）。
RUN node -e "fetch('https://nodejs.org/download/release/v22.23.4/node-v22.23.4-headers.tar.gz').then(r => { if (!r.ok) throw new Error('headers HTTP ' + r.status); return r.arrayBuffer(); }).then(b => require('fs').writeFileSync('/tmp/node-headers.tar.gz', Buffer.from(b)))" \
  && mkdir -p /tmp/node-headers \
  && tar -xzf /tmp/node-headers.tar.gz -C /tmp/node-headers --strip-components=1 \
  && npm --prefix /packages/contracts ci \
  && npm ci \
  && npm rebuild sqlite3 --build-from-source --nodedir=/tmp/node-headers --foreground-scripts \
  && rm -rf /tmp/node-headers /tmp/node-headers.tar.gz

COPY backend/prisma/ ./prisma/
RUN npx prisma generate

COPY backend/src/ ./src/
RUN npx prisma generate --schema=prisma/system/schema.prisma

COPY backend/tsconfig.json backend/tsconfig.build.json ./
COPY backend/scripts/clean-dist.js backend/scripts/copy-system-prisma-client.js ./scripts/
# #139：src/config/misconception-corpus.ts 编译期静态 import ../../config/misconception-corpus.json，
# 干净构建上下文缺该目录会在 tsc 报 TS2307（本机不暴露：工作区磁盘上已有 backend/config/）。
# 注意 dist 产物运行时同样 require 该 JSON（tsc 不内联 JSON），runtime 阶段的 config/ COPY 不可省。
COPY backend/config/ ./config/
RUN npm run build

COPY prompts/ ./prompts/
COPY virtual-learners/ ./virtual-learners/


FROM node:22.23.4-slim AS runtime

RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=builder /app/package.json /app/package-lock.json ./
# 运行时仍需契约包（dist 产物 require @wenflow/contracts）
COPY packages/contracts/ /packages/contracts/
# 同上：契约包运行期依赖必须装在 /packages/contracts/node_modules，不能只装 backend
RUN npm --prefix /packages/contracts ci --omit=dev && npm ci --omit=dev && npm cache clean --force

# runtime 阶段自己的 `npm ci --omit=dev` 会再次下载 sqlite3 的 napi 预编译二进制（要求 GLIBC_2.38，
# 在 bookworm 上无法加载）；用 builder 中按同版 glibc 源码编译的产物覆盖，保证备份/还原/vacuum CLI
# 在 runtime 镜像中可加载 sqlite3。
COPY --from=builder /app/node_modules/sqlite3/build/Release/node_sqlite3.node /app/node_modules/sqlite3/build/Release/node_sqlite3.node

COPY --from=builder /app/dist/ ./dist/
# 运维 CLI 必须随 dist 进入 runtime 镜像：密钥审计/轮换（无 ts-node/src 也可执行）与备份/还原/vacuum。
RUN test -f dist/operations/secrets-migration.cli.js \
  && test -f dist/operations/database-backup.cli.js \
  && test -f dist/operations/database-vacuum.cli.js
COPY --from=builder /app/prisma/ ./prisma/
# #140：npm ci --omit=dev 时 /app 下还没有 prisma/，@prisma/client 的 postinstall 找不到 schema
# 会跳过生成 → 启动即崩 "@prisma/client did not initialize yet"。prisma CLI 在 dependencies 里，
# --omit=dev 仍可用；generate 不连库，占位 URL 仅为满足 schema 的 env 引用。
# System DB 的自定义 Client 已由 builder 生成并随 dist/ 带入，这里只需生成主库 Client。
RUN DATABASE_URL="file:./dev.db" SYSTEM_DATABASE_URL="file:../system.db" npx prisma generate
COPY --from=builder /app/prompts/ ./prompts/
COPY --from=builder /app/virtual-learners/ ./virtual-learners/
COPY backend/config/ ./config/
COPY backend/scripts/validate-runtime-environment.js ./scripts/validate-runtime-environment.js
# migrate 服务在 runtime 镜像里执行 prisma:migrate:deploy:all，其中遥测库迁移必须是纯 JS
# （runtime 没有 ts-node，也没有 src/）。脚本缺失会让 backend 容器永远等不到 migrate 完成。
COPY backend/scripts/deploy-telemetry-schema.js ./scripts/deploy-telemetry-schema.js

RUN groupadd --system --gid 10001 wenflow \
  && useradd --system --uid 10001 --gid 10001 --home-dir /app --shell /usr/sbin/nologin wenflow \
  && mkdir -p /app/data/logs /app/data/.runtime /app/data/config \
  && chown -R wenflow:wenflow /app/data

# #141：单实例锁目录可被 WENFLOW_RUNTIME_DIR 覆盖（src/utils/instance-lock.ts）。
# 容器内包根 /app 归 root、以 uid 10001 运行，默认的 <包根>/.runtime 必然 EACCES；
# 指到非 root 可写的数据卷子目录（/app/data 已挂 wenflow_data 卷并 chown）。
# 本地开发不设该变量，行为完全不变（backend/.runtime）。
ENV WENFLOW_RUNTIME_DIR=/app/data/.runtime

# 数据卷根（task-41）：独立遥测库相对路径 `file:./telemetry.db` 与文件资产默认根（prompts / config /
# uploads/materials）都以它为锚，保证 Docker 下遥测库与资料/配置/提示词全部落在 wenflow_data 卷内。
# 不改变「是否启用独立遥测库」：TELEMETRY_DATABASE_URL 仍只在 backend/.env 显式配置时生效。
ENV WENFLOW_DATA_DIR=/app/data

# 零 Key 配置可写（task-36）：管理台写入的 llm-providers.json / mcp.json 默认落在数据卷
# /app/data/config。镜像内 /app/config 由 root 拥有，uid 10001 运行时不可写，故把可写配置
# 指向已挂载 wenflow_data 卷且 chown 给 wenflow 的 /app/data/config。
# 这里只是镜像默认值：compose 的 env_file（backend/.env）或显式 environment 均可覆盖，
# 已有部署在 .env 中自定义的 LLM_PROVIDERS_CONFIG / MCP_CONFIG_PATH 不受影响。
# 因此 docker-compose.yml 的 environment 不硬编码这两个变量。
ENV LLM_PROVIDERS_CONFIG=/app/data/config/llm-providers.json
ENV MCP_CONFIG_PATH=/app/data/config/mcp.json

COPY backend/docker-entrypoint.sh ./
RUN sed -i 's/\r$//' docker-entrypoint.sh && chmod +x docker-entrypoint.sh

USER wenflow

EXPOSE 3001
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENTRYPOINT ["sh", "./docker-entrypoint.sh"]
