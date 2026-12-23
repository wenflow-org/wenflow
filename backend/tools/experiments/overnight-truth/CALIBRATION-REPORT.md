# C2 双 judge 校准报告（2026-12-20/21 overnight，silver only）

- **label 状态：SILVER — 无人工金标**；不可作为切 active 双 judge 的依据。
- 唯一可用路径：ACWR demo path（truthCard 是测试夹具，非学科审阅）
- 单位：(session, learner message, KC)；(session, learner message, KC); 6 sessions x user messages x 2 KCs = 18 units; 36 (message,KC,criterion) slots
- Judge A：runTransferJudgeA — deepseek-v4.1-flash via teaching-turn route, full session window, one KC at a time
- Judge B：independent local-window judge — agnes-2.5-flash explicit model override, own prompt, previous assistant turn + target learner message + truthCard only
- 代码闸门：both A and B candidates pass the SAME validateTransferEvidenceProposal + answer-exposure cap (from transfer-evidence.ts); unit scoring only counts candidates for the unit message+KC
- 生成：`analyze-calibration.cjs` → `calibration-report.json`；原始输出 `judge-runs/*.json`（18 个）；原始日志 `dual-judge-run.log`

## 覆盖
- units 18（6 sessions / 9 user messages / 2 KCs），A ok 18，B ok 18
- raw candidates：A 42，B 32；valid：A 18，B 20；rejected：A 12，B 12；out-of-unit（同 session 另一条消息的候选，按 unit 过滤不计）：A 12，B 0
- silver ledger：16 行 / 16 个 key，覆盖 10/18 units；8 units 无 silver（含首场 3c0076 judge 超时 0 行，以及历史上 A 未报候选的消息）

## Unit 级（是否至少 1 条通过代码校验的候选）
- 四格：both 12 / aOnly 0 / bOnly 2 / neither 4
- 一致率 88.9%，Cohen κ **0.7273**，positive agreement(Jaccard) 85.7%
- B vs A（A 当参照，非金标）：P 85.7% R 100.0%；A vs B：P 100.0% R 85.7%

## Candidate 级（key = messageId:kcId:criterionId）
- A 18 keys，B 20 keys，union 21，both 17，A-only 1，B-only 3
- quote 逐字相同 8/17（47.1%）；一方包含另一方 7 → 同一片段但 span/引号粒度不同共 15/17
- substance 一致（level/independence/correct/wrongConcept 全同）14/17（82.3%）；strict 一致（再要求 quote 完全相同）8/17（47.1%）
- 字段 κ（union 含 absent）：level 0.496，independence 0.5318；仅在 both keys：level 0.7606，independence 0.7258
- 方向：B 更偏 near（A near 10 / B near 14）且更少判 spontaneous（A spontaneous 10 / B 6；B open_invite 11 / A 5）→ B 在 level/independence 上更保守；两者 correct 在 both keys 上 100% 一致。
- A-only：["466:kc-1a:kc-1a.c2"]；B-only：["469:kc-1a:kc-1a.c1","469:kc-1b:kc-1b.c2","471:kc-1a:kc-1a.c1"]

## 对 ledger 历史产出（silver，非金标）对账
- A 重跑 vs ledger：hit 12 / new 6 / missed 4 → P 66.7% R 75.0%；命中 key 的 level/indep 一致 75.0% / 66.7%
- B vs ledger：hit 13 / new 7 / missed 3 → P 65.0% R 81.3%；命中 key 的 level/indep 一致 76.9% / 61.5%
- 解释：ledger 是历史上 A 的一次不稳定输出，且 8/18 units 无 silver 行；「不在 ledger」不等于 false positive。A 自己重跑也只命中 12/16，新增 6 key → A 自身不稳定（例如 464:kc-1b 本次 A 只给 466 的 out-of-unit 候选，而 466:kc-1b 有效 2 条；469:kc-1a A 空但 out 1 条，471:kc-1a A 空）。

## 预先登记的 provisional 切换门槛（本次全部不通过 → 不切 active）
- FAIL `unit-kappa>=0.80` actual=0.7273
- FAIL `candidate-substance-agreement>=0.85` actual=0.8235
- FAIL `candidate-strict-agreement>=0.70` actual=0.4706
- FAIL `b-only-rate<=0.10` actual=0.15
- FAIL `silver-referenced-B-precision>=0.80` actual=0.65
- FAIL `silver-referenced-B-recall>=0.85` actual=0.8125
- FAIL `human-gold-calibration-present` actual="0 (no human gold; all metrics are silver)"

## 决策
- **NO GATE SWITCH: A remains the only writer; shadow/B stays observational; dual-judge active eligibility requires human-gold calibration (17–40 judge-human pairs) — not satisfied tonight.**
- 不改 active/disputed 资格、不写 learner_evidence、不切 gate；A 仍是 shadow 期间唯一 writer。
- 下一步：取得 17–40 条人工金标（真实学科审阅），再决定 B 模型/成本/局部窗口 prompt、disputed 落库与阈值；当前 B 与 A 共用同一 gateway/skill route（仅不同模型与局部窗口 prompt），不是不同 provider/agent。
