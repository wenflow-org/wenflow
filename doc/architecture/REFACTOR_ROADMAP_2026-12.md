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
  - 2026-12-15：补路由级单测 `skills.model-probe.ssrf.test.ts`（本机/metadata 地址均 400 且不调用 `safeHttpStreamRequest`）。
- [x] **0.5 Docker Nginx 与上传限制对齐**
  - `nginx.docker.conf`：`location /api/materials` 单独 `client_max_body_size 11m`，其余保持 2m；`location /` 补 `Permissions-Policy`。
  - `materials.routes.ts`：multer `fileFilter` 拒绝不支持扩展名/危险 MIME，解析层补 magic-byte 检查。
- [x] **0.6 测试/类型/部署「假绿灯」**
  - `frontend/tsconfig.json` exclude `src/.zcode`。
  - `frontend/vitest.config.ts` 把 `views/learner/**`、`components/**`、`stores/**`、`api/**`、`composables/**` 纳入 `coverage.include`，按实测设下限（2026-12-15 纳入 composables 后实测 65.66/57.96/61.02/68.61，仍过 64/56/60/67）。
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
- [x] **错误收敛**：全局 `AppError` + `toErrorPayload` 已接管错误信封；`ADMIN_SESSION_REVOKED` 稳定错误码已落地。2026-12-14 已完成 38 个路由文件、**348 处**内联非 2xx 响应迁移（801 → 453），并新增 `route-error:check` 棘轮（`backend/route-error-envelope-baseline.json`，62 文件冻结，内联/裸 `throw new Error` 只降不升）。2026-12-15 再清零 6 个文件（announcements 12、memory-review 21、notifications 16、learning-content 16、audit-logs 1、memory-traces 2），基线收缩到 **385 处 / 56 文件**（裸 throw 13 不变）；测试 harness 补 `next` 渲染统一信封。剩余集中在测试直接调用 handler 的状态机分支、catch-all 5xx 与动态 status/带顶层额外字段的响应。
- [x] **静态门禁**：`route-input:check` 已从「文件 import 过 validation 就整文件免检」改为 **handler 级判定**（首次 `req.body` 前必须有 `validateBody/validate/parseInput` 或同语句 `schema.parse/safeParse`，含 9 例自测），基线已收缩为 0 个 handler；同时补齐 11 个漏检写接口与 9 个空壳 schema。`route-error:check`（内联错误响应 / 裸 throw 双口径）一并接入 `check:arch`。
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
  - [x] **后端真实消费（2026-12-14 补齐）**：SSE（`SseEventName`/各事件载荷）、learning（`LearningPath`/`LearningPathDetail`/`GenerationLifecycleDTO`/`Task`/`LearningStats`/replan DTO）、goal-conversation（`GoalConversationEnvelope`，并补 `responseTriage?`）、admin（health-center/platform/learning-content/achievements/notifications/content-review/glossary/token-cost）均已 `import type` 接入；后端字段差异用局部 Wire 别名/`satisfies` 处理，契约只补可选字段。深层未接结构（generate 包装体、schedule/goals CRUD、ops overview 等）已记录。

### 2.4 重型后台任务队列化（零外部依赖）

- [x] 建 `background_jobs` 表 + 迁移 + Worker（`jobType`、`dedupeKey`、`payloadJson`、`status`、`attempts`、`nextRunAt`、`lockedUntil`、`heartbeatAt`、`lastError`），乐观抢占 + 租约回收 + 指数退避，已接入调度器生命周期。
- [x] 首批迁移：路径生成、阶段富化、课后收口（wrapup）、资料解析与向量化（2026-12-15 第十四批补齐 core-recovery/downstream-replan 及 8 个课后跟进 jobType）。
  - [x] 已迁移 8 个 jobType：`learning.path.stage-enrichment`（含 retry/append）、`learning.path.stage-design-next`、`material.web-collect`、`learning.path.goal-generation`、`learning.path.async-generation`、`teaching.material-supplement`；统一 `enqueueBackgroundJob` + worker handler，追踪上下文以标量落库（`background-job.context.ts`），无内存双路径。
  - [x] 顺带修复既有缺陷：`dispatchAsyncMaterialCollection` 只透传第一个参数，async 模式下 userId/needs 丢失。
  - [x] 路径生成 2 类任务迁入队列（2026-12-14）：`learning.path.goal-generation`（goal/rebuild）与 `learning.path.async-generation`。调用方 `onError` 闭包收敛为 payload 内可序列化 `failureAction: { type:'markActiveGenerationFailed', pathId, runId }`；handler 在终态失败时执行该动作并抛 `NonRetryableBackgroundJobError`（worker 跳过退避），goal 链路仅在瞬态错误时重试一次（`maxAttempts=2`），重试前用 `resetGenerationRunFenceForRetry` 解围栏。入队失败保持 fail-open 并就地收敛生成状态。
  - [x] `teaching.material-supplement` 已迁入队列（2026-12-14）：回合提交只 enqueue，采集/回写在 `services/jobs/handlers/teaching-material.jobs.ts`；`maxAttempts=1` 且 handler 内 warn 后正常返回，保持 fail-open；dedupeKey 用 sessionId + requestedAt。
