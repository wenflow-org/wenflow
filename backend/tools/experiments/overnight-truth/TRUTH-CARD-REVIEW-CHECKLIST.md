# truthCard 学科审阅包 / 核对清单（C1）

- 生成时间：2026-12-20T16:30:08.767Z
- 来源：`learning_paths.aiPromptTemplate.kcAnnotation.conceptKcs`（顶层权威；byStage 旧副本只报告不采用）
- 结构校验：`backend/src/core/truth-card.ts` 的 `normalizeTruthCardWithDiagnostics`（只做结构/枚举/引用完整性，不判断内容真伪）
- 生成脚本：`backend/tools/experiments/overnight-truth/build-truthcard-review-packet.cjs`

## 0. 口径与诚实声明（先读）

- **本轮没有任何真实学科审阅发生：真实 verified = 0。**
- 现有 `verified` 的 2 张（ACWR 测试路径 kc-1a/kc-1b）是 P2 数据通路测试夹具，`reviewedBy` 自述为 “P2 test fixture — not academic review”。**不得当作真实学科 verified，也不得作为“已通过审阅”的证据。**
- 其余 35 张为 `draft` 且 **authorityRefs = 0**：没有可核对的权威来源，不能凭代码/LLM 升为 verified。
- 本包只准备审阅队列、核对项与安全写回脚本；**没有自动 verified，没有改 DB**。

## 1. 汇总

| 指标 | 数量 |
|---|---:|
| 路径 | 12 |
| 唯一 truthCard（pathId+kcId） | 37 |
| 结构校验通过 | 37 |
| sourceStatus=verified（全部为测试夹具） | 2 |
| sourceStatus=draft | 35 |
| 真实学科 verified | 0 |
| 有 authorityRefs | 2 |
| 有 verified authorityRef（仅夹具） | 2 |
| 优先级 P0（夹具需真实审阅）/ P1（有真实课堂）/ P2 | 2 / 27 / 8 |

## 2. 审阅流程（真实学科审阅人执行）

1. 打开 `truthcard-review-packet.json` 中该卡的 `claim / criteria / boundaryCases / commonMisconceptions / caseBank / transferProbeSeeds / authorityRefs`。
2. 核对 `authorityRefs[].citation/quote/locator/url`：必须是真实权威来源，quote 必须逐字来自来源，不得 LLM 改写或编造。draft 卡当前没有 authorityRefs → 先补来源或标 `draft`，不要直接标 verified。
3. 学科内容审阅：claim 是否正确；criteria 是否可判定且覆盖 claim；boundaryCases 的 in/out 是否成立；commonMisconceptions 是否确为常见误解；caseBank/probeSeeds 是否适合作为迁移探测且不泄露答案。
4. 填 `truthcard-review-decisions.template.json`（另存为真实 decisions 文件）：`reviewer`（真实姓名/身份）、`reviewerKind: "human-subject-reviewer"`、`subjectReviewAttested: true`、`reviewedAt`、每条 decision 的 `ref/normalizedHash/sourceStatus/reviewedBy/reviewedAt`，以及被核验 authorityRef 的 `verifiedBy/verifiedAt/quoteCheckedVerbatim:true/note`。
5. 先 dry-run：`node backend/tools/experiments/overnight-truth/apply-truthcard-review.cjs --decisions=<file>`；确认输出全部 PASS 后再加 `--apply`。
6. `--apply` 会先用核心 `validateTruthCard` 复核每张卡（`verified` 必须满足：非空 authorityRefs + 非空 reviewedBy + 至少一个 authorityRef 同时有 verifiedBy 与 verifiedAt），全部通过才写库；写前自动备份 `learning_paths.aiPromptTemplate` 到 `overnight-truth/backups/`。

### 会被 apply 脚本拒绝的情况

- decisions 文件仍是模板/占位符（`<...>`、空 reviewer、`subjectReviewAttested !== true`、`reviewerKind !== human-subject-reviewer`）；
- `reviewedBy` 含 `test fixture` / `not academic review` / `ai` / `llm` 等非学科审阅标记；
- `ref` 不在 packet / `normalizedHash` 与当前卡片不一致 / `truthCardVersion` 已变化（防止审阅对象漂移）；
- 标 `verified` 但缺 authorityRefs / reviewedBy / 至少一个 (verifiedBy+verifiedAt) 的 authorityRef；
- 任何 decision 复核失败 → **整批不写**（保持原状）。

## 3. 优先审阅样本（多 case：3 条路径 / 6 张卡）

