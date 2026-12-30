# WenFlow 部署指南

## 环境要求

| 软件 | 版本 | 说明 |
|------|------|------|
| Node.js | 22.23.4+ | 运行环境（`engines` 要求 `>=22.23.4`，含安全修复） |
| npm | 9+ | 包管理器 |
| Git | 2.x | 版本控制 |
| Nginx | 最新稳定版 | 可选，仅 `-UseNginx` 模式需要 |

---

## 快速开始

### 方式一：跨平台一键启动（推荐，开发模式，支持无 Key 启动）

```bash
# 在项目根目录执行（Windows / Linux / macOS 通用）
npm run dev
```

脚本会自动：
- 自动创建并补齐 `backend/.env`（自动生成强随机 `JWT_SECRET` 与 `SECRET_ENCRYPTION_KEYS`，**不再要求先填 `AI_API_KEY`**）
- 自动安装依赖（缺少 `node_modules` 或缺关键运行时模块时，统一用 `npm ci`）
- 生成双 Prisma Client，并对主库和 System DB 分别执行 `prisma migrate deploy`
- 自动将核心 agent / skill prompts 从当前代码同步到数据库 ACTIVE 版本
- 检查开发端口（3001、5173）可用（被占用时报错退出，需要先手动停掉占用进程）
- 启动后端与前端开发服务
- 自动打开浏览器：若尚未配置模型密钥，直接打开 `/admin/overview` 欢迎引导并在终端打印默认管理员账号；已配好模型时打开学习端首页
- 后端/前端健康检查超时、Nginx 网关不可用或依赖安装失败时以非零退出码结束，不再打印“启动完成”

默认仅监听本机回环（后端 `127.0.0.1:3001`、Vite `127.0.0.1:5173`）；只有显式 `-Lan` 才开放局域网，见下文“局域网调试”。

如需在 Windows 下跳过 Prisma 初始化：

```powershell
.\start-dev.ps1 -SkipPrisma
```

（Linux / macOS 对应 `npm run dev -- --skip-prisma`。）

说明：`-SkipPrisma` 也会跳过启动前的 core prompt sync，仅适用于数据库 schema 和 prompts 都已准备好的环境。

### 方式二：一键测试部署（本机 Nginx，HTTP）

```powershell
# Nginx 在 PATH 中
.\start-dev.ps1 -UseNginx

# 指定域名
.\start-dev.ps1 -UseNginx -Domain demo.example.com

# Nginx 不在 PATH 中
.\start-dev.ps1 -UseNginx -NginxExePath "C:\nginx\nginx.exe"
```

`-UseNginx` 模式会自动：
- 构建前端（`npm run build`）
- 生成运行时配置 `runtime/nginx/wenflow.nginx.conf`
- 启动/重载脚本管理的 Nginx（若系统 nginx 或其他进程已占用 80 端口，脚本会报错退出，需先手动停止）
- 写入反向代理相关环境变量（`FRONTEND_URL`、`CORS_ORIGIN`、`TRUST_PROXY=127.0.0.1`）

### 方式三：手动启动

```powershell
# 先初始化 backend/.env（自动生成强随机 JWT_SECRET / 加密 Keyring；必须先于迁移）
npm run env:setup -- --auto

# 终端 A：后端（src 目录命令需在仓库根先装 contracts，再进 backend）
npm --prefix packages/contracts ci
cd backend
npm ci
npm run prisma:prepare
npm run prompts:sync-core
npm run dev:server

# 终端 B：前端
cd frontend
npm ci
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
npm run dev
```

补充说明：
- 依赖安装统一用 `npm ci`（不要用 `npm install`）：`npm install` 会按当前解析结果重写 `package-lock.json`，把来自镜像（registry.npmmirror.com）的 optional / peer 条目（如 `@parcel/watcher` 全平台、`@bufbuild/protobuf`）整批删除；`npm ci` 严格按 lockfile 安装且不改写 lockfile，CI 亦统一使用 `npm ci`。
- 上面的 `npm run prisma:prepare` 已统一完成双 Prisma Client 生成和双库 `migrate deploy`；若需要由后端脚本再跑一次准备，也可改用 `npm run dev`（内置 `prisma:prepare && dev:server`）。
- `npm run prompts:sync-core` 会把当前仓库代码中的核心 prompts 同步到数据库 ACTIVE 版本。
- 如果代码与数据库 ACTIVE 不一致，系统会自动创建新版本并切到 ACTIVE，以保证新拉取项目的默认运行版本和代码一致。
- 如果你直接在 `backend/` 目录执行 `npm run dev`，后端启动时也会做一次相同的 core prompt sync。
- 如果项目升级后新增了 prompt 节点，可手动执行 `npm run prompts:backfill-core` 补齐缺项，不覆盖已有 ACTIVE 配置。

### 方式四：仅启动后端（便捷脚本）

```powershell
cd backend
.\start-backend.ps1
```

说明：该脚本适合 backend-only 本地调试，会先执行一次 core prompt sync 再启动后端；如无特殊需要，日常开发推荐在项目根目录用 `npm run dev`（跨平台，自动选择 `start-dev.ps1` / `start-dev.sh`）。

### 方式五：Docker 部署（Linux/macOS）

`start-dev.ps1` 仅适配 Windows；Linux/macOS 本地开发用 `npm run dev`（会自动走 `start-dev.sh`）。部署到 Linux/macOS 推荐 Docker 一键脚本：

```bash
./docker-start.sh
```

说明：该脚本会检查 Docker/Compose v2，自动生成 `JWT_SECRET` 与加密密钥环，并交互引导设置管理员口令（留空可自动生成强口令）与可选 `AI_API_KEY`（回车可跳过，启动后进 `/admin` 管理后台界面配置），适配 nginx 端口与 `FRONTEND_URL`/`CORS_ORIGIN` 后先停止本项目已有容器（保留数据卷），再执行 `docker compose up -d --build`，避免重建 migrate 时与运行中的后端争抢 SQLite 锁。支持环境变量非交互传入（`JWT_SECRET`、`AI_API_KEY`、`SECRET_ENCRYPTION_KEYS` 等），也支持 `NGINX_PORT` 覆盖默认 80 端口；非交互模式下若 `INIT_ADMIN_PASSWORD` 未设置，脚本会自动生成并写入强口令，**生成后立即打印一次并在结尾汇总**（即使随后构建/就绪检查失败也能拿到首次登录凭据）；经环境变量传入的口令只写入 `.env`、不在日志回显，也不会被误标为自动生成。