- [x] 队列收尾（2026-12-15）：worker 支持 `includeJobTypes` / `excludeJobTypes`，拆成主泳道 + 课后跟进泳道（LLM 长任务不占路径生成队头）。新增迁移：
  - `learning.path.core-recovery`（过期 core run 的自动 replacement，输入快照随 payload 落库）
  - `learning.path.downstream-replan`（多阶段重排；handler 保留原有 heartbeat/fence/失败落库）
  - 课后跟进泳道 `retention-probe.schedule` / `virtual-lab.story-chapter` / `learner-snapshot.task-completed` / `dashboard-guidance.refresh` / `profile-state-review.refresh` / `profile-concept-consolidate.observe` / `lesson-prep.next-lesson`（handler 在 `services/jobs/handlers/learner-followup.jobs.ts`，全部 fail-open）
  - `virtual-lab.admin-generate-story`（handler 因依赖路由模块私有的 `generateStoryForProfile`，在 `virtual-learners.story-drafts.ts` 内注册；执行期重读画像，入队失败回写 failed）
  - 剩余进程内 `runBackgroundTask` 仅启动预热（`bootstrap/schedulers.ts` 5 处）、维护定时器（日志保留/审计/TTL）与管理端日志 triage：都是进程内缓存或幂等清理，沿用定时器更简单，**有意不迁移**。
- [x] LeaseGuard / `wake-hanging-sessions` 复核结论（不精简）：`TeachingOperationLeaseGuard` 与 `FinalizationLeaseGuard` fencing 的是同步教学回合 / 收束请求的 `teaching_sessions.operationId`（2–3 分钟租约，防长 LLM 回合被抢占），与 `background_jobs` 行租约是两套东西；`wake-hanging-sessions.ts` 保留为 dry-run 优先的手动运维工具，自动恢复已覆盖启动孤儿回收、空闲超时收束、失败收束重试。

---

## Phase 3：前后端巨石拆解

### 3.1 前端

1. [x] **`V2LearningPage.vue` 7,963 行 → 303 行（script 128）**
   - 2026-12-14 第一刀：7,964 → 6,965 行，10 个 `<style scoped>` 合并为 1 个；拆出 `useTeachingSession`(651) / `useClassroomBoard`(159) / `useExtensionChat`(77) / `useTeachingLayout`(199)，以及 `ClosureCard` / `ReadyBanner` / `GapsDrawer` / `MistakesDrawer` / `SupplementPreviewModal` / `VisualZoomModal` 6 个子组件。
   - 2026-12-15 第二刀：6,965 → 622 行；script 2,343 → 132 行，拆出 `learningPageRuntime`(360，唯一可变状态容器 + `links` 后绑定) 与 8 个域模块（frame/stage/session/resume/turn/settlement/lifecycle，均 <800 行），模块间仅 `import type`、运行时零边；13 个源码契约测试改为 `learningPageSource` 聚合读取，断言未改。
   - 2026-12-15 第三刀：622 → **303 行**（template 173 + script 128）；`.tutor` 整段（386 行）抽成 `LearningTutorStage.vue`（587 行，131 props / 56 emits，DOM 结构逐字保留），`scrollEl` 改用 `registerScrollEl` 函数 ref 回写父级布局 ref；`learningPageSource` 额外内联该组件模板，全部 3,208 前端测试通过、断言零修改。
   - 同法已处理（2026-12-14）：`V2LearningPathDetail.vue` 3,875 → 393 行（6 子组件 + 8 composable + 独立 CSS，102 例通过）；`V2GoalConversation.vue` 3,554 → 381 行（3 子组件 + 12 composable + 独立 CSS，93 例通过）。两页契约测试均改为 bundle 聚合读取，未删断言。
2. [x] **废手搓管理端路由 + 全局单例**
   - [x] `live.ts`（2,880 行 / 50 个模块级 ref）与 `adminApi.ts`（2,492 行）按域拆分，`live.ts` / `adminApi.ts` 保留薄 barrel，调用方 117+ 处 import 不变；单例 ref 不复制、不改成 Pinia（避免语义漂移）。
     - `api/admin/`：`session` / `platform` / `skills` / `health` / `ops` / `virtualLearners` / `security` + `client` + `index`（5 行 barrel），91 个导出名无缺失。
     - `views/admin/live/`：`core` / `traces` / `overview` / `skills` / `learners` / `virtuals` / `apiConfig` / `orchestration` / `platform` / `loader` + `index`（20 行 barrel），149 个导出名无缺失，37 个共享 ref 均单点定义。
   - [x] `/admin/:page?` → Vue Router 嵌套路由（`<AdminShell>` + `<router-view>`）；已删除 `AdminConsole.vue` 与 scene ↔ `:page` 的 3 个互锁 watch，route 成为 scene 唯一真相源。
     - `router/adminRoutes.ts`：由 `manifest.ts` 派生场景子路由，`/admin/<scene>`、`legacyRedirects` 旧别名逐字兼容；未知单段页提示后归一到 overview。
     - 列表滚动记忆迁移到 `AdminShell`（场景 + 非详情 query 记录，详情关闭后恢复）。
   - [x] **详情 URL 路径化**（2026-12-14）：`?view=<type>&id=<id>` → 场景下子路径（如 `/admin/people/:id`、`/admin/virtual-learners/sessions/:id`、`/admin/skills/:id`）。路径规则集中在 `admin-shell/detailPaths.ts`；`openSubPage`/`closeSubPage` 成为唯一 URL 构造入口，删掉 `useSubPageUrlSync` 第二写入者；旧 query 深链（含 `?skill=`、`includeTest/stage/tab/from*` 伴随参数）由场景 `beforeEnter` + 全局 `beforeEach` 双兜底重定向。新增 6 条详情路径解析用例（含 `virtual-learners` 旧 catch-all 与 `card-import` 静态段竞争）。
   - [x] `legacyRedirects.ts` 跳数核对（2026-12-15）：74 条别名均已单跳；`/admin/prompt-workbench` 命中 `/admin/:page?` 的场景渲染（`prompt-workbench` 是合法 scene 值），不存在第二跳重定向，无需再拍平。
