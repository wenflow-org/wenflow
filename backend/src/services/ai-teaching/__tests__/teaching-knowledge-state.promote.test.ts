import { promoteCheckpointMastery } from '../teaching-knowledge-state';

const points = () => ([
  { name: '取数范围与字段口径', status: 'pending' as const, progress: 0, kcId: 'kc-1' },
  { name: '筛选条件与业务边界', status: 'learning' as const, progress: 40, kcId: 'kc-2' },
]);

describe('promoteCheckpointMastery', () => {
  it('检查点概念独立通过后回写 mastered/100，并保留其它字段', () => {
    const out = promoteCheckpointMastery(points(), ' 取数范围与字段口径 ', 'code');
    expect(out[0]).toMatchObject({ name: '取数范围与字段口径', status: 'mastered', progress: 100, kcId: 'kc-1' });
    expect(out[1]).toMatchObject({ status: 'learning', progress: 40 });
  });

  it('模型派生判分没有独立证据，不晋升', () => {
    const out = promoteCheckpointMastery(points(), '取数范围与字段口径', 'model-reference');
    expect(out[0]).toMatchObject({ status: 'pending', progress: 0 });
  });

  it('未命中概念名时保持原状态', () => {
    const out = promoteCheckpointMastery(points(), '不存在的概念', 'model-rubric');
    expect(out.map((p) => p.status)).toEqual(['pending', 'learning']);
  });
});
