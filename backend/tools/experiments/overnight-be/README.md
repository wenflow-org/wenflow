# overnight-be —— 压力校准（B1–B3）与效果评估（E1–E3）夜间交付

> 对应 `audit-reports/learning-real-and-visual-20261217/implementation-20261217/TODO-REMAINING-20261220.md` 的 B1–B3 与 E1–E3。
> 总报告：`audit-reports/learning-real-and-visual-20261217/implementation-20261217/OVERNIGHT-B-E-20261220.md`。
> 本轮基线 HEAD `b0d3e4cec`；只写本目录 + 总报告，**不 commit / 不写业务源码 / 不写数据库**。

## 0. 红线（本目录所有代码共同遵守）
- **不调压力量公式/阈值**：只采集、评估、出设计；`gate.canChangeFormula` 恒为 false。
- **代码不做语义判断**：只运输既有状态字段（`lss/ktl/lf/lsb/acwr/fatigueRisk/pacing/mature`，来自既有 `classifyLoad`）、`wrapup.evaluation` 字段与行为事件（session status/timestamps）；缺失=null，不填默认语义值。
- **卡顿/求助不自动派生**（没有可靠结构化字段，不用文本/关键词猜）；仅可选 1–5 自愿自评，缺失不插补。
- **不恢复学习硬闸**；任何压力信号只作建议/参考，学习是否继续由用户决定。
- **虚拟学习者/合成夹具不是人类校准证据**：默认排除 virtual/admin；合成夹具只在 `data/selftest/`（明确标注 `SYNTHETIC-FIXTURE-NOT-EVIDENCE`），不进真实看板/报告数字。
- **没有人工金标/独立 judge 不做正式 A/B**：E1 只做预注册 + 分析工具；不拿 N=3 或虚拟学习者凑效果。
- **隐私**：所有 learner/path/session/evidence/row id 为 HMAC 伪名；不存原始 id、邮箱、姓名、对话/证据文本；manifest 只存 salt 指纹与伪名 exclusion。
- **不做 case 特调**：没有任何按 path/session/case/label 的分支；排除演示账号由 CLI `--exclude-user-ids` 显式传入并记入 manifest。

## 1. 目录
```
overnight-be/
├─ pressure-schema.ts        快照/结局/自评契约 + 校验 + 伪名化（B1）
├─ pressure-collect.ts       采集纯函数：DB 行 → 快照 & 24h/72h 结局（B1）
├─ collect-pressure.ts       CLI：只读 dev.db → data/*.jsonl + manifest（B1）
├─ pressure-calibration.ts   评估纯函数：AUROC/可靠性/Wilson/bootstrap/分层/提前量/朴素基线（B1）
├─ evaluate-pressure.ts      CLI：读 JSONL → data/pressure-calibration*.{json,md}（B1；--selftest 走合成夹具）
├─ pressure-fixture.ts       合成多场景夹具（仅测试/selftest，非证据）
├─ ab-analysis.ts            E1：设计校验 / 配对内随机 / 配对二项统计 / judge κ（E1）
├─ delayed-verification.ts   E2：7 天延迟迁移验证队列纯函数（只读字段运输；writeback=not_applied）
├─ e2-queue.ts               E2 CLI：读 transfer:evidence → data/e2-queue.json + manifest
├─ replay.ts                 E3：旧/新课回放归一化 + evidenceMode 汇总（纯函数）
├─ dashboard.ts              E3：离线看板 HTML/Markdown 渲染（纯函数）
├─ e3-dashboard.ts           E3 CLI：读 JSON/DB → data/dashboard.{html,md}
├─ prereg/                   预注册与设计：B3、E1、E1 执行状态、E2、B2 设计与静态原型
├─ data/                     真实采集/评估/看板产物（含 hygiene 敏感性、e2-with-demo 敏感性、selftest）
└─ __tests__/                Jest（34 用例：B1 统计/契约/采集/评估 + E1/E2/E3）
```

## 2. 快速运行（在 `backend/` 下）
```bash
# B1：只读采集 dev.db（默认排除 virtual/admin；默认 source=teaching-wrapup；horizons=24,72）
npx ts-node --transpile-only tools/experiments/overnight-be/collect-pressure.ts
# B1：主评估（72h，最低样本 30，learner 级）
npx ts-node --transpile-only tools/experiments/overnight-be/evaluate-pressure.ts
# B1：早期描述性副结局（24h，单独文件，不覆盖 72h 主报告）
npx ts-node --transpile-only tools/experiments/overnight-be/evaluate-pressure.ts --horizon=24 --label=pressure-calibration-24h
# B1：合成夹具自检（明确非证据；输出 data/selftest/）
npx ts-node --transpile-only tools/experiments/overnight-be/evaluate-pressure.ts --selftest
# B1：敏感性：排除受控演示账号（CLI 传入，不写死）→ data/hygiene/
npx ts-node --transpile-only tools/experiments/overnight-be/collect-pressure.ts --out=tools/experiments/overnight-be/data/hygiene --exclude-user-ids=u_acwr_acute_demo_20261219
npx ts-node --transpile-only tools/experiments/overnight-be/evaluate-pressure.ts --dir=tools/experiments/overnight-be/data/hygiene --horizon=72 --quiet
npx ts-node --transpile-only tools/experiments/overnight-be/evaluate-pressure.ts --dir=tools/experiments/overnight-be/data/hygiene --horizon=24 --label=pressure-calibration-24h --quiet
# E2：7 天延迟验证队列（默认排除演示账号 → 0 候选；含演示账号敏感性 → data/e2-with-demo/）
npx ts-node --transpile-only tools/experiments/overnight-be/e2-queue.ts --exclude-user-ids=u_acwr_acute_demo_20261219
npx ts-node --transpile-only tools/experiments/overnight-be/e2-queue.ts --out=tools/experiments/overnight-be/data/e2-with-demo
# E3：离线看板（只读 DB/JSON）→ data/dashboard.{html,md}
npx ts-node --transpile-only tools/experiments/overnight-be/e3-dashboard.ts
```
注意：`--out` / `--dir` 相对**当前工作目录**（从 `backend/` 运行请用 `tools/experiments/overnight-be/data/...` 或绝对路径）；默认输出目录固定在脚本旁 `data/`。

