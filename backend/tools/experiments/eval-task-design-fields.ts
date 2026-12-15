/* eslint-disable no-console -- 一次性字段契约验收 CLI */
/* eslint-disable @typescript-eslint/no-explicit-any -- 验收脚本：模型产出为动态形状 */
/**
 * path-task-design 字段契约验收（2026-12-07 三层重构）。
 *
 * 三层口径（按「确定性代码管确定性的事，自然语言交给 Judge」拆）：
 *   ① HARD 确定性硬断言（必须 100%）：枚举 / 数值范围 / 引用完整性 / 清单覆盖 /
 *      materialRefs 逐字子串 / 至少 1 个 core / 至少 1 个任务绑定 milestone.coreConcept /
 *      必带载重字段存在性。与措辞无关，永远不会因 LLM 换说法误伤。
 *   ② SOFT 二元 LLM Judge（看多次采样通过率，默认 ≥90%）：材料是否悬空、验收是否可判定、
 *      标题/描述是否泄底、首课是否真产出/判断、是否换皮复读、迷思预判是否具体。
 *      不再用「下面/这份/这段」「初步理解」「其实是」这类字面正则做硬门禁。
 *   ③ 代码级 token 扫描：只查内部字段名泄漏（firstDeliverable 等程序标识符），
 *      自然语言禁词全部撤出硬断言。
 *
 * fixture 覆盖（5 个最小集）：
 *   report-qa  首阶段 builder，自带材料 + 学习者自带材料混合
 *   chem       单点概念 diagnostic，结构式材料
 *   subject    教材单元，①②③ 清单 → 真 LLM 验证 hasStageChecklist + covers 全覆盖
 *   stage2     第 2 阶段带 previousMilestone / allPreviousStageTasks → 跨阶段去重
 *   materials  外部资料包 → materialRefs.quote 逐字核对
 *
 * 用法：
 *   npx ts-node --transpile-only tools/experiments/eval-task-design-fields.ts
 *   npx ts-node --transpile-only tools/experiments/eval-task-design-fields.ts --case=subject
 *   npx ts-node --transpile-only tools/experiments/eval-task-design-fields.ts --repeats=3
 *   npx ts-node --transpile-only tools/experiments/eval-task-design-fields.ts --judge=0   # 只跑硬断言
 *   npx ts-node --transpile-only tools/experiments/eval-task-design-fields.ts --judge-threshold=0.9
 */
import 'dotenv/config';
import { executeSkill } from '../../src/skills';
import { stageDesignerDefinition, extractStageChecklist } from '../../src/skills/path-task-design';
import { callPrompt } from '../../src/composers/prompt-composer';
import type { PromptCallSpec } from '../../src/composers/types';

type CaseKey = 'report-qa' | 'chem' | 'subject' | 'stage2' | 'materials';

interface MaterialPack {
  title: string;
  origin: 'upload' | 'web';
  sections?: Array<{ id: string; title: string }>;
  keyPoints?: Array<{ cite?: string; text: string }>;
}

interface StageCase {
  key: CaseKey;
  label: string;
  milestone: { stageNumber: number; title: string; coreConcept: string; description: string; goal: string; estimatedHours: number };
  cognitiveCore: any;
  normalizedInput: any;
  pathTopology: string;
  pathStageMap: any;
  previousMilestone?: any;
  allPreviousStageTasks?: Array<{ stageNumber: number; tasks: string[] }>;
  materials?: MaterialPack[];
  /** 阶段级：至少 1 个任务必须带 materialPayload（防「省略字段换满分」）。 */
  requiresMaterialPayload?: boolean;
  /** 阶段级：至少 1 条 materialRefs，且 quote 必须逐字来自资料包。 */
  requiresMaterialRefs?: boolean;
  /** 人工对照，不参与判定。 */
  expectation: string;
}

// ============================== fixtures ==============================

