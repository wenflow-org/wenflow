import { ref } from 'vue';
import request from '@/utils/api';
import { metricsAPI } from '@/api/metrics';
import { unwrap } from './unwrap';

export interface LearningStateSuggestion {
  message?: string;
  action?: string | Record<string, unknown> | null;
  level?: string;
}

export interface LearningCurrentState {
  lss?: number | null;
  ktl?: number | null;
  lf?: number | null;
  lsb?: number | null;
  mature?: boolean;
  verdict?: {
    fatigueRisk?: 'low' | 'medium' | 'high' | string;
    [key: string]: unknown;
  } | null;
  suggestion?: LearningStateSuggestion | null;
}

export interface LearningStateWarning {
  type?: string;
  level?: string;
  title?: string;
  message?: string;
  suggestion?: string;
}

export interface LearnerCenterSummary {
  profile?: {
    narrativeInsights?: {
      contentReceptionPattern?: string;
      practicePreferenceNote?: string;
      supportStyleNote?: string;
    } | null;
  } | null;
}

/** 学习状态页的辅助数据源（当前状态 / 预警 / 学习记录）：独立失败、可原地重试。
 *  2026-12-19 错误态走查抽出，避免主文件继续膨胀（文件上限 2851 行）。 */
export function useLearningStateAuxLoads() {
  const current = ref<LearningCurrentState | null>(null);
  const warnings = ref<LearningStateWarning[]>([]);
  const learnerCenter = ref<LearnerCenterSummary | null>(null);
  const currentLoadFailed = ref(false);
  const warningsLoadFailed = ref(false);
  const learnerCenterLoadFailed = ref(false);
  const warningsLoading = ref(false);
  const learnerCenterLoading = ref(false);
  const stateReloading = ref(false);
  const loadCurrentState = () => metricsAPI.getCurrentState()
    .then((v) => {
      current.value = (v && typeof v === 'object' ? (v as LearningCurrentState) : null);
      currentLoadFailed.value = false;
    })
    .catch(() => { currentLoadFailed.value = true; });
  const loadWarnings = () => {
    warningsLoading.value = true; warningsLoadFailed.value = false;
    return request.get('/state/warnings')
      .then((r) => {
        const w = unwrap<{ warnings?: LearningStateWarning[] } | LearningStateWarning[]>(r);
        if (Array.isArray(w)) warnings.value = w;
        else warnings.value = Array.isArray(w?.warnings) ? w.warnings : [];
      })
      .catch(() => { warningsLoadFailed.value = true; })
      .finally(() => { warningsLoading.value = false; });
  };
  const loadLearnerCenter = () => {
    learnerCenterLoading.value = true; learnerCenterLoadFailed.value = false;
    return request.get('/users/me/learner-center', { params: { scope: 'global' } })
      .then((r) => {
        const data = unwrap<LearnerCenterSummary | null>(r);
        learnerCenter.value = data && typeof data === 'object' ? data : null;
      })
      .catch(() => { learnerCenterLoadFailed.value = true; })
      .finally(() => { learnerCenterLoading.value = false; });
  };
  return {
    current, warnings, learnerCenter,
    currentLoadFailed, warningsLoadFailed, learnerCenterLoadFailed,
    warningsLoading, learnerCenterLoading, stateReloading,
    loadCurrentState, loadWarnings, loadLearnerCenter,
  };
}
