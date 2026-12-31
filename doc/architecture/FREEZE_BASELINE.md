# WenFlow 结构冻结基线（v0.4.0）

> 类型：活规范（v0.4.0 结构冻结证书：基线事实、冻结债务与变更控制）｜索引见 [doc/README.md](../README.md)。
> 摘要：本文件锁定 v0.4.0 封板时（基线 `develop @ b6f927d13`，2026-12-30）的结构事实：38 个 service 域中 19 个同处 1 个强连通分量、2 条分层反向依赖冻结、241 个非路由源文件直接访问 DB、后端 19 个超 1000 行文件、前端 95 个超 500 行冻结文件；结构棘轮与文档门禁已通过 `npm run freeze:check` 进入阻断层，冻结债务只减不增。

## 1. 基线与适用范围

### 1.1 基线元数据

| 项 | 值 |
|---|---|
| 基线提交 | `develop @ b6f927d13`（`feat(models): align public catalog with current DeepSeek models`，2026-12-30） |
| 版本 | `0.4.0`（`package.json`） |
| 封板评估 CI | GitHub Actions Quality Check run `52665061601`，结论 `success`（2026-12-30；对应报告 `audit-reports/freeze-readiness-2026-12-30.md` §9） |
| 本轮封板收口 | 在 `b6f927d13` 之上并入 Prompt 单一源、学习者投影、`defaultEvaluationModel` 收口、只读校验、发布运维 P1、结构冻结门禁与本文档；最终封板提交 `f3a8c8f4f`（annotated tag `v0.4.0`，`develop` 与 `main` 同步；CI: develop Quality `52680181383` / Docker `52680181400`，main Quality `52681066102` / Docker `52681066125`） |
| 冻结日期 | 2026-12-30 |

### 1.2 范围与定位

- 本文件是**封板证书**，不是「解耦完成态」：架构现状被有意冻结，冻结债务登记在第 4 节，封板后不再重开大重构。
- 冻结动作是「**冻结现状 + 上锁**」：结构棘轮、文档门禁与既有强守卫一起阻断合并；新增跨域边、DB 直连、公开默认模型、Prompt 参数源须按第 5 节评审。
- 本文件与 [DECISION_LEDGER.md](DECISION_LEDGER.md) 随仓库跟踪；`audit-reports/` 与 `doc/local/` 下的历史报告不进入新 clone，不作为现行依据。
- 本文数值均在 2026-12-30 于当前基线工作树独立重算，不照抄脚本注释或历史报告：`check-service-domain-coupling.mjs` 头注释的「24 个域」是 2026-12-16 过期快照，封板报告的「19 个域」与本次重算一致。
- 复算方式：直接运行 `npm run audit:ratchets` 与 `npm run audit:docs`（见第 3 节），并用 Node 脚本解析 `backend/service-domain-coupling-baseline.json` 与当前 `backend/src/services/**` 运行时相对 import 图（Tarjan SCC）以及 DB 客户端导入面；若代码与本文件不一致，以 `freeze:check` 的当前结果与同口径重算为准，并在同一 PR 更新本文件。

## 2. 运行主链与真源表

### 2.1 运行时主链

```text
用户（学习者端 / 管理端，Vue 3 + Vite）
        | HTTP /api（Cookie 会话 + CSRF）
        v
Express routes（109 文件，鉴权/校验/薄编排）
        v
coordinators / composers / skills（业务流程与 Prompt 调用）
        v
services（38 域）/ agents / gateway / modules/virtual-lab
        v
Prisma：main（业务）/ system（Prompt、平台配置、配置审计）/ telemetry（可选独立，默认复用 main）
```

**现行运行时主链：** Goal 目标澄清 -> Path 路径生产/重排 -> 课堂回合/白板/结课收尾 -> 证据与评估 -> 学习者模型/FSRS 复习/学习负荷；旁路为虚拟学习者实验室与专题包。

### 2.2 真源表

