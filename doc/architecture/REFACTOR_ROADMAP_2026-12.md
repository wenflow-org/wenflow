# WenFlow 系统性治理与重构路线图（2026-12）

> 本文是重构期间的**唯一执行清单**。上下文压缩、换人接手、隔周续做，一律以本文件 + `git log` 为准。
> 状态标记：`[ ]` 未开始 / `[~]` 进行中 / `[x]` 已完成 / `[-]` 明确不做（需写原因）。

## 0. 四条核心原则

1. **绝不推倒重写**：现有业务闭环与 1,300 个测试是最宝贵资产。全部按小步 PR 增量推进，每步可运行、可回滚。
2. **先排雷，再瘦身，后拆巨石**：先消真实线上隐患 → 再砍 30%+ 噪音降认知负荷 → 最后动核心前后端与 AI 编排。
3. **只拆职责，不搞「凑行数横切」**：目标是单一职责与清晰契约，不是把 2,000 行巨石机械切成 3 个互相强耦合的 700 行文件。
4. **棘轮机制（只减不增）**：每一类技术债（`any` 豁免、像素字面量、非 Zod 路由、巨石文件）先锁死上限，再逐批清零。

## 1. 总体路线图

| 阶段 | 主题 | 预计投入 | 核心收益 |
|---|---|---|---|
| Phase 0 | P0 隐形炸弹清零 | 1–2 天 | 6 个已验证线上 Bug / 安全漏洞 / 假绿灯 |
| Phase 1 | 仓库瘦身与工具链止涨 | 3–5 天 | 100+ 死脚本/垃圾资产、依赖与 CI 门禁统一 |
| Phase 2 | 基础设施与契约收口 | 1–2 周 | DB 约束/索引/分库、统一错误与 Zod、共享 DTO、SQLite Job 队列 |
| Phase 3 | 前后端巨石拆解 | 2–3 周 | 7,888 行教学页 / 6,400 行后台页、手搓路由、`executor.ts`、教学引擎管线化 |
| Phase 4 | AI 编排契约化与仿真解耦 | 2 周 | 100KB Prompt 瘦身、29 个补丁脚本收敛、`virtual-lab` 物理隔离 |

验收口径（每阶段收尾必须全绿）：

```bash
npm run check:quality      # static + prepare + contracts + arch
npm run check:test         # backend 分片覆盖率 + frontend 覆盖率
npm run check:build
```

---

## Phase 0：P0 隐形炸弹清零 ✅

- [x] **0.1 SQLite PRAGMA 静默失效**
  - 抽出 `backend/src/config/sqlite-pragmas.ts`，统一 `$queryRawUnsafe` 执行 WAL / `busy_timeout=30000` / `synchronous=NORMAL` / `auto_vacuum=INCREMENTAL`。
  - 追加修复：连接建立时用 `socket_timeout` 设置 busy_timeout；主库固定单连接确保 PRAGMA 全池生效（`0a065d36b`、`b6c2a6aba`）。
- [x] **0.2 密钥轮换脚本致命 Bug**
  - `migrate-database-secrets.ts` 改用运行时冻结的 `PROVIDER_SECRET_AAD` 与 `user_mcp_configs.servers` 历史 AAD；纳入 `system.provider_secrets`；补轮换集成测试。
- [x] **0.3 `LogRetentionService` dry-run 死循环**
  - `dryRun=true` 直接 `count` 后返回；补 `LOG_RETENTION_DRY_RUN=1` 测试。
- [x] **0.4 模型探测 SSRF TOCTOU + 无上限流缓冲**
  - 改用 `safeHttpStreamRequest()`（IP 钉选、防重定向泄漏）+ `PROBE_MAX_RESPONSE_BYTES`（2MB）。
- [x] **0.5 Docker Nginx 与上传限制对齐**
  - `nginx.docker.conf`：`location /api/materials` 单独 `client_max_body_size 11m`，其余保持 2m；`location /` 补 `Permissions-Policy`。
  - `materials.routes.ts`：multer `fileFilter` 拒绝不支持扩展名/危险 MIME，解析层补 magic-byte 检查。
