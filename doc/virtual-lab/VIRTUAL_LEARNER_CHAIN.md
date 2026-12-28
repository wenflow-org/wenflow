# 虚拟学习者链路（Source of Truth）

> 类型：活规范（故事 → Goal → Path 的链路契约与当次诉求优先级）｜索引见 [doc/README.md](../README.md)。
> 摘要：虚拟学习者从故事到 Goal、再到 Path 的链路契约与当次诉求优先级。

## 1. 顶层模型

```
虚拟人（稳定人设 persona）
  └─ N 个故事（情境 → 当次学习需求）
        └─ 选故事启动会话
              └─ 故事需求 **传递** 进正式 Goal（开场 = conversation.description）
                    └─ Goal 收束 / handoff
                          └─ 正式 Path（只吃 Goal，不读 story，不改 Path 契约）
                                └─ Learn / 指标 / 前台投影验收
```

## 2. 分层与职责

| 层 | 存储 | 职责 |
|----|------|------|
| 人设 | `virtual_learner_profiles` + JSON `profile` | 稳定身份；`learningGoal` 仅=可选长期倾向 |
| 故事 | `profile.storyPool[]`（JSON） | 产生当次学习需求（`visibleOpening` / `goalSeed`） |
| 会话 | `virtual_sessions` + `stageResults.story` | 必须绑定故事；一人多故事时必须 `storyId` |
| Goal | `goal_conversations.description` | 开场诉求写入 description；正式对话收束 |
| Path | `learning_paths` | **只消费 Goal 产物**（`rawGoal`/`visibleSummary`/`history`） |
| Learn | teaching sessions + metrics | 真平台上课链路 |
| 投影 | projection token | 前台以虚拟账号视角验收 |

## 3. 传递规则（故事 → Goal → Path）

解析实现：`backend/src/modules/virtual-lab/story-demand.ts`

### 3.1 当次诉求优先级

1. `story.visibleOpening`
2. `story.goalSeed.surfaceGoal`
3. `story.triggerEvent` / `outline`
4. `profile.learningGoal`（仅兜底，不是正规路径）

`goalSeed.realProblem` 是设计者给的诊断结论（隐藏层），不参与开场诉求——兜底链只收「学习者自己说得出口」的内容。

### 3.2 入口行为

| 入口 | 开场如何进 Goal |
|------|-----------------|
| Blackbox | `demand.text` 原样 → `startGoal` → `description` |
| Assisted | **`description` 以 `storyDemand.text` 为固定前缀**，场景启用预算时追加确定性预算行 `budgetLine`（`simulation.execution.step.ts`）；模拟者开场只记旁路，不改写 description |
| Path 生成 | `rawGoal` 必须来自 `conversation.description`；缺失时恢复 Goal，禁止回退读取故事 |

### 3.3 硬约束

- **不**让 Path 读 `story` / `goalSeed`
- **不**给 Path 加虚拟人特判
- 「一故事一 Path」是操作语义（经 Goal 传递），不是 Path 契约扩展

## 4. 管理台操作流

1. 新建虚拟人：称呼 + 人物背景（人设优先；学习目标非必填）
2. 画像页生成故事（学习需求）
3. 选故事启动（辅助 / 黑盒）
4. 会话推进：Goal → Path → Learn
5. 前台投影验收


## 5. 数据关联说明

- 故事与Path 为软关联（会话 JSON + `learningPathId`），无硬 FK
- 画像 `learningGoal` 列语义为可选长期倾向

---

## 相关文档

- [VIRTUAL_LEARNER_DESIGN.md](./VIRTUAL_LEARNER_DESIGN.md)：虚拟学习者的数据模型、人设/故事规范、扮演机制与评测纪律
- [VIRTUAL_LEARNER_SIMULATED_DAY_CONTRACT.md](./VIRTUAL_LEARNER_SIMULATED_DAY_CONTRACT.md)：系统层与页面层之间日期模拟的机制契约与接口规格
- [设计文档索引](../README.md)：全量文档导航与格式约定