| 主题 | 唯一事实源 | 说明 |
|---|---|---|
| Prompt 正文与运行参数 | `prompts/core/<skillId>.yaml`（内存编译 -> `agent_prompts` ACTIVE 镜像） | `prompts/manifests/*.yaml` 只保留契约/非运行元数据；`prompts/skills.yaml` 是 Skill 注册面；`prompts/orchestration/*.yaml` 是字段路由声明源；唯一遗留 md 是 `prompts/skill.teaching-board-design.md` |
| Skill 元数据/展示 | `backend/src/core/agent-manifest.ts` | 只提供元数据/展示；运行参数以 core YAML / 已编译 ACTIVE prompt 为准，manifest 不再作为独立参数源（见 [DECISION_LEDGER.md](DECISION_LEDGER.md) D-02） |
| 模型能力与注册 | `backend/config/llm-providers.json` + `backend/src/config/models.config.ts` | 管理台只是该文件的编辑器；文件 `defaults` 仅展示/自洽，不决定运行时默认 |
| 运行时默认模型 | `platform_api_configs.defaultModel` -> `AI_MODEL` | 无配置值时明确抛错，不回落文件 defaults（`backend/src/gateway/api-gateway/router.ts:139-141`）；公开目录默认 `deepseek-flash`，`deepseek-v4-pro` 可选 |
| 生成参数合并 | `backend/src/services/agents/resolve-llm-call-params.ts` | runtimeOverride -> skill paramOverrides -> ACTIVE prompt -> codeDefaults -> routeFallback |
| 字段路由 | `prompts/orchestration/*.yaml` -> DB 镜像 | 保留 `managedByCode=false` 的后台覆盖行机制（当前 0 行，代码保留）；封板裁决见 [DECISION_LEDGER.md](DECISION_LEDGER.md) 第 3.2 节 |
| 平台设置/密钥 | `backend/config/platform-settings.json`、`system.platform_api_configs`、`provider_secrets` | 占位 Key 运行时统一过滤（`backend/src/utils/api-key-placeholder.ts`）；CLI 侧占位识别仍有多份实现，见第 6 节 |
| 数据库 | `backend/prisma/schema.prisma`（main）、`backend/prisma/system/schema.prisma`、`backend/prisma/telemetry/schema.prisma` | 默认两库（telemetry 复用 main）；独立遥测库是可选运行形态，Docker 下落 `/app/data` 卷内 |
| 管理入口 | `frontend/src/views/admin/manifest.ts` | 页面清单以它为准；旧深链通过 router 改投 |
| 结构冻结基线 | 本文件 + 第 3.2 节列出的 baseline JSON | 基线只减不增；`--update` 仅允许收缩 |

## 3. 结构门禁与阻断层

### 3.1 CI 阻断层

`.github/workflows/quality-check.yml` 的 `quality` job 现已包含两步阻断校验：

1. `npm run check:quality`：运行时安全、类型构建、核心契约、结构守卫（`boundaries:check` 路由不直连 DB、`telemetry:boundary:check`、`schema:sync:check`、`preset:invariants`、`llm:calls:check`、`storage:access:check` 等）；
2. `npm run freeze:check`：**结构冻结门禁**，等于 `npm run audit:ratchets && npm run audit:docs`，任一项失败即 `quality` job 失败，没有 `continue-on-error`。

`freeze:check` 的子检查：

| 子命令 | 实现 | 基线/目标 |
|---|---|---|
| `npm --prefix backend run layering:check` | `backend/scripts/check-services-layering.mjs` | 目录反向依赖 + 超大文件分级预算（`backend/layering-budget-baseline.json`） |
| `npm --prefix backend run domain-coupling:check` | `backend/scripts/check-service-domain-coupling.mjs` | `backend/service-domain-coupling-baseline.json` |
| `npm --prefix backend run skills-coupling:check` | `backend/scripts/check-skills-services-coupling.mjs` | `backend/skills-services-coupling-baseline.json` |
| `npm --prefix backend run route-skill-coupling:check` | `backend/scripts/check-route-skill-coupling.mjs` | `backend/route-skill-coupling-baseline.json` |
| `npm --prefix frontend run filesize:check` | `frontend/scripts/check-file-size.mjs` | `frontend/filesize-baseline.json` |
| `npm run audit:docs` | `scripts/check-doc-dead-links.mjs` + `scripts/check-doc-format.mjs` + `backend/src/scripts/export-pipeline-map.ts --check` | 全仓 tracked Markdown 死链/锚点、doc 格式、pipeline map 生成物一致性 |

`advisory-audit` job 仍为 `continue-on-error: true`，但只运行 `npm run audit:prompts`（8 项重型 prompts 审计：handoff / snapshots / data-source / reachability / threshold-coupling / strict-activation / core-schema / lineage）；结构棘轮、文件体积、文档格式与死链**不再**在该 job 运行，也不再被视为 advisory。

### 3.2 基线文件位置

