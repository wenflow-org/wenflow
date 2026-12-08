# 教育理论地图（理念宪法）

> 📌 类型：参考资料（教育理论基座：教学法条文的文献、证据与代码落点索引）｜索引见 [doc/README.md](../README.md)。

> 本文档为 Wenflow 教育 Agent 的**理论基座**：所有教学法/心理学/神经科学/LLM 方向的理念、引用文献与落点索引。
> 用途：prompt 规则编写、学习状态指标设计、learn agent 调度策略设计的**理论依据引用源**。
> 规范：新增任何教学法条文或指标时，应在此登记理论来源（含 DOI/arXiv ID）与代码落点，防止"理论漂移"；引用按「文件 + 规则/字段名」定位，行号仅作示意并可能漂移。
> 文献状态：标注 ✅ 的文献均已核实（Crossref / arXiv / Wikisource / Wikipedia）；标注 ⚠️ 的为存在出入的引用。

---

## 一、总体框架：理论 × Wenflow 四层映射

```
Goal 层（目标澄清）        Path 层（路径规划）         Teach 层（教学回合）            Learn 层（画像/沉淀）
─────────────────────   ──────────────────────   ───────────────────────────   ──────────────────────────
自我决定论 SDT ①         认知结构/图式/概念图       认知负荷理论（三分法）⑧         记忆巩固与睡眠 ⑭
目标设定理论 ②           间隔效应 / 检索练习 ⑨     心流理论 ⑥                   自我调节学习 SRL ⑫
动机访谈 / 认知共情      交错学习 ⑩                 Yerkes-Dodson 唤醒度 ⑦      元认知训练 ⑬
认知带宽自报（负荷）      有效失败 PF ⑪            苏格拉底法 / ICAP ⑤           生成效应 ④
                       首胜体验（自我效能）         情绪脚手架 / 成长型思维 ③      测试效应 ⑨
                                                 费曼技巧 / 自我解释 ⑮          行为强化 / 游戏化
```

---

## 二、教学 / 心理 / 神经科学理论清单

> 落点以「文件 + 字段/函数名」为准，行号仅作示意并可能漂移。

