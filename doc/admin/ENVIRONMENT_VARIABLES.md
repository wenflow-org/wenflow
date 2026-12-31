# 运行期环境变量登记与风险分级

> 类型：活规范（运行期环境变量登记与风险分级）｜索引见 [doc/README.md](../README.md)。
> 摘要：生产代码读取的运行期开关登记：危险开关、行为开关与分组明细；含已进示例但需分级或补充说明的变量。

> 生成于 2026-12-08 审计：扫描 `backend/src/**`（排除测试）里 `process.env.X` 的读取点，
> 与 `backend/.env.example`、`backend/.env.production.example` 的声明做差集。
> 目的：让「生产代码读了、但示例文件没写」的开关可见，而不是让它们靠口口相传。
> 2026-12-28 对账补齐：39 个此前四方全缺的变量已登记到本文件与两份示例；新增变量仍须同步登记。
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
| `WENFLOW_ALLOW_MULTI_INSTANCE` | 单实例锁失效：限流与定时任务互斥失效，多实例写同一 SQLite 会互相踩 | backend/src/utils/instance-lock.ts<br>backend/src/modules/virtual-lab/autopilot.service.ts<br>backend/src/modules/virtual-lab/services/operation-receipt.service.ts |
| `KC_PROMOTION_ALLOW_REAL` | 允许对真实用户执行概念晋升，直接改真实学习者的记忆数据 | backend/src/services/learner/KcPromotionService.ts |
| `PATH_EVAL_BYPASS_GATES` | 路径产出绕过代码层质检门（范围/契约校验） | backend/src/skills/path-planning/index.ts |
| `SKILLS_FILE_DISABLED` | 跳过 skills.yaml 户口簿校验（规格里的单版回滚点，不得长期开着） | backend/src/bootstrap/gateway.ts<br>backend/src/core/agent-manifest.ts<br>backend/src/routes/admin/skills.catalog.routes.ts |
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
| `TEACHING_PRECHECK_MODE` | 课堂前检模式（配置驱动）：默认 `on`（决策模型接入即生效，未接入自动跳过）；`observe` 纯观测（仅排障）；`shadow` 仅意图门生效、不注入 prompt（不是纯诊断）；`off` 显式关闭 | backend/src/services/ai-teaching/teaching-precheck.service.ts |
| `TEACHING_PRECHECK_DECISION` | 旧开关：仅当 `TEACHING_PRECHECK_MODE` 未设或非法时生效；`0` = off，其余 = on。MODE 合法值优先 | backend/src/services/ai-teaching/teaching-precheck.service.ts |
| `TEACHING_PRECHECK_MAX_ATTEMPTS` | 单轮判定尝试次数（默认 2）；提高会增加决策模型调用量 | backend/src/services/ai-teaching/teaching-precheck.service.ts |
| `TEACHING_PRECHECK_RETRY_BACKOFF_MS` | 重试退避基数（默认 600ms，按尝试次数线性放大） | backend/src/services/ai-teaching/teaching-precheck.service.ts |
| `TEACHING_ARGUMENT_TASK_DECISION` | 候选适配器开关：尚未接入生产调用，开启不改变现行正则判定 | backend/src/services/ai-teaching/teaching-argument-task.ts |
| `RESPONSE_TRIAGE_DECISION` | 候选适配器开关：尚未接入生产调用，开启不改变现行分诊路径 | backend/src/services/learning/response-triage.ts |
| `LOG_TRIAGE_DECISION_MODEL` / `LOG_TRIAGE_DISABLED` | 日志归因指定模型 / 整体停用 | backend/src/services/admin/log-triage.service.ts |
| `DECISION_DISABLED` | 决策模型层整体停用，判定退回确定性兜底 | backend/src/services/decision/decision.service.ts |
| `MATERIAL_RANK_DECISION_DISABLED` | 资料排序停用决策模型判定 | backend/src/services/materials/material-selection.service.ts |
| `TEACHING_VISUAL_ENABLED` | 启用课堂配图生成 | backend/src/services/ai-teaching/teaching-visual.service.ts |
| `PROMPT_HOT_RELOAD` | 提示词文件改动直接热重载入库，绕过发布流程 | backend/src/services/prompt-lab/prompt-hot-reload.service.ts |
| `WENFLOW_ALLOW_KEYRING_KEY_REMOVAL` | 一次性放行 Keyring 历史密钥缺失（仅 `secrets:migrate` 后使用一次；无缺失仍保留 `=1` 时启动告警提醒移除） | backend/src/bootstrap/env.ts |

