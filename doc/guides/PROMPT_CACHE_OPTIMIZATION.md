# Prompt 缓存优化设计

> 类型：活规范（prompt 缓存架构、稳态缓存率预期、运维配置与遥测护栏）｜索引见 [doc/README.md](../README.md)。
> 摘要：平台 LLM 调用链的 prompt 缓存架构、各技能稳态缓存率预期、输出预算与运维配置。

- 范围：平台 LLM 调用链的 prompt 缓存架构、各技能稳态缓存率预期、输出预算与运维配置
- 口径权威：本文缓存率一律采用 `Σ promptCacheHitTokens / Σ promptTokens`（下称 hit/pt），见 §3.1

## 1. 背景与机制

LLM 网关侧的前缀缓存（prefix caching）按**请求消息序列的字节前缀**复用 KV 缓存：
两次请求的消息序列从第一条开始逐字节比对，公共前缀部分直接复用已算好的 KV，
不重复计算。由此推论出三条工程约束：

1. 前缀匹配是**字节级、从第一条消息开始**——序列中任何一个位置的字节不同，
   该位置之后全部作废；
2. **会话内恒定的内容必须放最前**（system），**逐回合变化的必须放最后**（最后一条
   user 消息）；
3. 缓存命中的收益是 TTFT 与上游算力，是否折算为成本节省取决于通道计价模式
   （有缓存折扣档的计价才省钱）。

## 2. 平台缓存架构

平台缓存优化分两层：应用侧负责「把可缓存的组装成稳定前缀」，通道侧负责「让同类
请求落到已暖的实例上」。

### 2.1 消息组装层（应用侧）

所有 skill 调用经网关组装为如下消息序列：

```
[ system(角色+课堂/会话稳定上下文) , …history(真 message 追加式) , user(动态载荷) ]
```

要点：

- **稳定上下文前置**：会话/任务/路径内恒定的大块（`teaching-turn` 的 `scenario`/`learner` 主体与课内恒定条件条款、`simulation-learn-turn` 的人设/故事/任务/记忆、`simulation-epistemic-grounding` 的画像/任务、`path-task-design` 的 7 个路径常量与路径级条件条款）在 wire 层并入 `system` 尾部；逐回合/逐阶段必变的动态块（`learnerLiveState`、`materialVisibilityIssue`、`recentEvents`、`latestLearnerMessage`、动态条件条款、单阶段 `milestone` 等）只留在最后一条 `user` 消息。
- **课内前缀冻结**：`teaching-turn` 首轮将稳定画像、诊断洞察与学习预测按 `taskId` 冻结至 `sessionArtifacts.frozenTeachingPrefix`，同课 Turn 2+ 直接复用（`liveState`/`taskDifficulty` 仍每轮新鲜并走动态尾），消除 60s 快照刷新打穿 `system` 缓存。
- **折叠通道 `system` 置顶**：`supportsSystemRole: false` 时，若首条历史是 `assistant`（如课堂开场白），`foldSystemMessagesIntoUser` 将 `system` 置顶为独立首条 `user`，保证跨会话共享静态系统前缀。
- **应用层去重与瘦身门禁闭环**：`DashboardGuidanceSnapshotService` 按投影输入指纹跳过非手动背靠背重复刷新（剔除易变 `path.updatedAt`）；`slimPromptCallRow` 保留 `topKeys` 供 `npm --prefix backend run prompts:payload-prefix:check:strict` 校验完整键序；网关执行链在 `llm_execution_attempts.metadata` 记录 `wireSystemHash`/`wireHeadHash`/`wireHeadRole`（写入点见 `backend/src/gateway/api-gateway/attempt-telemetry.ts`）便于单渠道下直查前缀漂移。
- **历史是真 message、追加式**：每回合只在序列尾部追加 assistant/user 两条消息，
  不重排、不改写历史——保证上回合的前缀是本回合前缀的严格前缀。
- **churn 键不进 system**：会随时变的配置键进入 system 会把当回合缓存全部打穿，收益为负，固定放载荷尾部。
- `goal-conversation` 的 `userPayload` 键序为 `task` →（可选 `uploadedMaterials` / `topicScopeNote` / `topicScope` / `topicAtlas`）→ `conversationContext`（追加式）→ `userInput` → `state`（易变块全在尾部），已按上述约束优化到位。

### 2.2 通道层（会话亲和）

网关执行链支持注入会话亲和头（`backend/.env`：`AI_CACHE_SESSION_HEADER=x-opencode-session`，
未设置时零行为变化；`prefix-cache-policy.ts` 构造，`request-body-builder.ts` 展开到上游请求头）：

