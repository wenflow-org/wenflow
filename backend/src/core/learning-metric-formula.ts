/**
 * 任务完成口径 LSS 显示层近似公式（0-100）。
 *
 * 2026-12-16 结构治理：从 `services/metrics/LearningMetricService` 下沉到 core，
 * 消除 `learner ↔ metrics` 双向域依赖；metrics 侧继续 re-export 保持既有入口兼容。
 * 纯函数，无 IO / 无域内依赖。
 *
 * **定位（2026-09-17 显式化，审计 §4.3）**：这是**任务完成口径的显示层近似**（0-100），
 * 输入只有"完成与否 / 主观难度 / 时长 / 任务类型"（`task:completed` 事件能拿到的那些）。
 * 它**不是**系统状态里的 LSS 真源：真源是 `learning-state.service.calculateLSS(inputs)`（0-10，
 * 带认知负荷/效率/时间比/完成率/类型五因子），会话结算走那条路。
 * 二者经由 `toInternalTenScale`（>10 即 /10）在同一刻度上汇合，因此这里必须保持 0-100 口径。
 *
 * LSS 综合考虑：
 * 1. 任务完成率（完成任务压力大，未完成任务压力更大）
 * 2. 主观难度（1-10）
 * 3. 学习时长（过长可能压力大）
 * 4. 认知负荷推断（基于任务类型和难度）
 */
export function calculateLSS(
  completed: boolean,
  subjectiveDifficulty?: number,
  durationMinutes?: number,
  taskType?: string
): number {
  let lss = 0;

  // 1. 基础压力
  const baseDifficulty = subjectiveDifficulty || 5; // 默认中等难度
  lss += baseDifficulty * 10; // 1-10 映射到 10-100

  // 2. 完成状态影响
  if (completed) {
    lss *= 0.8; // 完成任务减轻压力
  } else {
    lss *= 1.2; // 未完成任务增加压力
  }

  // 3. 学习时长影响（超过2小时增加压力）
  if (durationMinutes && durationMinutes > 120) {
    const excess = durationMinutes - 120;
    lss += excess * 0.3; // 每超过1分钟增加0.3压力
  }

  // 4. 任务类型影响
  if (taskType === 'project' || taskType === 'quiz') {
    lss *= 1.1; // 项目/测验增加10%压力
  } else if (taskType === 'reading') {
    lss *= 0.9; // 阅读减少10%压力
  }

  // 限制在0-100范围内
  return Math.max(0, Math.min(100, Math.round(lss)));
}
