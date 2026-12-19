/* eslint-disable @typescript-eslint/no-explicit-any -- 动态 JSON 响应与主文件既有宽松类型同口径 */
import { ref } from 'vue';
import request from '@/utils/api';
import { metricsAPI } from '@/api/metrics';
import { unwrap } from './unwrap';

/** 学习状态页的辅助数据源（当前状态 / 预警 / 学习记录）：独立失败、可原地重试。
 *  2026-12-19 错误态走查抽出，避免主文件继续膨胀（文件上限 2851 行）。 */
export function useLearningStateAuxLoads() {
  const current = ref<Record<string, any> | null>(null);
  const warnings = ref<Array<Record<string, any>>>([]);
  const learnerCenter = ref<Record<string, any> | null>(null);
  const currentLoadFailed = ref(false);
  const warningsLoadFailed = ref(false);
  const learnerCenterLoadFailed = ref(false);
  const warningsLoading = ref(false);
  const learnerCenterLoading = ref(false);
  const stateReloading = ref(false);
  const loadCurrentState = () => metricsAPI.getCurrentState()
    .then((v) => { current.value = v as Record<string, any> | null; currentLoadFailed.value = false; })
    .catch(() => { currentLoadFailed.value = true; });
  const loadWarnings = () => {
    warningsLoading.value = true; warningsLoadFailed.value = false;
    return request.get('/state/warnings')
      .then((r) => {
        const w = unwrap<{ warnings?: Array<Record<string, any>> }>(r);
        warnings.value = w?.warnings ?? (Array.isArray(w) ? (w as unknown as Array<Record<string, any>>) : []);
      })
      .catch(() => { warningsLoadFailed.value = true; })
      .finally(() => { warningsLoading.value = false; });
  };
  const loadLearnerCenter = () => {
    learnerCenterLoading.value = true; learnerCenterLoadFailed.value = false;
    return request.get('/users/me/learner-center', { params: { scope: 'global' } })
      .then((r) => { learnerCenter.value = unwrap(r) as Record<string, any>; })
      .catch(() => { learnerCenterLoadFailed.value = true; })
      .finally(() => { learnerCenterLoading.value = false; });
  };
  return { current, warnings, learnerCenter, currentLoadFailed, warningsLoadFailed, learnerCenterLoadFailed, warningsLoading, learnerCenterLoading, stateReloading, loadCurrentState, loadWarnings, loadLearnerCenter };
}
