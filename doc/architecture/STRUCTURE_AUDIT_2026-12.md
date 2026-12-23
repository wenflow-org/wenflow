# WenFlow 全仓结构调查报告（2026-12）

> 类型：结果台账（全仓结构风险、量化基线与整改路线及落地记录）｜索引见 [doc/README.md](../README.md)。
> 摘要：以 develop @ 6d69db455 为调查基线盘点 D0–D8 全仓结构与门禁，给出 Top 10 风险、量化指标、P0/P1/P2 路线图及本轮整改落地记录。

> 调查基线：`develop` @ `6d69db455`（2026-12-16）
> 工作区状态：调查时工作区含 111 项未提交改动（判定统一、卡库/管理端及本轮结构治理改动）；核心代码指标按当前工作区实测，基线提交与 dirty 明细见 `outputs/structure-audit/baseline.txt`。
> 调查方式：只读调查；未修改业务源码、未写数据库、未执行迁移。
> 原始数据：`outputs/structure-audit/`（本地产物目录，已被 gitignore 忽略）。

## 1. 执行摘要

项目已经具备较成熟的分层门禁、类型约束和测试资产：路由输入校验与错误信封基线均为 0，layering/domain-coupling/telemetry/route-db 守卫全绿，前端文件体积棘轮和存储访问门禁也已接入。当前结构问题主要不是“有没有规范”，而是**若干关键边界尚未被真实约束、历史双轨/双源仍在扩散，以及大文件规模从后端转移到了前端管理端**。

### Top 10 结构风险（按优先级）

