/**
 * #52 P-26 第③例：任务终态一致性校验。
 *
 * 收束声称任务完成，但写入结果里的任务仍是 todo/in_progress —— 会话 completed、
 * 任务未完成，属异常终态。
 *
 * 2026-12-07：知识点「相悖表述」词表（反复冒头/仍会/还在怀疑…）已退役——它只打观测标记、
 * 不产生可执行结论，语义质量交给离线评审，线上不再保留。
 */
import { validateTaskTerminalConsistency } from '../terminal-consistency';

describe('validateTaskTerminalConsistency', () => {
  it('任务已是 completed → 通过', () => {
    expect(validateTaskTerminalConsistency({ task: { status: 'completed' } })).toEqual(
      expect.objectContaining({ ok: true, observedStatus: 'completed' }),
    );
  });

  it('任务仍是 todo → 失败并给出观测状态', () => {
    const result = validateTaskTerminalConsistency({ task: { status: 'todo' } });
    expect(result.ok).toBe(false);
    expect(result.observedStatus).toBe('todo');
    expect(result.message).toContain('todo');
  });

  it('形状未知（旧调用方/测试桩不返回 task）→ 不误伤', () => {
    expect(validateTaskTerminalConsistency({ alreadyCompleted: true }).ok).toBe(true);
    expect(validateTaskTerminalConsistency(null).ok).toBe(true);
  });
});