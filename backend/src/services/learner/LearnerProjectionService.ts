import type { TaskDifficultyAdjustment } from './TaskDifficultyAdjustmentService';
import { projectWrapupForPrompt } from './wrapup-prompt-projection';
import type {
  LearnerPathKnowledgeMemory,
  LearnerPlanningProjection,
  LearnerReplanProjection,
  LearnerSnapshot,
  TeachingLearnerProjection,
} from '../../agents/profile-learner-model-agent/types';

/** dashboard / learning-state 呈现层（profile-adaptive-copy）专用投影：裁剪掉与文案无关的大字段 */
export interface GuidanceCopyProjection {
  learnerSnapshot: LearnerSnapshot;
  path: Record<string, unknown> | null;
}

/** 状态评审诊断层（profile-state-review）专用投影：只带状态摘要与知识线索 */
export interface ReviewProjection {
  learnerDigest: {
    level: number | null;
    metrics: { lss: number; ktl: number; lf: number; lsb: number };
    trend?: string;
    fatigue?: string;
    pacing?: string;
  };
  knowledgeDigest: {
    mastered: string[];
    fragile: string[];
    struggling: string[];
    prerequisiteGaps: Array<{ label: string; reason: string; severity: string }>;
    currentPath: {
      learningPathId?: string;
      pathTitle?: string;
      progress?: LearnerPathKnowledgeMemory['progress'];
      currentPosition?: LearnerPathKnowledgeMemory['currentPosition'];
    } | null;
  };
}

// 2026-12-13 前缀缓存优化：剔除逐次变动的 updatedAt（prompts/core/profile-adaptive-copy.yaml 零引用），
// 防止稳定前缀里的 path 键因路径时间戳刷新而击穿前缀缓存。
const GUIDANCE_PATH_FIELDS = [
  'id', 'title', 'name', 'description', 'subject', 'status', 'difficulty',
  'estimatedHours', 'totalMilestones', 'completedMilestones',
  'deadlineText', 'replanMode', 'replanReason',
] as const;

/**
 * 历史别名兼容：部分快照把等级写在 profile.level / profile.learning.level
 * （聚合器未回填 learning 段时的兜底读取，运行时行为与改造前一致）。
 */
type SnapshotProfileView = LearnerSnapshot['profile'] & {
  name?: string | null;
  level?: number | null;
  learning?: LearnerSnapshot['profile']['learning'] & { level?: number | null };
};

/**
 * guidance 文案不用的收束摘要键（2026-11-08 前缀缓存优化）。
 *
 * 实测真实载荷 28.3KB 中 wrapup 占 12.8KB，其中 runtimeEnvelope 一个就 5.6KB。
 * 清单已抽到 `wrapup-prompt-projection.ts`（SSOT），与课后增强器共用，防止两处漂移。
 */