| 顺序 | ref | 名称 | 原因 |
|---:|---|---|---|
| 1 | `lp_acwr_acute_demo_20261219::kc-1a@truthCard/v1@2026-12-17.1` | 向量线性组合是系数乘箭头再相加 | 现有 verified 仅为测试夹具，需真实学科审阅（先补权威来源/审阅人） |
| 2 | `lp_acwr_acute_demo_20261219::kc-1b@truthCard/v1@2026-12-17.1` | 秩等于向量组中独立方向的个数 | 现有 verified 仅为测试夹具，需真实学科审阅（先补权威来源/审阅人） |
| 3 | `lp_1797528696078_ku1idi8::kc-2a@truthCard/v1@2026-12-17.1` | 伯努利总压常数一般沿流线守恒 | 有 8 节完成课堂；draft 且无 authorityRefs，优先补来源并审阅 |
| 4 | `lp_1797528696078_ku1idi8::kc-2b@truthCard/v1@2026-12-17.1` | 动量定理把气流下偏转为升力 | 有 8 节完成课堂；draft 且无 authorityRefs，优先补来源并审阅 |
| 5 | `lp_1797647065346_1cm3vfo::kc-1a@truthCard/v1@2026-12-17.1` | DNS 解析与 TCP/TLS 建连是请求前两段 | 有 6 节完成课堂；draft 且无 authorityRefs，优先补来源并审阅 |
| 6 | `lp_1797647065346_1cm3vfo::kc-1b@truthCard/v1@2026-12-17.1` | 总耗时等于各 Timing 分段相加 | 有 6 节完成课堂；draft 且无 authorityRefs，优先补来源并审阅 |

## 4. 全部卡片核对表（37 张）

| 优先级 | ref | 名称 | sourceStatus | 学科审阅状态 | refs / verified refs | 缺口（gaps） | 结构 |
|---|---|---|---|---|---|---|---|
| P0 | `lp_acwr_acute_demo_20261219::kc-1a@truthCard/v1@2026-12-17.1` | 向量线性组合是系数乘箭头再相加 | verified | FIXTURE_ONLY_NOT_SUBJECT_REVIEWED | 1 / 1 | fixture-reviewer-label-not-subject-review, byStage-stale-copy-differs | ok |
| P0 | `lp_acwr_acute_demo_20261219::kc-1b@truthCard/v1@2026-12-17.1` | 秩等于向量组中独立方向的个数 | verified | FIXTURE_ONLY_NOT_SUBJECT_REVIEWED | 1 / 1 | fixture-reviewer-label-not-subject-review, byStage-stale-copy-differs | ok |
| P1 | `lp_1797528696078_ku1idi8::kc-2a@truthCard/v1@2026-12-17.1` | 伯努利总压常数一般沿流线守恒 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt, duplicate-kc-id-different-concept | ok |
| P1 | `lp_1797528696078_ku1idi8::kc-2b@truthCard/v1@2026-12-17.1` | 动量定理把气流下偏转为升力 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt, duplicate-kc-id-different-concept | ok |
| P1 | `lp_1797528696078_ku1idi8::kc-2c@truthCard/v1@2026-12-17.1` | 环量统一上下表面速度差与下洗 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |
| P1 | `lp_1797528696078_ku1idi8::kc-2d@truthCard/v1@2026-12-17.1` | 等时到达假设不是升力必要条件 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |
| P1 | `lp_1797528696078_ku1idi8::kc-3a@truthCard/v1@2026-12-17.1` | 环量同时给出上下表面速度差 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |
| P1 | `lp_1797528696078_ku1idi8::kc-3b@truthCard/v1@2026-12-17.1` | 环量同时给出压强差与下洗 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |
| P1 | `lp_1797528696078_ku1idi8::kc-3c@truthCard/v1@2026-12-17.1` | 环量升力讲法限于低速定常不可压 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |
| P1 | `lp_1797647065346_1cm3vfo::kc-1a@truthCard/v1@2026-12-17.1` | DNS 解析与 TCP/TLS 建连是请求前两段 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |
| P1 | `lp_1797647065346_1cm3vfo::kc-1b@truthCard/v1@2026-12-17.1` | 总耗时等于各 Timing 分段相加 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |
| P1 | `lp_1797647065346_1cm3vfo::kc-2a@truthCard/v1@2026-12-17.1` | 图片编码格式与像素尺寸决定单图传输量 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |
| P1 | `lp_1797647065346_1cm3vfo::kc-2b@truthCard/v1@2026-12-17.1` | 并发请求数放大连接与排队压力 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |
| P1 | `lp_1797647065346_1cm3vfo::kc-2c@truthCard/v1@2026-12-17.1` | 体积与并发两条线索共同判定传输段瓶颈 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |
| P1 | `lp_1797647065346_1cm3vfo::kc-3a@truthCard/v1@2026-12-17.1` | 浏览器缓存命中跳过 DNS 与建连段 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |
| P1 | `lp_1797647065346_1cm3vfo::kc-3b@truthCard/v1@2026-12-17.1` | 服务器缓存只缩短响应段不跳过建连 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |
| P1 | `lp_1797647065346_1cm3vfo::kc-3c@truthCard/v1@2026-12-17.1` | Cache-Control 与 ETag 决定缓存是否仍有效 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |
| P1 | `lp_1797647463541_r6r0qun::kc-1a@truthCard/v1@2026-12-17.1` | 向量线性组合是系数乘箭头再相加 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |
| P1 | `lp_1797647463541_r6r0qun::kc-1b@truthCard/v1@2026-12-17.1` | 秩等于向量组中独立方向的个数 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |
| P1 | `lp_1797653375131_ekai9lv::kc-1a@truthCard/v1@2026-12-17.1` | ADL 六项失能程度决定照护人力强度 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |
| P1 | `lp_1797653375131_ekai9lv::kc-1b@truthCard/v1@2026-12-17.1` | 照护强度信号对应三条路径的人力结构 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |
| P1 | `lp_1797659666908_vt2b1na::kc-1a@truthCard/v1@2026-12-17.1` | 条约冲击逐层瓦解天朝秩序 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |
| P1 | `lp_1797659666908_vt2b1na::kc-1b@truthCard/v1@2026-12-17.1` | 压力升级迫使清廷由羁縻转向自强 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |
| P1 | `lp_1797659666908_vt2b1na::kc-1c@truthCard/v1@2026-12-17.1` | 历史观点须交代因果链关键环节 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |
| P1 | `lp_1797660329467_sqzo998::kc-1a@truthCard/v1@2026-12-17.1` | 薪资股权结构含确定与条件性收益 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |
| P1 | `lp_1797660329467_sqzo998::kc-1b@truthCard/v1@2026-12-17.1` | 总包可比口径按年化现金加股权折算 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |
| P1 | `lp_1797733638404_wxaz3ka::kc-1a@truthCard/v1@2026-12-17.1` | 同涨共变不等于 A 导致 B | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |
| P1 | `lp_1797782602635_z5s9mza::kc-1a@truthCard/v1@2026-12-17.1` | 后见之明偏差使结果后解释显得必然 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |
| P1 | `lp_1797782602635_z5s9mza::kc-1b@truthCard/v1@2026-12-17.1` | 事前可证伪判断须在结果前给出可被推翻的条件 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |
| P2 | `lp_1797647667510_h50fdu5::kc-1a@truthCard/v1@2026-12-17.1` | 反馈失效可归因于事实、情绪、跟进三环之一 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |
| P2 | `lp_1797647667510_h50fdu5::kc-1b@truthCard/v1@2026-12-17.1` | 可核对的具体行为是反馈事实环的判据 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |
| P2 | `lp_1797649231244_nvaxqck::kc-1a@truthCard/v1@2026-12-17.1` | 立项必要性取决于业务价值与替代方案对比 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |
| P2 | `lp_1797649231244_nvaxqck::kc-2a@truthCard/v1@2026-12-17.1` | 需求真实性以可核验行为证据为准 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |
| P2 | `lp_1797651695712_cd3n0ao::kc-1a@truthCard/v1@2026-12-17.1` | 教育是有目的培养人的社会活动 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |
| P2 | `lp_1797651695712_cd3n0ao::kc-1b@truthCard/v1@2026-12-17.1` | 教育本质与起源的基本问题域 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |
| P2 | `lp_1797651695712_cd3n0ao::kc-1c@truthCard/v1@2026-12-17.1` | 教育与社会、人的双向作用机制 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |
| P2 | `lp_1797651695712_cd3n0ao::kc-1d@truthCard/v1@2026-12-17.1` | 教育目的到课程教学德育的层次转化 | draft | PENDING_SUBJECT_REVIEW | 0 / 0 | missing-authority-refs, no-verified-authority-ref, missing-reviewedBy, missing-reviewedAt | ok |