3. [x] **B 端三大巨石页**（2026-12-14）
   - `SessionCockpit.vue` 6,481 → 2,174 行：`useSessionWorkspace` / `useSessionTimeline` / `useSessionDerivations` / `useSessionComposer` + 6 个子组件（wrapup / logs drawer / sidebar / blackbox / 资料弹层 / raw 弹层）；180 例契约测试未改全绿。2026-12-15：`useSessionWorkspace` 1,871 → 439 行（9 个域模块，返回 239 键 missing/extra 均 0，269 测试全绿）。
   - `LearnerDetail.vue` 6,348 → 1,255 行：8 个组合式 + 5 个 Tab/页头子组件 + `learner-detail.css`；167 例全绿。待复核：页面样式改为模块级全局导入（`.ld-*` 前缀），特异性与原 `scoped` 不完全等价，渲染走查兜底。
   - `VirtualProfile.vue` 4,247 → 1,060 行：8 个组合式 + 9 个子组件 + 5 个纯模块；109 例全绿，模板文案/class token 273/273、175/175 保留。
4. [x] **横切治理**
   - [x] `src/utils/storage.ts` 统一 `localStorage`/`sessionStorage`：26 个静态键收进 `STORAGE_KEYS`（键值逐字不变），30 个文件 / 273 处裸调用迁移到 `localStorageSafe`/`sessionStorageSafe`；`storage:access:check` 棘轮（零豁免）接入 `check:static`。
   - 删重复 `views/admin/clipboard.ts` ✅（7 个管理页统一到 `utils/clipboard`）
   - [x] `v-html` / `innerHTML` 风险已逐点评审（**未全量过 DOMPurify**，2026-12-14 外部复核修正）：AI 文本走 `plainMessageHtml`/`renderAiMessageHtml`；SVG 渲染器 `esc()` + 颜色/虚线白名单；hljs 输出自带转义；图标与 `ICONS` 为常量；`TeachingFigure.vue`、`V2LearningPage` 的 `decorateCodeBlocks`、`FieldRoutingTable.vue`、`protocol-tab.vue`、`trial-tab.vue` 依赖内部转义/白名单而非 DOMPurify（风险已评审，非「全过 DOMPurify」）。`VisualCanvasSandbox.vue` 的 `postMessage` 已校验 `event.source` + `origin === 'null'` 并补回归测试。
   - 样式 4 套 Token 折叠回 `--wf-*`；`check-token-literals.mjs` 改棘轮接 CI；归档 `WenFlow-Design-System/`。
     - **偏离说明（2026-12-14）**：`scripts/check-token-literals.mjs` 文件头明确记录团队决策「2026-12-09 起不再有源码文本扫描型设计守卫」（`ADMIN_VISUAL_LAYER_SPEC §5`：只拦改动、不验证渲染）。因此**不接入 CI**，保留为迁移辅助与基线收缩工具；样式债由渲染层测试与评审兜底。当前基线已漂移（如 `V2LearningPage.vue` 76 → 95），如需继续收口需先用 `tokens:literals:baseline` 重刷，再逐批回落。

### 3.2 后端

1. [x] **分层门禁补盲 + 拆 `executor.ts`（1,463 行）**
   - [x] `executor.ts` 1,463 → 496 行编排骨架：`provider-error-classifier`(260) / `prefix-cache-policy`(182) / `stream-watchdog`(346) / `thinking-retry-policy`(150) / `attempt-telemetry`(354) / `request-body-builder`(133) / `executor-types`(69)；导出名与签名不变，layering `>1500 行文件` 归零。
   - [x] `gateway/`、`composers/`、`utils/`、`middleware/`、`events/` 已纳入 `check-services-layering.mjs`（2026-12-14）：新覆盖目录单文件预算 **600 行**，存量目录维持 1500 行；`SCOPES[].forbid` 声明式反向依赖规则（utils ↛ gateway/routes/services/skills/coordinators，middleware ↛ gateway/skills，events/composers ↛ routes，gateway ↛ routes/coordinators/virtual-lab/middleware/events）；冻结表 `backend/layering-budget-baseline.json` 只降不升（`--update` 拒绝新增超限文件或任一行上涨，历史 4 条跨层 import 登记在 `directionExempt`）。gateway→services/agents/skills 因密钥/超时/清单读取仍在，未纳入 forbid。
2. [x] **教学回合引擎管线化（2026-12-14）**
   - `teaching-turn-engine.ts` 1,013 → 152 行、`teaching-turn-engine.commit.ts` 1,053 → 68 行；`processStudentMessage` 847 → 120、`commitTeachingTurn` 912 → 53。按阶段拆出 context/invocation/evaluation/progress/commit-state/commit-checkpoint/commit-result/commit-effects 8 个模块，最大 560 行；行为/事务/日志/返回值不变，ai-teaching 145 suites / 1,499 tests 全绿。
   - [-] `check-llm-call-boundary.ts` 仍有 2 个业务层直调（`teaching-checkpoint.ts`、`subtask-material-completeness.ts`），改走 `callPrompt` 需新增 agent/prompt manifest，明确不做。
   - [x] `services/` 根目录 54 个扁平文件已归入领域子目录（2026-12-15）：`git mv` 保留历史，新增 `agents/` `plugins/` `security/` `platform/` `db/`，5 个 camelCase 文件改 kebab-case，379 个文件 import 同步；根目录 0 个 .ts，tsc/layering/boundaries/services 546 套件全绿。
3. [x] **406 个 `no-explicit-any` 豁免清零**（2026-12-15 已清零：`eslint-any-frozen.json` 0 条；生产 + 测试 415 文件清理，移除测试 glob warn 豁免与 157 个内联 disable）
   - 棘轮：改到即清；每周清 1 个高密度目录（`skills/v4-aux-skills`、`stage-enrichment`、`ConceptConsolidatorService`）。
   - `tsconfig.build.json` 已开启 `strict: true`（2026-12-15：先清零 35 个文件 187 项隐式 any，再清零 14 个文件 60 项其余 strict 子项；`typecheck:backend` / `typecheck:tests` / `check:build` 全绿）。

