/* eslint-disable no-console -- 一次性字段契约验收 CLI */
/* eslint-disable @typescript-eslint/no-explicit-any -- 验收脚本：模型产出为动态形状 */
/**
 * path-task-design 逐字段契约验收（2026-12-05）。
 *
 * 目的：把「这条路径看起来对不对」换成「每个字段是否兑现了它自己那段提示词的承诺」。
 * 一次调用、按字段独立断言，任何一条不过单独报出来——不再靠整体印象判断。
 *
 * 覆盖的字段（与 prompts/core/path-task-design.yaml 的 fields 块一一对应）：
 *   title            动作+场景焦点；不写排期；不写谜底；不空指
 *   type             七种枚举之一；首个任务与基线缺口一致
 *   estimatedMinutes 不超过用户承诺的单次坐姿上限（+5 容忍）
 *   description      只写材料+动作；不泄露答案；不写悬空材料引用
 *   acceptanceHint   可判定；不含空泛「理解/掌握」；不写答案
 *   linkedConcept    必须指向本阶段 coreConcept 或其 supporting
 *   knowledgeType    四枚举之一
 *   cognitiveLevel   六枚举之一；且与任务实际要求一致（识别类不应标 analyze）
 *   adjustability    core|flexible；每阶段至少 1 个 core
 *   transferable     boolean
 *   materialPayload  有材料时必须自包含（5-8 个样本值或完整原文）
 *   anticipatedMisconceptions  至多 2 条；label 必须是具体错误陈述
 *
 * 用法：
 *   npx ts-node --transpile-only src/scripts/eval-task-design-fields.ts
 *   npx ts-node --transpile-only src/scripts/eval-task-design-fields.ts --case=report-qa
 *   npx ts-node --transpile-only src/scripts/eval-task-design-fields.ts --case=chem
 *   npx ts-node --transpile-only src/scripts/eval-task-design-fields.ts --repeats=3
 */
import 'dotenv/config';
import { executeSkill } from '../skills';
import { stageDesignerDefinition } from '../skills/path-task-design';
import { detectUnjudgeableAcceptance } from '../services/learning/generation/stage-acceptance-guard';

type CaseKey = 'report-qa' | 'chem' | 'excel';

interface StageCase {
  key: CaseKey;
  label: string;
  milestone: { stageNumber: number; title: string; coreConcept: string; description: string; goal: string; estimatedHours: number };
  cognitiveCore: any;
  normalizedInput: any;
  pathTopology: string;
  pathStageMap: any;
  /** 该 case 的字段级预期（不参与判定阈值，只作为人工对照） */
  expectation: string;
}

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
  expectation: '首课应建立两套共轭条件（给电子/吸电子）并当堂判对至少一次；不应只是读别人的初判单挑错',
};

const CASES: Record<CaseKey, StageCase> = { 'report-qa': REPORT_QA, chem: CHEM, excel: { ...REPORT_QA, key: 'excel', label: '(未配置)' } };

const TYPES = ['acquire', 'deconstruct', 'model', 'execute', 'diagnose', 'refine', 'consolidate'];
const KNOWLEDGE_TYPES = ['factual', 'conceptual', 'procedural', 'metacognitive'];
const LEVELS = ['remember', 'understand', 'apply', 'analyze', 'evaluate', 'create'];
const VAGUE_HINT_RE = /(初步理解|基本掌握|有所认识|初步了解|大致了解|有所了解)/;
const SCHEDULE_RE = /(第\s*\d+\s*周|第\s*\d+\s*天|每天|每周|执行\s*\d+\s*次|减量|复盘\s*\d+\s*次)/;
const LEAK_RE = /(答案是|正确答案|可见|其实就?是|说白了)/;

interface FieldCheck {
  field: string;
  task: number;
  ok: boolean;
  detail: string;
}