Compose 默认发布到 `127.0.0.1`，适合本机试用。远程访问请在宿主机用反向代理提供 HTTPS，并转发至 `127.0.0.1:<NGINX_PORT>`。将 `backend/.env` 中的 `FRONTEND_URL` 和 `CORS_ORIGIN` 配置为外部 HTTPS 地址。生产登录使用 Secure Cookie，浏览器必须通过 HTTPS 访问远程入口。

反向代理应**覆盖** `X-Forwarded-For` 而不是追加客户端自带值（同机 Nginx：`proxy_set_header X-Forwarded-For $remote_addr;`；随附 `nginx.docker.conf` 已按此配置）。说明：`TRUST_PROXY` 配显式代理 IP/CIDR 名单时，Express 取最右未受信地址，追加链**不能**用于远程伪造 `req.ip`；覆盖是为了让审计/限流与日志的来源 IP 单一、不携带客户端自带值。真正可让远程伪造 `req.ip` 的是 `TRUST_PROXY=true` 或非零跳数（生产已拒绝/判可伪造）；本机直连时客户端仍可自带单条 XFF（仅影响本机来源的审计/限流 IP 口径）。

Compose 首次启动会把镜像附带的提示词初始化到持久卷的 `/app/data/prompts`。后续容器重建会保留管理台已发布的文件，镜像附带的新文件会补入，新版本的已有文件需要通过提示词发布流程合入。

Compose 的 `migrate` 服务在全新数据卷上会把镜像内 `/app/config` 下的 `llm-providers.json`、`mcp.json` 种子化到 `/app/data/config`（已有文件不覆盖，管理台后续修改在容器重建后保留）；`backend` 服务通过 `LLM_PROVIDERS_CONFIG=/app/data/config/llm-providers.json` 与 `MCP_CONFIG_PATH=/app/data/config/mcp.json` 读取这两份可写配置。因此模型供应商/默认模型与平台 MCP 配置的持久化位置是数据卷的 `/app/data/config`，不是镜像内只读的 `/app/config`。

镜像内置 `WENFLOW_DATA_DIR=/app/data`，`wenflow_data` 卷是唯一持久化数据根：主库 `/app/data/dev.db`、System DB `/app/data/system.db`、提示词 `/app/data/prompts`、可写配置 `/app/data/config`、资料上传 `/app/data/uploads/materials`（可用 `MATERIAL_UPLOAD_DIR` 覆盖，默认 `cwd/data/uploads/materials`）。**独立遥测库保持 opt-in**：compose 不注入 `TELEMETRY_DATABASE_URL`，只有你在 `backend/.env` 显式设置时才会启用第三库；既有两库部署不会因此被切成三库。一旦启用，`TELEMETRY_DATABASE_URL=file:./telemetry.db` 在 Docker 内统一解析为 `/app/data/telemetry.db`（卷内），运行时遥测客户端、`prisma:migrate:deploy:all` / `deploy-telemetry-schema.js`、备份/还原与 vacuum 共用同一口径（`WENFLOW_DATA_DIR` 下的相对路径不允许用 `..` 逃出数据卷）。

> **从旧版升级（已启用独立遥测库）**：旧版 Docker 把相对遥测库路径锚在镜像层 `/app/prisma/telemetry.db`（不在 `wenflow_data` 卷内），重建容器会丢失。升级前先在旧栈仍运行时把该文件导出，再在新版本首次 migrate 建好 `/app/data/telemetry.db` 后、启动 backend 前放回数据卷并修正属主：
>
> ```bash
> # 旧栈仍在运行时导出到宿主机
> docker compose cp backend:/app/prisma/telemetry.db ./telemetry-db.legacy
> # 升级并完成一次 migrate（会创建 /app/data/telemetry.db），然后停后端导入旧库
> docker compose stop backend
> docker run --rm -v wenflow_wenflow_data:/data -v "$PWD":/host node:22.23.4-slim \
>   sh -c 'cp /host/telemetry-db.legacy /data/telemetry.db && chown 10001:10001 /data/telemetry.db'
> docker compose start backend
> ```
>
> 若旧遥测库已不可恢复，可保持 `TELEMETRY_DATABASE_URL` 不设置（回退主库）后按上方流程重新启用；自定义 `COMPOSE_PROJECT_NAME` 时请替换卷名。

> **自建 / 中转上游（如 newapi）**：公开默认目录只登记 DeepSeek 官方现行模型（`deepseek-flash` 默认，`deepseek-v4-pro` 可选）。若上游使用不同模型 id（例如本部署当前为 `deepseek-v4.1-flash`，该上游不识别 `deepseek-flash`），请把 `AI_API_URL` 指向该上游，`AI_MODEL` 填该上游实际提供的模型 id，并在管理台「模型与接入」或数据卷 `/app/data/config/llm-providers.json`（或用 `LLM_PROVIDERS_CONFIG` 指定的私有注册表）登记该模型的端点、能力与价格；不要把内部别名写进公开默认目录。

路径质量评审在后台独立泳道运行，不影响正常路径交付（事件类型与消费者见 `backend/src/bootstrap/schedulers.ts`）。原隔离实验开关已退役，当前没有单独的比较/返工开关。

### 局域网调试（Windows）

```powershell
npm run dev -- -Lan                         # 自动获取局域网 IP
npm run dev -- -Lan -LanIP 192.168.31.26    # 或手动指定
```

默认 `npm run dev` 只监听回环，局域网其他设备无法直连。显式加 `-Lan` 后脚本才会把 Vite 与后端临时绑定 `0.0.0.0`，并把检测到的局域网 IP 加入 `CORS_ORIGIN`（不持久修改 `HOST`）。该模式适合手机 / 平板真机调试；不会放宽 `ADMIN_ACCESS_MODE` 的限制。若 `INIT_ADMIN_PASSWORD` 为空，脚本会先提示默认管理员口令风险并要求确认，建议先设置强口令。结束调试后正常重启（不带 `-Lan`）即恢复仅回环监听。