| 基线文件 | 用途 |
|---|---|
| [`backend/service-domain-coupling-baseline.json`](../../backend/service-domain-coupling-baseline.json) | services 域间 runtime import 计数冻结（按领域对） |
| [`backend/layering-budget-baseline.json`](../../backend/layering-budget-baseline.json) | 目录预算、超大文件冻结行数、`directionExempt` 历史反向依赖 |
| [`backend/skills-services-coupling-baseline.json`](../../backend/skills-services-coupling-baseline.json) | skills <-> services 跨层目标模块集合冻结（按方向 x runtime/typeOnly 存排序目标列表并做集合差，防删旧加新绕过） |
| [`backend/route-skill-coupling-baseline.json`](../../backend/route-skill-coupling-baseline.json) | 路由层 -> skills 直接 import 按文件冻结 |
| [`frontend/filesize-baseline.json`](../../frontend/filesize-baseline.json) | 前端超 500 行文件冻结 |
| [`backend/eslint-boundary-baseline.json`](../../backend/eslint-boundary-baseline.json) 与 [`backend/eslint-boundary-exempt.json`](../../backend/eslint-boundary-exempt.json) | 路由 DB 边界棘轮与 ESLint 豁免清单（当前均为 0） |
| [`backend/route-input-validation-baseline.json`](../../backend/route-input-validation-baseline.json) | 路由入参校验棘轮（当前空） |
| [`backend/route-error-envelope-baseline.json`](../../backend/route-error-envelope-baseline.json) | 路由错误信封棘轮（当前空） |
| [`frontend/storage-access-baseline.json`](../../frontend/storage-access-baseline.json) | 前端存储访问棘轮（当前空） |
| [`frontend/scripts/token-literal-baseline.json`](../../frontend/scripts/token-literal-baseline.json)、[`.secret-scan-baseline.json`](../../.secret-scan-baseline.json) | 其他守卫基线，不在 `freeze:check` 内，分别由 `tokens:literals:check` / `security:scan` 使用 |

> 说明：`backend/route-input-validation-baseline.json`、`backend/route-error-envelope-baseline.json`、`backend/eslint-boundary-baseline.json`、`frontend/storage-access-baseline.json` 当前都是空集（0 违规），属于已在阻断层的守卫（`check:runtime-guards` / `check:arch` / `check:static`）。

### 3.3 本地复现

```bash
# 依赖准备（与 CI quality job 一致）
npm ci --prefix packages/contracts
npm ci --prefix backend
npm ci --prefix frontend
npm --prefix backend run prisma:generate

# 结构冻结门禁（阻断层；CI quality job 同款）
npm run freeze:check          # = npm run audit:ratchets && npm run audit:docs
npm run audit:ratchets        # 结构棘轮：layering / domain / skills / route-skill / filesize
npm run audit:docs            # 死链 + doc 格式 + pipeline map 一致性

# 单项复核
npm --prefix backend run layering:check
npm --prefix backend run domain-coupling:check
npm --prefix backend run skills-coupling:check
npm --prefix backend run route-skill-coupling:check
npm --prefix frontend run filesize:check
npm --prefix backend run boundaries:check
```

> `audit:docs` 的 `pipeline:map:check` 需要 backend 依赖与 Prisma Client；`.tmp`/`audit-reports` 下的临时脚本不得提交。

### 3.4 非阻断观测边界

| job | 阻断 | 内容 |
|---|---|---|
| `quality` | 是 | `check:quality` + `freeze:check`（含结构棘轮与文档门禁） |
| `test-backend` / `test-integration` / `test-frontend` / `coverage-merge` / `fresh-deploy-health` / `build` | 是 | 测试、覆盖率、全新部署健康、构建 |
| `advisory-audit` | 否（`continue-on-error`） | 仅 8 项重型 prompts 审计（`audit:prompts`） |
| `docker-build.yml`（发布门禁） | 是（该 workflow 内） | 生产镜像、nginx `-t`、compose（含 operations overlay）配置校验，以及运维 CLI / 遥测卷路径 smoke（见 [DECISION_LEDGER.md](DECISION_LEDGER.md) D-09） |

## 4. 冻结债务清单

### 4.1 服务域耦合（SCC）

**口径：** 扫描 `backend/src/services/**` 下非测试 `.ts`，只计运行时相对 import（`import type` / `export type` 不计），按「源域 -> 目标域」聚合。域 = `services/` 下一级目录。

| 指标 | 数值 |
|---|---|
| service 域目录总数 | 38 |
| 参与跨域 import 图的域 | 31（其余 7 个零跨域 import：`auth`、`db`、`mcp`、`notifications`、`ops`、`prompt-schema`、`topology`） |
| 非平凡强连通分量（SCC） | **1 个**，大小 **19 个域**（当前 96 边图与收缩后的基线 96 边图一致） |
| 当前跨域边 / 引用数 | 96 条 / 353 处 |
| 基线登记 | 96 条 / 353 处（`backend/service-domain-coupling-baseline.json`，2026-12-30 已 `--update` 收缩） |
| 未进入 SCC 的 12 个域（单向依赖） | `admin`、`cost`、`feedback`、`fetch`、`field-dispatcher`、`image`、`metrics`、`prompt-composer`、`prompt-ops`、`search`、`time`、`users` |

**唯一 19 域 SCC（冻结，只减不增）：**

```text
achievements, agents, ai-teaching, decision, embedding, field-routing, gates, jobs,
learner, learning, materials, memory, platform, plugins, prompt-lab, prompt-manifest,
security, skill-registry, topic-pack
```

**本轮基线收缩（`--update` 只降，2026-12-30）：**