### 2.1 不纳入启动硬门的三类（易误列，此处留说明）

| 变量 | 为什么不拦 |
| --- | --- |
| `PROMPT_OVERRIDE` / `USE_COMPILED_PROMPT` | 当前全仓已无读取（旧脚本已退役）；服务进程里没有消费者，启动期检查无意义 |
| `MATERIAL_FIT_GATE_FORCE` / `MATERIAL_QUALITY_GATE_FORCE` | 只在测试运行时生效（`if (inTestRuntime && ... !== '1') return false`），生产设了也没有效果，属测试夹具开关 |

## 3. 安全策略 / 路径 / 部署

| 变量 | 读取点 |
| --- | --- |
| `CORE_FILES_DIR` | backend/src/services/prompt-lab/core-file-loader.ts<br>backend/src/core/prompt-paths.ts |
| `INSTANCE_ID` | backend/src/events/outbox.worker.ts<br>backend/src/services/learning/path-generation-status.ts |
| `MCP_CONFIG_PATH` | backend/src/core/mcp/McpGateway.ts<br>backend/src/services/security/secret-migration.service.ts（未设置时默认 `backend/config/mcp.json`；容器内指向 `/app/data/config/mcp.json`） |
| `ORCHESTRATION_DIR` | backend/src/services/field-routing/orchestration-file.ts<br>backend/src/core/prompt-paths.ts |
| `PROMPTS_DIR` | backend/src/composers/prompt-files/loader.ts<br>backend/src/core/prompt-paths.ts |
| `SAFE_HTTP_DNS_CACHE` | backend/src/utils/safe-http.ts |
| `SKILLS_FILE` | backend/src/services/skill-registry/skills-file.ts<br>backend/src/core/prompt-paths.ts |
| `SKILLS_FILE_DISABLED` | backend/src/bootstrap/gateway.ts<br>backend/src/routes/admin/skills.catalog.routes.ts<br>backend/src/core/agent-manifest.ts |
| `TELEMETRY_DATABASE_URL` | backend/src/config/telemetry-database.ts<br>backend/src/utils/runtime-paths.ts（`resolveTelemetrySqlitePath`）<br>backend/scripts/deploy-telemetry-schema.js<br>backend/src/scripts/migrate-telemetry-db.ts<br>backend/src/services/platform/log-retention.service.ts<br>backend/src/operations/database-vacuum.ts / database-backup.ts / *.cli.ts<br>（可选；不设置则复用主库。Docker 内置 `WENFLOW_DATA_DIR=/app/data` 时 `file:./telemetry.db` 落 `/app/data/telemetry.db` 卷内） |
| `TTL_CLEANUP_INTERVAL_HOURS` / `TTL_CLEANUP_DRY_RUN` / `TTL_RETENTION_DAYS_<KEY>` | backend/src/services/platform/ttl-cleanup.service.ts<br>（过期凭证 / 幂等账本 / 进程登记 / 系统审计的统一 TTL 清理） |
| `WENFLOW_RUNTIME_DIR` | backend/src/utils/instance-lock.ts |
| `WENFLOW_SERVICE_ACCOUNT` | backend/src/services/security/sensitive-storage-permissions.service.ts |
| `WENFLOW_DATA_DIR` | Docker 镜像 ENV `/app/data`；backend/src/utils/runtime-paths.ts（相对遥测库路径锚点）、backend/src/config/telemetry-database.ts、backend/scripts/deploy-telemetry-schema.js、backend/src/operations/backup-assets.ts / database-backup.ts / database-backup.cli.ts / database-vacuum.ts |
| `WENFLOW_DB_READONLY` | backend/src/config/database.ts<br>backend/src/config/system-database.ts<br>backend/src/config/telemetry-database.ts（`=1` 时跳过连接级 PRAGMA 初始化，供 `check:quality:readonly` 严格只读） |
| `WENFLOW_BACKUP_DIR` | backend/src/operations/database-backup.ts / database-backup.cli.ts（正式备份输出根；必须为 Git 工作区外绝对路径） |
| `WENFLOW_BACKUP_ASSET_ROOTS` | backend/src/operations/backup-assets.ts（`name=path` 逗号分隔；完全覆盖默认文件资产根 materials/config/prompts） |

## 4. 教学回合 / 提示词

