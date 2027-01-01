# 开发脚本手册（DEV_SCRIPTS）

> 类型：活规范（脚本目录定位、虚拟学习者入口与可复用工具索引）｜索引见 [doc/README.md](../README.md)。
> 摘要：仓库脚本的目录约定、平台内建虚拟学习者入口与可复用工具索引，含新增脚本规范。

> 面向开发者与二次开发：汇总仓库中正式工具、门禁校验与运维脚本的目录约定与用法。
> 具体参数以各脚本文件头注为准。

---

## 0. 一句话导航

| 你想干的事 | 去哪 |
|---|---|
| 找**正式工具**（门禁 / 提示词 / 运维） | `backend/src/scripts/` —— 头部均注明「用途 + 用法 + 参数」 |
| 跑**虚拟学习者** | 管理台虚拟实验室 UI/API 或 `npm run vl:e2e`（见 §2） |
| 找**数据维护 / 清理运维** | `backend/tools/ops/` —— 见 §3.2 |
| 想知道 CI 为什么红 | `npm run ci:status`（= `scripts/ci-status.mjs`） |

---

## 1. 目录与命名约定

### 1.1 目录定位

| 目录 | 定位 |
|---|---|
| `backend/src/scripts/` | **正式工具**：硬门禁 / 提示词同步与校验 / 密钥与迁移运维 / 外挂能力冒烟 |
| `backend/tools/ops/` | **运维与清理**：虚拟学习者清理、悬挂会话收束、软删用户物理清除、记忆与 Skill 维护 |
| `scripts/`（仓库根） | **开发入口与仓库级校验**：`dev-entry.mjs`、`doctor.mjs`、`secret-scan.mjs`、`check-doc-*.mjs`、`ui-audit.mjs` 等 |
| `backend/scripts/` | **工程辅助**：边界守卫、覆盖率分片、Prisma/遥测部署与 `scaffold-skill.ts` / `sync-one-prompt.ts` |
| `frontend/scripts/` | 前端文件体积、存储访问与令牌探针 |

### 1.2 两种调用方式

```bash
# ① backend/src/scripts/*.ts 或 backend/tools/ops/*.ts —— 先切到 backend/ 目录执行
cd backend
npx ts-node --transpile-only src/scripts/<名字>.ts [参数]

# ② scripts/*.mjs | *.js —— 从仓库根跑
node scripts/<名字>.mjs [参数]
```

### 1.3 通用纪律

1. **默认 dry-run**：清理/维护类脚本默认只打印计划，`--apply` 才修改数据（`prune-virtual-learners.ts` 还会自动备份主库到 `data/backups/`）。
2. **别名优先**：优先使用根 `package.json` 暴露的 `npm run` 入口（见 §6）。
3. **启动入口唯一**：本地开发只保留 `npm run dev`（Windows 走 `start-dev.ps1`，其他系统走 `start-dev.sh`），生产只保留 `docker-start.sh`。
4. **不新增脱离平台的跑批黑盒**：批量调度、评估与报表应走平台管理台 / API / 统一网关，避免旁路 `node:sqlite` 直读直写或独立外部 LLM 调用。

---

## 2. 虚拟学习者入口

现行规范入口：

- **日常批量调度与报告**：统一使用管理台「虚拟学习者」与「教学会话 / 会话评审报告」页面（底层模块为 `backend/src/modules/virtual-lab/`）。
- **单人端到端烟测**：`npm run vl:e2e`（`backend/src/scripts/simulate-learner-e2e.ts`，可丢弃学习者、等就绪、断点续跑、自动清理）。
- **运维收尾**：
  - `backend/tools/ops/prune-virtual-learners.ts`：清理临时 VL（默认 dry-run，`--apply` 前自动备份，保留 `builtin_*@preset.local`）。
  - `backend/tools/ops/wake-hanging-sessions.ts`：收束悬挂会话（默认只列，`--apply` 才走 `SessionFinalizationService`）。

