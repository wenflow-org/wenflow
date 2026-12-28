/** 2026-12-22：当堂会话「已讲/已漏」上下文（通用，不依赖具体 case 词表）。 */
import { describe, expect, it } from '@jest/globals';
import { buildMaterialCoverage, buildRecentTeachingContext, extractMaterialChecklistItems } from '../teaching-recent-context';
import { compactRecentClassroomEvents } from '../teaching-turn-shared';

const rockBlock = '**单看动词会被骗**：目标里写了「分析」，可对象只是一个孤立术语，它照样停在低层。';
const repeatPrev = '这就说到认知层级怎么判：看两样东西——动词和对象的复杂度。「说出三种岩石的名字」，动词低、对象是孤立名词，层级就低。' + rockBlock + ' 你回想一下，背古诗那个例子怎么算？';
const repeatNow = '背古诗这个例子挑得好。' + rockBlock + ' 那如果目标是「解释这三类岩石的形成条件有什么不同」，层级算哪一层？';

describe('buildRecentTeachingContext：从当堂 assistant 历史派生去重压力', () => {
  it('相邻两轮整段重复 → repeatPressure=true，带重复段与换法指令；recentTurns 来自本会话', () => {
    const messages = [
      { role: 'assistant', content: '开场白', knowledgePoint: null },
      { role: 'user', content: '背古诗……' },
      { role: 'assistant', content: repeatPrev, knowledgePoint: '认知层级按目标动词与对象复杂度判定' },
      { role: 'user', content: '估计就是背下来吧' },
      { role: 'assistant', content: repeatNow, knowledgePoint: '认知层级按目标动词与对象复杂度判定' },
    ];
    const ctx = buildRecentTeachingContext(messages, { gapKcs: ['认知层级按目标动词与对象复杂度判定'] });
    expect(ctx?.repeatPressure).toBe(true);
    expect(ctx?.recentTurns).toHaveLength(3);
    expect(ctx?.recentTurns.at(-1)?.knowledgePoint).toContain('认知层级');
    expect(ctx?.repeatedBlocks?.length).toBeGreaterThan(0);
    expect(ctx?.repeatedBlocks?.[0]?.excerpt).toContain('单看动词会被骗');
    expect(ctx?.directive).toContain('去重换法');
    expect(ctx?.directive).toContain('不得改几个词再讲一遍');
  });

  it('同一缺口 KC 连续两轮仍是焦点 → 即使文字不重复也提示换检测方式', () => {
    const messages = [
      { role: 'assistant', content: '第一轮讲认知层级：看动词。', knowledgePoint: '认知层级按目标动词与对象复杂度判定' },
      { role: 'user', content: '有点懂了' },
      { role: 'assistant', content: '第二轮我们做一道判断题：……', knowledgePoint: '认知层级按目标动词与对象复杂度判定' },
    ];
    const ctx = buildRecentTeachingContext(messages, { gapKcs: ['认知层级按目标动词与对象复杂度判定'] });
    expect(ctx?.repeatPressure).toBe(true);
    expect(ctx?.repeatedFocusKc).toBe('认知层级按目标动词与对象复杂度判定');
    expect(ctx?.directive).toContain('同一知识点');
  });

  it('正常换法（不同 KC、无重复段）→ repeatPressure=false，无 directive，摘录压至 72 字以内', () => {
    const longContent = '这一轮换个情境：如果目标是解释三块岩石的形成条件，你选哪种方法？' + '补充说明。'.repeat(25);
    const messages = [
      { role: 'assistant', content: '上一轮讲负担位置：讲授把负担放在接收。', knowledgePoint: '教学方法的学习负担位置决定其适配目标' },
      { role: 'user', content: '懂了' },
      { role: 'assistant', content: longContent, knowledgePoint: '认知层级按目标动词与对象复杂度判定' },
    ];
    const ctx = buildRecentTeachingContext(messages, { gapKcs: ['教学方法的学习负担位置决定其适配目标', '认知层级按目标动词与对象复杂度判定'] });
    expect(ctx?.repeatPressure).toBe(false);
    expect(ctx?.directive).toBeNull();
    expect(ctx?.recentTurns.every((t) => t.excerpt.length <= 72)).toBe(true);
  });

  it('相隔多轮（非相邻，4–5 轮前）重复整段要点 → 依然触发 repeatPressure=true 并指向原始轮次', () => {
    const messages = [
      { role: 'assistant', content: repeatPrev, knowledgePoint: 'KC-A' },
      { role: 'user', content: '嗯' },
      { role: 'assistant', content: '换一个完全不同的场景来看：预算约束下的选择。', knowledgePoint: 'KC-B' },
      { role: 'user', content: '明白' },
      { role: 'assistant', content: '再看另一个日常案例：周末时间分配。', knowledgePoint: 'KC-C' },
      { role: 'user', content: '好' },
      { role: 'assistant', content: repeatNow, knowledgePoint: 'KC-D' },
    ];
    const ctx = buildRecentTeachingContext(messages, { gapKcs: ['KC-A'] });
    expect(ctx?.repeatPressure).toBe(true);
    expect(ctx?.recentTurns).toHaveLength(3);
    expect(ctx?.repeatedBlocks?.[0]?.matchedTurn).toBe(1);
    expect(ctx?.directive).toContain('去重换法');
  });

  it('没有 assistant 历史 → null', () => {
    expect(buildRecentTeachingContext([{ role: 'user', content: '你好' }])).toBeNull();
  });
});