| 变量 | 读取点 |
| --- | --- |
| `LESSON_CONTRACT_ENFORCE` | backend/src/services/ai-teaching/lesson-contract.ts<br>backend/src/services/ai-teaching/teaching-turn-evaluation.ts |
| `LESSON_PHASE_PROTOCOL` | backend/src/services/ai-teaching/teaching-turn-engine.context.ts<br>backend/src/services/ai-teaching/teaching-turn-preparation.ts |
| `OPENING_GENERATION_TIMEOUT_MS` | backend/src/services/ai-teaching/teaching-session-views.ts |
| `PAYLOAD_COMPACT_JSON` | backend/src/composers/prompt-composer.helpers.ts<br>backend/src/skills/profile-adaptive-copy/index.ts |
| `PAYLOAD_PREFIX_TAKE`（仅脚本） | backend/src/scripts/check-payload-prefix-stability.ts |
| `PROMPT_DEBUG_ENVELOPE` | backend/src/routes/ai-teaching.routes.helpers.ts |
| `PROMPT_HOT_RELOAD` | backend/src/services/prompt-lab/prompt-hot-reload.service.ts |
| `TEACHING_ARGUMENT_TASK_DECISION`（候选·未接入生产） | backend/src/services/ai-teaching/teaching-argument-task.ts |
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
| `TEACHING_PRECHECK_DECISION`（仅 MODE 未设/非法时生效，见 §2） | backend/src/services/ai-teaching/teaching-precheck.service.ts |
| `TEACHING_PRECHECK_MAX_ATTEMPTS` | backend/src/services/ai-teaching/teaching-precheck.service.ts |
| `TEACHING_PRECHECK_RETRY_BACKOFF_MS` | backend/src/services/ai-teaching/teaching-precheck.service.ts |
| `TEACHING_SCHEMA_HYPOTHESIS_TIMEOUT_MS` | backend/src/services/ai-teaching/teaching-schema-hypothesis.ts |
| `TEACHING_TEMPORAL_LONG_GAP_DAYS` | backend/src/services/ai-teaching/TeachingContextBuilder.ts |
| `TEACHING_VISUAL_ENABLED` | backend/src/scripts/vision-context-acceptance.ts<br>backend/src/services/ai-teaching/teaching-visual.service.ts |
| `TEACHING_VISUAL_MAX_PER_SESSION` | backend/src/services/ai-teaching/teaching-visual.service.ts |
| `TEACHING_VISUAL_MAX_PER_TASK` | backend/src/services/ai-teaching/teaching-visual.service.ts |
| `BOARD_VISUAL_CANVAS` | backend/src/services/ai-teaching/teaching-board-design.service.ts |
| `BOARD_VISUAL_CANVAS_ASYNC` | backend/src/services/ai-teaching/teaching-turn-engine.visuals.ts |
| `EVAL_JUDGE_MODEL` | backend/src/skills/teaching-classroom-judge/index.ts |
| `PREDICTION_SOFT_WAIT_MS` | backend/src/services/ai-teaching/prediction-budget.ts |
| `TEACHING_OBSERVER_MODE` | backend/src/services/ai-teaching/teaching-observer.service.ts（异步旁路观测器开关，`shadow` 启用，默认关闭） |
| `TEACHING_PRECHECK_COOLDOWN_MS` | backend/src/services/ai-teaching/teaching-precheck.service.ts |
| `TEACHING_PRECHECK_TOTAL_BUDGET_MS` | backend/src/services/ai-teaching/teaching-precheck.service.ts |
| `TRANSFER_EVIDENCE_SHADOW` / `TRANSFER_EVIDENCE_SHADOW_MODEL` | backend/src/services/ai-teaching/teaching-session-end.ts<br>backend/src/services/ai-teaching/transfer-evidence/judge.ts<br>backend/src/services/ai-teaching/transfer-evidence/queue.ts |
| `TRANSFER_EVIDENCE_EXPOSURE_MODE` / `TRANSFER_EVIDENCE_EXPOSURE_MODEL` | backend/src/services/ai-teaching/transfer-evidence/exposure.ts |
| `TRANSFER_EVIDENCE_QUEUE_POLL` / `TRANSFER_EVIDENCE_QUEUE_POLL_MS` | backend/src/services/ai-teaching/transfer-evidence/queue.ts |

## 5. 其他运行期开关