| # | 级别 | 问题 | 核心证据 | 建议方向 |
|---|---|---|---|---|
| 1 | P0 | 遥测分库边界只覆盖 services，脚本/tools 仍在主库查遥测三表 | `check-telemetry-db-boundary.mjs` 只扫 `src/services` + `modules/virtual-lab/services`；`src/scripts`、`tools/experiments`、`tools/ops` 等 14 个文件直接 `prisma.agent_call_logs/prompt_call_logs/llm_execution_attempts` 查询 | 扩展守卫扫描范围；脚本改用 `telemetryPrisma` 或显式豁免清单 |
| 2 | P0 | 三库 schema 存在重复定义但无漂移门禁 | `schema.prisma` 59 models / `system` 14 / `telemetry` 3；三张遥测表在主库与 telemetry schema 中定义完全重复；`verify-prisma-clean-replay.ts` 只各库自校验，`adopt-prisma-baseline.ts` 仅 main/system；`.env.example` 遥测相对路径锚点错误 | 增加跨 schema 模型同步校验；补 telemetry baseline 工具；修正 env 示例与运行时锚点说明 |
| 3 | P1 | services 域级强耦合，存在 24 个域组成的强连通分量 | 110 条跨域边 / 472 处 runtime import；SCC 包含 `ai-teaching/learner/learning/materials/memory/decision/jobs/gates/prompt-*` 等 24 域；高权重环如 `ai-teaching与learner`（43/4）、`learning与learner`（30/14） | 用图算法输出环路径和优先拆环边；按“共享内核/端口/事件”逐批解耦；域耦合棘轮只降不升 |
| 4 | P1 | skills 与 services 双向依赖未设防 | skills→services 84 处（另有 19 处 type-only）；services→skills 132 处（含 36 处 type-only）；`skills.forbid` 为空 | 冻结双向边计数；优先把纯函数/契约/状态仓储下沉 `core` 或接口端口；新增依赖需登记 |
| 5 | P1 | virtual-lab 物理隔离仍有跨层残留 | `services→virtual-lab` 12 条冻结反向依赖；`routes→virtual-lab` 8 文件；`skills→virtual-lab` 2、`agents/coordinators` 各 1；lab 对外依赖 utils 104 / services 98 / skills 58；`modules` 内 51 测试，旧目录仍有 44 个相关测试 | 明确“外部→lab”允许入口仅限 bootstrap/显式调用面；迁移旧路径测试；逐条消融冻结边 |
| 6 | P1 | 前端巨石仍占主导，500 行棘轮只冻结未拆 | 前端 491 文件 / 180,062 行；超 500 行 111 个、超 1000 行 43 个；`views/admin` 187 文件 90,789 行（60/27）；top: `render.ts` 3452、`DataFlowGraph.vue` 3413、`V2LearningState.vue` 2851、`LearningEvaluationPage.vue` 2818、`SessionCockpit.vue` 2200 | 延续棘轮；先按“纯渲染/纯转换/composable/API”拆 top 20，禁止机械按行切分 |
| 7 | P1 | skill/prompt 单一事实源分散在 6+ 处，且存在退役残留 | `prompts/core` 34 + `manifests` 34 + `orchestration` 5 + `skills.yaml` 38 条 + `field-lineage.yaml` + `skills/**` + `agent-manifest.service.ts`；3 个已退役 skill 目录仍在且仍被 `skills/index.ts` 导出；`field-lineage.yaml` 与 TS 内置表双源 | 保留外部 Prompt 内容修改口径；整理注册/加载链为明确单一入口；清理退役 skill 代码残留；补双源一致性门禁 |
| 8 | P2 | 路由层仍偏厚，直接编排 skills/modules | 89 个路由文件 31,832 行；78 文件含 HTTP 注册，447 个 HTTP handler；最大 `routes/prompt-lab.ts` 1049、`admin/field-routings.ts` 1047、`ai-teaching.routes.ts` 962；顶层跨层 runtime import：routes→services 377、gateway 34、skills 35；另有 6 个主路由文件直接依赖 virtual-lab 内部（9 条） | 路由只留鉴权/校验/编排调用；能力目录从 registry 读；抽取控制器/用例层 |
| 9 | P2 | 共享契约只覆盖部分域 | 前端 20 个运行时 API 模块仅 8 个直接 import `@wenflow/contracts`；`api/**` 有 85 条本地 interface/type 声明；`api/aiTeaching.ts` 1304 行 | 先迁 `aiTeaching`、`virtual-lab`、`admin/skills`、`platform`；新接口强制契约 DTO/schema |
| 10 | P2 | 文档/门禁治理基线存在缺口和滞后 | `REFACTOR_*.md`、`doc/local/` 被 gitignore；“唯一执行清单”未入库；`GATE_REGISTRY.md` 仅 4 条门禁；`doc/README.md`、`ENVIRONMENT_VARIABLES.md`、`SKILL_DEVELOPMENT_GUIDE.md` 仍含旧路径；脚本分布在 5 个目录且有同名重复脚本 | 明确版本化真源；更新文档路径与门禁清单；收敛脚本入口并清理零引用/重复脚本 |

## 2. 现有门禁与基线快照

| 门禁 | 结果 | 当前基线/说明 |
|---|---|---|
| `check-services-layering.mjs` + `--selftest` | PASS | 3 个超预算文件冻结；`directionExempt` 16 条（12 条 services→virtual-lab + 4 条历史跨层） |
| `check-service-domain-coupling.mjs` | PASS | 110 条领域边 / 472 处跨域 runtime import，只许下降 |
| `check-route-db-boundary.mjs` | PASS | 0 文件 / 0 处路由直连 DB |
| `check-telemetry-db-boundary.mjs` | PASS | 扫描 533 个服务文件，0 违规；**不扫描 scripts/tools/routes/agents/coordinators** |
| `check-route-input-validation.mjs` | PASS | 0 个 handler 基线（仅 body，不含 query/params） |
| `check-route-error-envelope.mjs` | PASS | 0 文件基线（内联 0 / 裸 throw 0） |
| `frontend/scripts/check-file-size.mjs` | PASS | 扫描 491 文件，冻结 111 个超 500 行文件（总行数 114,278） |
| `frontend/scripts/check-storage-access.mjs` | PASS | 0 文件基线 |
| `llm:calls:check` | PASS | 业务 LLM 调用统一 callPrompt（2 个 allowlist 例外） |
| `gates:catalog:check` | PASS | 目录 24 条 / 发射点 20 个一致 |

