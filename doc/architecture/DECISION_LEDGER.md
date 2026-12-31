# WenFlow 封板决策台账（v0.4.0）

> 类型：结果台账（v0.4.0 封板拍板、历史决议作废/确认与发布待办）｜索引见 [doc/README.md](../README.md)。
> 摘要：本台账记录 2026-12-30 封板窗口的全部拍板：公开默认模型统一到 DeepSeek 官方 `deepseek-flash`（`deepseek-v4-pro` 可选，自建上游只做部署覆盖）、Prompt 参数单一源与 A/B 变体纳入协议、workbench 只认 ACTIVE、学习者投影文档对齐、`defaultEvaluationModel` 退出生效面、`check:quality:readonly` 真只读、结构棘轮经 `freeze:check` 上锁、发布运维 P1 收口，并明确历史 `62df3fc79` 官方模型结论及旧 advisory 口径作废。

## 1. 使用方式与状态口径

- **冲突裁决原则：** 已被后续提交推翻的旧结论标注「作废」；现行事实以当前代码、tracked 活规范与当前门禁输出为准；`audit-reports/` 与 `doc/local/` 只作历史证据，不作现行依据。
- **状态口径：**
  - **已落地**：已在指定提交落地并通过对应验证；
  - **本轮收口**：本轮已拍板，随封板收口提交（`develop` 上 `b6f927d13` 之后的集成提交）落地；实现落点见「实现/证据」列，集成验证后视为已落地；
  - **待发布**：属于发布动作，需在宣布封板前完成（见第 4 节）。
- 封板基线为 `develop @ b6f927d13`（2026-12-30），CI run `52665061601` 为 `success`；本轮收口代码与文档提交在同一发布列车上，精确提交号以集成后的 `develop` 历史与 `v0.4.0` tag 为准。
- 与结构事实配套的冻结债务、白名单与变更控制见 [FREEZE_BASELINE.md](FREEZE_BASELINE.md)。

## 2. 本轮拍板