---

## 3. 可复用工具索引

### 3.1 硬门禁与非阻塞审计

质量门禁分为阻断层与非阻塞观测层（阻断层 = 运行时安全、类型构建、核心契约、安全边界 + 结构冻结门禁；advisory 仅保留重型 prompts 审计）：

- **硬门禁（CI 阻断）**：
  - `npm run check:static`：密钥扫描、Prisma 校验与干净迁移重放、前后端 typecheck、`llm:calls:check`、ESLint、`storage:access:check`。
  - `npm run check:contracts`：精简版 `prompts:check:all`（7 项运行时安全校验）、`prompts:core:check`、`prompts:runtime-contract:check`、`capability:check`、`gates:catalog:check`。
  - `npm run check:contracts:readonly`：契约组只读版，两个 prompt 对账改用 `prompts:core:check:readonly` / `prompts:runtime-contract:check:readonly`（`--readonly`，绝不 seed/写库）。前提是 DB 已迁移并 seed 过（先跑 `check:quality:prepare` 或完整 `check:quality`）；缺表 / 缺 ACTIVE prompt 行时直接报错并给出修复指引，不自动 seed。若需连 PRAGMA 初始化也不触发的文件级只读，带 `WENFLOW_DB_READONLY=1` 运行（`check:quality:readonly` 已自动设置）。
  - `npm run check:arch`：`boundaries:check`、`telemetry:boundary:check`、`schema:sync:check`、`preset:invariants`。
  - `npm run check:runtime-guards`（旧名 `check:guards` 保留为同义别名）：`route-input:check`、`route-error:check`、`dev:entrypoints:check`、`audit:tools`、`pipeline:map:check`、`check-doc-dead-links.mjs`。
  - `npm run check:quality:readonly`：`scripts/check-quality-readonly.mjs` 串行执行 `check:static` → `check:contracts:readonly` → `check:arch` → `check:runtime-guards`，并在整条子进程链上设置 `WENFLOW_DB_READONLY=1`：主库 / 系统库 / 独立遥测库客户端跳过 `initializeSqlitePragmas`（`journal_mode=WAL` 等会改写或创建 SQLite 文件），drift-check / preset:invariants / gates:catalog:check / constants:check 等同样不产生 PRAGMA 建库或写副作用；任一步失败即停并透传退出码。前提同样是 DB 已迁移并 seed。
  - `npm run freeze:check`：`audit:ratchets`（分层、域耦合、Skill 耦合、路由-Skill 耦合、前端文件体积棘轮）+ `audit:docs`（文档死链、`docs:format:check`、`pipeline:map:check`）；CI `quality` job 在 `check:quality` 之后阻断执行。
- **运行时守卫细项（阻断；仍可单项运行）**：
  - `npm run audit:tools`：`typecheck:backend:tools`、`constants:check`、`prompts:self-intro:check`。
  - `npm run audit:docs`：文档死链、`docs:format:check` 与 `pipeline:map:check` 的本地汇总入口；死链、格式与管线图均属阻断（经 `freeze:check` 执行）。
- **非阻塞审计（CI advisory job `continue-on-error`）**：
  - `npm run audit:prompts`：重型基线与快照审计（`check-handoff:strict`、`snapshots:check`、`data-source:check`、`reachability:check`、`threshold-coupling:check`、`strict-activation:check`、`core-schema:check`、`lineage:check`）。
  - `npm run audit:advisory`：本地一键汇总入口（`audit:ratchets` + `docs:format:check` + `audit:prompts`）。CI 的 `advisory-audit` job 仅运行 `audit:prompts`；结构棘轮与文档格式已归入阻断的 `freeze:check`。

### 3.2 运维与数据维护（`backend/tools/ops/` & 数据库）

