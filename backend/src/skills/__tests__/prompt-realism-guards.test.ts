import { loadPromptFile } from '../../composers/prompt-files/loader'

/**
 * 2026-12-01 起盘上已无 `prompts/skill.<id>.md` 产物：断言直接按 agentId 取 core.yaml
 * 内存编译结果，不再保留「.md 路径 → agentId」的测试侧适配层（否则删产物后仍像在读文件）。
 */
const prompt = (agentId: string): string => loadPromptFile(agentId)?.systemPrompt ?? ''

/**
 * 2026-11-11 外评三处尾部瑕疵的提示词回归：
 * 1) 蓝屏：用户说「先去忙」后 AI 仍追问/复述，模拟学习者被拖出 8 轮告别；
 * 2) 游泳：not_judgeable 先给提案、确认时被硬拒——提示词必须与平台硬阻断同口径；
 * 3) 渐进合同：阶段 1 提前产出阶段 2 的「可发送措辞」。
 */
describe('goal/path/stage prompt realism guards', () => {
  it('goal-conversation：离场信号只收口、不下快选', () => {
    const md = prompt('skill:goal-conversation')
    // 2026-12-06 契约改版：收口规则并入「自然人话与对话节奏」，措辞以该条为准
    expect(md).toContain('用户已拿到直答或明确离场')
    expect(md).toContain('不再提问、不再发 quickReplies')
    // 快选字段说明也要保留收口轮留空
    expect(md).toContain('用户离场/收口轮留空')
  })

  it('goal-conversation：能力缺口 × 在办真实任务不得整包交付 SOP', () => {
    const md = prompt('skill:goal-conversation')
    // 2026-12-06 契约改版：整包 SOP 禁令保留，载体换成「真实任务当教材」条
    expect(md).toContain('真实任务当教材')
    expect(md).toContain('严禁布置课前离线作业或一次写出整包 SOP')
    // 真实任务作为第一课载体与交付物
    expect(md).toContain('将其作为第一课载体与交付物')
  })

  it('goal-conversation：scope_size 颗粒度标签必须与 key_stages 自洽', () => {
    const md = prompt('skill:goal-conversation')
    // 2026-12-06 契约改版：真值表写在「体量分档与阶段数真值表」条，标签与条数严格自洽
    expect(md).toContain('标签必须与 `key_stages` 条数严格自洽')
    expect(md).toContain('`[单点概念]`（1-2 条，1 个闭环给 1 条）')
    expect(md).toContain('`[技能模块]`（2-3 条）')
    expect(md).toContain('`[完整学科]`（4-6 条）')
  })

  it('goal-conversation：不在对话里报总账（总学时/总坐学数交给路径卡片）', () => {
    const md = prompt('skill:goal-conversation')
    // 2026-12-06 契约改版：「时间物理边界」条承载不报总账
    expect(md).toContain('严禁采集、估算或播报总学时、总周数、总课次')
    expect(md).toContain('节奏统一用「每次」表达')
  })

  it('goal-conversation：只给主题先补基线，不按身份分流、不直接进 proposing', () => {
    const md = prompt('skill:goal-conversation')
    // 2026-12-06 契约改版：第一性规则以 clarification 闭合门槛表达
    expect(md).toContain('clarification.core.question 必须具体到能决定第一站')
    expect(md).toContain('不靠身份标签分流')
    expect(md).toContain('缺口未闭合时平台会拦截并改写为提问')
  })

  it('goal-conversation：零代码原型走低代码，不默认塞 Python 模板', () => {
    const md = prompt('skill:goal-conversation')
    expect(md).toContain('零代码原型默认走可视化低代码')
  })

  it('goal-conversation：论文/毕设场景用标准术语，不承诺土话能写进论文', () => {
    const md = prompt('skill:goal-conversation')
    expect(md).toContain('论文/毕设必须使用标准术语而非土话比喻')
    // 领域知识（Agent 四模块/ReAct/Trace）不进通用目标澄清提示词。
    expect(md).not.toContain('Agent 原理的标准四模块')
    expect(md).not.toContain('Thought → Action → Observation')
  })

  it('goal-conversation：工作/开发场景只是背景，不把知识学习改写成产品方案', () => {
    const md = prompt('skill:goal-conversation')
    expect(md).toContain('工作/开发背景只是应用背景（填 applicationContext）')
    expect(md).toContain('不得把知识学习改写成工作交付')
    expect(md).toContain('真正要学的学科/知识体系才是主语（填 targetDiscipline）')
  })

  it('goal-conversation：方向先给、问题后置，用户说「都要」不再拆分选择', () => {
    const md = prompt('skill:goal-conversation')
    // 2026-12-06 契约改版：方向先给 / 单问合并进「自然人话与对话节奏」+「四个判断维度」
    expect(md).toContain('首轮最多 1 问')
    expect(md).toContain('多目标一次只装 1 个主导目标')
    expect(md).toContain('不靠身份标签分流')
  })

  it('goal-conversation：加深度只叠加、不把第一站换成论文精读', () => {
    const md = prompt('skill:goal-conversation')
    expect(md).toContain('要求加深度时保留原直觉入口、仅在其后叠加学术层')
    expect(md).toContain('深度诉求与时间冲突时收缩范围而不降级深度')
  })

  it('goal-conversation：规划期只报菜名、不提前拆解案例', () => {
    const md = prompt('skill:goal-conversation')
    expect(md).toContain('规划期只报案例清单不揭课程底牌')
  })

  it('goal-conversation：时间口径按单次节奏，不拿上限当默认值', () => {
    const md = prompt('skill:goal-conversation')
    // 时间降维：物理边界（单次坐姿/外部截止/环境约束）可采集，总学时/周数不采集也不播报
    expect(md).toContain('物理边界')
    expect(md).toContain('`timePerSessionMin`')
    expect(md).toContain('`deadline`')
    expect(md).toContain('`environment`')
    expect(md).toContain('严禁采集、估算或播报总学时、总周数、总课次')
    expect(md).not.toContain('单点概念 objectiveScopeHours 硬上限 1.2h')
    expect(md).not.toContain('轻起步 objectiveScopeHours 硬上限 2h')
  })

  it('goal-conversation：默认假设不逐轮播报，不写「你没说」', () => {
    const md = prompt('skill:goal-conversation')
    expect(md).toContain('reply 不逐条播报「你没说、我先按」')
    expect(md).toContain('直接写入 assumptions 并推进提案')
  })

  it('goal-conversation：说话像懂行的真人，不像客服或教材', () => {
    const md = prompt('skill:goal-conversation')
    expect(md).toContain('接住对方的具体画面，再说人话')
    expect(md).toContain('不用客服套话与内部术语')
    expect(md).toContain('不暴露系统机制或字段名')
    // 客服套话与内部词只能在规则里出现，reply 明确禁用。
    expect(md).toContain('你这边')
    // 三段式模板已删除，避免每轮先做总结。
    expect(md).not.toContain('先 1-2 句总结已理解的内容')
  })

  it('goal-conversation：考试类不报总学时、不写「2-3 倍/行业口径」法务腔', () => {
    const md = prompt('skill:goal-conversation')
    expect(md).toContain('严禁采集、估算或播报总学时、总周数、总课次')
    expect(md).not.toContain('课下还要 2-3 倍时间')
    expect(md).not.toContain('以考试界普遍经验为准')
  })

  it('goal-conversation：考试类型进入决定性维度，双题型必须进预计产出', () => {
    const md = prompt('skill:goal-conversation')
    expect(md).toContain('应试类先定考试类型、考期、考纲范围与题型')
    expect(md).toContain('考试类可同问考期与类型')
    expect(md).toContain('含主观题时 first_deliverable 必须含成段输出')
  })

  it('goal-conversation：not_judgeable 不排路径，禁止先提案再拒单', () => {
    const md = prompt('skill:goal-conversation')
    expect(md).toContain('当 `platform_judgment=not_judgeable`（物理动作/作品手感类）时')
    expect(md).toContain('落 `stage=completed`')
    expect(md).toContain('绝不输出 confirmedProposal 或假打卡任务')
  })

  it('goal-conversation：first_deliverable 锚定认知可见物，不排线下打卡/物质采购', () => {
    const md = prompt('skill:goal-conversation')
    expect(md).toContain('不是线下打卡、代办业务、拍视频或去线下买材料')
    // 习惯类 2 微步线下签约已于 v19 退役，不得回潮
    expect(md).not.toContain('线下签约')
    expect(md).toContain('准入红线')
  })

  it('path-planning：交付物归属唯一（含论文正文只在最后一站）', () => {
    const md = prompt('skill:path-planning')
    expect(md).toContain('交付物归属唯一')
    expect(md).toContain('正文、架构节初稿、答辩稿只属于最后一个阶段')
  })

  it('path-task-design：阶段任务不得越界产出后段成品', () => {
    const md = prompt('skill:path-task-design')
    expect(md).toContain('交付物归属唯一')
    expect(md).toContain('禁止提前产出成品措辞或成稿')
  })

  it('path-task-design：阶段递进只看能力增量，不换材料重做同一动作（跨阶段与阶段内同一条规则）', () => {
    const md = prompt('skill:path-task-design')
    expect(md).toContain('完整闭环 × 能力增量')
    expect(md).toContain('不能只换材料重做前序动作')
    expect(md).toContain('同一阶段内两节课也不能是同动作换材料')
    expect(md).toContain('搭建/配置')
    expect(md).toContain('repairHints.actionDiversityFixes')
  })

  it('path-task-design：技术原理课用标准术语与执行轨迹，不用土话替代', () => {
    const md = prompt('skill:path-task-design')
    expect(md).toContain('领域口径落地')
    expect(md).toContain('技术原理类任务必须用标准术语')
    expect(md).toContain('后台执行轨迹（Trace）')
    expect(md).toContain('按 path-planning')
    expect(md).toContain('不能从最终回答反推内部步骤')
  })

  it('path-task-design：零代码原型落到自己的平台配置，领域品牌只在 planning 保留', () => {
    const md = prompt('skill:path-task-design')
    expect(md).toContain('零代码/低代码原型')
    expect(md).toContain('自己的平台配置')
    expect(md).toContain('交配置清单或运行 Trace 作证据')
    expect(md).not.toContain('Coze/扣子、Dify、FastGPT')
    // 标准清单留在 path-planning，task-design 只引用口径，避免双份硬补丁。
    const planning = prompt('skill:path-planning')
    expect(planning).toContain('Coze/扣子、Dify、FastGPT')
    expect(planning).toContain('Thought → Action → Observation')
  })

  it('path-task-design：论文正文只在最后一站，前序阶段不提前写成稿', () => {
    const md = prompt('skill:path-task-design')
    expect(md).toContain('交付物归属唯一')
    expect(md).toContain('repairHints.artifactFixes')
    expect(md).toContain('正文、架构节初稿、答辩稿只属于最后一个阶段')
    expect(md).toContain('不得要求成段正文或可直接引用的段落')
  })

  it('path-task-design：排版参数不进任务', () => {
    const md = prompt('skill:path-task-design')
    expect(md).toContain('学科教师口吻')
    expect(md).toContain('不写字体、字号、行距、页边距等排版参数')
  })

  it('path-planning：summary 中性不贬低、术语与证据对象同一条口径', () => {
    const md = prompt('skill:path-planning')
    expect(md).toContain('不贬低学习者')
    expect(md).toContain('术语真名与证据对象')
    expect(md).toContain('后台执行轨迹（Trace）')
    expect(md).toContain('零代码/低代码原型')
    expect(md).toContain('不写总学时、总周数、精确分钟带')
  })

  it('path-planning：课名锚定主题/机制，不写成单次故障问句或资料小节名', () => {
    const md = prompt('skill:path-planning')
    expect(md).toContain('主题/机制 + 体系能力')
    expect(md).toContain('不是一次故障排查、单条 FAQ 或单个文档小节名')
    expect(md).toContain('具体痛点、翻车场景、排障入口全部下沉到 summary 与第一课')
    expect(md).toContain('Pod 卡住不动，先查哪一层状态')
    expect(md).toContain('Pod 生命周期与状态机制')
  })

  it('path-planning：资料目录不是课程目录，用户没问的章节不得自动扩成阶段', () => {
    const md = prompt('skill:path-planning')
    expect(md).toContain('资料目录不是课程目录')
    expect(md).toContain('资料有 N 章/N 节，不等于路径要有 N 段')
    expect(md).toContain('删掉这一段，用户的原诉求是否仍然完整达成')
  })

  it('path-planning：拓扑先定再套阶段公式，基准锚必填且被里程碑引用', () => {
    const md = prompt('skill:path-planning')
    expect(md).toContain('「路径拓扑」')
    expect(md).toContain('pathTopologyHint')
    expect(md).toContain('builder：拆解标杆黑盒')
    expect(md).toContain('exam：高频考点与易混辨析')
    expect(md).toContain('「学科基准锚」')
    expect(md).toContain('domainAnchors')
    expect(md).toContain('至少点名一个锚')
  })

  it('path-task-design：按拓扑定任务形态，材料与简介分离', () => {
    const md = prompt('skill:path-task-design')
    expect(md).toContain('「按拓扑定任务形态」')
    expect(md).toContain('builder 路径的任务必须围绕同一个**贯穿作品**递进')
    expect(md).toContain('materialPayload')
    expect(md).toContain('课堂直接读它，description 只留 1-2 句简介')
  })

  it('path-kc-mapping：契约字段名统一、复合名按语义判断、不再让模型手抄 kcGraph', () => {
    const md = prompt('skill:path-kc-mapping')
    expect(md).toContain('linkedKCs 字段，复数')
    expect(md).not.toContain('通过 linkedKC 字段')
    expect(md).toContain('判断标准不是连接词')
    expect(md).toContain('参照点与损失厌恶')
    expect(md).toContain('协定关税与领事裁判权')
    expect(md).toContain('不要用字面黑名单判断')
    expect(md).toContain('"prerequisiteKCs": ["kc-1a"]')
    expect(md).toContain('不需要输出 kcGraph')
    expect(md).toContain('unknownConcepts')
    expect(md).toContain('首个需要它的 coreConcept')
  })

  it('path-reviewer：拓扑错配与基准锚缺失进入失败特征', () => {
    const md = prompt('skill:path-reviewer')
    expect(md).toContain('拓扑错配')
    expect(md).toContain('基准锚缺失')
  })

  it('path：修复跨文件硬冲突（instance / cognitiveDesign / 错位评审项）', () => {
    const planning = prompt('skill:path-planning')
    const reviewer = prompt('skill:path-reviewer')
    // scope=instance 不再等同一次性操作，与 goal 层和新 triage 同口径。
    expect(planning).toContain('scope=instance 只表示验收对象是一份具体材料或一次真实决策')
    expect(planning).toContain('只有 kind=do 且 baseline 没有证据时才是真一次性操作')
    // cognitiveDesign 只保留“已退役、不再输出”的声明，不再要求模型镜像一份。
    expect(planning).not.toContain('cognitiveDesign = cognitiveCore')
    expect(planning).not.toContain('cognitiveDesign 只是兼容镜像')
    expect(planning).toContain('`cognitiveDesign` 不再由模型输出')
    // 课节/排版检查不属于骨架评审器。
    expect(reviewer).not.toContain('同一阶段两课核心动词相同')
    expect(reviewer).not.toContain('字体行距')
  })

  it('path：阶段只能用已解锁概念验收（防偷跑与负荷倒挂）', () => {
    const planning = prompt('skill:path-planning')
    const taskDesign = prompt('skill:path-task-design')
    const reviewer = prompt('skill:path-reviewer')
    const goal = prompt('skill:goal-conversation')
    // 2026-12-06 契约改版：首站不透支后段规则保留在 path-planning
    expect(goal).toContain('只聊清方向')
    expect(planning).toContain('首阶段只做 firstDeliverable 的第一跳')
    expect(planning).toContain('不得把后序阶段的概念塞进 M1 的例句并作为验收判据')
    expect(planning).toContain('M1 自检（输出前必做）')
    expect(planning).toContain('M1 只取 keyStages 第 1 条的能力，不照抄 `firstDeliverable`')
    // 2026-12-05：首站材料复杂度规则不再挂在 loadTarget 标签上，改为对首站直接生效
    expect(planning).toContain('首站材料复杂度受限')
    expect(taskDesign).toContain('只有当前阶段是末阶段')
    expect(taskDesign).toContain('阶段概念边界')
    expect(taskDesign).toContain('只能作为**不考核的背景材料**出现')
    expect(taskDesign).toContain('首站（currentStageNumber=1）的例句只出现本阶段能解释的结构')
    expect(reviewer).toContain('终点前置 / 概念偷跑')
    expect(reviewer).toContain('负荷倒挂')
  })

  it('path：单次承诺与任务分钟上界一致（默认 25 分钟不再放行 35 分钟）', () => {
    const planning = prompt('skill:path-planning')
    const taskDesign = prompt('skill:path-task-design')
    expect(planning).toContain('时间只按 `timeDimensions.sessionsLengthMin` 写**单次节奏**')
    expect(taskDesign).toContain('允许浮动不超过 +5 分钟')
    expect(taskDesign).not.toContain('一节 35 分钟的真课')
  })

  it('path：首站不引入后序结构，限时只作形态不作验收判据', () => {
    const planning = prompt('skill:path-planning')
    expect(planning).not.toContain('一个谓语 vs 多个动词形式的简单对照')
    expect(planning).toContain('首站目标只答本阶段的问题')
    // 规则只写通用口径，不绑定某一学科的语法实例；关键是不许把后序概念写进本阶段验收
    expect(planning).toContain('不解释、不写进验收')
    expect(planning).toContain('留到后序阶段')
    expect(planning).not.toContain('限时连做 N 题正确率不低于 X%')
    expect(planning).toContain('限时只作任务形态')
    expect(planning).toContain('不看提示连续做对 N 题')
    // 标题与验收必须同域，否则会复现「标题点名两件事、goal 只验一件」
    expect(planning).toContain('标题与验收同域')
    expect(planning).toContain('标题点两件事，goal 就不能只验其中一件')
  })

  it('path-task-design：前置顺序、末课材料前提、收口课认知层级与首站概念负荷', () => {
    const taskDesign = prompt('skill:path-task-design')
    expect(taskDesign).toContain('阶段内前置顺序自检')
    expect(taskDesign).toContain('不得假设用户手头有正在读的真实材料/正在做的任务')
    expect(taskDesign).toContain('收口课不默认标 create')
    // 2026-12-05：概念负荷按阶段位次直接生效，不再回读 loadTarget / loadProfile 标签
    expect(taskDesign).toContain('每任务只**新建立 1 个概念**')
    expect(taskDesign).toContain('首阶段（`pathStageMap.currentStageNumber = 1`')
    // 2026-11-20 密度：low 负荷下，两个未建立概念必须拆成两节；≥4 个平级子类按 2-3 个一组拆
    expect(taskDesign).toContain('若一个任务必须同时用到两个尚未建立的概念')
    expect(taskDesign).toContain('各自只推进一个概念')
    expect(taskDesign).toContain('判断动作不同就算两个概念')
    expect(taskDesign).toContain('同一任务并列教授 ≥4 个平级子类')
    expect(taskDesign).toContain('不得一节课塞完全部子类')
  })

  it('path-reviewer：标题点名的概念必须在同阶段验收里覆盖', () => {
    const reviewer = prompt('skill:path-reviewer')
    expect(reviewer).toContain('标题与验收脱节')
    expect(reviewer).toContain('只验从句、不验非谓语')
  })

  it('path-planning：阶段递进用一条通用轴，不再内置单案例阶段模板', () => {
    const md = prompt('skill:path-planning')
    expect(md).toContain('阶段递进轴只有一根：能力增量')
    expect(md).toContain('末阶段允许把前序动作族组合成新产出')
    // 反例回归：曾为「毕设+原型」单案例写死 4 阶段模板，现由通用轴 + 交付物归属覆盖
    expect(md).not.toContain('毕设/论文 + 原型类目标的阶段骨架')
  })

  it('path-reviewer：只列失败特征，不重复定义生成规则', () => {
    const md = prompt('skill:path-reviewer')
    expect(md).toContain('失败特征清单')
    expect(md).toContain('同模复读')
    expect(md).toContain('产出越位')
    expect(md).toContain('原型落空')
    expect(md).toContain('文案失当')
    expect(md).not.toContain('动作同模检查')
  })
})

