# 运行期环境变量登记（未进 .env.example 的部分）

> 类型：活规范（未进示例文件的运行期环境变量登记与风险分级）｜索引见 [doc/README.md](../README.md)。
> 摘要：生产代码读取但未进 .env.example 的运行期开关登记：危险开关、行为开关与分组明细。

> 生成于 2026-12-08 审计：扫描 `backend/src/**`（排除测试）里 `process.env.X` 的读取点，
> 与 `backend/.env.example`、`backend/.env.production.example` 的声明做差集。
> 目的：让「生产代码读了、但示例文件没写」的开关可见，而不是让它们靠口口相传。
>
> 纪律：**这里只登记，不删开关**。新增变量请同时写进本文件对应分组。

## 1. 危险开关（生产环境强校验：开启即拒绝启动）

> 2026-12-08 起不再只是文档约定：`backend/src/bootstrap/runtime-danger-switches.ts` 是单一清单，
> `bootstrapEnvironment()` 在 JWT 校验**之前**执行硬门——生产环境命中下表任一开关直接 `exit non-zero`
> （Docker 容器随之启动失败）。非生产环境只打 warn，本地调试不受影响。
> 判据只认显式开启（`1` / `true`）；留空、`0`、`false` 都算关闭。
>
> **新增这类开关时，必须同时登记进该文件的 `GUARD_WEAKENING_SWITCHES`**，否则它只是裸读环境变量。

| 变量 | 开启后失去了什么 | 读取点 |
| --- | --- | --- |
| `SKIP_PERMISSIONS_AUDIT` | 敏感存储权限审计不再校验（.env / 日志 / SQLite 文件权限） | backend/src/bootstrap/runtime-policy.ts |
| `WENFLOW_ALLOW_MULTI_INSTANCE` | 单实例锁失效：限流与定时任务互斥失效，多实例写同一 SQLite 会互相踩 | backend/src/utils/instance-lock.ts<br>backend/src/virtual-lab/autopilot.service.ts |
| `KC_PROMOTION_ALLOW_REAL` | 允许对真实用户执行概念晋升，直接改真实学习者的记忆数据 | backend/src/services/learner/KcPromotionService.ts |
| `PATH_EVAL_BYPASS_GATES` | 路径产出绕过代码层质检门（范围/契约校验） | backend/src/skills/path-planning/index.ts |
| `SKILLS_FILE_DISABLED` | 跳过 skills.yaml 户口簿校验（规格里的单版回滚点，不得长期开着） | backend/src/bootstrap/gateway.ts |
| `MATERIAL_QUALITY_GATE_DISABLED` | 资料质量闸门关闭，低质/转储类资料可入库并进入课堂 | backend/src/services/materials/material-quality-gate.ts |
| `MATERIAL_FIT_GATE_DISABLED` | 资料与目标的匹配闸门关闭 | backend/src/services/materials/material-fit.service.ts |
| `MATERIAL_FIT_GATE_FAIL_OPEN` | 匹配闸门失败时放行（fail-open）：上游异常静默变成「匹配通过」 | backend/src/services/materials/material-fit.service.ts |
| `MATERIAL_RERANK_GATE_DISABLED` | 资料重排闸门关闭，排序校验不再执行 | backend/src/services/materials/material-rerank.service.ts |
| `PROMPT_DEBUG_ENVELOPE` | 响应附带 prompt 调试信封，等于把系统提示词下发给客户端 | backend/src/routes/ai-teaching.routes.helpers.ts |

## 2. 行为开关（生产允许，启动日志必须列出）

> 这些开关改变实现路径但不绕过校验，硬拒会误伤灰度，故只告警（`BEHAVIOR_SWITCHES`）。
> 启动时以 info 级日志输出「非默认行为开关已启用」，避免「以为在跑默认实现」。