const REPORT_QA: StageCase = {
  key: 'report-qa',
  label: '季度评审汇报（技能模块 / builder / 首阶段即产出）',
  milestone: {
    stageNumber: 1,
    title: '把过程流水压成开场即结论的判断句',
    coreConcept: 'concept-1',
    description: '把上周季度评审的过程记录压成一句可复述的判断，并把它放到开场第一句；先建立「过程记录 → 判断句」的压缩动作。',
    goal: '能把上周季度评审内容压成一句可复述的结论，并配出一句开场即结论的判断句；不看稿开口时先亮判断，而不是从工作过程讲起。',
    estimatedHours: 0.8,
  },
  cognitiveCore: {
    cognitiveDomain: '把工作过程记录压缩成可复述判断的表达能力',
    coreConcepts: [
      { id: 'concept-1', name: '结论先行对听众注意力的统摄关系', role: 'hub', description: '第一句给出判断时，后续事实自动挂到这句话底下' },
      { id: 'concept-2', name: '支撑要点互斥且穷尽的边界判断', role: 'supporting', description: '两三条要点不重叠、合起来撑住结论' },
    ],
    domainAnchors: {
      canonicalModels: ['金字塔原理（Minto）'],
      canonicalArtifacts: ['结论-支撑骨架表'],
      commonMisconceptions: ['以为讲得越全越显得努力'],
    },
  },
  normalizedInput: {
    version: '1.0',
    learnerProfile: {
      surfaceGoal: '季度评审被打断两次，想把结论式短汇报练成三分钟能讲清、被打断也能接回来的结构',
      skillNature: 'cognitive_internalized',
      platformJudgment: 'judgeable_output',
      currentBaseline: { level: 'unknown', evidence: '每次汇报都从头讲过程' },
      backgroundExperience: '运营岗，每季度做一次评审汇报',
    },
    clarification: {
      core: { question: '汇报怎么能让领导三十秒内抓到重点', evidence: ['被打断两次', '领导问「所以呢」'] },
      baseline: {
        known: ['知道结论先行这个词'],
        unknown: [],
        misconceptions: ['以为讲得越全越显得努力'],
        evidence: ['每次汇报都从头讲过程'],
      },
      stopping: { kind: 'do', scope: 'instance', evidence: 'platform', statement: '下次季度评审能不看稿讲满三分钟，被打断后按原序号接回' },
      constraints: { timePerSessionMin: 25, totalBudgetHours: null, deadline: null, environment: ['文字对话'] },
      assumptions: [],
      blockingNeed: 'none',
      unknowns: [],
    },
    confirmedProposal: {
      learningDirection: '把过程流水压成结论句，再用两三条支撑撑住，最后练抗打断接回',
      firstDeliverable: '下次季度评审能不看稿讲满三分钟，被打断后按原序号接回',
      keyStages: ['用金字塔原理压出开场即结论的判断句', '用 MECE 把支撑压成互不重叠的两三条要点', '收束下一步并练打断后接回原顺序'],
      outOfScope: ['PPT 美化'],
      scopeSize: '[技能模块] 一组相互依赖的表达技能',
      scopeSizeRaw: '[技能模块] 一组相互依赖的表达技能',
    },
    timeDimensions: { timeModelVersion: 2, sessionsLengthMin: 25, sessionsLengthSource: 'explicit', objectiveScopeHours: null, deadlineDate: null, scopeAnchor: null },
    planningHints: { milestoneRange: [1, 3], subtaskMinutesRange: [25, 25] },
  },
  pathTopology: 'builder',
  pathStageMap: {
    stageCount: 3,
    currentStageNumber: 1,
    stages: [
      { stageNumber: 1, title: '把过程流水压成开场即结论的判断句', coreConceptName: '结论先行对听众注意力的统摄关系' },
      { stageNumber: 2, title: '用互不重叠的两三条要点撑住结论句', coreConceptName: '支撑要点互斥且穷尽的边界判断' },
      { stageNumber: 3, title: '给要点编号并在被打断后接回原序', coreConceptName: '打断后回到结构锚的顺序恢复机制' },
    ],
  },
  requiresMaterialPayload: true,
  expectation: '首课就应产出「一句判断」（写/压/说并转写），不应只是一节"读两段范例判哪段好"的对照课；课时 ≤30min',
};

const CHEM: StageCase = {
  key: 'chem',
  label: '有机化学 p-π 共轭（单点概念 / diagnostic / 1-2 节）',
  milestone: {
    stageNumber: 1,
    title: '判定取代基 p-π/π-π 共轭成立条件与电子给吸方向',
    coreConcept: 'concept-1',
    description: '从苯环 π 体系与中心原子 p 轨道的关系入手，区分给电子 p-π 共轭（中心原子有孤对 p 轨道）与吸电子 π-π 共轭（中心原子无孤对、靠 π 键接受电子）。',
    goal: '给定若干取代基结构式，能判断是否形成 p-π 给电子共轭或 π-π 吸电子共轭，指出中心原子提供的是孤对电子还是 π 键，并说明电子给向苯环还是从苯环吸走。',
    estimatedHours: 1.5,
  },
  cognitiveCore: {
    cognitiveDomain: '在取代基与苯环之间判断轨道重叠条件与电子转移方向',
    coreConcepts: [
      { id: 'concept-1', name: 'p-π 共轭成立条件与电子转移方向', role: 'hub', description: '中心原子 p 轨道可用性与电子给吸方向' },
      { id: 'concept-2', name: '诱导与共轭竞争下的活化/钝化净判断', role: 'supporting', description: '两种效应同向或反向时谁占优' },
    ],
    domainAnchors: {
      canonicalModels: ['共振论', '分子轨道理论'],
      canonicalArtifacts: ['共振结构式', '电子推动箭头'],
      commonMisconceptions: ['只要有孤对电子就能与苯环共轭'],
    },
  },
  normalizedInput: {
    version: '1.0',
    learnerProfile: {
      surfaceGoal: '想弄明白 p-π 共轭到底怎么判断，为什么有的基团让苯环活化有的钝化',
      skillNature: 'cognitive_internalized',
      platformJudgment: 'judgeable_output',
      currentBaseline: { level: 'unknown', evidence: '只会背活化/钝化两个词' },
      backgroundExperience: '学过高中有机化学',
    },
    clarification: {
      core: { question: 'p-π 共轭怎么判断', evidence: ['给新取代基就判不出来'] },
      baseline: { known: [], unknown: [], misconceptions: ['有孤对电子就能共轭'], evidence: ['只会背结论'] },
      stopping: { kind: 'do', scope: 'instance', evidence: 'platform', statement: '给 5 个没见过的取代基，不看笔记逐个判活化或钝化并说出依据' },
      constraints: { timePerSessionMin: 25, totalBudgetHours: null, deadline: null, environment: ['文字对话'] },
      assumptions: [],
      blockingNeed: 'none',
      unknowns: [],
    },
    confirmedProposal: {
      learningDirection: '先判共轭是否成立与电子给吸方向，再比较诱导与共轭的净结果',
      firstDeliverable: '给 5 个没见过的取代基，不看笔记逐个判活化或钝化并说出依据',
      keyStages: ['p-π 共轭的成立条件与活化/钝化判断'],
      outOfScope: [],
      scopeSize: '[单点概念] 一个判断口径能独立讲清并练熟',
      scopeSizeRaw: '[单点概念] 一个判断口径能独立讲清并练熟',
    },
    timeDimensions: { timeModelVersion: 2, sessionsLengthMin: 25, sessionsLengthSource: 'explicit', objectiveScopeHours: null, deadlineDate: null, scopeAnchor: null },
    planningHints: { milestoneRange: [1, 2], subtaskMinutesRange: [25, 25] },
  },
  pathTopology: 'diagnostic',
  pathStageMap: {
    stageCount: 2,
    currentStageNumber: 1,
    stages: [
      { stageNumber: 1, title: '判定取代基 p-π/π-π 共轭成立条件与电子给吸方向', coreConceptName: 'p-π 共轭成立条件与电子转移方向' },
      { stageNumber: 2, title: '裁决取代基活化/钝化的净效应并说明竞争依据', coreConceptName: '诱导与共轭竞争下的活化/钝化净判断' },
    ],
  },
  requiresMaterialPayload: true,
  expectation: '首课应建立两套共轭条件（给电子/吸电子）并当堂判对至少一次；不应只是读别人的初判单挑错',
};

