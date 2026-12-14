/**
 * `parsePathCognitiveDesign` 的载荷保真（审计 P1 §2.3a；2026-12-05 僵尸字段清理后改口径）。
 *
 * 它产出的对象会被**整份**当作 `cognitiveCore` 交给 path-task-design。读回入口是白名单：
 * 白名单漏字段，落库的 prerequisiteTree / domainAnchors / topology 就会在 stage-enrichment
 * 与 replan 侧凭空消失。
 * `loadProfile`（loadTarget / zpdDistance 的载体）已于 2026-12-05 退役：即使存量模板里还带着，
 * 读回时也不再生效——不再下发、不再驱动任务层的概念配额。
 */
import { parsePathCognitiveDesign } from '../learning.helpers';

describe('parsePathCognitiveDesign', () => {
  it('保留 prerequisiteTree（path-task-design / kc-mapping / reviewer 的输入）', () => {
    const raw = JSON.stringify({
      cognitiveDesign: {
        cognitiveDomain: '汇报表达',
        coreConcepts: [{ id: 'concept-1', name: '结论先行', role: 'hub' }],
        prerequisiteTree: { rootConcept: '汇报表达', unknownConcepts: [{ concept: '问题结构' }] },
      },
    });

    const design = parsePathCognitiveDesign(raw);
    expect(design?.cognitiveDomain).toBe('汇报表达');
    expect(design?.coreConcepts).toHaveLength(1);
    const withTree = design as unknown as {
      prerequisiteTree?: { unknownConcepts?: Array<{ concept?: string }> };
    };
    expect(withTree.prerequisiteTree?.unknownConcepts?.[0]?.concept).toBe('问题结构');
  });

  it('存量模板里的 loadProfile 读回时被丢弃（字段已退役，不再下发任务层）', () => {
    const design = parsePathCognitiveDesign(JSON.stringify({
      cognitiveDesign: {
        cognitiveDomain: '汇报表达',
        coreConcepts: [{ id: 'concept-1', name: '结论先行', role: 'hub' }],
        loadProfile: {
          stageLoadDistribution: [{ stageNumber: 1, loadTarget: 'low', zpdDistance: 'close' }],
        },
      },
    }));
    expect(design?.cognitiveDomain).toBe('汇报表达');
    expect(Object.prototype.hasOwnProperty.call(design, 'loadProfile')).toBe(false);
  });

  it('缺可选键时不凭空造键（下游按"未提供"处理）', () => {
    const design = parsePathCognitiveDesign(JSON.stringify({
      cognitiveCore: { cognitiveDomain: 'x', coreConcepts: [{ name: 'A' }] },
    }));
    expect(design).not.toBeNull();
    expect(Object.prototype.hasOwnProperty.call(design, 'loadProfile')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(design, 'prerequisiteTree')).toBe(false);
  });

  it('认知核心为空 / JSON 非法 / 空串 → null（不抛错）', () => {
    expect(parsePathCognitiveDesign(null)).toBeNull();
    expect(parsePathCognitiveDesign('')).toBeNull();
    expect(parsePathCognitiveDesign('not json')).toBeNull();
    expect(parsePathCognitiveDesign(JSON.stringify({ cognitiveCore: {} }))).toBeNull();
  });

  it('coreConcepts 归一仍生效（id 缺省补 concept-N、role 归一、空名丢弃）', () => {
    const design = parsePathCognitiveDesign(JSON.stringify({
      cognitiveCore: {
        cognitiveDomain: 'd',
        coreConcepts: [{ name: 'A', role: 'hub' }, { name: 'B' }, { name: '   ' }],
      },
    }));
    expect(design?.coreConcepts?.map((c) => ({ id: c.id, role: c.role }))).toEqual([
      { id: 'concept-1', role: 'hub' },
      { id: 'concept-2', role: 'supporting' },
    ]);
  });

  it('保留 domainAnchors 与 topology（stage-enrichment/replan 读回依赖）', () => {
    // 2026-11-19 端到端审计：生成侧写入了锚与拓扑，但本读回入口白名单漏字段，
    // 导致 path-task-design 的「按拓扑定形态」「用学科基准锚当材料」拿不到输入。
    const design = parsePathCognitiveDesign(JSON.stringify({
      cognitiveCore: {
        cognitiveDomain: 'Agent 原理',
        coreConcepts: [{ id: 'concept-1', name: 'ReAct 循环', role: 'hub' }],
        topology: 'builder',
        domainAnchors: {
          canonicalModels: ['ReAct 循环'],
          canonicalArtifacts: ['执行轨迹 Trace'],
          commonMisconceptions: ['把 Agent 等同于会聊天的 LLM'],
        },
      },
    }));
    expect((design as any)?.topology).toBe('builder');
    expect((design as any)?.domainAnchors?.canonicalArtifacts).toEqual(['执行轨迹 Trace']);
  });
});
