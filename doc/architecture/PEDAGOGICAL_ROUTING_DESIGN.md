# 教学动态路由与实施方法设计方案

> 类型：设计方案（基于四大 Agent 现状与前置决策模型的纯机制实施路径）｜索引见 [doc/README.md](../README.md)。
> 摘要：结合 WenFlow 四大 Agent 与 `teaching-precheck` 前置决策模型的真实建设基线，给出不写代码、直达机制的实施方法：不新造平行状态机，而是在现有 5 种 `topology`、`teaching-precheck`、`turn-move.ts` 与 `teaching-peer-reinforcement` 上补齐四处薄接缝，引入 **T0 / T1 / T2 时间线切分与 Skill 粒度模型分层** 解开「既当老师又当裁判」困境，并以「固定基准课双轨对照」替代线上影子模式。

## 1. 第一性原理与薄护栏原则

### 1.1 三条公理

剥除学术名词与流派包装后，AI 原生学习系统只剩三条不可再分的物理事实：

1. **学会的本质**：真正学会只有一种可观测形态——**撤掉拐杖后，在新情境里能认出前提、做判断，并在前提变化时调整结论**。系统最核心的结构动作只有一件：**把「助学（搭支架）」与「验收（撤支架验真伪）」严格分开**。
2. **人脑的物理约束**：工作记忆极小，且厌恶无意义的摩擦。课堂中学习者的真实认知状态只有 4 种物理态：
   - **没进门（缺图式）**：给示范或对比，绝不考问；
   - **以为懂了（背套话 / 懂了错觉）**：拿反例或缺陷样本击穿，绝不夸奖放行；
   - **刚摸到边（摇摆）**：给单点追问或轻量练习；
   - **真懂了（已内化）**：立刻撤支架，给变体或放人下课。
3. **LLM 与浏览器的物理边界**：LLM 擅长顺滑聊天，但**天生失忆、天生谄媚、且对真实世界零感知**。状态机只需管住三件事：① 摩擦分配（不顺滑讨好、也不轮轮审讯）；② 跨周期真伪账本；③ 诚实边界（该止损时止损，该放人离开屏幕时放人走）。

### 1.2 演进观：薄护栏可渐隐

今天之所以用工程路由和确定性规则来约束课堂，是因为**当前的通用 AI 尚无法跨回合、跨周稳定地自我约束**。从更长远的视角看，这层外置脚手架并非永恒终点——随着模型内生推理与记忆能力成熟，这些约束最终可能内化为模型自身思考的一部分。

因此每条规则都必须**薄、声明式、集中配置**，优先复用现有编排层与仲裁器；未来模型能力越过阈值时，任意一条护栏都可以渐隐卸载，而不是锁死在臃肿难拆的重型状态机里。

### 1.3 职责边界与明确暂缓项

- **不做**：正则过滤意图、正向自测按钮（“我懂了直接考我”受达克效应影响失真度高）、主导师装傻演心理戏、重型独立认知工具外挂（ACH 矩阵、记忆宫殿空间界面、独立随记本）。
- **暂缓**：跨周理解漂移 Diff 与新的延迟无辅助复测闭环。当前单节课体感尚未完全打磨扎实且样本量有限，仓库已保留既有复习与 `teaching-retention-probe.yaml`，本轮集中精力把**单节课的顺滑度与真学会体感**做扎实。
- **保留底线**：前端保留粗粒度覆盖感（如要点 1/2），不彻底隐藏进度条；但绝不把后台细粒度打分或 `depthCheck` 暴露成诱发刷分的数值游戏。

## 2. 四大 Agent 现有建设基线与四处接缝

摸底仓库现行代码与提示词后，四大 Agent 已建成约 70%–85% 的底层骨架，**不能再另起炉灶**：