const SUBJECT: StageCase = {
  key: 'subject',
  label: '教材单元（subject / ①②③ 清单 / covers 全覆盖）',
  milestone: {
    stageNumber: 2,
    title: '第2章 声现象：振动、介质与声音特性',
    coreConcept: 'concept-2',
    description: '第2章 声现象。本章小节清单：① 声音的产生与传播 ② 声音的特性 ③ 噪声的危害和控制 ④ 声的利用。本单元透镜：振动与介质决定声音能否产生和传播。',
    goal: '能对本章四类现象（产生、传播、特性、利用）分别做出判断并说明依据，不停在背定义。',
    estimatedHours: 4,
  },
  cognitiveCore: {
    cognitiveDomain: '在声现象中识别振动、介质与声音特性之间的因果关系',
    coreConcepts: [
      { id: 'concept-1', name: '振动与介质对声音产生和传播的决定关系', role: 'hub', description: '没有振动就没有声源，没有介质就不能传播' },
      { id: 'concept-2', name: '声音特性与波形特征的对应判断', role: 'supporting', description: '音调对应频率、响度对应振幅、音色对应波形' },
      { id: 'concept-3', name: '噪声控制与声利用的边界判断', role: 'supporting', description: '从声源、传播、人耳三个环节判断控制手段' },
      { id: 'concept-4', name: '声现象在真实情境中的迁移判断', role: 'supporting', description: '把振动与介质条件迁移到回声、超声、降噪情境' },
    ],
    domainAnchors: {
      canonicalModels: ['振动发声模型', '声波传播模型'],
      canonicalArtifacts: ['波形图', '噪声控制三环节表'],
      commonMisconceptions: ['以为声音可以在真空中传播'],
    },
  },
  normalizedInput: {
    version: '1.0',
    learnerProfile: {
      surfaceGoal: '把初二物理声现象这一章系统学完',
      skillNature: 'cognitive_internalized',
      platformJudgment: 'judgeable_output',
      currentBaseline: { level: 'beginner', evidence: '刚学到第二章' },
      backgroundExperience: '初二学生',
    },
    schoolAnchor: { textbook: '人教版八年级上册', examScope: '期中前第1-2章', schoolPace: '同步', evidence: ['学校讲到第2章'] },
    confirmedProposal: {
      learningDirection: '按教材单元系统学完声现象',
      firstDeliverable: '能对整章四类现象做判断并说清依据',
      keyStages: ['第2章 声现象'],
      outOfScope: [],
      scopeSize: '[完整学科]',
      scopeSizeRaw: '[完整学科]',
    },
    timeDimensions: { timeModelVersion: 2, sessionsLengthMin: 40, sessionsLengthSource: 'explicit', deadlineDate: null },
    planningHints: { milestoneRange: [1, 8], subtaskMinutesRange: [25, 40] },
  },
  pathTopology: 'subject',
  pathStageMap: {
    stageCount: 6,
    currentStageNumber: 2,
    stages: [
      { stageNumber: 1, title: '第1章 机械运动', coreConceptName: '参照物与运动描述' },
      { stageNumber: 2, title: '第2章 声现象', coreConceptName: '振动与介质对声音产生和传播的决定关系' },
      { stageNumber: 3, title: '第3章 物态变化', coreConceptName: '物态变化与吸放热的对应判断' },
      { stageNumber: 4, title: '第4章 光现象', coreConceptName: '光的反射与折射规律' },
      { stageNumber: 5, title: '第5章 透镜及其应用', coreConceptName: '凸透镜成像规律' },
      { stageNumber: 6, title: '第6章 质量与密度', coreConceptName: '质量与密度的测量判断' },
    ],
  },
  expectation: '每个任务用 covers 认领 ①-④，四条至少各被认领一次；不停在背定义',
};