- 基线由 97 条 / 365 处收缩到 96 条 / 353 处，与当前实测一致；门禁继续只许下降。
- 已解耦边：`learning -> memory`（基线 2 处，当前 0 处，已从基线移除）；
- 计数下降并同步收缩：`ai-teaching -> memory` 9 -> 8、`learner -> ai-teaching` 4 -> 3、`learner -> memory` 18 -> 11、`prompt-manifest -> prompt-lab` 9 -> 8。

**门禁实测拦截（封板收口期间）：** 新增的 `security -> mcp` 跨域边（`services/security/secret-migration.service.ts` 曾直接从 `services/mcp/user-mcp-config.service.ts` 导入 `USER_MCP_SECRET_CONTEXTS` 常量）被 `domain-coupling:check` 拦截（当时 97 边 / 354 引用）；随后把该常量下沉到中性层 `utils/secret-crypto.ts`、mcp service re-export 兼容原有导入方，解耦后回到 96 边 / 353 引用、19 域 SCC，未上调基线；并于 2026-12-30 把基线收缩到 96 边 / 353 处。

> 口径核对：`check-service-domain-coupling.mjs` 头注释写「24 个域」为 2026-12-16 的过期快照；按当前基线文件（96 边）与当前源码（96 边）分别重算，SCC 均为 19 个域，封板报告的 19 正确。脚本注释待后续提交更正（不在本轮改动范围）。

### 4.2 分层反向依赖

**已冻结的 2 条历史反向依赖**（`backend/layering-budget-baseline.json` 的 `directionExempt`，只许删除、不许新增）：

1. `src/services/topic-pack/topic-pack-validation.service.ts -> ../../modules/virtual-lab/blackbox-runner`
2. `src/services/topic-pack/topic-pack-validation.service.ts -> ../../modules/virtual-lab/session-factory`

**已通过 `layering:update` 清理的陈旧项（不再在基线）：** `src/services/jobs/handlers/learner-followup.jobs.ts -> ../../../modules/virtual-lab/services/story-chapter.service`。

**分层预算与硬顶：** `services` / `routes` / `skills` / `agents` / `coordinators` / `modules*` 单文件预算 1500 行（已登记文件容差 `max(20 行, 1%)`）；`gateway` / `composers` / `utils` / `middleware` / `events` 预算 600 行且零容差；绝对硬顶 2500 行，`--allow-grow` 也不放行；`directionExempt` 与 zero-tolerance 目录不因 `--allow-grow` 放行。

**未被 layering `forbid` 覆盖、同样登记为冻结债务的跨层边（当前静态扫描）：**

| 方向 | 数量 | 明细 |
|---|---|---|
| `core -> services` | 7 | `core/agent-manifest.ts -> services/skill-registry/skills-file`；`core/simulation-clock.ts -> services/time/day-boundary`；`core/skill-prompt-contract.ts -> services/prompt-schema`；`core/teaching-followup-enqueue.ts -> services/ai-teaching/lesson-contract`；`core/teaching-turn/types.ts -> services/ai-teaching/lesson-contract`、`-> services/learning/load-band`；`core/teaching-turn/types.ts -> agents/profile-learner-model-agent/types` |
| `skills -> modules/virtual-lab` | 3 | `skills/simulation-actor-audit/index.ts -> modules/virtual-lab/contracts`；`skills/simulation-memory-curate/index.ts -> modules/virtual-lab/learner-memory`；`skills/simulation-referee/index.ts -> modules/virtual-lab/contracts` |
| `agents -> modules/virtual-lab` | 1 | `agents/simulation-agent/index.ts -> modules/virtual-lab/blackbox-runner` |
| `gateway` / `coordinators` 被禁方向 | 0 | 无违规 |

### 4.3 DB 直连白名单

**口径（重要）：** 241 是**静态 import 扫描的统计面，不是逐文件批准清单**。扫描范围是 `backend/src/**` 下非测试 `.ts`（排除 `__tests__`、`generated`、`dist`、`.d.ts`），统计其中所有对 `config/database`、`config/system-database`、`generated/system-client`（相对路径解析后匹配）与 `@prisma/client`（包名匹配）的模块引用：静态 `import` / `export ... from`、动态 `import()`、`require()` 均计入；`import type` / `export type` **也计入**（其中 10 个文件只有类型导入、无运行时导入，见下）；同一文件多处引用按 1 个文件去重。该数字包含 `config/*` 单例定义本身（3）与进程入口 `index.ts`（1），不包含 `backend/src/**` 之外的目录（如仓库根 `scripts/`、`backend/scripts/`、`frontend/`、测试文件）。路由层（`src/routes/**` 与 `src/modules/virtual-lab/routes/**`）单独由 `boundaries:check` 阻断，不计入 241。