已有守卫的价值是“防新增”，但目前主要盲区：
- 只检查直接相对导入，无完整环/SCC 图产出；
- 目录级 forbid 覆盖不全（skills/agents/coordinators/bootstrp/config/core/scripts 基本未约束）；
- 大文件预算 1500 行使 800–1200 行存量文件全部显示为绿；
- 遥测/输入/错误边界均按局部扫描目录定义，跨目录语义覆盖不完整。

## 3. 实际架构与量化基线

### 3.1 仓库与规模（当前工作区）

| 区域 | 非测试文件/行数 | 说明 |
|---|---:|---|
| backend `src` | 974 个 `.ts` / 274,029 行（不含 generated/测试） | 38 个 service 域目录；超过 500 行 169 个、超过 1000 行 18 个 |
| frontend `src` | 491 个 `.vue/.ts/.css` / 180,062 行 | 218 个 `.vue`；超过 500 行 111 个、超过 1000 行 43 个；admin 占 90,789 行 |
| 后端测试 | 1,010 个 `*.test.ts`（`src`）+ 5 个 `tools` 测试 | 全部 colocated 在 `__tests__` |
| 前端测试 | 375 个 `*.test.ts` | 全部 colocated 在 `src/**/__tests__` |
| 脚本 | 根 19 / `backend/scripts` 32 / `backend/src/scripts` 57 / `backend/tools` 73 / `frontend/scripts` 8 | 五个位置并存 |

### 3.2 顶层依赖方向（runtime import）

高频方向（顶层跨层 runtime import）：`routes→services 377`、`services→utils 243`、`services→config 210`、`routes→core 113`、`modules→utils 104`、`modules→services 98`、`services→skills 96`、`skills→services 88`、`skills→composers 74`、`routes→skills 35`、`bootstrap→routes 67`（`skills→services` 的 skill 子目录口径为 84，含 `skills/` 根入口共 88）。
类型依赖另计：`services→services` 247、`services→skills` 36、`skills→services` 19。

结论：`routes→services` 主方向正常，但 `services`/`skills`/`modules` 之间存在大量双向和旁路依赖，实际是分层“网状化”。

### 3.3 服务域 SCC 与重点环

`services` 内 110 条跨域 runtime 边（472 处引用），24 个域处于同一强连通分量：

`achievements, agents, ai-teaching, decision, embedding, fetch, field-dispatcher, field-routing, gates, jobs, learner, learning, materials, memory, metrics, platform, plugins, prompt-composer, prompt-lab, prompt-manifest, search, security, skill-registry, topic-pack`

高权重跨域边（引用次数）：
- `ai-teaching → learner 43`，反向 `learner → ai-teaching 4`
- `learning → learner 30`，反向 `learner → learning 14`
- `learner → memory 21`
- `learning → materials 21`
- `ai-teaching → learning 20`，反向 `learning → ai-teaching 5`
- `learning → jobs 17`，双向 `jobs 与 learning/learner/ai-teaching`
- prompt 子环：`prompt-manifest 与 prompt-lab`、`prompt-lab 与 skill-registry/field-routing`

详细样本路径见 `outputs/structure-audit/graph-metrics.json`。

### 3.4 virtual-lab 边界

- 已物理迁入 `modules/virtual-lab`：模块内 51 个测试；旧位置仍有 44 个相关测试（`routes/**/__tests__/virtual-learners*`、`coordinators/**/__tests__/simulation*`）。
- 外部→lab runtime import 分组：`services` 11（基线冻结 12 条，含动态 import 口径差）、`routes` 8（`learning-content`、`memory-review`、`presets`、`profile-learner-models`、`session-audits`、`learning.path-mutations` 等）、`bootstrap` 2、`scripts` 2、`skills` 2、`agents` 1、`coordinators` 1、`index.ts` 1。
- lab→外部：`utils 104`、`services 98`、`skills 58`、`config 54`、`core 38`、`gateway 16`、`coordinators 4`、`middleware 2`、`events 1`。
- 结论：目录迁移完成，但隔离规则尚未形成闭合边界；外部允许入口和内部出口都需要登记。