---

## Phase 4：AI / Prompt 契约化与仿真解耦

### 4.1 Prompt-as-Schema（用户明确由外部负责，仅验证；以下显式不做）

- [-] 每个 Skill 唯一 **TypeScript 契约**（`skill.contract.ts`，Zod 定义 `inputSchema`/`outputSchema`/字段路由），编译期生成血缘与文档快照，消除手工 `manifests/*.yaml`、`orchestration/*.yaml`、`field-lineage.yaml`。
- [-] `prompts/core/*` 只存纯自然语言教学策略与示例，去掉条件 DSL 与魔法数值耦合。
- [-] 拆 `teaching-turn.yaml`（103 KB）：对话生成与结构化决策（阶段推进 / 出题 / 白板指令）解耦，走模型原生 `response_format: json_schema` / Tool Calling；移除误报率 87.5%–99.3% 的历史正则后置守卫。
- [-] 29 个 `prompts:*` 校验脚本压缩到 4 个核心测试：Schema 合约、KV 前缀稳定性、核心 Hash 同步、端到端黄金回放。

### 4.2 仿真实验室物理剥离

- [x] 核心层两个抽象：
  - [x] `ExecutionChannel`（2026-12-14）：`gateway/api-gateway/execution-channel.ts` 派生 `kind/priority/quota`，替代网关 3 处 `sourceEntry === 'simulation'` 策略判断；`sourceEntry` 仅保留身份/遥测语义，限流与缓存行为不变。
  - [x] `Clock`（2026-12-14）：新增 `core/clock.ts`（`Clock`/`SystemClock`/AsyncLocalStorage 注入/`now()`），27 个生产文件从 `simulatedNowOr()` 迁到 `now()`；`simulation-clock-context.ts` 保留兼容导出（模拟钟固定时钟委派），无注入时等价真墙钟，返回拷贝避免污染。
- [x] 移除 `router.ts` 硬编码 `LEARN_DIALOGUE_SKILLS`，改标准路由策略配置（`backend/src/config/routing-policy.ts` 导出 `USER_MODEL_PREFERRED_SKILLS` / `shouldPreferUserModel`；2026-12-14）。
- [x] 物理收口至 `backend/src/modules/virtual-lab/`：2026-12-15 已将 13 个 `routes/admin/virtual-learners*` 与 20 个 `coordinators/simulation*` `git mv` 到 `modules/virtual-lab/{routes,coordinators}`；随后将 `services/virtual-lab/**`（54 文件，含 25 个测试）`git mv` 到 `modules/virtual-lab/services`，更新全部 import / jest.mock / 路径锚点 / 基线 / 门禁扫描范围（route-error、route-input、route-db-boundary、telemetry-boundary、layering、eslint 边界）；`ENABLE_VIRTUAL_LAB` 惰性入口保持。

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

### 当前量化基线（2026-12-15）

| 指标 | 值 |
|---|---|
| 含 `req.body` 但未接 Zod 的路由文件 | 1（helper 文件，路由层已校验） |
| `V2LearningPage.vue` | 303 行（script 128；较基线 −7,660；`LearningTutorStage.vue` 587） |
| `useSessionWorkspace.ts` | 439 行（9 个域模块） |
| `SessionCockpit.vue` | 2,174 行（较基线 −4,307） |
| `LearnerDetail.vue` | 1,255 行（较基线 −5,093） |
| `VirtualProfile.vue` | 1,060 行（较基线 −3,187） |
| `adminApi.ts` / `live.ts` | 5 / 20 行（已拆域：`api/admin/*` 9 模块、`views/admin/live/*` 10 模块） |
| `executor.ts` | 496 行（拆出 7 个职责模块） |
| `AdminConsole.vue` | 已删除（嵌套路由 + AdminShell） |
| `teaching-turn.yaml` | 35,190 字节（2026-12-15 外部重写为结构化规则） |
| `prompts:*` 脚本 | 30 个 |
| `backend/src/scripts/*.ts` | 58 个 |
| 后端 lint warning 上限 | 3,515（棘轮；2026-12-15 实测 3,499） |
| 后端路由测试 | 87 suites / 806 tests 全绿 |
| 路由内联非 2xx 响应 | 385 处 / 56 文件（`route-error-envelope-baseline.json` 冻结；起始 801；裸 throw 13） |
| 共享契约域 | 4 / 4（auth、sse+ai-teaching、learning+goal、admin 聚合） |
| 持久化后台任务 | 8 个已迁移（含 goal/async 路径生成与 teaching.material-supplement；failureAction 可序列化） |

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

### 验证记录（2026-12-14 第四轮：路径生成迁入 durable 队列）

| 门禁 | 结果 |
|---|---|
| 后端全量 | ✅ 3 片合计 944 suites、9,119 passed、14 skipped；`coverage-merge PASS` |
| `typecheck` | ✅ `tsc -p tsconfig.typecheck.json` |
| `layering:check` / `boundaries:check` / `route-error:check` | ✅ 全绿（无新增反向依赖；535 处内联错误基线不变） |
| 新增测试 | handler 重试/终态 9 例、worker `maxAttempts`/`NonRetryable` 2 例、coordinator 入队契约 8 例、闸门 4 例、围栏复位 2 例 |
| 本轮修复 | 队列插入 import 使 `schedulers.ts` 行号 +1 → 同步 `learner.definition.ts` 执行体指针（147 / 149-150） |

### 验证记录（2026-12-14 第五轮：外部审计回归修复）