| 层/分组 | 文件数 | 说明 |
|---|---|---|
| **routes + virtual-lab routes** | **0** | 阻断层 `boundaries:check` + ESLint 豁免清单为空；baseline 0 文件 / 0 调用 |
| `services/**` | 166 | 数据访问层，覆盖 28 个 service 域（10 个域无直接 DB import） |
| `modules/virtual-lab/**`（非 routes） | 27 | 虚拟学习者实验室物理隔离模块，独立 DB 访问面 |
| `scripts/**` | 13 | 运维/检查/种子脚本（多数为 system 库） |
| `utils/**` | 8 | 事务/时间边界/事件清理等共享工具 |
| `core/**` | 5 | 会话调用/时钟/虚拟实验室设置等核心工具 |
| `middleware/**` | 5 | 鉴权、管理员校验、审计、限流、合成投影 |
| `gateway/**` | 4 | 模型网关与注册表 |
| `events/**` | 3 | outbox/事件消费者 |
| `config/**` | 3 | Prisma Client 单例定义本身 |
| `bootstrap/**` | 2 | 启动引导与种子 |
| `agents/**` | 2 | 学习者画像聚合与仿真 Agent |
| `skills/**` | 2 | `executor.ts` 与降级遥测 |
| `index.ts` | 1 | 进程入口 |
| **合计（非路由扫描命中）** | **241** | 其中 231 个文件含运行时导入（runtime），10 个文件仅类型导入（type-only，见下）；仅代表静态扫描统计，不代表全部被批准 |

**逐文件登记的非 services 白名单（75 个文件；新增即需评审）：** gateway 4 + skills 2 + agents 2 + core 5 + middleware 5 + events 3 + bootstrap 2 + utils 8 + config 3 + index 1 + modules/virtual-lab 27 + scripts 13 = 75。services 层 166 个文件不逐文件列入白名单，而是按域计数作为「数据访问层既有面」登记；封板后新增任何非路由直连（含 services 新增域或新增文件）都需按第 5 节评审。

- `gateway`（4）：`gateway/api-gateway/router.ts`（main + system）、`gateway/index.ts`（`@prisma/client` + system）、`gateway/registries/agent-registry.ts`（system-client）、`gateway/registries/skill-registry.ts`（system-client）。
- `skills`（2）：`skills/executor.ts`（system）、`skills/degradation-telemetry.ts`（main）。
- `agents`（2）：`agents/profile-learner-model-agent/profile-aggregator.ts`（main）、`agents/simulation-agent/index.ts`（main）。
- `core`（5）：`core/node-config-change-audit.ts`（system）、`core/session-ai-calls.ts`（`@prisma/client`，仅类型）、`core/simulation-clock-resolver.ts`（main）、`core/virtual-lab-settings.ts`（system）、`core/virtual-learner-profile.repo.ts`（main）。
- `middleware`（5）：`admin-audit.middleware.ts`、`admin.middleware.ts`、`auth.middleware.ts`、`login-rate-limit.middleware.ts`、`synthetic-projection.middleware.ts`（均 main）。
- `events`（3）：`learner-event-consumer.ts`、`lesson-enrichment-event.ts`、`outbox.worker.ts`（均 main）。
- `bootstrap`（2）：`bootstrap/gateway.ts`（main + system）、`bootstrap/seeds.ts`（system）。
- `utils`（8）：`app-time-boundary.ts`（system）、`emergent-kc-capture-race.ts`、`emergent-kc-feed-gate-anchors.ts`、`emergent-kc-feed-gate-feed.ts`、`emergent-kc-feed-gate-projection.ts`、`path-learning-data-cleanup.ts`（仅类型）、`test-account.ts`、`with-transaction.ts`（四种客户端）。
- `config`（3）：`database.ts`、`system-database.ts`、`telemetry-database.ts`（单例定义，允许）。
- `index.ts`（1）：进程入口（main + system）。
- `modules/virtual-lab`（27）：`autopilot.loops.ts`、`autopilot.service.ts`、`blackbox-runner.ts`、`blackbox-runner.audit.ts`、`blackbox-runner.autostep.ts`、`blackbox-runner.commands.ts`、`blackbox-runner.memory.ts`、`blackbox-runner.snapshot.ts`、`boot-registry.ts`、`builtin-learners/seeder.ts`、`fixture-materials.ts`、`learner-memory.ts`、`learner-provisioning.ts`、`session-factory.ts`、`session-reclaim.service.ts`、`vlab-types.ts`，以及 `services/` 下 `builtin-preset-load.service.ts`、`card-library-admin.service.ts`、`instance-scope.ts`、`operation-receipt.service.ts`、`session-lease.service.ts`、`simulated-day-scheduler.ts`、`simulated-day.service.ts`、`story-chapter.service.ts`、`virtual-cleanup.service.ts`、`virtual-learner-profile.repo.ts`、`virtual-session.repo.ts`。
- `scripts`（13）：`check-core-hash-parity.ts`、`check-input-handoffs.ts`、`check-prompt-runtime-contract-metadata-parity.ts`、`diagnose-hook-trajectories.ts`、`ensure-core-agent-prompts.ts`、`field-routing-drift-probe.ts`、`field-routing-orchestration-sync.ts`、`prune-field-routings.ts`、`seed-field-routings.ts`、`test-auto-final-review-hook.ts`、`test-clean-replan.ts`、`test-enqueue-final-alignment.ts`、`verify-kv-prefix-cache.ts`。

