/**
 * A 项：条件条款按需注入（2026-09-23；2026-11-30 补全为显式条件）。
 *
 * 契约：
 *  1) 编译产物里以 `〔when:<条件>〕` 开头的执行规则 / 边界约束是**条件条款**；执行规则段另兼容旧的
 *     「若输入提供 X / 如果输入提供 X / 若 classroomEventContext…」开头（边界约束段不猜，只认标记）；
 *  2) system 提示词里**剥掉**条件条款（常驻规则重编号）——system 保持稳定 → KV 前缀缓存不受影响；
 *  3) 条件条款只在**条件成立**时注入载荷（`conditionalRules`；来自边界约束的条目带【边界约束】标记）；
 *     条件对着 TeachingTurnInput 的原始形状求值，支持 ! / && / || / 括号 / === / !==。
 *
 * 条件路径 ↔ 真实装配的对账在 services/ai-teaching/__tests__/teaching-turn-conditional-paths.test.ts
 * （用真实 buildTeachingTurnInput 证明每个路径确实被装配出来）。
 */
const mockCallPrompt = jest.fn();

jest.mock('../../../composers/prompt-composer', () => ({ callPrompt: mockCallPrompt }));

import * as fs from 'fs';
import * as path from 'path';
import yaml from 'js-yaml';
import {
  isConditionMet,
  isTeachingTurnSessionStableRulePath,
  selectApplicableRules,
  splitConditionalRules,
  teachingTurnAgentHandler,
  teachingTurnPromptSpec,
  type ConditionalRule,
  type TeachingTurnInput,
} from '../index';

// ─────────────────────────── 纯函数 ───────────────────────────

const SAMPLE = [
  '## 身份',
  '你是老师。',
  '',
  '## 执行规则',
  '',
  '1. 常驻规则甲。',
  '2. 若输入提供 scenario.materials（资料包）：优先引用。',
  '3. 常驻规则乙。',
  '4. 如果输入提供 scenario.taskKcs（KC 列表）：按 KC 组织。',
  '5. 若输入提供 controls.temporalGap 且 temporalGap.isLongGap 为 true：先回捞。',
  '',
  '## 输出字段',
  '- reply',
].join('\n');

describe('splitConditionalRules', () => {
  it('摘出条件规则、常驻规则重编号、其余段落原样保留', () => {
    const { stable, rules } = splitConditionalRules(SAMPLE);

    expect(rules.map((rule) => rule.key)).toEqual(['scenario.materials', 'scenario.taskKcs', 'controls.temporalGap']);
    expect(stable).toContain('1. 常驻规则甲。');
    expect(stable).toContain('2. 常驻规则乙。'); // 重编号（原为 3.）
    expect(stable).not.toContain('若输入提供');
    expect(stable).toContain('## 身份');
    expect(stable).toContain('## 输出字段');
    expect(stable).toContain('- reply');
  });

  it('没有条件规则 → 原样返回（零改动）', () => {
    const plain = '## 执行规则\n\n1. 只有常驻。\n\n## 输出字段\n- reply';
    expect(splitConditionalRules(plain)).toEqual({ stable: plain, rules: [] });
  });

  it('没有执行规则段 → 原样返回、零条件规则', () => {
    const { stable, rules } = splitConditionalRules('## 身份\n你是老师。');
    expect(rules).toHaveLength(0);
    expect(stable).toBe('## 身份\n你是老师。');
  });

  it('旧产物（没有标记）：规则仍按开头猜，边界约束原样不动（DB 未重编译时行为不变）', () => {
    const legacy = [
      '## 执行规则',
      '',
      '1. 常驻。',
      '2. 若输入提供 scenario.materials：引用资料。',
      '',
      '## 边界约束',
      '',
      '- 若输入提供 checkpointHistory：换一种表征再确认。',
    ].join('\n');
    const { stable, rules } = splitConditionalRules(legacy);
    expect(rules.map((rule) => [rule.kind, rule.when, rule.key])).toEqual([['rule', null, 'scenario.materials']]);
    expect(stable).toBe('## 执行规则\n\n1. 常驻。\n\n## 边界约束\n\n- 若输入提供 checkpointHistory：换一种表征再确认。');
  });
});

// ─────────────────────────── 显式条件标记 〔when:…〕（2026-11-30） ───────────────────────────

const MARKED = [
  '## 身份',
  '你是老师。',
  '',
  '## 执行规则',
  '',
  '1. 常驻规则甲。',
  '2. 〔when:scenario.materials〕若输入提供 scenario.materials（资料包）：优先引用。',
  '3. 常驻规则乙。',
  '4. 〔when:controls.emitCheckpoint === true〕出题契约（值条件，规则段也认）。',
  '5. 若输入提供 scenario.taskKcs（KC 列表）：按 KC 组织。', // 旧格式：没有标记，仍按开头猜
  '',
  '## 输出字段',
  '- reply',
  '',
  '## 边界约束',
  '',
  '- 常驻约束甲。',
  '- 〔when:controls.checkpointVerdict〕检查点作答的代码裁决。',
  '- 若输入提供 checkpointHistory：没打标记 → 常驻（约束段不按开头猜）。',
  '- 〔when:!lessonPhase〕主动提议收尾。',
  '- 〔when:visualOpportunity.suggested === true〕多行条款首行。',
  '  续行跟着首行走。',
  '- 常驻约束乙。',
].join('\n');

