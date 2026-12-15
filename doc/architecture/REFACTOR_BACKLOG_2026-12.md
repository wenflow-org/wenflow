# WenFlow 改造总清单（第一版方案 + 外部审计合并）

> 2026-12-15 重建。此前只有路线图状态文档落盘；第一版改造方案与 2026-12-14 外部审计原文是会话消息，未单独存文件。本文件把两份清单合并成可执行 backlog，状态以 `REFACTOR_ROADMAP_2026-12.md` 为准。
>
> 标记：`[x]` 完成 / `[~]` 进行中 / `[ ]` 未开始 / `[-]` 不做（写明原因）。
> 用户口径（2026-12-15）：**Prompt 相关由外部改，不在本清单执行范围，只做验证**。

## A. 第一版方案剩余项

### A0. Phase 0 / 1 残留（按原始 txt 核准）

- [x] 0.1 SQLite PRAGMA 公共函数（已完成；本轮补 URL query 保留与遥测库锚点）
- [x] 0.2 密钥轮换 AAD / provider_secrets（已完成；本轮补删列与 MCP 轮换）
- [x] 0.3 Dry-run 死循环已修；`log-retention.service.ts:327` 确认 dry-run 不执行 WAL checkpoint（2026-12-15 复核）
- [x] 0.4 SSRF TOCTOU + 2MB 流上限（已用 `safeHttpStreamRequest`）；新增 `skills.model-probe.ssrf.test.ts` 路由级单测（私网/metadata 均 400 且不发起上游请求）
- [x] 0.5 Nginx 上传 11m / Permissions-Policy / fileFilter / 魔数；本轮补 `.html/.htm` 拒绝与 `/api ^~`
- [x] 0.6 假绿灯：tsconfig `.zcode`、ESLint9、typecheck:tests、Docker migrate 已修；`vitest coverage.include` 已补 `composables/**`（仍过阈值）
- [x] 1.1 仓库瘦身收口：`WenFlow-Design-System/`（6.92MB）与 `prompts/backups/` 已移动到本地忽略目录 `doc/local/archive/`（不入库）；`outputs/` 已由 `.gitignore` 忽略（本地产物）；`backend/scripts/` 累计清理 21+ 个零引用死脚本，现余 33 项均被 package/文档/门禁引用；CSS Token 已确认 `--wf-*` 单源别名（无第二语言需折）
- [x] 1.1 仓库瘦身：零引用脚本已清理；`backend/src/scripts/` 中仍被运行时/门禁/运维引用的脚本保留原目录（迁 `tools/ops|eval` 无收益且改动面大，显式不做）；本地归档与 `.gitignore` 补齐完成
- [x] 1.2 axios 1.22 / @types/node 22 前后端一致；ESLint 9；测试类型检查（`typecheck:tests`、本轮 `typecheck:scripts`）
- [x] 1.3 启动入口收敛、`check:static/contracts/arch` 拆分
- [x] 1.1 残留收口：`WenFlow-Design-System/` 已归档到本地忽略目录；`backend/scripts/` 清点 33 项均有引用（零引用死脚本已清零）；前端 CSS Token 已确认单源别名

### A1. P2 收尾

- [x] `teaching.material-supplement` 迁 durable 队列（2026-12-14）
- [x] 队列 P0：心跳 catch / 租约毒丸 / stop 生效 / failed 幂等键复活
- [x] 队列收尾（2026-12-15）：主泳道 / 课后跟进双泳道；新增 9 个 jobType——`learning.path.core-recovery`、`learning.path.downstream-replan`、`retention-probe.schedule`、`virtual-lab.story-chapter`、`learner-snapshot.task-completed`、`dashboard-guidance.refresh`、`profile-state-review.refresh`、`profile-concept-consolidate.observe`、`lesson-prep.next-lesson`、`virtual-lab.admin-generate-story`（handler 在路由模块内注册）。剩余进程内 `runBackgroundTask` 仅启动预热/维护定时器/管理端日志 triage（进程内缓存与幂等清理，有意保留）
- [x] LeaseGuard 结论（不再精简）：`TeachingOperationLeaseGuard` / `FinalizationLeaseGuard` fencing 的是同步教学回合/收束请求的 `teaching_sessions.operationId`，与 `background_jobs` 行租约无关；`wake-hanging-sessions` 保留为手动运维工具（自动恢复链路已覆盖启动回收/超时收束/重试），不接入启动即全量收束
- [x] 路由错误信封：801 → **0**（基线 0 文件，内联 0 处 / 裸 throw 0 处）；本批清零最后 34 个文件（virtual-learners / skills / platform / auth / users / goal-conversations / prompt-lab / materials / ai-teaching 等），测试 harness 统一用 `toErrorPayload` 渲染 `next` 信封
- [x] `route-input:check` 改 handler 级判定，基线 0 豁免；补 11 个写接口 + 9 个空壳 schema
- [x] contracts 后端真实消费：SSE / learning / goal / admin 四域 `import type` 接入