| ID | 议题 | 拍板结论 | 状态 | 实现/证据 |
|---|---|---|---|---|
| D-01 | 公开默认模型口径 | 公开目录默认 `deepseek-flash`（DeepSeek-V4.1-Flash-1214；思考/非思考由 `thinkingMode`/`reasoningEffort` 控制，不再分 chat/reasoner 两模型）；`deepseek-v4-pro` 仅作可选模型登记；`deepseek-chat`/`deepseek-reasoner` 已停用并移出公开默认目录；自建/中转上游（如本部署的 `deepseek-v4.1-flash`）只通过部署覆盖（DB 默认模型 / 私有注册表）使用，不写入公开目录或公开文档默认 | 已落地 | `b6f927d13`；`backend/config/llm-providers.json`、`backend/src/config/models.config.ts`、README/README_EN、`backend/.env.example`、`backend/.env.production.example`、`docker-start.sh`、`backend/scripts/test-live/llm-contract-smoke.ts`、DEPLOYMENT、MCP 示例与相关测试；CI run `52665061601` |
| D-02 | Prompt 运行参数单一源 | `prompts/core/*.yaml` 与已编译 ACTIVE prompt 是唯一运行参数源；消除 `agent-manifest.defaultModelConfig` 与 core YAML 的参数双源（移除或从 core YAML 机械派生），管理端展示/概览/契约只读权威参数，不再把过期 manifest 当默认值；运行时参数语义不变 | 已落地 | `f3a8c8f4f`（CI: develop `52680181383` / `52680181400`，main `52681066102` / `52681066125`）；`backend/src/core/agent-manifest.ts`、`backend/src/routes/admin/runtime-definitions.ts`、`backend/src/routes/admin/platform.overview.routes.ts` 及管理端消费方/测试 |
| D-03 | A/B Prompt 变体纳入正式协议 | A/B 变体**纳入**协议 SSOT，不退役：唯一基线（`variant=NULL` 的 ACTIVE）+ 多个实验臂 ACTIVE（`variant`、`trafficWeight`、`selectionKey`/`variantOverride`）；核心哈希比对只比基线；发布/回滚只归档基线；实验臂由 prompt-lab 管理；按此补写 [SKILL_PROTOCOL_V4.md](SKILL_PROTOCOL_V4.md) §6，删除「单 ACTIVE」旧表述 | 已落地 | `f3a8c8f4f`；`doc/architecture/SKILL_PROTOCOL_V4.md`；实现真源 `backend/prisma/system/schema.prisma`、`AgentConfigService.getActivePrompt`、`prompt-lab-variants.ts`、`prompts:audit:advisory` 相关测试 |
| D-04 | workbench active 选行状态 | `backend/src/routes/admin/skills.workbench.routes.ts` 的 activePrompt 只取 `ACTIVE` 基线（`status === 'ACTIVE' && !variant`，variant 缺省的历史行按基线处理）；旧 `published` 不再参与选行（schema 没有 published 状态，也没有作为 active 的兼容读取）；与 schema/其他接口一致 | 已落地 | `f3a8c8f4f`；`backend/src/routes/admin/skills.workbench.routes.ts`（原第 84 行 `ACTIVE || published`）及测试 |
| D-05 | 学习者投影文档对齐 | 以真实 TS 类型 `TeachingLearnerProjection` 为准更新 `LEARNER_MODEL_ARCHITECTURE.md`：`stableProfile`（`theoryVsPractice`/`sessionLength`/`confidenceLevel`/`selfAssessmentAccuracy`）、`liveState`（`fatigueRisk`）、`replanSignal`、`backgroundKnowledge.blockedFoundations`/`recentConceptLedger`/`recurringConfusions`/`transferSignals`、`learningControlState`、`taskDifficulty`、`teachingHints.riskFactors`；移除 `thinkingStyle`/`preferredStyle` 等过期字段与旧正文描述 | 已落地 | `f3a8c8f4f`；`doc/architecture/LEARNER_MODEL_ARCHITECTURE.md` 对照 `backend/src/agents/profile-learner-model-agent/types.ts` |
| D-06 | `defaultEvaluationModel` 退出生效面 | 无运行消费者的 `defaultEvaluationModel` 不再出现在管理端读写/展示、registry 告警与 seed 归一化中；**保留 DB 列作遗留**（schema 注释标 deprecated，不做破坏性迁移）；不再有独立评估默认模型，评估类 skill 同样继承平台默认模型 / skill 覆盖；`OFFLINE_EVAL_MODEL`、`evaluationSource` 等无关字段保留 | 已落地 | `f3a8c8f4f`；`backend/src/routes/admin/api-config.ts`、`backend/src/services/platform/api-config.service.ts`、`packages/contracts/src/admin-skills.types.d.ts`、前端 api-config/模型注册相关 UI 与类型、`backend/src/services/agents/model-registry.service.ts`、seed 归一化及测试；`MODEL_GATEWAY_DESIGN.md` 同步 |
| D-07 | `check:quality:readonly` 真只读 | `prompts:core:check` 与 `prompts:runtime-contract:check` 增加真正的只读模式（`--readonly`）：不调用 `ensureCoreAgentPrompts` / `directSeedFromPromptFiles` 或任何写库逻辑，只比较现有 DB 与源文件；缺表/缺行时给清晰错误并提示先迁移与 seed，不自动写库；保留默认非只读行为。新增 backend `prompts:core:check:readonly`、`prompts:runtime-contract:check:readonly`，root 新增 `check:contracts:readonly`，`check:quality:readonly` 改用它；并在 root 增加 `freeze:check` 供冻结门禁调用 | 已落地 | `f3a8c8f4f`；`backend/src/services/prompt-manifest/check-core-hash-parity.ts`、`check-prompt-runtime-contract-metadata-parity.ts`、`backend/package.json`、root `package.json`、`CONTRIBUTING.md` 与脚本文档及测试 |
| D-08 | 结构冻结上锁（冻结现状 + 上锁） | 不拆 SCC/巨石；把结构棘轮与文档门禁收回阻断层：`.github/workflows/quality-check.yml` 的 `quality` job 在 `check:quality` 后执行 `npm run freeze:check`（= `audit:ratchets && audit:docs`），失败阻断合并；`advisory-audit` 仅保留 8 项重型 prompts 审计且不再把棘轮描述为 advisory；冻结债务与白名单受版本控制登记在 [FREEZE_BASELINE.md](FREEZE_BASELINE.md)，基线只减不增 | 已落地 | `f3a8c8f4f`；`.github/workflows/quality-check.yml`、`package.json` 的 `freeze:check`、[FREEZE_BASELINE.md](FREEZE_BASELINE.md)、本文档；收尾提交已把 `skills-services-coupling` 升级为目标集合差校验（防删旧加新绕过） |
| D-09 | 发布运维 P1 收口 | ① 备份/校验/还原覆盖数据库与 `/app/data` 文件资产（资料、可写配置、Prompt 快照等；manifest 记录 sha256/大小/来源，兼容旧 v1 DB-only manifest）；② Docker runtime 镜像内可执行密钥审计/轮换（迁移逻辑进可编译 `dist/operations` CLI，保留原 npm 脚本兼容）；③ CI 镜像门禁：新增 `.github/workflows/docker-build.yml` 构建 backend 运行时镜像与 nginx 镜像、`nginx -t`、compose（含 operations overlay）配置校验，并 smoke 运维 CLI 与遥测卷路径 | 已落地 | `f3a8c8f4f`；`backend/src/operations/database-backup*.ts`、`backup-assets.ts` 与 `secrets-migration.cli.ts`、`DEPLOYMENT.md`、`.github/workflows/docker-build.yml` |
| D-10 | 独立遥测库定位 | 默认仍为两库（main + system，telemetry 复用 main）；独立遥测库保留为可选运行形态，但 Docker 下 `TELEMETRY_DATABASE_URL` 相对路径必须落到 `/app/data` 卷内（迁移、运行时、备份/还原、vacuum 口径一致）；不强行把未启用遥测分库的既有部署切成三库 | 已落地 | `f3a8c8f4f`；`backend/src/config/telemetry-database.ts`、`backend/scripts/deploy-telemetry-schema.js`、`backend/prisma/telemetry/**`、备份/还原与 DEPLOYMENT |
| D-11 | 全量 Skill 路由预检归位健康中心（Phase 2） | 新增一键只读预检接口（`POST /api/admin/models/registry/preflight`），按摘要去重后以 `max_tokens: 1`、默认超时 `20_000ms`、0 重试探测每个唯一上游目标；前端以原生 `ModelChainHealthCard.vue` 放入「健康中心」（按上游目标分组，正常折叠、异常展开），「模型与外部接入」仅保留配置与单模型/单通道连通性测试 | 已落地 | `backend/src/services/agents/model-preflight.service.ts`、`backend/src/routes/admin/model-registry.ts`、`frontend/src/api/admin/modelPreflight.ts`、`frontend/src/views/admin/health/ModelChainHealthCard.vue`、`frontend/src/views/admin/HealthCenter.vue` |
| D-12 | 退役遗留别名覆盖层与纯 BYOK 收口（Phase 3） | 退役 `chatModels`/`reasoningModels`/`lightModels` DB 别名覆盖读取与 `SKILL_MODEL_SEED` 中的 `light` 别名绑定（均继承平台单一默认模型）；**保留 DB 列作遗留**，不做破坏性迁移；路由与总览不再对自定义 BYOK 具体模型 ID 报目录漂移告警，仅在仍残留 `chat`/`reasoning`/`light` 旧别名时发出弃用告警；平台 `defaultModel` 仍写旧别名时仅保留代码级兼容展开并告警 | 已落地 | `backend/src/gateway/api-gateway/router.ts`、`backend/src/services/skill-registry/seed-skill-model-configs.ts`、`backend/src/services/agents/model-registry.service.ts` 及对应单元测试 |