describe('显式条件标记：执行规则 + 边界约束两段都切', () => {
  it('标记剥掉、条件进 when、来源进 kind、续行跟着首行走', () => {
    const { rules } = splitConditionalRules(MARKED);
    expect(rules.map((rule) => [rule.kind, rule.when])).toEqual([
      ['rule', 'scenario.materials'],
      ['rule', 'controls.emitCheckpoint === true'],
      ['rule', null], // 旧格式回退：没有标记、按开头猜
      ['constraint', 'controls.checkpointVerdict'],
      ['constraint', '!lessonPhase'],
      ['constraint', 'visualOpportunity.suggested === true'],
    ]);
    expect(rules.map((rule) => rule.text)).toEqual([
      '若输入提供 scenario.materials（资料包）：优先引用。',
      '出题契约（值条件，规则段也认）。',
      '若输入提供 scenario.taskKcs（KC 列表）：按 KC 组织。',
      '检查点作答的代码裁决。',
      '主动提议收尾。',
      '多行条款首行。\n  续行跟着首行走。',
    ]);
    // key 仍从正文里抽（与旧版按开头猜出来的键一致，既有按 key 取条目的脚本不受影响）；
    // 正文里没有路径时退回条件里的第一个路径
    expect(rules.map((rule) => rule.key)).toEqual([
      'scenario.materials',
      'controls.emitCheckpoint',
      'scenario.taskKcs',
      'controls.checkpointVerdict',
      'lessonPhase',
      'visualOpportunity.suggested',
    ]);
  });

  it('常驻段：规则重编号、约束保留项目符号、没标记的「若输入提供」约束原样留着、不留标记', () => {
    const { stable } = splitConditionalRules(MARKED);
    expect(stable.split('\n')).toEqual([
      '## 身份',
      '你是老师。',
      '',
      '## 执行规则',
      '',
      '1. 常驻规则甲。',
      '2. 常驻规则乙。',
      '',
      '## 输出字段',
      '- reply',
      '',
      '## 边界约束',
      '',
      '- 常驻约束甲。',
      '- 若输入提供 checkpointHistory：没打标记 → 常驻（约束段不按开头猜）。',
      '- 常驻约束乙。',
    ]);
  });

  it('整段都是条件条款 → 只留标题；段间空行与结尾换行原样保留', () => {
    const source = '## 执行规则\n\n1. 〔when:a〕甲。\n\n## 边界约束\n\n- 〔when:b〕乙。\n';
    const { stable, rules } = splitConditionalRules(source);
    expect(rules.map((rule) => rule.when)).toEqual(['a', 'b']);
    expect(stable).toBe('## 执行规则\n\n## 边界约束\n');
  });

  it('条件写错（语法不合法）→ isConditionMet 给 null；选择时按成立兜底（宁多注一条，不静默丢硬约束）', () => {
    const base = { messages: [] } as unknown as TeachingTurnInput;
    for (const broken of ['scenario.materials &&', '(scenario.materials', 'scenario.materials ===', '', 'scenario.a === scenario.b']) {
      expect({ broken, met: isConditionMet(broken, base) }).toEqual({ broken, met: null });
    }
    const hardConstraint: ConditionalRule[] = [
      { key: 'x', when: 'scenario.materials &&', kind: 'constraint', text: '条件写错的硬约束。' },
    ];
    expect(selectApplicableRules(hardConstraint, base)).toEqual(['条件写错的硬约束。']);
  });
});