`-UseNginx` 模式生成的 Nginx 配置默认仅监听 `127.0.0.1:80`；同时传 `-Lan` 才监听 `0.0.0.0:80`。

---

## 配置说明

### 从 0 到可用：必需与可选配置

全新部署到完整可用，配置分三档。**核心学习闭环（澄清目标 → 生成路径 → 回合式上课）只依赖第 1 档**；其余家族不配置时按 documented 语义降级，不阻断启动。

**第 1 档：必需（缺了起不来或核心闭环不可用）**

| 配置 | 怎么配 | 不配的后果 |
|------|--------|-----------|
| `backend/.env` | `npm run dev` 或 `npm run env:setup` 自动创建（全平台通用） | 启动时自动补齐 |
| `JWT_SECRET` | `setup-env.mjs` / `docker-start.sh` 自动生成（≥32 位随机串） | 启动校验失败 |
| `AI_API_URL` / `AI_API_KEY` / `AI_MODEL` | **推荐启动后进 `/admin` 管理后台页面配置**，也可用 `npm run env:setup` 预填 | **不阻塞启动**：后端以 `aiConfiguration=warning` 启动，`/admin` 总览会弹出配置引导；填入真实密钥并选好默认模型前，目标对话/路径/课堂等 AI 调用不可用 |
| 初始管理员 | 开发环境不配 `INIT_ADMIN_PASSWORD` 时用内置默认 `ChangeMe_2026_Admin`；生产必须显式设置（≥12 位含大小写与数字） | 生产留空则跳过创建，无管理员可登录 |
| 数据库 | 默认 `DATABASE_URL=file:./dev.db` + `SYSTEM_DATABASE_URL=file:../system.db`，SQLite 零外部依赖；`npm run dev` 内置迁移部署 | — |

首次启动自动完成、**无需任何配置**：双库迁移、核心 prompts 同步（`core/*.yaml` → 数据库 ACTIVE 镜像）、初始管理员创建；内置 **60 张**学习者源卡（36 golden + 24 frontier，其中 4 张 triage 守门哨兵），**56 张可运行卡**不随启动自动播种，改为在卡库页按需点击「加载卡库」导入。

**第 2 档：按需增强（不配 → 对应能力整体降级，fail-open，不报错）**

| 家族 | 环境变量 | 配置后提供 | 不配的降级行为 |
|------|----------|-----------|---------------|
| 基础设施模型 · Embedding | `EMBEDDING_API_URL/KEY/MODEL`（默认 `BAAI/bge-m3`） | 资料语义检索、语义打包、向量侧车 | 回退关键词/窗口路径；也可在管理端「模型与接入 → 基础设施模型」配置（优先生效） |
| 基础设施模型 · Rerank | `RERANK_API_URL/KEY/MODEL`（默认 `BAAI/bge-reranker-v2-m3`；密钥留空沿用 Embedding 的） | 召回后语义重排 | 同上 |
| 决策模型（decision-gate） | `DECISION_PROVIDER`（默认 `startlux`；也支持 `custom`）+ `STARTLUX_DECISION_API_KEY`（或 `DECISION_CUSTOM_*`） | 资料质量闸门的判定 | 闸门自动按放行处理，不阻塞路径生成 |
| 联网搜索 / 抓取 | `SEARCH_*` / `FETCH_*`（TinyFish 免费） | 目标资料采集（找 URL + 取正文） | 资料采集外挂不可用，其余流程正常 |
| 生图 | `TEACHING_VISUAL_ENABLED=1` + `IMAGE_PROVIDER/URL/KEY/MODEL` | 课堂配图（默认关闭；仅显式开启的视觉实验通道；无管理界面，产品面已下线） | 不配置或未开启则不可用 |

> MCP stdio 传输默认 fail-closed：只有 `MCP_STDIO_ALLOWED_COMMANDS`（逗号分隔、精确匹配可执行文件路径；Windows 下不区分大小写）白名单内的命令才允许启动子进程，未配置时任何 stdio MCP server 都会被拒绝。需要本地 stdio MCP 时在 `backend/.env` 显式配置，例如 `MCP_STDIO_ALLOWED_COMMANDS=/usr/local/bin/mcp-server`；HTTP/SSE 传输不受该白名单限制。

**第 3 档：访问拓扑（本机玩可全部默认；远程/反代必改）**

`CORS_ORIGIN`（去掉尾部 `/`）、`TRUST_PROXY`（直连后端的代理 IP/CIDR 或逗号分隔列表，也接受非负跳数；生产禁止 `true`，非法值启动即失败）、`ADMIN_ACCESS_MODE`（`private` 默认 = 本机+局域网）、`ADMIN_ALLOWED_IPS`、`FRONTEND_URL`。

> `TRUST_PROXY` 决定 Express 是否采信客户端可自带的 `X-Forwarded-For`。管理端按 IP 放行（`private`/`loopback`）与 `TRUST_PROXY=true` 或非零跳数同时生效时，伪造 `X-Forwarded-For: 127.0.0.1` 可穿过白名单：生产环境启动即拒绝，非生产高声告警；反代场景请只登记直连后端的代理 IP/CIDR。

判定是否配够：`npm run doctor`（只读体检）与 `/readyz`（`aiConfiguration=warning` 即第 1 档 AI 密钥未配真实值）。

### 新环境自检清单

| 配置项 | 要求 | 说明 |
|---|---|---|
| `Node.js >= 22.23.4` | 必需 | 版本不足会在 Prisma 或 Vite 阶段报错 |
| `JWT_SECRET`（≥32 位） | 必需 | 缺失或强度不足触发 fail-fast 退出 |
| `SECRET_ENCRYPTION_CURRENT_KEY_ID` / `SECRET_ENCRYPTION_KEYS` | 必需 | `prisma:prepare` 阶段的 `runtime:validate` 强校验，缺失即退出 |
| `DATABASE_URL` / `SYSTEM_DATABASE_URL` | 必需 | 默认使用本地 SQLite 双库（见「数据库与迁移」） |
| `AI_API_URL` / `AI_API_KEY` / `AI_MODEL` | UI 或 env 可选 | 允许空 Key 启动（`/readyz` 报 `aiConfiguration = warning`，`/admin` 总览弹出欢迎引导）；需填真实密钥并选择默认模型后 AI 教学才可用 |
| Embedding / Rerank | 可选 | 留空正常启动，语义检索与重排自动 fail-open 回退关键词检索与窗口截断 |
| 联网插件（web） | 可选 | 插件目录仅保留「联网」（`web-search` / `web-fetch` / `path-material-collect`），默认启用；开关在「模型与外部接入 → 外部检索」，缺密钥时提示未配置，停用后仍保持 ready。决策/生图/MCP 已不在插件目录（2026-12-06 插件页签下线；MCP 本机文件读取收回系统原生解析） |
| `INIT_ADMIN_PASSWORD` | 开发可选 / 生产必需 | 开发环境留空使用内置默认密码；生产环境留空则跳过初始管理员创建 |

