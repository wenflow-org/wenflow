# 设计：7 天延迟迁移验证（E2）与队列

> 状态：设计 + 确定性队列工具已落地；**未写回掌握、未改生产调度**。
> 对应 TODO E2「7 天延迟迁移验证：不是 24–72h 保持；是否回写掌握先由 C6 定义」。

## 1. 与现有 24–72h retention-probe 的区别（不能混）
| | 既有 retention-probe | 本 E2 7 天延迟迁移验证 |
|---|---|---|
| 触发 | 课后生成、24–72h 内到期 | 出现**独立正确迁移证据**后 7 天 |
| 目的 | 保持/提醒（`retention:probe:result`） | 延迟迁移：是否仍能在新情境独立正确 |
| 落点 | `learner_projections.scope='retention-probe'` | 本目录只出 pending 队列 JSON（`e2-queue.json`）；不写库 |
| 是否回写掌握 | 否（C6 未定义） | **否**（writeback=not_applied；C6 定义后才可接） |

实时对照（dev.db，2026-12-21 07:40 CST 复采）：retention-probe 23 条 = pending 8 / expired 15 / answered 0。它们**不计入** 7 天队列。

## 2. 候选资格（只用显式字段，不做文本语义）
来源 `learner_evidence`，`evidenceType='transfer:evidence'`，payload 为 `transfer:evidence/v1`：

```
evidenceType === 'transfer:evidence'
  && payload.independent === true
  && payload.correct === true
  && payload.status === 'active'
  && payload.truthCardSourceStatus === 'verified'
```

- `conceptRef`：`payload.conceptId || payload.kcId || payload.kcName`（优先 canonical conceptId，因为延迟掌握是概念层面；若 C6 改为 KC 层，只需把 `kcId` 提前——一处改动）。
- `conceptKey`：`payload.kcName`（展示用）。
- 不读取 quote/rationale 文本做关键词、正则、相似度或情感判断。
- 未达 verified truthCard 的 evidence（draft）不入队；`needs_review`/cued/incorrect 不入队。

## 3. 周期与队列规则（`delayed-verification.ts`）
- 按 `(learnerKey, conceptRef)` 分组；对每条已发生的合格证据按时间排序。
- **周期**：第一条证据开启 cycle；同一 cycle 内后续合格证据合并（basis 累加、learnedAt 取最早）；若某条证据时间 > 当前 cycle `windowEndsAt`，开启新 cycle。
- `learnedAt` = cycle 首条合格证据时间；`dueAt = learnedAt + 7d`；`windowEndsAt = dueAt + 3d`。
- `bucket`（以 now 判定）：`upcoming`（now<dueAt）、`due`（dueAt≤now≤windowEndsAt）、`missed`（now>windowEndsAt；**不当作失败**，只是窗口过了）。
- `candidateId` = HMAC 派生 `cand_<16hex>`，幂等；`learnerKey/pathKey/basisEvidenceRefs` 全部伪名化；同 salt 可复算对齐。
- `writeback: 'not_applied'` 固定——本模块不写任何表。

## 4. 验证题与结果（设计稿；待 C6 定义后才接）
**发放**：`bucket='due'` 的候选可生成一次延迟迁移任务——优先**未见情境**（far）的短任务/手写解释，而不是原题复述；必须带 `candidateId + conceptRef` 以便对账；不阻断学习、不强制、失败不影响学习入口。

**建议结果 schema（待 C6/C3 确认；本目录未实现持久化）**：
```ts
interface DelayedVerificationResultV1 {
  schema: 'delayed-verification-result/v1';
  candidateId: string;
  learnerKey: string;
  verifiedAt: string;        // ISO
  delayHours: number;        // verifiedAt - learnedAt
  independent: boolean;      // 必须来自独立 judge/代码裁决字段
  correct: boolean;
  evidenceRefs: string[];    // 逐字 quote/提交 id 引用
  judge: { version: string; model?: string };
}
```

**回写规则（不由本模块决定）**：C6 的 `probePlan + delayed mastered` 应规定：只有 verified truthCard + 独立正确 + 延迟 ≥7 天（或两条不同情境独立正确）才可影响 mastered；24–72h 保持探针不写 mastered；`missed`/失败不静默降级。本模块在结果出现前只保留 `writeback: 'not_applied'`。

## 5. 真实运行结果（2026-12-21 00:23 CST；07:40 CST 复跑一致）
| 运行 | 范围 | 扫描 transfer:evidence | 合格 | candidates | bucket |
|---|---|---:|---:|---:|---|
| `data/e2-queue.json`（默认，排除演示账号） | 真实非虚拟/非管理员账号 | 0（DB 共 16 行全属演示账号，被过滤） | 0 | 0 | — |
| `data/e2-with-demo/e2-queue.json`（敏感性，含演示账号） | 含 `u_acwr_acute_demo_20261219` | 16 | 6 | 1 | upcoming（due 2026-12-27T02:52:35.221Z） |

- 演示账号 16 行里：6 行合格（independent+correct+active+verified，全部 conceptId=`concept-1`、同一 7+3 天周期 → 合并为 1 个候选，basis 6 条）；10 行不合格（4 行 draft/needs_review，6 行 cued independent=false）。
- 结论：**真实学习者 7 天候选 = 0**；唯一候选来自受控演示账号，不能作为人类验证证据。
- 另：`data/e2-queue-manifest.json` 记录总行数/范围/排除计数与 caveat。

## 6. 运行方式
```bash
cd backend
# 默认（排除 virtual/admin；可加 --exclude-user-ids=演示账号）
npx ts-node --transpile-only tools/experiments/overnight-be/e2-queue.ts --exclude-user-ids=u_acwr_acute_demo_20261219
# 含演示账号的敏感性运行
npx ts-node --transpile-only tools/experiments/overnight-be/e2-queue.ts --out=tools/experiments/overnight-be/data/e2-with-demo
```
参数：`--now=ISO`（默认当前）、`--salt=STR`、`--delay-days=7`、`--window-days=3`、`--exclude-user-ids=a,b`、`--out=DIR`。

## 7. 未完成 / 阻塞 / 风险
- **未接生产**：不写 `learner_projections`、不生成/发放验证题、不更新 `memory_traces`。需要 C6 的 probePlan/delayed mastered 定义 + 产品调度与 UI；
- 当前 `conceptRef=conceptId` 会把同一 concept 下不同 KC（kc-1a/kc-1b）合并；如果 C6 要按 KC 粒度验证，需明确改 key；
- 7 天延迟回收会受失访影响：missed 不能当失败；后续分析需按 ITT/可评估样本分别报告；
- 依赖真实用户 + verified truthCard；当前样本为 0。
