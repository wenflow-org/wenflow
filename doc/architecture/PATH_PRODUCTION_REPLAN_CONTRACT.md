# 路径生产与重排契约

> 类型：活规范（路径生产与 replan / regenerate 重调的输入输出约定、重调模式与拦截规则）｜索引见 [doc/README.md](../README.md)。
> 摘要：路径生产与 replan/regenerate 重调的输入输出约定、重调模式与拦截规则。

## 1. 适用范围

仅覆盖路径生产链路：

- `goal-conversation -> PathCoordinator (path-agent) -> learningService.generateLearningPath -> path-generation.core.ts -> skill:path-planning -> learning_paths/milestones/subtasks`

不包含教学会话、summary、session-evaluation 等其他场景。

## 2. 统一输出约定（path-agent）

path-agent 返回遵循 `agent-output-v1`：

- `userVisible`
- `internal.core`
  - `stage`
  - `confidence`
  - `isCompleted`
- `internal.ext.path`
  - `path`
  - `totalMilestones`
- `renderHints`
- `schemaVersion`
- `metadata`

兼容期保留 legacy 顶层字段 `path` 与 `internal.path`。

## 3. 输入透传约定（路径生成）

learning.service 调用 path-agent 时，除基础字段外需透传：

- `structuredData`
- `confirmedProposal`
- `confidenceScores`
- `conversationHistory`
- `metadata.totalWeeks`（可选）

## 4. Anderson 标注策略

- 标注字段来源为确定性函数 `generateDisplayLabel`（由 `knowledgeType × cognitiveLevel` 查 `DISPLAY_LABEL_MAP` 产出 `displayLabel`）。
- 标注失败采用 fail-open：路径继续生成，不因标注失败中断。

## 5. existingPathId 覆写策略

当传入 `existingPathId` 时：

1. 更新 path 主记录
2. 删除该 path 下旧 milestones（级联删除 subtasks）
3. 按新结果重建 milestones/subtasks

保证同一路径 ID 下不会混入旧结构残留。

## 6. 重调能力（现行实现）

服务与路由契约：

- `POST /api/learning/paths/:pathId/replan`（学习者侧/管理侧：课后建议调整）
- `POST /api/learning/paths/:pathId/regenerate`（用户侧：补充说明重新生成 / 失败重试）

### 6.1 现行模式

| 模式 | 状态 | 语义 |
|---|---|---|
| `regenerate`（无学习进度） | 支持 | 整路径覆盖重建（replace-path）：删除旧 milestones 重建 |
| `regenerate`（有 `completed`、无 `in_progress`） | 支持 | 收敛为 replan-stage：重设计当前活动阶段、保留已完成；带 `fromStageNumber` 时转为从该阶段起的多阶段重排 |
| `regenerate` + `mode=rebuild-all` | 支持 | 显式「整条重来」：即使有 `completed` 也走 replace-path 整建（旧课堂/记录孤儿化保留在库）；入口预检：有 `in_progress` 且存在未结束课堂 → 409 `PATH_MUTATION_HAS_IN_PROGRESS`（带课堂清单）；没有挡路课堂时入口放行，但 core 的 replace-path 安全闸门仍把 `in_progress` 视为阻断状态（`PATH_MUTATION_HAS_LEARNING_PROGRESS`） |
| `regenerate` + `adjustments` | 支持 | `adjustments` **不是分支开关**（分支由学习进度决定）；它作为 `reason` 与 `normalizedInput.understanding.adjustments` 注入，重规划时最高优先级 |
| `replan` + `mode=overwrite` | 支持（默认模式） | 就地重设计**单个目标阶段**（resolveStageReplanTarget 定位当前活动阶段）：删除该阶段未完成任务、保留已完成（order 续排）、冻结学习证据、rollbackSnapshot 可恢复；发 `path:adjusted` 事件 |
| `replan` + `mode=compress` | 支持（压缩模式） | 同为单阶段重设计，但把压缩意图交给模型：`REPLAN_TASK_RATIO.compress = 0.5` 经 `resolveReplanTaskRatio` 注入 **`repairHints.replanRatio`**（提示词按 `<1` 分叉：只合并同质步骤、删重复巩固，不删真实交付物与业务判断任务），压缩时保护 core 任务、优先删减 flexible。学时仅作为展示用粗估，课数由模型的认知闭环决定，代码不按学时×系数反推目标课数，也不据此裁剪课数 |
| `replan` + `mode=new_version` | 不支持（抛 `PATH_VERSIONING_NOT_SUPPORTED` 409） | 多版本并行分支不实现；历史快照与单步回退已通过 `GET /api/learning/paths/:pathId/replan-snapshots` 与 `POST /api/learning/paths/:pathId/replan-rollback` 实现 |

契约字段：