describe('条件求值（〔when:…〕 语法）', () => {
  const input = {
    messages: [],
    scenario: {
      taskKcs: [{ kcId: 'KC-1' }],
      taskMode: 'productiveFailure',
      materials: [],
      note: '',
      flag: false,
      count: 0,
      box: {},
      nested: { a: { b: 'x' } },
    },
    controls: { emitCheckpoint: true },
    lessonPhase: { phase: 'build' },
    visualOpportunity: { suggested: false },
    classroomContext: { stage: { current: 'intervention' } },
  } as unknown as TeachingTurnInput;
  const met = (when: string) => isConditionMet(when, input);

  it('裸路径 = 有值；null / undefined / false / 空串 / 空数组 / 空对象都不算', () => {
    expect(met('scenario.taskKcs')).toBe(true);
    expect(met('scenario.nested.a.b')).toBe(true);
    expect(met('scenario.count')).toBe(true); // 数字 0 是一个值
    for (const absent of ['scenario.nothing', 'scenario.materials', 'scenario.note', 'scenario.flag', 'scenario.box', 'controls.nothing']) {
      expect({ absent, met: met(absent) }).toEqual({ absent, met: false });
    }
  });

  it('! / && / || / 括号（&& 比 || 结合紧）', () => {
    expect(met('!scenario.materials')).toBe(true);
    expect(met('!scenario.taskKcs')).toBe(false);
    expect(met('scenario.taskKcs && scenario.materials')).toBe(false);
    expect(met('scenario.taskKcs || scenario.materials')).toBe(true);
    expect(met('scenario.materials || scenario.note')).toBe(false);
    expect(met('!(scenario.taskKcs && scenario.materials)')).toBe(true);
    expect(met('!scenario.materials && scenario.taskKcs')).toBe(true);
    expect(met('scenario.materials || scenario.taskKcs && scenario.materials')).toBe(false); // ≡ a || (b && c)
    expect(met('!lessonPhase')).toBe(false);
  });

  it('=== / !==：字符串（两种引号）、布尔、null、数字；路径缺失时 === 假、!== 真', () => {
    expect(met("scenario.taskMode === 'productiveFailure'")).toBe(true);
    expect(met('scenario.taskMode === "normal"')).toBe(false);
    expect(met('scenario.taskMode !== "normal"')).toBe(true);
    expect(met('controls.emitCheckpoint === true')).toBe(true);
    expect(met('visualOpportunity.suggested === true')).toBe(false);
    expect(met('visualOpportunity.suggested !== true')).toBe(true);
    expect(met("classroomContext.stage.current === 'intervention'")).toBe(true);
    expect(met('scenario.nothing === 1')).toBe(false);
    expect(met('scenario.nothing !== 1')).toBe(true);
    expect(met('scenario.nothing === null')).toBe(true);
    expect(met('scenario.count === 0')).toBe(true);
  });

  it('显式条件优先于旧版 override / key 判存在（同一个 key 可以承载任意值条件）', () => {
    const items: ConditionalRule[] = [
      { key: 'controls.temporalGap', when: 'controls.temporalGap.isLongGap === true', kind: 'rule', text: '长间隔。' },
      { key: 'scenario.materials', when: 'scenario.materials && controls.emitCheckpoint === true', kind: 'rule', text: '有资料且出题。' },
    ];
    const present = {
      ...input,
      controls: { emitCheckpoint: true, temporalGap: { isLongGap: false, days: 3 } },
    } as unknown as TeachingTurnInput;
    expect(selectApplicableRules(items, present)).toEqual([]);
    const longGap: TeachingTurnInput = {
      ...present,
      controls: { ...present.controls, temporalGap: { isLongGap: true, days: 20 } } as never,
    };
    expect(selectApplicableRules(items, longGap)).toEqual(['长间隔。']);
    const withMaterials: TeachingTurnInput = {
      ...longGap,
      scenario: { ...present.scenario, materials: [{ title: 'a.pdf' }] } as never,
    };
    expect(selectApplicableRules(items, withMaterials)).toEqual(['长间隔。', '有资料且出题。']);
  });
});

describe('selectApplicableRules', () => {
  const rules: ConditionalRule[] = [
    { key: 'scenario.materials', when: null, kind: 'rule', text: '若输入提供 scenario.materials：优先引用。' },
    { key: 'scenario.taskKcs', when: null, kind: 'rule', text: '如果输入提供 scenario.taskKcs：按 KC 组织。' },
    { key: 'controls.temporalGap', when: null, kind: 'rule', text: '若输入提供 controls.temporalGap 且 isLongGap 为 true：先回捞。' },
    { key: 'visualOpportunity.suggested', when: null, kind: 'rule', text: '若输入提供 visualOpportunity.suggested === true：必须输出 visual。' },
  ];
  const base = { messages: [] } as unknown as TeachingTurnInput;

  it('字段缺失 → 不带；存在 → 带', () => {
    expect(selectApplicableRules(rules, base)).toHaveLength(0);
    const withMaterials = { ...base, scenario: { materials: [{ title: '附件.pdf' }] } } as never;
    expect(selectApplicableRules(rules, withMaterials)).toEqual(['若输入提供 scenario.materials：优先引用。']);
  });

  it('空数组/空串不算存在', () => {
    expect(selectApplicableRules(rules, { ...base, scenario: { materials: [] } } as never)).toHaveLength(0);
  });

  it('值条件走 override：temporalGap 在、但 isLongGap=false → 不带', () => {
    const present = { ...base, controls: { temporalGap: { isLongGap: false } } } as never;
    expect(selectApplicableRules(rules, present)).toHaveLength(0);
    const longGap = { ...base, controls: { temporalGap: { isLongGap: true } } } as never;
    expect(selectApplicableRules(rules, longGap)).toHaveLength(1);
  });

  it('boolean 只认 true（visualOpportunity.suggested）', () => {
    expect(selectApplicableRules(rules, { ...base, visualOpportunity: { suggested: false } } as never)).toHaveLength(0);
    expect(selectApplicableRules(rules, { ...base, visualOpportunity: { suggested: true } } as never)).toHaveLength(1);
  });

  // 2026-10-17 回归：规则 74 的抽键是顶层 `behavioralProfile`，而字段**装配在** scenario 下。
  // 缺 override 时 hasPathValue 恒 false → 规则被静默剥离（实测真会话里 14 条只下发 8 条）。
  it('behavioralProfile 走 override：装配位置在 scenario 下也要判定为存在', () => {
    const RULE = '若输入提供 behavioralProfile（行为投影）：按样本量决定是否参考。';
    const withRule: ConditionalRule[] = [{ key: 'behavioralProfile', when: null, kind: 'rule', text: RULE }];
    const inScenario = {
      ...base,
      scenario: { behavioralProfile: { avgUnderstanding: 0.6, frustrationRate: 0.2 } },
    } as never;
    expect(selectApplicableRules(withRule, inScenario)).toEqual([RULE]);
    // 空对象 / 缺失 → 不带（保持「有值才注入」）
    expect(selectApplicableRules(withRule, { ...base, scenario: { behavioralProfile: {} } } as never)).toHaveLength(0);
    expect(selectApplicableRules(withRule, base)).toHaveLength(0);
  });

  it('scenario.taskKcs 存在即下发（装配点回归：teaching-turn-shared 必须把它塞进 scenario）', () => {
    const RULE = '如果输入提供 scenario.taskKcs：按 KC 组织。';
    const withRule: ConditionalRule[] = [{ key: 'scenario.taskKcs', when: null, kind: 'rule', text: RULE }];
    const input = {
      ...base,
      scenario: { taskKcs: [{ kcId: 'KC-1', name: '区分四类考点类型', taxonomy: 'concept' }] },
    } as never;
    expect(selectApplicableRules(withRule, input)).toEqual([RULE]);
    expect(selectApplicableRules(withRule, { ...base, scenario: { taskKcs: [] } } as never)).toHaveLength(0);
  });
});

