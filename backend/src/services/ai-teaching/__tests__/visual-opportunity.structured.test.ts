import { buildVisualOpportunity } from '../teaching-visual.service';
import type { TeachingSessionMessage } from '../TeachingSessionRepository';

describe('buildVisualOpportunity · 结构化字段优先', () => {
  const prevVisual = process.env.TEACHING_VISUAL_ENABLED;
  const prevDiagram = process.env.TEACHING_DIAGRAM_OPPORTUNITY;

  beforeEach(() => {
    process.env.TEACHING_VISUAL_ENABLED = '1';
    process.env.TEACHING_DIAGRAM_OPPORTUNITY = '1';
  });

  afterAll(() => {
    process.env.TEACHING_VISUAL_ENABLED = prevVisual;
    process.env.TEACHING_DIAGRAM_OPPORTUNITY = prevDiagram;
  });

  it('explicitVisualNeed=false 时屏蔽散文线索，直接返回 null', () => {
    const messages = [
      { role: 'assistant', content: '甲（前）●———→ 方向 → 乙（后）', timestamp: '' },
      { role: 'user', content: '小明在前面，小红在后面，两人相距 100 米', timestamp: '' },
    ] as TeachingSessionMessage[];

    expect(buildVisualOpportunity(messages, '位置线练习', null, { explicitVisualNeed: false })).toBeNull();
  });

  it('explicitVisualNeed=true 时不依赖散文线索直接给出配图建议', () => {
    const messages = [
      { role: 'assistant', content: '请思考一下这里的核心概念。', timestamp: '' },
      { role: 'user', content: '我明白了', timestamp: '' },
    ] as TeachingSessionMessage[];

    const opp = buildVisualOpportunity(messages, '概念讲解', null, {
      explicitVisualNeed: true,
      explicitKindHint: 'matrix',
    });
    expect(opp).not.toBeNull();
    expect(opp?.suggested).toBe(true);
    expect(opp?.kindHint).toBe('matrix');
  });

  it('未传 explicitVisualNeed 时保持既有散文线索兜底', () => {
    const messages = [
      { role: 'assistant', content: '我们来看一下', timestamp: '' },
      { role: 'user', content: '小明在前面，小红在后面，两人相距 100 米', timestamp: '' },
    ] as TeachingSessionMessage[];

    const opp = buildVisualOpportunity(messages, '追及问题', null);
    expect(opp?.suggested).toBe(true);
    expect(opp?.reason).toBe('position-description');
  });
});
