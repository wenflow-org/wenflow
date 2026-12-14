import { resolveExecutionChannel } from '../execution-channel';

describe('resolveExecutionChannel（执行策略派生）', () => {
  describe('通道类别与配额桶', () => {
    it('simulation → kind=simulation、quota=virtual-learner', () => {
      expect(resolveExecutionChannel({ sourceEntry: 'simulation' })).toMatchObject({
        kind: 'simulation',
        quota: 'virtual-learner',
      });
    });

    it.each(['user', 'test', 'admin', 'platform', 'arena', 'lab'] as const)(
      '%s → kind=real、quota=platform',
      (sourceEntry) => {
        expect(resolveExecutionChannel({ sourceEntry })).toMatchObject({
          kind: 'real',
          quota: 'platform',
        });
      }
    );

    it("system-canary（身份字段在 ExecutionContext 中的额外取值）按 real/platform 处理", () => {
      expect(resolveExecutionChannel({ sourceEntry: 'system-canary' })).toMatchObject({
        kind: 'real',
        quota: 'platform',
      });
    });
  });

  describe('排队优先级', () => {
    it.each(['teaching-turn', 'teaching-opening', 'goal-conversation', 'teaching-wrapup'])(
      '交互式技能 %s → priority=high',
      (skillId) => {
        expect(resolveExecutionChannel({ skillId }).priority).toBe('high');
      }
    );

    it('非交互式技能 → priority=normal', () => {
      expect(resolveExecutionChannel({ skillId: 'profile-learning-predict' }).priority).toBe('normal');
    });

    it('空 skillId → priority=normal', () => {
      expect(resolveExecutionChannel({ skillId: '' }).priority).toBe('normal');
    });

    it('优先级与通道类别相互独立（simulation 中的交互式技能仍为 high）', () => {
      expect(resolveExecutionChannel({ sourceEntry: 'simulation', skillId: 'teaching-turn' }).priority).toBe('high');
    });
  });

  describe('默认与纯度', () => {
    it('空输入 → real/platform/normal', () => {
      expect(resolveExecutionChannel({})).toEqual({
        kind: 'real',
        priority: 'normal',
        quota: 'platform',
      });
    });

    it('不改写输入（纯函数无副作用，冻结输入亦可调用）', () => {
      const input = Object.freeze({ sourceEntry: 'simulation' as const, skillId: 'teaching-turn' });
      resolveExecutionChannel(input);
      expect(input.sourceEntry).toBe('simulation');
      expect(input.skillId).toBe('teaching-turn');
      expect(Object.keys(input).sort()).toEqual(['skillId', 'sourceEntry']);
    });

    it('同一输入多次调用结果稳定', () => {
      const input = { sourceEntry: 'simulation' as const, skillId: 'teaching-wrapup' };
      expect(resolveExecutionChannel(input)).toEqual(resolveExecutionChannel(input));
    });
  });
});