| 变量 | 行为差异 | 读取点 |
| --- | --- | --- |
| `WENFLOW_TWO_STAGE_TEACHING` | 两阶段教学：先 reasoning 产 analysis，再 chat 产 reply | backend/src/skills/teaching-turn/index.ts |
| `TEACHING_PRECHECK_MODE` | 课堂前检模式：`shadow`（默认，只判定 + 记遥测）/ `on`（注入 controls.precheck）/ `off` | backend/src/services/ai-teaching/teaching-precheck.service.ts |
| `TEACHING_PRECHECK_DECISION` | 旧开关：`1` = on / `0` = off（未设 MODE 时生效） | backend/src/services/ai-teaching/teaching-precheck.service.ts |
| `TEACHING_PRECHECK_PREFILTER_DISABLED` | 课堂前检跳过代码预过滤 | backend/src/services/ai-teaching/teaching-precheck.service.ts |
| `TEACHING_PRECHECK_PREFILTER` | 课堂前检预筛：`always`（默认，每轮都判）/ `hints`（旧白名单，实测漏掉 84.7% 学员发言） | backend/src/services/ai-teaching/teaching-precheck.service.ts |
| `TEACHING_PRECHECK_MAX_ATTEMPTS` | 单轮判定尝试次数（默认 shadow 2 / on 1）；提高会增加决策模型调用量 | backend/src/services/ai-teaching/teaching-precheck.service.ts |
| `TEACHING_PRECHECK_RETRY_BACKOFF_MS` | 重试退避基数（默认 600ms，按尝试次数线性放大） | backend/src/services/ai-teaching/teaching-precheck.service.ts |
| `TEACHING_ARGUMENT_TASK_DECISION` | 论证判别改用决策模型 | backend/src/services/ai-teaching/teaching-argument-task.ts |
| `RESPONSE_TRIAGE_DECISION` | 响应分诊改用决策模型 | backend/src/services/learning/response-triage.ts |
| `LOG_TRIAGE_DECISION_MODEL` / `LOG_TRIAGE_DISABLED` | 日志归因指定模型 / 整体停用 | backend/src/services/admin/log-triage.service.ts |
| `DECISION_DISABLED` | 决策模型层整体停用，判定退回确定性兜底 | backend/src/services/decision/decision.service.ts |
| `MATERIAL_RANK_DECISION_DISABLED` | 资料排序停用决策模型判定 | backend/src/services/materials/material-selection.service.ts |
| `VIRTUAL_PATH_REVIEW_EXPERIMENT` | 路径评审走实验分支（仅虚拟学习者生效） | backend/src/services/learning/generation/path-generation.core.ts |
| `TEACHING_VISUAL_ENABLED` | 启用课堂配图生成 | backend/src/services/ai-teaching/teaching-visual.service.ts |
| `PROMPT_HOT_RELOAD` | 提示词文件改动直接热重载入库，绕过发布流程 | backend/src/services/prompt-hot-reload.service.ts |
| `ENABLE_RETIRED_ACCEPTANCE_EVIDENCE` | 重跑已退役的验收证据正则（每轮 44 条，纯开销） | backend/src/skills/teaching-turn/teaching-turn.normalizers.ts |

### 2.1 不纳入启动硬门的三类（易误列，此处留说明）

| 变量 | 为什么不拦 |
| --- | --- |
| `PROMPT_OVERRIDE` / `USE_COMPILED_PROMPT` | 只在 `src/scripts/**` 读取，服务进程里没有消费者，启动期检查无意义 |
| `MATERIAL_FIT_GATE_FORCE` / `MATERIAL_QUALITY_GATE_FORCE` | 只在测试运行时生效（`if (inTestRuntime && ... !== '1') return false`），生产设了也没有效果，属测试夹具开关 |

## 3. 安全策略 / 路径 / 部署

