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
- [x] **1.3 遗留：启动脚本收敛为 2 个标准入口**
  - 已删除 `dev:win` / `dev:unix` / `dev:nginx` / `dev:lan` 四个别名，只保留 `npm run dev`（跨平台）+ `docker-start.sh`（生产）。
  - 等价能力保留为参数透传：`npm run dev -- -UseNginx`（本机 Nginx）、`npm run dev -- -Lan [-LanIP <ip>]`（局域网，`start-dev.ps1` 已内置原 `start-lan.ps1` 逻辑）；`start-lan.ps1` 仅留作历史排查存档。
  - `CONTRIBUTING.md` / `DEPLOYMENT.md` / `DEV_SCRIPTS.md` 已同步；`dev:entrypoints:check` 通过。

---

## Phase 2：地基统一（第 2–3 周）

### 2.1 数据库模型加固与分库闭环

- [x] **Schema 缺陷一次性修复**（`ef4fb6979`）
  - 15 张表 `updatedAt` 的 `@default(now())` → `@updatedAt`。
  - 游离原生表 `degradation_events` 纳入 `schema.prisma`。
  - `concept_edges` / `goal_scheduling_ledger` 的 NULL 唯一键漏洞（非空哨兵值）。
  - 扫描确认 0 引用后 drop 废弃列（`agent_prompts.model`、`skill_model_configs.fallbackChain`、`agent_lab_configs.apiKey` 等）。
- [x] **索引纠偏**：补齐 `virtual_sessions(updatedAt)`、`user_sessions(expiresAt, revokedAt)`、`login_attempts(createdAt)`、`domain_event_outbox(status, createdAt)`、`domain_event_outbox(scheduledAt)`、`agent_prompts(agentId, status, version)`；削减 `agent_call_logs` / `llm_execution_attempts` 冗余单列索引。
- [x] **遥测分库**：`backend/prisma/telemetry/schema.prisma` + `backend/src/scripts/deploy-telemetry-schema.ts` 已建；已闭环——`backend/package.json:99` 的 `prisma:migrate:deploy:all` 串联 `telemetry:migrate:deploy`（`deploy-telemetry-schema.ts` 支持 `--validate`），`backend/src/operations/database-backup.ts:196-205` 将主/系统/遥测三库写入同一 manifest，`backend/src/operations/database-vacuum.ts:104-122` 支持 `--db telemetry`，`backend/tools/ops/purge-soft-deleted-users.ts:59,208-211` 按 userId 清理三张遥测表。测试：`backend/src/operations/__tests__/database-backup.test.ts:125-132`、`database-vacuum.test.ts:100-109`、`backend/tools/ops/__tests__/purge-soft-deleted-users.test.ts:141-157`。
- [x] **数据留存闭环**：`backend/src/services/ttl-cleanup.service.ts:55-167` 已覆盖 password_reset_tokens、projection_access_grants、llm_execution_attempts、4 张幂等账本、backend_boot_registry、node_config_changes、prompt_eval_runs；`backend/src/bootstrap/schedulers.ts:43-45` 已接入调度器。`login_attempts` 仅由 `backend/src/services/log-retention.service.ts:31-38` 清理，`backend/src/services/audit-cleanup.service.ts:23` 只清 `admin_audit_logs`，重复清理已消除。测试：`backend/src/services/__tests__/ttl-cleanup.service.test.ts`、`log-retention.service.test.ts`。

### 2.2 后端 API 规范与输入校验收口

- [x] **统一错误体系（核心）**：`backend/src/core/app-error.ts`（`AppError` / `ValidationError` / `AuthError` / `NotFoundError` / `ConflictError` / `UpstreamError` + `toErrorPayload`），`http-app.ts` 全局错误处理改为统一信封 `{ success:false, code, error, details? }`。
- [x] **Zod 中间件**：`backend/src/core/validation.ts` 提供 `validateBody/query/params` + `asyncHandler`；45 个含 `req.body` 的路由全部接入，基线仅剩 `admin/virtual-learners.assisted-shared.ts`（请求级 helper，schema 已在路由层生效）。
  - 批次 1（核心 C 端）：`ai-teaching.routes.ts`、`goal-conversation.ts`、`user-agents.ts`、`user-mcp.ts` ✅
  - 批次 2（高危管理配置）：`admin/model-providers.ts`、`admin/infra-models.ts`、`admin/users.ts`、`admin/plugins.ts` ✅
  - 批次 3（其余管理与仿真路由）✅