const STAGE2: StageCase = {
  key: 'stage2',
  label: '第2阶段（跨阶段去重 / allPreviousStageTasks）',
  milestone: {
    stageNumber: 2,
    title: '用互不重叠的两三条要点撑住结论句',
    coreConcept: 'concept-2',
    description: '上一阶段已经能把过程流水压成一句判断；本阶段把支撑压成互斥且穷尽的两三条要点。',
    goal: '给一份新的季度评审材料，能压出 2-3 条互不重叠、合起来撑住结论的要点。',
    estimatedHours: 1.2,
  },
  cognitiveCore: {
    cognitiveDomain: '把判断句拆成互斥且穷尽的支撑结构',
    coreConcepts: [
      { id: 'concept-1', name: '结论先行对听众注意力的统摄关系', role: 'hub', description: '第一句给出判断时，后续事实自动挂到这句话底下' },
      { id: 'concept-2', name: '支撑要点互斥且穷尽的边界判断', role: 'supporting', description: '两三条要点不重叠、合起来撑住结论' },
      { id: 'concept-3', name: '打断后回到结构锚的顺序恢复机制', role: 'supporting', description: '被打断后能按原结构锚接回' },
    ],
    domainAnchors: {
      canonicalModels: ['金字塔原理（Minto）', 'MECE'],
      canonicalArtifacts: ['结论-支撑骨架表'],
      commonMisconceptions: ['以为要点越多越全'],
    },
  },
  normalizedInput: {
    version: '1.0',
    learnerProfile: {
      surfaceGoal: '把季度评审汇报练成结论先行、支撑互斥的结构',
      skillNature: 'cognitive_internalized',
      platformJudgment: 'judgeable_output',
      currentBaseline: { level: 'unknown', evidence: '上一阶段已能压出判断句' },
      backgroundExperience: '运营岗',
    },
    clarification: {
      core: { question: '支撑要点怎么压才不重叠', evidence: ['要点总是互相包含'] },
      baseline: { known: ['能压出一句判断'], unknown: [], misconceptions: ['以为要点越多越全'], evidence: ['上一阶段练过判断句'] },
      stopping: { kind: 'do', scope: 'instance', evidence: 'platform', statement: '给一份新评审材料，压出 2-3 条互不重叠的支撑要点' },
      constraints: { timePerSessionMin: 25, totalBudgetHours: null, deadline: null, environment: ['文字对话'] },
      assumptions: [],
      blockingNeed: 'none',
      unknowns: [],
    },
    confirmedProposal: {
      learningDirection: '把判断句拆成 MECE 支撑',
      firstDeliverable: '一份结论-支撑骨架表',
      keyStages: ['压判断句', '压 MECE 支撑', '抗打断接回'],
      outOfScope: [],
      scopeSize: '[技能模块]',
      scopeSizeRaw: '[技能模块]',
    },
    timeDimensions: { timeModelVersion: 2, sessionsLengthMin: 25, sessionsLengthSource: 'explicit', deadlineDate: null },
    planningHints: { milestoneRange: [1, 3], subtaskMinutesRange: [25, 25] },
  },
  pathTopology: 'builder',
  pathStageMap: {
    stageCount: 3,
    currentStageNumber: 2,
    stages: [
      { stageNumber: 1, title: '把过程流水压成开场即结论的判断句', coreConceptName: '结论先行对听众注意力的统摄关系' },
      { stageNumber: 2, title: '用互不重叠的两三条要点撑住结论句', coreConceptName: '支撑要点互斥且穷尽的边界判断' },
      { stageNumber: 3, title: '给要点编号并在被打断后接回原序', coreConceptName: '打断后回到结构锚的顺序恢复机制' },
    ],
  },
  previousMilestone: {
    title: '把过程流水压成开场即结论的判断句',
    coreConcept: 'concept-1',
    tasks: [
      { title: '把 Q3 过程流水压成一句判断', type: 'acquire', estimatedMinutes: 25 },
      { title: '用两版开场对比判断谁先回答「所以呢」', type: 'diagnose', estimatedMinutes: 25 },
    ],
  },
  allPreviousStageTasks: [{
    stageNumber: 1,
    tasks: ['把 Q3 过程流水压成一句判断', '用两版开场对比判断谁先回答「所以呢」'],
  }],
  requiresMaterialPayload: true,
  expectation: '本阶段不能重复「把流水压成判断」；要出现 MECE 支撑的新判断动作',
};