### 3.5 路由与 API 契约

- 89 个路由 `.ts`（31,832 行）；78 个含 HTTP 注册；447 个 HTTP handler（含 `use` 注册则 471）。
- 路由层直接 import（含 `modules/virtual-lab/routes` 内部引用）：`services 409`、`gateway 34`、`skills 38`、`coordinators 8`、`composers 2`；其中 `src/routes` 自身跨层到 `modules/virtual-lab` 为 6 个文件 / 9 条，另有 8 条模块路由对 virtual-lab 内部/runtime 的入边（见 3.4）。
- 大路由：`routes/prompt-lab.ts` 1049、`routes/admin/field-routings.ts` 1047、`routes/ai-teaching.routes.ts` 962、`virtual-learners.assisted-ops.ts` 888、`admin/memory-review.ts` 866、`virtual-learners.projections.ts` 861、`virtual-learners.session-lifecycle.ts` 860。
- 契约：前端 20 个运行时 API 模块中 8 个 import `@wenflow/contracts`；`frontend/src/api/**` 仍有约 85 条本地 interface/type 声明；`api/aiTeaching.ts` 1304 行、`api/admin/skills.ts` 636、`api/learning.ts` 537、`api/admin/virtualLearners.ts` 505。共享契约只含 6 类 `.d.ts` + 2 个运行时 JS；无前后端 DTO 覆盖校验。

### 3.6 Skills / Prompts / 编排

- 33 个 skill 目录（不含 `__tests__`）：生产 teaching/path/profile + 9 个 simulation-* + `virtual-learner-shared` + `v4-aux-skills` + infra（decision-gate/mcp-tool/web-*）混在同一命名空间。
- 3 个正式退役 skill 目录仍存在并被 `skills/index.ts` 导出：`goal-understanding-composer`、`teaching-strategy-selector`、`acceptance-evidence-evaluator`（`retired-skills.ts` 有退役名单）。
- 规模：skills 非测试约 27,558 行；top 为 `teaching-wrapup/index.ts` 1048、`v4-aux-skills/index.ts` 1026、`teaching-turn.normalizers.ts` 1013、`simulation-learn-turn/index.ts` 1000。
- Prompt 资产：`prompts/` 81 文件约 960KB；`core` 34 + `manifests` 34 + `orchestration` 5（goal/path/profile/simulation/teaching）；`skills.yaml` 38 条活跃注册。事实源分散在 core/manifests/orchestration/skills.yaml/field-lineage/skills handler/agent-manifest 7 处。
- `field-lineage.yaml` 与 `services/prompt-lab/field-lineage.ts` 为双源（YAML 优先 + 内置表兜底）。
- 结论：Prompt 内容由外部负责的决策保留；需要调查/收口的是加载链、注册元数据、退役残留和双源一致性问题。

### 3.7 数据与持久化拓扑

- 主库 `prisma/schema.prisma`：59 models / 30 migrations；System 库 14 models / 7 migrations；Telemetry 库 3 models / 1 migration。
- 三张遥测表 `agent_call_logs`、`prompt_call_logs`、`llm_execution_attempts` 在主库与 `prisma/telemetry/schema.prisma` 中定义完全一致（为了单库回退需双存），但无跨 schema 漂移校验。
- `adopt-prisma-baseline.ts` 目标只有 main/system，缺 telemetry；`verify-prisma-clean-replay.ts` 覆盖三库回放。
- `TELEMETRY_DATABASE_URL` 运行时锚点按 `backend/prisma` 解析，但 `backend/.env.example` 示例为 `file:./prisma/telemetry.db`，会被解析为嵌套路径 `backend/prisma/prisma/telemetry.db`。
- 本地 `backend/prisma/` 存在 dev/e2e/ci 多个 DB 文件、`backend/data` 与根 `data`、`outputs/data/logs/coverage/doc/local` 等大体量 ignored 产物；`backend/config/backups/` 混在配置目录并随 Docker COPY。
- 业务服务直接 DB 访问：140 个 service 文件 import database/@prisma/client，services 内约 729 处 `prisma.*` 引用；模型→领域归属没有仓储边界约束。