export class LearnerProjectionService {
  /**
   * 呈现层投影：只保留生成引导文案所需字段。
   * 关键裁剪（修 10.9 万 token 上下文膨胀）：
   *  - path 丢掉整行 learning_paths（含 aiPromptTemplate，单字段可达 12 万字符）
   *  - learnerSnapshot.knowledgeMemory 丢掉 currentPath 的 taskMastery/conceptStates/recentEvidence/milestoneProgress
   *    与 globalBackground 全量台账，只保留 globalSignals + 顶部若干台账项
   * 语义不变：profile-adaptive-copy 只需状态摘要与少量概念。
   */
  toGuidanceProjection(snapshot: LearnerSnapshot, path?: Record<string, unknown> | null): GuidanceCopyProjection {
    // 最小快照（测试/冷启动）可能没有 knowledgeMemory：显式兜底空对象，语义与改造前一致。
    const knowledgeMemory = (snapshot.knowledgeMemory ?? {}) as LearnerSnapshot['knowledgeMemory'];
    const currentPath = knowledgeMemory.currentPath;
    const globalSignals = (knowledgeMemory.globalSignals ?? {
      masteredConcepts: [], fragileConcepts: [], strugglingConcepts: [],
    }) as LearnerSnapshot['knowledgeMemory']['globalSignals'];
    const globalBackground = (knowledgeMemory.globalBackground ?? {}) as LearnerSnapshot['knowledgeMemory']['globalBackground'];
    // 历史别名：部分快照把等级写在 profile.level（聚合器未回填 learning 段时兜底）
    const profile = (snapshot.profile ?? {}) as SnapshotProfileView;
    const dynamicState = snapshot.dynamicState;

    const trimmedSnapshot = {
      snapshotVersion: snapshot.snapshotVersion,
      scope: snapshot.scope,
      // 2026-11-08 前缀缓存优化（实测驱动）：只保留提示词规则真正读取的画像字段。
      // 真实载荷 28.3KB 中 profile 占 5.3KB，其中 narratives(1.5KB)/history(0.65KB)/认知·
      // 行为·情绪子块等从未被任何规则引用；且 profile 逐次变化会打断整段前缀缓存。
      // 规则 7 只读 narrativeInsights.practicePreferenceNote。
      profile: {
        name: profile?.name,
        level: profile?.level ?? profile?.learning?.level,
        narrativeInsights: {
          practicePreferenceNote: profile?.narrativeInsights?.practicePreferenceNote,
        },
      },
      // 规则 10/11/12 需要「负荷/疲劳/节奏」判定：只保留状态位，丢掉叙述性字段
      // （recentSessionQuality/recommendedInteraction/lessonMetrics 等）。
      dynamicState: {
        metrics: dynamicState?.metrics,
        recentTrend: dynamicState?.recentTrend,
        fatigueRisk: dynamicState?.fatigueRisk,
        recommendedPacing: dynamicState?.recommendedPacing,
      },
      learningControlState: snapshot.learningControlState,
      replanSignal: snapshot.replanSignal,
      teachingHints: snapshot.teachingHints,
      knowledgeMemory: {
        ...(currentPath
          ? {
              currentPath: {
                learningPathId: currentPath.learningPathId,
                pathTitle: currentPath.pathTitle,
                pathSummary: currentPath.pathSummary,
                progress: currentPath.progress,
                currentPosition: currentPath.currentPosition,
                prerequisiteGaps: currentPath.prerequisiteGaps,
                // 大字段置空：文案生成不需要逐任务/逐概念/逐证据明细
                milestoneProgress: [],
                taskMastery: [],
                conceptStates: [],
                recentEvidence: [],
              },
            }
          : {}),
        globalSignals: {
          masteredConcepts: (globalSignals.masteredConcepts ?? []).slice(0, 8),
          fragileConcepts: (globalSignals.fragileConcepts ?? []).slice(0, 8),
          strugglingConcepts: (globalSignals.strugglingConcepts ?? []).slice(0, 8),
        },
        globalBackground: {
          reusableFoundations: (globalBackground.reusableFoundations ?? []).slice(0, 5),
          blockedFoundations: (globalBackground.blockedFoundations ?? []).slice(0, 5),
          conceptLedger: Array.isArray(globalBackground.conceptLedger) ? globalBackground.conceptLedger.slice(0, 5) : [],
          recurringConfusions: Array.isArray(globalBackground.recurringConfusions) ? globalBackground.recurringConfusions.slice(0, 3) : [],
          // 与其余台账项同口径透传（仅 slice 截断）：此前硬置空导致 profile-agent 声明的
          // 「写入 snapshot 与 projection」（prompts/orchestration/profile.yaml）在投影侧落空。
          // 2026-11-08 缓存优化时曾试图再砍台账项，被本文件契约测试拦下——该声明受护栏保护，故保留。
          transferSignals: Array.isArray(globalBackground.transferSignals) ? globalBackground.transferSignals.slice(0, 3) : [],
        },
      },
      // freshness 含逐次变化的 generatedAt，是前缀缓存杀手，一并剔除；
      // 调用方读 basedOn 时用的是投影前的原始 snapshot，不受影响。
    } as unknown as LearnerSnapshot;

    const pathProjection = path
      ? {
          ...Object.fromEntries(GUIDANCE_PATH_FIELDS.map((field) => [field, path[field]])),
          milestones: Array.isArray(path.milestones)
            ? path.milestones.map((milestone: { id?: string; title?: string; stageNumber?: number; status?: string }) => ({
                id: milestone?.id,
                title: milestone?.title,
                stageNumber: milestone?.stageNumber,
                status: milestone?.status,
              }))
            : [],
        }
      : null;

    return { learnerSnapshot: trimmedSnapshot, path: pathProjection };
  }