| 脚本 | 说明 |
|---|---|
| `prune-virtual-learners.ts` | 清理临时 VL；`--apply` 前自动备份；保留 `builtin_*@preset.local` |
| `wake-hanging-sessions.ts` | 收束悬挂会话（默认只列，`--apply` 才走 `SessionFinalizationService`） |
| `purge-soft-deleted-users.ts` | 物理删除已软删用户（默认只统计，`--apply` 才删除） |
| `memory-maintenance.ts` | 误解台账归并 / 按归一键合并痕迹 / KT 幽灵痕（默认 dry-run） |
| `skills-maintenance.ts` | 注册表僵尸行 / 退役 skill 残留（默认 dry-run） |
| `kc-maintenance.ts` | 概念标注维护（默认 dry-run） |
| `teaching-storage-reclaim.ts` | 调试信封/双份存储回收 |
| `database:vacuum`（`operations/database-vacuum.cli.js`） | SQLite 空间回收（`--confirm-quiesced`、VACUUM 后 `quick_check`） |
| `migrate-database-secrets.ts` | 密钥迁移（`--mode=db|mcp`，默认 audit） |
| `telemetry:migrate:deploy` / `migrate-telemetry-db.ts` | 遥测库结构迁移（纯 JS 部署）与历史数据搬迁（默认 dry-run） |
| `adopt-prisma-baseline.ts` / `verify-prisma-clean-replay.ts` | Prisma baseline 采纳 / 干净重放 |
| `audit-sensitive-storage.ts` | 敏感存储权限审计 / `--apply` 修复 |

### 3.3 提示词工程

| 脚本 | 说明 |
|---|---|
| `ensure-core-agent-prompts.ts` | `--sync` / `--bootstrap` / `--backfill`（= `prompts:sync` 等）；读 `core.yaml` 内存编译后写 DB |
| `check-core-hash-parity.ts` / `check-prompt-runtime-contract-metadata-parity.ts` | coreHash / 运行时契约 metadata 对账；默认先 `sync` 再比对（保留原行为），`--readonly` 供 `prompts:core:check:readonly` / `prompts:runtime-contract:check:readonly` 使用：只读现有 DB、绝不 seed/写库（CLI 入口在加载 DB 客户端前设置 `WENFLOW_DB_READONLY=1`，跳过 PRAGMA 初始化），要求 DB 已迁移并 seed；缺表 / 缺行时报错并提示先迁移 + `prompts:sync`（或完整 `check:quality`） |
| `sync-one-prompt.ts` | 单点同步一个 agent 的提示词（默认 dry-run，`--write` 才写 DB；位于 `backend/scripts/`） |
| `refresh-call-site-anchors.ts` | 重算 `check-data-source.ts` 的行号锚点；`--verify` 只报漂移（无 npm 入口） |
| `seed-field-routings.ts` | 字段路由三表 seed（CI / 手动） |
| `field-routing-orchestration-sync.ts` | 编排文件 → 三表全量对账 upsert |
| `generate-agent-snapshots.ts` / `generate-agents-self-intro.ts` | 生成 `prompts/agent-snapshots.md` / `AGENTS_SELF_INTRO.md` |
| `export-pipeline-map.ts` | 生成 `doc/PIPELINE_MAP.md` / `doc/PIPELINE_PROMPTS.md` / `doc/pipeline-map.json` |
| `verify-kv-prefix-cache.ts` | 连调 goal 3 次验证 TTFT 与缓存命中 |

### 3.4 外挂能力冒烟

`check-web-search`（`search:check`）· `check-web-fetch`（`fetch:check`）· `check-embedding`（`embedding:check`）· `check-mcp-client`（`mcp:check`）· `check-material-collector`（`material:check`）· `vision-probe`（`vision:probe`）· `vision-context-acceptance`（`vision:acceptance`）· `check-decision`（`decision:check`）

### 3.5 前端脚本（`frontend/scripts/`）

