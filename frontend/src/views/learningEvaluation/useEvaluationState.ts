/**
 * LearningEvaluationPage 状态与降级判定（拆分自页面 SFC，行为不变）。
 */
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { SessionDetail, WrapupArtifact } from '@/api/aiTeaching';
import { resolveClosureGateCopy } from '@/views/learner/closureGate';
import { isProjectionMode } from '@/utils/projection';

/* 头部按钮与窄屏 ⋮ 菜单、两条加载路径各写一份的提示，收成单源避免改一处漏一处 */
export const EXPORT_PDF_LABEL = '打印或另存为 PDF';
export const EVAL_NOT_FOUND_MSG = '未找到该会话评估结果';

export function useEvaluationState() {
  const route = useRoute();
  const router = useRouter();

  const taskId = computed(() => route.params.taskId as string);
  const sessionId = computed(() => route.params.sessionId as string);

  const learningPathDetailBasePath = computed(() => '/learning-path');
  const learningPathsPath = computed(() => '/learning-paths');
  const learnBasePath = computed(() => '/learn');

  const loading = ref(true);
  const error = ref('');
  /** 课次是否已结算（见 probeTaskCompleted）：已结算则不再递「完成任务」入口 */
  const taskCompleted = ref(false);
  /** 路径里的下一节任务（已结算且有后续课时时直通进入） */
  const nextTask = ref<{ id: string; title: string; pathId: string } | null>(null);
  /** 结算失败时继续轮询：后端每 2 分钟自动重结算一次（预算 ≤3），前端不再让用户「重新进入」空等 */
  const finalizationRetrying = ref(false);
  const sessionDetail = ref<SessionDetail | null>(null);
  const reportRef = ref<HTMLElement | null>(null);
  const exportingImage = ref(false);
  const completeTaskBusy = ref(false);
  /** 结算门禁（末问未答/小测未闭合/契约未达）时的可执行提示；null 表示无阻断。
   *  与课堂页共用同一份 code → 文案映射（见 views/learner/closureGate.ts）。 */
  const settleBlocked = ref<{ code: string; title: string; message: string } | null>(null);
  const settleBlockedCopy = computed(() => (settleBlocked.value ? resolveClosureGateCopy(settleBlocked.value.code) : null));
  const subjectiveDifficulty = ref<number | undefined>(undefined);

  const wrapup = computed<WrapupArtifact>(() => {
    return sessionDetail.value?.wrapup || {
      status: 'summary-only',
      sources: { summary: 'fallback', evaluation: 'failed' },
      summary: {
        topicSummary: '本次会话未正常结束，没有生成学习总结。',
        knowledgeSummary: '未生成知识点评估。',
        practiceAdvice: '完成一次完整的课堂学习后即可查看练习建议。',
        learningEvaluation: '未生成学习评价。',
        knowledgeItems: [],
        keyTakeaways: [],
        actionPlan: [],
        evaluationHighlights: null,
        metricInterpretation: {
          session: '未生成本节课堂表现。',
          longTerm: '未生成长期状态评估。'
        },
        summaryVersion: 'v2'
      },
      evaluation: null,
      progress: {
        newlyMastered: [],
        movedToReview: [],
        stillLearning: [],
        unchangedMastered: []
      },
      evidence: {
        turnCount: 0,
        avgUnderstanding: null,
        avgEngagement: null,
        dominantCognitiveLevel: null,
        lastCognitiveLevel: null,
        topConfusionPoints: [],
        emotionalSignals: { positive: 0, neutral: 0, frustrated: 0, confused: 0 },
        completionCandidateSeen: false
      }
    };
  });

  const knowledgePoints = computed(() => sessionDetail.value?.knowledgePoints || []);
  const evaluationDegraded = computed(() => {
    const currentWrapup = sessionDetail.value?.wrapup;
    if (!currentWrapup) return true;
    return currentWrapup?.evaluationSource === 'failed'
      || currentWrapup?.evaluationSource === 'unavailable'
      || currentWrapup?.sources?.evaluation === 'failed'
      || currentWrapup?.sources?.evaluation === 'unavailable';
  });
  const isTimeoutFallback = computed(() => sessionDetail.value?.wrapup?.sources?.summary === 'timeout-fallback');
  /** 总结本体退化（占位/兜底文案）：与 evaluation 降级并列的横幅触发条件 */
  const wrapupSummaryDegraded = computed(() => {
    const w = sessionDetail.value?.wrapup;
    if (!w) return false;
    return w.status === 'summary-only'
      || w.sources?.summary === 'fallback'
      || w.summarySource === 'fallback';
  });
  /** 重试入口：仅完结会话且产物确实退化时给出（守卫在后端还有一层同源判定） */
  const canRetryWrapup = computed(() => {
    const detail = sessionDetail.value;
    if (!detail?.wrapup) return false;
    return detail.status === 'completed' && (wrapupSummaryDegraded.value || evaluationDegraded.value);
  });
  /** 终态未完成（failed/discarded/superseded，2026-11-05 UX 审计）：这类错误态走 error
      分支渲染（shouldContinuePolling 置 error），降级横幅整块被 v-else-if 遮住——「重试」
      在此只会重拉同一空态（无生成类请求），据此在 error 分支明示并撤下重试按钮 */
  const terminalIncompleteSession = computed(() => {
    const detail = sessionDetail.value;
    return !!detail && !detail.wrapup && ['failed', 'discarded', 'superseded'].includes(detail.status);
  });
  const canSubmitSessionFeedback = computed(() => !isProjectionMode());
  const mainDialogueMessages = computed(() => (sessionDetail.value?.messages || []).filter((message) => message.role === 'user' || message.role === 'assistant'));

  return {
    route, router, taskId, sessionId,
    learningPathDetailBasePath, learningPathsPath, learnBasePath,
    loading, error, taskCompleted, nextTask, finalizationRetrying, sessionDetail,
    reportRef, exportingImage, completeTaskBusy, settleBlocked, settleBlockedCopy,
    subjectiveDifficulty, wrapup, knowledgePoints, evaluationDegraded,
    isTimeoutFallback, wrapupSummaryDegraded, canRetryWrapup,
    terminalIncompleteSession, canSubmitSessionFeedback, mainDialogueMessages,
  };
}