  /**
   * 收束摘要投影：剔除运行时/审计元数据（见 GUIDANCE_WRAPUP_DROP_KEYS）。
   * 只用于 profile-adaptive-copy 的输入载荷；summary/progress/evidence/evaluation
   * 等语义字段原样保留。
   */
  toGuidanceWrapup(wrapup: Record<string, unknown> | null | undefined): Record<string, unknown> | null {
    // 清单与投影实现见 wrapup-prompt-projection.ts（两个消费方共用，防漂移）
    return projectWrapupForPrompt(wrapup);
  }

  /**
   * 诊断层投影：给 profile-state-review 的最小状态摘要 + 知识线索。
   * 不含逐任务/逐证据明细；证据引用由调用方按 DB 事件 id 另附（见设计 §4.2）。
   */
  toReviewProjection(snapshot: LearnerSnapshot): ReviewProjection {
    // 最小快照（测试/冷启动）可能缺段：逐段兜底空对象，语义与改造前一致。
    const metrics = (snapshot.dynamicState?.metrics ?? {}) as LearnerSnapshot['dynamicState']['metrics'];
    const knowledgeMemory = (snapshot.knowledgeMemory ?? {}) as LearnerSnapshot['knowledgeMemory'];
    const globalSignals = (knowledgeMemory.globalSignals ?? {}) as LearnerSnapshot['knowledgeMemory']['globalSignals'];
    const currentPath = knowledgeMemory.currentPath;
    const profile = (snapshot.profile ?? {}) as SnapshotProfileView;

    return {
      learnerDigest: {
        level: profile.learning?.level ?? null,
        metrics: {
          lss: Number(metrics.lss) || 0,
          ktl: Number(metrics.ktl) || 0,
          lf: Number(metrics.lf) || 0,
          lsb: Number(metrics.lsb) || 0,
        },
        trend: snapshot.dynamicState?.recentTrend,
        fatigue: snapshot.dynamicState?.fatigueRisk,
        pacing: snapshot.dynamicState?.recommendedPacing,
      },
      knowledgeDigest: {
        mastered: (globalSignals.masteredConcepts ?? []).slice(0, 12),
        fragile: (globalSignals.fragileConcepts ?? []).slice(0, 12),
        struggling: (globalSignals.strugglingConcepts ?? []).slice(0, 12),
        prerequisiteGaps: (currentPath?.prerequisiteGaps ?? []).slice(0, 8).map((gap) => ({
          label: gap?.label,
          reason: gap?.reason,
          severity: gap?.severity,
        })),
        currentPath: currentPath
          ? {
              learningPathId: currentPath.learningPathId,
              pathTitle: currentPath.pathTitle,
              progress: currentPath.progress,
              currentPosition: currentPath.currentPosition,
            }
          : null,
      },
    };
  }

