# 预注册：压力/疲劳校准评估（B1）与建议层实验（B3）

> 预注册 id：`pressure-calibration-v1-20261220`（观察性校准） / `advice-layer-experiment-v1-20261220`（建议层实验）
> 写定时间：2026-12-20 夜（CST 2026-12-21 00:xx）；基线 HEAD `b0d3e4cec`。
> 性质：**夜间单人预注册（非盲、非独立 IRB 预注册）**，用于约束后续分析与防止临时改口径；不声称外部权威预注册。
> 状态：校准评估已按本口径跑首轮（数据不足，见 `../data/pressure-calibration*.md`）；**B3 建议层实验未启动**（需产品改造/真实用户样本/伦理审查）。

## 0. 为什么现在不做的事
- **不改公式、不改阈值**（用户 2026-12-20 定调 + `doc/architecture/OPEN-ISSUES-LEARNER-PRESSURE-CALIBRATION.md`）。本预注册只定义「怎么收数据、怎么评估」；不预设任何阈值会被改。
- **不恢复任何学习硬闸**。压力/疲劳信号只能用于提示/建议层；学习是否继续始终由用户决定（`41aaeaa33` 已撤销疲劳封锁）。
- **虚拟学习者不作人类校准证据**。`isVirtualLearner=true` 默认排除；合成夹具（`pressure-fixture.ts`）仅用于自检，永不进真实报告数字。
- **不用关键词/正则/字面相似/默认分值替模型做语义结论**。本线只运输既有状态字段、行为事件（session status/timestamps）与显式枚举；`卡顿/求助` 没有可靠结构化字段 → 不自动派生。

## 1. 观察性校准（B1）

### 1.1 数据单元与字段
- **快照**：`learning_metrics`（`metricType='learning_state'`，`metadata.source` 在允许列表，默认 `teaching-wrapup`）→ 一条 `pressure-snapshot/v1`。
  - 状态输出：`lss/ktl/lf/lsb`、`acwr/form/fatigueRisk/pacing/mature/imbalanced`（全部来自既有 `classifyLoad` 输出，不另算）。
  - 输入侧：`wrapup.evaluation` 的 `sessionLss/sessionKtl/sessionLf/confidence/metricTiers/metricEvidence 是否存在`、`duration`、`turnCount/avgUnderstanding/avgEngagement`；缺失=null，不填默认值。
  - 冷启动：`firstRecordedState`（该 learner 从未有过 `learning_state` 行，任意 source）与 `mature`（`classifyLoad` 的 `ktl≥minKtlForRatio`）；`basis` 四值枚举。
  - 允许来源按 `metadata.source` 白名单：默认只 `teaching-wrapup`；`acwr-controlled-seed` 等受控/种子行**排除**并在 manifest 计数。`synthetic=true` 或 uncommitted 行保留但标 `quality.eligible=false`。
- **结局**：`pressure-outcome/v1`，每个快照 × {24h, 72h} 各一条。
  - `noFollowupSession`：窗口已闭合且窗口内没有任何新 `teaching_session` 开始（`startTime > capturedAt` 且 `≤ capturedAt+horizon`）。它是**行为代理**，不称「放弃」的语义结论。
  - `nextSessionTimedOut`：窗口已闭合、存在下一节且其最终 `status==='timeout'`。
  - 次级字段：`sessionStarts/sessionsCompleted/sessionsTimedOut/sessionsOther`、下一节 `status/duration/wrapup.status/startLagHours`。
  - **窗口未闭合** → `quality.usable=false`、`noFollowupSession=null`；**绝不当阴性**。
  - `卡顿/求助`：不自动派生；只有可选自愿自评（1–5）作为独立信号，缺失不插补、不计入主结局。当前产品无自评通道 → 真实数据 `selfReportRows=0`。
- **隐私**：learner/path/session/evidence/state-row id 一律 HMAC-SHA256 伪名（salt 来自 `OVERNIGHT_BE_SALT` 或本地常量，manifest 只存 salt 指纹）；不落原始 id、邮箱、姓名、对话/证据文本。自评只接受伪名 `learnerKey` + 1–5 整数分，拒绝自由文本。