| 变量 | 读取点 |
| --- | --- |
| `APP_TIMEZONE` | backend/src/utils/app-time-boundary.ts |
| `DEADLINE_PACE_TICK_MS` | backend/src/services/learner/deadline-pace-scheduler.ts |
| `GOAL_CLARIFICATION_ENFORCE` | backend/src/services/learning/goal-clarification-contract.ts（`=0` 关闭 Goal 澄清门控、确认边界与 Path 预检/审计，默认开启） |
| `GOAL_CONVERSATION_MAX_PER_HOUR` | backend/src/routes/goal-conversation.ts |
| `GOAL_TURN_TIMEOUT_MS` | backend/src/routes/goal-conversation.ts |
| `LOG_RETENTION_DAYS_DEAD_OUTBOX` | backend/src/services/platform/log-retention.service.ts<br>backend/src/events/outbox.worker.ts |
| `MCP_STDIO_ALLOWED_COMMANDS` | backend/src/core/mcp/McpStdioTransport.ts<br>backend/src/core/mcp/McpClient.ts<br>backend/src/core/mcp/McpGateway.ts（逗号分隔、精确匹配可执行文件路径；未配置时 stdio MCP fail-closed） |
| `PATH_AGENT_REQUEST_TIMEOUT_MS` | backend/src/services/agents/agent-request-timeout.service.ts |
| `PATH_EVAL_BYPASS_GATES` | backend/src/skills/path-planning/index.ts |
| `PROGRESSIVE_STAGE_DESIGN` | backend/src/services/learning/generation/progressive-design.ts |
| `RESPONSE_TRIAGE_DECISION`（候选·未接入生产） | backend/src/services/learning/response-triage.ts |
| `SEMANTIC_FREEZE_MAX_BYTES` | backend/src/services/prompt-lab/semantic-freeze-judge.ts |
| `SKIP_PERMISSIONS_AUDIT` | backend/src/bootstrap/runtime-policy.ts |
| `STAGE_MATERIAL_QUOTA_RERANK` | backend/src/services/materials/stage-materials-resolver.ts |
| `STAGE_MATERIAL_SEMANTIC_ORDER` | backend/src/services/materials/stage-materials-resolver.ts |
| `STAGE_MATERIAL_ZERO_REF_SUPPLEMENT` | backend/src/services/learning/generation/stage-enrichment.design-worker.ts |
| `WENFLOW_ALLOW_MULTI_INSTANCE` | backend/src/utils/instance-lock.ts<br>backend/src/modules/virtual-lab/autopilot.service.ts<br>backend/src/modules/virtual-lab/services/operation-receipt.service.ts |
| `WENFLOW_PROMPT_SUPPLEMENT` | backend/src/services/prompt-composer/index.ts |

## 6. 认证 / 注册 / 管理入口

| 变量 | 读取点 |
| --- | --- |
| `ADMIN_LOCALHOST_ONLY` | backend/src/core/runtime-network-policy.ts |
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
| `AI_CACHE_SESSION_HEADER` | backend/src/gateway/api-gateway/prefix-cache-policy.ts |
| `AI_CACHE_PROMPT_CACHE_KEY` | backend/src/gateway/api-gateway/prefix-cache-policy.ts |
| `AUDIT_CLEANUP_INTERVAL_HOURS` / `AUDIT_RETENTION_DAYS` | backend/src/services/platform/audit-cleanup.service.ts |
| `AI_REQUEST_TIMEOUT_MS` | backend/src/services/agents/agent-request-timeout.service.ts |
| `BOARD_DESIGN_DISABLED` | backend/src/services/ai-teaching/teaching-turn-engine.visuals.ts |
| `BOARD_DESIGNER_MODEL` | backend/src/services/ai-teaching/teaching-board-design.service.ts |
| `BOARD_VISUAL_CANVAS_TIMEOUT_MS` | backend/src/services/ai-teaching/visual-canvas-timeout.ts |
| `JUDGE_CALL_LOG_DISABLED` | backend/src/services/decision/judge-call-log.service.ts |
| `JUDGE_CHAT_DISABLED` / `JUDGE_CHAT_MODEL` / `JUDGE_CHAT_MAX_TOKENS` | backend/src/services/decision/providers/chat-structured.ts |
| `JUDGE_PROVIDERS` | backend/src/services/decision/judge.service.ts |
| `JSON_FIELD_STREAM_DISABLED` | backend/src/composers/json-field-streamer.ts |
| `LLM_GENERATE_MAX_PER_HOUR` | backend/src/routes/learning.helpers.ts |
| `LLM_PROVIDERS_CONFIG` | backend/src/config/models.config.ts（未设置时默认 `backend/config/llm-providers.json`；容器内指向 `/app/data/config/llm-providers.json`） |
| `LLM_STREAM_IDLE_TIMEOUT_MS` | backend/src/gateway/api-gateway/stream-watchdog.ts |
| `LLM_STREAM_TOTAL_TIMEOUT_MS` | backend/src/gateway/api-gateway/stream-watchdog.ts |
| `LOG_LEVEL` | backend/src/utils/logger.ts |
| `LOG_TRIAGE_DECISION_MODEL` | backend/src/services/admin/log-triage.service.ts |
| `LOG_TRIAGE_DISABLED` | backend/src/services/admin/log-triage.service.ts |
| `PRISMA_TX_MAX_RETRIES` | backend/src/utils/with-transaction.ts |
| `PRISMA_TX_MAX_WAIT_MS` | backend/src/utils/with-transaction.ts |
| `PRISMA_TX_TIMEOUT_MS` | backend/src/utils/with-transaction.ts |
| `RPM_QUEUE_WAIT_MS` | backend/src/gateway/api-gateway/index.ts |
| `SERVER_REQUEST_TIMEOUT_MS` | backend/src/config/server-timeouts.ts |

