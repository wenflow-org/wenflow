# 运行期环境变量登记（未进 .env.example 的部分）

> 生成于 2026-12-08 审计：扫描 `backend/src/**`（排除测试）里 `process.env.X` 的读取点，
> 与 `backend/.env.example`、`backend/.env.production.example` 的声明做差集。
> 目的：让「生产代码读了、但示例文件没写」的开关可见，而不是让它们靠口口相传。
>
> 纪律：**这里只登记，不删开关**。新增变量请同时写进本文件对应分组；
> 危险开关（可关闭安全/审计/质量门）在表内标 ⚠，生产默认必须为空。

## 危险开关（生产环境必须留空）

| 变量 | 影响 | 读取点 |
| --- | --- | --- |
| `KC_PROMOTION_ALLOW_REAL` | 允许对真实用户执行概念晋升，会改真实学习者数据 | backend/src/services/learner/KcPromotionService.ts |
| `LOG_TRIAGE_DECISION_MODEL` | 启用决策模型做日志归因 | backend/src/services/admin/log-triage.service.ts |
| `MATERIAL_FIT_GATE_FORCE` | 强制放行不匹配目标的资料 | backend/src/services/materials/material-fit.service.ts |
| `MATERIAL_QUALITY_GATE_FORCE` | 强制放行未过质量闸门的资料 | backend/src/services/materials/material-quality-gate.ts |
| `PATH_EVAL_BYPASS_GATES` | 路径评审绕过质检闸门 | backend/src/skills/path-planning/index.ts |
| `PROMPT_OVERRIDE` | 临时覆盖提示词，绕过发布流程 | backend/src/scripts/probe-goal-chip-vs-confirm.ts |
| `RESPONSE_TRIAGE_DECISION` | 启用决策模型做响应分诊（同上） | backend/src/services/learning/response-triage.ts |
| `SKIP_PERMISSIONS_AUDIT` | 跳过敏感存储权限审计，启动不再校验文件权限 | backend/src/bootstrap/runtime-policy.ts |
| `TEACHING_ARGUMENT_TASK_DECISION` | 启用决策模型做论证判别（adapter 当前零生产调用者，见审计） | backend/src/services/ai-teaching/teaching-argument-task.ts |
| `TEACHING_PRECHECK_DECISION` | 启用决策模型做课前检查 | backend/src/services/ai-teaching/teaching-precheck.service.ts |
| `USE_COMPILED_PROMPT` | 启用编译态提示词（覆盖运行时 ACTIVE） | backend/src/scripts/probe-confirm-intent.ts |
| `VIRTUAL_PATH_REVIEW_EXPERIMENT` | 开启路径评审的实验分支 | backend/src/services/learning/generation/path-generation.core.ts |
| `WENFLOW_ALLOW_MULTI_INSTANCE` | 关闭单实例锁：限流/调度互斥失效，仅调试 | backend/src/utils/instance-lock.ts<br>backend/src/virtual-lab/autopilot.service.ts |
| `WENFLOW_TWO_STAGE_TEACHING` | 切到两阶段教学的实验实现 | backend/src/skills/teaching-turn/index.ts |

## 安全策略 / 路径 / 部署

| 变量 | 读取点 |
| --- | --- |
| `CORE_FILES_DIR` | backend/src/services/prompt-lab/core-file-loader.ts |
| `ORCHESTRATION_DIR` | backend/src/scripts/verify-orchestration-edit-side.ts<br>backend/src/scripts/verify-orchestration-http.ts<br>backend/src/services/field-routing/orchestration-file.ts |
| `PROMPTS_DIR` | backend/src/composers/prompt-files/loader.ts |
| `SAFE_HTTP_DNS_CACHE` | backend/src/utils/safe-http.ts |
| `SKILLS_FILE` | backend/src/services/skill-registry/skills-file.ts |
| `SKILLS_FILE_DISABLED` | backend/src/bootstrap/gateway.ts<br>backend/src/routes/admin/skills.ts<br>backend/src/services/agent-manifest.service.ts |
| `TELEMETRY_DATABASE_URL` | backend/src/config/telemetry-database.ts<br>backend/src/scripts/migrate-telemetry-db.ts<br>backend/src/services/log-retention.service.ts |
| `WENFLOW_RUNTIME_DIR` | backend/src/utils/instance-lock.ts |
| `WENFLOW_SERVICE_ACCOUNT` | backend/src/services/sensitive-storage-permissions.service.ts |

## 教学回合 / 提示词