### 1.2 预注册指标
| 角色 | 指标 | 定义 |
|---|---|---|
| 主结局 | `noFollowupLearning` @72h | 窗口已闭合且窗口内无新开课 |
| 主区分度 | AUROC(acwr → 主结局) | 现有 `classifyLoad` 的 `acwr`；逐 learner 取最新一条 eligible 快照（learner 级，避免同 learner 多快照伪重复） |
| 可靠性 | 分档结局率 | 按现有 `fatigueRisk` 档（low/medium/high）的 event rate + Wilson 95% CI；三档 n≥30 才判单调性 |
| 副结局 | `noFollowupLearning` @24h | 早期描述性，单独报告、不与 72h 混算 |
| 副结局 | `nextSessionTimedOut` | 窗口已闭合且有下一节；snapshot 级 |
| 提前量 | lead time | 对 `nextSessionTimedOut` 事件，回看事件前 7 天，找最早一条 `fatigueRisk='high'` 快照；提前量=事件时刻−该快照时刻；事件时刻=下一节 `endTime`（缺则 `startTime`） |
| 分层 | 冷启动 vs 成熟基座 | `firstRecordedState || mature===false` vs 其余；快照级描述 |
| 朴素基线 | `naive:lastDurationMin` | 最近一次学习时长 `durationMin` |
| 朴素基线 | `naive:previousAcwr` | 上一次 eligible 快照的 `acwr` |
| 无信息参照 | 常量分数 AUROC=0.5 | 由 `lss` 常量/`rawSessionLss` 等自然给出 |

### 1.3 分析规则（冻结）
- **主分析单位**：learner 级（每 learner 最新一条 eligible 且窗口闭合的快照）；snapshot 级只作参考，不作主结论。
- **最低样本**：主分析 learner 级 `n ≥ 30` 且 events∈(0,n) 才允许 `status=min_sample_met_descriptive_only`；否则一律 `insufficient_data / inconclusive`，只展示 n 与描述，不报推断结论。任何分层 `n<30` 标 `sufficient=false`。
- **AUROC**：Mann–Whitney 口径、tie 取平均秩、单类返回 null；95% CI 用确定性 bootstrap（resamples=1000，seed=20261220，`mulberry32`）；`n` 未达门槛不据此下结论。
- **不插补**：缺 `acwr`（冷启动）→ 该分数 n 单列，不填 0、不填均值。
- **多重比较**：所有分数/分层/副结局都是描述性；本预注册不做 α 显著性宣称、不做 p-hacking；主结论只看主结局 + 主区分度在门槛满足后的方向/幅度与 CI。
- **不调参、不选阈值**：即使 n 达标，也只产出评估；任何阈值/公式改动需另立变更 + 新数据验证。`canChangeFormula` 永远 false。
- **不做因果**：观察性、非随机；不与 E1 A/B 混用。
- **提前量**仅对 `nextSessionTimedOut` 作描述；无事件/无 prior 快照→空，不外推。
- **停止规则**：本评估无入组、不设停止；每次采集是固定时点快照，写 `generatedAt`，历史快照不追改（可重算但需保留旧文件/报告时间）。

### 1.4 首轮结果披露（诚实声明）
- 写定本预注册之前，已做**数据覆盖检查**（有多少 `learning_state` 行/多少窗口闭合/有几个可关联 session）。该检查**没有**据结果修改上面的阈值/样本量/分数选择；阈值（30）与指标在首轮运行前已按「保守、可解释、与现有 30 条审计口径一致」设定。
- 首轮（2026-12-21 00:15 CST，dev.db 快照）：29 条 eligible 快照 / 7 名非虚拟 learner；72h 窗口**全部未闭合（0/29）** → 主分析 n=0；24h 闭合 24 条、learner 级 n=5、events=1 → `insufficient_data`。未做任何阈值结论。
- 复采（2026-12-21 07:40 CST，同一 dev.db）：30 条 eligible 快照 / 8 名非虚拟 learner；72h 开始闭合 **2/30**（learner 级 n=2、events=0；1 个 timeout 事件）→ 仍 `insufficient_data`；24h 闭合 24/30、learner 级 n=5、events=1 → 仍 `insufficient_data`。
- 敏感性：排除受控演示账号 `u_acwr_acute_demo_20261219`（通过 CLI `--exclude-user-ids`，非代码硬编码）后 27 条快照（24h learner 级 n=5/events=1；72h n=2/events=0），结论不变（`data/hygiene/`）。
- 所有真实数据结果见 `../data/pressure-calibration*.{md,json}`、`../data/hygiene/`、`../data/dashboard.html`。

