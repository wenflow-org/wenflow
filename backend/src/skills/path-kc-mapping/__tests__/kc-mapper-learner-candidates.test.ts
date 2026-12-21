/** A10 学习者已采纳候选：path-kc-mapping 输出回显 sourceCandidateId 必须原样保留（多 case 之一）。 */
import { coerceKcMapperParsed, normalizeKcMapperOutput } from '../index';

describe('path-kc-mapping · 学习者候选回显', () => {
  it('coerce/normalize 保留 KC 的 sourceCandidateId，不改写身份', () => {
    const parsed = {
      conceptKcs: [{
        conceptId: 'concept-1',
        kcs: [{
          kcId: 'kc-cand', name: '候选知识主张', shortLabel: '候选', taxonomy: 'conceptual',
          prerequisiteKCs: [], sourceCandidateId: 'cand-1',
        }],
      }],
      taskKcLinks: [{ taskKey: 'task-1-0', taskTitle: '新任务', linkedKCs: ['kc-cand'] }],
    };
    const coerced = coerceKcMapperParsed(parsed, []);
    expect((coerced.conceptKcs as Array<{ kcs: Array<Record<string, unknown>> }>)[0].kcs[0].sourceCandidateId).toBe('cand-1');
    const normalized = normalizeKcMapperOutput(parsed, { existingKcs: [] });
    expect((normalized.conceptKcs as Array<{ kcs: Array<Record<string, unknown>> }>)[0].kcs[0].sourceCandidateId).toBe('cand-1');
    expect(normalized.taskKcLinks[0].linkedKCs).toEqual(['kc-cand']);
  });

  it('旧调用无 candidateKcs 输出：不凭空添加 sourceCandidateId', () => {
    const parsed = { conceptKcs: [{ conceptId: 'concept-1', kcs: [{ kcId: 'kc-1a', name: '旧 KC', shortLabel: '旧', taxonomy: 'conceptual', prerequisiteKCs: [] }] }], taskKcLinks: [{ taskKey: 'task-1-0', taskTitle: '旧任务', linkedKCs: ['kc-1a'] }] };
    const normalized = normalizeKcMapperOutput(parsed, { existingKcs: [] });
    expect((normalized.conceptKcs as Array<{ kcs: Array<Record<string, unknown>> }>)[0].kcs[0].sourceCandidateId).toBeUndefined();
  });
});