## 3. 历史决议作废与确认

### 3.1 作废

| 历史结论 | 出处/时点 | 现行事实 | 裁定 |
|---|---|---|---|
| 「官方默认模型 = `deepseek-chat` / `deepseek-reasoner`」 | `62df3fc79`（2026-12-29）及 `b28df2cf5`（2026-12-30）对 `test:live` 默认回落/README 示例的对齐 | DeepSeek 官方已于 2026-07-24 停用旧名；现行官方目录是 `deepseek-flash`（V4.1-Flash-1214）与 `deepseek-v4-pro`；仓库已按 D-01 在 `b6f927d13` 刷新公开目录；`deepseek-v4.1-flash` 仅是内部 newapi 的部署覆盖（该上游对 `deepseek-flash` 返回 503） | **作废**该「官方默认」结论与 `b28df2cf5` 的旧名对齐；以 `b6f927d13` 与 D-01 为准 |
| 「advisory 棘轮已并入阻断 / 现行分层以 advisory 为准」 | 2026-12-28 曾并入，同日 `d038f9bd4` 拆回；封板报告 §5 记录当时事实 | 2026-12-30 封板修订（D-08）后：结构棘轮与文档门禁由 `quality` job 的 `freeze:check` 阻断；`advisory-audit` 只留 prompts 审计。旧结论描述的 12-28 时点事实已过时，封板报告「以 advisory 为准」的过渡表述同样被 D-08 取代 | **作废**旧结论；以 D-08 与当前 workflow 为准 |
| 「Prompt 还有 md 产物层 / `core.yaml` 不是唯一源」 | 历史审计与旧流程 | `prompts/core/*.yaml` 是正文与参数唯一源，无编译产物层；唯一保留 md 是 `prompts/skill.teaching-board-design.md`（登记例外） | **作废**；以 core YAML 为准并保留 board-design 例外 |
| 「默认模型未配置会回落文件 defaults」 | 旧报告/旧文档 | 不成立：`router.ts:139-141` 只认平台 `defaultModel` / `AI_MODEL`，无值直接抛错；文件 `defaults` 仅展示/自洽 | **作废**；以 router 行为为准 |
| 「`complete_task` 门禁太严应放松 / 按旧注删除」 | 历史审计注记 | 门禁保留：`complete_task` 仍抛 409 `LESSON_CONTRACT_NOT_MET`，回复改写只信 code；12-28 已定不扩 model-rubric | **作废**旧注；门禁保留，不得删除 |
| 两份 directSeed / 旧 reports 称相关项「未修」 | WAVE2 前旧报告 | 已 `model:null` + metadata/coreHash/coreVersion；A-P1-02/06 已落；`simulated-eval-engine.ts` 已处理 converged | **关闭**旧结论 |
| 全链路 21 项未关闭 | `doc/local/audits/2026-12-15-full-chain-audit.md` 旧快照 | 该清单已关闭 | **以关闭为准** |
| 业务审计 46 项是否落实 | 历史业务审计 | D3-03/D4-04/D5-01/D5-07/D6-05 等抽查已落实；`FIXES-2026-12-29` §4 边界已登记 | **已修项关闭，边界项不再重开** |