| 变量 | 读取点 |
| --- | --- |
| `CORE_FILES_DIR` | backend/src/services/prompt-lab/core-file-loader.ts |
| `ORCHESTRATION_DIR` | backend/tools/experiments/verify-orchestration-edit-side.ts<br>backend/tools/experiments/verify-orchestration-http.ts<br>backend/src/services/field-routing/orchestration-file.ts |
| `PROMPTS_DIR` | backend/src/composers/prompt-files/loader.ts |
| `SAFE_HTTP_DNS_CACHE` | backend/src/utils/safe-http.ts |
| `SKILLS_FILE` | backend/src/services/skill-registry/skills-file.ts |
| `SKILLS_FILE_DISABLED` | backend/src/bootstrap/gateway.ts<br>backend/src/routes/admin/skills.ts<br>backend/src/services/agent-manifest.service.ts |
| `TELEMETRY_DATABASE_URL` | backend/src/config/telemetry-database.ts<br>backend/src/scripts/deploy-telemetry-schema.ts<br>backend/src/scripts/migrate-telemetry-db.ts<br>backend/src/services/log-retention.service.ts<br>backend/src/services/ttl-cleanup.service.ts |
| `TTL_CLEANUP_INTERVAL_HOURS` / `TTL_CLEANUP_DRY_RUN` / `TTL_RETENTION_DAYS_<KEY>` | backend/src/services/ttl-cleanup.service.ts<br>（过期凭证 / 幂等账本 / 进程登记 / 系统审计的统一 TTL 清理） |
| `WENFLOW_RUNTIME_DIR` | backend/src/utils/instance-lock.ts |
| `WENFLOW_SERVICE_ACCOUNT` | backend/src/services/sensitive-storage-permissions.service.ts |

## 4. 教学回合 / 提示词

| 变量 | 读取点 |
| --- | --- |
| `LESSON_CONTRACT_ENFORCE` | backend/src/services/ai-teaching/SessionFinalizationService.ts<br>backend/src/services/ai-teaching/lesson-contract.ts<br>backend/src/services/ai-teaching/teaching-turn-evaluation.ts |
| `LESSON_PHASE_PROTOCOL` | backend/src/services/ai-teaching/teaching-turn-engine.ts<br>backend/src/services/ai-teaching/teaching-turn-preparation.ts |
| `OPENING_GENERATION_TIMEOUT_MS` | backend/src/services/ai-teaching/teaching-session-views.ts |
| `PAYLOAD_COMPACT_JSON` | backend/src/composers/prompt-composer.ts<br>backend/src/skills/profile-adaptive-copy/index.ts |
| `PAYLOAD_PREFIX_TAKE`（仅脚本） | backend/src/scripts/check-payload-prefix-stability.ts |
| `PROMPT_DEBUG_ENVELOPE` | backend/src/routes/ai-teaching.routes.helpers.ts |
| `PROMPT_HOT_RELOAD` | backend/src/services/prompt-hot-reload.service.ts |
| `PROMPT_OVERRIDE`（待复查） | backend/tools/experiments/probe-goal-chip-vs-confirm.ts |
| `TEACHING_ARGUMENT_TASK_DECISION`（待复查） | backend/src/services/ai-teaching/teaching-argument-task.ts |
| `TEACHING_CONTEXT_COMPACTION_BLOCK_SIZE` | backend/src/services/ai-teaching/TeachingContextCompressionService.ts |
| `TEACHING_CONTEXT_COMPRESSION_RATIO` | backend/src/services/ai-teaching/TeachingContextCompressionService.ts |
| `TEACHING_CONTEXT_RECENT_MESSAGES` | backend/src/services/ai-teaching/TeachingContextCompressionService.ts |
| `TEACHING_CONTEXT_WINDOW_TOKENS` | backend/src/services/ai-teaching/TeachingContextCompressionService.ts |
| `TEACHING_DELAYED_ANCHOR_DAYS` | backend/src/services/ai-teaching/teaching-checkpoint.evidence.ts |
| `TEACHING_DIAGRAM_DISABLED` | backend/src/services/ai-teaching/teaching-visual.service.ts |
| `TEACHING_EARLY_REPLY_DELTA` | backend/src/services/ai-teaching/teaching-stream-emit.ts |
| `TEACHING_FIGURE_MAX_PER_KIND` | backend/src/services/ai-teaching/teaching-visual.cues.ts |
| `TEACHING_FIGURE_MAX_PER_SESSION` | backend/src/services/ai-teaching/teaching-visual.cues.ts |
| `TEACHING_FIGURE_SPEC_DISABLED` | backend/src/skills/teaching-turn/figure-normalizer.ts |
| `TEACHING_MESSAGES_MAX_PER_HOUR` | backend/src/routes/ai-teaching.routes.helpers.ts |
| `TEACHING_PRECHECK_DECISION`（待复查） | backend/src/services/ai-teaching/teaching-precheck.service.ts |
| `TEACHING_PRECHECK_MAX_ATTEMPTS` | backend/src/services/ai-teaching/teaching-precheck.service.ts |
| `TEACHING_PRECHECK_PREFILTER`（待复查） | backend/src/services/ai-teaching/teaching-precheck.service.ts |
| `TEACHING_PRECHECK_RETRY_BACKOFF_MS` | backend/src/services/ai-teaching/teaching-precheck.service.ts |
| `TEACHING_SCHEMA_HYPOTHESIS_TIMEOUT_MS` | backend/src/services/ai-teaching/teaching-schema-hypothesis.ts |
| `TEACHING_TEMPORAL_LONG_GAP_DAYS` | backend/src/services/ai-teaching/TeachingContextBuilder.ts |
| `TEACHING_VISUAL_ENABLED` | backend/src/scripts/vision-context-acceptance.ts<br>backend/src/services/ai-teaching/teaching-visual.service.ts |
| `TEACHING_VISUAL_MAX_PER_SESSION` | backend/src/services/ai-teaching/teaching-visual.service.ts |
| `TEACHING_VISUAL_MAX_PER_TASK` | backend/src/services/ai-teaching/teaching-visual.service.ts |