- `check-file-size.mjs`：文件体积棘轮（已归入 `audit:ratchets`）。
- `check-storage-access.mjs`：存储访问边界守卫（硬门禁 `check:static`）。
- `check-token-literals.mjs`：迁移工具（不进 CI，统计 token 属性的 px 字面量）。
- `wf-token-probe.mjs`：令牌别名解析快照 / `--diff`。

---

## 4. 测试分层与新增约定

- **行为 / mount 优先**：能挂组件或用真实 router 驱动的，不写源码字符串锁；静态源码断言只用于无法挂载但必须钉住接线的场景。
- **门控测试必须可发现**：真实 DB / 真实模型的套件默认 `describe.skip`，通过 `npm --prefix backend run test:integration`（`RUN_DB_INTEGRATION_TESTS=1`）与 `test:llm`（`PROFILE_GOLDEN_LLM=1`）触发。
- **全新部署自检**：`npm run health:fresh [-- --keep]` 从空库跑三库迁移 → 冷启动 → 管理员登录 → 注册设置首启回退断言 → 健康中心全绿；临时库与 `WENFLOW_RUNTIME_DIR` 均隔离在 `backend/prisma/.fresh-health-*`。
- **覆盖率跑分片**：本地使用 `npm --prefix backend run test:coverage:sharded`（默认 3 片串行并合并校验阈值）。

---

## 5. 二次开发约定（新增脚本规范）

1. **正式工具 → `backend/src/scripts/`**（TS + `npx ts-node --transpile-only`）；运维清理 → `backend/tools/ops/`。
2. **仓库级脚本 → `scripts/`**（`.mjs`，从仓库根 `node` 跑）。
3. **头部必须写清四件事**：用途 / 用法（含示例）/ 参数 / 纪律（是否只读、是否默认 dry-run）。
4. **破坏性操作**：默认 dry-run，`--apply` 才写入；必要时先自动备份（参考 `prune-virtual-learners.ts`）。
5. **临时排查脚本不入库**：绑定具体本地账号/会话的一次性查询脚本不提交进仓库。
6. **敏感与产物不入库**：日志、临时产物、真实教学会话数据均不入库（见 `.gitignore` 与 `SECURITY.md`）。

---

## 6. 附：已有 npm 入口速查