### 3.2 确认（继续有效）

| 事项 | 现行口径 | 状态 |
|---|---|---|
| 先修缺口概念在 stage 传递中丢失（TD-06） | `progressive-design.ts` 已带 studentWords/概念并由测试锁定（`6877b98f7`） | 已修，关闭，不再排期 |
| Generated system-client 注释漂移（TD-14） | 已移出跟踪（`d99ff0e27`），由 `prisma generate` 重建 | 已关闭 |
| `defaultReasoningModel` 展示性遗留列 | 仅展示性遗留，不作为独立推理默认路由 | 保留遗留，不新增消费者 |
| `managedByCode=false` 后台字段路由覆盖行 | 机制保留，当前 DB 覆盖行 0 行；运行时以代码声明为基线 | 保留现状，不新增覆盖行 |
| 三库 schema 同步 / preset invariants / LLM 调用边界 / 路由不直连 DB | 均在阻断层守卫（`check:arch`、`check:quality`、`boundaries:check`） | 继续有效 |
| 独立遥测库 | 默认两库；独立遥测为可选运行形态，Docker 落 `/app/data` 卷（D-10） | 本轮收口 |

## 4. 发布待办与验收

### 4.1 待发布动作

| 项 | 内容 | 状态 |
|---|---|---|
| 版本与 tag | `package.json` 已为 `0.4.0`；`f3a8c8f4f` 已同步 `develop` / `main` 并打 annotated tag `v0.4.0` | 已完成 |
| 最终验证 | 全量 CI 全绿（develop Quality `52680181383` / Docker `52680181400`；main Quality `52681066102` / Docker `52681066125`）；真实 LLM smoke（`deepseek-v4.1-flash`，内部 newapi）；隔离 Docker E2E；本机 `freeze:check` / `security:scan:current` / `check:quality:readonly`（真只读）全部通过 | 已完成 |
| 基线收缩（只降） | 已完成：`domain-coupling:update`（97 -> 96）、`layering:update`（`directionExempt` 3 -> 2，router 613 -> 601）、`route-skill-coupling:update`（11 -> 10）、`filesize:update`（96 -> 95）；[FREEZE_BASELINE.md](FREEZE_BASELINE.md) 数值已同步 | 已完成（集成时） |
| 文档口径同步 | `doc/guides/DEV_SCRIPTS.md` 与 `CONTRIBUTING.md` 已把「棘轮/advisory」旧描述改为 `freeze:check` 阻断口径（与 D-07 只读校验同步更新）；历史报告不追溯改写 | 已随收口同步 |
| 封板后收尾清理 | `skills-services-coupling` 升级为目标集合差校验并加 `--selftest`；清理 `.env.example` / `mcp.json` / `check-mcp-client.ts` 残留与两条脚本过期注释；刷新 `check-data-source.ts` 调用点锚点；修复 `check-quality-readonly.mjs` Windows `DEP0190` 警告（仅提交 `develop`，未动 `main` 与 `v0.4.0` tag） | 已完成（develop） |
| 官方 API 活测 | 2026-12-30 已通过官方 DeepSeek API（`https://api.deepseek.com` + `deepseek-flash`）隔离活测：契约烟测 5/5 PASS、视觉探针 PASS（`reasoning_tokens` 正常返回）；测试 Key 未落盘 | 已完成 |
| 纯 BYOK 默认模型与去静默兜底 | 2026-12-31 拍板：平台不区分官方/第三方，部署者填写的任意 OpenAI 兼容模型 ID 直接透传生效；`model-registry.service.ts` 不再对自定义具体模型 ID 误报「不在已注册目录」，并显式提示 DB `defaultModel` 覆盖 `.env` `AI_MODEL`；`backend/.env.example` 将 `AI_MODEL=` 留空由部署者按上游填；`teaching-opening` 失败时显式报错（fail-loud），不再静默降级机械模板 | 本轮收口 |