| 项 | 处理 |
|---|---|
| Docker migrate 必挂 | ✅ 遥测迁移改纯 JS `scripts/deploy-telemetry-schema.js`（runtime 镜像无 ts-node/src），Dockerfile COPY；新增 Docker 迁移链契约测试 |
| `secrets:audit/migrate` 编译崩溃 | ✅ 移除已删列 `agent_lab_configs.apiKey`；`--mode=mcp` 支持旧密文轮换；新增脚本类型检查门禁 `typecheck:scripts` |
| 队列 P0 | ✅ 心跳 `.catch()`（不再 unhandledRejection 退进程）；租约回收按 `attempts >= maxAttempts` 落 failed（毒丸不再无限重跑）；`stop()` 在批次循环内生效 |
| 围栏过宽 | ✅ `status: { not:'processing' }` → 仅 `status:'failed'`，不会把 succeeded/cancelled 倒回 processing |
| 管理端同场景点击 | ✅ 详情页点侧栏回到场景根（此前只清 subPage、URL 留在 `:id`） |
| 审计规则失效 | ✅ 10 条 ACTION_RULES 对齐 canonical `/models/**`、`/prompts/**`；新增 3 条回归断言 |
| 遥测库路径裂脑 | ✅ 运行时/迁移/备份/Vacuum 统一按 `backend/prisma` 解析相对 URL；保留 `?mode=ro` 等 query 参数 |
| 上传/Nginx | ✅ 移除 `.html/.htm` 放行；两套 nginx 的 `/api` 改 `^~`，防静态正则截胡 |
| 全局样式泄漏 | ✅ 删除 `learner-detail.css` 残留 `</style>`；`.mk-row__sub` 收进 `.ld` 作用域 |
| 5xx 泄露 | ✅ `toErrorPayload` 生产态 5xx 同时隐藏 `details` |
| 运维小项 | ✅ `background_jobs` 进 TTL（终态保留 30 天）；`docker-start.sh` 非交互不再 `read` 挂起 |
| 幂等键锁死 | ✅ `dedupeKey` 命中 failed 行时原位复活（attempts 归零、清错误）；`stage-design-next` 终态失败后可再设计 |

| 验证门禁 | 结果 |
|---|---|
| `check:static` | ✅ EXIT 0（新增 `typecheck:backend:scripts`；lint 0 error） |
| `check:arch` | ✅ EXIT 0 |
| 后端全量 | ✅ 945 suites / 9,127 passed / 14 skipped；`coverage-merge PASS` |
| 前端全量 | ✅ 363 files 全绿；`vue-tsc` 0 error |
| 构建 | ✅ `tsc -p tsconfig.build.json` |
| 冒烟 | ✅ `secrets:audit` 正常输出（未再编译崩溃）；`--mode=mcp` 可扫描；遥测迁移 JS 对临时 SQLite 成功 deploy |

**明确暂缓（结构性问题，不是本轮回归）**：`route-input:check` 仍按文件跳过校验（需改为按 handler 判定）；`vitest` 覆盖率仍排除 `src/composables/**`；contracts 后端仅 `auth.ts` 消费；`gateway` layering 仍只控行数不控反向依赖；V2 页仍有 6,965 行、SessionCockpit 拆出 1,871 行 composable。以上已回到路线图对应条目，不与本轮止血混在一起。

P2 状态：2.1 完成；2.2 子资源前缀完成（含旧 URL rewrite）、错误收敛完成 26 个高频文件与棘轮门禁（存量 535 处按门禁继续降）；2.3 四个契约域完成（后端消费待补）；2.4 已迁移 8 个后台任务（3 个路径生成任务的 hooks 已收敛为可序列化 failureAction）。剩余见 2.2/2.4 条目。

### 验证记录（2026-12-15 第六轮：剩余改造收口 + 外部 Prompt 迁移验收）

| 项 | 结果 |
|---|---|
| `check:static` | ✅ EXIT 0（含 `typecheck:backend:scripts`、lint 0 error / 3499 warnings ≤ 3515） |
| `check:arch` | ✅ EXIT 0（锚点刷新后 W5 漂移 0；W5b 32→30） |
| `check:contracts` | ✅ EXIT 0 |
| 后端全量 | ✅ 949 suites / 9,167 passed / 14 skipped（3 分片）；`coverage-merge PASS`（71.31/59.21/68.32/72.94，阈值 45/33/43/45） |
| 前端全量 | ✅ 363 files / 3,208 tests 全绿（`vue-tsc` 0 error） |
| 构建 | ✅ `check:build` EXIT 0（backend tsc + frontend vite） |
| 真机 e2e | ✅ `teaching-longcourse-e2e` EXIT 0：goal 3 轮生成路径 → 路径 ready（3 任务）→ 第一课 6 回合 + `/end` 收束 + 同 key 重放同 revision → 第二课 3 回合；`session_events` / `prompt_call_logs` / `llm_execution_attempts` 均按 sessionId 归因，events API 时间线与 cursor 正常 |

**外部 Prompt 迁移（结构化条件规则）验收**：`prompts:check` / `prompts:core:check` / `prompts:runtime-contract:check` 全绿；规则以 `{when, scope?, text}` 声明并由 loader 编译为 `〔when:…; scope:…〕` 标记。同步适配两处过期断言：`checkpoint-verdict-feedback-opening`（改为读取结构化规则并比对编译产物）与 `bubble-typography-1205`（按新措辞校验允许/禁用清单，仍锁排版纪律）。**未修改任何 prompt 内容**。

**遗留**：`route-error` 基线 385/13；`check-llm-call-boundary` 2 个直调维持 allowlist（裁判子调用）；`vitest composables` 盲区、`services/` 归域、V2 `<400`、ConceptConsolidator/stage-enrichment/v4-aux-skills 类型收敛均已完成。

本轮提交：`846d76cb9`（439 files，+28555/−21751），已推送 `origin develop`。