| 命令 | 作用 |
|---|---|
| `npm run dev` | 跨平台开发入口（`scripts/dev-entry.mjs`） |
| `npm run env:setup` / `env:edit` | 跨平台初始化或编辑 `backend/.env` |
| `npm run doctor` | 本地环境与配置只读诊断（加 `-- --deep` 含 Prompts 对账） |
| `npm run stack:status` | 查看本机前后端服务与端口状态 |
| `npm run restart:backend` / `dev:backend:watch` | 规范重启后端 / 监听模式启动后端（底层 `backend/restart.mjs`） |
| `npm run vl:e2e` | 单人虚拟学习者端到端烟测 |
| `npm run test:e2e:browser` | 浏览器 E2E 验收（Playwright，真实前后端；需先启动服务；默认自动注册 `wf_browser_*` 学习者，可用 `E2E_LEARNER_*` 指向已有账号，产物在 `audit-reports/e2e-*`） |
| `npm run ci:status [-- --branch=develop --runs=5 --logs]` | CI 状态回看 |
| `npm run health:fresh [-- --keep]` | 全新部署健康自检（空库三库迁移 → 冷启动 → 健康中心全绿） |
| `npm run security:scan:current` / `:history` | 密钥扫描 |
| `npm run check:quality:fast` | 按变更面短路的日常快速自查（固定附带 `check:runtime-guards`） |
| `npm run audit:selftest` | 运行边界与分层门禁脚本的纯函数自测 |
| `npm run check:static` / `check:contracts` / `check:arch` / `check:runtime-guards` | 四组 CI 硬门禁（`check:guards` 为运行时守卫旧别名） |
| `npm run check:contracts:readonly` | 契约组只读版（两个 prompt 对账走 `--readonly`，绝不 seed/写库；前提 DB 已迁移并 seed） |
| `npm run check:quality:readonly` | 经 `scripts/check-quality-readonly.mjs` 设置 `WENFLOW_DB_READONLY=1` 后执行 static + `check:contracts:readonly` + arch + runtime-guards；不 seed、不触发 PRAGMA，CI 之外自查用（前提同上） |
| `npm run freeze:check` | 结构棘轮（`audit:ratchets`）+ 文档门禁（`audit:docs`）；CI `quality` job 阻断执行 |
| `npm run audit:advisory`（含 `audit:ratchets` / `docs:format:check` / `audit:prompts`） | 本地汇总入口；CI `advisory-audit` job 现仅跑非阻断的 `audit:prompts`（结构棘轮 / 文档格式已由 `freeze:check` 阻断） |
| `npm run check:quality` / `check:test` / `check:build` / `check` | 本地三段检查（quality / test / build）；CI `quality` job 另在 `check:quality` 后阻断执行 `freeze:check`，并含 `advisory-audit`（仅重型 prompts，非阻断）、`fresh-deploy-health`、`test-integration`、backend 3 分片、`test-frontend`、`coverage-merge` 等 job，`npm run check` 不等于全部 CI |
| `npm --prefix backend run test:coverage:sharded` | 本地后端覆盖率（默认 3 分片） |
| `npm --prefix backend run test:integration` / `test:llm` | 门控测试：真实 DB / 真实模型 |
| `npm --prefix backend run test:live` / `test:live:plan` | 真实上游 LLM 契约烟测 |
| `npm --prefix backend run test:e2e:live` / `test:e2e:long` | 真实 HTTP 幂等 / 长课收束 E2E（需先启动后端） |
| `npm run prompts:check` | 提示词运行时安全门禁（根脚本 → backend 的 `prompts:check:all`，7 项） |
| `npm --prefix backend run prompts:audit:advisory` | 重型基线与快照审计（8 项） |
| `npm run prompts:core:check` / `prompts:runtime-contract:check` | core hash / 运行时契约（默认对账前会 sync 写库） |
| `npm --prefix backend run prompts:core:check:readonly` / `prompts:runtime-contract:check:readonly` | 上述两项的只读对账：绝不 seed/写库，要求 DB 已迁移并 seed；缺表/缺行报错并提示修复 |
| `npm --prefix backend run prompts:sync` / `prompts:bootstrap` / `prompts:backfill-core` | 提示词入库（core.yaml → 内存编译 → DB） |
| `npm --prefix backend run prompts:snapshots` / `prompts:self-intro` | 重生成快照 / 自述手册 |
| `npm --prefix backend run pipeline:map` / `pipeline:map:check` | 全管线索引 + 提示词汇编：生成 / 漂移校验 |
| `npm --prefix backend run boundaries:check` | 路由层 DB 边界 |
| `npm --prefix backend run verify:kv-prefix-cache` | KV 前缀缓存验证 |
| `npm --prefix backend run search:check` / `fetch:check` / `embedding:check` / `mcp:check` | 外挂能力冒烟 |

> 表中未写 `--prefix backend` 的命令在仓库根执行；`prompts:*` / `pipeline:*` 等后端命令在根目录用 `npm --prefix backend run ...`，先 `cd backend` 则可省略前缀。

---

## 相关文档

- [SKILL_DEVELOPMENT_GUIDE.md](./SKILL_DEVELOPMENT_GUIDE.md)：新建/改造 Skill 的流程与规格：选型 → scaffold → 接线 → 加字段 → 门禁 → 发布 → 测试
- [CONTRIBUTING.md](../../CONTRIBUTING.md)：开发约定、质量门禁与文档治理规则
- [设计文档索引](../README.md)：全量文档导航与格式约定