### ① 自我决定论（Self-Determination Theory, SDT）
- **文献**：Deci & Ryan (1985) *Intrinsic Motivation and Self-Determination in Human Behavior*；Ryan & Deci (2000) *Self-determination theory and the facilitation of intrinsic motivation*（[DOI 10.1037/0003-066X.55.1.68](https://doi.org/10.1037/0003-066X.55.1.68)）。✅ Crossref 核实
- **核心观点**：三大基本心理需求——**自主（Autonomy）/ 胜任（Competence）/ 归属（Relatedness）**。外部控制性奖励侵蚀内在动机（Deci 1971）；信息性反馈增强内在动机（CET 子理论）；内部化程度分四级（外部调节→内摄→认同→整合）。
- **Wenflow 落点**：**显式命名缺失**。工程上已实现自主（goal 确认制 `goal-conversation.yaml`"state.stage 只有用户确认方案后才输出 ready"）、胜任（XP/成就/掌握证据反馈）；归属缺失（peer 是教学功能非关系）。
- **建议**：learner-model 画像扩展 autonomy/competence/relatedness 三需求评估；`profile-learner-model-agent/types.ts` 的 `motivationTrigger / motivationNarrative` 字段与 SDT 动机谱对齐；学习状态页反馈语言避免控制性措辞。

### ② 目标设定理论（Goal-Setting Theory）
- **文献**：Locke & Latham (1990) *A Theory of Goal Setting & Task Performance*；(2002) *Building a practically useful theory of goal setting*（[DOI 10.1037/0003-066X.57.9.705](https://doi.org/10.1037/0003-066X.57.9.705)）。✅ Crossref 核实
- **核心观点**：具体、有难度、有反馈的目标驱动最佳表现；目标承诺与自我效能是调节变量。
- **Wenflow 落点**：success_criteria 可观察化（`goal-conversation.yaml`"proposing 硬条件 4 项：… success_criteria 至少 1 条可观察结果"）；firstDeliverable 锚定（`path-planning.yaml`"预算不足时优先保留 hub concept 与 firstDeliverable 相关阶段"）。部分实现。
- **建议**：多目标预算台账中为每个 goal 维护"承诺难度"与反馈闭环。

### ③ 成长型思维（Growth Mindset / Implicit Theories）
- **文献**：Hong, Chiu & Dweck (1995) *Implicit theories of intelligence*（[DOI 10.1007/978-1-4899-1280-0_10](https://doi.org/10.1007/978-1-4899-1280-0_10)）；Dweck (2006) *Mindset*。✅ Crossref 核实
- **核心观点**：能力可塑信念（incremental theory）→ 更愿意接受挑战、从失败恢复；过程导向表扬（努力/策略）优于能力导向表扬。
- **Wenflow 落点**：**部分**——`teaching-turn.yaml`「成长型思维语言规范（表扬与纠错通用，全策略继承）」已实现过程表扬 / 失败归因于策略 / "还没"框架 / 禁特质语言，并进"自检五件事"第 ④ 条；仍缺 wrapup 反馈语言接同一规范。
- **建议**：Learn 层反馈语言规范（process praise 条文）。

### ④ 生成效应（Generation Effect）
- **文献**：Slamecka & Graf (1978) *The generation effect*（[DOI 10.1037/0278-7393.4.6.592](https://doi.org/10.1037/0278-7393.4.6.592)）。✅ Crossref 核实
- **核心观点**：自己生成的信息比被动阅读记忆更牢。
- **Wenflow 落点**：**已实现未命名**——`teaching-turn.yaml`（"用自己的话讲给一个不懂的人听" / 交付物由学生自产 / "无提示下独立完成才算完成"）、`teaching-wrapup.yaml`（actionPlan 检索式自测）。
- **建议**：补理论注释，防止后续"给答案"式回归。

### ⑤ ICAP 框架（Interactive-Constructive-Active-Passive）
- **文献**：Chi & Wylie (2014) *The ICAP framework: Linking cognitive engagement to active learning outcomes*（[DOI 10.1080/00461520.2014.965823](https://doi.org/10.1080/00461520.2014.965823)）；Chi (2009) 前身（[DOI 10.1111/j.1756-8765.2008.01005.x](https://doi.org/10.1111/j.1756-8765.2008.01005.x)）。✅ Crossref 核实
- **核心观点**：学习活动按认知参与度分四档：**交互 > 建构 > 主动 > 被动**；建构（自己解释/产出）与交互（对话协商）显著优于被动接受。
- **Wenflow 落点**：**概念层落地，字段层已退役（2026-12-05）**——课堂阶段形态以它为设计依据（`CLASSROOM_PHASE_PROTOCOL_2026-11-26.md`：填空是 Active、成句解释前身是 Constructive；`teaching-turn` 的产出请求是建构/交互驱动）。任务层曾有逐任务自贴的 `icapLevel` 标签（`path-task-design.yaml` 的档位映射与「同阶段非递减」约束），自引入起没有任何运行时读者：模型自贴的参与度标签不是参与度证据，只增加输出负担，已连同库表列一并删除（迁移 `20261205120000_drop_subtasks_icap_level`，防回流守卫 `backend/src/skills/__tests__/retired-fields.test.ts`）。
- **建议**：不再以字段形式给任务贴参与度档位；若要做「ICAP 最低档门槛」（每轮至少 Active 以上），应落在课堂回合的产出请求形态上，并以学习者的实际产出为证据。

### ⑥ 心流理论（Flow Theory）
- **文献**：Csikszentmihalyi (1975) *Beyond Boredom and Anxiety*；(1990) *Flow*。Schaffer (2013) 七条件。✅ Wikipedia 核实
- **核心观点**：心流三条件——清晰目标、即时反馈、**挑战与技能平衡**；挑战过低→无聊，过高→焦虑；SAKI（Pask 1956）是"平衡难度"教学机器的早期先例。
- **Wenflow 落点**：**缺失（命名）**。`services/learner/LearnerSnapshotService.ts`（`challengeLevelCap / paceMode` 推导）与 `path-task-design.yaml`"首任务低门槛 / 认知难度梯度"是近似实现。
- **建议**：Teach 层"认知负荷三路由"（`teaching-turn.yaml`"三路由"条文，loadIndex 0.6-0.8 愤悱带）补心流理论注释（低压升维/高压降维 = 无聊/焦虑两端的回归心流通道）。

### ⑦ Yerkes-Dodson 唤醒度定律（Inverted-U）
- **文献**：Yerkes & Dodson (1908) *The relation of strength of stimulus to rapidity of habit-formation*（[DOI 10.1002/cne.920180503](https://doi.org/10.1002/cne.920180503)）。✅ 公认文献
- **核心观点**：表现随唤醒度倒U变化——唤醒不足→动机低；过度唤醒→表现崩溃；中等唤醒最优。
- **Wenflow 落点**：**已实现但未命名（无理论注释）**。LSS/LSB 阈值设计沿用倒U假设；现行 `services/learner/LearnerSnapshotService.ts`（`paceMode：lf≥6 或 lsb<0 → recover；趋势向好 → push`）是倒U的量化实现。
- **压力曲线口径**：admin 学习者详情"压力曲线"使用 `learning_metrics` 真实指标历史（`getStateTrendWindow`，与用户侧 `/state/trends` 同源），见 `LearnerDetail.vue` 压力记录卡片；不使用学习分钟数 EWMA（运动科学 Banister 隐喻，无学习场景效度，且与指标卡 LSS/LF 0-10 体系量纲冲突）。
- **建议**：给 `LearnerSnapshotService` 阈值与 LSS/LSB 指标补理论注释；"不愤不启"三路由的唤醒度映射；EWMA 系数（0.95/0.05、0.7/0.15）待真实数据拟合。

### ⑧ 认知负荷理论（Cognitive Load Theory, CLT）
- **文献**：Sweller (2010) *Cognitive load theory: Recent theoretical advances*（[DOI 10.1017/cbo9780511844744.004](https://doi.org/10.1017/cbo9780511844744.004)）；Sweller (2019) 综述（[DOI 10.4324/9780429283895-1](https://doi.org/10.4324/9780429283895-1)）；worked example 效果（[DOI 10.1007/978-1-4419-8126-4_8](https://doi.org/10.1007/978-1-4419-8126-4_8)）。✅ Crossref 核实
- **核心观点**：工作记忆容量有限；负荷三分——**内在（intrinsic）/ 外在（extraneous）/ 生成（germane）**；生成负荷需要"有益困难"（desirable difficulty）而非信息冗余。
- **Wenflow 落点**：**已实现**——外在负荷管理：单焦点≤5 知识点（`teaching-turn.yaml`"knowledge.points 最多输出 5 个、单焦点主讲"）、回复形态预算（`teaching-turn.yaml`"形态预算：默认不超过 3 个短块"）、长对话压缩（`TeachingContextCompressionService.ts`）、conceptLoad=low 不引新概念（`teaching-turn.yaml`"conceptLoad=low 时不要引入新核心概念"）；内在负荷量测：loadIndex（前端交互特征，`TeachingContextBuilder.ts`"loadIndex 仅供 LLM 判断"）。
- **缺口**：**生成负荷（desirable difficulty）未系统化**——只靠 `teaching-turn.yaml`"轻量升级条文"；"认知负荷三路由"的"低压升维"是生成负荷的正规化实现。
- **interactionProfile 注入**：`AITeachingCoordinator.ts` scenario 组装含 `interactionProfile`，`teaching-turn/index.ts` 拆包并传入 KV 前缀缓存尾部；漏注入会让 loadIndex 的 4 条规则空转。
- **相关落点**：`knowledgeStateSummary`（`profile-lesson-enrich.yaml` 第 6 输出字段）为 LBM 式文本化知识状态摘要，作为 loadIndex 之外的**会话级状态浓缩**通道，供预测器与教学决策直接读取（理论依据见第四节 LBM 行）。

### ⑨ 测试效应 / 检索练习（Testing Effect / Retrieval Practice）
- **文献**：Karpicke & Roediger (2007) *Expanding retrieval practice... equally spaced retrieval enhances long-term retention*（[DOI 10.1037/0278-7393.33.4.704](https://doi.org/10.1037/0278-7393.33.4.704)）；Karpicke & Roediger (2008) *The critical importance of retrieval for learning*（[DOI 10.1126/science.1152408](https://doi.org/10.1126/science.1152408)）；Smith, Roediger & Karpicke (2013)（[DOI 10.1037/a0033569](https://doi.org/10.1037/a0033569)）。✅ Crossref 核实
- **核心观点**：检索 > 重读；**等距检索比递增检索更利于长期记忆**；无反馈的检索仍有收益但带反馈更强。
- **Wenflow 落点**：**已实现**——`teaching-wrapup.yaml`"actionPlan 至少 1 条检索式自测"、`teaching-turn.yaml`"开场承接检索题"（priorLearningContext 承接）、费曼 reflect（"用自己的话讲给一个不懂的人听"）、checkpoint（`teaching-turn.yaml`"本轮流程控制信号"内 checkpoint 字段）。
- **复习闭环**：due API + 复习课已具备——`review:completed` 事件 + 复习课降级（`KnowledgeStateService.allowDegrade`）；间隔策略参考 Karpicke（等距 vs 递增的权衡，现状取目标保留期 15% 中间值）。

### ⑩ 交错学习（Interleaving）
- **文献**：Rohrer & Taylor (2007) *The shuffling of mathematics problems improves learning*（[DOI 10.1007/s11251-007-9015-8](https://doi.org/10.1007/s11251-007-9015-8)）；Rohrer (2006) 分块 vs 混合。✅ Wikipedia 核实
- **核心观点**：混合不同类型练习 > 分块练习（学会"何时用哪个方法"）；与间隔效应同为 desirable difficulty 家族。
- **Wenflow 落点**：**部分**——`teaching-turn.yaml`「复习题的策略选择框架（交错学习）」已实现"不预告方法 + 对比式回捞"；跨里程碑 hub 回捞（`path-planning.yaml`"hub concept 必须被非首阶段 milestone 显式复用"）与 consolidate 任务（`path-task-design.yaml`「consolidate **不强制每阶段 ≥1**：只有真正收束一个判断能力时才用」；2026-11 起不再逐阶段回捞）仍是间隔/检索而非交错；`teaching-turn.yaml`"knowledge.points 最多 5 个单焦点主讲"约束与回合内交错存在张力。
- **建议**：交错应在**任务/会话粒度**落地（学习预算台账的轮换编排、复习课混合概念），不破坏回合内单焦点。

### ⑪ 有效失败（Productive Failure）
- **文献**：Kapur (2009) *Productive failure in mathematical problem solving*（[DOI 10.1007/s11251-009-9093-x](https://doi.org/10.1007/s11251-009-9093-x)）；Kapur (2010)（[DOI 10.1007/s11251-010-9144-3](https://doi.org/10.1007/s11251-010-9144-3)）；Kapur (2012)（[DOI 10.1007/s11251-012-9209-6](https://doi.org/10.1007/s11251-012-9209-6)）。✅ Crossref 核实
- **核心观点**：先让学生尝试解决（即使失败），再提供指导，比直接讲解产生更深学习；失败激活相关图式。
- **Wenflow 落点**：**已系统实现**——`teaching-turn.yaml`"有效失败模式（Productive Failure）"完整条文：Phase 1 生成期（不给标准解法、只给情感支持与最多 1 个轻量脚手架、鼓励多解法尝试并记录 `analysis.rsmAttempts`）→ Phase 2 整合期（学生解法与标准解法对比）→ 逃生舱（连续 2 轮 frustrated 或 loadIndex>0.85 退出为 scaffold）；配合"认知负荷三路由"条文。
- **建议**：与"不愤不启"三路由天然契合（精准点拨前给学生挣扎空间）；苏格拉底阶梯即有效失败的对话形态。

### ⑫ 自我调节学习（Self-Regulated Learning, SRL）
- **文献**：Zimmerman (1989) *Models of self-regulated learning*（[DOI 10.1007/978-1-4612-3618-4_1](https://doi.org/10.1007/978-1-4612-3618-4_1)）；Zimmerman & Risemberg (1997)（[DOI 10.1006/ceps.1997.0919](https://doi.org/10.1006/ceps.1997.0919)）。✅ Crossref 核实
- **核心观点**：三阶段循环——**前思（Forethought：规划/目标）/ 表现（Performance：自我监控）/ 反思（Self-Reflection：归因/调整）**。
- **Wenflow 落点**：**部分**——① metacognitive knowledgeType 完整链路（`teaching-turn.yaml`"knowledgeType=metacognitive 优先 reflect/diagnose/motivate"；`pedagogy.config.ts` metacognitive 块）；画像 `metacognitionLevel`（`profile-learner-model-agent/types.ts`）。② **`srlPhase` 字段已退役（2026-12-05）**：原实现由最新会话状态粗派生（无会话→forethought、active/paused→performance、其余→self-reflection）并投影进诊断载荷，但提示词、前端、规则都没有消费点——只按会话状态贴的阶段标签不构成自我调节证据，已连同 `deriveSrlPhase` 与投影一并删除（`LearnerSnapshotService.ts` / `LearnerProjectionService.ts` / `profile-learner-model-agent/types.ts`）。
- **缺口**：三阶段循环尚无实证落点——判据若要做，应来自学习者自我监控的证据（计划 / 监控 / 反思的实际产出），而不是会话状态；三阶段**未接干预路由**（前思/表现/反思无对应教学动作）。
- **建议**：wrapup actionPlan 可作为反思阶段产物，下一节开场承接（`teaching-turn.yaml`"开场承接检索题"）即下一循环的前思输入；learn agent 出口提供 SRL 三阶段状态视图（字段/派生已就位，缺呈现与阶段化动作）。

### ⑬ 元认知训练（Metacognition）
- **文献**：Flavell (1979) *Metacognition and cognitive monitoring*（[DOI 10.1037/0003-066X.34.10.906](https://doi.org/10.1037/0003-066X.34.10.906)）。✅ 公认文献
- **核心观点**：对自身认知过程的计划、监控、评估；元认知监控可被刻意训练。
- **Wenflow 落点**：**部分**——① metacognitive 链路完整；`teaching-turn.yaml`"理解/负荷须可引用证据"（自检五件事）即元认知证据纪律。② **校准闭环已有数据驱动实现**：`services/learner/calibration.service.ts:20` `computeCalibrationBias`（由 `memory_traces` 的 masteryScore × FSRS stability/difficulty 判 overconfident / underconfident，样本 <5 保持 accurate，并并入最近 10 次完结会话的隐藏自评信号）→ 画像覆盖 `cognitive.selfAssessmentAccuracy`（`agents/profile-learner-model-agent/profile-aggregator.ts:178-180`）→ 教学链消费（`services/ai-teaching/teaching-session-lifecycle.ts:1130` 取偏置 → `services/memory/memory-trace.service.ts:177-179`：overconfident 降 0.1 / underconfident 升 0.05）；管理端可见该项（`frontend/src/views/admin-redesign/LearnerDetail.vue:1827`「自评准确度」）。
- **缺口**：**无面向学习者的"自评→对照→校准"训练环节**——`selfAssessmentSignal` 仍是隐藏信号（prompt 明示不主动询问、不在 reply 提及），学习者看不到自己的校准结论与偏置。
- **建议**：复习课加入"自评→对照→校准"环节；Learn 层出口展示校准结论（字段与闭环已就位，缺训练呈现）。

### ⑭ 记忆巩固与睡眠（Memory Consolidation / Sleep）
- **文献**：Rasch & Born (2013) *About sleep's role in memory*（[DOI 10.1152/physrev.00032.2012](https://doi.org/10.1152/physrev.00032.2012)）；Walker & Stickgold (2004) sleep-dependent consolidation。✅ 公认文献
- **核心观点**：睡眠期突触重放与巩固；跨日间隔复习受益于巩固窗口。
- **Wenflow 落点**：**部分**——① 复习调度跨日递增：`services/memory/actr.ts:28` `reviewIntervalDays`——Cepeda 10-20% 中间值 15% + SM-2 式 `intervalFactor`（复习成功倍增，clamp 上限 32×）。② **睡眠窗口锚定已实现**：`services/memory/memory-trace.service.ts:191` `snapToActiveWindow`——dueAt 落在 23:00-07:00 睡眠区（常量 `:185-188`）推至次日 09:00 活跃窗口；**首次提取保证至少跨 1 个睡眠周期**（注释引 Rasch & Born 2013 / Gais 2006），`computeDueAt`（`:217-220` / `:260`）统一调用。
- **缺口**：**无"今日复习"与睡眠建议的联动**——`services/metrics/LearningMetricService.ts:312` 仍是一句泛健康建议；到期日为何跳过夜间无用户可读解释；无就寝时间感知的提醒或复习窗口提示。
- **建议**：把已含睡眠窗口的 dueAt 接进用户可见的"今日/明日复习"，与睡眠建议同屏联动（后端锚定已就位，缺呈现与联动）。

### ⑮ 自我解释效应（Self-Explanation Effect）
- **文献**：Chi, de Leeuw, Chiu & LaVancher (1994) *Eliciting self-explanations improves understanding*（Cognitive Science 18:439-477）。✅ 公认文献（Crossref 检索有噪声但该文为领域经典）
- **核心观点**：要求学习者解释"为什么"显著提升理解与迁移。
- **Wenflow 落点**：**已实现但未命名**——`teaching-turn.yaml`"用自己的话讲给一个不懂的人听"；`teaching-peer-reinforcement.yaml`（feynman 策略）。对外 README 的核心机制表只保留「教育理论映射」入口，具体理论条目以本文档为准。
- **建议**：在费曼 reflect 条文旁补"自我解释效应"理论注释，与 §五 未命名表同步。

### ⑯ 预测校准方法论（可证伪置信度 / Empirical Calibration）
- **文献**：Popper (1959) *The Logic of Scientific Discovery*（可证伪性方法论）；UKT 不确定性感知 KT（pykt.org/ukt）；CIKT（[arXiv 2505.17705](https://arxiv.org/abs/2505.17705)，预测-反馈迭代）；学习分析荟萃（[DOI 10.1177/21582440251336707](https://doi.org/10.1177/21582440251336707)，干预须闭环才有效）。✅ arXiv/DOI 核实
- **核心观点**：对学习者的任何量化断言（掌握度/风险/置信度）必须**可被现实检验**——断言留档、结果回写、命中率统计；无 ground truth 的自报置信度没有认知价值。
- **Wenflow 落点**：**已实现**——`learning-predictor` skill（任务前预测 stallRisk/tone/depth，含自洽约束与保守兜底）+ `PredictionCalibrationService.ts`（`prediction_records` 表：预测留档 → task:completed 回写实际结果 → `empiricalStats` 命中率/校准桶）+ 实证可靠性随预测交付（`learnerPrediction.reliability`，样本 <5 置 null）+ 教学 Agent 消费规则（`teaching-turn.yaml` learnerPrediction 条）+ 后台校准可视化（`GET /admin/learner-models/:userId/predictions`，LearnerDetail 校准卡片）。
- **替换的旧做法**：`profile-aggregator.calculateConfidence` 拍脑袋公式（(sessions/10+0.5+0.5)/3）仍存在于画像聚合（其输出仅作展示，不作为决策置信度使用）；预测器置信度已全部走实证命中率。
- **校验纪律**：校准桶应**单调递增**（预测风险越高实际困难率越高）——非单调即预测器失效信号；命中率统计必须带样本数 n，n<5 不得引用。
- **证据缺口**：单调性需要 3-6 个月真实校准数据才能检验；session-wrapup 评估尚无 LLM 与人类专家的一致性对标。

---

## 三、神经科学底座（支撑"认知预算"叙事）

| 概念 | 文献 | 与 Wenflow 的关系 |
|---|---|---|
| 工作记忆容量 4±1 | Cowan (2010) *The magical mystery four*（[DOI 10.1177/0963721409359277](https://doi.org/10.1177/0963721409359277)） | 支撑 `teaching-turn.yaml`"knowledge.points 最多输出 5 个、单焦点主讲"与回复形态预算 |
| 幂律遗忘 / Base-Level Activation | Anderson & Schooler (1991)（[DOI 10.1111/j.1467-9280.1991.tb00174.x](https://doi.org/10.1111/j.1467-9280.1991.tb00174.x)） | M2 记忆引擎 `backend/src/services/memory/actr.ts` 的直接数学基础 |
| 间隔效应 / 遗忘曲线 | Ebbinghaus (1885)；Cepeda et al. (2006) 荟萃（[DOI 10.1037/0033-2909.132.3.354](https://doi.org/10.1037/0033-2909.132.3.354)）；Cepeda et al. (2008)（[DOI 10.1111/j.1467-9280.2008.02209.x](https://doi.org/10.1111/j.1467-9280.2008.02209.x)） | M2 间隔规则（目标保留期 15%）与复习调度设计依据 |
| 多巴胺奖励预测误差 | Schultz (1997) *A neural substrate of prediction and reward*（[DOI 10.1126/science.275.5306.1593](https://doi.org/10.1126/science.275.5306.1593)） | XP/成就/streak 游戏化的神经基础；与 SDT 内在动机保护需平衡 |
| 语言特征→认知负荷代理 | Khawaja et al. (2014)（[DOI 10.1080/10447318.2013.860579](https://doi.org/10.1080/10447318.2013.860579)）；Khawaja et al. (2009)（INTERACT）；Khawaja et al. (2007) | loadIndex 的理论来源：WPS 下降、填充词、负面情绪词、认知挣扎词 |

---

## 四、LLM / 计算机方向（与 Wenflow 的对应）

| 概念 | 文献（✅ 已核实） | 对 Wenflow 的启示 |
|---|---|---|
| 思维链 CoT | Wei et al. (2022)（[arXiv 2201.11903](https://arxiv.org/abs/2201.11903)） | reasoning tier（deepseek-r1/v4-pro）thinking mode 的理论基础；教学回合 analysis 段适用 |
| RL 推理模型自省 | DeepSeek-R1 (2025)（[arXiv 2501.12948](https://arxiv.org/abs/2501.12948)） | "R1 判定假懂/认知僵局"（用户蓝图）→ analysis 段（loadIndex/understanding）用 reasoning tier 的依据 |
| MoE 稀疏路由 | DeepSeek-V2 (2024)（[arXiv 2405.04434](https://arxiv.org/abs/2405.04434)，MLA 压缩 KV cache + DeepSeekMoE） | 蓝图"动态注入引导 MoE Router"机制上成立（路由依赖输入 token 向量）；工程上无直接实现需求 |
| 状态机+LLM 混合教学 | Chowdhury et al. (2024) MWPTutor（[arXiv 2402.09216](https://arxiv.org/abs/2402.09216)） | **Wenflow 路线（确定性状态机+prompt 约束+LLM 填充）的直接学术背书**：优于纯自由生成，防漏题需要守卫 |
| LLM tutor 共情优势（**感知层面**） | Pal Chowdhury et al. (2025)（[arXiv 2506.08702](https://arxiv.org/abs/2506.08702)）：盲测纯文本对比里，共情维度上 80% 的标注者（有教学经验的教育者）更常偏好 LLM 导师 | **只是教育者的感知偏好，不是学习效果证据**；情绪急救/共情 prompt 可作设计参考，是否改善学习需自测 |
| 教学对话情绪动态 | Zhang et al. (2025)（[arXiv 2510.13862](https://arxiv.org/abs/2510.13862)）：情绪短暂易碎、中性时刻是干预转折点 | loadIndex/情绪路由的干预时机设计依据 |
| RAG 优于 ToT（评估） | Han et al. (2024)（[arXiv 2402.14594](https://arxiv.org/abs/2402.14594)） | wrapup 评估若引入证据检索可提升准确率与降本 |
| 推理模型安全警示 | Zhao et al. (2025) CoT Hijacking（[arXiv 2510.26418](https://arxiv.org/abs/2510.26418)）：过长思维链削弱拒绝行为 | reasoning 段同样需要"不漏题/不越界"防线条文（教学守卫） |
| 前缀缓存 / KV Cache | DeepSeek 自动前缀缓存（usage 返回 prompt_cache_hit_tokens） | system 静态前缀 + user 尾部动态槽的注入形态设计依据 |
| **LBM 语言瓶颈模型** | Berthon & van der Schaar (2025)（[arXiv 2506.16982](https://arxiv.org/abs/2506.16982)）：编码器 LLM 压缩学习历史为文本知识状态摘要，解码器仅凭摘要预测未来表现 | **`lesson-knowledge-enricher` 的 `knowledgeStateSummary` 直接理论依据**：文本化知识状态可解释、预测精度有竞争力且样本效率更高（摘要原话 "competitive accuracy with improved sample efficiency"，未声称 SOTA）；能表达数字模型给不出的具体误解 |
| **CIKT 协作迭代 KT** | (2025)（[arXiv 2505.17705](https://arxiv.org/abs/2505.17705)）：Analyst LLM 生成学生画像 + Predictor LLM 预测，KTO 迭代互优化 | **`learning-predictor` 的架构原型**（画像/摘要 → 预测）；长序列显著超越传统 KT 基线 |
| **LLMKT 对话知识追踪** | (2024)（[DOI 10.1145/3706468.3706501](https://doi.org/10.1145/3706468.3706501)）：师生对话场景 LLM-KT 显著超越传统 KT | 对话式教学系统（Wenflow 形态）应走 LLM 原生 KT 而非套 BKT 的依据 |
| **LKT / KCQRL / LMM-KC** | LKT（[arXiv 2406.02893](https://arxiv.org/abs/2406.02893)）：语义嵌入零样本超 DKT、解决冷启动；KCQRL（OpenReview）：LLM 自动标注 KC；EDM2025（LMM 提取 KC，跨 5 学科验证） | **"0 人工标注"路线的实证背书**：LLM 生成 KC ≈ 人类标注质量 → 概念台账无需 Q-matrix |
| **反例：专用模型仍可胜 LLM** | (2026)（[arXiv 2603.02830](https://arxiv.org/abs/2603.02830)）：大数据量基准上专用 KT 仍优于 LLM | 诚实备忘：LLM 原生路线的胜区是**对话场景+零标注+冷启动+可解释**，不是"大数据预测精度竞赛" |
| **LLM 自动评估效度** | Gaggioli et al. (2025)（[arXiv 2508.02442](https://arxiv.org/abs/2508.02442)）：5 个 LLM 作文评分与人评一致但存在偏差；BEA 2025 综述（aclanthology 2025.bea-1.35）：rubric 漂移 + 需人审 | **session-wrapup 评估 / conceptLedger 蒸馏必须校准**的依据；单一 LLM 自评不可直接采信 |
| **学习分析干预效应量** | Sage Open (2025)（[DOI 10.1177/21582440251336707](https://doi.org/10.1177/21582440251336707)）34 项研究荟萃：LA 干预 SMD≈0.30-0.45（中低）；仪表盘单独展示几乎无效（LAD 综述 2024） | **校准数据必须闭环到教学动作**（learnerPrediction → teaching-turn 规则）而非只做展示的理论依据 |
| **不确定性感知 KT（UKT）** | pykt.org/ukt（2026）：显式建模学生交互不确定性 | **实证置信度替代自报置信度**的方向依据：低样本降权 / 校准桶 / 命中率 |

---

## 五、理论 → 规则映射缺口清单

### 已实现且命名（理论条目 + 代码命名）
现行 5 个教学理论条目（认知负荷 / 最近发展区+支架 / 费曼技巧+检索练习 / 有效失败 / 间隔效应与复习闭环）**全部有代码落点**；另已在代码中命名的：

- **有效失败 ⑪**：`teaching-turn.yaml`「有效失败模式（Productive Failure）」（Phase 1 生成期 / Phase 2 整合期 / 逃生舱）
- **预测校准 ⑯**：`learning-predictor` + `PredictionCalibrationService`
- **测试效应复习闭环 ⑨**：`review:completed` + 复习课降级

### 已实现但未命名（需补注释）
| 理论 | 落点 | 注释位置建议 |
|---|---|---|
| 生成效应 ④ | `teaching-turn.yaml`（"用自己的话讲给一个不懂的人听" / 交付物由学生自产）；`teaching-wrapup.yaml`（actionPlan 检索式自测） | teaching-turn.yaml 对应规则旁 |
| Yerkes-Dodson ⑦ | `services/learner/LearnerSnapshotService.ts`（paceMode / conceptLoad 推导）；LSS/LSB 阈值 | 服务头部注释 |
| 自我解释 ⑮ | `teaching-turn.yaml`（"用自己的话讲给一个不懂的人听"）；`teaching-peer-reinforcement.yaml`（feynman 策略） | teaching-turn.yaml 费曼 reflect 条文旁 |

### 部分实现（机制已有落点，覆盖不全）

| 理论 | 已有落点 | 仍缺的部分 |
|---|---|---|
| SDT ① | `goal-conversation.yaml:132` 静默累积 `sdt_needs`（autonomy / competence / relatedness） | 画像层未消费三需求；relatedness 无对应教学/同伴机制 |
| 成长型思维 ③ | `teaching-turn.yaml:128` 成长型思维语言规范（过程表扬 / 归因于策略 / "还没"框架 / 禁特质语言），并进自检五件事第 ④ 条 | wrapup 反馈语言未接同一规范 |
| 心流 ⑥ | `teaching-turn.yaml:97` 认知负荷三路由（0.6–0.8「愤悱带」即挑战-技能平衡带） | 未按心流命名；无挑战-技能平衡的可视化 |
| 交错学习 ⑩ | `teaching-turn.yaml:111` 复习题策略选择框架（不预告方法 + 对比式回捞） | 任务/会话粒度的轮换编排（预算台账）未做 |
| ICAP ⑤ | 课堂阶段形态以它为设计依据（`CLASSROOM_PHASE_PROTOCOL_2026-11-26.md`：填空=Active、成句解释=Constructive）；`teaching-turn` 的产出请求为建构/交互驱动 | 未在代码/字段层命名；无可核验的参与度证据（原逐任务自贴的 `icapLevel` 因无读者已于 2026-12-05 退役） |
| SRL ⑫ | metacognitive knowledgeType 链路 + 画像 `metacognitionLevel`（`profile-learner-model-agent/types.ts`）；wrapup actionPlan → 下一节开场承接构成「反思→前思」的事实循环 | 原 `srlPhase` 会话状态标签已于 2026-12-05 退役（无消费点）；三阶段未接干预路由，缺自我监控证据 |
| 睡眠巩固 ⑭ | `services/memory/memory-trace.service.ts:191` `snapToActiveWindow`（23-07 睡眠区让位、首次提取保证跨 1 睡眠周期）+ `services/memory/actr.ts:28` 跨日递增调度 | 与"今日复习"/睡眠建议无联动；无就寝时间感知的提醒；到期日跳过夜间无用户可读解释 |
| 元认知训练 ⑬ | `services/learner/calibration.service.ts:20` `computeCalibrationBias` → 画像覆盖 `selfAssessmentAccuracy`（`profile-aggregator.ts:178-180`）→ 教学链消费（`teaching-session-lifecycle.ts:1130`）；管理端可见（`LearnerDetail.vue:1827`） | 无面向学习者的"自评→对照→校准"训练环节；`selfAssessmentSignal` 仍是隐藏信号 |

### 完全缺失（最大增量空间）

当前无完全缺失条目：全部理论均已有机制落点，剩余增量空间见上表「仍缺的部分」列——均为呈现/联动/训练环节，不是机制从零建。

---

## 七、维护规范

1. **新增教学法条文**：先在本文档登记理论（含 DOI/arXiv ID），再写 prompt 规则，最后在规则旁注释引用本文档条目号。
2. **指标/阈值设计**：任何学习状态阈值（LSS/LSB/loadIndex 档位）须注明理论来源（CLT/Yerkes-Dodson/心流）。
3. **引文纪律**：引用文献须可核实（提供 DOI）；无法核实的一律标注 ⚠️。
4. **定期复核**：每季度或重大架构改动时，重跑本表"已实现/缺失"状态，与 doc/ 现行文档索引同步。