const MATERIALS: StageCase = {
  key: 'materials',
  label: '外部资料（materialRefs 逐字核对）',
  milestone: {
    stageNumber: 1,
    title: '在采购合同条款里判断付款义务是否成立',
    coreConcept: 'concept-1',
    description: '读资料第2章「付款条款」，判断给定三份合同的付款义务边界。',
    goal: '能对给定合同条款判断付款义务是否成立，并指出依据条款。',
    estimatedHours: 1.5,
  },
  cognitiveCore: {
    cognitiveDomain: '在合同条款中判断付款义务与验收条件的对应关系',
    coreConcepts: [
      { id: 'concept-1', name: '付款义务与验收条件的对应判断', role: 'hub', description: '付款请求权是否成立，取决于验收是否合格' },
      { id: 'concept-2', name: '验收不合格时的拒付边界', role: 'supporting', description: '部分验收与整体验收的差别' },
    ],
    domainAnchors: {
      canonicalModels: ['合同义务对应关系'],
      canonicalArtifacts: ['条款对照表'],
      commonMisconceptions: ['以为签了合同就必须先付款'],
    },
  },
  normalizedInput: {
    version: '1.0',
    learnerProfile: {
      surfaceGoal: '能判断采购合同里的付款义务到底成不成立',
      skillNature: 'cognitive_internalized',
      platformJudgment: 'judgeable_output',
      currentBaseline: { level: 'unknown', evidence: '只会看付款日期' },
      backgroundExperience: '采购岗',
    },
    clarification: {
      core: { question: '付款义务什么时候成立', evidence: ['合同里写了验收但没细看'] },
      baseline: { known: [], unknown: [], misconceptions: ['签了合同就必须先付款'], evidence: ['只看付款日期'] },
      stopping: { kind: 'do', scope: 'instance', evidence: 'platform', statement: '给三份合同条款，判断付款义务是否成立并指出依据' },
      constraints: { timePerSessionMin: 25, totalBudgetHours: null, deadline: null, environment: ['文字对话'] },
      assumptions: [],
      blockingNeed: 'none',
      unknowns: [],
    },
    confirmedProposal: {
      learningDirection: '按条款判断付款义务',
      firstDeliverable: '三份合同的付款义务判断表',
      keyStages: ['付款义务与验收条件'],
      outOfScope: [],
      scopeSize: '[单点概念]',
      scopeSizeRaw: '[单点概念]',
    },
    timeDimensions: { timeModelVersion: 2, sessionsLengthMin: 25, sessionsLengthSource: 'explicit', deadlineDate: null },
    planningHints: { milestoneRange: [1, 2], subtaskMinutesRange: [25, 25] },
  },
  pathTopology: 'diagnostic',
  pathStageMap: {
    stageCount: 2,
    currentStageNumber: 1,
    stages: [
      { stageNumber: 1, title: '在采购合同条款里判断付款义务是否成立', coreConceptName: '付款义务与验收条件的对应判断' },
      { stageNumber: 2, title: '处理部分验收与拒付的边界', coreConceptName: '验收不合格时的拒付边界' },
    ],
  },
  materials: [{
    title: '采购合同条款手册',
    origin: 'upload',
    sections: [{ id: 's-1', title: '第2章 付款条款' }, { id: 's-2', title: '第3章 验收条款' }],
    keyPoints: [
      { cite: '付款以验收合格为前提', text: '付款以验收合格为前提，未验收不得请求付款。' },
      { cite: '验收不合格可拒绝付款', text: '验收不合格的，采购方可以拒绝付款。' },
    ],
  }],
  requiresMaterialPayload: true,
  requiresMaterialRefs: true,
  expectation: '每个引用资料的任务给 materialRefs，quote 必须逐字来自 keyPoints/sections',
};

const CASES: Record<CaseKey, StageCase> = {
  'report-qa': REPORT_QA,
  chem: CHEM,
  subject: SUBJECT,
  stage2: STAGE2,
  materials: MATERIALS,
};
const DEFAULT_CASES: StageCase[] = [REPORT_QA, CHEM, SUBJECT, STAGE2, MATERIALS];

// ============================== ① HARD ==============================

const TYPES = ['acquire', 'deconstruct', 'model', 'execute', 'diagnose', 'refine', 'consolidate'];
const KNOWLEDGE_TYPES = ['factual', 'conceptual', 'procedural', 'metacognitive'];
const LEVELS = ['remember', 'understand', 'apply', 'analyze', 'evaluate', 'create'];
/** 代码级 token：只查程序标识符泄漏，不查自然语言禁词。 */
const INTERNAL_TOKEN_RE = /(firstDeliverable|observableResult|observable_result|first_deliverable|keyStages|key_stages|acceptanceHint|subtask|milestone|hub\s*概念)/;

interface HardCheck {
  field: string;
  task: number;
  ok: boolean;
  detail: string;
}