### 验证记录（2026-12-15 第二批：services 归域 / V2 模板拆分 / 覆盖率盲区 / SSRF 路由测试）

| 项 | 结果 |
|---|---|
| `services/` 归域 | ✅ 54 个根文件 `git mv` 到领域目录（新增 agents/plugins/security/platform/db），5 个改 kebab-case，379 文件 import 同步，根目录 0 个 .ts |
| `V2LearningPage.vue` | ✅ 622 → 303 行（`LearningTutorStage.vue` 587 行，131 props/56 emits，`scrollEl` 走 register 回调） |
| `vitest` composables 覆盖 | ✅ `src/composables/**` 纳入 include，实测 65.66/57.96/61.02/68.61（阈值 64/56/60/67） |
| SSRF 路由级单测 | ✅ `skills.model-probe.ssrf.test.ts`：本机/metadata 均 400 且不调用 `safeHttpStreamRequest` |
| `check:static` / `check:arch` / `check:contracts` | ✅ 全部 EXIT 0（含 capability-consumer 路径同步） |
| 后端全量 | ✅ 950 suites / 9,169 passed / 14 skipped（3 分片）；`coverage-merge PASS`（71.33/59.21/68.32/72.96） |
| 前端全量 | ✅ 363 files / 3,208 tests；coverage thresholds 通过 |
| 构建 | ✅ `check:build` EXIT 0 |
| 真机 e2e（第二批） | ✅ `teaching-longcourse-e2e` EXIT 0：25 条断言全 PASS；goal 3 轮 → path ready → 第一课 6 回合收束/重放 → 第二课 3 回合；`REPORT.md` 结论 PASS |

### 验证记录（2026-12-15 第三批：错误信封收敛 / any 类型收敛）

| 项 | 结果 |
|---|---|
| 路由错误信封 | ✅ 453 → **385**（56 文件冻结，裸 throw 13 不变）；清零 announcements / memory-review / notifications / learning-content / audit-logs / memory-traces 6 个文件，测试 harness 补 `next` 渲染统一信封 |
| `no-explicit-any` | ✅ 冻结 355 → **352**；`ConceptConsolidatorService.ts`(56) + 同名测试(40)、`stage-enrichment.ts`(43) 显式 any 清零；仅剩 `v4-aux-skills/index.ts`(62) 专项 |
| `check:static` / `check:arch` / `check:contracts` | ✅ 全部 EXIT 0（lint 0 error / 3,499 warnings ≤ 3,515） |
| 后端全量 | ✅ 950 suites / 9,169 passed / 14 skipped（3 分片）；`coverage-merge PASS`（71.36/59.24/68.32/72.99） |
| 构建 | ✅ `check:build` EXIT 0 |
| 真机 e2e（第三批） | ✅ `teaching-longcourse-e2e` EXIT 0（0 条 FAIL；报告 `outputs/e2e-longcourse-20261215-101302`） |

### 验证记录（2026-12-15 第四批：v4-aux-skills 类型收敛）

| 项 | 结果 |
|---|---|
| `v4-aux-skills/index.ts` | ✅ 显式 any 62 → 0；`runAux<TDomain, TOutput>` 泛型化，复用 TeachingOpening / ReplanAttribution / LearnerStateReviewDiagnosis / ConceptConsolidationAudit 等既有类型；无新增 ignore/disable |
| `no-explicit-any` 冻结 | ✅ 352 → **351**（仅移除该文件条目） |
| `check:static` / `check:arch` / `check:contracts` | ✅ 全部 EXIT 0 |
| 后端全量 | ✅ 950 suites / 9,169 passed / 14 skipped；`coverage-merge PASS`（71.34/59.24/68.31/72.97） |
| 构建 | ✅ `check:build` EXIT 0 |
| 真机 e2e（第四批） | ✅ `teaching-longcourse-e2e` EXIT 0（0 条 FAIL；报告 `outputs/e2e-longcourse-20261215-110113`） |


### 验证记录（2026-12-15 第五批：死脚本清理 + CI 修复）

| 项 | 结果 |
|---|---|
| 死脚本清理 | ✅ 删除 18 个零引用脚本（`audit-*` / `judge-*` / `probe-*` / campaign 系列等），`git grep` 无引用残留 |
| 遥测迁移入库 | ✅ `.gitignore` 放行 `backend/prisma/telemetry/migrations/**`；`20261214140000_telemetry_baseline/migration.sql` 已入库；`prisma:migrate:verify-clean` PASS（26/7/1） |
| CI 契约依赖 | ✅ `quality-check.yml` 各后端 job 增加 `packages/contracts` 的 `npm ci` 并缓存其 lock，修复 CI 上 `Cannot find module 'zod'`（后端测试分片 / fresh deploy 启动失败） |
| `check:static` / `check:arch` | ✅ 全部 EXIT 0（lint 0 error / 3,499 warnings；死链 0） |
| 远端 CI | ✅ 提交 `bd6a1e61f` + `b8d424b77`：Quality / Fresh deploy / Backend shards 1–3 / Integration / Frontend / Coverage merge / Build 共 9 个 job 全绿 |


### 验证记录（2026-12-15 第六批：显式 any 收敛 + noImplicitAny 开启）