## 8. 虚拟学习者

| 变量 | 读取点 |
| --- | --- |
| `AUTOPILOT_CONCURRENCY_LIMIT` | backend/src/core/virtual-lab-settings.ts |
| `AUTOPILOT_PATH_WAIT_LIMIT_MS` | backend/src/modules/virtual-lab/autopilot.types.ts |
| `BLACKBOX_FLOW_MAX_PATH_SWITCHES` | backend/src/modules/virtual-lab/blackbox-runner.errors.ts |
| `BLACKBOX_PATH_MAX_RETRIES` | backend/src/modules/virtual-lab/blackbox-runner.errors.ts |
| `BLACKBOX_STAGE_RESULTS_MAX_BYTES` | backend/src/modules/virtual-lab/blackbox-runner.errors.ts |
| `BLACKBOX_STALE_COMMAND_MS` | backend/src/modules/virtual-lab/blackbox-runner.errors.ts |
| `ENABLE_VIRTUAL_DAY` / `VIRTUAL_DAY_TOKEN` | backend/src/bootstrap/virtual-day.ts |
| `ENABLE_VIRTUAL_LAB` | backend/src/config/virtual-lab.ts |
| `VIRTUAL_CONTROLLED_ERROR_ENABLED` | backend/src/skills/virtual-learner-shared/schemas.ts |
| `VIRTUAL_LAB_FINALIZE_TIMEOUT_MS` | backend/src/modules/virtual-lab/platform-user-adapter.ts |
| `VIRTUAL_LAB_STEP_TIMEOUT_MS` | backend/src/modules/virtual-lab/platform-user-adapter.ts |
| `VIRTUAL_LEARNER_PRESETS_FILE` | backend/src/modules/virtual-lab/builtin-learners/loader.ts |
| `VIRTUAL_LEARNER_RPM_SHARE` | backend/src/services/agents/rpm-limit-config.service.ts |
| `VIRTUAL_OPERATION_RECEIPT_TTL_MS` | backend/src/modules/virtual-lab/services/operation-receipt.service.ts |
| `VLAB_DAY_ADVANCE_TICK_MS` | backend/src/modules/virtual-lab/services/simulated-day-scheduler.ts |
| `VLAB_RECLAIM_INTERVAL_MINUTES` | backend/src/modules/virtual-lab/session-reclaim.service.ts |
| `VLAB_STALE_SESSION_FAST_MINUTES` | backend/src/modules/virtual-lab/session-reclaim.service.ts |
| `VLAB_STALE_SESSION_HOURS` | backend/src/modules/virtual-lab/session-reclaim.service.ts |

## 9. 知识图谱 / 复习 / 向量