- [~] **错误收敛**：全局 `AppError` + `toErrorPayload` 已接管错误信封；`ADMIN_SESSION_REVOKED` 稳定错误码已落地。2026-12-14 已完成 26 个高频路由文件、**263 处**内联非 2xx 响应迁移（801 → 538），并新增 `route-error:check` 棘轮（`backend/route-error-envelope-baseline.json`，73 文件冻结，内联/裸 `throw new Error` 只降不升）。剩余 538 处主要集中在：①测试直接调用 handler 并断言 `res.statusCode` 的状态机分支（改 throw 会断测试契约）；②catch-all 5xx 与动态 status/带顶层额外字段的响应；③其余低频路由文件。后续按目录继续清零，门禁保证不反弹。
- [x] **静态门禁**：`route-input:check` 棘轮（文件数 + 每文件裸 body 访问数双口径）+ `route-error:check`（内联错误响应 / 裸 throw 双口径）已接入 `check:arch`。
- [x] **路由资源收敛**：
  - [x] `bootstrap/routers.ts` 原两处 `/api/admin` catch-all 已收敛为一处：`adminDevtoolsRoutes` 改挂 `/api/admin/devtools`，路由内部路径同步去掉重复前缀，对外 URL 仍为 `/api/admin/devtools/*`；`adminPlatformRoutes` 保留唯一 `/api/admin` 挂载。
  - [x] 模型配置 5 套、Prompt/Skill 5 套已收口到 `/api/admin/models/**` 与 `/api/admin/prompts/**`；旧前缀由 `bootstrap/admin-path-rewrite.ts` 在鉴权前**内部 rewrite**（不返回 301/308，method/body/query 不变），前端调用全部迁到 canonical。兼容层文件头已标注删除条件；app 级测试覆盖 10 条映射与子路径/query。

### 2.3 轻量前后端共享契约层

- [x] 建 `packages/contracts/`：主入口零运行时依赖（错误码 + 信封 + 认证 DTO 类型），Zod Schema 走 `/schemas` 子路径；以 `file:` 依赖链接进前后端，`typesVersions` 兼容后端 node10 解析。
- [x] 按 4 个核心域分批替换前端 `src/api/` 的手抄 DTO：
  1. `auth` & `error-codes` ✅（`frontend/src/api/auth.ts`、`adminApi.ts`）
  2. `ai-teaching` & `sse-events` ✅（`packages/contracts/src/sse.types.d.ts`；`utils/sse.ts` 的 any 清零并移出 `ANY_FROZEN`）
  3. `learning` & `goal-conversation` ✅（`learning.types.d.ts` / `goal-conversation.types.d.ts`，`learning.ts` 删除约 445 行手抄 DTO）
  4. `admin` 核心聚合视图 ✅（`admin.types.d.ts` 21 个类型；health/platform/ops 同名重导出）
  - 已记录的前后端字段差异（未改协议）：`LearningPath.weeks` 后端只回 `milestones`、`adjustmentPolicy.triggerSource` 缺 `skill:profile-learner-model`、`kcStatus` 缺 `kcNodeCount/boundLinkCount`、`generationStatus` 出口字段收窄、Goal `responseTriage` 未声明、若干路径加性字段未入契约。

### 2.4 重型后台任务队列化（零外部依赖）