## 2. B3：只做建议层实验（未启动）

### 2.1 问题与假设
- H-B3-1（主）：把压力提示从「档位判定 + 可能带压迫感文案」改为「中性措辞 + 不确定性/依据 + 用户自选节奏 + 相对个人基线」后，**24h 内学习者主动继续学习率不下降（非劣）**，且**自愿报告的自主感/被支持感不下降**。
- H-B3-2（副）：显示「暂不足以判断」不会降低继续学习率；「依据」可见不增加焦虑/退出。
- 明确不假设：不期待提高完成率/KTL/满意度来证明学习效果；这些不是主证据。

### 2.2 设计（预注册，未执行）
- **先 shadow 1 周**：T 文案只写影子日志（不改界面/不参与任何调度），核对渲染字段完整、无阻断；再考虑随机对照。
- **随机单位**：learner；按基线活跃度（最近 14 天课次 0 / 1–2 / ≥3）分层，层内 1:1。分配用 `sha256(secret_salt|b3|learnerId)`，salt 不落业务表；分配结果写不可变日志。
- **臂**：
  - C（当前建议层）：现有 pressure 文案/节奏默认值。
  - T（建议层改写）：中性文案 + 不确定性/依据 + 节奏三选一（轻松/正常/加量，模型建议只是默认选中并标「参考」）+ 相对个人基线；**「继续学习」始终可用**。
- **两臂都不改变**：学习入口、任务可用性、收束/完成规则、难度硬门；T 不含任何「高压力→禁止/延迟学习」逻辑（预注册否决任何此类实现）。
- **主结局**：随机后 24h 内是否新开一节 teaching_session（ITT，按分配臂；只从行为表计算）。
- **关键副结局**：自愿自评（1–5：自主感/被支持感；只有加入独立自愿通道后才采，非强制、可跳过、不阻断主流程）；7 天回访；完成率（仅描述，不作为效果证明）；「被打扰/被阻止」反馈计数。
- **非劣界**：24h 继续学习率 T−C 的单侧 95% 下界 ≥ −5pp（Newcombe/Wilson 区间口径）；若 n 不足则只报描述。
- **样本量**：可行性优先，目标 4 周内 ≥100–200 名真实 learner/臂；不达则只报描述并延长招募，不临时改主结局。
- **停止规则**：任一臂出现「学习被阻止/入口不可用」→ 立即停止并回滚 T；出现隐私/安全事件或数据泄露→停止；不做期中疗效窥视；固定窗口结束再分析。
- **排除**：virtual learner、管理员、测试/演示账号（由 manifest 的伪名 exclusion 列表记录）不进任何人类校准/实验结论。

### 2.3 禁止事项（B3 红 lines）
- 不把本实验当「压力公式正确」的证据；校准与建议层实验是两回事。
- 不用虚拟学习者、不靠完成率/KTL/满意度当学习证明。
- 不将任何压力信号接回准入/封锁/强制休息。
- 不做 case 特调（特定 path/session/case/label 的文案或分流规则）。

## 3. 修订记录（Amendment log）
| 版本 | 时间 | 变更 | 原因 |
|---|---|---|---|
| v1 | 2026-12-20 夜 | 初始写定 | — |

## 4. 相关文件
- `PREREG-AB-E1-20261220.md`（多主题配对 A/B，独立于本文件的校准线）
- `E1-EXECUTION-STATUS-20261220.md`（E1 执行：0 入组，未执行）
- `E2-7DAY-VERIFICATION-DESIGN.md`（7 天延迟验证队列）
- `UX-B2-DESIGN.md` + `ux-b2-prototype.html`（B2 产品交互设计原型，非产品代码）
- `../data/pressure-calibration.md` / `../data/pressure-calibration-24h.md` / `../data/dashboard.html`