- [x] **0.6 测试/类型/部署「假绿灯」**
  - `frontend/tsconfig.json` exclude `src/.zcode`。
  - `frontend/vitest.config.ts` 把 `views/learner/**`、`components/**`、`stores/**`、`api/**` 纳入 `coverage.include`，按实测设下限。
  - `docker-start.sh` 用 `openssl rand` / `/dev/urandom` 生成密钥；`docker-compose.yml` 移除多余 `./backend/src:/backend/src:ro`；`SECURITY.md` 与扫描基线对齐。

---

## Phase 1：仓库瘦身与工具链止涨 ✅（少量遗留）

- [x] **1.1 脚本与仓库垃圾清理**
  - `backend/src/scripts/` 133 → 58（第一批 29 个迁出 `src/`，见 `80ffb248e`）。
  - 删除根目录 6 个一次性文件；`prompts/backups/` 已取消 Git 跟踪；`.gitignore` 补防误提交规则。
  - `outputs/`、`scripts/*-audit-results/` 等本地残留保持不入库（本机可随时删）。
- [x] **1.2 工具链与依赖统一**
  - 前后端 `axios ^1.22.0`、`@types/node ^22.20.8` 对齐；删除 `@types/bcrypt`。
  - Playwright 冗余依赖移除，保留根级一份（*决策：不接 CI，仅本地手工跑*）。
  - ESLint 9 Flat Config；清除 37 个失效豁免（后端 19 + 前端 `ANY_FROZEN` 18）；删 `^Mk[A-Z]` 豁免。
  - 后端测试文件纳入 `tsconfig.typecheck.json`，存量 57 项清零，`typecheck:tests` 统一 strictNullChecks 口径。
- [x] **1.3 `check:quality` 收敛**
  - 38 步串行链拆为 `check:static` / `check:quality:prepare` / `check:contracts` / `check:arch`。
  - 只读检查与写库动作分离（quality check 不再偷偷 `migrate` + `seed`）。
- [ ] **1.3 遗留：8 个启动脚本收敛为 2 个标准入口**
  - 现状：`dev` / `dev:win` / `dev:unix` / `dev:nginx` / `dev:lan` 仍并存；`dev:entrypoints:check` 已能守住入口清单。
  - 计划：保留 `npm run dev`（本地）+ `docker-start.sh`（生产），其余归档到 `doc/guides/DEV_SCRIPTS.md` 并标记弃用。

---

## Phase 2：地基统一（第 2–3 周）

### 2.1 数据库模型加固与分库闭环

- [x] **Schema 缺陷一次性修复**（`ef4fb6979`）
  - 15 张表 `updatedAt` 的 `@default(now())` → `@updatedAt`。
  - 游离原生表 `degradation_events` 纳入 `schema.prisma`。
  - `concept_edges` / `goal_scheduling_ledger` 的 NULL 唯一键漏洞（非空哨兵值）。
  - 扫描确认 0 引用后 drop 废弃列（`agent_prompts.model`、`skill_model_configs.fallbackChain`、`agent_lab_configs.apiKey` 等）。
- [x] **索引纠偏**：补齐 `virtual_sessions(updatedAt)`、`user_sessions(expiresAt, revokedAt)`、`login_attempts(createdAt)`、`domain_event_outbox(status, createdAt)`、`domain_event_outbox(scheduledAt)`、`agent_prompts(agentId, status, version)`；削减 `agent_call_logs` / `llm_execution_attempts` 冗余单列索引。
- [~] **遥测分库**：`backend/prisma/telemetry/schema.prisma` + `backend/src/scripts/deploy-telemetry-schema.ts` 已建；待接入 `prisma:migrate:deploy:all`、`database-backup.ts`、`database-vacuum.ts`、`purge-soft-deleted-users.ts` 并补迁移验证。
- [~] **数据留存闭环**：`backend/src/services/ttl-cleanup.service.ts` 已建；待接入调度器并消除 `auditCleanupService` 与 `logRetentionService` 对 `login_attempts` 的重复清理。