### 无 AI Key 直接启动与后台 UI 配置

`npm run dev`（Windows / Linux / macOS）与 `./docker-start.sh` 均已原生支持**无 AI Key 启动**。未配置密钥时：

1. 直接执行 `npm run dev`，脚本会自动打开 `/admin/overview` 欢迎引导页；
2. 使用终端打印的管理员账号登录（本地开发默认 `admin` / `ChangeMe_2026_Admin`）；
3. 按总览页引导卡片进入「系统设置 → 模型与接入」，填写接口地址与 API Key、拉取模型清单并设为平台默认，即可立刻使用（或只用来预览界面与后台）。

### 后端配置（`backend/.env`）

推荐方式（跨平台自动补齐密钥环，可选预设模型或回车跳过）：

```bash
# 项目根目录执行
npm run env:setup
```

如需纯静默自动生成最小可用 `backend/.env`（与 `npm run dev` 首次启动行为一致）：

```bash
node scripts/setup-env.mjs --auto
```

#### 手工配置参考

```bash
cp backend/.env.example backend/.env
```

至少填写以下三项（`JWT_SECRET` 不少于 32 位随机字符，加密密钥为 32 字节 Base64）；AI 配置可留空，启动后进 `/admin` 配置，不阻塞启动：

```env
JWT_SECRET=<至少 32 位随机串>
SECRET_ENCRYPTION_CURRENT_KEY_ID=v1
SECRET_ENCRYPTION_KEYS=v1:<32 字节 Base64>
```

`AI_API_URL` / `AI_API_KEY` / `AI_MODEL` 为可选项，见上表。

随机值生成命令：

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64'))"
node -e "console.log('v1:'+require('crypto').randomBytes(32).toString('base64'))"
```

常用关键项：

| 配置项 | 说明 | 示例 |
|--------|------|------|
| `JWT_SECRET` | 必填，至少 32 位随机串 | `base64-random-string` |
| `SECRET_ENCRYPTION_CURRENT_KEY_ID` | 当前数据库 Secret 加密 Key ID | `v1` |
| `SECRET_ENCRYPTION_KEYS` | `keyId:32字节Base64` Keyring，生产必填 | `v1:base64-key` |
| `AI_API_URL` | AI 服务地址 | `https://api.deepseek.com` |
| `AI_API_KEY` | AI API 密钥（对话/推理/评测 LLM 网关共用的主密钥） | `sk-xxx` |
| `AI_MODEL` | 平台唯一默认模型（不再有独立 `AI_MODEL_REASONING`；某 Skill 是否长思考由思考模式/推理强度决定）。公开默认目录为 DeepSeek 官方现行模型；自建上游请填上游实际模型 id | `deepseek-flash` |
| `EMBEDDING_API_URL` / `EMBEDDING_MODEL` | 基础设施模型：向量化（资料语义层；不配则 fail-open 回退关键词） | `https://…/v1`、`BAAI/bge-m3` |
| `RERANK_API_URL` / `RERANK_MODEL` | 基础设施模型：重排（密钥留空沿用 `EMBEDDING_API_KEY`） | `BAAI/bge-reranker-v2-m3` |
| `DECISION_PROVIDER` | 决策模型 provider（当前已实现 `startlux` / `custom`；旧 `alibaba` 等已下线） | `startlux` |
| `HOST` | 后端监听地址；开发/裸机默认 `127.0.0.1`，容器内显式 `0.0.0.0`（`-Lan` 临时覆盖为 `0.0.0.0`） | `127.0.0.1` |
| `SEARCH_API_KEY` / `FETCH_API_KEY` | 联网搜索与抓取外挂密钥（TinyFish 免费） | `tfk-…` |
| `DATABASE_URL` | 本地 SQLite 数据库路径 | `file:./dev.db` |
| `TELEMETRY_DATABASE_URL` | 可选独立遥测库；不设置则复用主库（不会启用第三库）。Docker 下相对路径落 `/app/data` 卷内 | `file:./telemetry.db` |
| `WENFLOW_DATA_DIR` | 数据卷根；Docker 镜像内置 `/app/data`，用于锚定相对遥测库路径与备份文件资产默认根 | `/app/data` |
| `CORS_ORIGIN` | 允许来源（逗号分隔） | `https://demo.example.com` |
| `FRONTEND_URL` | 前端主地址 | `https://demo.example.com` |
| `TRUST_PROXY` | 直接连接后端的受信代理 IP/CIDR（或逗号分隔列表 / 非负跳数）；生产禁止 `true`（启动拒绝），非法值启动失败；`ADMIN_ACCESS_MODE` 非 `any` 时 `true`/跳数会被判为可伪造管理端白名单 | `127.0.0.1` |
| `SHUTDOWN_DEADLINE_MS` | SIGTERM 后 HTTP drain 和后台组件停止的总时限 | `25000` |
| `INIT_ADMIN_NAME` | 初始管理员用户名 | `admin` |
| `INIT_ADMIN_PASSWORD` | 初始管理员密码，至少 12 位且包含大小写字母和数字；开发/测试未设置时回退内置默认 `ChangeMe_2026_Admin` | 生产无默认值，留空则跳过创建 |

部署示例：

