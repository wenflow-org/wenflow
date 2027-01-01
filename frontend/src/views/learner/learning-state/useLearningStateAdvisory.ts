/**
 * 学习状态页 AI 调控建议、诊断依据、预警与路径调整闭环（拆分自 V2LearningState.vue）。
 */
import { computed, nextTick, ref, watch, type Ref } from 'vue';
import { getActivePinia } from 'pinia';
import type { Router } from 'vue-router';
import request from '@/utils/api';
import { extractApiError } from '@/utils/apiError';
import { toast } from '@/utils/toast';
import { localStorageSafe } from '@/utils/storage';
import { learningAPI } from '@/api/learning';
import { aiTeachingAPI } from '@/api/aiTeaching';
import { useUserStore } from '@/stores/user';
import {
  adjustmentModeBlockReason,
  getReplanRecommendationText,
  replanModeForRecommendation,
  type ReplanSignalLike
} from '@/utils/replanSignal';
import { useLearningStatePathContext } from '../useLearningStatePathContext';
import type { LearningCurrentState, LearningStateWarning } from '../useLearningStateAuxLoads';
import { unwrap } from '../unwrap';
import { ADVISORY_ICONS } from './learningStateMetrics';

export interface DecisionOption {
  key: string;
  label: string;
  description?: string;
}

export interface DecisionCard {
  id: string;
  kind: 'path-adjust' | 'path-replanned' | 'kp-carryover' | 'concept-watch' | 'pace';
  captured: string;
  judgment: string;
  action: string;
  priority: 'high' | 'medium' | 'low' | 'info';
  at: string | null;
  pathId?: string | null;
  pathTitle?: string | null;
  sessionId?: string | null;
  recommendation?: string | null;
  body?: string;
  options?: DecisionOption[];
  advisory?: {
    targetStageNumber?: number;
    scope?: string;
    [key: string]: unknown;
  };
  mergedCount?: number;
}

interface GuidanceActionItem {
  title?: string;
  desc?: string;
  action?: string;
  to?: string;
}

interface GuidancePayload {
  copy?: { todayActions?: GuidanceActionItem[] } | null;
  review?: {
    source?: string | null;
    diagnosis?: {
      narrative?: string;
      insights?: Array<{ type: string; claim: string; action: string }>;
    } | null;
    calibration?: { n?: number; hitRate?: number | null } | null;
  } | null;
  decisions?: DecisionCard[];
  summary?: {
    path?: { pathId?: string | null; taskId?: string | null; taskTitle?: string | null; stageTitle?: string | null } | null;
  } | null;
}

interface AdjustPreview {
  cardId: string;
  recommendation: NonNullable<ReplanSignalLike['recommendation']>;
  rationale: string;
  scopeLabel: string;
  stageNumber?: number | null;
  fromStageNumber?: number | null;
}
interface ReplanPreviewPayload {
  status?: string;
  signal?: ReplanSignalLike | null;
  request?: { stageNumber?: number | null; fromStageNumber?: number | null; evidence?: { replanSignal?: ReplanSignalLike | null } } | null;
}
interface ReplanPreviewEnvelope extends ReplanPreviewPayload { data?: ReplanPreviewPayload }

const REPLAN_REASON: Record<string, string> = {
  reinforce: '根据课后建议，为下一阶段补强关键薄弱点',
  resequence: '根据课后建议，调整下一阶段顺序以降低理解风险',
  accelerate: '根据课后建议，压缩下一阶段以加快推进',
  slow_down: '根据课后建议，放慢下一阶段节奏'
};

const decisionKindMeta: Record<string, { label: string; cls: string }> = {
  'path-adjust': { label: '路径调整', cls: 'dec__tag--blue' },
  'path-replanned': { label: '路径调整', cls: 'dec__tag--purple' },
  'kp-carryover': { label: '课程延续', cls: 'dec__tag--cyan' },
  'concept-watch': { label: '持续关注', cls: 'dec__tag--amber' },
  'pace': { label: '节奏调控', cls: 'dec__tag--green' }
};