### 2.2 后端 API 规范与输入校验收口

- [x] **统一错误体系（核心）**：`backend/src/core/app-error.ts`（`AppError` / `ValidationError` / `AuthError` / `NotFoundError` / `ConflictError` / `UpstreamError` + `toErrorPayload`），`http-app.ts` 全局错误处理改为统一信封 `{ success:false, code, error, details? }`。
- [x] **Zod 中间件**：`backend/src/core/validation.ts` 提供 `validateBody/query/params` + `asyncHandler`；45 个含 `req.body` 的路由全部接入，基线仅剩 `admin/virtual-learners.assisted-shared.ts`（请求级 helper，schema 已在路由层生效）。
  - 批次 1（核心 C 端）：`ai-teaching.routes.ts`、`goal-conversation.ts`、`user-agents.ts`、`user-mcp.ts` ✅
  - 批次 2（高危管理配置）：`admin/model-providers.ts`、`admin/infra-models.ts`、`admin/users.ts`、`admin/plugins.ts` ✅
  - 批次 3（其余管理与仿真路由）✅
- [~] **错误收敛**：全局 `AppError` + `toErrorPayload` 已接管错误信封；`ADMIN_SESSION_REVOKED` 稳定错误码已落地（前端 code 优先、旧文案兜底）。剩余：65 个零散 `Error` 与路由内联 `res.status()` 尚未逐一收敛。
- [x] **静态门禁**：`route-input:check` 棘轮（文件数 + 每文件裸 body 访问数双口径）已接入 `check:arch`。
- [ ] **路由资源收敛**：清理 `bootstrap/routers.ts` 两处重叠 `/api/admin` catch-all；模型配置（5 套）、Prompt/Skill（5 套）规划子资源前缀，旧路径 301/alias 过渡。

### 2.3 轻量前后端共享契约层

- [x] 建 `packages/contracts/`：主入口零运行时依赖（错误码 + 信封 + 认证 DTO 类型），Zod Schema 走 `/schemas` 子路径；以 `file:` 依赖链接进前后端，`typesVersions` 兼容后端 node10 解析。
- [~] 按 4 个核心域分批替换前端 `src/api/` 的手抄 DTO：
  1. `auth` & `error-codes` ✅（`frontend/src/api/auth.ts`、`adminApi.ts`）
  2. `ai-teaching` & `sse-events`（消灭 `sse.ts` 的 `data: any`）
  3. `learning` & `goal-conversation`
  4. `admin` 核心聚合视图

### 2.4 重型后台任务队列化（零外部依赖）

- [x] 建 `background_jobs` 表 + 迁移 + Worker（`jobType`、`dedupeKey`、`payloadJson`、`status`、`attempts`、`nextRunAt`、`lockedUntil`、`heartbeatAt`、`lastError`），乐观抢占 + 租约回收 + 指数退避，已接入调度器生命周期。
- [ ] 首批迁移：路径生成、阶段富化、课后收口（wrapup）、资料解析与向量化。
- [ ] 迁移后统一崩溃恢复与重试退避，精简零散 LeaseGuard 与 `wake-hanging-sessions` 补丁。

---

## Phase 3：前后端巨石拆解

### 3.1 前端

1. [ ] **`V2LearningPage.vue` 7,963 行 → 主壳 < 400 行**
   - composables：`useTeachingSession` / `useClassroomBoard` / `useExtensionChat` / `useTeachingLayout`
   - 子组件：`TeachingHeader` / `MessageStream` / `ClassroomBoardPane` / `CheckpointCard` / `LessonComposer` / `SessionWrapupModal`
   - 合并 10 个 `<style scoped>`；同法处理 `V2LearningPathDetail.vue`（3,875）、`V2GoalConversation.vue`（3,554）。