- `triggerSource`: `goal-conversation|profile-learner-model-agent|ai-teaching|admin|system|api`（路由 schema 允许值；服务层类型另接受内部值 `skill:profile-learner-model`、`teaching-agent`）
- `mode`: replan 用 `new_version|overwrite|compress`（服务端默认 `overwrite`；`new_version` 抛 `PATH_VERSIONING_NOT_SUPPORTED`；`compress` 经 `repairHints.replanRatio=0.5` 把压缩意图交给模型，不注入课数配额）；regenerate 另接受 `rebuild-all`（显式整条重建）
- `evidence`: 自定义证据对象
- `adjustments`（regenerate 专用）: 用户补充说明文本

### 6.2 行为约定

- `replan`（overwrite）：
  - 基于当前路径 + learner replan projection 重设计当前活动阶段
  - 已完成任务保留冻结，`request.evidence.learnerReplanProjection` 注入
  - 补写 `learning_paths.replanMode/replanReason/replanTriggerSource`（血缘字段）
  - 用户侧补充说明（regenerate 转 replan 分支）时，补充说明作为 `reason` 传给 stage-designer
- `regenerate`（无进度重建）：
  - 补充说明进入 `metadata.replan` / `normalizedInput.understanding.adjustments`，path-agent 重规划时优先遵守（与已确认方案冲突时以补充说明为准）

## 7. 重调输入约定

`learning.service -> path-agent` 在重调场景透传：

- `metadata.replan.mode`
- `metadata.replan.triggerSource`
- `metadata.replan.sourcePathId`
- `metadata.replan.freezeCompletedTaskIds`
- `metadata.replan.learnerReplanProjection`
- `normalizedInput.understanding.adjustments`（用户侧补充说明，regenerate 场景）

含义：

- `learnerReplanProjection`：给路径重调消费的学习者投影
- `freezeCompletedTaskIds`：提醒 path-agent 这是已有学习历史，不可按普通新规划忽略
- `adjustments`：用户对路径不满意之处的直接陈述，重规划时最高优先级输入

约束：

- `path-agent` 仍复用主生成能力
- prompt 已明确区分"新建路径"和"路径重调"语义（path-planning.yaml 含补充说明消费规则）

硬规则：

- 已学内容冻结（`completed` 任务不可改写）
- **重调（replan-stage）的拦截条件是「范围内有未结束课堂」**（409 `PATH_MUTATION_HAS_OPEN_SESSION`，响应附课堂清单，前端据此走「一键清场 → 自动重试」闭环）。不以 `in_progress` 状态字段单独拦截——放弃收尾与超时收尾可能遗留 `in_progress` 标记，拿它拦截会导致「清场 → 重试」永久 409（`path-mutation-safety.ts`）
- **replace-path 的拦截条件是「有学习进度（`completed`/`in_progress`）或已完成课堂证据」**（409）；用户主动整条重建（`mode=rebuild-all`）时 `allowCompleted` 放行已完成与已完成课堂证据，但安全闸门仍拦 `in_progress`。入口预检会先拦有未结束课堂的 `in_progress`（409 `PATH_MUTATION_HAS_IN_PROGRESS`，带课堂清单）
- 默认重调模式为 `overwrite`
- **重排不静默改写学时**：阶段/路径的 `estimatedHours` 回写 = 任务分钟如实累加（1 位小数，下限 0.1），与生成链、展示口径同一换算；重排链路没有任何「按目标学时放大/压缩」或「向上取整到整小时」的逻辑。重排前后内容快照与回退（`path-replan-snapshot`）同样只按任务分钟重算。
- **重排与生成同口径**：`normalizedInput.planningHints` 经 `planningHintsForPrompt` 剥掉学时/课数配额键后再交给模型；课数上界一律不裁（`clampStageTasksToHints(..., { skipCountCap: true })`），只钳单课分钟上界（学习者自述的单次坐姿上限）。

## 8. 代码覆写留痕（`codeOverrides`）

阶段设计落库时，每阶段的原始产出旁会带一份 `codeOverrides`（`aiPromptTemplate.stageDesigns` → `stageDesignRawOutputs['stage-N']`），只记录**代码确定性地改动过什么**，让复盘不用靠读日志倒推：

| 键 | 含义 |
|---|---|
| `countClamp` | 任务数裁剪。恒为 `{ skipped: true }`——课数由模型的认知闭环决定，代码不按 hints 裁剪；保留该字段用于显式记录未触发裁剪 |
| `topology` | 拓扑重排（`before` / `after` / `moved`）。仅当代码为了让先修概念先出现而调整了任务顺序时出现 |
| `minutesCap` | 单课分钟被夹到学习者自述的单次坐姿上限时记录被夹课数（`{ tasksCapped: n }`） |

约束：留痕不参与任何判定，也不回写任务本身；没有覆写就不写键（不产生空对象噪声）。

---

## 相关文档

- [GOAL_PATH_CLARIFICATION_CONTRACT.md](./GOAL_PATH_CLARIFICATION_CONTRACT.md)：澄清契约的字段、服务端门控与 Path 消费方式；提示词细则以 [`goal-conversation.yaml`](../../prompts/core/goal-conversation.yaml)、[`path-planning.yaml`](../../prompts/core/path-planning.yaml) 为准
- [学习路径页面说明](../README.md)：全量文档导航与格式约定
- [设计文档索引](../README.md)：全量文档导航与格式约定
