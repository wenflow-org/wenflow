/**
 * path-task-design 的 〔when:…〕条件条款接线验证（2026-12-07）。
 *
 * 这层做三件事：
 * 1) 条件写错不会报错、只会让条款**永远不注入**（静默丢失硬约束）。所以逐条核对：
 *    条件里的顶层路径必须真的是 core inputs 声明过的输入名（拼错/改名会在这里现形）。
 * 2) 满载输入（每个可选输入都有值）时，所有条件条款都必须成立——少一条就是条件写反/写死。
 * 3) 空载输入（首阶段：没有前一阶段、没有资料、没有 repairHints）时，只有「真实动作前置」
 *    这类以 pathStageMap 为条件的条款成立；其它必须全部不注入，避免把前序阶段专属规则塞给首阶段。
 */
import { loadPromptFile } from '../../../composers/prompt-files/loader';
import { loadCoreFile } from '../../../services/prompt-lab/core-file-loader';
import { selectApplicableItems, splitConditionalRules, partitionConditionalItems } from '../../../services/prompt-lab/conditional-rules';

const SYSTEM_PROMPT = loadPromptFile('skill:path-task-design')?.systemPrompt || '';
const SPLIT = splitConditionalRules(SYSTEM_PROMPT);
/** 服务端派生信号：不在 core inputs 里，由 buildUserPayload 按 milestone 确定性注入。 */
const SERVER_INJECTED = new Set(['hasStageChecklist']);

const BARE_INPUT = {
  milestone: { title: 'M1', goal: 'g', coreConcept: 'concept-1' },
  cognitiveCore: { coreConcepts: [] },
};

const FULL_INPUT = {
  milestone: { title: 'M2', goal: 'g', coreConcept: 'concept-2' },
  previousMilestone: { title: 'M1', coreConcept: 'concept-1', tasks: [{ title: 't' }] },
  cognitiveCore: { coreConcepts: [] },
  normalizedInput: {
    planningHints: {},
    confirmedProposal: { firstDeliverable: 'd' },
    topicScope: { title: '行为经济学专题', audience: '产品与用研', exclude: ['股票实操'] },
  },
  pathTopology: 'exploratory',
  materials: [{ title: '指南', sections: [], keyPoints: [] }],
  repairHints: { replanRatio: 0.8 },
  supplementRequest: { needed: 1, existing: [] },
  schoolAnchor: { textbook: '人教版' },
  pathStageMap: { stageCount: 3, currentStageNumber: 2, stages: [] },
  allPreviousStageTasks: [{ stageNumber: 1, tasks: ['t'] }],
  previousStageOutcome: { source: 'classroom', previousStageNumber: 1 },
  firstDeliverable: 'd',
  successCriteria: { observableResult: 'r' },
  // 服务端派生信号（buildUserPayload 注入）：本用例按「有单元清单」满载
  hasStageChecklist: true,
};

describe('path-task-design 条件条款 ↔ 输入声明对账', () => {
  it('编译产物里确实切出了条件条款，且常驻段不再带标记', () => {
    expect(SPLIT.rules.length).toBeGreaterThan(0);
    expect(SPLIT.stable).not.toContain('〔when:');
  });

  it('每条条件的顶层路径都是 core inputs 声明过的输入名（拼错/改名会现形）', () => {
    const core = loadCoreFile('path-task-design')?.core;
    expect(core).toBeDefined();
    const declared = new Set((core?.inputs ?? []).map((input) => input.name));
    // 去掉字符串字面量（'exploratory' 这类不是路径），再取路径首段
    const topLevelOf = (when: string): string[] =>
      Array.from(when.replace(/'[^']*'|"[^"]*"/g, ' ').matchAll(/[A-Za-z_][\w]*(?:\.[\w]+)*/g))
        .map((match) => match[0].split('.')[0])
        .filter((name) => !['true', 'false', 'null'].includes(name));

    const unknown = SPLIT.rules.flatMap((rule) =>
      topLevelOf(rule.when ?? '').filter((name) => !declared.has(name) && !SERVER_INJECTED.has(name)),
    );
    expect(unknown).toEqual([]);
  });

  it('满载输入：所有条件条款都注入（少一条就是条件写反）', () => {
    const injected = selectApplicableItems(SPLIT.rules, FULL_INPUT);
    expect(injected.map((rule) => rule.when).sort()).toEqual(
      SPLIT.rules.map((rule) => rule.when).sort(),
    );
  });

  it('空载首阶段：前序阶段/资料/修复提示专属条款一条都不注入', () => {
    const injectedWhen = selectApplicableItems(SPLIT.rules, BARE_INPUT).map((rule) => rule.when ?? '');
    expect(injectedWhen).toEqual([]);
  });

  it('只给 pathStageMap（首阶段地图）时只注入按舞台地图触发的条款', () => {
    const injectedWhen = selectApplicableItems(SPLIT.rules, {
      ...BARE_INPUT,
      pathStageMap: { stageCount: 1, currentStageNumber: 1, stages: [] },
    }).map((rule) => rule.when ?? '');
    expect(injectedWhen).toEqual(['pathStageMap']);
  });

  it('exploratory 拓扑命中「起步段末课」条款', () => {
    const injectedWhen = selectApplicableItems(SPLIT.rules, {
      ...BARE_INPUT,
      pathTopology: 'exploratory',
    }).map((rule) => rule.when ?? '');
    expect(injectedWhen).toEqual(["pathTopology === 'exploratory'"]);
  });

  it('所有结构化条件条款均显式声明 scope（path | turn）并按 scope 分桶', () => {
    expect(SPLIT.rules.length).toBe(11);
    for (const rule of SPLIT.rules) {
      expect(['path', 'turn']).toContain(rule.scope);
    }
    const { stable, dynamic } = partitionConditionalItems(SPLIT.rules, () => false);
    expect(stable.every((r) => r.scope === 'path')).toBe(true);
    expect(dynamic.every((r) => r.scope === 'turn')).toBe(true);
    expect(stable.length).toBe(6);
    expect(dynamic.length).toBe(5);
  });
});