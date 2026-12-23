/**
 * A10（学习者决定版）：课堂补充发现（emergent candidates）的学习者采纳状态。
 *
 * 读：GET /api/ai-teaching/emergent-candidates/adoptable?pathId= → { items:[...] }
 * 写：POST /api/ai-teaching/emergent-candidates/learner-accept { pathId, candidateIds } → { accepted }
 *
 * 口径：
 * - 只有学习者显式勾选且后端 learner-accept 返回的候选才标 accepted（失败绝不伪造已采纳）；
 * - fail-open：接口缺失 / 请求失败 → 空列表、不抛错、不阻塞课后页与路径调整；
 * - 按 pathId 缓存已拉取结果（重复打开弹窗不重复请求）；切 path 重置全部状态。
 */
import { computed, ref, watch, type ComputedRef, type InjectionKey, type Ref } from 'vue';
import { aiTeachingAPI, type AdoptableEmergentCandidate } from '@/api/aiTeaching';
import { toast } from '@/utils/toast';

export type EmergentPathIdSource = string | { readonly value: string } | (() => string);

export interface EmergentAcceptOutcome {
  /** 请求的 pending 是否全部被后端接受 */
  ok: boolean;
  requested: string[];
  accepted: string[];
}

export interface EmergentAdoptionStore {
  items: Ref<AdoptableEmergentCandidate[]>;
  pendingItems: ComputedRef<AdoptableEmergentCandidate[]>;
  acceptedItems: ComputedRef<AdoptableEmergentCandidate[]>;
  selectedIds: Ref<string[]>;
  loading: Ref<boolean>;
  loaded: Ref<boolean>;
  failed: Ref<boolean>;
  accepting: Ref<boolean>;
  ensureLoaded: (force?: boolean) => Promise<void>;
  toggle: (candidateId: string) => void;
  acceptSelected: () => Promise<EmergentAcceptOutcome>;
  reset: () => void;
}

/** 路径调整弹窗由 usePathAdjust provide 采纳状态、PathAdjustDialog inject 读取（无需父页面新接线）。 */
export const EMERGENT_ADOPTION_KEY: InjectionKey<EmergentAdoptionStore> = Symbol('emergent-adoption');

function pathIdOf(source: EmergentPathIdSource | undefined): string {
  if (typeof source === 'string') return source.trim();
  if (typeof source === 'function') return String(source() || '').trim();
  return String(source?.value || '').trim();
}

/** 容忍 mock / 旧后端字段缺省：只保留可用条目，非法条目丢弃（不做语义推断）。 */
export function normalizeAdoptableCandidates(raw: unknown): AdoptableEmergentCandidate[] {
  const list = Array.isArray(raw) ? raw : [];
  const out: AdoptableEmergentCandidate[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Partial<AdoptableEmergentCandidate>;
    const candidateId = typeof item.candidateId === 'string' ? item.candidateId.trim() : '';
    const label = typeof item.label === 'string' ? item.label.trim() : (typeof item.claim === 'string' ? item.claim.trim() : '');
    if (!candidateId || !label) continue;
    const text = (value: unknown) => (typeof value === 'string' ? value : '');
    const nullable = (value: unknown) => (typeof value === 'string' && value.trim() ? value : null);
    out.push({
      candidateId, label,
      claim: text(item.claim), kind: text(item.kind), quote: text(item.quote),
      sessionId: text(item.sessionId), taskId: nullable(item.taskId),
      anchorKc: nullable(item.anchorKc), anchorNodeId: nullable(item.anchorNodeId), anchorNodeLabel: nullable(item.anchorNodeLabel),
      state: item.state === 'accepted' ? 'accepted' : 'pending',
    });
  }
  return out;
}