// ─────────────────────────── 接线（真实编译产物） ───────────────────────────

const INPUT: TeachingTurnInput = {
  messages: [{ role: 'user', content: '老师，我有点乱。' }],
  learner: {} as TeachingTurnInput['learner'],
  scenario: { subject: '数学', topic: '行程问题', taskTitle: '追及题', taskDescription: '看清谁追谁', taskType: 'practice' },
  knowledge: { points: [] },
};

function basePayload() {
  return {
    reply: '好，我们先把关系摆出来。',
    analysis: {
      cognitiveLevel: 'understand',
      levelScore: 2,
      understanding: 0.4,
      confusionPoints: [],
      engagement: 0.6,
      emotionalState: 'neutral',
      loadIndex: 0.4,
      loadBasis: 'semantic',
    },
    knowledge: { currentPoint: '追及', points: [{ name: '追及', status: 'learning', progress: 40 }] },
    pedagogy: { strategies: ['explain'] },
    control: { isCompletionCandidate: false, shouldTriggerPeer: false },
  };
}

interface CapturedPayload {
  conditionalRules: string;
  scenario: Record<string, unknown>;
  studentLinkMaterial?: unknown;
  linkStatus?: unknown;
  supplementStatus?: unknown;
  branchState?: unknown;
  branchDirective?: string;
  [key: string]: unknown;
}

type CapturedSpec = {
  defaultSystemPrompt: string;
  prepareSystemPrompt: NonNullable<typeof teachingTurnPromptSpec.prepareSystemPrompt>;
  buildUserPayload: typeof teachingTurnPromptSpec.buildUserPayload;
  normalizeOutput: typeof teachingTurnPromptSpec.normalizeOutput;
};

async function capture(input: TeachingTurnInput) {
  mockCallPrompt.mockReset();
  let payload!: CapturedPayload;
  let spec!: CapturedSpec;
  mockCallPrompt.mockImplementation(async (capturedSpec: CapturedSpec, payloadInput: TeachingTurnInput) => {
    spec = capturedSpec;
    payload = capturedSpec.buildUserPayload(payloadInput, {} as never) as unknown as CapturedPayload;
    return {
      success: true,
      output: capturedSpec.normalizeOutput(basePayload(), payloadInput),
      runtimeEnvelope: null,
      debug: {},
    };
  });
  await teachingTurnAgentHandler(input);
  return { payload, spec };
}

const PHASE_VIEW = { phase: 'build', label: '建构', segment: 1, segmentCount: 3, emitCheckpoint: false, directive: '讲本段' } as never;
const ARTIFACT = splitConditionalRules(teachingTurnPromptSpec.defaultSystemPrompt);

/** 编译产物里条件命中 fragment 的条款（用于断言注入与否，不锁提示词正文）。 */
function rulesForWhen(fragment: string): ConditionalRule[] {
  const found = ARTIFACT.rules.filter((rule) => {
    const when = String(rule.when ?? '');
    // 2026-12-19：`!scenario.taskMaterial` 也是 `scenario.taskMaterial` 的子串；
    // 正/负条件必须分开取，否则“材料存在”用例会误把缺材料规则当正条款。
    if (!fragment.startsWith('!') && when.startsWith('!')) return false;
    return when.includes(fragment);
  });
  expect(found.length).toBeGreaterThan(0);
  return found;
}

