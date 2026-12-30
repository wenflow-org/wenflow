# 核心协议与领域不变量清单

> 类型：活规范（核心协议与状态机的显式不变量、属性测试索引与反例边界）｜索引见 [doc/README.md](../README.md)。
> 摘要：本文件登记 WenFlow 核心纯逻辑域与状态机协议的显式不变量、对应 `fast-check` 属性测试位置，以及通过属性建模发现并修复的反例与边界；规则变更时同步更新测试索引。

本文档记录 WenFlow 核心纯逻辑域与状态机协议的显式不变量、对应 `fast-check` 属性测试位置，以及通过属性建模发现并修复的反例与边界。

## 1. 不变量与测试索引

| 领域 / 协议 | 关键不变量 | 测试文件 |
|---|---|---|
| **应用日界与窗口 (`day-boundary`)** | 跨时区（含 DST）`parseDayKeyStart`/`dayKeyOf` 互逆；`startOfDay <= t <= endOfDay` 且 `endOfDay + 1ms === 次日零点`；`recentDaysStart(n, now, tz)` 严格落在目标本地日 00:00；`parseDayKeyRange` 拒绝溢出脏日期键；`dayDiffInDays` 非负且单调 | [day-boundary.property.test.ts](../../backend/src/services/time/__tests__/day-boundary.property.test.ts) |
| **FSRS-6 记忆调度 (`fsrs`)** | `stability >= FSRS_MIN_STABILITY`、`difficulty ∈ [1, 10]`、`reps === prev + 1`、`intervalDays >= 1`；低于地板的历史脏数据自动恢复不抛错；目标保留率与间隔单调反相关；`fsrsSchedule` 与 `fsrsIntervalDaysForStability` 公式同源；`fsrsGradeFromOutcome` 严格拦截无进展/非学习态 | [fsrs.property.test.ts](../../backend/src/services/memory/__tests__/fsrs.property.test.ts) |
| **学习负荷 PMC & ACWR (`learning-load`)** | `halfLifeForLambda`/`lambdaForHalfLife` 互逆；`stepPmc` 非负且落入凸组合区间，空闲日 `LF` 衰减快于 `KTL`；成熟态 `classifyLoad` 对 `(ktl, lf)` 满足尺度无关；冷启动（`ktl < minKtlForRatio`）禁止误报高疲劳/失衡/加速；`loadBand=unknown` 恒落中性值 `0.5` | [learning-load.property.test.ts](../../backend/src/services/learning/__tests__/learning-load.property.test.ts) |
| **资料跨路径隔离与选材 (`material-isolation`)** | `referencedMaterialKeys + materialSummaries` 仅放行路径引用到的 `id/url/title`，空 `materialRefs` 返回空集而不泄漏账号资料库，缺失/损坏快照退回全量；`selectMaterials` 满足 `selected + omitted === total`、ID 互斥、`reject` 永不入选、`includeWeb=false` 隔离联网资料、输入乱序结果确定 | [material-isolation.property.test.ts](../../backend/src/services/materials/__tests__/material-isolation.property.test.ts) |
| **教学消息幂等账本 (`TeachingMessageIdempotencyService`)** | `teachingOperationRequestHash` 对嵌套对象键序无关；不同 `requestHash` 恒抛 `TeachingIdempotencyConflictError`；`completed` 为吸收态并原样重放；TTL 内 `processing` 抛 `TeachingMessageInFlightError`；`failed` 或超时 `processing` 允许接管并经 `updatedAt` CAS 互斥 | [message-idempotency.state-machine.property.test.ts](../../backend/src/services/ai-teaching/__tests__/message-idempotency.state-machine.property.test.ts) |
| **路径重排快照与回退 (`path-replan-snapshot`)** | 已完成任务回退永不倒退；`taskIdsToDelete` 与 `tasksToRestore` ID 互斥；不误删快照外阶段或快照固有任务；LIFO 上限 `KEEP_LATEST_SNAPSHOTS` 且模板不可变；恢复工时按 1 位小数 `taskMinutesToDisplayHours(totalMinutes)` 守恒（不再向上取整） | [path-replan-snapshot.state-machine.property.test.ts](../../backend/src/services/learning/replan/__tests__/path-replan-snapshot.state-machine.property.test.ts) |
| **教学会话生命周期 (`TeachingSessionRepository` / `SessionFinalizationPolicy`)** | 同一 `(userId, taskId)` 至多 1 行持有非空 `openKey`；`initializing` 租期内复用、租期届满或 `failed` 后 `supersede`；`completeInitialization` 仅当 `initializing + operationId` 匹配时原子转 `active` 并落开场消息；`mergeFinalTeachingState` 必清待处理检查点 | [session-lifecycle.state-machine.property.test.ts](../../backend/src/services/ai-teaching/__tests__/session-lifecycle.state-machine.property.test.ts) |
| **里程碑阶段解锁与路径结业 (`task-completion`)** | `locked` 阶段禁止开课；重复完成任务零额外 XP 与事件；阶段全部任务完成才标 `completed` 并解锁下一 `locked` 阶段；渐进式路径仍有未完成里程碑时绝不误判整条路径结业 | [stage-unlock.state-machine.property.test.ts](../../backend/src/services/learning/tasks/__tests__/stage-unlock.state-machine.property.test.ts) |