| 变量 | 读取点 |
| --- | --- |
| `LESSON_CONTRACT_ENFORCE` | backend/src/services/ai-teaching/SessionFinalizationService.ts<br>backend/src/services/ai-teaching/lesson-contract.ts<br>backend/src/services/ai-teaching/teaching-turn-evaluation.ts |
| `LESSON_PHASE_PROTOCOL` | backend/src/services/ai-teaching/teaching-turn-engine.ts<br>backend/src/services/ai-teaching/teaching-turn-preparation.ts |
| `OPENING_GENERATION_TIMEOUT_MS` | backend/src/services/ai-teaching/teaching-session-views.ts |
| `PAYLOAD_COMPACT_JSON` | backend/src/composers/prompt-composer.ts<br>backend/src/skills/profile-adaptive-copy/index.ts |
| `PAYLOAD_PREFIX_TAKE`（仅脚本） | backend/src/scripts/check-payload-prefix-stability.ts |
| `PROMPT_DEBUG_ENVELOPE` | backend/src/routes/ai-teaching.routes.helpers.ts |
| `PROMPT_HOT_RELOAD` | backend/src/services/prompt-hot-reload.service.ts |
| `PROMPT_OVERRIDE` ⚠ | backend/src/scripts/probe-goal-chip-vs-confirm.ts |
| `TEACHING_ARGUMENT_TASK_DECISION` ⚠ | backend/src/services/ai-teaching/teaching-argument-task.ts |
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
| `TEACHING_PRECHECK_DECISION` ⚠ | backend/src/services/ai-teaching/teaching-precheck.service.ts |
| `TEACHING_SCHEMA_HYPOTHESIS_TIMEOUT_MS` | backend/src/services/ai-teaching/teaching-schema-hypothesis.ts |
| `TEACHING_TEMPORAL_LONG_GAP_DAYS` | backend/src/services/ai-teaching/TeachingContextBuilder.ts |
| `TEACHING_VISUAL_ENABLED` | backend/src/scripts/vision-context-acceptance.ts<br>backend/src/services/ai-teaching/teaching-visual.service.ts |
| `TEACHING_VISUAL_MAX_PER_SESSION` | backend/src/services/ai-teaching/teaching-visual.service.ts |
| `TEACHING_VISUAL_MAX_PER_TASK` | backend/src/services/ai-teaching/teaching-visual.service.ts |

## 其他运行期开关

| 变量 | 读取点 |
| --- | --- |
| `APP_TIMEZONE` | backend/src/services/time/day-boundary.ts |
| `DEADLINE_PACE_TICK_MS` | backend/src/services/learner/deadline-pace-scheduler.ts |
| `ENABLE_RETIRED_ACCEPTANCE_EVIDENCE` | backend/src/skills/teaching-turn/teaching-turn.normalizers.ts |
| `GOAL_CONVERSATION_MAX_PER_HOUR` | backend/src/routes/goal-conversation.ts |
| `PATH_AGENT_REQUEST_TIMEOUT_MS` | backend/src/services/agentRequestTimeout.service.ts |
| `PATH_EVAL_BYPASS_GATES` ⚠ | backend/src/skills/path-planning/index.ts |
| `PROGRESSIVE_STAGE_DESIGN` | backend/src/services/learning/generation/progressive-design.ts |
| `RESPONSE_TRIAGE_DECISION` ⚠ | backend/src/services/learning/response-triage.ts |
| `SEMANTIC_FREEZE_MAX_BYTES` | backend/src/services/prompt-lab/semantic-freeze-judge.ts |
| `SKIP_PERMISSIONS_AUDIT` ⚠ | backend/src/bootstrap/runtime-policy.ts |
| `STAGE_MATERIAL_QUOTA_RERANK` | backend/src/services/learning/generation/stage-enrichment.design-worker.ts |
| `STAGE_MATERIAL_SEMANTIC_ORDER` | backend/src/services/learning/generation/stage-enrichment.design-worker.ts |
| `STAGE_MATERIAL_ZERO_REF_SUPPLEMENT` | backend/src/services/learning/generation/stage-enrichment.design-worker.ts |
| `TRIAGE_CASE_DIR`（仅脚本） | backend/src/scripts/eval-systemone.ts --eval=triage-v2 |
| `TRIAGE_RETRIES`（仅脚本） | backend/src/scripts/eval-systemone.ts --eval=triage-v2 |
| `USE_COMPILED_PROMPT` ⚠ | backend/src/scripts/probe-confirm-intent.ts |
| `WENFLOW_ALLOW_MULTI_INSTANCE` ⚠ | backend/src/utils/instance-lock.ts<br>backend/src/virtual-lab/autopilot.service.ts |
| `WENFLOW_PROMPT_SUPPLEMENT` | backend/src/services/prompt-composer/index.ts |
| `WENFLOW_TWO_STAGE_TEACHING` ⚠ | backend/src/skills/teaching-turn/index.ts |