```env
NODE_ENV=production
PORT=3001
HOST=127.0.0.1
DATABASE_URL=file:./dev.db

JWT_SECRET=replace-with-strong-secret
JWT_EXPIRES_IN=7d
SECRET_ENCRYPTION_CURRENT_KEY_ID=v1
SECRET_ENCRYPTION_KEYS=v1:replace-with-32-byte-base64-key

CORS_ORIGIN=https://demo.example.com
FRONTEND_URL=https://demo.example.com
TRUST_PROXY=127.0.0.1
SHUTDOWN_DEADLINE_MS=25000

AI_API_URL=https://api.deepseek.com
AI_API_KEY=sk-your-api-key
AI_MODEL=deepseek-flash

INIT_ADMIN_NAME=admin
# 必须 ≥12 位且含大小写字母和数字；下面这行是**会被启动校验拒绝**的反例，请自行生成强口令
INIT_ADMIN_PASSWORD=CHANGE_ME_before_deploy
```

数据库 Secret 升级或轮换顺序：

1. 备份主库、System DB 和当前 Keyring。
2. 将旧 Key 和新 Key 都加入 `SECRET_ENCRYPTION_KEYS`，将 `SECRET_ENCRYPTION_CURRENT_KEY_ID` 指向新 Key。
3. 运行 `npm run secrets:audit` 查看待迁移数量。
4. 运行 `npm run secrets:migrate` 执行幂等迁移。
5. 再次运行 `npm run secrets:audit`，确认 `pending=0` 且 `failed=0`。
6. 完成备份恢复验证后再部署或重启服务；旧 Key 只能在确认所有历史密文和备份都不再需要后删除。

以上迁移逻辑已放在可编译进 `dist/` 的 operations CLI（`dist/operations/secrets-migration.cli.js`，service 位于 `backend/src/services/security/secret-migration.service.ts`），runtime 镜像不依赖 ts-node 或 `src/` 即可执行；本地 `npm run secrets:audit` / `npm run secrets:migrate` 仍走原 `src/scripts/migrate-database-secrets.ts`（ts-node 薄封装），行为与参数不变。Docker 部署把上面第 3~5 步替换为（`--no-deps` 只启动一次性容器，不触发 migrate/backend 依赖）：

```bash
# 先备份（见「数据库备份与恢复」）；编辑 backend/.env 保留旧 Key + 新 Key，并把 CURRENT_KEY_ID 指向新 Key
docker compose stop backend
# 审计（默认 --mode=db，只统计不写库）
docker compose run --rm --no-deps --entrypoint node backend dist/operations/secrets-migration.cli.js
# 执行迁移（幂等；写主库/System 库）
docker compose run --rm --no-deps --entrypoint node backend dist/operations/secrets-migration.cli.js --apply
# 再次审计，确认 pending=0 且 failed=0
docker compose run --rm --no-deps --entrypoint node backend dist/operations/secrets-migration.cli.js
# 可选：迁移 /app/data/config/mcp.json 里的明文或旧 Key 密文（可先去掉 --apply 做 audit）
docker compose run --rm --no-deps --entrypoint node backend dist/operations/secrets-migration.cli.js --mode=mcp --file=/app/data/config/mcp.json --apply
docker compose start backend
```

`run --rm` 使用 backend 服务的同一镜像、`backend/.env`、数据卷与命令环境（`WENFLOW_DATA_DIR=/app/data`），因此读写的就是线上库与 `/app/data/config/mcp.json`；`--mode=db` 与 `--mode=mcp` 是两次独立调用（与本地脚本一致）。`--help` 可查看全部参数。未确认旧 Key 的所有密文和备份都已迁完前，不要把旧 Key 从 `SECRET_ENCRYPTION_KEYS` 删除。

启动期 Keyring 连续性校验（T9-03）：后端会在运行目录（本地默认 `backend/.runtime/keyring-fingerprint.json`，容器为 `WENFLOW_RUNTIME_DIR` 下的同类标记）记录**曾经用过的 Key 指纹**（只有 `sha256:` 指纹，不含密钥原文）。之后重启时若 `SECRET_ENCRYPTION_KEYS` 缺少任一历史 Key（或同 keyId 的值变了），进程会拒绝启动并打印缺失的 keyId、标记文件路径与修复命令，而不是带着解不开的密文继续运行、让 `/readyz` 误报「AI 未配置」。

- 轮换时按上面步骤**保留旧 Key** 即可正常启动，并与 T9-02 的备份校验兼容。
- 完成 `secrets:migrate` 并确认所有密文已迁到新 Key 后，若要真正删除旧 Key：先删除该标记文件，或仅以 `WENFLOW_ALLOW_KEYRING_KEY_REMOVAL=1` 启动一次（启动后会把标记更新为当前 Keyring，之后不再需要该开关）。
- 数据卷保留但 `backend/.env` 丢失时，`docker-start.sh` 会生成全新 Keyring；此时启动会被上述校验拦截并列出缺失 keyId——请用备份中的旧 `SECRET_ENCRYPTION_KEYS`（或旧 `.env`）恢复，而不是继续用新 Key 初始化。

数据库和 Keyring 备份必须位于 Git 工作区之外。Windows 可使用专用目录并限制 ACL：

```powershell
New-Item -ItemType Directory -Path 'D:\WenFlowBackups' -Force
icacls 'D:\WenFlowBackups' /inheritance:r
icacls 'D:\WenFlowBackups' /grant:r "$env:USERNAME:(OI)(CI)F"
```

Linux 备份目录需预先创建，并确保容器内备份进程（镜像内固定 `uid=10001` 的 wenflow 用户）可写。目录和文件权限不得宽于：

```bash
mkdir -p /var/backups/wenflow
chown -R 10001:10001 /var/backups/wenflow
chmod 700 /var/backups/wenflow
chmod 600 /var/backups/wenflow/*
```

备份至少包含主库、System DB（启用独立遥测库时含遥测库）、当前及仍需解密历史数据的旧 Keyring，以及数据卷中的**文件资产**：资料上传、可写配置、提示词快照。恢复演练必须在隔离副本上进行，不能直接覆盖运行中的数据库。

文件资产范围（默认根可用 `WENFLOW_BACKUP_ASSET_ROOTS="name=path,..."` 完全替换）：

