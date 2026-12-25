/**
 * 任务认知负荷推导（2026-12-23）：这一列此前只有 schema 默认 medium，写入侧从不赋值，
 * 255 例扫测全部 medium，下游按负荷排课/降级等于没有输入。
 */
import { resolveTaskCognitiveLoad } from '../task-cognitive-load';

describe('resolveTaskCognitiveLoad', () => {
  it('低层级短课 → low（remember/understand + 20 分钟以内）', () => {
    expect(resolveTaskCognitiveLoad({ cognitiveLevel: 'remember', knowledgeType: 'factual', estimatedMinutes: 15 })).toBe('low');
    expect(resolveTaskCognitiveLoad({ cognitiveLevel: 'understand', knowledgeType: 'conceptual', estimatedMinutes: 20 })).toBe('low');
  });

  it('中层分析课 → medium（analyze + 25 分钟，真实路径里最常见的形态）', () => {
    expect(resolveTaskCognitiveLoad({ cognitiveLevel: 'analyze', knowledgeType: 'conceptual', estimatedMinutes: 25 })).toBe('medium');
    expect(resolveTaskCognitiveLoad({ cognitiveLevel: 'apply', knowledgeType: 'procedural', estimatedMinutes: 25 })).toBe('medium');
  });

  it('高层级长课 → high（evaluate/analyze + 程序性 + 超过 40 分钟）', () => {
    expect(resolveTaskCognitiveLoad({ cognitiveLevel: 'evaluate', knowledgeType: 'procedural', estimatedMinutes: 60 })).toBe('high');
    expect(resolveTaskCognitiveLoad({ cognitiveLevel: 'create', knowledgeType: 'metacognitive', estimatedMinutes: 45 })).toBe('high');
  });

  it('只有分钟时也能分档（Bloom 缺失按 understand 起步）', () => {
    expect(resolveTaskCognitiveLoad({ estimatedMinutes: 15 })).toBe('low');
    expect(resolveTaskCognitiveLoad({ estimatedMinutes: 30 })).toBe('medium');
    expect(resolveTaskCognitiveLoad({ estimatedMinutes: 60 })).toBe('medium');
  });

  it('三项都缺失 → null（保持列默认，不猜）', () => {
    expect(resolveTaskCognitiveLoad({})).toBeNull();
    expect(resolveTaskCognitiveLoad({ cognitiveLevel: null, knowledgeType: null, estimatedMinutes: null })).toBeNull();
    expect(resolveTaskCognitiveLoad({ cognitiveLevel: '不存在的层级' })).toBeNull();
  });

  it('产出值严格在 schema 三档内', () => {
    const levels = ['remember', 'understand', 'apply', 'analyze', 'evaluate', 'create'];
    const kinds = ['factual', 'conceptual', 'procedural', 'metacognitive'];
    const minutes = [10, 20, 30, 45, 90];
    for (const cognitiveLevel of levels) {
      for (const knowledgeType of kinds) {
        for (const estimatedMinutes of minutes) {
          const value = resolveTaskCognitiveLoad({ cognitiveLevel, knowledgeType, estimatedMinutes });
          expect(['low', 'medium', 'high']).toContain(value);
        }
      }
    }
  });
});
