# overnight-semantic — 涌现候选 shadow gate / 多采样 / 盲评 / quote 抽检 harness（A3, A6, A9）

> 对应 task-20（semantic-evaluator）。**本目录脚本只读快照与真实网关，不写生产 DB 的 learner_evidence 表、不改任何生产默认值、不 commit。**
> 预注册：`audit-reports/learning-real-and-visual-20261217/implementation-20261217/overnight-semantic-eval/PREREGISTRATION.md`
> 报告：`.../implementation-20261217/OVERNIGHT-A-EVAL-20261220.md`；证据 JSON 在 `.../overnight-semantic-eval/`。

## 运行前提
- Node v24（`node:sqlite`）+ `backend/node_modules`（ts-node / prisma / dotenv）已安装。
- 从 `backend/` 目录运行（`callPrompt` 走 `dotenv/config` 读取 `backend/.env` 与本地网关/platform 模型配置；不读取/打印任何 key）。
- gate 采样显式设置 `KC_EMERGENT_FEED_GATE_DEADLINE_MS=240000`（观察完整时延；生产默认 25s → fail-open）与 `KC_EMERGENT_FEED_GATE_CACHE_TTL_MS=0`（让 N=3 是独立 LLM 样本；生产默认 10min 缓存）；脚本内部已设置默认值，可被外部 env 覆盖。
- 评估使用 `overnight-semantic-eval/snapshot.json`（2026-12-21 00:06:48 +08 快照，sha256 `19c148c8…79a91`）与由它派生的 `units.json`；不读 live DB 的候选（只从 live DB 补查 prompt_call_logs 的成本/归因）。
- lead 在快照后补跑 9 个 session 的 run 账本，不影响本 harness 的候选集合。

## 脚本（按运行顺序）
| 文件 | 作用 | 是否调 LLM / 写文件 |
|---|---|---|
| `snapshot.cjs` | 只读 dev.db 快照：7 个候选 path / 47 候选 / 16 run 账本 / 2 旧 gate run / stages / subtasks / concepts / sessions / messages / HEAD+源码哈希 | 否；写 `snapshot.json` |
| `lib.cjs` | 快照读取、13 个评估边界派生（8 stage + 5 lesson；11 个 gate-eligible）、生产 feed 复算（`buildEmergentCandidateFeed`/`selectEmergentCandidatesForFeedFromRows`）、quote 归一、稳定随机 | 否 |
| `build-units.cjs` | 由快照派生 `units.json`（pool / fieldFeed / production target / priorSignals / anchorNodes） | 否 |
| `run-gate-shadow.cjs` | 11 units × N=3 真实 `applyEmergentFeedGate(mode:'shadow', deadlineMs:240000, cacheTtlMs:0, anchorNodes:snapshot, recordRun:collect)` | 是（gate，33 次）；写 `gate-shadow-runs.json`（不写 `learner_evidence`） |
| `run-judge-pairwise.cjs` | 盲评 pairwise：field feed vs gate 样本#1（`--gate-arm=majority` 为预注册敏感性 Gmaj）；每个 unit × judge × order(0/1) 两序；含 poolLabels 语义标注 | 是（judge）；写 `judge-pairwise.json` / `judge-pairwise-majority.json` |
| `run-quote-judge.cjs` | A9 语义抽检（silver）：按 path 让独立 judge 对全部 47 条候选逐条给 quoteSupport / triagePlausible / note | 是（judge）；写 `quote-judge.json` |
| `quote-spotcheck.cjs` | A9 机械出处核验：quote 原文/归一是否在声明消息；relocation/not-found/source/parkingLot/长度/分布 | 否；写 `quote-spotcheck.json` |
| `run-extraction-multisample.cjs` | A6 补充：3 个固定 session × N=3 真实语义抽取（纯函数，不写 DB），观察 label/claim 漂移与成本 | 是（extract 9 次）；写 `extraction-multisample.json` |
| `run-extraction-alignment-judge.cjs` | A6 补充（silver）：对同一 session 三次抽取 + ledger 候选做语义等价聚簇 → 语义 Jaccard（区分「精确 label 一致」与「语义一致」） | 是（judge 6 次）；写 `extraction-alignment-judge.json` |
| `audit-gate-changes.cjs` | 报告用审计：把 gate 相对 field 新增/移除的候选按主评审 poolLabels 汇总 valuable/duplicate/stale/low_value 票数 | 否（只读 evidence） |
| `backfill-cost.cjs` | 按 evidence 中的 promptCallId 从 live `prompt_call_logs` 回填 token/时长/归因 → `cost-summary.json` | 否（只读 DB） |
| `analyze.cjs` | 纯函数汇总 → `analysis.json` + 控制台摘要（gate 稳定性、pairwise、majority、quote/triage、extraction、cost） | 否 |
| `report-numbers.cjs` | 报告数字摘要（读 analysis.json → 控制台/`report-numbers.txt`） | 否 |
| `manifest.cjs` | 生成 `MANIFEST.json`：evidence/scripts sha256、157 个 promptCallId 核对、确认 eval gateRunId 不在 learner_evidence | 否（只读 DB） |
| `selftest.cjs` | 纯函数自测（Jaccard/κ/feed 语义标签聚合/validator） `node tools/experiments/overnight-semantic/selftest.cjs` | 否 |
| `judge-common.cjs` | 预注册的盲评 + quote 抽检 system prompt、输出校验/归一 | 否 |
| `metrics.cjs` | 纯指标：`computeFeedMetrics` / `keepSetStability` / `decisionConsistency` / `extractionAgreement` / `cohenKappa` | 否 |
| `probe-judge-models.cjs` | 探测本网关可用 judge 模型（agnus-3.0-flash / agnes-2.5-flash / deepseek-v4.1-flash / grok-4.7 / deepseek-v4-pro） | 是（最小 probe） |