| 变量 | 读取点 |
| --- | --- |
| `EMBEDDING_CACHE_DISABLED` | backend/src/services/embedding/embedding.service.ts |
| `EVIDENCE_V2_DISABLED` / `EVIDENCE_V2_PERCENT` / `EVIDENCE_V2_SALT` | backend/src/core/evidence-v2.ts |
| `KC_EMERGENT_CANDIDATES` | backend/src/services/ai-teaching/teaching-session-end.ts |
| `KC_EMERGENT_SEMANTIC` | backend/src/services/ai-teaching/emergent-kc-candidates.ts |
| `KC_EMERGENT_FEED_GATE` | backend/src/utils/emergent-kc-feed-gate-shared.ts |
| `KC_EMERGENT_FEED_GATE_CACHE_TTL_MS` / `KC_EMERGENT_FEED_GATE_CACHE_MAX_ENTRIES` | backend/src/utils/emergent-kc-feed-gate-cache.ts |
| `KC_EMERGENT_FEED_GATE_DEADLINE_MS` | backend/src/utils/emergent-kc-feed-gate.ts |
| `KC_EMERGENT_CAPTURE_RACE_LOOKBACK_MS` / `KC_EMERGENT_CAPTURE_RACE_PENDING_AFTER_MS` | backend/src/utils/emergent-kc-capture-race.ts |
| `KC_PROMOTION_ALLOW_REAL` | backend/src/services/learner/KcPromotionService.ts |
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
| `MATERIAL_BRIEF_WARM_DISABLED` / `MATERIAL_BRIEF_WARM_FORCE` | backend/src/services/materials/path-material-brief.service.ts |
| `MATERIAL_COLLECT_FAST_INGEST` | backend/src/skills/path-material-collect/index.ts |
| `MATERIAL_MAX_UNCOMPRESSED_BYTES` | backend/src/services/materials/document-parser.types.ts |
| `MATERIAL_FIT_GATE_DISABLED` | backend/src/services/materials/material-fit.service.ts |
| `MATERIAL_FIT_GATE_FAIL_OPEN` | backend/src/services/materials/material-fit.service.ts |
| `MATERIAL_FIT_GATE_FORCE` | backend/src/services/materials/material-fit.service.ts |
| `MATERIAL_FIT_GATE_MIN_SCORE` | backend/src/services/materials/material-fit.service.ts |
| `MATERIAL_FIT_GATE_TIMEOUT_MS` | backend/src/services/materials/material-fit.service.ts |
| `MATERIAL_GATE_REJECT_GENRES` | backend/src/services/materials/material-quality-gate.ts |
| `MATERIAL_QUALITY_GATE_FORCE` | backend/src/services/materials/material-quality-gate.ts |
| `MATERIAL_RANK_DECISION_DISABLED` | backend/src/services/materials/material-selection.service.ts |
| `MATERIAL_RANK_DECISION_MODEL` | backend/src/services/materials/material-selection.service.ts |
| `MATERIAL_RANK_DECISION_TIMEOUT_MS` | backend/src/services/materials/material-selection.service.ts |
| `MATERIAL_RERANK_GATE_DISABLED` | backend/src/services/materials/material-rerank.service.ts |
| `MATERIAL_RERANK_GATE_MIN_SCORE` | backend/src/services/materials/material-rerank.service.ts |
| `MATERIAL_RERANK_GATE_TIMEOUT_MS` | backend/src/services/materials/material-rerank.service.ts |
| `MATERIAL_SUPPLEMENT_SYNC_BUDGET_MS` | backend/src/services/ai-teaching/teaching-supplement.service.ts |
| `MATERIAL_UPLOAD_DIR` | backend/src/services/materials/material-store.ts |
| `MATERIAL_UPLOAD_INJECTION_DISABLED` | backend/src/services/materials/material-pack.builder.ts |
| `MATERIAL_USAGE_CACHE_TTL_MS` | backend/src/services/materials/material-usage.service.ts |
| `MATERIAL_USER_QUOTA_BYTES` | backend/src/services/materials/material-upload.service.ts |
| `TOPIC_PACK_ALLOWED_ROOTS` | backend/src/services/topic-pack/topic-pack-sync.service.ts |

## 11. 已声明、但值得复查的变量

`SAFE_HTTP_ALLOW_PRIVATE_NETWORK` 已在 `backend/.env.example` 中改为注释态：
`docker-start.sh` 会复制该文件为 `backend/.env`，写死 `true` 会让生产容器继承开发放行姿态；
`docker-compose.yml` 已显式钉死 `false`。

---

## 相关文档

- [DEPLOYMENT.md](../../DEPLOYMENT.md)：环境要求、启动方式与配置说明
- [ADMIN_OPERATIONS_MANUAL.md](./ADMIN_OPERATIONS_MANUAL.md)：管理后台路由架构、页面职责、运营 SOP、高风险操作与初始管理员配置
- [设计文档索引](../README.md)：全量文档导航与格式约定