function checkTask(c: StageCase, task: any, index: number): FieldCheck[] {
  const out: FieldCheck[] = [];
  const title = String(task?.title || '');
  const desc = String(task?.description || '');
  const hint = String(task?.acceptanceHint || '');
  const payload = String(task?.materialPayload || '');
  const type = String(task?.type || '');
  const n = index + 1;
  const push = (field: string, ok: boolean, detail: string) => out.push({ field, task: n, ok, detail });

  // title
  push('title', !!title && title.length >= 6, `len=${title.length}`);
  push('title', !SCHEDULE_RE.test(title), SCHEDULE_RE.test(title) ? `含排期字样：${title}` : '无排期字样');
  push('title', !LEAK_RE.test(title), LEAK_RE.test(title) ? `含谜底词：${title}` : '无谜底词');

  // type
  push('type', TYPES.includes(type), `type=${type}`);

  // estimatedMinutes
  const maxMin = Number(c.normalizedInput?.timeDimensions?.sessionsLengthMin) || 30;
  const mins = Number(task?.estimatedMinutes);
  push('estimatedMinutes', Number.isFinite(mins) && mins >= 10 && mins <= maxMin + 5, `${mins}min（上限 ${maxMin}+5）`);

  // description
  push('description', desc.length >= 10, `len=${desc.length}`);
  push('description', !LEAK_RE.test(desc), LEAK_RE.test(desc) ? '含谜底词' : '无谜底词');
  // 悬空材料引用：描述了材料但没给 materialPayload
  const mentionsMaterial = /(下面|如下|这份|这段|这一份|这几段)/.test(desc);
  // 材料可以写在 materialPayload，也可以直接写在 description（短材料允许）。
  // 判「悬空」要看：既没 payload、description 里也没有材料本体（只有引用语）。
  //
  // 2026-12-05 改判：原来用「desc.length >= 160」当本体阈值，实测同一个形态在两轮里
  // 一轮判过一轮判不过（描述 150 字 vs 170 字），取决于模型把材料压得多紧——
  // 这是拿字数当语义，正是要清掉的那类断言。改成看**结构迹象**：
  //   ① 引号里出现了像成句/成段的原文（≥12 字且带标点或数字）；
  //   ② 逐条编号（1. 2. / ①② / A. B.）；
  //   ③ 出现学科结构式片段。
  // 这些迹象说明材料本体确实在描述里，与总字数无关。
  const quotedBody = /[「“"]([^」”"]{12,})[」”"]/.test(desc)
    && /[。，：；]|\d/.test((desc.match(/[「“"]([^」”"]{12,})[」”"]/) || ['', ''])[1] || '');
  const numberedBody = /(^|\n)\s*(?:\d{1,2}\s*[.、)）]|[①②③④⑤]|[A-D]\s*[.、])/.test(desc);
  const structuredBody = /(A\.|①|一：|式一|结构式)/.test(desc);
  const descHasBody = quotedBody || numberedBody || structuredBody;
  push('description', !mentionsMaterial || !!payload || descHasBody,
    mentionsMaterial && !payload && !descHasBody ? '提及材料但既无 payload 也无材料本体' : '材料自包含');

  // acceptanceHint
  push('acceptanceHint', hint.length >= 8, `len=${hint.length}`);
  push('acceptanceHint', !VAGUE_HINT_RE.test(hint), VAGUE_HINT_RE.test(hint) ? `空泛判据：${hint.slice(0, 50)}` : '判据具体');

  // linkedConcept
  const validConcepts = (c.cognitiveCore?.coreConcepts || []).map((x: any) => x.id);
  push('linkedConcept', validConcepts.includes(String(task?.linkedConcept || '')), `linkedConcept=${task?.linkedConcept} 合法集=${validConcepts.join('/')}`);

  // knowledgeType / cognitiveLevel
  const kt = String(task?.knowledgeType || '');
  push('knowledgeType', !kt || KNOWLEDGE_TYPES.includes(kt), `knowledgeType=${kt || '(省略)'}`);
  const cl = String(task?.cognitiveLevel || '');
  push('cognitiveLevel', !cl || LEVELS.includes(cl), `cognitiveLevel=${cl || '(省略)'}`);

  // 「纯对照课不得标 analyze+conceptual」——判据与 stage-lead-analysis 守卫**同一套**：
  // 判重不是看有没有"对照"字样，而是看**验收里有没有任何产出**。有「写出/压成/…」的课
  // 当堂就交了东西，标 analyze 是它真实深度，不该判越界（否则 eval 比守卫更严，两边打架）。
  const PRODUCE_RE = /(写[出一]?|写出?来|写成|写一句|写一行|写一段|写下来|各写|全部写出|逐条写|压成|改成|改写|产出|贴出|贴进来|交一份|交上来|做对|画成|列出|填出|整理成|拟出|合成|生成|给出.{0,6}(稿|句|版))/;
  const isCompareOnly = type === 'deconstruct'
    && /(两段|两版|两份|两种写法|两个版本|对照|比较|哪一段|哪一版|哪个更好|哪句|范例|示例|样例)/.test(`${title} ${desc}`)
    && !PRODUCE_RE.test(`${title} ${desc} ${hint}`);
  if (isCompareOnly) {
    push('cognitiveLevel', !(cl === 'analyze' && kt === 'conceptual'), cl === 'analyze' && kt === 'conceptual' ? '纯对照课（验收无产出）标成 analyze+conceptual' : '纯对照课标签合理');
  }

  // adjustability
  const adj = String(task?.adjustability || '');
  push('adjustability', adj === 'core' || adj === 'flexible', `adjustability=${adj}`);

  // transferable
  push('transferable', typeof task?.transferable === 'boolean', `transferable=${task?.transferable}`);

  // materialPayload：有则必须够具体
  if (payload) {
    const numbers = (payload.match(/\d+/g) || []).length;
    // 材料形态分两类：数据类（周报/日志/单据）靠样本值数量兜底；结构/原文类（化学结构式、
    // 论证片段）本来就没数字，靠长度与"逐项列出"兜底。此前只认数字，把结构说明误判成空材料。
    // 三级形态（长度门槛按「材料本身是否完整」定，不按字数凑）：
    //   化学结构式清单 = 分子式即完整材料，2-3 个结构 30 字就够；
    //   结构说明/原文片段 = 要交代连接事实，门槛 120；
    //   数据类（周报/日志/单据）= 靠样本值数量兜底。
    const isFormulaList = /(Ph[–—-]|C\d*H\d*|结构式（)/.test(payload) && numbers <= 4;
    const structural = /(结构|构式|式一|式二|A\.|①|片段|原文|例句|句子)/.test(payload);
    push('materialPayload', payload.length >= 25, `len=${payload.length}`);
    push('materialPayload',
      isFormulaList ? payload.length >= 25
        : structural ? payload.length >= 120
          : (numbers >= 3 || payload.length >= 200),
      isFormulaList ? `结构式清单 len=${payload.length}（≥25）`
        : structural ? `结构/原文类 len=${payload.length}（≥120）`
          : `数字片段=${numbers}（≥3 或 len≥200）`);
  }

  // anticipatedMisconceptions
  const mis = Array.isArray(task?.anticipatedMisconceptions) ? task.anticipatedMisconceptions : [];
  push('anticipatedMisconceptions', mis.length <= 2, `条数=${mis.length}`);
  if (mis.length) {
    const vague = mis.filter((m: any) => !m?.label || String(m.label).length < 6);
    push('anticipatedMisconceptions', vague.length === 0, vague.length ? `空泛 label ${vague.length} 条` : 'label 具体');
  }

  // 首课必须兑现阶段 goal（lead-analysis 判据的人工对照，**goal-aware**）
  // goal 是「做出东西」→ 验收必须含产出动词；goal 本身是「判断/辨别/审核」→ 判断动作即产物。
  if (n === 1) {
    const goal = String(c.milestone?.goal || '');
    const judgmentGoal = /(判断|辨别|识别|审核|鉴别|裁决|区分|分辨)/.test(goal) && !/(写出|压成|产出|成稿|写成)/.test(goal);
    const produceRe = /(各写|全部写出|逐条写|写出|写一句|写一行|写一段|写下来|压成|改成|产出|贴出|转写|做对|列出|填出|整理成|拟出|给出)/;
    const judgeRe = /(指出|判断|说明|说出|区分|辨别|裁决).{0,40}(是否|哪|给向|给吸|条件|依据|方向)/;
    const text = `${title} ${hint}`;
    const ok = judgmentGoal ? produceRe.test(text) || judgeRe.test(text) : produceRe.test(text);
    push('lead-lesson-produces', ok,
      ok
        ? (judgmentGoal ? '首课当堂做了 goal 要求的判断' : '首课当堂要求产出')
        : `首课未兑现 goal（goal=${judgmentGoal ? '判断型' : '产出型'}）`);
  }
  return out;
}

async function runCase(c: StageCase, round: number) {
  console.log(`\n${'='.repeat(78)}`);
  console.log(`[${c.key}] 第 ${round} 轮 · ${c.label}`);
  console.log(`预期：${c.expectation}`);
  const input = {
    milestone: c.milestone,
    cognitiveCore: c.cognitiveCore,
    normalizedInput: c.normalizedInput,
    pathTopology: c.pathTopology,
    pathStageMap: c.pathStageMap,
  };
  const started = Date.now();
  const output: any = await executeSkill(stageDesignerDefinition, input as any);
  const tasks = Array.isArray(output?.subtasks) ? output.subtasks : [];
  const elapsed = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`\n产出 ${tasks.length} 个任务，用时 ${elapsed}s\n`);

  tasks.forEach((t: any, i: number) => {
    console.log(`  ${i + 1}. [${t.type}/${t.cognitiveLevel || '-'}/${t.knowledgeType || '-'}] ${t.title}`);
    console.log(`     ${t.estimatedMinutes}min · ${t.adjustability} · linked=${t.linkedConcept}`);
    console.log(`     验收：${String(t.acceptanceHint || '').slice(0, 120)}`);
    if (t.materialPayload) console.log(`     材料：${String(t.materialPayload).slice(0, 100)}…`);
  });

  const checks: FieldCheck[] = [];
  tasks.forEach((t: any, i: number) => checks.push(...checkTask(c, t, i)));

  // 阶段级断言
  const stageChecks: FieldCheck[] = [];
  const cores = tasks.filter((t: any) => t?.adjustability === 'core').length;
  stageChecks.push({ field: 'stage.adjustability', task: 0, ok: cores >= 1, detail: `core 任务=${cores}/${tasks.length}` });
  const linkedSet = new Set(tasks.map((t: any) => t.linkedConcept));
  stageChecks.push({
    field: 'stage.concept-coverage',
    task: 0,
    ok: linkedSet.size >= 1,
    detail: `引用概念=${[...linkedSet].join('/')}`,
  });
  const dupTitles = tasks.map((t: any) => String(t.title || '').trim()).filter((v: string, i: number, a: string[]) => a.indexOf(v) !== i);
  stageChecks.push({ field: 'stage.title-unique', task: 0, ok: dupTitles.length === 0, detail: dupTitles.length ? `重复标题：${dupTitles.join('|')}` : '标题互异' });

  // 守卫判定（**本脚本只调 skill，不走 design-worker 的重调**）：这里报的是「生产链会不会拦下这批产出」。
  // 命中 = 生产链会带修复提示重调一次，所以字段级失败并不等于会落库；不命中 = 会直接落库，必须干净。
  // （2026-12-05）lead-analysis / intra-action 两道闸已删除：它们靠中文词表判「这节是不是
  // 只做对照 / 两节是不是同动作换材料」，属于提示词该管的语义判断。对应规则在
  // path-task-design.yaml 里（对照课不得单独成课、相邻课练习对象不得重叠），由模型执行。
  const acceptGuard = detectUnjudgeableAcceptance(tasks);
  stageChecks.push({
    field: 'guard.acceptance', task: 0, ok: acceptGuard.length === 0,
    detail: acceptGuard.length ? `生产链会重调：${acceptGuard.map((v) => v.matchedTerms.join(',')).join(' / ')}` : '生产链放行',
  });

  const all = [...checks, ...stageChecks];
  const failed = all.filter((x) => !x.ok);

  // 按字段汇总
  const byField = new Map<string, { pass: number; fail: number; notes: string[] }>();
  for (const x of all) {
    const bucket = byField.get(x.field) || { pass: 0, fail: 0, notes: [] };
    if (x.ok) bucket.pass += 1;
    else { bucket.fail += 1; bucket.notes.push(`#${x.task}: ${x.detail}`); }
    byField.set(x.field, bucket);
  }
  console.log(`\n  —— 字段级结果（${all.length - failed.length}/${all.length}）——`);
  for (const [field, r] of byField) {
    const mark = r.fail === 0 ? '✓' : '✗';
    console.log(`  ${mark} ${field.padEnd(26)} ${r.pass}/${r.pass + r.fail}${r.fail ? `  ← ${r.notes.join('；')}` : ''}`);
  }
  return { checks: all, tasks: tasks.length, failed: failed.length };
}

function arg(name: string): string | null {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
}

async function main() {
  const only = arg('case');
  const repeats = Math.max(1, Number(arg('repeats') || 1));
  const picked = only
    ? [CASES[only as CaseKey]].filter(Boolean)
    : [REPORT_QA, CHEM];
  if (!picked.length) throw new Error(`未知 case：${only}（可选 ${Object.keys(CASES).filter((k) => CASES[k as CaseKey].label !== '(未配置)').join('/')}）`);

  let totalChecks = 0;
  let totalFailed = 0;
  for (const c of picked) {
    for (let r = 1; r <= repeats; r += 1) {
      const res = await runCase(c, r);
      totalChecks += res.checks.length;
      totalFailed += res.failed;
    }
  }
  console.log(`\n${'='.repeat(78)}`);
  console.log(`[eval-fields] 合计 ${totalChecks - totalFailed}/${totalChecks} 字段断言通过`);
  if (totalFailed > 0) console.log(`[eval-fields] 失败 ${totalFailed} 条（逐条见上方 ✗ 行）`);
  process.exit(totalFailed === 0 ? 0 : 1);
}

main().catch((error: any) => {
  console.error('[eval-fields] ERR', error?.message || error);
  process.exit(1);
});