- [x] 建 `background_jobs` 表 + 迁移 + Worker（`jobType`、`dedupeKey`、`payloadJson`、`status`、`attempts`、`nextRunAt`、`lockedUntil`、`heartbeatAt`、`lastError`），乐观抢占 + 租约回收 + 指数退避，已接入调度器生命周期。
- [~] 首批迁移：路径生成、阶段富化、课后收口（wrapup）、资料解析与向量化。
  - [x] 已迁移 5 个任务：`learning.path.stage-enrichment`（含 retry/append）、`learning.path.stage-design-next`、`material.web-collect`；统一 `enqueueBackgroundJob` + worker handler，追踪上下文以标量落库（`background-job.context.ts`），无内存双路径。
  - [x] 顺带修复既有缺陷：`dispatchAsyncMaterialCollection` 只透传第一个参数，async 模式下 userId/needs 丢失。
  - [ ] Blocked：`learning.path.goal-generation` / `async-generation` 依赖不可序列化的 `hooks.onError/onSuccess`（调用方靠它落 `markActiveGenerationFailed`）且含 `setTimeout` 后围栏复位；需先把 hook 改成 payload 内可序列化的失败指令，再迁。
  - [ ] `teaching.material-supplement` 与教学回合提交强绑定，等下一批。
- [ ] 迁移后统一崩溃恢复与重试退避，精简零散 LeaseGuard 与 `wake-hanging-sessions` 补丁（随剩余任务迁移一起做）。

---

## Phase 3：前后端巨石拆解

### 3.1 前端

1. [~] **`V2LearningPage.vue` 7,963 行 → 主壳 < 400 行**
   - 2026-12-14 第一刀：7,964 → 6,965 行，10 个 `<style scoped>` 合并为 1 个；拆出 `useTeachingSession`(651) / `useClassroomBoard`(159) / `useExtensionChat`(77) / `useTeachingLayout`(199)，以及 `ClosureCard` / `ReadyBanner` / `GapsDrawer` / `MistakesDrawer` / `SupplementPreviewModal` / `VisualZoomModal` 6 个子组件。
   - 剩余未拆区域被 12 个源码契约测试逐字锁定（`v2learning-page.contract` 87 例、`board-walkthrough-1205`、`tutor-column`、`postclass-audit-1211` 等）。要压到 400 行，必须先把这些断言改为「主文件 + 子组件/组合式聚合」的读取方式，单独作为一轮改造，避免边迁边改护栏。
   - 同法待处理：`V2LearningPathDetail.vue`（3,875）、`V2GoalConversation.vue`（3,554）。
2. [~] **废手搓管理端路由 + 全局单例**
   - [x] `live.ts`（2,880 行 / 50 个模块级 ref）与 `adminApi.ts`（2,492 行）按域拆分，`live.ts` / `adminApi.ts` 保留薄 barrel，调用方 117+ 处 import 不变；单例 ref 不复制、不改成 Pinia（避免语义漂移）。
     - `api/admin/`：`session` / `platform` / `skills` / `health` / `ops` / `virtualLearners` / `security` + `client` + `index`（5 行 barrel），91 个导出名无缺失。
     - `views/admin/live/`：`core` / `traces` / `overview` / `skills` / `learners` / `virtuals` / `apiConfig` / `orchestration` / `platform` / `loader` + `index`（20 行 barrel），149 个导出名无缺失，37 个共享 ref 均单点定义。
   - [x] `/admin/:page?` → Vue Router 嵌套路由（`<AdminShell>` + `<router-view>`）；已删除 `AdminConsole.vue` 与 scene ↔ `:page` 的 3 个互锁 watch，route 成为 scene 唯一真相源。
     - `router/adminRoutes.ts`：由 `manifest.ts` 派生场景子路由，`/admin/<scene>`、`legacyRedirects` 旧别名逐字兼容；未知单段页提示后归一到 overview。
     - 列表滚动记忆迁移到 `AdminShell`（场景 + 非详情 query 记录，详情关闭后恢复）。
   - [x] **详情 URL 路径化**（2026-12-14）：`?view=<type>&id=<id>` → 场景下子路径（如 `/admin/people/:id`、`/admin/virtual-learners/sessions/:id`、`/admin/skills/:id`）。路径规则集中在 `admin-shell/detailPaths.ts`；`openSubPage`/`closeSubPage` 成为唯一 URL 构造入口，删掉 `useSubPageUrlSync` 第二写入者；旧 query 深链（含 `?skill=`、`includeTest/stage/tab/from*` 伴随参数）由场景 `beforeEnter` + 全局 `beforeEach` 双兜底重定向。新增 6 条详情路径解析用例（含 `virtual-learners` 旧 catch-all 与 `card-import` 静态段竞争）。
   - [ ] `legacyRedirects.ts` 多跳拍平为单跳（现状 74 条别名均已单跳；`/admin/prompt-workbench → /admin/skill-workbench` 的第二步是场景渲染而非重定向，等嵌套路由落地后一并收敛）。