## 认证 / 注册 / 管理入口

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

## 网关 / 模型 / 超时 / 日志

| 变量 | 读取点 |
| --- | --- |
| `AI_CACHE_SESSION_HEADER` | backend/src/gateway/api-gateway/executor.ts |
| `AI_REQUEST_TIMEOUT_MS` | backend/src/services/agentRequestTimeout.service.ts |
| `BOARD_DESIGN_DISABLED` | backend/src/services/ai-teaching/teaching-turn-engine.visuals.ts |
| `BOARD_DESIGNER_MODEL` | backend/src/services/ai-teaching/teaching-board-design.service.ts |
| `DASHSCOPE_API_KEY`（仅脚本） | backend/src/scripts/eval-goal-material/answerability.ts<br>backend/src/scripts/eval-goal-material/gate.ts |
| `LLM_GENERATE_MAX_PER_HOUR` | backend/src/routes/learning.helpers.ts |
| `LLM_PROVIDERS_CONFIG` | backend/src/config/models.config.ts |
| `LLM_STREAM_TOTAL_TIMEOUT_MS` | backend/src/gateway/api-gateway/executor.ts |
| `LOG_LEVEL` | backend/src/utils/logger.ts |
| `LOG_TRIAGE_DECISION_MODEL` ⚠ | backend/src/services/admin/log-triage.service.ts |
| `LOG_TRIAGE_DISABLED` | backend/src/services/admin/log-triage.service.ts |
| `PRISMA_TX_MAX_RETRIES` | backend/src/utils/with-transaction.ts |
| `PRISMA_TX_MAX_WAIT_MS` | backend/src/utils/with-transaction.ts |
| `PRISMA_TX_TIMEOUT_MS` | backend/src/utils/with-transaction.ts |
| `QWEN_RERANK_MODEL`（仅脚本） | backend/src/scripts/eval-goal-material/answerability.ts |
| `QWEN_RERANK_URL`（仅脚本） | backend/src/scripts/eval-goal-material/answerability.ts |
| `RPM_QUEUE_WAIT_MS` | backend/src/gateway/api-gateway/index.ts |
| `SERVER_REQUEST_TIMEOUT_MS` | backend/src/config/server-timeouts.ts |
| `SYSTEMONE_API_KEY`（仅脚本） | backend/src/scripts/eval-decision.ts --eval=wholeflow<br>backend/src/scripts/eval-jevbench-public.ts<br>backend/src/scripts/eval-systemone.ts --eval=cognition |
| `SYSTEMONE_AUTH_STYLE`（仅脚本） | backend/src/scripts/eval-decision.ts --eval=wholeflow<br>backend/src/scripts/eval-jevbench-public.ts<br>backend/src/scripts/eval-systemone.ts --eval=triage-v2 |
| `SYSTEMONE_BASE_URL`（仅脚本） | backend/src/scripts/eval-decision.ts --eval=wholeflow<br>backend/src/scripts/eval-jevbench-public.ts<br>backend/src/scripts/eval-systemone.ts --eval=cognition |
| `SYSTEMONE_MODEL`（仅脚本） | backend/src/scripts/eval-decision.ts --eval=wholeflow<br>backend/src/scripts/eval-jevbench-public.ts<br>backend/src/scripts/eval-systemone.ts --eval=cognition |
| `SYSTEMONE_TAG`（仅脚本） | backend/src/scripts/eval-decision.ts --eval=wholeflow |
| `TRIGGER_POLL_TIMEOUT_MS`（仅脚本） | backend/src/scripts/trigger-path-generation.ts |
| `TRIGGER_USER_ID`（仅脚本） | backend/src/scripts/trigger-path-generation.ts |

## 虚拟学习者