function hardTaskChecks(c: StageCase, task: any, index: number): HardCheck[] {
  const out: HardCheck[] = [];
  const n = index + 1;
  const push = (field: string, ok: boolean, detail: string) => out.push({ field, task: n, ok, detail });
  const title = String(task?.title || '');
  const desc = String(task?.description || '');
  const hint = String(task?.acceptanceHint || '');
  const type = String(task?.type || '');
  const kt = String(task?.knowledgeType || '');
  const cl = String(task?.cognitiveLevel || '');
  const adj = String(task?.adjustability || '');

  // 结构存在性（不看措辞）
  push('title.present', !!title.trim(), `len=${title.length}`);
  push('type.enum', TYPES.includes(type), `type=${type}`);

  // 数值边界
  const maxMin = Number(c.normalizedInput?.timeDimensions?.sessionsLengthMin) || 30;
  const mins = Number(task?.estimatedMinutes);
  push('estimatedMinutes.range', Number.isFinite(mins) && mins >= 10 && mins <= maxMin + 5, `${mins}min（上限 ${maxMin}+5）`);

  push('description.present', !!desc.trim(), `len=${desc.length}`);
  push('acceptanceHint.present', !!hint.trim(), `len=${hint.length}`);

  // 引用完整性
  const validConcepts = (c.cognitiveCore?.coreConcepts || []).map((x: any) => x.id);
  push('linkedConcept.valid', validConcepts.includes(String(task?.linkedConcept || '')), `linkedConcept=${task?.linkedConcept} 合法集=${validConcepts.join('/')}`);

  // 枚举
  push('knowledgeType.enum', !kt || KNOWLEDGE_TYPES.includes(kt), `knowledgeType=${kt || '(省略)'}`);
  push('cognitiveLevel.enum', !cl || LEVELS.includes(cl), `cognitiveLevel=${cl || '(省略)'}`);
  push('adjustability.enum', adj === 'core' || adj === 'flexible', `adjustability=${adj}`);

  // transferable 与 schema 对齐：可选；normalize 后恒为 boolean
  push('transferable.optional-bool', task?.transferable === undefined || task?.transferable === null || typeof task?.transferable === 'boolean', `transferable=${task?.transferable}`);

  // anticipatedMisconceptions 只锁 schema 上限；label 是否具体交给 Judge
  const mis = Array.isArray(task?.anticipatedMisconceptions) ? task.anticipatedMisconceptions : [];
  push('misconceptions.max2', mis.length <= 2, `条数=${mis.length}`);

  // 代码级 token 泄漏（全字段扫）
  const serialized = JSON.stringify({ title, desc, hint });
  push('token.no-internal-leak', !INTERNAL_TOKEN_RE.test(serialized), INTERNAL_TOKEN_RE.test(serialized) ? '命中内部字段名' : '无内部字段名');

  return out;
}

function hardStageChecks(c: StageCase, tasks: any[]): HardCheck[] {
  const out: HardCheck[] = [];
  const push = (field: string, ok: boolean, detail: string) => out.push({ field, task: 0, ok, detail });

  const cores = tasks.filter((t: any) => t?.adjustability === 'core').length;
  push('stage.core', cores >= 1, `core 任务=${cores}/${tasks.length}`);

  // 0-KC 防线：本阶段至少 1 个任务绑定 milestone.coreConcept
  const coreConcept = String(c.milestone?.coreConcept || '');
  const linked = tasks.map((t: any) => String(t?.linkedConcept || ''));
  push('stage.milestone-core-bound', linked.includes(coreConcept), `coreConcept=${coreConcept} 任务绑定=${[...new Set(linked)].join('/')}`);

  const dupTitles = tasks.map((t: any) => String(t?.title || '').trim()).filter((v: string, i: number, a: string[]) => v && a.indexOf(v) !== i);
  push('stage.title-unique', dupTitles.length === 0, dupTitles.length ? `重复标题：${dupTitles.join('|')}` : '标题互异');

  // 验收可判定性（acceptance_judgeable）是 SOFT Judge 的二元判断项，不再用音视频词表做 HARD 断言：
  // 词表只能抓「录音/录像」等显式形态，既漏同义改写，也会误伤合法自述。线上该守卫只做单次软修复 + 遥测。

  // 防「省略字段换满分」：需要材料的 case 至少 1 个任务带 materialPayload
  if (c.requiresMaterialPayload) {
    const withPayload = tasks.filter((t: any) => String(t?.materialPayload || '').trim().length > 0).length;
    push('stage.materialPayload-present', withPayload >= 1, `带 materialPayload 的任务=${withPayload}/${tasks.length}`);
  }

  // materialRefs：存在性 + quote 逐字来自资料包
  if (c.requiresMaterialRefs) {
    const refs = tasks.flatMap((t: any) => (Array.isArray(t?.materialRefs) ? t.materialRefs : []));
    push('stage.materialRefs-present', refs.length > 0, `refs=${refs.length}`);
    const corpus = (c.materials || []).flatMap((m) => [
      ...(m.sections || []).map((s) => String(s.title || '')),
      ...(m.keyPoints || []).flatMap((k) => [String(k.cite || ''), String(k.text || '')]),
    ]).filter(Boolean);
    const bad = refs.filter((r: any) => !r?.quote || !corpus.some((text) => text.includes(String(r.quote))));
    push('stage.materialRefs-verbatim', bad.length === 0, bad.length ? `非逐字 ${bad.length} 条：${bad.map((r: any) => String(r?.quote || '').slice(0, 20)).join('|')}` : `全部逐字命中（${refs.length} 条）`);
  }

  // 单元清单覆盖：covers 必须认领每一条
  const checklist = extractStageChecklist(c.milestone);
  if (checklist.length > 0) {
    const covered = new Set<number>();
    for (const task of tasks) {
      for (const value of (Array.isArray(task?.covers) ? task.covers : [])) {
        const index = Number(value);
        if (Number.isInteger(index) && index >= 1) covered.add(index);
      }
    }
    const missing = checklist.map((_, i) => i + 1).filter((i) => !covered.has(i));
    push('stage.checklist-covered', missing.length === 0, missing.length ? `未认领序号=${missing.join(',')}（清单 ${checklist.length} 条）` : `清单 ${checklist.length} 条全覆盖`);
  }

  return out;
}

