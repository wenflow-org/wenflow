/**
 * A10 采纳状态 composable：缓存 / 切 path 重置 / fail-open / 只认后端 accepted / 勾选语义。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, ref, type EffectScope, type Ref } from 'vue';
import { flushPromises } from '@vue/test-utils';

const aiMock = vi.hoisted(() => ({ list: vi.fn(), accept: vi.fn() }));
vi.mock('@/api/aiTeaching', () => ({
  aiTeachingAPI: { listAdoptableEmergentCandidates: aiMock.list, acceptEmergentCandidates: aiMock.accept },
}));

const toastMock = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('@/utils/toast', () => ({ toast: toastMock }));

import { aiTeachingAPI, type AdoptableEmergentCandidate } from '@/api/aiTeaching';
import {
  acceptSelectedEmergentCandidates,
  useEmergentCandidateAdoption,
  type EmergentAdoptionStore,
} from '../useEmergentCandidateAdoption';

function candidate(candidateId: string, state: 'pending' | 'accepted' = 'pending'): AdoptableEmergentCandidate {
  return {
    candidateId, label: `发现 ${candidateId}`, claim: `主张 ${candidateId}`, kind: 'new_knowledge_point',
    quote: `原话 ${candidateId}`, sessionId: 'sess-1', taskId: 'task-1',
    anchorKc: '成本曲线', anchorNodeId: 'node-cost', anchorNodeLabel: '成本曲线', state,
  };
}

const scopes: EffectScope[] = [];
function setup(source: Ref<string> | string, options: { autoLoad?: boolean } = {}): EmergentAdoptionStore {
  const scope = effectScope();
  scopes.push(scope);
  const store = scope.run(() => useEmergentCandidateAdoption(source, options));
  if (!store) throw new Error('scope did not return store');
  return store;
}

describe('useEmergentCandidateAdoption（A10 采纳状态）', () => {
  beforeEach(() => {
    aiMock.list.mockReset();
    aiMock.accept.mockReset();
    toastMock.success.mockReset();
    toastMock.warning.mockReset();
    toastMock.error.mockReset();
  });
  afterEach(() => {
    for (const scope of scopes.splice(0)) scope.stop();
  });

  it('autoLoad 拉取一次并缓存：重复 ensureLoaded / 重新打开不重复请求', async () => {
    aiMock.list.mockResolvedValue([candidate('c1'), candidate('c2')]);
    const store = setup(ref('path-1'), { autoLoad: true });
    await flushPromises();

    expect(aiMock.list).toHaveBeenCalledTimes(1);
    expect(aiMock.list).toHaveBeenCalledWith('path-1');
    expect(store.items.value.map((item) => item.candidateId)).toEqual(['c1', 'c2']);
    expect(store.loaded.value).toBe(true);
    expect(store.failed.value).toBe(false);

    await store.ensureLoaded();
    await store.ensureLoaded();
    expect(aiMock.list).toHaveBeenCalledTimes(1);
  });

  it('切 path 重置旧 items/勾选，并按新 path 重新拉取', async () => {
    aiMock.list.mockImplementation(async (id: string) => (id === 'path-1' ? [candidate('c1')] : [candidate('c2')]));
    const pathId = ref('path-1');
    const store = setup(pathId, { autoLoad: true });
    await flushPromises();
    store.toggle('c1');
    expect(store.selectedIds.value).toEqual(['c1']);

    pathId.value = 'path-2';
    await flushPromises();

    expect(aiMock.list).toHaveBeenLastCalledWith('path-2');
    expect(aiMock.list).toHaveBeenCalledTimes(2);
    expect(store.items.value.map((item) => item.candidateId)).toEqual(['c2']);
    expect(store.selectedIds.value).toEqual([]);
  });

  it('缺 API 成员 fail-open：空列表、不抛错；缺 accept 时勾选保持 pending', async () => {
    const api = aiTeachingAPI as unknown as Record<string, unknown>;
    const originalList = api.listAdoptableEmergentCandidates;
    const originalAccept = api.acceptEmergentCandidates;
    delete api.listAdoptableEmergentCandidates;
    try {
      const store = setup('path-1', { autoLoad: true });
      await flushPromises();
      expect(store.items.value).toEqual([]);
      expect(store.failed.value).toBe(false);
      expect(store.loaded.value).toBe(true);
    } finally {
      api.listAdoptableEmergentCandidates = originalList;
    }

    aiMock.list.mockResolvedValue([candidate('c1')]);
    const store = setup('path-1', { autoLoad: true });
    await flushPromises();
    store.toggle('c1');
    delete api.acceptEmergentCandidates;
    try {
      const outcome = await store.acceptSelected();
      expect(outcome).toMatchObject({ ok: false, requested: ['c1'], accepted: [] });
      expect(store.items.value[0].state).toBe('pending');
      expect(store.selectedIds.value).toEqual(['c1']);
    } finally {
      api.acceptEmergentCandidates = originalAccept;
    }
  });

  it('拉取失败 fail-open：failed 记账、空列表、不抛错；再次 ensureLoaded 可重试成功', async () => {
    aiMock.list.mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce([candidate('c1')]);
    const store = setup('path-1', { autoLoad: true });
    await flushPromises();

    expect(store.failed.value).toBe(true);
    expect(store.items.value).toEqual([]);
    expect(store.loaded.value).toBe(false);

    await store.ensureLoaded();
    await flushPromises();
    expect(aiMock.list).toHaveBeenCalledTimes(2);
    expect(store.failed.value).toBe(false);
    expect(store.items.value.map((item) => item.candidateId)).toEqual(['c1']);
  });

  it('toggle 只作用于 pending；accepted 不可勾选、不可重复点', async () => {
    aiMock.list.mockResolvedValue([candidate('c1'), candidate('c2', 'accepted')]);
    const store = setup('path-1', { autoLoad: true });
    await flushPromises();

    expect(store.pendingItems.value.map((item) => item.candidateId)).toEqual(['c1']);
    expect(store.acceptedItems.value.map((item) => item.candidateId)).toEqual(['c2']);
    store.toggle('c2');
    expect(store.selectedIds.value).toEqual([]);
    store.toggle('c1');
    expect(store.selectedIds.value).toEqual(['c1']);
    store.toggle('c1');
    expect(store.selectedIds.value).toEqual([]);
  });

  it('acceptSelected：只把后端 accepted 的标 accepted；部分成功保留未成功勾选，可重试', async () => {
    aiMock.list.mockResolvedValue([candidate('c1'), candidate('c2')]);
    aiMock.accept.mockResolvedValueOnce({ accepted: ['c1'] }).mockResolvedValueOnce({ accepted: ['c2'] });
    const store = setup('path-1', { autoLoad: true });
    await flushPromises();
    store.toggle('c1');
    store.toggle('c2');

    const partial = await store.acceptSelected();
    expect(aiMock.accept).toHaveBeenNthCalledWith(1, 'path-1', ['c1', 'c2']);
    expect(partial).toEqual({ ok: false, requested: ['c1', 'c2'], accepted: ['c1'] });
    expect(store.items.value.map((item) => item.state)).toEqual(['accepted', 'pending']);
    expect(store.selectedIds.value).toEqual(['c2']);

    const retried = await store.acceptSelected();
    expect(aiMock.accept).toHaveBeenNthCalledWith(2, 'path-1', ['c2']);
    expect(retried).toEqual({ ok: true, requested: ['c2'], accepted: ['c2'] });
    expect(store.items.value.map((item) => item.state)).toEqual(['accepted', 'accepted']);
    expect(store.selectedIds.value).toEqual([]);
  });

  it('超过 20 个勾选：按 20 分片 learner-accept，合并 accepted，全部标已采纳', async () => {
    const many = Array.from({ length: 21 }, (_, index) => candidate(`c${index + 1}`));
    aiMock.list.mockResolvedValue(many);
    aiMock.accept.mockImplementation(async (_pathId: string, ids: string[]) => ({ accepted: ids }));
    const store = setup('path-1', { autoLoad: true });
    await flushPromises();
    for (const item of many) store.toggle(item.candidateId);

    const outcome = await store.acceptSelected();
    expect(outcome.ok).toBe(true);
    expect(outcome.accepted).toHaveLength(21);
    expect(aiMock.accept).toHaveBeenCalledTimes(2);
    expect((aiMock.accept.mock.calls[0][1] as string[])).toHaveLength(20);
    expect(aiMock.accept.mock.calls[1][1]).toEqual(['c21']);
    expect(store.items.value.every((item) => item.state === 'accepted')).toBe(true);
    expect(store.selectedIds.value).toEqual([]);
  });

  it('分片中途失败：已成功分片标 accepted；失败分片保留 pending 勾选，ok=false（不伪造）', async () => {
    const many = Array.from({ length: 21 }, (_, index) => candidate(`c${index + 1}`));
    aiMock.list.mockResolvedValue(many);
    aiMock.accept
      .mockImplementationOnce(async (_pathId: string, ids: string[]) => ({ accepted: ids }))
      .mockRejectedValueOnce(new Error('second chunk down'));
    const store = setup('path-1', { autoLoad: true });
    await flushPromises();
    for (const item of many) store.toggle(item.candidateId);

    const outcome = await store.acceptSelected();
    expect(outcome.ok).toBe(false);
    expect(outcome.accepted).toHaveLength(20);
    expect(store.items.value.filter((item) => item.state === 'accepted')).toHaveLength(20);
    expect(store.items.value.find((item) => item.candidateId === 'c21')?.state).toBe('pending');
    expect(store.selectedIds.value).toEqual(['c21']);
  });

  it('acceptSelected 失败：不伪造 accepted、不清勾选、可再次提交', async () => {
    aiMock.list.mockResolvedValue([candidate('c1')]);
    aiMock.accept.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce({ accepted: ['c1'] });
    const store = setup('path-1', { autoLoad: true });
    await flushPromises();
    store.toggle('c1');

    const failed = await store.acceptSelected();
    expect(failed).toEqual({ ok: false, requested: ['c1'], accepted: [] });
    expect(store.items.value[0].state).toBe('pending');
    expect(store.selectedIds.value).toEqual(['c1']);
    expect(store.accepting.value).toBe(false);

    const ok = await store.acceptSelected();
    expect(ok.ok).toBe(true);
    expect(store.items.value[0].state).toBe('accepted');
    expect(store.selectedIds.value).toEqual([]);
  });

  it('acceptSelected 无勾选不发请求；accepted 不会被再次提交', async () => {
    aiMock.list.mockResolvedValue([candidate('c1', 'accepted'), candidate('c2')]);
    const store = setup('path-1', { autoLoad: true });
    await flushPromises();

    expect(await store.acceptSelected()).toEqual({ ok: true, requested: [], accepted: [] });
    expect(aiMock.accept).not.toHaveBeenCalled();
    store.toggle('c1');
    store.toggle('c2');
    await store.acceptSelected();
    expect(aiMock.accept).toHaveBeenCalledWith('path-1', ['c2']);
  });

  it('acceptSelectedEmergentCandidates：成功 toast.success；失败 toast.warning 且不抛；无勾选返回 null', async () => {
    aiMock.list.mockResolvedValue([candidate('c1')]);
    const okStore = setup('path-1', { autoLoad: true });
    await flushPromises();
    okStore.toggle('c1');
    aiMock.accept.mockResolvedValueOnce({ accepted: ['c1'] });
    const okOutcome = await acceptSelectedEmergentCandidates(okStore);
    expect(okOutcome?.ok).toBe(true);
    expect(toastMock.success).toHaveBeenCalledTimes(1);
    expect(toastMock.warning).not.toHaveBeenCalled();

    aiMock.list.mockResolvedValue([candidate('c2')]);
    const failStore = setup('path-1', { autoLoad: true });
    await flushPromises();
    failStore.toggle('c2');
    aiMock.accept.mockRejectedValueOnce(new Error('boom'));
    const failOutcome = await acceptSelectedEmergentCandidates(failStore);
    expect(failOutcome).toMatchObject({ ok: false, accepted: [] });
    expect(toastMock.warning).toHaveBeenCalledTimes(1);
    expect(failStore.items.value[0].state).toBe('pending');
    expect(failStore.selectedIds.value).toEqual(['c2']);

    expect(await acceptSelectedEmergentCandidates(null)).toBeNull();
    expect(await acceptSelectedEmergentCandidates(undefined)).toBeNull();
  });
});