export function useLearningStateAdvisory(options: {
  router: Router;
  current: Ref<LearningCurrentState | null>;
  warnings: Ref<LearningStateWarning[]>;
  loadWarnings: () => Promise<unknown>;
}) {
  const { router, current, warnings, loadWarnings } = options;

  /* ---------- skill 引导与诊断 ---------- */
  const guidance = ref<GuidancePayload | null>(null);
  const guidanceLoadFailed = ref(false);
  const guidanceLoading = ref(false);
  const guidanceCopy = computed(() => guidance.value?.copy ?? null);

  const reviewDiagnosis = computed(() => guidance.value?.review?.diagnosis || null);
  const reviewSource = computed(() => guidance.value?.review?.source || null);
  const reviewNarrative = computed(() => reviewDiagnosis.value?.narrative || '');
  const reviewNarrativeDisplay = computed(() =>
    reviewNarrative.value.replace(/recentEvidence\s*为空/g, '近期课堂证据不足')
  );
  const reviewInsights = computed<Array<{ type: string; claim: string; action: string }>>(() =>
    Array.isArray(reviewDiagnosis.value?.insights) ? reviewDiagnosis.value.insights : []
  );
  const reviewCalibration = computed(() => guidance.value?.review?.calibration || null);
  const reviewReliabilityText = computed(() => {
    const c = reviewCalibration.value;
    if (!c || !c.n) return '';
    if (c.hitRate == null) return `参考过往 ${c.n} 次判断（样本偏少）`;
    return `参考过往 ${c.n} 次判断`;
  });
  const reviewLacksEvidence = computed(() => {
    const n = reviewNarrative.value;
    if (!n) return false;
    return /无法做出有证据支撑的判断|无法给出有证据支撑的判断|没有可依据的课堂证据|recentEvidence\s*为空/.test(n);
  });

  /* ---------- 学习调控 ---------- */
  const decisions = computed<DecisionCard[]>(() =>
    Array.isArray(guidance.value?.decisions) ? guidance.value.decisions : []
  );

  function decisionTime(at: string | null): string {
    if (!at) return '';
    const d = new Date(at);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  }

  const userStore = getActivePinia() ? useUserStore() : null;
  const DISMISS_KEY = 'learning_state_dismissed_advisories';
  const dismissStorageKey = (userId?: string | null) => (userId ? `${DISMISS_KEY}:${userId}` : DISMISS_KEY);
  const loadDismissedAdvisories = (userId?: string | null): string[] => {
    try { return JSON.parse(localStorageSafe.getItem(dismissStorageKey(userId)) || '[]') as string[]; } catch { return []; }
  };
  const dismissedAdvisories = ref<string[]>(loadDismissedAdvisories(userStore?.user?.id));
  if (userStore) {
    watch(() => userStore.user?.id, (uid) => {
      dismissedAdvisories.value = loadDismissedAdvisories(uid);
    });
  }

  const adjustPreview = ref<AdjustPreview | null>(null);
  const previewBusy = ref(false);
  const previewLoadingId = ref('');
  const previewError = ref('');
  const replanBusy = ref(false);
  const adjustError = ref('');
  const advisoryDone = ref('');

  function dismissDecision(card: DecisionCard) {
    if (!dismissedAdvisories.value.includes(card.id)) {
      dismissedAdvisories.value = [...dismissedAdvisories.value, card.id];
    }
    try { localStorageSafe.setItem(dismissStorageKey(userStore?.user?.id), JSON.stringify(dismissedAdvisories.value)); } catch { /* ignore */ }
    if (adjustPreview.value?.cardId === card.id) adjustPreview.value = null;
  }

  const pendingAdjust = computed(() =>
    decisions.value.filter((d) => d.kind === 'path-adjust' && !dismissedAdvisories.value.includes(d.id))
  );

  const { pathPolicies, loadPathsContext, currentLesson } = useLearningStatePathContext(
    () => String(guidance.value?.summary?.path?.pathId || '')
  );
  function ensurePathPolicies() { return loadPathsContext(); }
  watch(pendingAdjust, (cards) => { if (cards.length) void ensurePathPolicies(); });

  function cardAdjustBlockReason(card: DecisionCard): string {
    const policy = card.pathId ? pathPolicies.value[card.pathId] : undefined;
    return adjustmentModeBlockReason(policy ?? null, 'replan');
  }

  const autoHandled = computed(() =>
    decisions.value.filter((d) => d.kind === 'kp-carryover' || d.kind === 'concept-watch' || d.kind === 'pace')
  );
  const replannedRows = computed(() => decisions.value.filter((d) => d.kind === 'path-replanned'));
  const ctlLogRows = computed(() =>
    [...autoHandled.value, ...replannedRows.value].sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))
  );
  const LOG_VISIBLE = 3;
  const logExpanded = ref(false);
  const visibleLogRows = computed(() =>
    logExpanded.value ? ctlLogRows.value : ctlLogRows.value.slice(0, LOG_VISIBLE)
  );
  function ctlLogTag(card: DecisionCard): { label: string; cls: string } {
    if (card.kind === 'path-replanned') return { label: '已调整', cls: 'dec__tag--purple' };
    const meta = decisionKindMeta[card.kind];
    return { label: meta?.label || '已处理', cls: meta?.cls || '' };
  }

  const evidenceHint = computed(() => pendingAdjust.value[0]?.captured || '');
  const previewRecommendationText = computed(() =>
    adjustPreview.value ? getReplanRecommendationText(adjustPreview.value.recommendation) : ''
  );

  function adjustmentStageParams(card: DecisionCard): { stageNumber?: number; fromStageNumber?: number } {
    const stage = card.advisory?.targetStageNumber;
    if (typeof stage !== 'number' || !Number.isInteger(stage) || stage < 1) return {};
    return card.advisory?.scope === 'downstream_path' ? { fromStageNumber: stage } : { stageNumber: stage };
  }

  function adjustmentScopeLabel(card: DecisionCard) {
    const { fromStageNumber, stageNumber } = adjustmentStageParams(card);
    if (fromStageNumber) return `第 ${fromStageNumber} 阶段及之后的未完成阶段`;
    if (stageNumber) return `第 ${stageNumber} 阶段`;
    return '当前未完成阶段';
  }

  async function previewAdjust(card: DecisionCard) {
    if (!card.pathId || previewBusy.value) return;
    const blocked = cardAdjustBlockReason(card);
    if (blocked) {
      toast.info(`${blocked}，这次调整暂不能执行`);
      return;
    }
    previewBusy.value = true;
    previewLoadingId.value = card.id;
    previewError.value = '';
    adjustError.value = '';
    adjustPreview.value = null;
    try {
      const reason = REPLAN_REASON[card.recommendation || 'reinforce'] || '根据课后建议调整后续阶段';
      const response = await learningAPI.requestPathReplan(card.pathId, {
        triggerSource: 'ai-teaching',
        mode: replanModeForRecommendation(card.recommendation),
        reason,
        requireConfirmation: false,
        previewOnly: true,
        ...adjustmentStageParams(card),
        evidence: { advisoryAction: card.recommendation || 'reinforce', advisory: card.advisory || null }
      }) as unknown as ReplanPreviewEnvelope;
      const data = response?.data ?? response;
      const signal = data?.signal ?? data?.request?.evidence?.replanSignal ?? null;
      if (data?.status === 'no-signal' || signal?.recommendation === 'keep') {
        adjustPreview.value = {
          cardId: card.id,
          recommendation: 'keep',
          rationale: signal?.rationale || '当前不需要调整这条路径。',
          scopeLabel: '无需调整'
        };
      } else if (data?.status === 'awaiting-confirmation' || signal) {
        adjustPreview.value = {
          cardId: card.id,
          recommendation: signal?.recommendation
            || (card.recommendation as NonNullable<ReplanSignalLike['recommendation']>)
            || 'reinforce',
          rationale: signal?.rationale || '',
          scopeLabel: (() => {
            const from = data?.request?.fromStageNumber;
            const stage = data?.request?.stageNumber;
            if (typeof from === 'number' && from > 0) return `第 ${from} 阶段及之后的未完成阶段`;
            if (typeof stage === 'number' && stage > 0) return `第 ${stage} 阶段`;
            return adjustmentScopeLabel(card);
          })(),
          stageNumber: data?.request?.stageNumber ?? null,
          fromStageNumber: data?.request?.fromStageNumber ?? null
        };
      } else {
        previewError.value = '暂时没有可预览的调整方案，请打开路径查看安排。';
        return;
      }
      await nextTick();
      document.getElementById(`state-adjust-${card.id}`)?.focus();
    } catch {
      previewError.value = '调整方案暂时取不到，请稍后重试，或打开路径查看安排。';
    } finally {
      previewBusy.value = false;
      previewLoadingId.value = '';
    }
  }

  async function confirmAdjust(card: DecisionCard) {
    if (!card.pathId || replanBusy.value) return;
    const blocked = cardAdjustBlockReason(card);
    if (blocked) {
      toast.info(`${blocked}，这次调整暂不能执行`);
      return;
    }
    replanBusy.value = true;
    adjustError.value = '';
    const preview = adjustPreview.value?.cardId === card.id ? adjustPreview.value : null;
    const recommendation = preview?.recommendation || card.recommendation || 'reinforce';
    const previewStage = preview?.fromStageNumber
      ? { fromStageNumber: preview.fromStageNumber }
      : (preview?.stageNumber ? { stageNumber: preview.stageNumber } : null);
    try {
      const response = await request.post(`/learning/paths/${card.pathId}/replan`, {
        triggerSource: 'ai-teaching',
        mode: replanModeForRecommendation(recommendation),
        reason: REPLAN_REASON[recommendation] || '根据课后建议调整后续阶段',
        requireConfirmation: false,
        ...(previewStage || adjustmentStageParams(card)),
        evidence: { advisoryAction: recommendation, advisory: card.advisory || null }
      });
      const result = unwrap<{ status?: string }>(response);
      const target = `「${card.pathTitle || '当前路径'}」的${adjustmentScopeLabel(card)}`;
      if (result?.status === 'accepted') {
        advisoryDone.value = `已提交${target}的调整，可到路径详情查看进度。`;
      } else if (result?.status === 'redesigned-stage') {
        advisoryDone.value = `已调整${target}，已完成内容保留。`;
      } else {
        adjustError.value = '暂未确认调整结果，请到路径详情查看最新安排。';
        return;
      }
      if (card.sessionId) {
        void aiTeachingAPI.recordAdvisoryResponse(card.sessionId, 'adopt').catch(() => { /* 埋点失败静默 */ });
      }
      dismissDecision(card);
    } catch (e: unknown) {
      const info = extractApiError(e);
      if (info.status === 409 && info.code?.startsWith('PATH_MUTATION_HAS_')) {
        adjustError.value = '路径里还有未结束的课堂。请先到路径详情处理，再回来确认。';
      } else {
        adjustError.value = '调整未能完成。请稍后重试，或到路径详情查看安排。';
      }
    } finally {
      replanBusy.value = false;
    }
  }

  function jumpToAdjust(card: DecisionCard) {
    if (!card.pathId) return;
    router.push({ path: `/learning-path/${card.pathId}`, query: { adjust: 'ai' } });
  }

  function keepSuggestion(targetCard?: DecisionCard | Event) {
    const explicitCard = targetCard && typeof targetCard === 'object' && 'id' in targetCard
      ? (targetCard as DecisionCard)
      : undefined;
    const card = explicitCard || pendingAdjust.value[0];
    if (card) {
      dismissDecision(card);
      if (card.sessionId) {
        void aiTeachingAPI.recordAdvisoryResponse(card.sessionId, 'keep').catch(() => { /* 埋点失败静默 */ });
      }
      advisoryDone.value = '已保持原计划，这条调整不再出现在待确认里。';
      return;
    }
    advisoryDone.value = '好的，保持原计划，后续阶段不做改动。';
  }

  const guideActions = computed(() => {
    const list = guidanceCopy.value?.todayActions;
    const pathId = guidance.value?.summary?.path?.pathId || null;
    const lesson = currentLesson.value;
    const taskId = lesson?.id || guidance.value?.summary?.path?.taskId || null;
    const taskTitle = lesson?.title || guidance.value?.summary?.path?.taskTitle || '';
    const stageTitle = guidance.value?.summary?.path?.stageTitle || '';
    const currentFocus = taskTitle || stageTitle;
    const source: GuidanceActionItem[] = Array.isArray(list) ? [...list] : [];
    if (!pendingAdjust.value.length && !warnings.value.length) {
      const at = source.findIndex((item) => item?.to === 'continue-learning');
      if (at >= 0) {
        const preferred = { ...source[at] };
        if (currentFocus) { preferred.title = `继续「${currentFocus}」`; preferred.desc = ''; }
        source.splice(at, 1);
        source.unshift(preferred);
      } else if (taskId || currentFocus) {
        source.unshift({ title: currentFocus ? `继续「${currentFocus}」` : '继续学习', desc: '', action: '继续学习', to: 'continue-learning' });
      }
    }
    if (!source.length) return [];
    const resolve = (to?: string): string => {
      if (to === 'continue-learning') return taskId ? (pathId ? `/learn/${taskId}?pathId=${pathId}` : `/learn/${taskId}`) : (pathId ? `/learning-path/${pathId}` : '/dashboard');
      if (to === 'path-detail') return pathId ? `/learning-path/${pathId}` : '/learning-paths';
      if (to === 'learning-state') return '/learning-state';
      if (to === 'achievements') return '/user/achievements';
      if (to === 'create-goal') return '/goal-conversation';
      return '/dashboard';
    };
    const iconFor = (to?: string) => {
      if (to === 'path-detail') return { icon: ADVISORY_ICONS.layers, bg: 'color-mix(in srgb, var(--blue) 12%, transparent)', ink: 'var(--blue-deep)' };
      if (to === 'achievements') return { icon: ADVISORY_ICONS.medal2, bg: 'color-mix(in srgb, var(--accent) 13%, transparent)', ink: 'var(--purple-ink)' };
      if (to === 'create-goal') return { icon: ADVISORY_ICONS.plus, bg: 'color-mix(in srgb, var(--cyan) 14%, transparent)', ink: 'var(--wf-color-secondary-dark)' };
      if (to === 'learning-state') return { icon: ADVISORY_ICONS.bulb, bg: 'color-mix(in srgb, var(--amber) 16%, transparent)', ink: 'var(--amber-ink)' };
      if (to === 'continue-learning') return { icon: ADVISORY_ICONS.play, bg: 'var(--wf-color-success-bg)', ink: 'var(--green-ink)' };
      return { icon: ADVISORY_ICONS.home, bg: 'color-mix(in srgb, var(--blue) 12%, transparent)', ink: 'var(--blue-deep)' };
    };
    const seen = new Set<string>();
    return source
      .map((item) => ({ title: String(item?.title || '继续学习'), desc: String(item?.desc || ''), action: String(item?.action || '前往'), resolved: resolve(item?.to), ...iconFor(item?.to) }))
      .filter((a) => { if (seen.has(a.title) || a.resolved === '/learning-state') return false; seen.add(a.title); return true; })
      .slice(0, 1);
  });

  const advicePlan = computed(() => {
    const a = guideActions.value[0];
    return a ? [a.title, a.desc].filter(Boolean).join('——') : '';
  });

  const hasAdvisoryAction = computed(() =>
    !guidanceLoadFailed.value && !guidanceLoading.value && !reviewLacksEvidence.value
    && (pendingAdjust.value.length > 0 || guideActions.value.length > 0)
  );

  const warningRows = computed(() =>
    warnings.value.slice(0, 3).map((w) => {
      const isCritical = w.level === 'critical';
      return {
        title: w.title || '学习预警',
        message: w.message || w.suggestion || '',
        level: isCritical ? 'critical' : 'warning',
        bg: isCritical ? 'color-mix(in srgb, var(--red) 12%, transparent)' : 'color-mix(in srgb, var(--amber) 14%, transparent)',
        ink: isCritical ? 'var(--red-ink)' : 'var(--amber-ink)',
        icon: ADVISORY_ICONS.warn
      };
    })
  );

  const suggestionCards = computed(() => {
    const cards: Array<{ title: string; message: string; action?: string; level: string; bg: string; ink: string; icon: string; cta?: string; to?: string }> = [];
    const sug = current.value?.suggestion;
    if (sug?.message) {
      cards.push({ title: '节奏建议', message: String(sug.message).replace(/学习状态极佳/g, '学习状态精力充沛'), action: typeof sug.action === 'string' ? sug.action : '', level: sug.level || 'info', bg: 'color-mix(in srgb, var(--blue) 12%, transparent)', ink: 'var(--blue-deep)', icon: ADVISORY_ICONS.bulb, cta: '去调整', to: '/learning-paths' });
    }
    for (const w of warnings.value.slice(0, 3)) {
      const isCritical = w.level === 'critical';
      cards.push({ title: w.title || '学习预警', message: w.message || w.suggestion || '', level: isCritical ? 'critical' : 'warning', bg: isCritical ? 'color-mix(in srgb, var(--red) 12%, transparent)' : 'color-mix(in srgb, var(--amber) 14%, transparent)', ink: isCritical ? 'var(--red-ink)' : 'var(--amber-ink)', icon: ADVISORY_ICONS.warn });
    }
    return cards;
  });

  function loadGuidance() {
    guidanceLoading.value = true;
    guidanceLoadFailed.value = false;
    return request.get('/adaptive-guidance/copy', { params: { view: 'learning-state' } })
      .then((r) => { guidance.value = unwrap<GuidancePayload | null>(r); })
      .catch(() => { guidanceLoadFailed.value = true; })
      .finally(() => { guidanceLoading.value = false; });
  }

  async function retryAdvisory() {
    await Promise.allSettled([loadGuidance(), loadWarnings()]);
  }

  return {
    guidance, guidanceLoadFailed, guidanceLoading, guidanceCopy, loadGuidance, retryAdvisory,
    reviewDiagnosis, reviewSource, reviewNarrative, reviewNarrativeDisplay,
    reviewInsights, reviewCalibration, reviewReliabilityText, reviewLacksEvidence,
    decisions, decisionKindMeta, decisionTime,
    dismissedAdvisories, dismissDecision, pendingAdjust,
    pathPolicies, loadPathsContext, currentLesson, ensurePathPolicies, cardAdjustBlockReason,
    autoHandled, replannedRows, ctlLogRows, LOG_VISIBLE, logExpanded, visibleLogRows, ctlLogTag, evidenceHint,
    adjustPreview, previewBusy, previewLoadingId, previewError, replanBusy, adjustError,
    previewRecommendationText, adjustmentStageParams, adjustmentScopeLabel,
    previewAdjust, confirmAdjust, jumpToAdjust, advisoryDone, keepSuggestion,
    advicePlan, guideActions, hasAdvisoryAction, warningRows, suggestionCards,
  };
}