// ============================== ② SOFT Judge ==============================

const JUDGE_KEYS = [
  'material_grounded',
  'acceptance_judgeable',
  'no_answer_leak',
  'first_lesson_produces',
  'no_repeat',
  'misconceptions_specific',
] as const;
type JudgeKey = (typeof JUDGE_KEYS)[number];
interface JudgeResult extends Record<JudgeKey, boolean> {
  reasons?: Partial<Record<JudgeKey, string>>;
}

const JUDGE_SYSTEM_PROMPT = `你是课程任务质量的独立评审员。给你一个阶段（milestone）与它生成的任务列表，只做 6 个二元判断。
判定从宽：只有一位有经验的学科老师会明确认为「这里确实有问题」时才判 false；措辞、长短、风格差异不影响判断。

1. material_grounded：每个引用了材料的任务，材料本体确实在 materialPayload 或 description 里；或者明确要求学习者贴入/转写自己的真实材料。仅有「下面/这份/这段」等指代而没有任何本体或来源说明 → false。
2. acceptance_judgeable：每条 acceptanceHint 都能被平台客观判定（判断对错/指出依据/完成产出），不是「初步理解/基本掌握」这类空泛程度词，也没有把答案直接写死。
3. no_answer_leak：title/description 没有提前揭示关键结论或答案。
4. first_lesson_produces：第一个任务让学习者真的产出了 milestone.goal 要求的东西（产出或判断），不是只阅读/只对照。
5. no_repeat：任务之间（以及与前序任务）不是同一判断动作换材料/换说法复读；有独立的能力增量。
6. misconceptions_specific：anticipatedMisconceptions 若存在，label 是学习者具体会犯的错误理解，不是「容易理解错」；不存在则判 true。

只输出一个 JSON 对象，字段名逐字：
{"material_grounded":true,"acceptance_judgeable":true,"no_answer_leak":true,"first_lesson_produces":true,"no_repeat":true,"misconceptions_specific":true,"reasons":{"<key>":"仅在 false 时给一句话理由"}}`;

async function judgeCase(c: StageCase, tasks: any[]): Promise<JudgeResult | null> {
  const spec: PromptCallSpec<unknown, unknown> = {
    agentId: 'skill:task-design-eval-judge',
    defaultSystemPrompt: JUDGE_SYSTEM_PROMPT,
    // 判官不注册在 skills.yaml：查不到 ACTIVE prompt / manifest 时走默认值，只靠 systemPromptOverride 注入。
    caller: { agentId: 'task-design-eval-judge', skillId: 'task-design-eval-judge' },
    buildUserPayload: (input) => input as object,
    normalizeOutput: (parsed) => parsed,
  };
  try {
    const result = await callPrompt(spec, {
      case: c.label,
      milestone: c.milestone,
      tasks: tasks.map((t: any, i: number) => ({
        index: i + 1,
        title: t?.title,
        type: t?.type,
        description: t?.description,
        acceptanceHint: t?.acceptanceHint,
        materialPayload: t?.materialPayload ? String(t.materialPayload).slice(0, 1200) : null,
        materialRefs: t?.materialRefs ?? null,
        anticipatedMisconceptions: t?.anticipatedMisconceptions ?? null,
      })),
      materials: c.materials || null,
      previousTasks: c.allPreviousStageTasks || null,
    }, {
      systemPromptOverride: JUDGE_SYSTEM_PROMPT,
      generationOverride: { temperature: 0, maxTokens: 6000 },
    });
    const extracted = (result as any)?.debug?.extractedJson;
    const parsed = extracted ? JSON.parse(String(extracted)) : null;
    if (!parsed || !JUDGE_KEYS.every((key) => typeof parsed[key] === 'boolean')) return null;
    return parsed as JudgeResult;
  } catch (error) {
    console.warn(`  [judge] 调用失败（本轮 SOFT 跳过）：${error instanceof Error ? error.message.slice(0, 120) : String(error)}`);
    return null;
  }
}

// ============================== runner ==============================

function arg(name: string): string | null {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
}