- `materials`：`MATERIAL_UPLOAD_DIR`，未设置时 `<backend>/data/uploads/materials`（Docker 为 `/app/data/uploads/materials`）；含用户资料正文、记录 JSON、向量索引等伴生文件。
- `config`：`LLM_PROVIDERS_CONFIG` 与 `MCP_CONFIG_PATH` 所在目录（裸机默认 `backend/config`；Docker 为 `/app/data/config`，含 `llm-providers.json`、`mcp.json`、`agent-catalog.json` 等）。
- `prompts`：`PROMPTS_DIR`，否则 `CORE_FILES_DIR` 的父目录，否则仓库 `prompts/`（Docker 为 `/app/data/prompts`），含 core / orchestration / manifests / `skills.yaml` / `agent-snapshots.md` 等提示词快照。
- 自动排除：数据库文件（`*.db` / `*.sqlite*` 及 `-wal`/`-shm`/`-journal`）、日志（`logs/`、`*.log`）、临时与备份目录（隐藏文件/目录含 `.partial-*`、`backups/`、`tmp/`、`temp/`、`cache/`、`node_modules/`、`*.tmp`、`*.swp`、`*~`）。`prompts/backups/`（提示词编辑回滚快照）属于备份目录，不在备份集内。符号链接/Junction 一律不跟随、不备份。

不要复制运行中的 `.db` 文件；已提交数据可能仍在 WAL 中。正式备份流程：

```powershell
# 1. 停止写流量或停止后端，确保双库处于维护窗口。
$env:WENFLOW_BACKUP_DIR = 'D:\WenFlowBackups'
npm run database:backup:create -- --confirm-quiesced

# 2. 在不连接运行库的隔离临时目录中验证数据库与文件资产的 SHA-256、大小、完整性、外键、表归属、migration 和 Keyring 指纹。
npm run database:backup:verify -- 'D:\WenFlowBackups\<backup-id>'
```

也可通过 `--output <绝对目录>` 覆盖 `WENFLOW_BACKUP_DIR`。命令拒绝仓库内目录、源数据库目录、文件资产目录、符号链接/Junction、不安全权限和旧式 SQLite URL。备份先写入 `.partial-*` staging（数据库与 `files/<root>/<相对路径>` 文件资产都在 staging 内完成校验），全部通过后才原子发布正式目录。

当前 manifest 为 `schemaVersion: wenflow-sqlite-backup/v2`：除数据库 SHA-256、migration 信息与 Keyring 指纹外，`files[]` 记录每个资产的来源（`root` 逻辑根名 + 相对路径 `path`）、备份内位置 `file`、`sha256`、`bytes` 与 `modifiedAt`，`assetRoots[]` 记录各根的文件数与总字节数。manifest 不保存宿主机绝对路径、数据库 URL 或 Keyring 原文；`verify` 会校验 manifest 结构、计数自洽以及每个文件的大小与 SHA-256。**旧版 v1（仅数据库）manifest 仍可 `verify` / `restore`**：restore 只还原数据库，不触碰文件资产。Keyring 必须单独保存在加密的 Secret Manager 或运维备份中。

SQLite Online Backup 保证每个数据库各自一致，但两个独立数据库不构成跨库原子快照，因此 manifest 固定记录 `pairAtomic: false`。只有在写流量停止后才能确认 `--confirm-quiesced`。

Docker 部署先停止后端写流量，再运行一次性 operations profile。宿主目录必须预先创建并限制权限：

```bash
export COMPOSE_PROJECT_NAME=wenflow
export WENFLOW_BACKUP_HOST_DIR=/var/backups/wenflow
mkdir -p /var/backups/wenflow && chown -R 10001:10001 /var/backups/wenflow && chmod 700 /var/backups/wenflow
docker compose stop backend
docker compose -f docker-compose.operations.yml run --rm backup
docker compose start backend
```

独立的 `docker-compose.operations.yml` 不影响常规 `docker compose up`。两个 compose 文件的默认项目名都已固定为 `wenflow`，主数据卷默认名因此是 `wenflow_wenflow_data`，与 operations 外部卷默认值一致；若自定义 `COMPOSE_PROJECT_NAME`，备份/还原命令必须使用同一个值。若此前是从非 `wenflow` 目录启动的旧部署，请继续用当时的目录名作为 `COMPOSE_PROJECT_NAME`（否则会指向新卷），或先确认数据已迁移再切换。`backup` service 在 `stop backend` 后以读写方式短时挂载现有主数据卷（SQLite 主库/系统库固定为 WAL 模式，需要可写目录创建 `-shm`；备份程序只用只读连接读库），`WENFLOW_DATA_DIR=/app/data` 保证它按与 backend/migrate 相同的口径读取 `/app/data/prompts`、`/app/data/config`、`/app/data/uploads/materials`（或 `backend/.env` 覆盖的资产路径）与相对遥测库路径，并把数据库和 `files/` 文件资产一并写入独立宿主目录。不要把 `/app/backups` 映射回 `wenflow_data`。

不要在数据卷仍保留时删除/重建 `backend/.env`：`docker-start.sh` 会为新 `.env` 生成新的 `SECRET_ENCRYPTION_KEYS`（`v1`），旧库里的加密密钥将无法解密；此时启动会被上文的 Keyring 连续性校验拦截并列出缺失 keyId。请先用备份中的旧 `SECRET_ENCRYPTION_KEYS`（或旧 `.env`）恢复；若确认旧密文与备份都不再需要，才按上文删除标记文件或使用一次性放行开关。

#### 从备份还原（停写窗口）

还原会覆盖当前 SQLite 库文件与备份中的文件资产，**必须先停止后端**；工具先执行与 `verify` 相同的完整校验（数据库与资产 SHA-256/大小、完整性、外键、表归属、migration、Keyring），全部通过后才动手：

- v2 备份：先把文件资产逐个写入目标同目录临时文件、fsync 后原子 rename，再按原语义逐库写入临时文件、清掉旧库遗留的 `-wal`/`-shm`/`-journal` 并原子替换。资产目标路径在写盘前预检（禁止路径逃逸、符号链接/Junction 与非常规文件）；资产还原失败时数据库尚未被替换。资产还原是**覆盖式**的：恢复备份中存在的文件，不会删除备份之后新增的文件（如需完全回滚到备份时点，请先移走/清空对应资产目录，或在全新数据卷上还原）；资产根逻辑名必须与当前配置一致（`materials` / `config` / `prompts`，或 `WENFLOW_BACKUP_ASSET_ROOTS` 自定义的同名根），否则拒绝并提示对齐 env。
- v1 旧备份（仅数据库）：只还原数据库，不读取也不改动任何文件资产；`restoredFiles` 为空。
- 数据库角色仍须一致：备份包含的库（2 或 3 个）必须与当前 `DATABASE_URL` / `SYSTEM_DATABASE_URL` / `TELEMETRY_DATABASE_URL` 配置一致，否则拒绝（避免三库部署只还原两库）；当前 `SECRET_ENCRYPTION_KEYS` 必须仍包含备份 manifest 所需的历史密钥。