| 变量 | 读取点 |
| --- | --- |
| `AUTOPILOT_CONCURRENCY_LIMIT` | backend/src/services/virtual-lab-settings.service.ts |
| `AUTOPILOT_PATH_WAIT_LIMIT_MS` | backend/src/virtual-lab/autopilot.types.ts |
| `BLACKBOX_FLOW_MAX_PATH_SWITCHES` | backend/src/virtual-lab/blackbox-runner.errors.ts |
| `BLACKBOX_PATH_MAX_RETRIES` | backend/src/virtual-lab/blackbox-runner.errors.ts |
| `BLACKBOX_STALE_COMMAND_MS` | backend/src/virtual-lab/blackbox-runner.errors.ts |
| `VIRTUAL_LAB_FINALIZE_TIMEOUT_MS` | backend/src/virtual-lab/platform-user-adapter.ts |
| `VIRTUAL_LAB_STEP_TIMEOUT_MS` | backend/src/virtual-lab/platform-user-adapter.ts |
| `VIRTUAL_LEARNER_PRESETS_FILE` | backend/src/virtual-lab/builtin-learners/loader.ts |
| `VIRTUAL_LEARNER_PROXY_CONFIRM` | backend/src/coordinators/simulation.execution.step.ts |
| `VIRTUAL_LEARNER_RPM_SHARE` | backend/src/services/rpm-limit-config.service.ts |
| `VIRTUAL_OPERATION_RECEIPT_TTL_MS` | backend/src/services/virtual-lab/operation-receipt.service.ts |
| `VIRTUAL_PATH_MAX_REPLANS` | backend/src/coordinators/simulation.path-phase.ts |
| `VIRTUAL_PATH_REVIEW_EXPERIMENT` ⚠ | backend/src/services/learning/generation/path-generation.core.ts |
| `VLAB_DAY_ADVANCE_TICK_MS` | backend/src/services/virtual-lab/simulated-day-scheduler.ts |
| `VLAB_RECLAIM_INTERVAL_MINUTES` | backend/src/virtual-lab/session-reclaim.service.ts |
| `VLAB_STALE_SESSION_FAST_MINUTES` | backend/src/virtual-lab/session-reclaim.service.ts |
| `VLAB_STALE_SESSION_HOURS` | backend/src/virtual-lab/session-reclaim.service.ts |

## 知识图谱 / 复习 / 向量

| 变量 | 读取点 |
| --- | --- |
| `EMBEDDING_CACHE_DISABLED` | backend/src/services/embedding/embedding.service.ts |
| `KC_PROMOTION_ALLOW_REAL` ⚠ | backend/src/services/learner/KcPromotionService.ts |
| `KC_PROMOTION_ENABLED` | backend/src/services/learner/KcPromotionService.ts |
| `KC_PROMOTION_MODE` | backend/src/services/learner/KcPromotionService.ts |
| `REVIEW_DAILY_LOAD_LIMIT` | backend/src/services/memory/review-quota.service.ts |

## 资料采集与质量闸门

| 变量 | 读取点 |
| --- | --- |
| `GOAL_MATERIAL_RANK_CACHE_TTL_MS` | backend/src/services/learning/goal-material-summaries.service.ts |
| `MATERIAL_COLLECTION_DISABLED` | backend/src/coordinators/path.coordinator.materials.ts |
| `MATERIAL_COLLECTION_MODE` | backend/src/coordinators/path.coordinator.ts |
| `MATERIAL_COLLECTION_TIMEOUT_MS` | backend/src/coordinators/path.coordinator.materials.ts |
| `MATERIAL_FIT_GATE_DISABLED` | backend/src/services/materials/material-fit.service.ts |
| `MATERIAL_FIT_GATE_FAIL_OPEN` | backend/src/services/materials/material-fit.service.ts |
| `MATERIAL_FIT_GATE_FORCE` ⚠ | backend/src/services/materials/material-fit.service.ts |
| `MATERIAL_FIT_GATE_MIN_SCORE` | backend/src/services/materials/material-fit.service.ts |
| `MATERIAL_FIT_GATE_TIMEOUT_MS` | backend/src/services/materials/material-fit.service.ts |
| `MATERIAL_GATE_REJECT_GENRES` | backend/src/services/materials/material-quality-gate.ts |
| `MATERIAL_QUALITY_GATE_FORCE` ⚠ | backend/src/services/materials/material-quality-gate.ts |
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

## 已声明、但值得复查的变量

`SAFE_HTTP_ALLOW_PRIVATE_NETWORK` 已在 `backend/.env.example` 中改为注释态：
`docker-start.sh` 会复制该文件为 `backend/.env`，写死 `true` 会让生产容器继承开发放行姿态；
`docker-compose.yml` 已显式钉死 `false`。