| 项 | 结果 |
|---|---|
| 显式 any 清零 | ✅ `prompt-ops/simulated-eval-engine.ts`（61）与 `modules/virtual-lab/platform-user-adapter.ts`（61）清零；`eslint-any-frozen.json` 351 → **349** |
| 严格模式 | ✅ `tsconfig.build.json` 开启 `strict: true`：先清零 35 个文件 187 项 `noImplicitAny`，再清零 14 个文件 60 项其余 strict 子项（virtual-learners 路由 / v4-aux-skills / coordinators / learning）；`typecheck:backend` / `typecheck:tests` 通过 |
| 未改行为验证 | ✅ 后端全量 950 suites / 9,169 passed / 4 skipped；`blackbox-runner.test.ts` 89 passed；相关 eslint 0 errors |
| 死脚本清理 | ✅ 追加删除 3 个零引用脚本（`content-correctness-review.ts` / `publish-core-api.cjs` / `versioned-probe.ts`），累计 21 个；`legacyRedirects` 核对项已在清单标记完成 |
| `check:static` / `check:arch` | ✅ 全部 EXIT 0（lint 0 error / 3,492 warnings ≤ 3,515；死链 0） |

- 第六批提交 `a16ac80f8` 的远端 CI 9 个 job 全绿；随后再提交 `strict: true` 收尾。


### 验证记录（2026-12-15 第七批：virtual-lab 物理收口 + 棘轮清理）

| 项 | 结果 |
|---|---|
| virtual-lab 迁移 | ✅ 33 个实现文件 `git mv`（13 路由 → `modules/virtual-lab/routes`，20 协调器 → `modules/virtual-lab/coordinators`）；全部 import/jest.mock/路径锚点同步；门禁扫描扩至 `modules/virtual-lab/routes/**`；`route-error-envelope-baseline.json` 迁移路径映射，`eslint-any-frozen.json` 迁移 9 个条目路径 |
| 路由错误信封 | ✅ 385 → **355**（54 文件 / 裸 throw 13）：`admin/api-config.ts` 15 → 0、`admin/field-routings.ts` 15 → 0；测试 harness 补 `next` 渲染 |
| 显式 any 收敛 | ✅ `skills/path-planning/index.ts`（39）与 `services/ai-teaching/teaching-checkpoint.ts`（38）清零；冻结 349 → **347** |
| `check:static` / `check:arch` / `check:contracts` | ✅ 全部 EXIT 0 |
| 门禁 | ✅ boundaries 0 豁免、route-input 0 违规、route-error 355/13、telemetry 0、layering 通过 |
| 后端全量 | ✅ 950 suites / 9,169 passed / 4 skipped；coverage-merge PASS（71.34/59.23/68.32/72.97） |
| 前端全量 | ✅ 363 files / 3,208 tests 全绿 |
| 构建 | ✅ `check:build` EXIT 0 |


### 验证记录（2026-12-15 第八批：virtual-lab 服务收口 + 错误信封/any 续降）

| 项 | 结果 |
|---|---|
| virtual-lab services | ✅ `services/virtual-lab/**` 54 个文件（29 实现 + 25 测试）`git mv` 至 `modules/virtual-lab/services`；全部引用/路径锚点/文档同步；`check-telemetry-db-boundary` 与 `check-services-layering` 扫描范围扩至新目录并保留原约束 |
| 路由错误信封 | ✅ 355 → **284**（50 文件 / 裸 throw 13）：`prompt-lab.ts` 23→0、`materials.routes.ts` 17→0、`goal-conversation.ts` 16→0、`admin/mcp.ts` 15→0；测试 harness 补 `next` 渲染 |
| 显式 any 收敛 | ✅ `learning/generation/path-generation.core.ts`（36）与 `learner/assemble-learning-state.ts`（32）清零；冻结 347 → **345**；`budget-trail-persistence.test.ts` 静态断言同步新类型代码 |
| `check:static` / `check:arch` / `check:contracts` | ✅ 全部 EXIT 0 |
| 门禁 | ✅ boundaries 0 豁免、route-input 0 违规、route-error 284/13、telemetry 0、layering 通过（含 selftest） |
| 后端全量 | ✅ 950 suites / 9,169 passed / 4 skipped（3 分片）；coverage-merge PASS（71.31/59.24/68.31/72.92） |
| 构建 | ✅ `check:build` EXIT 0 |


### 验证记录（2026-12-15 第九批：错误信封与 any 规模清零）

| 项 | 结果 |
|---|---|
| 路由错误信封 | ✅ 284 → **117**（34 文件 / 裸 throw 10）：`virtual-learners` 8 个路由 93 inline + 1 throw 清零；`admin/skills` 15→0、`admin/platform` 11→0、`routes/auth` 10→0、`admin/users` 8→0、`admin/goal-conversations` 9→0、`user-api-config` 7+2 throw→0、`admin/achievements` 7→0、`admin/content-review` 7→0 |
| 显式 any 收敛 | ✅ `learning.helpers.ts`（32）、`path-replan.service.ts`（29）、`session-factory.ts`（30）、`teaching-session-ops.ts`（27）清零；冻结 345 → **341**；session-factory 两个测试补非空守卫 |
| `check:static` / `check:arch` / `check:contracts` | ✅ 全部 EXIT 0；`typecheck:tests` 0 error |
| 定向测试 | ✅ virtual-learners 25 suites / 204 tests；skills/auth/platform/users 等 10 suites / 83 tests；goal-conversations 等 4 suites / 28 tests；learning 129 suites / 1,218 tests；virtual-lab 相关 44 suites / 523 tests；全部通过 |
| 构建 | ✅ `check:build` EXIT 0 |


### 验证记录（2026-12-15 第十批：路由错误响应统一处理清零 + any 续降）

| 项 | 结果 |
|---|---|
| 路由错误响应统一处理 | ✅ 117 → **0**（基线 0 个文件，内联 0 / 裸 throw 0）：清零最后 34 个路由/helper 文件（virtual-learners 2、admin 13、routes 19），测试 harness 统一用 `toErrorPayload` 渲染 |
| 显式 any 收敛 | ✅ 冻结 341 → **335**：`teaching-context-knowledge.ts`(26)、`teaching-context-recap.ts`(19)、`skills/goal-conversation/index.ts`(24)、`skills/path-task-design/index.ts`(24)、`skills/simulation-learn-turn/index.ts`(24)、`platform-agent-logs.service.ts`(19) 清零；同步修正 `material-delivery` 测试空值收窄 |
| `check:static` / `check:arch` / `check:contracts` | ✅ 全部 EXIT 0；`typecheck:tests` 0 error |
| 后端全量 | ✅ 950 suites / 9,169 passed / 4 skipped（3 分片）；coverage-merge PASS（71.27/59.25/68.34/72.88） |
| 构建 | ✅ `check:build` EXIT 0 |