数据库逐库原子替换、文件逐文件原子替换，但「数据库 + 文件资产」整体不构成跨资源原子事务；恢复演练应在隔离副本上验证后再操作生产。

```bash
# 本地（需先构建 dist；会覆盖 backend/prisma 下当前配置的库）
npm run database:restore -- '/path/to/backups/<backup-id>' --confirm-quiesced

# Docker：停后端 → 用同一数据卷跑一次性还原 → 启动后端
docker compose stop backend
docker compose -f docker-compose.operations.yml run --rm --entrypoint node backup dist/operations/database-backup.cli.js restore /app/backups/<backup-id> --confirm-quiesced
docker compose start backend
curl -fsS http://127.0.0.1:${NGINX_PORT:-80}/readyz
```

还原后 Observability/遥测库以 manifest 中记录的同一组库为准；若备份 manifest 没有 telemetry 条目而当前已配置 `TELEMETRY_DATABASE_URL`，需先移除该变量（或改用含三库的备份）。Docker 下 `TELEMETRY_DATABASE_URL=file:./telemetry.db` 与 `WENFLOW_DATA_DIR=/app/data` 使备份/还原都指向 `/app/data/telemetry.db`，与运行时和迁移一致。还原前建议先对当前库与文件资产再做一次备份。

应用提供只读权限审计和显式修复命令：

```powershell
npm run permissions:audit

# 修复会递归收紧数据库、日志和备份目录权限，必须先确认运行账户并保存原 ACL。
icacls 'backend\prisma' /save prisma-acl-backup.txt /T
$env:WENFLOW_SERVICE_ACCOUNT = "$env:USERNAME"
npm run permissions:repair
```

Windows 修复仅保留指定服务账户、SYSTEM 和 Administrators；Linux 修复将目录设为 `0700`、文件设为 `0600`。应用启动只记录权限风险，不会自动改 ACL。

### Secret 扫描和凭据轮换

提交或部署前运行：

```powershell
npm run security:scan:current
npm run security:scan:history
```

仓库历史中已确认存在五个需撤销/轮换的历史凭据指纹（记录在 `SECURITY.md`，与 `.secret-scan-baseline.json` 的历史放行清单一致；并非全部是 AI Provider 的 API Key）。扫描基线只避免重复报告，不代表凭据仍可安全使用；请按 `SECURITY.md` 清单逐项到对应签发方撤销或轮换，并检查调用日志、来源 IP 和账单。不要通过发送测试请求验证泄露 Key 是否仍有效。

本地 SQLite 开发环境请保持：

```env
DATABASE_URL=file:./dev.db
SYSTEM_DATABASE_URL=file:../system.db
```

相对路径按各自 Schema 文件位置解析：主 Schema 位于 `backend/prisma/`，System Schema 位于 `backend/prisma/system/`。旧的 `file:./prisma/*.db` 会产生嵌套误库；旧的 `SYSTEM_DATABASE_URL=file:./system.db` 在新目录布局下也会指向错误位置。

### Prisma Migration 基线

- 主库历史：`backend/prisma/migrations/`
- System DB 历史：`backend/prisma/system/migrations/`
- 旧混合 SQL 仅归档于 `backend/prisma/legacy-migrations/`，不能用于 deploy。
- `npm run prisma:migrate:verify-clean` 会在临时空库上验证 deploy、幂等、无 drift、表归属和 SQLite 完整性；当前回放会创建主库、System 库与遥测库（三个库）。

已有数据库不能直接运行 baseline migration。先备份并执行只读审计：

```powershell
npm run prisma:baseline:audit
```

审计会按仓库 migration 顺序和 checksum 校验已有历史。只有结构与当前 Schema 完全一致，且 migration 历史为空或为仓库当前历史的合法前缀时，才允许补登记：

```powershell
npm run prisma:baseline:adopt
```

`prisma:baseline:adopt` 会按顺序登记所有缺失的仓库 migration，不只登记第一条 baseline。发现未知、乱序、失败、回滚、checksum 不一致的 migration 历史或 schema drift 时，工具会拒绝操作。此类数据库必须旁路建立新库、执行 migration、迁移数据并校验后切换 URL，不能手工使用 `migrate resolve` 掩盖历史。

### 前端配置（`frontend/.env`）

```powershell
Copy-Item frontend/.env.example frontend/.env
```

| 配置项 | 说明 | 默认值 |
|--------|------|--------|
| `VITE_API_BASE_URL` | API 地址 | `/api` |
| `VITE_APP_TITLE` | 应用标题 | `问流 WenFlow` |
| `VITE_DEMO_NOTICE` | 认证页页脚是否显示演示环境数据清理提示（仅 `true` 开启） | 未设置（关闭） |

---

## 单实例约束

后端**只允许单实例运行**（同一数据库一个进程），启动时会做单实例断言：以主库文件路径为键在 `backend/.runtime/` 持锁，检测到另一实例在跑（含换端口共享同一 SQLite 的情形）将**拒绝启动**并输出在跑实例的 PID 与端口。

原因（这些组件都是进程内的，双实例会静默失效）：
- SQLite 单写者；出站 LLM 限流（RPM 令牌桶）按进程计数；
- 后台调度器（虚拟实验对账/会话回收/缓存预热/outbox 消费）按进程各起一份 → 双消费、双回收；
- 进程内互斥锁（虚拟学习者画像写等）跨进程无效。

运维口径：
- 正确停旧实例：`node backend/restart.mjs --stop`（或按 PID 停止），再启动新实例；
- 锁在优雅关闭时自动释放；进程被强杀后残留的锁文件会在下次启动时按 PID 探活自动回收；
- 本地确需同库双实例调试：`WENFLOW_ALLOW_MULTI_INSTANCE=1`（启动日志会高声提示，自担风险）；
- 不同数据库（如 CI 库）键不同，互不阻塞。

---

## 管理员账户

系统会在后端启动时尝试自动创建初始管理员：