## 5. 其他运行期开关

| 变量 | 读取点 |
| --- | --- |
| `APP_TIMEZONE` | backend/src/services/time/day-boundary.ts |
| `DEADLINE_PACE_TICK_MS` | backend/src/services/learner/deadline-pace-scheduler.ts |
| `ENABLE_RETIRED_ACCEPTANCE_EVIDENCE` | backend/src/skills/teaching-turn/teaching-turn.normalizers.ts |
| `GOAL_CONVERSATION_MAX_PER_HOUR` | backend/src/routes/goal-conversation.ts |
| `PATH_AGENT_REQUEST_TIMEOUT_MS` | backend/src/services/agentRequestTimeout.service.ts |
| `PATH_EVAL_BYPASS_GATES`（待复查） | backend/src/skills/path-planning/index.ts |
| `PROGRESSIVE_STAGE_DESIGN` | backend/src/services/learning/generation/progressive-design.ts |
| `RESPONSE_TRIAGE_DECISION`（待复查） | backend/src/services/learning/response-triage.ts |
| `SEMANTIC_FREEZE_MAX_BYTES` | backend/src/services/prompt-lab/semantic-freeze-judge.ts |
| `SKIP_PERMISSIONS_AUDIT`（待复查） | backend/src/bootstrap/runtime-policy.ts |
| `STAGE_MATERIAL_QUOTA_RERANK` | backend/src/services/learning/generation/stage-enrichment.design-worker.ts |
| `STAGE_MATERIAL_SEMANTIC_ORDER` | backend/src/services/learning/generation/stage-enrichment.design-worker.ts |
| `STAGE_MATERIAL_ZERO_REF_SUPPLEMENT` | backend/src/services/learning/generation/stage-enrichment.design-worker.ts |
| `TRIAGE_CASE_DIR`（仅脚本） | backend/tools/experiments/eval-systemone.ts --eval=triage-v2 |
| `TRIAGE_RETRIES`（仅脚本） | backend/tools/experiments/eval-systemone.ts --eval=triage-v2 |
| `USE_COMPILED_PROMPT`（待复查） | backend/tools/experiments/probe-confirm-intent.ts |
| `WENFLOW_ALLOW_MULTI_INSTANCE`（待复查） | backend/src/utils/instance-lock.ts<br>backend/src/virtual-lab/autopilot.service.ts |
| `WENFLOW_PROMPT_SUPPLEMENT` | backend/src/services/prompt-composer/index.ts |
| `WENFLOW_TWO_STAGE_TEACHING`（待复查） | backend/src/skills/teaching-turn/index.ts |