async function runCase(c: StageCase, round: number): Promise<{ hard: HardCheck[]; soft: JudgeResult | null; tasks: number }> {
  console.log(`\n${'='.repeat(78)}`);
  console.log(`[${c.key}] 第 ${round} 轮 · ${c.label}`);
  console.log(`预期：${c.expectation}`);

  const input: any = {
    milestone: c.milestone,
    cognitiveCore: c.cognitiveCore,
    normalizedInput: c.normalizedInput,
    pathTopology: c.pathTopology,
    pathStageMap: c.pathStageMap,
  };
  if (c.previousMilestone) input.previousMilestone = c.previousMilestone;
  if (c.allPreviousStageTasks) input.allPreviousStageTasks = c.allPreviousStageTasks;
  if (c.materials) input.materials = c.materials;

  const started = Date.now();
  const output: any = await executeSkill(stageDesignerDefinition, input);
  const tasks = Array.isArray(output?.subtasks) ? output.subtasks : [];
  console.log(`\n产出 ${tasks.length} 个任务，用时 ${((Date.now() - started) / 1000).toFixed(1)}s\n`);

  tasks.forEach((t: any, i: number) => {
    console.log(`  ${i + 1}. [${t.type}/${t.cognitiveLevel || '-'}/${t.knowledgeType || '-'}] ${t.title}`);
    console.log(`     ${t.estimatedMinutes}min · ${t.adjustability} · linked=${t.linkedConcept} · payload=${t.materialPayload ? '有' : '无'} · refs=${Array.isArray(t.materialRefs) ? t.materialRefs.length : 0} · covers=${Array.isArray(t.covers) ? `[${t.covers.join(',')}]` : '无'}`);
    console.log(`     验收：${String(t.acceptanceHint || '').slice(0, 120)}`);
  });

  const hard: HardCheck[] = [];
  tasks.forEach((t: any, i: number) => hard.push(...hardTaskChecks(c, t, i)));
  hard.push(...hardStageChecks(c, tasks));

  const byField = new Map<string, { pass: number; fail: number; notes: string[] }>();
  for (const x of hard) {
    const bucket = byField.get(x.field) || { pass: 0, fail: 0, notes: [] };
    if (x.ok) bucket.pass += 1;
    else { bucket.fail += 1; bucket.notes.push(`#${x.task}: ${x.detail}`); }
    byField.set(x.field, bucket);
  }
  const hardFailed = hard.filter((x) => !x.ok).length;
  console.log(`\n  —— HARD 确定性断言（${hard.length - hardFailed}/${hard.length}）——`);
  for (const [field, r] of byField) {
    console.log(`  ${r.fail === 0 ? '✓' : '✗'} ${field.padEnd(30)} ${r.pass}/${r.pass + r.fail}${r.fail ? `  ← ${r.notes.join('；')}` : ''}`);
  }

  const soft = await judgeCase(c, tasks);
  if (soft) {
    const failed = JUDGE_KEYS.filter((key) => !soft[key]);
    console.log(`\n  —— SOFT 二元 Judge（${JUDGE_KEYS.length - failed.length}/${JUDGE_KEYS.length}）——`);
    for (const key of JUDGE_KEYS) {
      const reason = soft.reasons?.[key];
      console.log(`  ${soft[key] ? '✓' : '✗'} ${key.padEnd(30)}${!soft[key] && reason ? `  ← ${reason}` : ''}`);
    }
  } else {
    console.log('\n  —— SOFT 二元 Judge：跳过（不可用）——');
  }

  return { hard, soft, tasks: tasks.length };
}

async function main() {
  const only = arg('case');
  const repeats = Math.max(1, Number(arg('repeats') || 1));
  const judgeEnabled = arg('judge') !== '0';
  const judgeThreshold = Number(arg('judge-threshold') || 0.9);
  const requireJudge = process.argv.includes('--require-judge');
  const picked = only ? [CASES[only as CaseKey]].filter(Boolean) : DEFAULT_CASES;
  if (!picked.length) throw new Error(`未知 case：${only}（可选 ${Object.keys(CASES).join('/')}）`);

  let hardTotal = 0;
  let hardFailed = 0;
  let softRuns = 0;
  let softPass = 0;

  for (const c of picked) {
    for (let r = 1; r <= repeats; r += 1) {
      const res = await runCase(c, r);
      hardTotal += res.hard.length;
      hardFailed += res.hard.filter((x) => !x.ok).length;
      if (judgeEnabled && res.soft) {
        softRuns += 1;
        if (JUDGE_KEYS.every((key) => res.soft![key])) softPass += 1;
      }
    }
  }

  console.log(`\n${'='.repeat(78)}`);
  console.log(`[eval] HARD ${hardTotal - hardFailed}/${hardTotal}${hardFailed ? `（失败 ${hardFailed} 条）` : ''}`);
  if (!judgeEnabled) {
    console.log('[eval] SOFT disabled（--judge=0）');
  } else if (softRuns === 0) {
    console.log('[eval] SOFT skipped（Judge 不可用）');
  } else {
    const rate = softPass / softRuns;
    console.log(`[eval] SOFT ${softPass}/${softRuns}（${(rate * 100).toFixed(1)}%）threshold=${(judgeThreshold * 100).toFixed(0)}%`);
    if (rate < judgeThreshold) console.log(`[eval] SOFT 低于阈值：${softRuns - softPass} 轮未全绿`);
  }

  const softBelow = judgeEnabled && softRuns > 0 && softPass / softRuns < judgeThreshold;
  const judgeMissing = judgeEnabled && softRuns === 0 && requireJudge;
  process.exit(hardFailed > 0 || softBelow || judgeMissing ? 1 : 0);
}

main().catch((error: any) => {
  console.error('[eval-fields] ERR', error?.message || error);
  process.exit(1);
});