  /**
   * @param options.taskDifficulty 任务级难度调整结论（由 TaskDifficultyAdjustmentService 判定）。
   * 作为 learnerProjection 的字段整体注入课堂 prompt，使"这节课的难度"由学习者模型驱动，
   * 而不是留给模型自行揣测。
   *
   * 概念身份接口（kcid 域，2026-10-07）：本投影是**展示层**——概念一律以 label/conceptKey
   * 名字面输出（课堂可读），**不做任何按名字的再归并/再拆分**。同一 canonical 概念的多写法
   * 已在上游聚合层（LearnerKnowledgeMemoryService 台账聚合）按 conceptId 优先收敛为一行；
   * 未挂靠行保持名字键旧行为（宁缺勿错，不误并）。投影对台账行 1:1 透传（仅 slice 截断），
   * 保证「上游归并结果 = 下游看到的结果」。
   */
  toTeachingProjection(
    snapshot: LearnerSnapshot,
    options: { taskDifficulty?: TaskDifficultyAdjustment } = {}
  ): TeachingLearnerProjection {
    const currentPath = snapshot.knowledgeMemory.currentPath;

    return {
      stableProfile: {
        theoryVsPractice: snapshot.profile.preferences.theoryVsPractice,
        sessionLength: snapshot.profile.preferences.sessionLength,
        confidenceLevel: snapshot.profile.emotional.confidenceLevel,
        ...(snapshot.profile.cognitive?.selfAssessmentAccuracy
          ? { selfAssessmentAccuracy: snapshot.profile.cognitive.selfAssessmentAccuracy }
          : {}),
      },
      liveState: {
        lss: snapshot.dynamicState.metrics.lss,
        ktl: snapshot.dynamicState.metrics.ktl,
        lf: snapshot.dynamicState.metrics.lf,
        lsb: snapshot.dynamicState.metrics.lsb,
        recentTrend: snapshot.dynamicState.recentTrend,
        recommendedPacing: snapshot.dynamicState.recommendedPacing,
        // #183：「该减速」的结论此前被裁掉——课堂看不到疲劳风险，减速规则在真实载荷里不可满足
        fatigueRisk: snapshot.dynamicState.fatigueRisk,
      },
      // #183：「该重排」的结论此前完全不在课堂投影里，只进 dashboard 文案与路径重排
      replanSignal: snapshot.replanSignal,
      pathContext: {
        pathTitle: currentPath?.pathTitle || '当前学习路径',
        pathSummary: currentPath?.pathSummary,
        currentMilestoneTitle: currentPath?.currentPosition.milestoneTitle || '当前阶段',
        currentStageNumber: currentPath?.currentPosition.stageNumber || 1,
        currentTaskOrder: currentPath?.currentPosition.taskOrder || 1,
        totalTasksInMilestone: currentPath?.currentPosition.totalTasksInMilestone || 0,
        completedPrerequisiteTasks: currentPath?.taskMastery
          .filter((task) => task.status === 'completed')
          .map((task) => task.title)
          .slice(-5) || [],
      },
      relevantKnowledge: {
        mastered: snapshot.knowledgeMemory.globalSignals.masteredConcepts,
        fragile: snapshot.knowledgeMemory.globalSignals.fragileConcepts,
        struggling: snapshot.knowledgeMemory.globalSignals.strugglingConcepts,
      },
      backgroundKnowledge: {
        // 2026-12-09：reusableFoundations 从课堂投影摘除（产品决策 B）。
        // 它只有画像展示 / profile-agent 用（LearnerDetail「可复用基础」），教学链的提示词
        // 一条都没读它——teaching-turn 只引用 learner.backgroundKnowledge.transferSignals。
        // 而 path-planning 的白名单里已有 masteredConcepts（已稳定掌握）+ blockedFoundations，
        // 近义字段没有再进去的价值。台账本体仍留在 globalBackground 供 guidance/review 投影使用。
        blockedFoundations: snapshot.knowledgeMemory.globalBackground.blockedFoundations,
        recentConceptLedger: snapshot.knowledgeMemory.globalBackground.conceptLedger.slice(0, 12),
        recurringConfusions: snapshot.knowledgeMemory.globalBackground.recurringConfusions.slice(0, 8),
        // 迁移就绪度信号：此前无人消费（issue #196）；现送达课堂投影，由 teaching-turn 规则显式读取
        transferSignals: (snapshot.knowledgeMemory.globalBackground.transferSignals ?? []).slice(0, 8),
      },
      learningControlState: snapshot.learningControlState,
      ...(options.taskDifficulty ? { taskDifficulty: options.taskDifficulty } : {}),
      teachingHints: {
        promptEnhancement: snapshot.teachingHints.promptEnhancement,
        recommendedApproach: snapshot.teachingHints.recommendedApproach,
        emphasize: snapshot.teachingHints.emphasize,
        avoid: snapshot.teachingHints.avoid,
        // #183：画像判定的风险因子同样被裁掉，补回（与 avoid/emphasize 同源、同口径透传）
        riskFactors: snapshot.teachingHints.riskFactors,
      },
    };
  }