| Agent / 环节 | 现有真实建设状态 | 本轮是否大改 | 真实缺口 |
|---|---|---|---|
| **Goal Agent**（`goal-conversation.yaml` v25） | 已具备四维准入与纯软件边界分流（`platform_judgment=not_judgeable`），完整产出 `skill_nature`、`targetDiscipline`、`cognitive_profile`、`emotional_profile` 与 9 块 `clarification.*` | 否 | 基本完备，无需新造 `pathShape` 枚举 |
| **Path Agent**（`path-planning.yaml` v16 / `path-task-design.yaml` v12） | 已建 5 种 `topology`（`exploratory / builder / exam / diagnostic / subject`）、技能代跑边界（`tool_operation` vs `cognitive_internalized`）与跨阶段伸缩（`previousStageOutcome`） | 小改 | ① `exploratory` 仍偏向一次铺满长课表；② 缺少软性的红/琥珀/绿摩擦建议 |
| **Teaching Agent**（`teaching-precheck.service.ts` + `turn-move.ts` + `lesson-phase.ts` + `teaching-turn.yaml`） | 已有**每轮前置决策模型**（零正则）、**唯一回合动作仲裁者** `turn-move.ts`（`rescue / demonstrate / yield_pace / yield_check / phase_default`，含连续 2 轮防误判阈值）、阶段机（`full / compact / dialogue`）、`productiveFailure`、`teachingStrategyGuidance` | **核心改造区** | ① `teaching-precheck` 缺「要完整示范」与「流畅套话复述」两个判定维度；② `turn-move` 只管“太难/卡壳”，缺“假懂击穿”姿态；③ `dialogue` 轨助学与验收口径分裂 |
| **Learner Model Agent**（`profile-learner-model-agent`） | 已有 `CognitiveProfile`（含 `selfAssessmentAccuracy`）、`LearningState`、`EmotionalProfile` 与 11 条叙事；2026-11-23 已退役静态三档课程控制字段（防与 CLT/FSRS 双权威打架） | 否（守红线） | 维持只输出叙事与观测信号，不反向硬控课程结构 |

**收敛后的四处薄接缝**：

1. Path 复用 5 种 `topology`，补「轻量起步 + 软摩擦标签」（不锁死下游）；
2. Teach 复用 `teaching-precheck` 当轮零延迟判意图 + `turn-move.ts` 补对称的「击穿假懂」动作；
3. Teach 课内将「书院会讲静态交锋卡」做成 `interactiveWidget` 微组件，并解绑 `dialogue` 轨助学与验收；
4. 伴学（`teaching-peer-reinforcement`）承接情绪缓冲、低地位同辈纠错与动机托举，让主导师保持冷静清晰。

## 3. Path 层实施方法：复用 5 拓扑与软摩擦标签

### 3.1 复用现有 5 种 topology（不新造 pathShape）

仓库现有的 5 种 `topology` 已经覆盖原先设想的 `pathShape`，不再造平行枚举：

- **`exploratory`**：收紧首轮生成范围，先出 1–2 节可走完的起步课，并在末尾给出继续展开分支或停下归档的出口，避免泛兴趣目标一上来就被塞进长课表；
- **`exam / builder`**：把用户在 Goal 阶段给出的硬截止时间与单次时长上限真正接到裁剪与重规划比例（`replanRatio`）上，触发优先级取舍，而不是仅当参考字段；
- **`diagnostic / subject`**：维持现有行为不变。

### 3.2 KLI 与红/琥珀/绿软摩擦标签（防下游锁死）

历史上曾出现过上游静态字段锁死下游课堂的教训（如 `subtasks.icapLevel` 无人读取、画像三档双权威打架）。因此实施上严格执行**「上游给默认值，下游有否决权」**：

