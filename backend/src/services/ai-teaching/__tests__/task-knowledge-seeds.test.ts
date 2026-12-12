/**
 * 本课知识范围（L3 断点修复 · 2026-09-23）
 *
 * 修复前：`buildTaskKnowledgeSeeds` 是恒返回 `[]` 的空桩，而 `subtasks.learningObjectives` 全库为空
 * （实测 2037/2037），两者叠加使 `primaryConcepts` 恒为 `[]`；`prerequisiteConcepts` 又按
 * `primaryConcepts` 过滤 → **结构性永远为空**。整条"图 → 上游闭包 → 教学上下文"的链在这里断掉。
 *
 * 修复后：种子取自 `kcAnnotation.taskKcLinks`（path-kc-mapping 产出，含契约漂移归一），
 * 取不到时回落任务自身的 canonical 概念；前置筛选改为按 `source` 区分真上游与回落口径。
 */
import { buildTaskKnowledgeSeeds, pickPrerequisiteConcepts } from '../TeachingContextBuilder';

const pathWithKcs = {
  aiPromptTemplate: JSON.stringify({
    kcAnnotation: {
      taskKcLinks: [{ taskTitle: '圈出内层函数', linkedKCs: ['kc-1a', 'kc-1b'] }],
      kcGraph: {
        nodes: [
          { kcId: 'kc-1a', name: '识别复合结构', taxonomy: 'conceptual' },
          { kcId: 'kc-1b', name: '验证导数配对', taxonomy: 'procedural' },
        ],
      },
    },
  }),
};

const resolved = { id: null, name: '被积函数中的复合结构', description: null };

describe('buildTaskKnowledgeSeeds（本课知识组件种子）', () => {
  it('从 taskKcLinks 取到 KC 名（不再返回空数组）', () => {
    const seeds = buildTaskKnowledgeSeeds({ task: { title: '圈出内层函数' }, path: pathWithKcs, resolvedConcept: resolved });
    expect(seeds.map((s) => s.name)).toEqual(['识别复合结构', '验证导数配对']);
    expect(seeds.every((s) => s.status === 'pending' && s.progress === 0)).toBe(true);
  });

  it('标题收口不一致（issue #179）：annotation 存原始标题、DB 存 sanitize 后标题 → 仍能对上', () => {
    // path-kc-mapping 拿到 path-task-design 的原始标题；subtasks 落库前 sanitizeUserFacingText 把「回捞」→「回顾」，
    // teaching 侧拿 DB 标题回来查。两侧必须共用同一收口，否则这条链必断（KC 粒度静默丢空）。
    const rawTitlePath = {
      aiPromptTemplate: JSON.stringify({
        kcAnnotation: {
          taskKcLinks: [{ taskTitle: '回捞学科全景框架并校准理论映射', linkedKCs: ['kc-1a'] }],
          kcGraph: { nodes: [{ kcId: 'kc-1a', name: '学科全景框架', taxonomy: 'conceptual' }] },
        },
      }),
    };
    const seeds = buildTaskKnowledgeSeeds({
      task: { title: '回顾学科全景框架并校准理论映射' }, // subtasks 表里的落库值
      path: rawTitlePath,
      resolvedConcept: resolved,
    });
    expect(seeds.map((s) => s.name)).toEqual(['学科全景框架']);
  });

  it('同题不同任务（issue #179）：稳定键 taskId 各归其主，不共享第一条链接', () => {
    // 同一标题的不同任务在 kcAnnotation 里各有一条链接（渐进设计逐阶段产出后并集）。
    // 连接键必须用写侧绑定的 subtasks.id，否则读侧 find 取首条 → 后一条任务挂到前一条的 KC。
    const sameTitlePath = {
      aiPromptTemplate: JSON.stringify({
        kcAnnotation: {
          taskKcLinks: [
            { taskTitle: '复述清单', linkedKCs: ['kc-a'], taskId: 'st_1' },
            { taskTitle: '复述清单', linkedKCs: ['kc-b'], taskId: 'st_2' },
          ],
          kcGraph: { nodes: [
            { kcId: 'kc-a', name: 'A 能力' },
            { kcId: 'kc-b', name: 'B 能力' },
          ] },
        },
      }),
    };
    const first = buildTaskKnowledgeSeeds({ task: { id: 'st_1', title: '复述清单' }, path: sameTitlePath, resolvedConcept: resolved });
    const second = buildTaskKnowledgeSeeds({ task: { id: 'st_2', title: '复述清单' }, path: sameTitlePath, resolvedConcept: resolved });
    expect(first.map((s) => s.name)).toEqual(['A 能力']);
    expect(second.map((s) => s.name)).toEqual(['B 能力']);
  });

  it('旧标注无 taskId（issue #179）：同题多条取并集，不再静默只取首条', () => {
    const legacyPath = {
      aiPromptTemplate: JSON.stringify({
        kcAnnotation: {
          taskKcLinks: [
            { taskTitle: '复述清单', linkedKCs: ['kc-a'] },
            { taskTitle: '复述清单', linkedKCs: ['kc-b'] },
          ],
          kcGraph: { nodes: [
            { kcId: 'kc-a', name: 'A 能力' },
            { kcId: 'kc-b', name: 'B 能力' },
          ] },
        },
      }),
    };
    const seeds = buildTaskKnowledgeSeeds({ task: { id: 'st_1', title: '复述清单' }, path: legacyPath, resolvedConcept: resolved });
    expect(seeds.map((s) => s.name)).toEqual(['A 能力', 'B 能力']);
  });

  it('契约漂移：linkedKCs 缺失时认 kcIds / linkedKcIds / kcs', () => {
    const mk = (key: string) => ({
      aiPromptTemplate: JSON.stringify({
        kcAnnotation: {
          taskKcLinks: [{ taskTitle: 'T', [key]: ['kc-9'] }],
          kcGraph: { nodes: [{ kcId: 'kc-9', name: '漂移字段KC' }] },
        },
      }),
    });
    for (const key of ['kcIds', 'linkedKcIds', 'kcs']) {
      const seeds = buildTaskKnowledgeSeeds({ task: { title: 'T' }, path: mk(key), resolvedConcept: resolved });
      expect(seeds.map((s) => s.name)).toEqual(['漂移字段KC']);
    }
  });

  it('任务标题对不上 / 无 kcAnnotation → 回落任务自身的 canonical 概念', () => {
    const noAnn = { aiPromptTemplate: JSON.stringify({}) };
    expect(buildTaskKnowledgeSeeds({ task: { title: '圈出内层函数' }, path: noAnn, resolvedConcept: resolved }).map((s) => s.name))
      .toEqual(['被积函数中的复合结构']);
    // 标题不匹配
    expect(buildTaskKnowledgeSeeds({ task: { title: '别的任务' }, path: pathWithKcs, resolvedConcept: resolved }).map((s) => s.name))
      .toEqual(['被积函数中的复合结构']);
  });

  it('综合课挂满 >3 个 KC 且存在同课内部前置边时，自动聚焦到汇点主测 KC', () => {
    const synthesisPath = {
      aiPromptTemplate: JSON.stringify({
        kcAnnotation: {
          taskKcLinks: [{
            taskId: 'st_syn',
            taskTitle: '把三个问题合成一张坐标系，再把三派放进去',
            linkedKCs: ['kc-1e', 'kc-1a', 'kc-1b', 'kc-1c', 'kc-1d'],
          }],
          kcGraph: {
            nodes: [
              { kcId: 'kc-1a', name: '凯恩斯与货币主义干预共识', taxonomy: 'conceptual' },
              { kcId: 'kc-1b', name: '凯恩斯降息的投资传导', taxonomy: 'conceptual' },
              { kcId: 'kc-1c', name: '货币主义货币数量传导', taxonomy: 'conceptual' },
              { kcId: 'kc-1d', name: '奥地利学派利率扭曲资本结构', taxonomy: 'conceptual' },
              { kcId: 'kc-1e', name: '政策新闻三派立场坐标系定位', taxonomy: 'conceptual' },
            ],
            edges: [
              { from: 'kc-1a', to: 'kc-1e', type: 'prerequisite' },
              { from: 'kc-1b', to: 'kc-1e', type: 'prerequisite' },
              { from: 'kc-1c', to: 'kc-1e', type: 'prerequisite' },
              { from: 'kc-1d', to: 'kc-1e', type: 'prerequisite' },
            ],
          },
        },
      }),
    };
    const seeds = buildTaskKnowledgeSeeds({
      task: { id: 'st_syn', title: '把三个问题合成一张坐标系，再把三派放进去' },
      path: synthesisPath,
      resolvedConcept: resolved,
    });
    expect(seeds.map((s) => s.name)).toEqual(['政策新闻三派立场坐标系定位']);
  });

  it('两处都没有 → 空数组（不编造）', () => {
    const noAnn = { aiPromptTemplate: JSON.stringify({}) };
    expect(buildTaskKnowledgeSeeds({ task: { title: 'T' }, path: noAnn, resolvedConcept: { id: null, name: null, description: null } }))
      .toEqual([]);
  });
});