describe('buildMaterialCoverage：材料清单逐项覆盖（通用）', () => {
  const material = ['示例材料（五种方法的常见描述）：', '讲授：教师系统讲解，学生接收并整理。', '案例教学：围绕真实或仿真案例展开分析与讨论。', '探究式学习：学生围绕问题自主收集证据、形成解释。', 'PBL：以真实问题组织持续探究，产出解决方案。', '苏格拉底式提问：教师连续追问，暴露并修正学生的推理。'].join('\n');
  it('从「标签：说明」清单抽出 5 项', () => {
    expect(extractMaterialChecklistItems(material)).toEqual(['讲授', '案例教学', '探究式学习', 'PBL', '苏格拉底式提问']);
  });
  it('教师回复漏了探究式 → missing 精确指出；不把材料卡/板书当已覆盖', () => {
    const messages = [
      { role: 'assistant', content: '先看讲授、案例教学、PBL、苏格拉底式提问四种。' },
      { role: 'user', content: '探究式呢？' },
    ];
    const cov = buildMaterialCoverage(material, messages);
    expect(cov).toMatchObject({ total: 5, missing: ['探究式学习'] });
    expect(cov?.directive).toContain('探究式学习');
    expect(cov?.directive).toContain('先承认');
  });
  it('五项都出现在教师回复 → missing 空、无 directive', () => {
    const messages = [{ role: 'assistant', content: '讲授、案例教学、探究式学习、PBL、苏格拉底式提问都摆齐。' }];
    const cov = buildMaterialCoverage(material, messages);
    expect(cov?.missing).toEqual([]);
    expect(cov?.directive).toBeNull();
  });
  it('非清单材料（长文/无 ≥3 项）→ null（不误伤）', () => {
    expect(buildMaterialCoverage('这是一份很长的内部手册，讲了很多背景和流程。', [])).toBeNull();
  });
});

describe('compactRecentClassroomEvents：面向模型的近期课堂事件紧凑视图', () => {
  it('折叠连续重复的 teaching-turn 事件、剥离 occurredAt，并保留实质事件与 instruction', () => {
    const events = [
      { type: 'teaching-turn', summary: '当前任务略超掌握度，已切入针对性辅导', occurredAt: '2026-12-27T10:00:00Z' },
      { type: 'teaching-turn', summary: '当前任务略超掌握度，已切入针对性辅导', occurredAt: '2026-12-27T10:02:00Z' },
      { type: 'session-resumed', summary: '学生刚刚恢复本课堂会话', instruction: '自然接续上一轮进度', occurredAt: '2026-12-27T10:05:00Z', emptyField: '' },
      { type: 'teaching-turn', summary: '已进入迁移应用', occurredAt: '2026-12-27T10:06:00Z' },
    ];
    const compacted = compactRecentClassroomEvents(events);
    expect(compacted).toEqual([
      { type: 'teaching-turn', summary: '当前任务略超掌握度，已切入针对性辅导' },
      { type: 'session-resumed', summary: '学生刚刚恢复本课堂会话', instruction: '自然接续上一轮进度' },
      { type: 'teaching-turn', summary: '已进入迁移应用' },
    ]);
  });
});