- **建课期只给软建议（Soft Prior）**：`path-task-design` 按 [KLI 框架](https://www.researchgate.net/publication/223968321_The_Knowledge-Learning-Instruction_Framework_Bridging_the_Science-Practice_Chasm_to_Enhance_Robust_Student_Learning) 给核心要点标定初始摩擦建议：
  - **绿区（Facts / 机械流程）**：默认低摩擦直给，不进严格检查点；
  - **琥珀区（Skills / 常规概念）**：示范渐隐与变式对比；
  - **红区（约 10%，Principles / 高混淆不变量）**：决定哪 1–2 个承重墙要点进入结课严格验证，从根上消除“每个点都在审讯”。
- **课内保留完整覆盖权（Dynamic Override）**：
  - 哪怕 Path 标了绿区，只要课内决策模型检出学习者连续卡壳或主动追问深层原理，课堂依然可以临时升摩擦展开讲；
  - 哪怕 Path 标了红区，只要学习者在第一轮就直接展现出准确的新情境迁移判断，课堂立刻撤支架跳过多余铺垫。

### 3.3 CLT 五条呈现约束与课堂三分法

基于 [Sweller, van Merriënboer & Paas (2019)](https://www.coursebox.ai/blog/an-ultimate-guide-to-the-cognitive-load-theory) 认知负荷理论更新，以提示词与界面约束的方式固化到现有三分法：

1. **冗余效应**：左栏材料摆原始事实，内联微组件摆结构对比，对话气泡只做追问与判断——禁止两边重复大段相同文字；
2. **专家反转效应**：随掌握度上升逐步撤除示范与分步脚手架；
3. **分散注意力效应**：题目、核心前提与即时反馈锚定在同一视口表面；
4. **元素交互性**：多因素高度耦合的原理才默认分步拆解与给示范；独立事实清单压缩展示；
5. **备料规程**：每次进课把前置概念与相关材料提前摆齐在手边，把工作记忆留给判断本身。

## 4. 时间线切分与 Skill 粒度模型分层

### 4.1 为什么不按字段配模型，而允许按时间线拆 Skill

- **不滥用多轮 Tool Call**：把意图判决、白板微组件、掌握度更新拆成多轮 tool call 循环会不断重传历史前缀、拖垮首字延迟（TTFT），且容易出现漏调或循环。
- **不把 20 个异构字段硬塞进 1 个 Skill**：当前 `teaching-turn.yaml` 同时让一个模型吐出 `reply` 与约 20 项诊断/裁判字段，带来三个隐蔽硬伤：① **“既当老师又当裁判”的自洽偏见**（刚夸完学生就很难狠心判 `fail` 或 `rote_paraphrase`）；② **注意力稀释与文风僵化**；③ **被迫用最贵最慢的主力模型干杂活**。
- **正确的配置粒度是 Skill（不是字段）**：平台网关当前只支持到 Skill 级模型配置，若细到字段级会过度碎片化且难以维护。因此**允许按用户体感时间线（T0 / T1 / T2）拆出边界清晰的独立 Skill**——每个 Skill 在管理端「模型与接入」独立绑定最适配模型，且 T0/T2 的旁路结果只写结构化状态表、绝不塞进主对话 `messages[]` 上下文。

### 4.2 Teaching 回合 T0 / T1 / T2 真实字段拆解表

以现行 `prompts/core/teaching-turn.yaml` 为基准，将单回合拆为三段异步/并行协同的时间线：

| 时间线阶段 | 延迟与阻塞 | 承接 Skill 与真实字段 | 适配模型 |
|---|---|---|---|
| **T0 · 前置判决** | 同步阻塞首字，必须极快（< 1s），只看最近 2 轮短消息 | 复用 `teaching-precheck`：`contentConfusion / helpRequest / emotionalDistress / masteryClaim / perfunctory` + 增量补 `example_request`、`rote_paraphrase` | 极快轻量决策模型（纯布尔/枚举，极低成本） |
| **T1 · 主教学回复** | 同步流式，首字最快 | 瘦身版 `teaching-turn`（砍掉约 70% 裁判字段）：只留 `reply`、`interactiveWidget`、`confirmCheck`、`visualIntent` 与极简 `control`（`awaitingLearnerResponse / segmentDone / checkpoint / isCompletionCandidate`） | 教学表达与逻辑推理最稳的主力模型（不再分心当裁判） |
| **T2 · 后置异步沉淀** | **完全异步**，利用用户阅读 10–20s 空窗期跑完，进度/气泡经 SSE 补推 | 扩展 `teaching-observer`（或新增单一独立 Skill `teaching-turn-evaluator`）：`ktEstimate`（`verdict / independence / depthCheck`）、`misconceptions`、`loadBand / understanding / cognitiveLevel`、`knowledge.points[]`、`warmupOutcomes`；同时由 `teaching-peer-reinforcement` 异步生成伴学气泡 | 独立客观模型（常规回合用高性价比模型；红区验收按需换强推理模型） |

> 诚实代价：T2 异步跑完后，进度条（如要点 1/2）或伴学气泡会比主回复晚 1–2 秒补推刷新；这比让学习者干等 20 个字段全部吐完、且忍受老师/裁判自洽放水要自然得多。

### 4.3 全链路其他环节审计（哪些该拆、哪些不该拆）

逐一核对现行核心管线的字段负载与自洽冲突后，结论如下：

| 链路环节 | 现行 Skill 与字段现状 | 是否存在“老师/裁判冲突”或严重拖慢 | 拆解决策 |
|---|---|---|---|
| **Teaching Turn** | `teaching-turn.yaml` 打包 ~20 项异构字段 | **严重**（既当老师又当裁判，且直接阻塞每轮首字） | **优先拆 T0 / T1 / T2**（扩展 `teaching-observer` 或新增 1 个独立裁判 Skill） |
| **Goal 澄清** | `goal-conversation.yaml` 约 8 个顶层块（含 `understanding` / 9 块 `clarification`） | 轻度（轮次短，通常 2–4 轮，且无严苛考官打分偏见） | **暂不拆**；若后续实测首字偏慢或追问变机械，再按同模式拆出 T2 异步契约抽取 Skill |
| **Path 规划** | 已拆为 `path-planning` / `path-task-design` / `path-kc-mapping` / `path-reviewer` | 无（已按后台队列拆成单一职责，各自可独立配模型） | **无需再拆** |
| **Wrapup & Learner Model** | `teaching-wrapup` + 6 个 `profile-*` Skill | 无（本身已处于课后异步与独立画像通道） | **无需再拆** |

## 5. Teach 层实施方法：前置决策模型 + 唯一仲裁器 + 验收解绑

### 5.1 当轮零延迟意图判决（复用 teaching-precheck 决策模型）

此前担心的“模型先说完话再输出 `analysis` 导致状态机永远慢一拍”，**仓库里其实已经存在现成解法**：[teaching-precheck.service.ts](../../backend/src/services/ai-teaching/teaching-precheck.service.ts) 已经在**学生消息进入 `teaching-turn` 之前**，先调用一次轻量决策模型（System One）完成当轮意图判决，且**不做任何词面/正则匹配**。

- **现有已判决信号**：`contentConfusion`（内容困惑）、`helpRequest`（需要帮助）、`emotionalDistress`（情绪风险）、`masteryClaim`（口头掌握宣称）、`perfunctory`（敷衍）、`skipExplanationRequest`、`endLessonRequest` 等。
- **实施方法**：在 `teaching-precheck` 现有问题列表里，仅增量补 2 个轻量布尔维度，即可在**当轮零延迟**生效，且完全不需要依赖正向自测按钮或正则匹配：
  1. `example_request`：学生是否在明确要求一个完整示范或具体例子；
  2. `rote_paraphrase`：学生是否在流畅复述定义/标准套话，却没有结合具体情境给出自己的因果判断。
- **反向求助原则**：不提供“我懂了直接考我”的正向自测按钮；如果后续发现特定场景仍需界面辅助，最多只保留极轻的反向求助入口（如“先看完整推演 / 这里卡住了”），因为反向不懂比正向自称懂了真实得多。

### 5.2 唯一仲裁器 turn-move 补齐「击穿假懂」动作

维持 [turn-move.ts](../../backend/src/services/ai-teaching/turn-move.ts) 作为唯一回合动作仲裁者，不新建第二套状态机：

- **现有已具备（管“太难 / 卡壳”）**：`rescue`（连续 2 轮挫败急救）、`demonstrate`（连续 2 轮困惑给完整示范）、`yield_pace`、`yield_check`。
- **新增对称动作（管“以为懂了 / 套话复述”）**：新增 `challenge`（击穿姿态）。当 `rote_paraphrase` 或 `masteryClaim` 在缺乏实际因果判断的情况下连续出现 2 轮（沿用既有的连续 2 轮防误判纪律，避免单轮误伤），仲裁器在当轮把指令切给主导师，优先采用以下两种招式之一：
  1. **第三方缺陷样本审稿（首选）**：丢出一段带有真实逻辑漏洞的外部样本，请学习者当审稿人指出哪里站不住；
  2. **单点苏格拉底反问（收窄至约 20% 高价值回合）**：只击 1 个隐含前提，忍住不提前铺答案；若下一轮暴露真卡点即退回 `demonstrate`。

### 5.3 书院「会讲」静态交锋卡（课内微组件手段）

定位很明确：**这是课堂内的一个回合手段，绝不单独排成一节课**（除非学习者的目标本身是参加辩论或专攻论证训练）。

- **实施方法**：复用课堂现有的内联微组件通道（`interactiveWidget`）。当原理课或思辨课走到“两个常见观点或直觉互相冲突”的回合时，导师在回复下附一张轻量双栏观点卡，各自列出最站得住脚的 1–2 句理由，请学习者选边并指出“哪一条证据能击穿另一方”，1–2 轮讨论结束即回到主线。左栏白板默认收敛为纯 Typed `knowledgeCanvas` 整课地图，Legacy HTML/SVG 默认关闭（`BOARD_LEGACY_HTML_ENABLED=1` 可回滚），当轮结构对照与微交互统一由导师同源 Blocks（`interactiveWidget`）承担。

### 5.4 dialogue 轨助学与验收解绑

针对人文/思辨课（`dialogue` 轨）“老师正文已认下回答、后台契约却一直卡在 0/2”的分裂，实施上做两处精准解绑：

1. **按知识类型对齐红区验收口径**：理科/技能类看撤提示后的独立迁移解题；人文/思辨类看前提辨析、反例回应与第三方样本审稿挑错，不再强套“两把硬尺子 + 伪造假想题干”的理科模板；
2. **区分“点出讨论视角”与“泄露答案”**：在 `dialogue` 轨中，老师正常复述一句讨论框架（如“判断这类评述要先看他面对哪道题”）属于对话铺垫，不应再机械触发 `exposure=cued` 把学习者随后的独立论证整条作废。

## 6. 伴学（Peer）职责重划：承接同辈低地位与情绪缓冲

主导师背着教学进度、逻辑拆解与前提纠错的职责，如果一边当裁判一边装糊涂或做情绪安抚，很容易产生人格分裂与“教学操纵恐怖谷”。**伴学（`teaching-peer-reinforcement`）天生是同辈、低地位、无评判权的角色**，恰好把原先被挡在主线外的心理与地位机制自然承接住：

| 角色 | 核心职责 | 明确不做的事 |
|---|---|---|
| **主导师（`teaching-turn`）** | 冷静、清晰、只聚焦结构关系、前提漏洞与边界判断 | 不演低地位学徒、不做过度情绪安抚、不硬编反直觉伪题干 |
| **伴学（`teaching-peer-reinforcement`）** | ① **情绪缓冲**：在挫败时把“我太笨”拆回“这个弯确实绕”；② **低地位同辈纠错**：偶尔抛出一个似是而非的同伴理解，请学习者帮忙挑错（自然落地地位跷跷板）；③ **动机轻托举**：卡住想退缩时的同辈陪跑 | 不替主导师发检查点、不推进主线知识进度、不替代主线验收 |

**触发机制**：复用现有 `PeerTriggerService` 与 `teaching-precheck` 的 `emotionalDistress / helpRequest` 信号，并在 T2 异步通道执行；情绪通道（确认投入）与评判通道（直陈错因）彻底分轨。

## 7. 开发者双轨对照验证与离线 ICAP 复盘

### 7.1 固定基准课双轨对照（替代 Shadow Mode）

开发者迭代阶段不对线上服务负责，最需要的是**直观看到修改前后的真实对话差异**，而不是默默记日志的线上影子模式。

- **基准样本集（3 节固定课）**：
  1. 1 节人文/思辨课（如已体验过的米利都学派哲学课，重点看 `dialogue` 验收与对话顺滑度）；
  2. 1 节概念/设计课（如 PBL 驱动问题提炼课，重点看三分法与交锋卡微组件）；
  3. 1 节理科/技能概念课（重点看 `teaching-precheck` 当轮切档、`challenge` 击穿与软摩擦预算）。
- **验证方法**：用一个简单的策略开关切换「旧策略 vs 新策略」，在同一基准课上各跑一轮（真人亲测或虚拟学习者对照），并排对比三项直观结果：① 对话心流是否连贯（有无锯齿状跳变）；② 假懂是否被有效击穿且不再无休止审讯；③ 结课反馈与契约状态是否完全一致、无冲突。

### 7.2 ICAP 离线评估落点（可选，不进运行时）

ICAP 不再加回数据库任务字段或运行时代码（避免重蹈历史 `subtasks.icapLevel` 装饰字段的覆辙）。更合适的落点是**离线复盘工具**：

- 在跑批虚拟学习者或人工复盘真实课堂记录时，用一条独立的离线分析提示词，统计整节课里学习者发言落在 `Passive / Active / Constructive / Interactive` 各多少轮；
- 它只用于**拷打我们的教学设计有没有把学习者推到真思考**，零运行时侵入、零学生侧指标异化。

### 7.3 推荐推进顺序与当前落地状态

| 切片 | 内容 | 当前状态 |
|---|---|---|
| **切片一** | `dialogue` 轨助学与验收解绑 + `teaching-precheck` 补 `example_request / rote_paraphrase` + `turn-move.ts` 补 `challenge` 动作 + `TEACHING_ROUTING_V2` 双轨开关 | 已落地（单测与实跑已验证） |
| **切片二** | `teaching-observer` 扩展 `independentJudge` 并接入 `TEACHING_OBSERVER_MODE=on` 读侧纠偏 + 伴学 `teaching-peer-reinforcement` 承接情绪缓冲与低地位同辈纠错（`emotional-distress / peer-critique`）+ 书院「会讲」静态交锋卡（`viewpoint-clash`） | 已落地（`resolveObservationSkip` `'on'` 模式放行 Bug 已同步修复） |
| **切片三** | Path 复用 5 拓扑收紧 `exploratory` 起步课数 + `buildTeachingStrategyGuidance` 软摩擦建议（`green / amber / red`）+ CLT 冗余与备料规程 Prompt 固化 | 已落地（零 DB 迁移，下游可随时覆盖） |
| **后续深水区** | T1 `teaching-turn.yaml` 真正瘦身删除裁判字段 + `teaching-board-design` 首轮白板耗时治理 + 交锋卡/微组件触发率调优 | 待 T2 `independentJudge` 攒够真实对照样本后推进 |

**首轮 16 轮真课 A/B 对照实证（2027-01-02，PBL 驱动问题课 + 《论持久战》思辨课）：**

- **已验证生效**：T0 决策模型两项新维度精准命中（`exampleRequest=0.978`、`roteParaphrase=0.816`）；V2 伴学在 T3（抽象/糊涂/要例子）触发 **2/2**（Baseline 0/2），准确执行情绪缓冲分工；全 16 轮 **0 次收束卡冲突**；T4 实质因果回答两课均顺利记入独立证据 `1/2`（未再卡死 0/2）。
- **暴露待治**：① `teaching-board-design` 首轮白板单次耗时 **21–68s**（最高 12,445 completion tokens），是 T1 延迟主瓶颈；② `interactiveWidget`（含 `viewpoint-clash`）16 轮内主动弹出 `0/16`，需排查与常驻白板的注意力竞争；③ 发现并修复 `resolveObservationSkip` 中 `mode !== 'shadow'` 误拦 `'on'` 模式的 Bug（修复前导致 `turn_observations` 未落库）。

## 相关文档

- [PEDAGOGY_BLINDSPOT_ATLAS.md](../pedagogy/PEDAGOGY_BLINDSPOT_ATLAS.md)：领域探索过程资料、跨学科盲区查漏字典与未过滤脑洞池
- [EDUCATIONAL_THEORY_MAP.md](../pedagogy/EDUCATIONAL_THEORY_MAP.md)：已核实的教育理论文献与代码落点索引
- [GOAL_PATH_CLARIFICATION_CONTRACT.md](./GOAL_PATH_CLARIFICATION_CONTRACT.md)：Goal / Path 澄清契约与字段规范
- [LLM_GUARDRAIL_AND_DECISION_POLICY.md](./LLM_GUARDRAIL_AND_DECISION_POLICY.md)：决策模型与门禁分层规范
- [LEARNER_STATE_AND_EVALUATION.md](./LEARNER_STATE_AND_EVALUATION.md)：学习者状态融合、负荷模型与评估闭环
- [DECISION_LEDGER.md](./DECISION_LEDGER.md)：已拍板架构结论与变更台账