3. [x] **B 端三大巨石页**（2026-12-14）
   - `SessionCockpit.vue` 6,481 → 2,174 行：`useSessionWorkspace` / `useSessionTimeline` / `useSessionDerivations` / `useSessionComposer` + 6 个子组件（wrapup / logs drawer / sidebar / blackbox / 资料弹层 / raw 弹层）；180 例契约测试未改全绿。遗留：`useSessionWorkspace` 1,871 行，下一轮继续内聚拆分。
   - `LearnerDetail.vue` 6,348 → 1,255 行：8 个组合式 + 5 个 Tab/页头子组件 + `learner-detail.css`；167 例全绿。待复核：页面样式改为模块级全局导入（`.ld-*` 前缀），特异性与原 `scoped` 不完全等价，渲染走查兜底。
   - `VirtualProfile.vue` 4,247 → 1,060 行：8 个组合式 + 9 个子组件 + 5 个纯模块；109 例全绿，模板文案/class token 273/273、175/175 保留。
4. [ ] **横切治理**
   - [x] `src/utils/storage.ts` 统一 `localStorage`/`sessionStorage`：26 个静态键收进 `STORAGE_KEYS`（键值逐字不变），30 个文件 / 273 处裸调用迁移到 `localStorageSafe`/`sessionStorageSafe`；`storage:access:check` 棘轮（零豁免）接入 `check:static`。
   - 删重复 `views/admin/clipboard.ts` ✅（7 个管理页统一到 `utils/clipboard`）
   - [x] 所有 `v-html` / `innerHTML` 过 `DOMPurify`（2026-12-14 全量审计：AI 文本走 `plainMessageHtml`/`renderAiMessageHtml`；SVG 渲染器 `esc()` + 颜色/虚线白名单；hljs 输出自带转义；图标与 `ICONS` 为常量）；`VisualCanvasSandbox.vue` 的 `postMessage` 已校验 `event.source` + `origin === 'null'` 并补回归测试。
   - 样式 4 套 Token 折叠回 `--wf-*`；`check-token-literals.mjs` 改棘轮接 CI；归档 `WenFlow-Design-System/`。
     - **偏离说明（2026-12-14）**：`scripts/check-token-literals.mjs` 文件头明确记录团队决策「2026-12-09 起不再有源码文本扫描型设计守卫」（`ADMIN_VISUAL_LAYER_SPEC §5`：只拦改动、不验证渲染）。因此**不接入 CI**，保留为迁移辅助与基线收缩工具；样式债由渲染层测试与评审兜底。当前基线已漂移（如 `V2LearningPage.vue` 76 → 95），如需继续收口需先用 `tokens:literals:baseline` 重刷，再逐批回落。

### 3.2 后端

1. [x] **分层门禁补盲 + 拆 `executor.ts`（1,463 行）**
   - [x] `executor.ts` 1,463 → 496 行编排骨架：`provider-error-classifier`(260) / `prefix-cache-policy`(182) / `stream-watchdog`(346) / `thinking-retry-policy`(150) / `attempt-telemetry`(354) / `request-body-builder`(133) / `executor-types`(69)；导出名与签名不变，layering `>1500 行文件` 归零。
   - [x] `gateway/`、`composers/`、`utils/`、`middleware/`、`events/` 已纳入 `check-services-layering.mjs`（2026-12-14）：新覆盖目录单文件预算 **600 行**，存量目录维持 1500 行；`SCOPES[].forbid` 声明式反向依赖规则（utils ↛ gateway/routes/services/skills/coordinators，middleware ↛ gateway/skills，events/composers ↛ routes）；冻结表 `backend/layering-budget-baseline.json` 只降不升（`--update` 拒绝新增超限文件或任一行上涨，历史 4 条跨层 import 登记在 `directionExempt`）。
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