describe('pickPrerequisiteConcepts（前置概念筛选）', () => {
  it('source=graph 的真上游前置直接采用——即使与本课概念不同名', () => {
    // 这正是修复前被名字子串过滤全滤掉的情形：上游概念按定义就与本课概念不同名
    const picked = pickPrerequisiteConcepts(
      [{ label: '被积结构与微分元的配对关系识别', source: 'graph' }],
      ['在混合积分题上按判断清单选定换元或分部并标记卡点'],
    );
    expect(picked).toEqual(['被积结构与微分元的配对关系识别']);
  });

  it('source=fallback（实为本课自身薄弱概念）不是前置 → 只保留能对上锚点的', () => {
    expect(pickPrerequisiteConcepts(
      [{ label: '某本课概念', source: 'fallback' }, { label: '毫不相干的东西', source: 'fallback' }],
      ['某本课概念'],
    )).toEqual(['某本课概念']);
  });

  it('无 source 的旧数据 → 走旧口径（锚点子串匹配）', () => {
    expect(pickPrerequisiteConcepts([{ label: '多源报表对齐' }], ['多源报表对齐'])).toEqual(['多源报表对齐']);
    expect(pickPrerequisiteConcepts([{ label: '多源报表对齐' }], ['完全不同的锚点'])).toEqual([]);
  });

  it('去重且最多 2 条', () => {
    const picked = pickPrerequisiteConcepts([
      { label: 'A', source: 'graph' }, { label: 'A', source: 'graph' },
      { label: 'B', source: 'graph' }, { label: 'C', source: 'graph' },
    ], []);
    expect(picked).toEqual(['A', 'B']);
  });

  it('label 为空 / gaps 为空 → 空数组', () => {
    expect(pickPrerequisiteConcepts([], ['x'])).toEqual([]);
    expect(pickPrerequisiteConcepts([{ label: '', source: 'graph' }], ['x'])).toEqual([]);
  });
});