## 一键重跑（约 20–30 分钟，视网关）
```powershell
cd backend
node tools/experiments/overnight-semantic/snapshot.cjs            # 仅在需要重新快照时（会覆盖 snapshot.json）
node tools/experiments/overnight-semantic/build-units.cjs
node tools/experiments/overnight-semantic/run-gate-shadow.cjs --samples=3 --concurrency=4
node tools/experiments/overnight-semantic/run-judge-pairwise.cjs --judges=grok-4.7,agnes-3.0-flash,deepseek-v4-pro --orders=0,1 --concurrency=4
node tools/experiments/overnight-semantic/run-quote-judge.cjs --judges=grok-4.7,agnes-3.0-flash,deepseek-v4-pro --concurrency=3
node tools/experiments/overnight-semantic/quote-spotcheck.cjs
node tools/experiments/overnight-semantic/run-extraction-multisample.cjs --samples=3 --concurrency=3
node tools/experiments/overnight-semantic/run-extraction-alignment-judge.cjs --judges=agnes-3.0-flash,grok-4.7 --concurrency=2
node tools/experiments/overnight-semantic/run-judge-pairwise.cjs --judges=agnes-3.0-flash --orders=0,1 --concurrency=2 --gate-arm=majority
node tools/experiments/overnight-semantic/backfill-cost.cjs
node tools/experiments/overnight-semantic/analyze.cjs
node tools/experiments/overnight-semantic/report-numbers.cjs
node tools/experiments/overnight-semantic/audit-gate-changes.cjs
node tools/experiments/overnight-semantic/manifest.cjs
node tools/experiments/overnight-semantic/selftest.cjs
```
注：`run-gate-shadow.cjs` / `run-judge-pairwise.cjs` / `run-quote-judge.cjs` / `run-extraction-multisample.cjs` 支持按已有 evidence 断点续跑（跳过已成功条目）；qe 需重跑全部时先备份/删除对应 evidence JSON。

## 关键口径
- **不写生产默认**：`KC_EMERGENT_FEED_GATE` 不动（仍 shadow）；不写 `learner_evidence` 的 gate-run / candidate 行；评估只调真实网关并写 `prompt_call_logs`（供成本核算）。
- **规则无关指标**：duplicate/stale/unsupported/false-drop 全部来自独立 judge 对候选池的语义 `poolLabels`，不用关键词/字面相似/正则；代码只做集合/计数/Jaccard/κ 等恒等统计。
- **无人工金标**：quote 机械核验是客观事实；quoteSupport/triagePlausible 是 LLM silver（judge 与 gate 同 newapi 网关、跨模型族但非独立 provider）；extraction recall 不可测。
- **不平均 confidence 当正确率**；confidence 只作模型自报字段分布记录。
- **无 case 特调**：单位/指标/判定规则在 `PREREGISTRATION.md` 中预先固定，覆盖 6 个自然 path（排除 ACWR demo fixture path）；没有按结果剔 unit。