## 6. 认证 / 注册 / 管理入口

| 变量 | 读取点 |
| --- | --- |
| `ADMIN_LOCALHOST_ONLY` | backend/src/services/runtime-network-policy.service.ts |
| `FRONTEND_BASE_URL` | backend/src/services/auth/auth.service.ts |
| `LOGIN_ACCOUNT_MAX_ATTEMPTS` | backend/src/middleware/login-rate-limit.middleware.ts |
| `LOGIN_IP_MAX_ATTEMPTS` | backend/src/middleware/login-rate-limit.middleware.ts |
| `LOGIN_LOCK_DURATION` | backend/src/middleware/login-rate-limit.middleware.ts |
| `MCP_API_KEY`（仅脚本） | backend/src/scripts/check-mcp-client.ts |
| `MCP_ENDPOINT`（仅脚本） | backend/src/scripts/check-mcp-client.ts |
| `MCP_TOOL`（仅脚本） | backend/src/scripts/check-mcp-client.ts |
| `PASSWORD_RESET_MAIL_PROVIDER` | backend/src/services/auth/password-reset-mailer.ts |
| `REGISTER_IP_DAILY_QUOTA` | backend/src/routes/auth.ts |

## 7. 网关 / 模型 / 超时 / 日志

| 变量 | 读取点 |
| --- | --- |
| `AI_CACHE_SESSION_HEADER` | backend/src/gateway/api-gateway/executor.ts |
| `AI_REQUEST_TIMEOUT_MS` | backend/src/services/agentRequestTimeout.service.ts |
| `BOARD_DESIGN_DISABLED` | backend/src/services/ai-teaching/teaching-turn-engine.visuals.ts |
| `BOARD_DESIGNER_MODEL` | backend/src/services/ai-teaching/teaching-board-design.service.ts |
| `DASHSCOPE_API_KEY`（仅脚本） | backend/src/scripts/eval-goal-material/answerability.ts<br>backend/src/scripts/eval-goal-material/gate.ts |
| `LLM_GENERATE_MAX_PER_HOUR` | backend/src/routes/learning.helpers.ts |
| `LLM_PROVIDERS_CONFIG` | backend/src/config/models.config.ts |
| `LLM_STREAM_IDLE_TIMEOUT_MS` | backend/src/gateway/api-gateway/executor.ts |
| `LLM_STREAM_TOTAL_TIMEOUT_MS` | backend/src/gateway/api-gateway/executor.ts |
| `LOG_LEVEL` | backend/src/utils/logger.ts |
| `LOG_TRIAGE_DECISION_MODEL`（待复查） | backend/src/services/admin/log-triage.service.ts |
| `LOG_TRIAGE_DISABLED` | backend/src/services/admin/log-triage.service.ts |
| `PRISMA_TX_MAX_RETRIES` | backend/src/utils/with-transaction.ts |
| `PRISMA_TX_MAX_WAIT_MS` | backend/src/utils/with-transaction.ts |
| `PRISMA_TX_TIMEOUT_MS` | backend/src/utils/with-transaction.ts |
| `QWEN_RERANK_MODEL`（仅脚本） | backend/src/scripts/eval-goal-material/answerability.ts |
| `QWEN_RERANK_URL`（仅脚本） | backend/src/scripts/eval-goal-material/answerability.ts |
| `RPM_QUEUE_WAIT_MS` | backend/src/gateway/api-gateway/index.ts |
| `SERVER_REQUEST_TIMEOUT_MS` | backend/src/config/server-timeouts.ts |
| `SYSTEMONE_API_KEY`（仅脚本） | backend/tools/experiments/eval-decision.ts --eval=wholeflow<br>backend/src/scripts/eval-jevbench-public.ts<br>backend/tools/experiments/eval-systemone.ts --eval=cognition |
| `SYSTEMONE_AUTH_STYLE`（仅脚本） | backend/tools/experiments/eval-decision.ts --eval=wholeflow<br>backend/src/scripts/eval-jevbench-public.ts<br>backend/tools/experiments/eval-systemone.ts --eval=triage-v2 |
| `SYSTEMONE_BASE_URL`（仅脚本） | backend/tools/experiments/eval-decision.ts --eval=wholeflow<br>backend/src/scripts/eval-jevbench-public.ts<br>backend/tools/experiments/eval-systemone.ts --eval=cognition |
| `SYSTEMONE_MODEL`（仅脚本） | backend/tools/experiments/eval-decision.ts --eval=wholeflow<br>backend/src/scripts/eval-jevbench-public.ts<br>backend/tools/experiments/eval-systemone.ts --eval=cognition |
| `SYSTEMONE_TAG`（仅脚本） | backend/tools/experiments/eval-decision.ts --eval=wholeflow |
| `TRIGGER_POLL_TIMEOUT_MS`（仅脚本） | backend/tools/experiments/trigger-path-generation.ts |
| `TRIGGER_USER_ID`（仅脚本） | backend/tools/experiments/trigger-path-generation.ts |