2. [~] **废手搓管理端路由 + 全局单例**
   - [x] `live.ts`（2,880 行 / 50 个模块级 ref）与 `adminApi.ts`（2,492 行）按域拆分，`live.ts` / `adminApi.ts` 保留薄 barrel，调用方 117+ 处 import 不变；单例 ref 不复制、不改成 Pinia（避免语义漂移）。
     - `api/admin/`：`session` / `platform` / `skills` / `health` / `ops` / `virtualLearners` / `security` + `client` + `index`（5 行 barrel），91 个导出名无缺失。
     - `views/admin/live/`：`core` / `traces` / `overview` / `skills` / `learners` / `virtuals` / `apiConfig` / `orchestration` / `platform` / `loader` + `index`（20 行 barrel），149 个导出名无缺失，37 个共享 ref 均单点定义。
   - [x] `/admin/:page?` → Vue Router 嵌套路由（`<AdminShell>` + `<router-view>`）；已删除 `AdminConsole.vue` 与 scene ↔ `:page` 的 3 个互锁 watch，route 成为 scene 唯一真相源。
     - `router/adminRoutes.ts`：由 `manifest.ts` 派生场景子路由，`/admin/<scene>`、`?view=&id=` 详情深链、`legacyRedirects` 旧别名逐字兼容；未知单段页提示后归一到 overview。
     - 列表滚动记忆迁移到 `AdminShell`（场景 + 非详情 query 记录，详情关闭后恢复）；详情页 URL 本轮不变。
   - [ ] `legacyRedirects.ts` 多跳拍平为单跳（现状 74 条别名均已单跳；`/admin/prompt-workbench → /admin/skill-workbench` 的第二步是场景渲染而非重定向，等嵌套路由落地后一并收敛）。
3. [ ] **B 端三大巨石页**
   - `SessionCockpit.vue`（6,481 行 / 209 computed）按面板与 Tab 拆懒加载子组件，派生计算下沉纯函数。
   - `LearnerDetail.vue`（6,349）、`VirtualProfile.vue`（4,247）按 Tab 拆异步组件。
4. [ ] **横切治理**
   - [x] `src/utils/storage.ts` 统一 `localStorage`/`sessionStorage`：26 个静态键收进 `STORAGE_KEYS`（键值逐字不变），30 个文件 / 273 处裸调用迁移到 `localStorageSafe`/`sessionStorageSafe`；`storage:access:check` 棘轮（零豁免）接入 `check:static`。
   - 删重复 `views/admin/clipboard.ts` ✅（7 个管理页统一到 `utils/clipboard`）
   - [x] 所有 `v-html` / `innerHTML` 过 `DOMPurify`（2026-12-14 全量审计：AI 文本走 `plainMessageHtml`/`renderAiMessageHtml`；SVG 渲染器 `esc()` + 颜色/虚线白名单；hljs 输出自带转义；图标与 `ICONS` 为常量）；`VisualCanvasSandbox.vue` 的 `postMessage` 已校验 `event.source` + `origin === 'null'` 并补回归测试。
   - 样式 4 套 Token 折叠回 `--wf-*`；`check-token-literals.mjs` 改棘轮接 CI；归档 `WenFlow-Design-System/`。
     - **偏离说明（2026-12-14）**：`scripts/check-token-literals.mjs` 文件头明确记录团队决策「2026-12-09 起不再有源码文本扫描型设计守卫」（`ADMIN_VISUAL_LAYER_SPEC §5`：只拦改动、不验证渲染）。因此**不接入 CI**，保留为迁移辅助与基线收缩工具；样式债由渲染层测试与评审兜底。当前基线已漂移（如 `V2LearningPage.vue` 76 → 95），如需继续收口需先用 `tokens:literals:baseline` 重刷，再逐批回落。

### 3.2 后端

1. [~] **分层门禁补盲 + 拆 `executor.ts`（1,463 行）**
   - [x] `executor.ts` 1,463 → 496 行编排骨架：`provider-error-classifier`(260) / `prefix-cache-policy`(182) / `stream-watchdog`(346) / `thinking-retry-policy`(150) / `attempt-telemetry`(354) / `request-body-builder`(133) / `executor-types`(69)；导出名与签名不变，layering `>1500 行文件` 归零。
   - [ ] `gateway/`、`composers/`、`utils/`、`middleware/`、`events/` 纳入 `check-services-layering.mjs`，单文件预算 600–800 行棘轮化（当前只覆盖 services/routes/skills/agents/coordinators/virtual-lab）。