```ts
// backend/src/gateway/api-gateway/prefix-cache-policy.ts（buildCacheAffinityHeaders）
return cacheSessionHeader ? { [cacheSessionHeader]: resolveCacheSessionKey(context) } : {};
```

会话键取值：

| 调用形态 | 会话键 | 效果 |
|---|---|---|
| 有会话（goal 对话、课堂） | `conversationId` | 同会话所有轮次粘到同一上游实例 → 轮间满命中 |
| 仿真（`sourceEntry='simulation'`） | `vlsess:<sessionId>`（虚拟会话 id，跨任务稳定；无 sessionId 时回落常规链） | 同一虚拟学习者的所有调用共享暖前缀 |
| 无会话批跑（评测等） | `agentId`（即 skill 名） | 同 skill 批量调用共享暖前缀 |
| 兜底 | `'wenflow-global'` | 极少数无身份调用 |

注意：亲和头只对支持该机制的通道有意义。**切换渠道供应商时必须重新验证命中率**（可用 `npm --prefix backend run verify:kv-prefix-cache`）——
不具备实例级前缀保留能力的渠道（典型：多机轮询的转售池）连字节相同的背靠背请求都
无法命中，亲和头无效。

### 2.3 前缀缓存铁律（评审清单）

改动任何 prompt 组装代码时逐条检查：

- [ ] 逐回合变化的内容是否全部位于最后一条消息？
- [ ] 会话恒定的内容是否全部位于第一条 system 消息？
- [ ] 历史是否追加式（无重排/改写/截断头部）？
- [ ] 有没有新引入的随机量（时间戳、uuid、随机排序）进入前缀？
- [ ] 发布新 prompt 版本会更换 `systemPromptHash`——所有进行中会话的首轮缓存会失效，
      避免在高峰期批量发布。

## 3. 稳态缓存率预期与输出预算

### 3.1 统计口径

- 命中率 = `Σ promptCacheHitTokens / Σ promptTokens`（每调用粒度求和后相除）。
- 禁止使用 `hit / (hit + miss)`：当上游通道未上报 `miss` 字段时，分母会塌缩为 `hit`，产生虚高的 100% 假数。
- 判定通道是否如实上报：按天统计「有 `hit` 的行中 `miss > 0` 占比」，占比骤降即表示字段塌缩。

### 3.2 各技能稳态缓存率预期（支持会话亲和的标准通道）

缓存共享遵循三层模型：**会话内（同 `conversationId`）轮间满命中**；**跨账号共享公共前缀**（`system` + 通用 scaffold，流量越密命中越高）；**跨技能天然隔离**（`system` 不同，字节前缀不匹配）。

| 技能 / 形态 | 稳态聚合命中率预期 | 首轮特征 | 轮 2 起特征与说明 |
|---|---|---|---|
| `goal-conversation` | **75% ~ 90%** | 池热时可达 90%+（共享公共前缀）；池冷时 0% | 轮 2 起满命中公共前缀与历史，波动主要取决于对话轮数 |
| `teaching-turn` | **58% ~ 72%** | 0%（任务级稳定上下文不跨会话共享） | 轮 2 起命中 85%~98%；单轮约 40% 为新鲜交互内容，属设计上限 |
| 长上下文单发技能（`path-planning` 等） | **0% ~ 30%** | 取决于公共前缀热度 | 单次调用无轮间累加，主要依赖并发流量复用公共前缀 |
| 短 prompt 单发技能（`profile-adaptive-copy` 等） | **0% ~ 15%** | 0% | 无长稳定前缀可缓存，属正常 |

> 成本结构提示：在带前缀缓存折扣的计价通道下，输出 token 是主要成本构成（约占 70%+），而输入缓存命中率是压缩输入成本的主杠杆。

### 3.3 输出预算地板（64k）

所有 skill 的 `maxTokens` 统一声明为 **64000**（`prompts/core/*.yaml` 经编译写入 DB ACTIVE 行）。
`maxTokens` 是上限而非目标——抬高不增加正常输出成本，但可消除大 JSON 技能（如 `path-planning`、`teaching-wrapup`）因推理或长输出导致的 `finishReason='length'` 截断。

- **例外**：`teaching-board-design`（`prompts/skill.teaching-board-design.md`）不在文件内声明 `maxTokens`，运行时由 `generationOverride` 固定为 **64000**（`backend/src/services/ai-teaching/teaching-board-design.service.ts`），与 core 文件的 64k 上限一致。
- **路由缺省值区分**：模型注册表里的 `defaultMaxTokens`（32768）仅在各层均未声明 `maxTokens` 时兜底；skill 生效预算以 64000 为准。
- **截断判定**：`finishReason='length' 且 completionTokens = maxTokens`。