/**
 * 2026-11-11 外部评审第二轮（虚拟学习者管线 × Meno 闸/R2/R1/间隔迁移）：
 * 1) epistemic-grounding 只看静态人设，会吞掉教师支架的改进效果；
 * 2) goal 模拟器「拍板带尾巴」会被 confirm 裁决器判成改需求；
 * 3) 教师图/白板没进 visibleContext，学员会问「图在哪」；
 * 4) scenario recurrence 词表与 goal 不一致；referee 不认识 R1/R2/R4。
 */
describe('虚拟学习者管线与 Meno/三摞改造对齐', () => {
  it('epistemic-grounding：教师支架充分度纳入 sampledCorrectness', () => {
    const md = prompt('skill:simulation-epistemic-grounding')
    expect(md).toContain('无支架冷测必挂')
    expect(md).toContain('有支架微步可过')
    expect(md).toContain('0.40-0.55')
    expect(md).toContain('教师直接给答案让学生抄')
  })

  it('actor-auditor：脚手架答对不算能力悖论泄露', () => {
    const md = prompt('skill:simulation-actor-audit')
    expect(md).toContain('合理的支架承接')
    expect(md).toContain('不得判为能力悖论泄露')
  })

  it('goal 模拟器：拍板禁带新条件尾巴', () => {
    const md = prompt('skill:simulation-goal-dialogue')
    expect(md).toContain('纯粹的拍板确认')
    expect(md).toContain('严禁顺带补充新的背景信息、时间条件、顾虑或追问')
  })

  it('learn-turn：白板可见 + memoryRecall 对齐间隔迁移', () => {
    const md = prompt('skill:simulation-learn-turn')
    expect(md).toContain('【课堂白板】')
    expect(md).toContain('不要问「图在哪」')
    expect(md).toContain('能用旧框架解开老师给的新情境')
    expect(md).toContain('卡在关键判据')
  })

  it('scenario-designer：recurrence 统一 oneoff（once 作历史别名）', () => {
    const md = prompt('skill:simulation-scenario-designer')
    expect(md).toContain('oneoff | recurring')
    expect(md).toContain('不要写 once')
  })

  it('referee：认识 R1 合理收口口径与 Path/Teaching 体验扣分', () => {
    const md = prompt('skill:simulation-referee')
    expect(md).toContain('R1 无路径收口')
    expect(md).toContain('无路径可以是合理结果')
    expect(md).toContain('R2 Path 体验扣分')
    expect(md).toContain('R3 Teaching 体验扣分')
  })
})