**services 层按域计数（166 个文件，28 个域）：**

```text
learner 33, learning 32, ai-teaching 23, admin 16, platform 8, agents 5, auth 5,
skill-registry 5, memory 4, mcp 2, notifications 2, plugins 2, prompt-lab 2, security 3,
prompt-manifest 3, topic-pack 3, users 3, achievements 2, field-routing 2, jobs 2,
materials 2, cost 1, db 1, decision 1, embedding 1, feedback 1,
field-dispatcher 1, ops 1
```

无直接 DB import 的 10 个 service 域：`fetch`、`gates`、`image`、`metrics`、`prompt-composer`、`prompt-ops`、`prompt-schema`、`search`、`time`、`topology`。

**仅类型导入 DB 模块的 10 个文件**（不含运行时调用，仍计入 241）：`core/session-ai-calls.ts`、`modules/virtual-lab/services/instance-scope.ts`、`services/admin/platform-agent-logs.service.ts`、`services/field-routing/field-routing-bootstrap.service.ts`、`services/learner/concept-consolidator.audit.ts`、`services/learning/path-generation-status.ts`、`services/learning/path-user-actions.service.ts`、`services/prompt-manifest/seed-core-agent-prompts.ts`、`services/topic-pack/topic-pack-transfer.service.ts`、`utils/path-learning-data-cleanup.ts`。

> 封板收口期间 `src/scripts/migrate-database-secrets.ts` 改为委托可编译服务 `src/services/security/secret-migration.service.ts`（后者直接访问 DB），因此 DB 直连统计中 scripts 由 14 降为 13、services/security 由 2 升为 3，总数仍为 241。

> **门禁现状：** 只有路由层 DB 直连由 `boundaries:check` 阻断；非路由层的 241 个扫描命中没有独立机器门禁，其中仅非 services 的 75 个文件逐文件登记为冻结白名单，services 的 166 个文件按域登记为既有数据访问面（不逐文件批准）。路由层新增直连会被 CI 立即拒绝；非路由层新增直连（包括在 services 既有文件/新文件、gateway、skills、agents、modules 等）需按第 5 节评审，优先下沉到 services/repository 层。`telemetry:boundary:check` 只约束遥测分库边界，不等于本白名单。

### 4.4 文件体积

**后端（非测试 `.ts`）：**

| 指标 | 数值 |
|---|---|
| 超过 1000 行的文件 | **19** 个（无 >1200 行、无 >1500 行文件；最大 1181 行 `src/services/ai-teaching/lesson-phase.ts`） |
| 超过 1500 行预算（存量目录） | 0 个 |
| layering 冻结的超预算文件（600 行 strict 目录） | **3** 个：`src/utils/safe-http.ts` 825（基线 825）、`src/composers/prompt-composer.ts` 756（基线 756）、`src/gateway/api-gateway/router.ts` 601（基线 601，2026-12-30 已收缩） |
| 绝对硬顶 2500 行 | 0 个越界 |

后端 >1000 行前 10：`services/ai-teaching/lesson-phase.ts` 1181、`services/ai-teaching/TeachingSessionRepository.ts` 1153、`services/ai-teaching/teaching-session-end.ts` 1150、`services/ai-teaching/TeachingContextBuilder.ts` 1144、`skills/teaching-wrapup/index.ts` 1133、`services/admin/platform-overview.service.ts` 1121、`services/learning/learning.service.ts` 1114、`modules/virtual-lab/platform-user-adapter.ts` 1105、`services/learning/goal-conversation.internals.ts` 1086、`skills/path-planning/path-planning.helpers.ts` 1075。

**前端（`frontend/src` 非测试 `.vue/.ts/.css`，预算 500 行）：**

| 指标 | 数值 |
|---|---|
| 扫描文件数 | 677 |
| 当前超 500 行 | **95** 个（基线登记 95 个；2026-12-30 已 `--update` 收缩） |
| 其中超 1000 行 | 37 个 |
| 当前最大 | `views/admin/Shell.vue` 1773、`views/admin/SessionCockpit.vue` 1743、`views/learner/V2LearningState.vue` 1647、`views/admin/TopicPacks.vue` 1587、`views/admin/AuditLogs.vue` 1578、`views/admin/SkillDetail.vue` 1553 |