### 验证记录（2026-12-15 第十一批：测试 strict 收口 + any 续降）

| 项 | 结果 |
|---|---|
| 测试严格模式 | ✅ `tsconfig.tests.json` 开启 `strict: true`；清零剩余 3 项 strict 子项（`virtual-learners.memory-sim-clock.test.ts` 路由 layer 读取）；`typecheck:tests` 通过 |
| 显式 any 收敛 | ✅ 冻结 335 → **324**：`ai-teaching.routes.ts`(33)、`goal-conversation.ts`(20)、`admin/prompt-ops.ts`(20)、`learning.ts`(19)、`user-mcp.ts`(17)、`learning.types.ts`(20)、`agents/protocol.ts`(18)、`skills/index.ts`(18)、`simulation-path-evaluate/index.ts`(19)、`simulation-scenario-designer/index.ts`(19)、`path-kc-mapping/index.ts`(18) 清零 |
| 脚本类型同步 | ✅ `vision-context-acceptance.ts` 适配 `AgentOutputInternal` 收窄 |
| `check:static` / `check:arch` / `check:contracts` | ✅ 全部 EXIT 0 |
| 定向测试 | ✅ 相关路由 3 suites / 69 tests、9 suites / 78 tests、skills/agents/learning 115 suites / 1,112 tests、simulation skills 5 suites / 46 tests 全部通过 |


### 验证记录（2026-12-15 第十二批：生产代码 any 全清零 + 全配置 strict）

| 项 | 结果 |
|---|---|
| 生产代码显式 any | ✅ 171 个生产文件全部清零；`eslint-any-frozen.json` 324 → **153**（仅剩测试文件） |
| 类型级联修复 | ✅ 共享类型收窄（SkillExecutionResult / PromptCallSpec / 事件载荷）后 125 条级联类型错误全部收敛；`typecheck:build` / `typecheck:tests` / `typecheck:scripts` / `typecheck:tools` 均 0 error |
| 严格模式全配置 | ✅ `tsconfig.scripts.json`、`tools/tsconfig.json` 均开启 `strict: true`，修复工具脚本 4 项错误 |
| 仓库瘦身 | ✅ 本地归档 `WenFlow-Design-System/` 与 `prompts/backups/` 到 `doc/local/archive/`（不入库） |
| `check:static` / `check:arch` / `check:contracts` | ✅ 全部 EXIT 0（prompt-composer 拆出 helpers 控制行数预算） |
| 定向测试 | ✅ 各分组相关 jest 全部通过（覆盖 23+28+29+33+24+32+30+15 个套件） |


### 验证记录（2026-12-15 第十三批：显式 any 全量清零 / 四配置 strict）

| 项 | 结果 |
|---|---|
| 显式 any | ✅ 415 文件（生产 + 测试）清理完成；`eslint-any-frozen.json` 153 → **0**；移除测试 glob warn 豁免与 157 个内联 `no-explicit-any` disable；`check:static` ESLint 0 error |
| 类型级联修复 | ✅ 四套 tsconfig（build/tests/scripts/tools）均 `strict: true` 且 0 error；共享类型收窄后的调用方全部用局部结构类型/`unknown` 窄化收口 |
| 门禁 | ✅ `check:static` / `check:arch` / `check:contracts` / `check:build` EXIT 0 |
| 全量测试 | ✅ 后端 316 suites / 3,192 passed（8 skipped）；前端 363 files / 3,208 tests；coverage-merge PASS（71.23/59.10/68.43/72.86） |
| CI | ✅ GitHub Actions Quality Check `d48d16d3f` 全绿（9 jobs） |

### 验证记录（2026-12-15 第十四批：durable 队列收尾 / 双泳道 / 剩余项收口）

| 项 | 结果 |
|---|---|
| 队列双泳道 | ✅ `BackgroundJobWorker` 支持 `includeJobTypes` / `excludeJobTypes`；主泳道排除 followup 类型，新增 `backgroundJobFollowupWorker`（batchSize=1）并在启动/停机生命周期接线 |
| 新增 durable jobType | ✅ 10 个：`learning.path.core-recovery`、`learning.path.downstream-replan`、`retention-probe.schedule`、`virtual-lab.story-chapter`、`learner-snapshot.task-completed`、`dashboard-guidance.refresh`、`profile-state-review.refresh`、`profile-concept-consolidate.observe`、`lesson-prep.next-lesson`、`virtual-lab.admin-generate-story`（含 payload 可序列化、dedupe、context 捕获、fail-open handler） |
| 保留进程内 | ✅ 仅启动预热 5 处、维护定时器 3 处、管理端日志 triage 2 处（有意保留并在文档写明） |
| LeaseGuard / wake 脚本 | ✅ 复核后保留：fencing 同步教学回合/收束（非队列租约）；`wake-hanging-sessions` 留作手动 dry-run 工具；修正 `background-job.service.ts` 误导注释 |
| 门禁 | ✅ `check:static` / `check:arch` / `check:contracts` / `check:build` EXIT 0 |
| 全量测试 | ✅ 后端 316 suites / 3,192 passed（8 skipped）；coverage-merge PASS（71.20/59.06/68.33/72.82）；定向新增 followup/worker 泳道 29 tests |