### 3.8 测试与运行时

- 覆盖率门槛：后端全局 statements 45 / branches 33 / functions 43 / lines 45；前端 64/56/60/67；`jest.config.js` roots 含 `tools` 但 coverage include 只含 `src/**/*.ts`（tools 测试跑但可能不计覆盖率）。
- 前端 84 个测试命中源码读取/源码契约聚合辅助（按摘要辅助/readFileSync 关键字近似统计）；页面拆分后的结构断言对源码组织仍敏感。
- 遥测：统一写入走 `TelemetryWriter`（`telemetryPrisma`，部分后台异步）；边界守卫只覆盖 services 目录。
- 后台任务：主泳道 + 课后跟进泳道（followup 8 个类型）；`virtual-lab.admin-generate-story` 因依赖路由私有函数在 `modules/virtual-lab/routes/virtual-learners.story-drafts.ts` 内注册；进程内 `runBackgroundTask` 仍有约 14 处（启动/维护/清理/triage 等）。
- 脚本：五处脚本目录；`backend/scripts/prune-field-routings.ts` 与 `backend/src/scripts/prune-field-routings.ts` 同名不同实现且仅后者被 package 脚本引用。

### 3.9 文档与治理

- `REFACTOR_ROADMAP_2026-12.md` 与 `REFACTOR_BACKLOG_2026-12.md` 被 `.gitignore:238` `doc/architecture/REFACTOR_*.md` 忽略；`doc/local/` 被忽略。路线图自述“唯一执行清单”，但新 clone/CI 不可见。
- 过期引用示例：
  - `doc/README.md` 仍把结构写成 `virtual-lab/`；
  - `doc/admin/ENVIRONMENT_VARIABLES.md` 仍引用 `backend/src/virtual-lab/*`、`backend/src/scripts/deploy-telemetry-schema.ts`；
  - `doc/guides/SKILL_DEVELOPMENT_GUIDE.md` 仍指向 `backend/src/services/agent-manifest.service.ts`（实际在 `services/agents/`）；
  - `GATE_REGISTRY.md` 仅登记 4 条门禁，未覆盖当前 `check:arch` 中的 layering/domain-coupling/route-input/route-error/telemetry/boundaries 等。
- 文档门禁 `check-doc-format`/`check-doc-dead-links` 只校验已存在文档，不校验被 ignore 的过程文档。

## 4. D0–D8 覆盖清单

- **D0 仓库与工具链**：HEAD/脏文件/依赖版本已冻结；backend zod 4.6.7 与远端一致；脚本分布与 CI job（quality/fresh-deploy-health/test-backend/test-integration/test-frontend/coverage-merge/build）已盘点。
- **D1 后端依赖与边界**：完成顶层 import 矩阵、服务域 SCC、skills与services、virtual-lab 内外依赖、现有守卫盲区。
- **D2 文件规模**：完成 backend/frontend 行数分布、top 文件、超大基线覆盖/盲区；top 文件职责抽样已结合文件命名/依赖判断。
- **D3 路由与契约**：完成路由数量/行数/handler/跨层 import、前端 API 体量、shared contracts 覆盖与缺口。
- **D4 Skills/Prompts**：完成 skill 目录分类、退役残留、prompt 资产规模、7 处元数据源与双源 lineage。
- **D5 数据/持久化**：完成三库 model/migration 对照、重复遥测模型、baseline 工具缺口、env 路径风险、本地 DB/产物。
- **D6 前端结构**：完成区域规模、巨石 top、路由/页面拆分模式、测试形态、CSS/设计检查覆盖、契约覆盖。
- **D7 测试/运行时/运维**：完成测试规模、覆盖率阈值与 tools 覆盖盲区、遥测写入/边界盲区、后台队列与路由注册耦合、脚本/产物/config 备份。
- **D8 文档/治理**：完成路线图/backlog 忽略现状、过期路径/门禁清单不一致、文档门禁覆盖范围。