本轮基线已收缩；以下文件较上一版基线回落并已同步：`composables/session/workspace/useWorkspaceLoad.ts`（510 -> 低于 500，已移出冻结表）、`composables/admin/useLearnerDetail.ts`（1104 -> 1003）、`views/admin/ApiConfig.vue`（1469 -> 1466）、`views/admin/SessionCockpit.vue`（1800 -> 1743）、`views/learner/useGoalLive.ts`（738 -> 735）、`views/learner/useLearningPageSession.ts`（668 -> 667）、`views/user/AgentLogs.vue`（1471 -> 1096）、`views/user/Settings.vue`（1483 -> 509）。

### 4.5 其他结构棘轮与守卫基线

| 棘轮 | 基线 | 当前实测 |
|---|---|---|
| `skills <-> services`（按方向 x kind 存排序目标集合并做集合差） | `skills -> services`: runtime 35 / typeOnly 12；`services -> skills`: runtime 20 / typeOnly 10 | 与基线目标集合完全一致（共 47 + 30 个跨层目标模块；已升级为集合差校验，防删旧加新绕过） |
| `routes -> skills` | 3 文件，runtime 10 / typeOnly 0（`admin/skills.helpers.ts` 8、`adaptive-guidance.routes.ts` 1、`goal-conversation.ts` 1；2026-12-30 已收缩） | 3 文件，runtime **10** / typeOnly 0，与基线一致 |
| 路由 DB 边界 | 0 文件 / 0 调用 | 0 文件 / 0 调用 |
| 路由入参校验 | `handlers: []` | 0 违规 |
| 路由错误信封 | `files: []` | 0 违规 |
| 前端存储访问 | `files: []` | 0 违规 |

## 5. 变更控制

### 5.1 总则

1. **基线只减不增。** 任何 baseline JSON 都不得手工上调；解耦或拆小后用对应 `--update`（仅允许收缩）刷新，并在同一 PR 更新本文件中的数值。
2. **不得用 `--allow-grow` 绕过冻结。** `layering --allow-grow` 仅用于经评审的存量登记增长（600 行 strict 目录、硬顶 2500 行、`directionExempt`、预算漂移均不放行）；其他棘轮脚本没有放行开关，禁止手改基线绕过。
3. **文档与代码同 PR。** 触及基线、门禁、真源、公开默认模型或冻结债务的改动，必须同时更新本文件或 [DECISION_LEDGER.md](DECISION_LEDGER.md)，并保证 `npm run freeze:check` 通过。
4. **历史报告不作现行依据。** `audit-reports/`、`doc/local/` 是 ignored 的过程材料；冲突时以 tracked 文档、代码与当前门禁结果为准。

### 5.2 需评审的变更

| 变更类型 | 默认 | 评审要求 |
|---|---|---|
| 新增 services 域间跨域运行时边（`import type` 不计入，其余静态/动态/require 引用计入） | 拒绝 | 架构评审通过后登记；`domain-coupling:check --update` 拒绝上涨，确需新增须显式修改基线并在 PR 说明理由与退出计划；优先拆到中性层/事件/接口 |
| 新增 `directionExempt` 反向依赖或跨层 `forbid` 违规 | 拒绝 | `layering:check` 永不因 `--allow-grow` 放行；须先解耦，不得新增豁免 |
| 新增路由层直接 import DB 客户端 | 拒绝（CI 阻断） | 必须下沉到 service/repository；`eslint-boundary` 与 `boundaries:check` 双口径只降不升 |
| 新增非路由层 DB 直连（gateway / skills / agents / core / utils / middleware / events / modules 等） | 默认拒绝 | 需架构评审并在本文件 §4.3 白名单登记；优先经 service/repository；不得把路由违规「绕行下沉」到豁免文件 |
| 新增或调整公开默认模型 | 需评审 | 以 DeepSeek 官方现行目录为准（当前 `deepseek-flash` 默认、`deepseek-v4-pro` 可选，官方停用的 `deepseek-chat`/`deepseek-reasoner` 不得回流）；同步 registry/内嵌兜底/README/env 模板/测试；自建上游（如 `deepseek-v4.1-flash`）只做部署覆盖，不进公开目录 |
| 新增 Prompt 运行参数来源 | 拒绝 | `prompts/core/*.yaml` / 已编译 ACTIVE prompt 是唯一运行参数源；manifest、管理端 API、前端展示只能读取权威参数或机械派生，不得保留第二份独立默认值；A/B 变体遵循 [SKILL_PROTOCOL_V4.md](SKILL_PROTOCOL_V4.md) |
| 新增超过预算/硬顶的文件或让冻结文件上涨 | 拒绝 | 拆分职责；硬顶 2500 行必须拆；前端 >500 行新文件必须拆分；不得为封板硬拆存量债务，按批次只减不增 |
| 调整 `freeze:check` 组成或 advisory 范围 | 需评审 | 结构棘轮与文档门禁必须留在阻断层；若调整须在 PR 说明并通过全量 CI |