---

## 2. 关键边界反例与实现约束

1. **`recentDaysStart` 夏令时（DST）跨日漂移**（主实现已下沉 `backend/src/utils/app-time-boundary.ts`；[day-boundary.ts](../../backend/src/services/time/day-boundary.ts) 保留 re-export）
   - **陷阱**：若直接用 `startOfDay(now, tz).getTime() - (span - 1) * 86400000` 计算窗口起点，在存在夏令时切换（如 `America/New_York` 23 小时日或 25 小时日）的时区中会漂移到目标本地日的 `01:00` 或前一日 `23:00`。
   - **实现约束**：先通过 `addDaysToDayKey(dayKeyOf(now, tz), -(span - 1))` 做日历日运算，再调用 `parseDayKeyStart(startKey, tz)` 对齐目标本地日 `00:00`。

2. **`TeachingMessageIdempotencyService.takeover` 并发僵死接管竞态**（[TeachingMessageIdempotencyService.ts](../../backend/src/services/ai-teaching/TeachingMessageIdempotencyService.ts)）
   - **陷阱**：当两条并发重试同时观察到同一条超时 `processing` 记录时，若 `updateMany` 仅过滤 `{ sessionId, idempotencyKey, status: 'processing' }` 而未携带观测时的 `updatedAt` 作为 CAS 版本条件，两个并发请求均可能返回 `count: 1` 并同时进入 `{ kind: 'reserved' }`。
   - **实现约束**：`takeover` 在 `where` 条件中必须携带 `updatedAt: previousUpdatedAt` CAS；落败方在重读后命中未超时的 `processing` 行并抛出 `TeachingMessageInFlightError`（409）。

---

## 3. 幂等 Fencing 的当前边界（2026-12 更新）

- **迟到 Worker 写回 Fencing Token（已实现）**：`reserveTeachingOperation` / 超时接管路径返回 `attemptToken`（本次占位/接管时账本的 `updatedAt`）；`completeTeachingOperation` / `failTeachingOperation` 在 `where` 中携带 `updatedAt: new Date(attemptToken)` 做 CAS。旧 Worker A 迟到写回时 token 不匹配，写 0 行；落败的重试在重读后命中未超时的 `processing` 行并抛 `TeachingMessageInFlightError`（409）。当前未新增独立的 `leaseToken` / `attemptId` 列，token 复用账本 `updatedAt`；表结构见 `backend/prisma/schema.prisma` 的 `teaching_message_operations`。

## 相关文档

- [AGENT_SKILL_MANUAL.md](./AGENT_SKILL_MANUAL.md)：Agent / Skill 全景与设计缘由
- [SKILL_PROTOCOL_V4.md](./SKILL_PROTOCOL_V4.md)：Skill 协议 SSOT
- [LEARNER_STATE_AND_EVALUATION.md](./LEARNER_STATE_AND_EVALUATION.md)：学习者状态融合、诊断与评估架构
- [设计文档索引](../README.md)：全量文档导航