## 5. 分阶段整改路线图

### P0（先止血：高风险、低改动面）
1. **遥测边界扩展**：把 `check-telemetry-db-boundary.mjs` 扫描范围扩展到 `src/scripts`、`tools/experiments`、`tools/ops`、`routes`、`agents`、`coordinators`；给 14 个现存直连主库遥测表的脚本/tools 建立豁免或迁到 `telemetryPrisma`。
   - 验收：启用 `TELEMETRY_DATABASE_URL` 时相关脚本读遥测库；`telemetry:boundary:check` 扫描范围覆盖并 0 违规（或仅已登记豁免）。
2. **三库 schema 一致性门禁**：增加 main vs telemetry 的重复模型同步校验（至少三张遥测表的结构/字段/索引一致）；把 telemetry 纳入 `adopt-prisma-baseline` diff 覆盖；修正 `.env.example` 遥测路径与运行时锚点说明。
   - 验收：只改主 schema 遥测表而不改 telemetry schema 时门禁失败；`prisma validate`/verify-clean 全绿。

### P1（结构性收口）
3. **服务域 SCC 拆环**：基于 `service-domain-coupling-baseline.json` 和 import 图输出每个 SCC 的环路径，优先处理 `ai-teaching与learner/learning`、`learner与memory/learning`、`prompt-lab/skill-registry`；每批只解一条双向边并同步更新基线。
   - 验收：跨域边数和 SCC 节点数下降；对应测试/typecheck 通过。
4. **skills与services 依赖规则**：为 skills 增加 forbid（至少不允许直接依赖 services 实现；必须通过 core/registry 端口），或先冻结 skills→services 计数（84/19 type）；清理 3 个退役 skill 导出与目录。
   - 验收：新增 skills→services 依赖被拦截；退役目录引用清零。
5. **virtual-lab 边界收口**：明确外部入口白名单（index/bootstrap/显式 routes/agent）；逐条消费 12 条冻结 services→virtual-lab 边（优先 `simulation-clock-resolver`、`log-retention`、`top-pack`/`prompt-manifest`）；把旧路径 44 个测试迁到模块或标记例外。
   - 验收：冻结边下降；旧路径测试清零或有明确豁免；bootstrap/agent/coordinator 依赖有文档契约。
6. **前端巨石拆解**：按 top 20 台账拆 `render.ts`、`DataFlowGraph.vue`、`V2LearningState.vue`、`LearningEvaluationPage.vue`、`SessionCockpit.vue`、`TopicPacks.vue`、`Overview.vue`、`ApiConfig.vue`、`Orchestrator.vue`；每拆完一批用 `filesize:update` 收缩基线。
   - 验收：`filesize:check` 冻结数/总行数下降；相关前端测试/typecheck/lint 通过。
7. **Skill/Prompt 元数据入口收敛**：把活跃 skill 注册、prompt manifest、orchestration、field-lineage 的一致性检查扩充为明确单源/生成链；`field-lineage.yaml` 与 TS 内置表增加一致性校验；更新 `SKILL_DEVELOPMENT_GUIDE.md` 的注册清单说明。

