import type { LearnerSnapshot } from '../../agents/profile-learner-model-agent/types';
import type { AssembledLearningState } from './assemble-learning-state';
import { classifyLoad, isAbsoluteFatigueHigh } from '../learning/learning-load-verdict';

export interface LearnerGuidanceActionSummary {
  type: 'continue-learning' | 'learning-state' | 'achievements' | 'create-goal' | 'path-detail';
  priority: 'high' | 'medium' | 'low';
}

export interface LearnerGlobalStateSummary {
  stateLevel: 'recover' | 'caution' | 'balanced' | 'strong';
  pressureLevel: 'low' | 'medium' | 'high';
  fatigueLevel: 'low' | 'medium' | 'high';
  trendLevel: 'improving' | 'stable' | 'declining';
  pacingLevel: 'slow' | 'moderate' | 'fast';
  hasWarnings: boolean;
  warningLevel: 'none' | 'info' | 'warning' | 'critical';
  primaryAction: LearnerGuidanceActionSummary['type'];
}

export interface LearnerPathStateSummary {
  pathId?: string;
  title?: string;
  progressPercent: number;
  stageTitle?: string;
  taskTitle?: string;
  /** 2026-09-27：当前任务 id——学习状态页「继续学习」据此直达 /learn/:taskId（原先只落路径详情页） */
  taskId?: string;
  hasPrerequisiteGaps: boolean;
  hasFragileConcepts: boolean;
  hasStrugglingConcepts: boolean;
  recommendedAction: 'continue-current-task' | 'review-prerequisites' | 'slow-down' | 'open-path';
}

export interface LearnerStateSummaryOutput {
  global: LearnerGlobalStateSummary;
  path?: LearnerPathStateSummary | null;
}

class LearnerStateSummaryService {
  build(input: {
    learnerSnapshot: LearnerSnapshot;
    /** 学习状态聚合（调用方透传；本服务当前不消费，保留字段以兼容既有调用）。 */
    learningState?: AssembledLearningState['learningState'] | null;
    /** 主路径行（只读 id/status 判可继续性）。 */
    path?: { id?: string | null; status?: string | null } | null;
    warningCount?: number;
  }): LearnerStateSummaryOutput {
    const snapshot = input.learnerSnapshot;
    const metrics = snapshot.dynamicState.metrics;
    const warningCount = Math.max(0, Number(input.warningCount || 0));
    // 绝对疲劳安全阀（lf > 8.5，页面 > 85）与 ACWR 同口径：否则页面“疲劳过高”、
    // summary 仍 low / pacing moderate，copy 会写出“负荷不高”的相反建议。
    const loadVerdict = classifyLoad({ ktl: metrics.ktl, lf: metrics.lf });
    const fatigueHigh = snapshot.dynamicState.fatigueRisk === 'high'
      || loadVerdict.fatigueRisk === 'high'
      || isAbsoluteFatigueHigh(metrics.lf);
    const fatigueLevel = fatigueHigh ? 'high' : snapshot.dynamicState.fatigueRisk;
    const trendLevel = snapshot.dynamicState.recentTrend;
    const pacingLevel = fatigueHigh ? 'slow' : snapshot.dynamicState.recommendedPacing;

    const pressureLevel: LearnerGlobalStateSummary['pressureLevel'] = metrics.lss >= 7
      ? 'high'
      : metrics.lss >= 4
        ? 'medium'
        : 'low';

    /* #41（2026-10-20）：recover 不再只看「裸 lsb < 0」。
       冷启动学习者的 ktl 基座还没长起来（mature=false），lf 天然略高于 ktl，lsb 必然为负，
       把这种「正在建立适应」判成 recover 会让下游固定产出「近 7 天疲劳度持续高于健康度」的
       伪疲劳断言。改用 classifyLoad 的 imbalanced（form<0 且 ktl 达标）作为唯一失衡判据；
       其余档位仍按 lsb 分带，保持既有 reading。 */
    const lsb = Number.isFinite(metrics.lsb) ? metrics.lsb : loadVerdict.form;
    const stateLevel: LearnerGlobalStateSummary['stateLevel'] = (fatigueHigh || loadVerdict.imbalanced)
      ? 'recover'
      : lsb < 2
        ? 'caution'
        : lsb >= 4
          ? 'strong'
          : 'balanced';

    const warningLevel: LearnerGlobalStateSummary['warningLevel'] = warningCount > 1
      ? 'critical'
      : warningCount === 1
        ? 'warning'
        : snapshot.knowledgeMemory.globalSignals.fragileConcepts.length > 0 || snapshot.knowledgeMemory.globalSignals.strugglingConcepts.length > 0
          ? 'info'
          : 'none';

    /* #205（复核第二轮）：'continue-learning' 的含义是「有可继续的路径」。此前只看 `input.path?.id`
       是否存在，于是画像回退把 archived/completed 路径当 primaryPath 传进来时，summary 仍广告
       'continue-learning'。改为：显式 path 只有 status='active'（或未带 status，兼容既有调用/测试）
       才算可继续；否则退回快照的 currentPath 判据（非 active 路径不再产生 currentPath）。 */
  const pathContinuable = Boolean(input.path?.id) && (!input.path?.status || input.path.status === 'active');
  // 显式给了 path（尤其是 completed 的完成态 review）时，不再拿 snapshot.currentPath 兜底：
  // 完成态 review 会把 currentPath 合成到该 completed 路径上以便 summary.path=100%，但它是
  // 「已经走完的路径」，不能因此广告 continue-learning（#205）。
  const snapshotContinuable = !input.path?.id && Boolean(snapshot.knowledgeMemory.currentPath?.learningPathId);
  const primaryAction: LearnerGlobalStateSummary['primaryAction'] = stateLevel === 'recover'
    ? 'learning-state'
    : pathContinuable || snapshotContinuable
      ? 'continue-learning'
      : 'create-goal';

    const currentPath = snapshot.knowledgeMemory.currentPath;
    const pathSummary: LearnerPathStateSummary | null = currentPath ? {
      pathId: currentPath.learningPathId,
      title: currentPath.pathTitle,
      progressPercent: currentPath.progress.totalTasks > 0
        ? Math.round((currentPath.progress.completedTasks / currentPath.progress.totalTasks) * 100)
        : 0,
      stageTitle: currentPath.currentPosition.milestoneTitle,
      taskTitle: currentPath.currentPosition.taskTitle,
      taskId: currentPath.currentPosition.taskId,
      hasPrerequisiteGaps: currentPath.prerequisiteGaps.length > 0,
      hasFragileConcepts: snapshot.knowledgeMemory.globalSignals.fragileConcepts.length > 0,
      hasStrugglingConcepts: snapshot.knowledgeMemory.globalSignals.strugglingConcepts.length > 0,
      recommendedAction: currentPath.prerequisiteGaps.length > 0
        ? 'review-prerequisites'
        : pacingLevel === 'slow'
          ? 'slow-down'
          : currentPath.currentPosition.taskTitle
            ? 'continue-current-task'
            : 'open-path'
    } : null;

    return {
      global: {
        stateLevel,
        pressureLevel,
        fatigueLevel,
        trendLevel,
        pacingLevel,
        hasWarnings: warningLevel !== 'none',
        warningLevel,
        primaryAction
      },
      path: pathSummary
    };
  }
}

export const learnerStateSummaryService = new LearnerStateSummaryService();