## 3. 当前真实结果（2026-12-21 07:40 CST 复采，dev.db 只读快照；首轮 00:15 CST 时 72h 尚未闭合）
| 项 | 结果 |
|---|---|
| eligible 快照 | 30（8 名非虚拟 learner；source=teaching-wrapup；`skippedBySource=29` 种子行，`skippedByUser=1` 虚拟账号） |
| 24h 闭合 / 72h 闭合 | 24 / 30 ｜ **2 / 30**（72h 最早窗口刚闭合） |
| 主分析（72h）learner 级 n / events | **2 / 0** → `insufficient_data / inconclusive` |
| 早期 24h learner 级 n / events | 5 / 1（<30 → `insufficient_data`；high 档 n=0，无法读校准） |
| 冷启动快照 | 7（`firstRecordedState` 或 `mature=false`） |
| 自评 | 0（产品尚无自评通道；不插补） |
| 敏感性（排除演示账号） | 27 快照；24h learner 级 n=5/events=1；72h n=2/events=0 → 结论不变 |
| E2 真实候选 | 0（16 行 transfer:evidence 全属演示账号） |
| E2 含演示账号敏感性 | 1 个 upcoming 候选（due 2026-12-27T02:52:35.221Z；basis 6 行合并） |
| E3 evidenceMode | 62 节会话：v2=6（全部 completed、全部演示账号 1 名 learner；位于 `teachingState.sessionArtifacts.lessonReport.evidenceMode`），unset=56 |
| E3 回放 | 3 节：legacy met=true（independent 2/1，dialogueEvidence 6）vs v2 met=false（0/1，0）；task20 检查 8/8 PASS；**非随机 N=3，不是 A/B** |
| retention-probe（24–72h，对照） | 23 条：pending 8 / expired 15 / answered 0 |

**结论**：真实数据**不足以校准**（不是工具失败，是窗口未闭合/样本少）；不调公式/阈值。合成夹具（46 learners / 17 events）证明评估器在 n 达标时能算出 AUROC/可靠性/提前量并给出 `min_sample_met_descriptive_only`，但那是自检，不是证据。

## 4. 测试
```bash
cd backend
npx jest tools/experiments/overnight-be/__tests__/pressure-calibration.test.ts tools/experiments/overnight-be/__tests__/e1-e2-e3.test.ts --runInBand
npm run typecheck:tools   # 我的目录 0 error；另有他人并发文件 2 个 error（emergent-kc-feed-gate*，见总报告）
```

## 5. 状态
| TODO | 状态 | 说明 |
|---|---|---|
| B1 数据采集 + 校准评估 | **已完成脚手架 + 首轮真实运行（数据不足）** | 契约/采集/评估/CLI/测试/真实产物齐；不改公式/阈值 |
| B2 产品交互 | **设计原型（未改产品前端）** | `prereg/UX-B2-DESIGN.md` + `ux-b2-prototype.html`；写 scope 不含前端 |
| B3 建议层实验预注册 | **预注册完成，未启动** | `prereg/PREREG-PRESSURE-B3-20261220.md`；无真实数据/自评通道 |
| E1 多主题配对 A/B | **预注册 + 分析/分组工具完成；未执行（0/20）** | `prereg/PREREG-AB-E1-20261220.md` + `E1-EXECUTION-STATUS-20261220.md`；无 verified truthCard/人工金标/随机分组 |
| E2 7 天延迟验证 | **设计 + 队列工具 + 真实队列（0 真实候选）** | `prereg/E2-7DAY-VERIFICATION-DESIGN.md`；不写回掌握（C6 定义） |
| E3 看板 + 回放 | **离线静态看板完成** | `data/dashboard.html` / `.md`；evidenceMode 可见；回放比较；未改产品前端 |

## 6. 风险 / 注意
- `data/` 为真实 dev.db 的伪名快照；salt 默认本地常量（`OVERNIGHT_BE_SALT` 可覆盖）。**不要**把伪名当匿名化保证用于对外发布；manifest 有 salt 指纹。
- 窗口未闭合的结局在评估中被排除（不作删失阴性）；等 2026-12-23 之后 72h 窗口陆续闭合/更多真实样本后重跑即可看到真实覆盖。
- `firstRecordedState` 是 learner 真正首条状态（任意 source），冷启动分层同时用 `mature=false`；真实数据里 `acwr` 在 `mature=false` 时为 null（既有 `classifyLoad` 语义），评估不填默认值。
- 当前 `transfer:evidence` 绝大多数（16/16）来自受控演示账号；不要把 `data/e2-with-demo` 的候选当真人证据。
- `e1-ab` 的分组/统计是离线工具，未接产品；正式开跑前需完成 `PREREG-AB-E1` 的检查清单。