describe('条件规则接线（真实编译产物）', () => {
  // 2026-11-30：空载的自由流回合不再是「零注入」——自由流的完成/收尾条款本身是模式互斥的
  // （!lessonPhase），它们从常驻 system 挪到了按模式注入；按字段注入的条款仍然一条都不带。
  it('空载回合（没有 lessonPhase、没有任何条件字段）→ 只注入 !lessonPhase 的自由流完成/收尾条款', async () => {
    const { payload } = await capture(INPUT);
    const lines: string[] = payload.conditionalRules.split('\n').slice(1);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every((line) => line.startsWith('- '))).toBe(true);
    for (const rule of ARTIFACT.rules.filter((item) => item.when === '!lessonPhase')) {
      expect(payload.conditionalRules).toContain(rule.text);
    }
    // 按字段注入的条款一条都不在
    for (const whenToken of ['scenario.memoryWarmup', 'controls.checkpointVerdict', 'pathBackgroundContext.schoolAnchor']) {
      for (const rule of rulesForWhen(whenToken)) {
        expect(payload.conditionalRules).not.toContain(rule.text);
      }
    }
  });

  // 2026-11-26 职责归位 + 视觉节点拆分：教师回合在 visualOpportunity 回合仅注入 visualIntent 条件规则，
  // 绘图语法（FIGURE_KIND_GUIDE / cartesian-plot）留在 teaching-board-design / teaching-visual 节点。
  it('visualOpportunity 回合仅注入 visualIntent 规则，不混入图型指南表', async () => {
    const without = await capture(INPUT);
    expect(String(without.payload.conditionalRules || '')).not.toContain('visualOpportunity.suggested === true');

    const withOpportunity = await capture({
      ...INPUT,
      visualOpportunity: { suggested: true, reason: 'structure-content', instruction: '本轮需要一张对照图。' },
    } as never);
    expect(withOpportunity.payload.conditionalRules).toContain('visualOpportunity.suggested === true');
    expect(withOpportunity.payload.conditionalRules).toContain('visualIntent');
    expect(withOpportunity.payload.conditionalRules).not.toContain('cartesian-plot');
    expect(withOpportunity.spec.defaultSystemPrompt).not.toContain('cartesian-plot');
  });

  it('输入提供 scenario.materials → 只注入对应那条（在稳定前缀之后、逐回合键之前）', async () => {
    const { payload } = await capture({
      ...INPUT,
      scenario: { ...INPUT.scenario, materials: [{ title: '水循环.pdf' }] },
    } as never);
    expect(payload.conditionalRules).toContain('【本轮适用规则】');
    expect(payload.conditionalRules).toContain('scenario.materials');
    expect(payload.conditionalRules).not.toContain('scenario.behavioralProfile');
    // 2026-09-25 载荷缓存重排后（PAYLOAD_STABLE_PREFIX 默认序）：条件规则是低频键，
    // 提到稳定前缀（scenario/promptDirectives/learner）之后、逐回合必变键（controls 起）之前——
    // 它变化时只牺牲其后本来就无法命中的动态字节
    const keys = Object.keys(payload);
    expect(keys.indexOf('conditionalRules')).toBeGreaterThan(keys.indexOf('learner'));
    expect(keys.indexOf('conditionalRules')).toBeLessThan(keys.indexOf('controls'));
  });

  it('spec.prepareSystemPrompt 把条件规则从 system 里剥掉（system 稳定 → 可缓存）', async () => {
    const { spec } = await capture(INPUT);
    const original: string = spec.defaultSystemPrompt;
    const stripped: string = await spec.prepareSystemPrompt(original, INPUT, {} as never);

    expect(original).toContain('〔when:'); // 编译产物里本来有条件条款标记
    // 剥离后**不再有条件条款行**（执行规则 + 边界约束两段），也不留标记
    expect(stripped).not.toMatch(/^\d+\.\s*(若输入提供|如果输入提供|若 classroomEventContext)/m);
    expect(stripped).not.toMatch(/^- (若输入提供|〔when:)/m);
    expect(stripped).not.toContain('〔when:');
    expect(stripped.length).toBeLessThan(original.length);
    expect(stripped).toContain('## 执行规则');
    expect(stripped).toContain('## 输出字段');
    expect(stripped).toContain('## 边界约束');
    // 剥掉的量 ≈ 条件条款总量（黄金海拔瘦身后约 4k+ 字）
    expect(original.length - stripped.length).toBeGreaterThan(3000);
  });

  it('scenario.taskMaterial 缺失时，缺材料如实提示+方案调整规则进入本轮载荷', async () => {
    const { payload } = await capture({
      ...INPUT,
      scenario: { ...INPUT.scenario, taskMaterial: undefined },
    } as never);
    const missingRules = ARTIFACT.rules.filter((rule) => rule.when === '!scenario.taskMaterial');
    expect(missingRules.length).toBeGreaterThan(0);
    for (const rule of missingRules) {
      expect(payload.conditionalRules).toContain(rule.text);
    }
  });

  it('scenario.taskMaterial 存在时，材料本体规则进入本轮载荷（键位与装配一致）', async () => {
    // 2026-11-19 审计：规则从 `task.material` 改为 `scenario.taskMaterial`，装配点同步到
    // buildTeachingTurnInput；若两边再漂移，规则会被静默剥离（模型看不到材料）。
    const { payload } = await capture({
      ...INPUT,
      scenario: { ...INPUT.scenario, taskMaterial: '1. She has already finished.\n2. I visited yesterday.' },
    } as never);
    expect(payload.conditionalRules).toContain('scenario.taskMaterial');
    for (const rule of rulesForWhen('scenario.taskMaterial')) {
      expect(payload.conditionalRules).toContain(rule.text);
    }
  });

  it('scenario.studentLinkMaterial / linkStatus 存在时，链接规则进入载荷且键落尾部', async () => {
    // 2026-11-23 学生贴链接通道：预抓成果与失败降级都是逐回合变化键，必须与 auxiliary 同纪律
    // 提取到载荷尾部（留在 scenario 会打断首键 KV 前缀缓存）。
    const { payload } = await capture({
      ...INPUT,
      scenario: {
        ...INPUT.scenario,
        studentLinkMaterial: { url: 'https://learn.microsoft.com/sql/t-sql', title: 'T-SQL 官方文档', excerpt: 'STRING_AGG 用法……' },
      },
    } as never);
    expect(payload.studentLinkMaterial).toEqual({
      url: 'https://learn.microsoft.com/sql/t-sql',
      title: 'T-SQL 官方文档',
      excerpt: 'STRING_AGG 用法……',
    });
    expect((payload.scenario as Record<string, unknown>).studentLinkMaterial).toBeUndefined();
    expect(payload.conditionalRules).toContain('scenario.studentLinkMaterial');

    const failed = await capture({
      ...INPUT,
      scenario: {
        ...INPUT.scenario,
        linkStatus: { status: 'login-required', url: 'https://mp.weixin.qq.com/s/abc' },
      },
    } as never);
    expect(failed.payload.linkStatus).toEqual({ status: 'login-required', url: 'https://mp.weixin.qq.com/s/abc' });
    expect((failed.payload.scenario as Record<string, unknown>).linkStatus).toBeUndefined();
    expect(failed.payload.conditionalRules).toContain('scenario.linkStatus');
  });

  it('scenario.supplementStatus 存在时，诚实回执规则进入载荷且键落尾部（不进 scenario 稳定体）', async () => {
    // 2026-11-22 切口 C：补充槽诚实回执——pending=在途承接、expired=坦白没查到。
    // 键是逐回合变化项，必须与 supplementaryMaterial 同纪律提取到载荷尾部，
    // 否则会打断 scenario 首键的 KV 前缀缓存。
    const { payload } = await capture({
      ...INPUT,
      scenario: {
        ...INPUT.scenario,
        supplementStatus: { status: 'expired', topic: 'CPA 各科分值构成' },
      },
    } as never);
    // 回执键落在载荷顶层（尾部），scenario 稳定体内不再携带
    expect(payload.supplementStatus).toEqual({ status: 'expired', topic: 'CPA 各科分值构成' });
    expect((payload.scenario as Record<string, unknown>).supplementStatus).toBeUndefined();
    // 真实编译产物里的条件规则随输入注入（过期→必须诚实交代，不再复诺）
    expect(payload.conditionalRules).toContain('scenario.supplementStatus');
    expect(payload.conditionalRules).toContain('不得再次承诺');
  });

  it('scenario.lessonContract 存在时，契约/支线规则进入本轮载荷', async () => {
    // 2026-11-19 全面改造：契约与支线规则的条件键必须与 buildTeachingTurnInput 的装配一致，
    // 否则规则整段被剥离，自由需求又会回到“全靠模型自觉”。
    const { payload } = await capture({
      ...INPUT,
      scenario: {
        ...INPUT.scenario,
        lessonContract: {
          version: 1,
          coreKcs: [{ kcId: 'kc-1', name: '识别工具返回' }],
          minIndependentEvidence: 1,
          minTurns: 3,
          timeBudgetMin: 30,
          branchBudgets: { examplePerKc: 1, deeperTurns: 3, prerequisitePatches: 1, offTopicInClassTurns: 1 },
        },
        branchState: {
          active: 'deeper', turnsUsed: 1, budget: 3, lastNeed: 'deeper',
          exampleUsedByKc: {}, deeperUsed: 1, patchesUsed: 0, offTopicTurns: 0,
          parkingLot: [], directive: '深挖支线进行中',
        },
        branchDirective: '深挖支线进行中，剩余 2 轮',
      },
    } as never);
    expect(payload.conditionalRules).toContain('scenario.lessonContract');
    expect(payload.conditionalRules).toContain('最低必须完成');
    expect(payload.conditionalRules).toContain('off_topic');
    expect(payload.branchState).toMatchObject({ active: 'deeper' });
    expect(payload.branchDirective).toContain('剩余 2 轮');
  });

  // ───────────── 2026-11-30：显式条件 × 真实编译产物 ─────────────

  it('yaml 里每个条件条款都进了条件池（改了 yaml 忘了重编译会在这里现形），且条件语法与 scope 全部合法', () => {
    const core = yaml.load(
      fs.readFileSync(path.resolve(process.cwd(), '..', 'prompts', 'core', 'teaching-turn.yaml'), 'utf8'),
    ) as { rules?: Array<string | { when: string; scope?: string; text: string }>; constraints?: Array<string | { when: string; scope?: string; text: string }> };
    const entries = [...(core.rules ?? []), ...(core.constraints ?? [])];
    const marked = entries.filter((item) =>
      typeof item === 'string' ? /^〔when:.*〕/.test(item) : typeof item?.when === 'string',
    );
    expect(marked).toHaveLength(ARTIFACT.rules.length);
    // 所有条件条款均使用结构化对象且显式声明 scope（session | turn）
    for (const item of marked) {
      expect(typeof item).toBe('object');
      expect(['session', 'turn']).toContain((item as { scope?: string }).scope);
    }
    // 条件池里的条目全部来自显式标记——没有靠「开头猜」兜底的漏网条目
    expect(ARTIFACT.rules.filter((rule) => rule.when === null)).toHaveLength(0);
    for (const rule of ARTIFACT.rules) {
      expect({ when: rule.when, valid: isConditionMet(rule.when as string, INPUT) !== null }).toEqual({ when: rule.when, valid: true });
      expect(['session', 'turn']).toContain(rule.scope);
    }
  });

  it('模式互斥：阶段协议课不再携带自由流的完成/收尾条款，自由流课也不带阶段协议条款；system 两种模式完全相同', async () => {
    const free = await capture(INPUT);
    const phaseInput = { ...INPUT, lessonPhase: PHASE_VIEW } as never;
    const phase = await capture(phaseInput);

    const freeFlowItems = ARTIFACT.rules.filter((rule) => rule.when === '!lessonPhase');
    expect(freeFlowItems.length).toBeGreaterThanOrEqual(7); // 完成判定 ×5 + 材料表格（规则）+ 主动提议收尾（约束）
    expect(freeFlowItems.map((rule) => rule.kind)).toContain('constraint');
    for (const rule of freeFlowItems) {
      expect({
        text: rule.text.slice(0, 24),
        inFreeFlow: String(free.payload.conditionalRules).includes(rule.text),
        inPhaseLesson: String(phase.payload.conditionalRules).includes(rule.text),
      }).toEqual({ text: rule.text.slice(0, 24), inFreeFlow: true, inPhaseLesson: false });
    }

    const phaseItems = ARTIFACT.rules.filter((rule) => rule.when === 'lessonPhase');
    expect(phaseItems.length).toBe(2); // 阶段协议总则（规则）+ 阶段协议下的收尾口径（约束）
    for (const rule of phaseItems) {
      expect(String(phase.payload.conditionalRules)).toContain(rule.text);
      expect(String(free.payload.conditionalRules)).not.toContain(rule.text);
    }

    // system 两种模式完全相同：条件条款不进 system → 前缀缓存不受课堂模式影响
    const stableFree: string = await free.spec.prepareSystemPrompt(free.spec.defaultSystemPrompt, INPUT, {} as never);
    const stablePhase: string = await phase.spec.prepareSystemPrompt(phase.spec.defaultSystemPrompt, phaseInput, {} as never);
    expect(stablePhase).toBe(stableFree);
    // system 里不留任何条件标记（含 !lessonPhase / lessonPhase / 出题契约等）
    expect(stableFree).not.toContain('〔when:');
  });

  it('边界约束里的条件条款：作答裁决回合才注入，且带【边界约束】来源标记', async () => {
    const verdict = await capture({
      ...INPUT,
      controls: { mode: 'tutor', emitCheckpoint: false, checkpointVerdict: { passed: false, detail: '缺少要点：再做/手动' } },
    } as never);
    expect(verdict.payload.conditionalRules).toContain('controls.checkpointVerdict');

    const idle = await capture(INPUT);
    expect(idle.payload.conditionalRules).not.toContain('controls.checkpointVerdict');
  });

  it('出题契约拆分：时机权威 / 迁移 / 禁写选项 / 作废 常驻 system；出题内容与答案键只在 emitCheckpoint 回合注入', async () => {
    const emitRules = rulesForWhen('controls.emitCheckpoint === true');
    const emit = await capture({ ...INPUT, controls: { mode: 'tutor', emitCheckpoint: true } } as never);
    for (const rule of emitRules) expect(emit.payload.conditionalRules).toContain(rule.text);

    const idle = await capture({ ...INPUT, controls: { mode: 'tutor', emitCheckpoint: false } } as never);
    for (const rule of emitRules) expect(idle.payload.conditionalRules).not.toContain(rule.text);

    const stablePrompt: string = await idle.spec.prepareSystemPrompt(idle.spec.defaultSystemPrompt, INPUT, {} as never);
    expect(stablePrompt).not.toContain('〔when:');
  });

  it('原先漏网的标题式条件规则（课内温故 / 学校体系锚 / PF / 迁移就绪度 / 复习题框架）不再每回合常驻，字段在时照常注入', async () => {
    const idle = await capture(INPUT);
    const stablePrompt: string = await idle.spec.prepareSystemPrompt(idle.spec.defaultSystemPrompt, INPUT, {} as never);
    const leaked = [
      'scenario.memoryWarmup',
      'pathBackgroundContext.schoolAnchor',
      "scenario.taskMode === 'productiveFailure'",
      'learner.backgroundKnowledge.transferSignals',
    ];
    for (const whenToken of leaked) {
      for (const rule of rulesForWhen(whenToken)) {
        expect(stablePrompt).not.toContain(rule.text);
        expect(idle.payload.conditionalRules).not.toContain(rule.text);
      }
    }

    const warm = await capture({
      ...INPUT,
      scenario: { ...INPUT.scenario, memoryWarmup: { items: [{ conceptKey: '一元一次方程', load: 1 }] } },
    } as never);
    for (const rule of rulesForWhen('scenario.memoryWarmup')) {
      expect(warm.payload.conditionalRules).toContain(rule.text);
    }

    const anchored = await capture({
      ...INPUT,
      scenario: { ...INPUT.scenario, pathBackgroundContext: { schoolAnchor: { background: '人教版，期末闭卷', baselineEvidence: null } } },
    } as never);
    for (const rule of rulesForWhen('pathBackgroundContext.schoolAnchor')) {
      expect(anchored.payload.conditionalRules).toContain(rule.text);
    }
    // 学校锚是空壳（背景句 / 现状证据都没有）→ 不注入
    const emptyAnchor = await capture({
      ...INPUT,
      scenario: { ...INPUT.scenario, pathBackgroundContext: { schoolAnchor: { background: null, baselineEvidence: null } } },
    } as never);
    for (const rule of rulesForWhen('pathBackgroundContext.schoolAnchor')) {
      expect(emptyAnchor.payload.conditionalRules).not.toContain(rule.text);
    }

    const productiveFailure = await capture({ ...INPUT, scenario: { ...INPUT.scenario, taskMode: 'productiveFailure' } } as never);
    for (const rule of rulesForWhen("scenario.taskMode === 'productiveFailure'")) {
      expect(productiveFailure.payload.conditionalRules).toContain(rule.text);
    }

    const signals = await capture({
      ...INPUT,
      learner: { backgroundKnowledge: { transferSignals: [{ label: '等量关系', readiness: 'high', confidence: 0.8 }] } } as never,
    });
    for (const rule of rulesForWhen('learner.backgroundKnowledge.transferSignals')) {
      expect(signals.payload.conditionalRules).toContain(rule.text);
    }
  });

  it('数据表不得用 matrix 冒充只在出图时机注入；「材料表格写正文」自由流才带（阶段协议课板书已画好）', async () => {
    /* 2026-12-06：出图规则三段合成一条，matrix 禁令的措辞随之改为「matrix 只表达对账判定」。
       断言语义不变：只在 visualOpportunity 存在时下发。 */
    const opportunity = { suggested: true, reason: 'structure-content', instruction: '本轮需要一张对照图。' } as never;
    const free = await capture({ ...INPUT, visualOpportunity: opportunity } as never);
    expect(free.payload.conditionalRules).toContain('matrix 只表达对账判定');
    expect(free.payload.conditionalRules).toContain('「材料表格写正文」');

    const noVisual = await capture(INPUT);
    expect(noVisual.payload.conditionalRules).not.toContain('matrix 只表达对账判定');

    const phase = await capture({ ...INPUT, visualOpportunity: opportunity, lessonPhase: PHASE_VIEW } as never);
    expect(phase.payload.conditionalRules).toContain('matrix 只表达对账判定');
    expect(phase.payload.conditionalRules).not.toContain('「材料表格写正文」');
  });

  it('已冻结字段 learnerPrediction / learnerInsights 归入会话稳定规则前缀', () => {
    expect(isTeachingTurnSessionStableRulePath('scenario.learnerPrediction')).toBe(true);
    expect(isTeachingTurnSessionStableRulePath('scenario.learnerInsights')).toBe(true);
    expect(isTeachingTurnSessionStableRulePath('controls.checkpointVerdict')).toBe(false);
  });

  it('执行规则段尾部的 ### 典型示范 完整保留在常驻提示词中，不被最后一条条件规则吞并', () => {
    const withExamples = [
      '## 身份',
      '你是老师。',
      '',
      '## 执行规则',
      '',
      '1. 常驻规则。',
      '2. 〔when:scenario.materials〕若输入提供资料：引用资料。',
      '',
      '### 典型示范',
      '',
      '#### 示范 1',
      '',
      '学生：不懂。\n老师：先看第一步。',
      '',
      '## 输出字段',
      '- reply',
    ].join('\n');
    const { stable, rules } = splitConditionalRules(withExamples);
    expect(rules).toHaveLength(1);
    expect(rules[0].text).toBe('若输入提供资料：引用资料。');
    expect(stable).toContain('### 典型示范');
    expect(stable).toContain('#### 示范 1');
    expect(stable).toContain('老师：先看第一步。');
  });
});
