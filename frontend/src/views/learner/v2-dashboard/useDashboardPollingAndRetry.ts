import { computed, ref, watch, type ComputedRef, type Ref } from 'vue';
import { learningAPI } from '@/api/learning';
import { toast } from '@/utils/toast';
import { localStorageSafe } from '@/utils/storage';
import { buildGenerationRetryCopy, isDesignPollingActive } from '../learningPathProgress';
import { useSafePolling } from '@/composables/useSafePolling';
import { DISMISSED_ADVISORIES_KEY, type PathView } from './dashboardHelpers';

type LooseRecord = Record<string, unknown>;

export function useDashboardPollingAndRetry(options: {
  paths: Ref<LooseRecord[]>;
  primaryPath: ComputedRef<PathView | null>;
  guidance: Ref<LooseRecord | null>;
  userId: ComputedRef<string | undefined>;
  loadAll: () => Promise<void>;
}) {
  const { paths, primaryPath, guidance, userId, loadAll } = options;

  const retrying = ref(false);

  const pendingControl = computed<LooseRecord | null>(() => {
    const list = Array.isArray(guidance.value?.decisions) ? guidance.value.decisions : [];
    const uid = userId.value;
    const key = uid ? `${DISMISSED_ADVISORIES_KEY}:${uid}` : DISMISSED_ADVISORIES_KEY;
    let dismissed: string[] = [];
    try { dismissed = JSON.parse(localStorageSafe.getItem(key) || '[]'); } catch { /* ignore */ }
    return list.find((d) => {
      const rec = (d && typeof d === 'object' ? d : null) as { kind?: string; id?: string } | null;
      return rec?.kind === 'path-adjust' && (!rec.id || !dismissed.includes(rec.id));
    }) as LooseRecord | undefined ?? null;
  });

  const pathsNeedPolling = computed(() => paths.value.some((p) => {
    const lc = p.generationLifecycle as Parameters<typeof isDesignPollingActive>[0] & { phase?: string; status?: string } | undefined;
    if (!lc) return false;
    if (isDesignPollingActive(lc)) return true;
    return lc.phase === 'core' && (lc.status === 'queued' || lc.status === 'processing');
  }));

  const generationPolling = useSafePolling(
    async () => {
      paths.value = (await learningAPI.getPaths()) as unknown as LooseRecord[];
      if (!pathsNeedPolling.value) {
        generationPolling.stop();
        await loadAll();
      }
    },
    { interval: 25000, skipWhenHidden: true },
  );

  watch(pathsNeedPolling, (needs) => {
    if (needs) generationPolling.start();
    else generationPolling.stop();
  }, { immediate: true });

  const retryCopy = computed(() => buildGenerationRetryCopy(primaryPath.value?.retryType, primaryPath.value?.errorText));

  async function doRetry() {
    if (retrying.value || !primaryPath.value || primaryPath.value.generating) return;
    retrying.value = true;
    try {
      if (primaryPath.value.retryType === 'stage_design') {
        await learningAPI.retryPathEnrichment(primaryPath.value.id);
      } else {
        await learningAPI.retryPathGeneration(primaryPath.value.id);
      }
      toast.info(retryCopy.value.submitted);
      await loadAll();
    } catch {
      toast.error(retryCopy.value.submitError);
    } finally {
      retrying.value = false;
    }
  }

  return {
    pathsNeedPolling,
    retryCopy,
    retrying,
    doRetry,
    pendingControl,
  };
}