### 4.2 封板验收对照

- [x] 阶段 A 四项拍板写入本台账：公开默认模型（D-01）、A/B 变体（D-03）、`defaultEvaluationModel`（D-06）、独立遥测库（D-10）；
- [x] manifest / core params、协议文档、学习者投影文档、默认模型文档无已知冲突（D-02、D-03、D-05、D-06）；
- [x] 结构棘轮在冻结门禁中可阻断，且基线只收缩不扩张（D-08 + [FREEZE_BASELINE.md](FREEZE_BASELINE.md)）；
- [x] 发布备份/轮换/遥测路径/镜像门禁闭环（D-09、D-10）；
- [x] 新 clone 可读到封板文档与决策台账（本文件与 [FREEZE_BASELINE.md](FREEZE_BASELINE.md) 随仓库跟踪，不只在 ignored `audit-reports/`）；
- [x] `v0.4.0` tag 与 `main` 同步、最终 CI + live LLM + Docker E2E 全绿（`f3a8c8f4f`）。

## 5. 变更与维护

- 新的封板决议、决议作废或状态变化，必须在本台账追加/更新同一行，并同步 [FREEZE_BASELINE.md](FREEZE_BASELINE.md) 的冻结债务与数值；禁止只在 ignored 的审计报告中记录。
- 每次有影响的提交都应能对应到本台账的 D-xx 条目；D-02 至 D-10 的落地细节若与本表描述有差异，以实际合入提交为准并在本表补注。
- 状态从「本轮收口」变为「已落地」时，补记精确提交号/CI run；作废条目保留原文与作废理由，不删除历史。

## 相关文档

- [FREEZE_BASELINE.md](FREEZE_BASELINE.md)：结构冻结基线（SCC、反向依赖、DB 白名单、大文件与变更控制）。
- [SKILL_PROTOCOL_V4.md](SKILL_PROTOCOL_V4.md)：Prompt/Skill 协议 SSOT（含 A/B 变体协议）。
- [MODEL_GATEWAY_DESIGN.md](MODEL_GATEWAY_DESIGN.md)：模型网关、默认模型与生成参数真源。
- [LEARNER_MODEL_ARCHITECTURE.md](LEARNER_MODEL_ARCHITECTURE.md)：学习者投影契约。
- [CONTRIBUTING.md](../../CONTRIBUTING.md)：贡献流程、只读校验与文档治理格式约定。
- [DEV_SCRIPTS.md](../guides/DEV_SCRIPTS.md)：脚本与跑批索引。
