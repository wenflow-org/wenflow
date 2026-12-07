/**
 * 终态一致性校验（#52 P-26 第③例）。
 *
 * 只保留**结构化**的任务终态校验：收束记录「任务已完成」，但任务行仍是 todo/in_progress 时，
 * 会话 completed、任务没完成，进度与结算会长期错账（重进补结算 / 清场重试都救不回来）。
 *
 * 2026-12-07：知识点「相悖表述」词表（反复冒头/仍会/还在怀疑…）已退役——它只是把自然语言
 * 词表打在 wrapup 产出上，既不改任何状态也不再产生可执行结论，属纯观测死重。语义质量交给
 * 离线评审，线上不再保留。
 */

/**
 * 任务终态一致性：收束声称任务完成时，写入结果里的任务现状必须是 completed。
 * 形状未知（旧调用方/测试桩不返回 task）时不判——只对**明确观测到非 completed** 的情况失败。
 */
export function validateTaskTerminalConsistency(completion: unknown): {
  ok: boolean;
  observedStatus: string | null;
  message: string;
} {
  const task = (completion as { task?: { status?: unknown } | null } | null)?.task;
  const observedStatus = typeof task?.status === 'string' ? task.status : null;
  if (observedStatus === null || observedStatus === 'completed') {
    return { ok: true, observedStatus, message: '' };
  }
  return {
    ok: false,
    observedStatus,
    message: `任务终态不一致：收束记录了任务完成，但任务状态仍为 ${observedStatus}`,
  };
}
