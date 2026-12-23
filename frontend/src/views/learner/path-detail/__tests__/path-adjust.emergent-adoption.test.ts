/**
 * A10：usePathAdjust 接线（不渲染弹窗本体）——
 * - 打开 reshape/auto 才拉 adoptable（缓存、切 path 重置、rebuild-all 不拉不 accept）；
 * - submitAdjust（reshape/auto）与 confirmAiAdvice 前先 learner-accept 勾选的 pending；
 * - accept 失败 fail-open：提示、不阻断原调整、不把候选当已采纳；
 * - 不把 candidateIds 塞进 replan/regenerate 请求（后端 auto 带入已 accepted）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, ref } from 'vue';

const toastMock = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('@/utils/toast', () => ({ toast: toastMock }));

const learningMock = vi.hoisted(() => ({
  regeneratePath: vi.fn(),
  requestPathReplan: vi.fn(),
  abandonOpenSessions: vi.fn(),
}));
vi.mock('@/api/learning', () => ({ learningAPI: learningMock }));

const aiMock = vi.hoisted(() => ({ list: vi.fn(), accept: vi.fn() }));
vi.mock('@/api/aiTeaching', () => ({
  aiTeachingAPI: { listAdoptableEmergentCandidates: aiMock.list, acceptEmergentCandidates: aiMock.accept },
}));

import type { AdoptableEmergentCandidate } from '@/api/aiTeaching';
import type { PathAdjust } from '../usePathAdjust';
import { usePathAdjust } from '../usePathAdjust';
import type { PathDetailRecord, PathStageRow } from '../types';

type Mode = 'reshape' | 'auto' | 'rebuild' | null;

function candidate(candidateId: string, state: 'pending' | 'accepted' = 'pending'): AdoptableEmergentCandidate {
  return {
    candidateId, label: `发现 ${candidateId}`, claim: `主张 ${candidateId}`, kind: 'new_knowledge_point',
    quote: `原话 ${candidateId}`, sessionId: 'sess-1', taskId: 'task-1',
    anchorKc: '成本曲线', anchorNodeId: 'node-cost', anchorNodeLabel: '成本曲线', state,
  };
}

const Host = defineComponent({
  setup() {
    const pathId = ref('path-1');
    const path = ref<PathDetailRecord | null>(null);
    const stages = ref<PathStageRow[]>([]);
    const hasLearningProgress = ref(true);
    const adjust = usePathAdjust({
      pathId, path, stages, hasLearningProgress,
      load: vi.fn(async () => {}),
      schedulePoll: vi.fn(),
      refreshRollbackAvailability: vi.fn(async () => {}),
    });
    function openMode(mode: Mode) { adjust.adjustDialogOpen.value = true; adjust.adjustMode.value = mode; }
    function closeDialog() { adjust.adjustDialogOpen.value = false; }
    function setPathId(id: string) { pathId.value = id; }
    return { adjust, openMode, closeDialog, setPathId };
  },
  template: '<div />',
});

type HostVm = { adjust: PathAdjust; openMode: (mode: Mode) => void; closeDialog: () => void; setPathId: (id: string) => void };

function mountHost() {
  const w = mount(Host);
  return { w, vm: w.vm as unknown as HostVm };
}

describe('usePathAdjust × A10 课堂补充发现', () => {
  beforeEach(() => {
    aiMock.list.mockReset();
    aiMock.accept.mockReset();
    learningMock.regeneratePath.mockReset();
    learningMock.requestPathReplan.mockReset();
    toastMock.success.mockReset();
    toastMock.warning.mockReset();
    toastMock.info.mockReset();
    toastMock.error.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('整形提交：先 learner-accept 勾选的 pending，再 regeneratePath；请求不带 candidateIds', async () => {
    aiMock.list.mockResolvedValue([candidate('c1'), candidate('c2')]);
    aiMock.accept.mockResolvedValue({ accepted: ['c1'] });
    learningMock.regeneratePath.mockResolvedValue({ success: true, data: { status: 'awaiting-confirmation' } });
    const { w, vm } = mountHost();

    vm.openMode('reshape');
    await flushPromises();
    expect(aiMock.list).toHaveBeenCalledWith('path-1');

    const store = vm.adjust.emergentAdoption;
    store.toggle('c1');
    vm.adjust.adjustText.value = '把理论换成实操';
    await vm.adjust.submitAdjust();

    expect(aiMock.accept).toHaveBeenCalledWith('path-1', ['c1']);
    expect(aiMock.accept.mock.invocationCallOrder[0]).toBeLessThan(learningMock.regeneratePath.mock.invocationCallOrder[0]);
    expect(learningMock.regeneratePath).toHaveBeenCalledTimes(1);
    const [pid, text, payload] = learningMock.regeneratePath.mock.calls[0] as [string, string, Record<string, unknown>];
    expect(pid).toBe('path-1');
    expect(text).toBe('把理论换成实操');
    expect(payload).not.toHaveProperty('candidateIds');
    expect(store.items.value.map((item) => item.state)).toEqual(['accepted', 'pending']);
    expect(store.selectedIds.value).toEqual([]);
    expect(toastMock.success).toHaveBeenCalledWith('已纳入课堂补充发现，会在这次路径调整中生效');
    w.unmount();
  });

  it('learner-accept 失败 fail-open：提示但不阻断原调整；候选保持 pending、勾选保留', async () => {
    aiMock.list.mockResolvedValue([candidate('c1')]);
    aiMock.accept.mockRejectedValue(new Error('boom'));
    learningMock.regeneratePath.mockResolvedValue({ success: true, data: { status: 'awaiting-confirmation' } });
    const { w, vm } = mountHost();

    vm.openMode('reshape');
    await flushPromises();
    const store = vm.adjust.emergentAdoption;
    store.toggle('c1');
    vm.adjust.adjustText.value = '重排未学部分';
    await vm.adjust.submitAdjust();

    expect(aiMock.accept).toHaveBeenCalledWith('path-1', ['c1']);
    expect(learningMock.regeneratePath).toHaveBeenCalledTimes(1);
    expect(toastMock.warning).toHaveBeenCalledWith('课堂补充发现暂未能纳入，本次调整仍会继续');
    expect(store.items.value[0].state).toBe('pending');
    expect(store.selectedIds.value).toEqual(['c1']);
    w.unmount();
  });

  it('rebuild-all：不拉 adoptable、不展示/不 accept；regeneratePath 仍走 rebuild-all', async () => {
    aiMock.list.mockResolvedValue([candidate('c1')]);
    learningMock.regeneratePath.mockResolvedValue({ success: true, message: '已开始重建' });
    const { w, vm } = mountHost();

    vm.openMode('rebuild');
    await flushPromises();
    expect(aiMock.list).not.toHaveBeenCalled();
    expect(vm.adjust.emergentAdoption.items.value).toEqual([]);

    vm.adjust.adjustText.value = '';
    await vm.adjust.submitAdjust();
    expect(aiMock.accept).not.toHaveBeenCalled();
    expect(learningMock.regeneratePath).toHaveBeenCalledWith('path-1', '', { mode: 'rebuild-all' });
    w.unmount();
  });

  it('auto：预览前 accept 勾选；确认 AI 建议前 accept 新勾选；两次 replan 均不带 candidateIds', async () => {
    aiMock.list.mockResolvedValue([candidate('c1'), candidate('c2')]);
    aiMock.accept.mockResolvedValueOnce({ accepted: ['c1'] }).mockResolvedValueOnce({ accepted: ['c2'] });
    learningMock.requestPathReplan.mockResolvedValueOnce({
      success: true,
      data: {
        status: 'awaiting-confirmation',
        signal: { shouldSuggest: true, recommendation: 'resequence', priority: 'medium', scope: 'next_milestone', rationale: '卡点明显', reasonCodes: [] },
        request: { reason: '最近学得吃力', stageNumber: 2 },
      },
    }).mockResolvedValueOnce({ success: true, data: { status: 'redesigned-stage' } });
    const { w, vm } = mountHost();

    vm.openMode('auto');
    await flushPromises();
    const store = vm.adjust.emergentAdoption;
    store.toggle('c1');
    vm.adjust.adjustText.value = '最近学得吃力';
    await vm.adjust.submitAdjust();

    expect(aiMock.accept).toHaveBeenNthCalledWith(1, 'path-1', ['c1']);
    expect(learningMock.requestPathReplan).toHaveBeenCalledTimes(1);
    const first = learningMock.requestPathReplan.mock.calls[0][1] as Record<string, unknown>;
    expect(first).toMatchObject({ mode: 'overwrite', reason: '最近学得吃力', triggerSource: 'system', previewOnly: true });
    expect(first).not.toHaveProperty('candidateIds');
    expect(vm.adjust.aiAdvice.value?.signal?.recommendation).toBe('resequence');
    expect(store.items.value[0].state).toBe('accepted');

    store.toggle('c2');
    await vm.adjust.confirmAiAdvice();
    await new Promise((resolve) => setTimeout(resolve, 1600)); // 让 confirm 后的 load 定时器落地

    expect(aiMock.accept).toHaveBeenNthCalledWith(2, 'path-1', ['c2']);
    expect(learningMock.requestPathReplan).toHaveBeenCalledTimes(2);
    const second = learningMock.requestPathReplan.mock.calls[1][1] as Record<string, unknown>;
    expect(second).toMatchObject({ mode: 'overwrite', reason: '最近学得吃力', triggerSource: 'system', requireConfirmation: false, stageNumber: 2 });
    expect(second).not.toHaveProperty('candidateIds');
    expect(store.items.value.map((item) => item.state)).toEqual(['accepted', 'accepted']);
    expect(store.selectedIds.value).toEqual([]);
    w.unmount();
  });

  it('缓存 + 切 path 重置：重复打开不重拉；pathId 变化后清空旧 items/勾选并按新 path 拉取', async () => {
    aiMock.list.mockImplementation(async (id: string) => (id === 'path-1' ? [candidate('c1')] : [candidate('c2')]));
    const { w, vm } = mountHost();
    const store = vm.adjust.emergentAdoption;

    vm.openMode('reshape');
    await flushPromises();
    expect(aiMock.list).toHaveBeenCalledTimes(1);
    store.toggle('c1');
    vm.closeDialog();
    await flushPromises();
    vm.openMode('reshape');
    await flushPromises();
    expect(aiMock.list).toHaveBeenCalledTimes(1);
    expect(store.items.value.map((item) => item.candidateId)).toEqual(['c1']);

    vm.setPathId('path-2');
    await flushPromises();
    expect(aiMock.list).toHaveBeenLastCalledWith('path-2');
    expect(aiMock.list).toHaveBeenCalledTimes(2);
    expect(store.items.value.map((item) => item.candidateId)).toEqual(['c2']);
    expect(store.selectedIds.value).toEqual([]);
    w.unmount();
  });

  it('模式选择页（mode=null）不拉 adoptable；切到 reshape 才拉', async () => {
    aiMock.list.mockResolvedValue([candidate('c1')]);
    const { w, vm } = mountHost();

    vm.adjust.openAdjustDialog();
    await flushPromises();
    expect(vm.adjust.adjustMode.value).toBeNull();
    expect(aiMock.list).not.toHaveBeenCalled();

    vm.adjust.selectAdjustMode('reshape');
    await flushPromises();
    expect(aiMock.list).toHaveBeenCalledWith('path-1');
    w.unmount();
  });

  it('拉取失败 fail-open：无候选、不报错，原调整照常提交', async () => {
    aiMock.list.mockRejectedValue(new Error('network'));
    learningMock.regeneratePath.mockResolvedValue({ success: true, data: { status: 'awaiting-confirmation' } });
    const { w, vm } = mountHost();

    vm.openMode('reshape');
    await flushPromises();
    expect(vm.adjust.emergentAdoption.items.value).toEqual([]);
    vm.adjust.adjustText.value = '继续调整';
    await vm.adjust.submitAdjust();
    expect(aiMock.accept).not.toHaveBeenCalled();
    expect(learningMock.regeneratePath).toHaveBeenCalledTimes(1);
    w.unmount();
  });

  it('只有已 accepted 候选时：不重复 learner-accept，仍正常提交调整', async () => {
    aiMock.list.mockResolvedValue([candidate('c1', 'accepted')]);
    learningMock.regeneratePath.mockResolvedValue({ success: true, data: { status: 'awaiting-confirmation' } });
    const { w, vm } = mountHost();

    vm.openMode('reshape');
    await flushPromises();
    const store = vm.adjust.emergentAdoption;
    store.toggle('c1');
    expect(store.selectedIds.value).toEqual([]);
    vm.adjust.adjustText.value = '只调未学';
    await vm.adjust.submitAdjust();
    expect(aiMock.accept).not.toHaveBeenCalled();
    expect(learningMock.regeneratePath).toHaveBeenCalledTimes(1);
    expect(store.items.value[0].state).toBe('accepted');
    w.unmount();
  });


  it('清场后自动重试在途期间：确认按钮守卫不再发第二次提交（防 SUPERSEDED 浪费在途生成）', async () => {
    let resolveRetry!: (v: unknown) => void;
    const retryPromise = new Promise((resolve) => { resolveRetry = resolve; });
    learningMock.regeneratePath
      .mockRejectedValueOnce({ response: { status: 409, data: { error: { code: 'PATH_MUTATION_HAS_OPEN_SESSION', details: { sessions: [{ sessionId: 's1', title: '旧课' }] } } } } })
      .mockReturnValueOnce(retryPromise);
    learningMock.abandonOpenSessions.mockResolvedValue({ success: true, message: '已结束未完成课堂', data: { cleared: [{ sessionId: 's1' }], remaining: [] } });
    const { w, vm } = mountHost();
    vm.openMode('reshape');
    await flushPromises();
    vm.adjust.adjustText.value = '继续调整';
    await vm.adjust.submitAdjust();
    await flushPromises();
    expect(vm.adjust.blockingSessions.value).toHaveLength(1);
    const retryP = vm.adjust.clearAllSessionsAndRetry();
    await flushPromises(); await flushPromises();
    expect(vm.adjust.retryingAfterClear.value).toBe(true);
    expect(vm.adjust.blockingSessions.value).toHaveLength(0);
    expect(learningMock.regeneratePath).toHaveBeenCalledTimes(2);
    await vm.adjust.submitAdjust();
    await flushPromises();
    expect(learningMock.regeneratePath).toHaveBeenCalledTimes(2);
    expect((learningMock.regeneratePath.mock.calls[1] as unknown[])[2]).toMatchObject({ clearedSessionIds: ['s1'] });
    resolveRetry({ success: true, data: { status: 'redesigned-stage' } });
    await retryP; await flushPromises();
    expect(vm.adjust.retryingAfterClear.value).toBe(false);
    w.unmount();
  });
});