- [~] 核心层两个抽象：
  - [x] `ExecutionChannel`（2026-12-14）：`gateway/api-gateway/execution-channel.ts` 派生 `kind/priority/quota`，替代网关 3 处 `sourceEntry === 'simulation'` 策略判断；`sourceEntry` 仅保留身份/遥测语义，限流与缓存行为不变。
  - [ ] `Clock`（默认 `SystemClock`，仿真经 `AsyncLocalStorage` 注入虚拟时钟）。
- [x] 移除 `router.ts` 硬编码 `LEARN_DIALOGUE_SKILLS`，改标准路由策略配置（`backend/src/config/routing-policy.ts` 导出 `USER_MODEL_PREFERRED_SKILLS` / `shouldPreferUserModel`；2026-12-14）。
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
| `d63cdd873` | Phase 3.1.2 详情页 URL 路径化 + 旧 query 兼容 |
| `f5abcaee8` | Phase 3.1.1/3.1.3 四块前端巨石页拆解 |
| `e062f5ffc` | Phase 3.2.1 分层门禁扩围 + Phase 4.2 ExecutionChannel / 路由策略 |
| `db0c93e3e` | Phase 1.3 启动入口收敛 + Phase 2.2 重复 admin 挂载清理 |
| `5f70ae235` | P2.1 遥测库与软删清理边界说明 |
| `caa69439e` | P2.2 模型/Prompt 子资源前缀 + 旧 URL rewrite |
| `18032ccb1` | P2.2 核心/管理端错误信封收敛 + `route-error:check` 棘轮 |
| `3d0bd88e0` | P2.3 SSE/学习/目标/管理端契约下沉 |
| `a76b31135` | P2.4 阶段富化与资料采集迁入持久化队列 |

### 本轮接手时的未提交工作区（2026-12-14 14:40）

- **Phase 2.2 核心**：`core/app-error.ts`、`core/validation.ts`、`bootstrap/http-app.ts` 错误处理重写、4 个路由接 Zod。
- **Phase 2.1 收尾**：`prisma/telemetry/*`、`scripts/deploy-telemetry-schema.ts`、`services/ttl-cleanup.service.ts`。
- **并行支线（非本路线图）**：课堂图谱浮窗 + 重启回合回收（`teaching-runtime-reclaim.service.ts`、`startup-sequence.ts`、`V2LearningPage.vue`、8 个 `prompts/core/*.yaml`、CHANGELOG）。
- 接手规则：先验证（typecheck + 相关测试）→ 按「路线图 / 支线」拆成独立提交 → 再继续 2.2 剩余路由。

### 当前量化基线（2026-12-14）

| 指标 | 值 |
|---|---|
| 含 `req.body` 但未接 Zod 的路由文件 | 1（helper 文件，路由层已校验） |
| `V2LearningPage.vue` | 6,965 行（较基线 −999；组合式 4 个 + 子组件 6 个） |
| `SessionCockpit.vue` | 2,174 行（较基线 −4,307） |
| `LearnerDetail.vue` | 1,255 行（较基线 −5,093） |
| `VirtualProfile.vue` | 1,060 行（较基线 −3,187） |
| `adminApi.ts` / `live.ts` | 5 / 20 行（已拆域：`api/admin/*` 9 模块、`views/admin/live/*` 10 模块） |
| `executor.ts` | 496 行（拆出 7 个职责模块） |
| `AdminConsole.vue` | 已删除（嵌套路由 + AdminShell） |
| `teaching-turn.yaml` | 103,432 字节 |
| `prompts:*` 脚本 | 30 个 |
| `backend/src/scripts/*.ts` | 58 个 |
| 后端 lint warning 上限 | 3,515（棘轮；本轮实测 3,507） |
| 后端路由测试 | 87 suites / 806 tests 全绿 |
| 路由内联非 2xx 响应 | 535 处 / 73 文件（`route-error-envelope-baseline.json` 冻结；起始 801） |
| 共享契约域 | 4 / 4（auth、sse+ai-teaching、learning+goal、admin 聚合） |
| 持久化后台任务 | 5 个已迁移；3 个路径生成任务 blocked（hooks 不可序列化） |

### 验证记录（2026-12-14 第二轮：Phase 3 收尾 + Phase 4.2 起步）