```env
INIT_ADMIN_NAME=admin
# 必须 ≥12 位且含大小写字母和数字；下面这行是**会被启动校验拒绝**的反例，请自行生成强口令
INIT_ADMIN_PASSWORD=CHANGE_ME_before_deploy
```

说明：
- 如果数据库里已存在管理员，会自动跳过
- 首次启动会校验密码强度：少于 12 位、缺少大小写字母或数字、或使用文档示例口令都会导致启动失败
- 建议首次登录后立即修改密码

管理员登录默认 `ADMIN_ACCESS_MODE=private`（仅本机与局域网），可设为 `loopback` 或 `any`，并用 `ADMIN_ALLOWED_IPS` 精确放行；该策略可在管理端「系统设置 → 访问与安全」调整。确有公网远程管理需求时，请配合 VPN 或精确 IP 白名单。

详见 [`doc/admin/ADMIN_OPERATIONS_MANUAL.md`](doc/admin/ADMIN_OPERATIONS_MANUAL.md)。

---

## 常见问题

### 1) 后端启动失败（Prisma 表不存在）

```powershell
cd backend
npm run prisma:generate:all
npm run prisma:migrate:deploy:all
```

### 1.1) 启动时报 `No active prompt found` / `Missing active prompt`

先检查：
- 当前连接的数据库是否正确
- `DATABASE_URL` 是否为 `file:./dev.db`
- `SYSTEM_DATABASE_URL` 是否为 `file:../system.db`

如需让数据库中的核心 prompts 与当前代码重新对齐，可执行：

```powershell
cd backend
npm run prompts:sync-core
```

说明：该命令会把核心 prompts 同步成当前代码版本；若只想补新增节点而不覆盖已有 ACTIVE prompt，继续使用 `npm run prompts:backfill-core`。

### 1.2) 应用读写的库与迁移的库不是同一个（换 worktree / 移动目录后）

现象：同一台机切换或移动 worktree / 目录后，应用实际读写的是**另一棵树**的库（例如旧工作树下的 `backend/prisma/dev.db`），而 `prisma migrate deploy` 迁移的却是当前工作区的库，导致迁移与运行数据分离。

原因：Prisma 生成客户端时把相对路径写进 `node_modules/.prisma/client/index.js`（`alternativePaths`，按运行时 cwd 解析），换目录后可能仍指向旧树。

定位：经应用同款客户端执行 `PRAGMA database_list`，确认实际打开的库路径。

修复：在**当前工作区**的 `backend/` 下重新生成客户端并部署迁移：

```powershell
npm --prefix backend run prisma:generate:main
npm --prefix backend run prisma:migrate:deploy:all
# 或一步到位：
npm --prefix backend run prisma:prepare
```

> 依赖安装请统一用 `npm ci`，不要用 `npm install`：后者会重写 `package-lock.json`，删除来自镜像（registry.npmmirror.com）的 optional / peer 条目（如 `@parcel/watcher` 全平台、`@bufbuild/protobuf`）。

### 2) 反向代理后出现 403「请求来源不被允许」

检查：
- `CORS_ORIGIN` 是否包含真实访问域名
- 域名建议不要带结尾 `/`
- `TRUST_PROXY` 是否为直接连接后端的代理 IP/CIDR
- 后端端口是否只允许受信代理连接；Docker Compose 默认不发布 `3001`

### 3) 出现 `ERR_ERL_UNEXPECTED_X_FORWARDED_FOR`

这是反向代理环境未正确信任代理导致。填写直接连接后端的代理地址，例如本机 Nginx：

```env
TRUST_PROXY=127.0.0.1
```

若启动报 `生产环境禁止 TRUST_PROXY=true` 或 `TRUST_PROXY 只允许代理 IP、CIDR、逗号分隔地址或非负跳数`，按提示改为显式代理地址；不要用 `true` / 跳数来绕开管理端 IP 白名单的伪造防护。

### 4) 访问到 Welcome to nginx 默认页

说明系统 Nginx 默认站点在响应。使用 `-UseNginx` 时脚本会先停止系统 nginx 并启动 runtime 配置。

---

## 健康检查

```bash
# 本地开发直连后端：进程存活，不检查数据库
curl http://localhost:3001/health
curl http://localhost:3001/livez

# 三库（拆分遥测时）、迁移、ACTIVE Prompt、字段路由和 Gateway 注册就绪
curl http://localhost:3001/readyz

# 生产 Docker 只经 Nginx 访问，宿主机不会发布后端 3001
curl http://127.0.0.1/readyz
```

`/readyz` 失败返回 HTTP 503，并且不会返回数据库路径、SQL 或异常堆栈。外部 AI/MCP Provider 健康度不作为实例 readiness 的硬条件。

`migrations` 检查除核对 `_prisma_migrations` 存在且无未完成/已回滚行外，还会把磁盘迁移目录（`prisma/migrations`、`prisma/system/migrations`，拆分遥测时含 `prisma/telemetry/migrations`）中的迁移名与已应用集合比对：磁盘有而 DB 未应用的迁移判失败（503）；迁移目录缺失/不可读时降级为只校验 DB 行状态。`aiConfiguration` 仍为 warning-only，不计入 ready。

收到 `SIGTERM` 或 `SIGINT` 后，后端会立即进入 drain，`/readyz` 返回 503，并停止接受新连接。Background Task Tracker 会先拒绝新后台生成或刷新任务，并等待已经启动的路径生成、阶段补全、Dashboard/学习者快照和启动回填完成。随后依次停止 HTTP 活跃请求、Teaching/协作、Outbox、Gateway/EventBus 和 Prisma 连接（主库 + System，拆分遥测时含遥测库）。默认总时限为 25 秒；超时会强制关闭 HTTP 连接并以非零状态退出。Docker `stop_grace_period` 为 35 秒，应始终大于 `SHUTDOWN_DEADLINE_MS`。

---

## 目录结构

```text
wenflow/
├── backend/
├── frontend/
├── runtime/
│   └── nginx/                 # 脚本生成的 Nginx 运行时目录
├── start-dev.ps1
├── setup-env.ps1
├── README.md
└── DEPLOYMENT.md
```

---

## 相关文档

- `README.md`
- `doc/admin/ADMIN_OPERATIONS_MANUAL.md`（管理员账户、登录安全与运营手册）

---