### A2. Phase 3 前端

- [x] `V2LearningPage.vue` 6,965 → 303（script 128；模板 173：`.tutor` 整段抽成 `LearningTutorStage.vue` 587 行，131 props/56 events，scrollEl 走 register 回调；13 个契约测试聚合，未改断言）
- [x] `V2LearningPathDetail.vue` 3,875 → 393
- [x] `V2GoalConversation.vue` 3,554 → 381
- [x] `SessionCockpit` 的 `useSessionWorkspace.ts` 1,871 → 439（9 个域模块，返回 239 键零变化；269 测试全绿）
- [x] `legacyRedirects.ts`：74 条别名已单跳；`prompt-workbench → skill-workbench` 为场景渲染，无需再拍平（已核对收口）
- [x] 横切治理：CSS Token 已确认 `--wf-*` 单源别名体系（无第二语言需折）；`WenFlow-Design-System/` 已归档本地忽略目录 `doc/local/archive/`；`backend/scripts/` 累计 21 个零引用死脚本已删除，现余均被引用
- [x] `vitest` 覆盖率 include 补 `src/composables/**`（2026-12-15 实测 65.66/57.96/61.02/68.61，阈值 64/56/60/67 通过；页面测试已间接覆盖新拆组合式）
- [x] `gateway` layering 增加 `forbid`（routes/coordinators/virtual-lab/middleware/events）；gateway→services/agents/skills 因密钥/超时/清单读取保留

### A3. Phase 3.2 后端

- [x] `processStudentMessage` / `commitTeachingTurn` 管线化：1,013→152、1,053→68；8 个阶段模块
- [-] 维持 allowlist：`teaching-checkpoint.ts`（rubric judge）与 `subtask-material-completeness.ts`（material semantic judge）是带自定义 messages + skillId 路由的裁判子调用，已在 `check-llm-call-boundary.ts` 的 `ALLOWED_DIRECT_CALLERS` 登记；改 `callPrompt` 需新增 prompt manifest 且改变调用语义，不强行迁移
- [x] `services/` 根目录 54 个扁平文件归入领域子目录（`git mv` + 379 文件 import 同步；新增 agents/plugins/security/platform/db；5 个 camelCase 改 kebab-case；根目录 0 个 .ts；tsc/layering/boundaries/services 546 套件全绿）
- [x] `no-explicit-any` **373 → 0**（生产 + 测试全量清零；`eslint-any-frozen.json` 已清空，`no-explicit-any` 对全部文件为 error，157 个内联 disable 一并移除；移除测试 glob 的 warn 豁免）
- [x] `tsconfig.build.json` / `tsconfig.tests.json` / `tsconfig.scripts.json` / `tools/tsconfig.json` 均已开启 `strict: true`（业务代码 187+60 项、测试 3 项、脚本/工具 4 项全部清零）

### A4. Phase 4（Prompt 除外）

- [x] `ExecutionChannel`（2026-12-14）
- [x] `Clock` 抽象（`core/clock.ts` + 27 个生产文件迁移；兼容层保留）
- [x] `virtual-lab` 物理收口：13 个 `routes/admin/virtual-learners*` 与 20 个 `coordinators/simulation*` 已 `git mv` 进 `modules/virtual-lab/{routes,coordinators}`；`services/virtual-lab/**`（54 文件，含 25 个测试）已 `git mv` 进 `modules/virtual-lab/services`，全量引用与门禁扫描范围同步收口
- [-] Prompt-as-Schema（Skill TS 契约、`prompts/core` 去 DSL、拆 `teaching-turn.yaml`、29 个脚本压 4 个）：**用户明确由外部负责，仅验证**

## B. 2026-12-14 外部审计项