## 8. 虚拟学习者

| 变量 | 读取点 |
| --- | --- |
| `AUTOPILOT_CONCURRENCY_LIMIT` | backend/src/modules/virtual-lab/services/virtual-lab-settings.service.ts |
| `AUTOPILOT_PATH_WAIT_LIMIT_MS` | backend/src/virtual-lab/autopilot.types.ts |
| `BLACKBOX_FLOW_MAX_PATH_SWITCHES` | backend/src/virtual-lab/blackbox-runner.errors.ts |
| `BLACKBOX_PATH_MAX_RETRIES` | backend/src/virtual-lab/blackbox-runner.errors.ts |
| `BLACKBOX_STALE_COMMAND_MS` | backend/src/virtual-lab/blackbox-runner.errors.ts |
| `VIRTUAL_LAB_FINALIZE_TIMEOUT_MS` | backend/src/virtual-lab/platform-user-adapter.ts |
| `VIRTUAL_LAB_STEP_TIMEOUT_MS` | backend/src/virtual-lab/platform-user-adapter.ts |
| `VIRTUAL_LEARNER_PRESETS_FILE` | backend/src/virtual-lab/builtin-learners/loader.ts |
| `VIRTUAL_LEARNER_PROXY_CONFIRM` | backend/src/modules/virtual-lab/coordinators/simulation.execution.step.ts |
| `VIRTUAL_LEARNER_RPM_SHARE` | backend/src/services/rpm-limit-config.service.ts |
| `VIRTUAL_OPERATION_RECEIPT_TTL_MS` | backend/src/modules/virtual-lab/services/operation-receipt.service.ts |
| `VIRTUAL_PATH_MAX_REPLANS` | backend/src/modules/virtual-lab/coordinators/simulation.path-phase.ts |
| `VIRTUAL_PATH_REVIEW_EXPERIMENT`（待复查） | backend/src/services/learning/generation/path-generation.core.ts |
| `VLAB_DAY_ADVANCE_TICK_MS` | backend/src/modules/virtual-lab/services/simulated-day-scheduler.ts |
| `VLAB_RECLAIM_INTERVAL_MINUTES` | backend/src/virtual-lab/session-reclaim.service.ts |
| `VLAB_STALE_SESSION_FAST_MINUTES` | backend/src/virtual-lab/session-reclaim.service.ts |
| `VLAB_STALE_SESSION_HOURS` | backend/src/virtual-lab/session-reclaim.service.ts |

## 9. 知识图谱 / 复习 / 向量

| 变量 | 读取点 |
| --- | --- |
| `EMBEDDING_CACHE_DISABLED` | backend/src/services/embedding/embedding.service.ts |
| `KC_PROMOTION_ALLOW_REAL`（待复查） | backend/src/services/learner/KcPromotionService.ts |
| `KC_PROMOTION_ENABLED` | backend/src/services/learner/KcPromotionService.ts |
| `KC_PROMOTION_MODE` | backend/src/services/learner/KcPromotionService.ts |
| `REVIEW_DAILY_LOAD_LIMIT` | backend/src/services/memory/review-quota.service.ts |