| 门禁 | 结果 |
|---|---|
| `npm run check:static` | ✅（security scan / prisma validate / migrate verify-clean / 双端 typecheck / tests typecheck / tools / llm calls / 双端 lint 0 error / 存储访问棘轮） |
| `npm run check:contracts` | ✅（常量、Prompt、自述、能力消费、门禁目录全部通过） |
| `npm run check:arch` | ✅（boundaries / telemetry boundary / layering 34 例 selftest / route-input / entrypoints / preset invariants / doc links） |
| 后端全量 | ✅ 3 片合计 942 suites、9,058 passed、14 skipped；`coverage-merge PASS` |
| 前端全量 | ✅ 363 files / 3,207 passed；`vue-tsc` 0 error |
| 构建 | ✅ `tsc -p tsconfig.build.json`；`vite build`（1m15s，仅 chunk 体积提示） |
| HTTP e2e | ✅ 独立 DB 副本 + 全量迁移 + 3011 真实后端：`http-smoke.mjs` 13 项全过 |
| 浏览器 e2e | ✅ 5175（代理 3011）实测：`/admin`→overview；`/admin/people?view=user&id=`→`/admin/people/users/:id` 且详情渲染；虚拟画像 `/admin/virtual-learners/:id` 五环与 hero 正常；会话座舱 `/admin/virtual-learners/sessions/:id` 阶段页签/黑盒面板/运行状态正常；返回键回列表；未知页归 overview；侧栏跳转正常。学习者课堂 `/learn/:taskId` 正常出 tutor/lessonbar/composer/伴学抽屉 |
| 本轮修复 | 后台任务测试去掉写死时间（`background-job.test.ts`）；术语单源守卫改指向 `live/overview.ts`；V2 拆出 TS 的 14 处显式 `any` 全部落成真实类型；SessionCockpit 两处 prop 改写改 `defineModel` |

本轮 Phase 3 已完成详情路径化、layering 扩围、四块前端巨石首刀（`V2LearningPage` 6,965 / `SessionCockpit` 2,174 / `LearnerDetail` 1,255 / `VirtualProfile` 1,060）；Phase 4.2 已完成 `ExecutionChannel` 与路由策略配置化。剩余：`V2LearningPage` 源码契约测试聚合改造、`Clock` 抽象、`virtual-lab` 物理剥离、Prompt-as-Schema。本轮改动已提交为 `d63cdd873` / `f5abcaee8` / `e062f5ffc` 三组。

### 验证记录（2026-12-14 第三轮：P2 收口）

| 门禁 | 结果 |
|---|---|
| 后端全量 | ✅ 3 片合计 943 suites、9,107 passed、14 skipped；`coverage-merge PASS`（926 文件合并） |
| 前端全量 | ✅ 363 files / 3,207 passed；`vue-tsc` 0 error |
| `check:static` | ✅ EXIT 0（双端 typecheck / lint 0 error / 存储访问零豁免） |
| `check:contracts` | ✅ EXIT 0 |
| `check:arch` | ✅ EXIT 0（新增 `route-error:check` 棘轮） |
| 构建 | ✅ 后端 `tsc -p tsconfig.build.json`；前端 `vite build` |
| 路由错误门禁 | ✅ 73 文件冻结：内联非 2xx **535 处**（起始 801，−266）、裸 `throw new Error` 13 处，只降不升 |
| HTTP e2e | ✅ 隔离 DB 副本 + 3011 后端：`http-smoke.mjs` 13/13 |
| 浏览器 e2e | ✅ 5176（代理 3011）：系统设置 / 字段流转（6 个阶段 tab）/ Skill 目录（15 行）正常；canonical 与 legacy 6 条管理端 API 全部 200 且 `redirected=false`（providers 4720B、registry 5168B、field-routings/stages 815B 两侧一致） |

P2 状态：2.1 完成；2.2 子资源前缀完成（含旧 URL rewrite）、错误收敛完成 26 个高频文件与棘轮门禁（存量 535 处按门禁继续降）；2.3 四个契约域完成；2.4 已迁移 5 个后台任务，3 个路径生成任务因不可序列化 hooks 标记 blocked。剩余见 2.2/2.4 条目。