2. [ ] **教学回合引擎管线化**
   - `processStudentMessage`（849 行）与 `commitTeachingTurn`（928 行）拆为阶段函数管线：`InputFence → ContextAssembly → PhaseAndContractDecision → SkillInvocation → PostEvaluation → AtomicCommit → SideEffects(JobEnqueue)`。
   - 清理 `check-llm-call-boundary.ts` 的 2 个业务层直调绕过。
   - `services/` 根目录 53 个扁平文件归入领域子目录，统一 `kebab-case.service.ts`。
3. [ ] **406 个 `no-explicit-any` 豁免清零**
   - 棘轮：改到即清；每周清 1 个高密度目录（`skills/v4-aux-skills`、`stage-enrichment`、`ConceptConsolidatorService`）。
   - `tsconfig.build.json` 分步开严格项：`noImplicitAny: true` → `strict: true`。

---

## Phase 4：AI / Prompt 契约化与仿真解耦

### 4.1 Prompt-as-Schema

- [ ] 每个 Skill 唯一 **TypeScript 契约**（`skill.contract.ts`，Zod 定义 `inputSchema`/`outputSchema`/字段路由），编译期生成血缘与文档快照，消除手工 `manifests/*.yaml`、`orchestration/*.yaml`、`field-lineage.yaml`。
- [ ] `prompts/core/*` 只存纯自然语言教学策略与示例，去掉条件 DSL 与魔法数值耦合。
- [ ] 拆 `teaching-turn.yaml`（103 KB）：对话生成与结构化决策（阶段推进 / 出题 / 白板指令）解耦，走模型原生 `response_format: json_schema` / Tool Calling；移除误报率 87.5%–99.3% 的历史正则后置守卫。
- [ ] 29 个 `prompts:*` 校验脚本压缩到 4 个核心测试：Schema 合约、KV 前缀稳定性、核心 Hash 同步、端到端黄金回放。

### 4.2 仿真实验室物理剥离

- [ ] 核心层两个抽象：`Clock`（默认 `SystemClock`，仿真经 `AsyncLocalStorage` 注入虚拟时钟）、`ExecutionChannel`（通用优先级/配额标签替代 `sourceEntry === 'simulation'`）。
- [ ] 移除 `router.ts` 硬编码 `LEARN_DIALOGUE_SKILLS`，改标准路由策略配置。
- [ ] `backend/src/virtual-lab/`、`coordinators/simulation.*`、`routes/admin/virtual-learners*` 收口至 `backend/src/modules/virtual-lab/`，由 `ENABLE_VIRTUAL_LAB` 单一入口可选挂载。

---

## 5. 防复发铁律（5 条，机器可查优先）

1. **单文件红线**：新写 `.vue` / `.ts` 超 500 行必须先拆职责；不再批准 `--allow-grow`。
2. **新功能必带契约**：新 API 必须在 `packages/contracts` 定义 DTO、路由挂 Zod、用 `AppError` 抛错；禁止新增 `any` 豁免。
3. **不新增裸后台任务**：耗时异步必须入 `background_jobs`，禁止 `void fn().catch(...)`。
4. **实验与生产物理隔离**：一次性脚本/评测一律 `tools/experiments/`，成熟再准入，失败整目录删。
5. **加新机制前先删旧机制**：同一 PR 内标记旧方案删除截止点或直接替换，不允许长期双轨。

---

## 6. 执行状态快照（每次开工前更新）

### 已完成提交