## 10. 资料采集与质量闸门

| 变量 | 读取点 |
| --- | --- |
| `GOAL_MATERIAL_RANK_CACHE_TTL_MS` | backend/src/services/learning/goal-material-summaries.service.ts |
| `MATERIAL_COLLECTION_DISABLED` | backend/src/coordinators/path.coordinator.materials.ts |
| `MATERIAL_COLLECTION_MODE` | backend/src/coordinators/path.coordinator.ts |
| `MATERIAL_COLLECTION_TIMEOUT_MS` | backend/src/coordinators/path.coordinator.materials.ts |
| `MATERIAL_FIT_GATE_DISABLED` | backend/src/services/materials/material-fit.service.ts |
| `MATERIAL_FIT_GATE_FAIL_OPEN` | backend/src/services/materials/material-fit.service.ts |
| `MATERIAL_FIT_GATE_FORCE`（待复查） | backend/src/services/materials/material-fit.service.ts |
| `MATERIAL_FIT_GATE_MIN_SCORE` | backend/src/services/materials/material-fit.service.ts |
| `MATERIAL_FIT_GATE_TIMEOUT_MS` | backend/src/services/materials/material-fit.service.ts |
| `MATERIAL_GATE_REJECT_GENRES` | backend/src/services/materials/material-quality-gate.ts |
| `MATERIAL_QUALITY_GATE_FORCE`（待复查） | backend/src/services/materials/material-quality-gate.ts |
| `MATERIAL_RANK_DECISION_CONCURRENCY` | backend/src/services/materials/material-selection.service.ts |
| `MATERIAL_RANK_DECISION_DISABLED` | backend/src/services/materials/material-selection.service.ts |
| `MATERIAL_RANK_DECISION_MODEL` | backend/src/services/materials/material-selection.service.ts |
| `MATERIAL_RANK_DECISION_TIMEOUT_MS` | backend/src/services/materials/material-selection.service.ts |
| `MATERIAL_RERANK_GATE_DISABLED` | backend/src/services/materials/material-rerank.service.ts |
| `MATERIAL_RERANK_GATE_MIN_SCORE` | backend/src/services/materials/material-rerank.service.ts |
| `MATERIAL_RERANK_GATE_TIMEOUT_MS` | backend/src/services/materials/material-rerank.service.ts |
| `MATERIAL_SUPPLEMENT_SYNC_BUDGET_MS` | backend/src/services/ai-teaching/teaching-supplement.service.ts |
| `MATERIAL_UPLOAD_DIR` | backend/src/scripts/eval-material-ab.ts --mode=semantic<br>backend/src/scripts/eval-material-ab.ts --mode=path-pack<br>backend/src/scripts/eval-goal-material/ingest.ts |
| `MATERIAL_UPLOAD_INJECTION_DISABLED` | backend/src/services/materials/material-pack.builder.ts |
| `MATERIAL_USAGE_CACHE_TTL_MS` | backend/src/services/materials/material-usage.service.ts |
| `MATERIAL_USER_QUOTA_BYTES` | backend/src/services/materials/material-upload.service.ts |

## 11. 已声明、但值得复查的变量

`SAFE_HTTP_ALLOW_PRIVATE_NETWORK` 已在 `backend/.env.example` 中改为注释态：
`docker-start.sh` 会复制该文件为 `backend/.env`，写死 `true` 会让生产容器继承开发放行姿态；
`docker-compose.yml` 已显式钉死 `false`。

---

## 相关文档

- [DEPLOYMENT.md](../../DEPLOYMENT.md)：环境要求、启动方式与配置说明
- [ADMIN_OPERATIONS_MANUAL.md](./ADMIN_OPERATIONS_MANUAL.md)：管理后台路由架构、页面职责、运营 SOP、高风险操作与初始管理员配置
- [设计文档索引](../README.md)：全量文档导航与格式约定