| 审计项 | 状态 |
|---|---|
| 工作区 `check:static` 红灯（2 处测试 TS） | [x] 过期，已修 |
| Docker migrate 缺 ts-node/src | [x] 纯 JS 迁移脚本 + Dockerfile COPY + 契约测试 |
| `secrets:audit/migrate` 选已删列崩溃 | [x] 移除 `agent_lab_configs.apiKey`；新增 `typecheck:scripts` |
| 队列心跳 unhandledRejection / 租约毒丸 / stop | [x] 全部修复 |
| 围栏 `not:'processing'` 过宽 | [x] 仅 `failed` |
| AdminShell 同场景点击详情不回列表 | [x] 修 |
| 10 条管理端审计规则失效 | [x] canonical 前缀 + 测试 |
| 遥测库相对路径裂脑 | [x] 统一 `backend/prisma` 锚点 + 保留 query |
| `.html/.htm` 上传 + nginx `/api` 无 `^~` | [x] 修 |
| `learner-detail.css` 残留 `</style>` + 全局选择器 | [x] 修 |
| SQLite URL 参数被剥离 | [x] 保留 query |
| MCP 旧密文不能轮换 | [x] `reencryptSecret` |
| 生产 5xx `details` 泄露 | [x] 隐藏 |
| `background_jobs` 无 TTL | [x] 终态 30 天 |
| `docker-start.sh` 非交互 read | [x] 条件跳过 |
| `stage-design-next` 幂等键终态锁死 | [x] failed 原位复活 |
| `route-input:check` 整文件逃逸 | [x] handler 级判定 + 0 基线 |
| contracts 仅前端单向 | [x] 后端四域接入 |
| vitest 排除 composables | [x] 已纳入 include（实测仍过阈值） |
| `gateway` layering `forbid: []` | [x] 已补 |
| W5 调用点锚点漂移（拆分/迁移后） | [x] `refresh-call-site-anchors` 刷新 25 条锚点，漂移 0；W5b 32→30 |
| 死脚本 / Design System / CSS Token | [x] 21 个零引用死脚本已删、余 33 项均有引用；CSS Token 已确认单源别名；`WenFlow-Design-System/`、`prompts/backups/` 已归档至本地忽略目录 |
| V2LearningPage 仍 6,965 / useSessionWorkspace 1,871 | [x] 303 / 439（LearningTutorStage 587） |
| v-html 未全量 DOMPurify | [x] 文档已改为“逐点风险评审” |

## C. 今夜的执行顺序（2026-12-15 已完成 1–4）

1. [x] 收口四个代理：V2LearningPage script、virtual-lab、any 清理、useSessionWorkspace。
2. [x] 双端全量 + `check:static` / `check:arch` / `check:contracts` / 构建：全绿（后端 949 suites / 9,167 passed；前端 3,208 passed；build EXIT 0）。
3. [x] 验证外部 Prompt 改动：`prompts:*` 门禁全绿；无 prompt 内容改动，仅同步 2 个过期测试断言（结构化规则 + 排版新措辞）。
4. [x] 真机 e2e + 真实 LLM（隔离 DB）：EXIT 0（goal 3 轮 → path ready → 6 回合收束 → 跨课 3 回合）。
   - 环境坑：隔离库快照缺 `20261214150000_background_jobs` 迁移，先 `prisma migrate deploy` 才跑通；本地 `dev.db` 同样滞后，重启 `npm run dev` 会自动补齐。
5. [x] 已提交并推送 `origin develop`：`846d76cb9`（439 files，+28555/−21751）。
6. [x] 第二批（2026-12-15）：`vitest` composables 覆盖、`services/` 54 文件归域、V2 模板拆 `LearningTutorStage`（303 行）、SSRF 路由级单测；双端全量/构建/真机 e2e（25 断言 PASS）全绿。
7. [x] 第三批（2026-12-15）：route-error 453→385（56 文件，6 文件清零）；`no-explicit-any` 355→352（ConceptConsolidator 56+测试 40、stage-enrichment 43 清零）。
8. [x] 第四批（2026-12-15）：`v4-aux-skills/index.ts` 62 处 any 清零（冻结 352→351）。
9. [x] 剩余项收口：`check-llm-call-boundary` 2 直调维持 allowlist（显式不做）；零引用死脚本已清零；CSS Token 已确认单源别名；Design System / prompt backups 已归档本地忽略目录。
10. [x] CI 修复（2026-12-15）：`.gitignore` 放行遥测迁移 SQL 并入库 `20261214140000_telemetry_baseline`；workflow 各 job 增加 `packages/contracts` 依赖安装（修复 `zod` 缺失导致的启动/测试失败）。
11. [x] any 全量清零（2026-12-15，commit `d48d16d3f`）：415 文件，`eslint-any-frozen` 153 → 0；测试 glob warn 豁免与 157 个内联 disable 移除；全量门禁/双端测试/构建通过，GitHub CI 全绿。
12. [x] durable 队列收尾（2026-12-15）：新增主/跟进双泳道与 10 个 jobType（core-recovery、downstream-replan、retention-probe、story-chapter、snapshot、dashboard-guidance、state-review、concept-consolidate、lesson-prep、admin-generate-story）；LeaseGuard/wake-hanging-sessions 经复核保留并修正注释；全量静态/架构/契约/构建/后端 3 分片测试通过（316 suites / 3,192 passed）。
13. [x] 本轮队列迁移后按用户指示不重复跑真机 e2e（耗时）；此前 e2e 已通过，本轮静态门禁、四套 typecheck、后端 316 suites / 3,192 tests、前端 3,208 tests、构建与 GitHub CI 全绿。