export function useEmergentCandidateAdoption(
  pathIdSource: EmergentPathIdSource,
  options: { autoLoad?: boolean } = {}
): EmergentAdoptionStore {
  const pathId = computed(() => pathIdOf(pathIdSource));
  const items = ref<AdoptableEmergentCandidate[]>([]);
  const selectedIds = ref<string[]>([]);
  const loading = ref(false);
  const loaded = ref(false);
  const failed = ref(false);
  const accepting = ref(false);
  let loadedFor = '';
  let inFlight: Promise<void> | null = null;
  let requestSeq = 0;

  const pendingItems = computed(() => items.value.filter((item) => item.state !== 'accepted'));
  const acceptedItems = computed(() => items.value.filter((item) => item.state === 'accepted'));

  function reset() {
    requestSeq += 1;
    inFlight = null;
    loadedFor = '';
    items.value = [];
    selectedIds.value = [];
    loading.value = false;
    loaded.value = false;
    failed.value = false;
    accepting.value = false;
  }

  /** 拉取当前 path 的 adoptable（已成功加载则走缓存；force=true 时重拉）。永不抛错。 */
  async function ensureLoaded(force = false): Promise<void> {
    const id = pathId.value;
    if (!id) return;
    if (inFlight) return inFlight;
    if (!force && loaded.value && loadedFor === id) return;
    const loader = aiTeachingAPI.listAdoptableEmergentCandidates;
    if (typeof loader !== 'function') {
      // 旧后端 / 测试 mock 缺成员：按空处理，不报错、不阻塞。
      loadedFor = id;
      loaded.value = true;
      items.value = [];
      return;
    }
    const seq = ++requestSeq;
    loading.value = true;
    failed.value = false;
    const request = (async () => {
      try {
        const list = await loader.call(aiTeachingAPI, id);
        if (seq !== requestSeq || pathId.value !== id) return; // 切 path 后的迟到响应丢弃
        items.value = normalizeAdoptableCandidates(list);
        loadedFor = id;
        loaded.value = true;
        const pending = new Set(items.value.filter((item) => item.state !== 'accepted').map((item) => item.candidateId));
        selectedIds.value = selectedIds.value.filter((candidateId) => pending.has(candidateId));
      } catch {
        // fail-open：不弹错、不阻塞；API 层通常已兜底返回 []，若抛出则记 failed 且不置 loaded（下次 ensureLoaded 可重试）。
        if (seq !== requestSeq || pathId.value !== id) return;
        failed.value = true;
        items.value = [];
      } finally {
        if (seq === requestSeq) {
          loading.value = false;
          inFlight = null;
        }
      }
    })();
    inFlight = request;
    return request;
  }

  /** 勾选 / 取消一条 pending；accepted 或不存在的一律忽略（不可重复点）。 */
  function toggle(candidateId: string) {
    if (!candidateId || accepting.value) return;
    if (!pendingItems.value.some((item) => item.candidateId === candidateId)) return;
    selectedIds.value = selectedIds.value.includes(candidateId)
      ? selectedIds.value.filter((id) => id !== candidateId)
      : [...selectedIds.value, candidateId];
  }

  /** 把当前勾选的 pending 交给后端 learner-accept。永不抛错；只有后端 accepted 的才会标 accepted。 */
  async function acceptSelected(): Promise<EmergentAcceptOutcome> {
    const id = pathId.value;
    const requested = selectedIds.value.filter((candidateId) => pendingItems.value.some((item) => item.candidateId === candidateId));
    if (!requested.length) return { ok: true, requested: [], accepted: [] };
    if (!id || accepting.value) return { ok: false, requested, accepted: [] };
    const accepter = aiTeachingAPI.acceptEmergentCandidates;
    if (typeof accepter !== 'function') return { ok: false, requested, accepted: [] };
    accepting.value = true;
    const acceptedAll: string[] = [];
    let failed = false;
    try {
      // 后端路由单次最多 20 个 candidateIds（契约未写明）；超过 20 时按 20 分片，避免整批 400。
      for (let i = 0; i < requested.length; i += 20) {
        const chunk = requested.slice(i, i + 20);
        try {
          const result = await accepter.call(aiTeachingAPI, id, chunk);
          if (pathId.value !== id) break;
          const acceptedSet = new Set(Array.isArray(result?.accepted) ? result.accepted : []);
          for (const candidateId of chunk) if (acceptedSet.has(candidateId)) acceptedAll.push(candidateId);
        } catch {
          failed = true; // 已成功的分片保留 accepted；失败分片留待重试（fail-open，不伪造）
          break;
        }
      }
      if (pathId.value !== id) return { ok: false, requested, accepted: [] };
      if (acceptedAll.length) {
        const acceptedSet = new Set(acceptedAll);
        items.value = items.value.map((item) => (acceptedSet.has(item.candidateId) ? { ...item, state: 'accepted' as const } : item));
        selectedIds.value = selectedIds.value.filter((candidateId) => !acceptedSet.has(candidateId));
      }
      return { ok: !failed && acceptedAll.length === requested.length, requested, accepted: acceptedAll };
    } catch {
      return { ok: false, requested, accepted: acceptedAll };
    } finally {
      accepting.value = false;
    }
  }

  watch(pathId, () => {
    reset();
    if (options.autoLoad && pathId.value) void ensureLoaded();
  }, { immediate: true });

  return { items, pendingItems, acceptedItems, selectedIds, loading, loaded, failed, accepting, ensureLoaded, toggle, acceptSelected, reset };
}

/**
 * 调整提交前（submitAdjust 的 reshape/auto、confirmAiAdvice）调用：把勾选的 pending 先 learner-accept。
 * 失败只 toast 提示、不抛出、不阻断原调整；未成功返回的候选不会被标 accepted。
 */
export async function acceptSelectedEmergentCandidates(
  store: EmergentAdoptionStore | null | undefined
): Promise<EmergentAcceptOutcome | null> {
  if (!store || store.selectedIds.value.length === 0) return null;
  let outcome: EmergentAcceptOutcome | null = null;
  try {
    outcome = await store.acceptSelected();
  } catch {
    outcome = null;
  }
  if (outcome?.ok && outcome.accepted.length) {
    toast.success('已纳入课堂补充发现，会在这次路径调整中生效');
  } else {
    toast.warning('课堂补充发现暂未能纳入，本次调整仍会继续');
  }
  return outcome;
}