### P2（规模化与治理）
8. **路由减薄**：为 89 个路由文件建立“handler 行数/业务调用数”台账，优先拆 `prompt-lab`、`admin/field-routings`、`ai-teaching.routes`、`virtual-learners.assisted-ops`、`admin/memory-review`；路由层禁止新增直接 skill 编排。
9. **契约覆盖**：将 `aiTeaching`、`admin/skills`、`admin/virtualLearners`、`admin/platform` 的本地 DTO 分批迁入 `packages/contracts`；新增“API 模块引用契约/DTO 覆盖”检查，优先覆盖有运行时字段差异的接口。
10. **测试/覆盖率口径**：把 `backend/tools` 测试纳入覆盖率 include 或明确排除；为大 SCC 核心域（ai-teaching/learning/learner/memory）增加域级覆盖率查看；评估 84 个源码结构契约测试，逐步转为行为断言。
11. **脚本与文档治理**：统一脚本目录归属和文档索引；删除/归档重复 `prune-field-routings.ts`、零引用脚本；更新 `doc/README.md`、`ENVIRONMENT_VARIABLES.md`、`GATE_REGISTRY.md`；决定并落实 `REFACTOR_*.md` 版本化或归档策略。
12. **本地产物/配置卫生**：给 dev/e2e DB、outputs/data/logs/config backups 约定独立根目录或清理脚本；检查 `backend/config/backups/` 不应进入镜像。

## 6. 下一批可直接开工的 3–5 项

1. **P0 遥测边界守卫扩圈 + 14 个脚本/tools 迁移 `telemetryPrisma`**（改动集中、可测试、直接消除分库读错风险）。
2. **P0 三库 schema 一致性校验 + `.env.example` 遥测路径修复**（新增单测/脚本，不改业务）。
3. **P1 skills→services 耦合冻结基线 + 清理 3 个退役 skill 导出/目录**（先冻结防扩散，再小步清理）。
4. **P1 文档真源更新**：`doc/README.md`、`ENVIRONMENT_VARIABLES.md`、`SKILL_DEVELOPMENT_GUIDE.md`、`GATE_REGISTRY.md` 路径/门禁清单；同步 REFACTOR 路线图与当前基线。
5. **P1 frontend top 10 巨石拆分排期**：先产出一份按页面域/组件/composable 的拆分清单与回归测试清单，再选 1–2 个纯渲染大文件开工。

## 7. 已确认保留的决策（不在本轮整改范围）

- Prompt 内容本身由外部负责，本报告只调查结构/注册链/门禁，不修改 Prompt 语义。
- 不做推倒重写；继续按“小步、可回滚、只降不增基线”的路线走。
- 后台任务保留双轨（durable queue + 少量进程内维护任务）是既有明确决策，本次只指出理解成本，不强制迁移。
- 路由输入校验/错误信封已是 0 基线，保持现状即可；本次重点从其“入口规范”升级为“路由编排厚度”治理。

## 8. 复现方式与限制

- 原始数据与命令输出：`outputs/structure-audit/{baseline,size-tests,guards,graph-metrics,frontend-size,frontend-metrics,schema-metrics,runtime-metrics,docs}.txt/json`。
- 关键复现命令：
  - 守卫：`node backend/scripts/check-services-layering.mjs`、`node backend/scripts/check-service-domain-coupling.mjs`、`node backend/scripts/check-route-db-boundary.mjs`、`node backend/scripts/check-telemetry-db-boundary.mjs`、`node backend/scripts/check-route-input-validation.mjs`、`node backend/scripts/check-route-error-envelope.mjs`、`node frontend/scripts/check-file-size.mjs`、`node frontend/scripts/check-storage-access.mjs`
  - 依赖图/规模：`node outputs/structure-audit/analyze.mjs`（本次生成的只读分析脚本）；行数/文件数命令见 `size-tests.txt`
- 限制：
  - 本报告核心指标基于**当前脏工作区**（含本轮未提交结构治理改动），`HEAD` 为 `6d69db455`；dirty 明细完整记录在 `baseline.txt`，后续应以干净 clone/HEAD 复跑确认差值。
  - import 图采用逐行正则 + 相对路径解析（非完整 TypeScript AST）；动态跨行 import、barrel/路径别名可能有轻微误差，已在具体数字处标注口径。
  - 本次未重跑后端/前端全量覆盖率；覆盖率结论来自 `jest.config.js`/`vitest.config.ts` 与现有产物/配置核对。
  - 未执行会写库的 `check:quality:prepare`、Prisma 迁移或任何 DB 变更。