| 提交 | 内容 |
|---|---|
| `396163081` | Phase 0 排雷：SQLite PRAGMA、上传链路、SSRF、密钥轮换 |
| `0a065d36b` / `b6c2a6aba` | SQLite 单连接 / `socket_timeout` busy_timeout |
| `8df72ce66` … `80ffb248e` | Phase 1：依赖、ESLint 9、测试类型检查、quality 拆分、脚本迁出 |
| `ef4fb6979` | Phase 2.1 schema 加固 |
| `6bdea1374` | 管理端运行时配置降噪（并行支线，非本路线图） |
| `d43e8a25c` | Phase 2.2 错误信封 + Zod 中间件（核心 6 文件） |
| `62178242f` | Phase 2.1 遥测库独立迁移 + TTL 清理闭环 |
| `5ea0e583f` | 课堂图谱浮窗 + 重启回合回收（并行支线） |
| `7949b4ae3` | 本路线图落盘 |
| `28d255ed1` | Phase 2.3 共享契约层 + `ADMIN_SESSION_REVOKED` |
| `71bf3a036` | Phase 2.2 44 个路由全量接 Zod + 棘轮门禁 |
| `2ce459c7d` | Phase 2.4 `background_jobs` 表与 Worker |
| `2ca190008` | 剪贴板去重 + 会话吊销错误码 |

### 本轮接手时的未提交工作区（2026-12-14 14:40）

- **Phase 2.2 核心**：`core/app-error.ts`、`core/validation.ts`、`bootstrap/http-app.ts` 错误处理重写、4 个路由接 Zod。
- **Phase 2.1 收尾**：`prisma/telemetry/*`、`scripts/deploy-telemetry-schema.ts`、`services/ttl-cleanup.service.ts`。
- **并行支线（非本路线图）**：课堂图谱浮窗 + 重启回合回收（`teaching-runtime-reclaim.service.ts`、`startup-sequence.ts`、`V2LearningPage.vue`、8 个 `prompts/core/*.yaml`、CHANGELOG）。
- 接手规则：先验证（typecheck + 相关测试）→ 按「路线图 / 支线」拆成独立提交 → 再继续 2.2 剩余路由。

### 当前量化基线（2026-12-14）

| 指标 | 值 |
|---|---|
| 含 `req.body` 但未接 Zod 的路由文件 | 1（helper 文件，路由层已校验） |
| `V2LearningPage.vue` | 7,963 行 |
| `SessionCockpit.vue` | 6,481 行 |
| `adminApi.ts` / `live.ts` | 5 / 20 行（已拆域：`api/admin/*` 9 模块、`views/admin/live/*` 10 模块） |
| `executor.ts` | 496 行（拆出 7 个职责模块） |
| `AdminConsole.vue` | 已删除（嵌套路由 + AdminShell） |
| `teaching-turn.yaml` | 103,432 字节 |
| `prompts:*` 脚本 | 30 个 |
| `backend/src/scripts/*.ts` | 58 个 |
| 后端 lint warning 上限 | 3,515（棘轮） |
| 后端路由测试 | 87 suites / 806 tests 全绿 |

### 验证记录（2026-12-14 收尾）

| 门禁 | 结果 |
|---|---|
| `npm run check:static` | ✅（security scan / prisma validate / migrate verify-clean / 双端 typecheck / tests typecheck / tools / llm calls / 双端 lint / 存储访问棘轮） |
| `npm run check:contracts` | ✅（含重新生成 `PIPELINE_PROMPTS.md` 后 33 篇 in-sync） |
| `npm run check:arch` | ✅（boundaries / telemetry boundary / layering / route-input / entrypoints / preset invariants / doc links） |
| `npm run check:test` | ✅ 后端 941 suites / 9,038 passed（14 skipped）；前端 363 files / 3,205 passed |
| 构建 | ✅ `tsc -p tsconfig.build.json`；`vite build`（45s，仅 chunk 体积提示） |
| HTTP e2e | ✅ 起真实后端（独立 DB 副本 + 全量迁移）跑 `scripts/e2e/http-smoke.mjs`：13 项全过（健康检查 / VALIDATION_ERROR 信封与 details / 401 stable code / 注册-登录-Cookie-me-登出） |

本会话未启动的 Phase 3/4 项（巨石拆解、Prompt-as-Schema、`virtual-lab` 物理剥离）保持原状，量化基线见上表。