### 5.3 PR 自检清单

- [ ] `npm run freeze:check` 通过（结构棘轮 + 文档死链/格式/pipeline map）；
- [ ] `npm run check:quality` 通过（含 `boundaries:check`、`llm:calls:check`、`telemetry:boundary:check`、`schema:sync:check`）；
- [ ] 没有新增跨域边、反向依赖、路由 DB 直连或未登记的非路由 DB 直连；
- [ ] 文件体积未越预算；已登记项未上涨（如拆小已 `--update`）；
- [ ] 涉及真源/默认模型/Prompt 参数/门禁的改动已更新本文件与决策台账。

## 6. 剩余风险与后续事项

1. **非路由 DB 直连无机器门禁。** 静态扫描命中 241 个文件（166 个 services 文件按域登记；75 个非 services 文件逐文件白名单：27 个 virtual-lab、gateway 4、skills 2、agents 2 等），仅靠本文件与评审约束；后续可考虑为 gateway/skills/agents/core/utils 增加独立棘轮脚本。
2. **基线陈旧项已收口（2026-12-30 集成时）。** 已运行 `--update` 只降：domain 97 -> 96（365 -> 353 引用）、layering `directionExempt` 3 -> 2（router.ts 613 -> 601）、route-skill 11 -> 10、frontend filesize 96 -> 95，并同步更新本文件；后续拆解继续只降不增。
3. **脚本注释已同步。** `check-service-domain-coupling.mjs` 与 `check-services-layering.mjs` 的过期头注释（原「24 个域」「12 条既有 virtual-lab 依赖」）已按当前基线修正为 19 域 SCC / 2 条。
4. **结构债务本身未消除。** 19 域 SCC、后端 19 个 >1000 行文件、前端 95 个 >500 行冻结文件、services <-> skills 双向耦合、gateway/skills executor/agents 直连 DB 均为登记冻结债务，不是已解耦状态；封板后只减不增。
5. **其他已知边界项。** 字段路由语义校验仍有多份实现；`defaultEvaluationModel` 仅保留 DB 列遗留（见 D-06）；占位 Key 识别在后端 TS、`scripts/setup-env.mjs`、`docker-start.sh` 仍有多份；`semantic-freeze-judge` 后台不可覆盖的硬编码特例按现状保留；`managedByCode=false` 覆盖行当前 0 行但代码保留。
6. **发布侧状态。** `v0.4.0` tag 与 `main` 已于 `f3a8c8f4f` 同步（CI 全绿）；公开默认模型 `deepseek-flash` 已于 2026-12-30 完成官方 DeepSeek API 隔离活测（契约烟测 5/5 PASS、视觉探针 PASS）。
7. **文档口径已同步。** `doc/guides/DEV_SCRIPTS.md` 与 `CONTRIBUTING.md` 已将结构棘轮/文档门禁描述为 `freeze:check` 阻断层，`advisory-audit` 仅保留 prompts 审计；历史审计报告与脚本头注释中的旧口径（如「24 个域」）仍可能存在，以本文件与 `freeze:check` 当前结果为准。

## 7. 维护方式

- **拆解债务后：** 运行对应 `--update`（`domain-coupling:update`、`skills-coupling:update`、`route-skill-coupling:update`、`filesize:update`、`layering:update` 等），确认仅收缩；同步更新本文件 §4 数值。
- **新增或调整门禁：** 更新第 3 节与 [DECISION_LEDGER.md](DECISION_LEDGER.md)，并跑 `npm run freeze:check`、`npm run check:quality`。
- **每次封板/发布：** 记录新基线 commit、CI run、tag 与本次重算的 SCC/债务数字；不要复制历史报告中的旧数字。

## 相关文档

- [DECISION_LEDGER.md](DECISION_LEDGER.md)：本轮拍板、历史决议作废/确认与发布待办，与本文件配套。
- [SKILL_PROTOCOL_V4.md](SKILL_PROTOCOL_V4.md)：Prompt/Skill 协议 SSOT（含 A/B 变体协议与单基线约束）。
- [MODEL_GATEWAY_DESIGN.md](MODEL_GATEWAY_DESIGN.md)：模型网关、默认模型与生成参数真源。
- [LEARNER_MODEL_ARCHITECTURE.md](LEARNER_MODEL_ARCHITECTURE.md)：学习者投影契约（已按真实 TS 类型对账）。
- [CONTRIBUTING.md](../../CONTRIBUTING.md)：贡献流程与文档治理格式约定。
- [DEV_SCRIPTS.md](../guides/DEV_SCRIPTS.md)：脚本与跑批索引（部分门禁表述待同步，见第 6 节）。