  toReplanProjection(snapshot: LearnerSnapshot): LearnerReplanProjection | null {
    const currentPath = snapshot.knowledgeMemory.currentPath;
    if (!currentPath) return null;

    return {
      path: {
        learningPathId: currentPath.learningPathId,
        pathTitle: currentPath.pathTitle,
        progress: currentPath.progress,
        currentPosition: {
          milestoneId: currentPath.currentPosition.milestoneId,
          stageNumber: currentPath.currentPosition.stageNumber,
          milestoneTitle: currentPath.currentPosition.milestoneTitle,
          taskId: currentPath.currentPosition.taskId,
          taskTitle: currentPath.currentPosition.taskTitle,
        },
      },
      mastery: {
        stableTaskIds: currentPath.taskMastery.filter((task) => task.masteryState === 'stable').map((task) => task.taskId),
        fragileTaskIds: currentPath.taskMastery.filter((task) => task.masteryState === 'fragile').map((task) => task.taskId),
        stableConcepts: snapshot.knowledgeMemory.globalSignals.masteredConcepts,
        fragileConcepts: snapshot.knowledgeMemory.globalSignals.fragileConcepts,
        strugglingConcepts: snapshot.knowledgeMemory.globalSignals.strugglingConcepts,
        severeStrugglingConcepts: snapshot.knowledgeMemory.globalSignals.severeStrugglingConcepts,
      },
      risk: {
        fatigueRisk: snapshot.dynamicState.fatigueRisk,
        recentTrend: snapshot.dynamicState.recentTrend,
        prerequisiteGaps: currentPath.prerequisiteGaps.map((gap) => ({
          conceptKey: gap.conceptKey,
          label: gap.label,
          severity: gap.severity,
        })),
      },
      evidence: {
        recentEvidence: currentPath.recentEvidence,
        milestoneStates: currentPath.milestoneProgress,
        taskMastery: currentPath.taskMastery,
      },
      signal: snapshot.replanSignal,
    };
  }
  /**
   * 规划投影：给**新建路径**用（此刻还没有 currentPath，只有该学习者的学习历史）。
   *
   * 动机：初始规划此前只有用户在 goal 阶段的自述（baseline/背景），**学习证据一律不参与**——
   * 于是首版路径的难度是"盲排"，同一个学习者第二次建路径时，之前踩过的坑不会影响新路径。
   * 这里把已有的学习证据（已稳/脆弱/挣扎的概念、阻塞地基、反复误解、指标与节奏）裁成
   * 一份有界投影，交给 path-planning 做难度校准。
   *
   * 无学习历史（全空）→ 返回 null：冷启动行为与之前完全一致，不注入噪声。
   */
  toPlanningProjection(snapshot: LearnerSnapshot): LearnerPlanningProjection | null {
    const signals = snapshot.knowledgeMemory.globalSignals;
    const background = snapshot.knowledgeMemory.globalBackground;
    const mastered = signals.masteredConcepts ?? [];
    const fragile = signals.fragileConcepts ?? [];
    const struggling = signals.strugglingConcepts ?? [];
    const blocked = background?.blockedFoundations ?? [];
    const confusions = background?.recurringConfusions ?? [];
    const ledgerSize = background?.conceptLedger?.length ?? 0;

    const hasLearningHistory = mastered.length + fragile.length + struggling.length + blocked.length
      + confusions.length + ledgerSize > 0;
    if (!hasLearningHistory) return null;

    return {
      hasLearningHistory: true,
      metrics: snapshot.dynamicState?.metrics
        ? {
            lss: snapshot.dynamicState.metrics.lss,
            ktl: snapshot.dynamicState.metrics.ktl,
            lf: snapshot.dynamicState.metrics.lf,
            lsb: snapshot.dynamicState.metrics.lsb,
          }
        : null,
      recommendedPacing: snapshot.dynamicState?.recommendedPacing ?? 'moderate',
      recentTrend: snapshot.dynamicState?.recentTrend ?? 'stable',
      fatigueRisk: snapshot.dynamicState?.fatigueRisk ?? 'low',
      paceMode: snapshot.learningControlState?.paceMode ?? 'steady',
      challengeLevelCap: snapshot.learningControlState?.challengeLevelCap ?? 'medium',
      masteredConcepts: mastered.slice(0, 8),
      fragileConcepts: fragile.slice(0, 8),
      strugglingConcepts: struggling.slice(0, 8),
      blockedFoundations: blocked.slice(0, 5),
      recurringConfusions: confusions.slice(0, 5).map((item) => ({
        concept: String(item.label || item.conceptKey || '').slice(0, 40),
        note: String(item.pattern || '').slice(0, 60),
        count: Number(item.count) || 0,
      })).filter((item) => item.concept),
      conceptLedgerSize: ledgerSize,
    };
  }
}

export const learnerProjectionService = new LearnerProjectionService();