## 9. 整改落地记录（2026-12-16）

调查结论已按 P0→P2 分批落地，所有棘轮基线只降不增并已回写：

- **P0 遥测/schema**：`check-telemetry-db-boundary.mjs` 扩圈到 scripts/tools/routes/agents/coordinators 并配 selftest，13 个脚本/tools 迁 `telemetryPrisma`；新增 `check-schema-sync.mjs` 校验主库/遥测库三张重复表并接入 check:arch；`adopt-prisma-baseline` 补齐 telemetry；`.env.example` 路径锚点修正。
- **P1 skills/lineage**：3 个退役 skill 目录/导出清零；新增 `skills-coupling:check`（当前 skills→services runtime=87/typeOnly=20，services→skills runtime=94/typeOnly=38）；`field-lineage.yaml` 与 TS 兜底表对齐为 32 条并新增 `prompts:lineage:check`。
- **P1 分层与域耦合**：`directionExempt` 从 16 条降至 3 条（剩余为 learner-followup→story-chapter、topic-pack-validation→simulation.coordinator/session-factory）；`service-domain-coupling` 从 110 边/472 引用收缩为 100 边/444 引用（拆掉 plugins与search、fetch与plugins、prompt-composer与prompt-lab、platform与prompt-lab、learner与metrics、field-routing与prompt-lab/prompt-manifest、agents与field-dispatcher 等环）；共享纯逻辑/类型下沉到 `src/core/` 并保留旧路径 re-export。
- **P2 路由**：完成 `prompt-lab.ts`、`admin/field-routings.ts`、`ai-teaching.routes.ts`、`admin/memory-review.ts`、`learning.ts`、`admin/session-console.builders.ts`、`admin/platform.ts`、`admin/skills.ts` 拆分，主路由/新建文件均 ≤500 行；新增 `route-skill-coupling:check`，路由直接引用 skills 从 29 降至 20（4 个文件）。
- **P2 前端**：完成 `teaching-figure/render.ts`、`views/admin/dataFlow.ts`、`DataFlowGraph.vue`、`LearningEvaluationPage.vue` 拆分，以及 `AdminGlossary.vue`/`AccessControl.vue`/`CardDeriveDialog.vue`/`MarketingNav.vue` 逻辑外提；同时 3 个 admin API 模块经契约迁移降行；前端冻结基线从 111 降至 99。
- **P2 契约/测试口径**：`packages/contracts` 新增 virtual-learners/topic-packs/admin-security/admin-skills/admin-platform/ai-teaching/learning 等 DTO 并从 API 模块重导出；Jest 覆盖率配置显式排除 `tools/**`（测试仍由 roots 运行）。
- **验证**：`check:arch`、`check:contracts`、`lint`、backend/frontend typecheck、`prisma:validate`、`prisma:migrate:verify-clean`、文档格式/死链、定向 Jest（96 路由套件/875 用例、123 受影响服务/工具套件/1241 用例等）与受影响 Vitest 均通过。

仍保留的结构债务（已由门禁冻结、后续可继续整批收缩）：3 条 services→virtual-lab 分层豁免、100 条服务域耦合边、99 个前端超 500 行冻结文件，以及大量路由 handler 仍以同目录 handler 模块形式位于 `src/routes`（尚未全部下沉 services）。

## 相关文档

- [GATE_REGISTRY.md](../guides/GATE_REGISTRY.md)：门禁登记、状态与执行强度
- [DEV_SCRIPTS.md](../guides/DEV_SCRIPTS.md)：脚本目录与工具索引
- [doc/README.md](../README.md)：文档总索引