## 5. 结构校验与数据问题

- 37/37 张卡通过核心结构校验（criteria 1–4、boundaryCases 含 out 与 in/contested、caseIds 唯一、sourceRef 可解析等）。
- `lp_1797528696078_ku1idi8` 的 `kc-2a`、`kc-2b` 各自出现 2 次（不同 conceptId：concept-1 / concept-2）：同一 kcId 挂在两个 concept 下，审阅时需确认权威映射；本包按第一个出现去重并在 `issues` 记录。
- ACWR 路径顶层 `conceptKcs` 是 verified（测试夹具），`byStage` 里仍是 draft 旧副本：两者不一致 → 已记录 `byStage-copy-differs`；教学/证据以顶层 `conceptKcs` 为准，本轮不改 byStage。
- 35 张 draft 没有任何 `authorityRefs`（`missing-authority-refs` + `no-verified-authority-ref` + `missing-reviewedBy` + `missing-reviewedAt`）：**这是真实 verified 的最大前置，不是代码能补的**。

## 6. 产物文件

- `truthcard-review-packet.json` — 全量结构/来源/缺口/审阅状态 + sample + issues
- `truthcard-review-decisions.template.json` — 待真实审阅人填写的 decisions 模板
- `apply-truthcard-review.cjs` — dry-run 默认；仅 `--apply` 且全部入口校验通过才写库（写前备份）
- `build-truthcard-review-packet.cjs` / `render-truthcard-checklist.cjs` — 可重跑生成
