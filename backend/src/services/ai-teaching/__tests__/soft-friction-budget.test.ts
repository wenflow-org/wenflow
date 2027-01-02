import {
  buildTeachingStrategyGuidance,
  deriveSoftFrictionBudget,
} from '../teaching-context-materials';

describe('soft-friction-budget（软摩擦建议，下游可覆盖）', () => {
  afterEach(() => {
    delete process.env.TEACHING_ROUTING_V2;
  });

  it('按 knowledgeType × cognitiveLevel 归类绿 / 琥珀 / 红区', () => {
    expect(deriveSoftFrictionBudget('factual', 'apply')).toBe('green');
    expect(deriveSoftFrictionBudget('procedural', 'remember')).toBe('green');
    expect(deriveSoftFrictionBudget('procedural', 'apply')).toBe('amber');
    expect(deriveSoftFrictionBudget('conceptual', 'understand')).toBe('amber');
    expect(deriveSoftFrictionBudget('conceptual', 'analyze')).toBe('red');
    expect(deriveSoftFrictionBudget('metacognitive', 'evaluate')).toBe('red');
    expect(deriveSoftFrictionBudget(null, null)).toBe('amber');
  });

  it('buildTeachingStrategyGuidance 输出 frictionBudget 并随 TEACHING_ROUTING_V2 附加软建议', () => {
    const baseProfile = {
      knowledgeType: 'conceptual' as const,
      cognitiveLevel: 'analyze' as const,
      learningObjectives: ['辨析边界'],
      coreConcept: '驱动问题',
    };
    const v2 = buildTeachingStrategyGuidance(baseProfile as never);
    expect(v2.frictionBudget).toBe('red');
    expect(v2.responseConstraints.some((line) => line.includes('软摩擦建议（红区）'))).toBe(true);

    process.env.TEACHING_ROUTING_V2 = '0';
    const v1 = buildTeachingStrategyGuidance(baseProfile as never);
    expect(v1.frictionBudget).toBe('red');
    expect(v1.responseConstraints.some((line) => line.includes('软摩擦建议'))).toBe(false);
  });
});