## 4. 运维与配置

### 4.1 配置开关

| 配置 | 位置 | 说明 |
|---|---|---|
| `AI_CACHE_SESSION_HEADER` | `backend/.env` | 设为通道要求的会话头名即启用亲和注入；删除或留空即关闭，无其他行为变化（亲和键按 `vlsess:<sessionId>` / `conversationId` / `sessionId` / `path:<pathId>` / `agentId` 解析） |
| `AI_CACHE_PROMPT_CACHE_KEY` | `backend/.env` | 设为 `1` 时向请求体注入 OpenAI 标准 `prompt_cache_key`（默认关闭） |
| `promptCacheMode` | `backend/config/llm-providers.json`（provider/model 级） | 可选 `implicit`（默认）\| `openai_key`（自动注入 `prompt_cache_key`）\| `anthropic_breakpoints`（为 `system` 与多轮历史尾边界标注 `cache_control: { type: 'ephemeral' }`） |
| skill 级路由（key/endpoint/model/参数） | admin → Skill 目录 → 页头「批量模型配置」（单技能在详情「运行时」） | 链路技能统一配置；覆盖率矩阵高亮「未配置=平台默认」，批量套用带审计 |

`skill_model_configs` 是运行时绑定层：路由（endpoint/key）、模型（tier/model/thinking/effort）、
参数覆盖（`paramOverrides`：temperature/topP/maxTokens，逐字段继承/覆盖）。**运行时路由只读裸 `skillId` 行**（`skill:` 前缀行是
展示名，PUT 会拒绝写入）。`endpoint` 必须带 scheme。生效值与来源以管理端 GET 投影为准
（`generationParams.sources`）。兜底链（`fallbackChain`）已于 2026-11-04 下线：字段即使传入也忽略、不落库。详见 `doc/architecture/MODEL_GATEWAY_DESIGN.md`。

### 4.2 路由配置四个坑

1. `skill_model_configs` 运行时路由只读**裸 `skillId` 行**；带 `skill:` 前缀的同名行是
   展示名，写入不生效。
2. skill 级 `endpoint` 必须带 scheme（`http://…`），executor 自动补 `/v1/chat/completions`；
   无 scheme 时调用报 `NETWORK_POLICY_BLOCKED「URL 格式无效」`。
3. `backend/.env` 新增变量需重启后端才生效——改完 env 后重跑 `npm run dev`（或 `node backend/restart.mjs`）。
4. **聚合网关严禁盲目开启原生 `supportsSystemRole: true`**（2026-12-28 实测护栏）：多渠道异常代理下发送原生 `role: 'system'` 曾导致 `prompt_tokens` 暴涨 **2–3×**（3,381 → 6,698–10,164）；保持 `supportsSystemRole: false` 折叠形态在干净上游同样实现 **98.4%（3328/3381）** KV 命中且零额外 token 损耗。

### 4.3 遥测护栏（建议告警项）

数据源 `llm_execution_attempts`：

| 告警 | 条件 | 含义 |
|---|---|---|
| 缓存字段塌缩 | `promptCacheMissTokens=0 且 hit>0 且 pt-hit>1000` 行数突增 | 通道停止上报 miss，命中率统计将失真 |
| 输出截断（变体退化） | `finishReason='length' 且 completionTokens=该 skill maxTokens` | 通道返回了输出量异常的模型变体，大 JSON 技能（`path-planning`、`session-wrapup` 等）可能组装失败 |
| 命中率跌破基线 | `goal-conversation` 日聚合 < 60% | 亲和头失效 / 通道切换未复测 / 池冷 |

## 5. 边界与注意

- **首轮冷启**：每个新会话首轮无会话内前缀可命中；低流量时段或刚切换 key 后，首轮全价属预期。
- **发布 prompt 版本**会更换 `systemPromptHash`，所有进行中会话首轮缓存失效一次。
- **模型变体校验**：挂载新通道或新 skill 路由时，建议先跑一次 `path-planning` 冒烟，确认大 JSON 输出无截断。
- **渠道差异**：不具备实例级前缀保留能力的转售池通道无法命中前缀缓存，切换渠道时请重新实测，勿直接沿用本文预期值。

---

## 相关文档

- [PROMPT_ADJUSTMENT_GUIDE.md](./PROMPT_ADJUSTMENT_GUIDE.md)：提示词调整的操作动线、字段与模型调整、验证步骤
- [MODEL_GATEWAY_DESIGN.md](../architecture/MODEL_GATEWAY_DESIGN.md)：网关 SSOT：模型注册表、路由解析、生成参数、可靠性与传输层的现行规则
- [设计文档索引](../README.md)：全量文档导航与格式约定
