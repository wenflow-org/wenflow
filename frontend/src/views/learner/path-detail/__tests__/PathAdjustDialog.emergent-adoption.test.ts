/**
 * A10 路径调整弹窗「课堂补充发现」区块：
 * reshape/auto 展示 pending（可勾选）+ accepted（只读已纳入待采用）；rebuild / 关闭 / 空 / 无 provider 不渲染。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { effectScope, type EffectScope } from 'vue';

const aiMock = vi.hoisted(() => ({ list: vi.fn(), accept: vi.fn() }));
vi.mock('@/api/aiTeaching', () => ({
  aiTeachingAPI: { listAdoptableEmergentCandidates: aiMock.list, acceptEmergentCandidates: aiMock.accept },
}));

import type { AdoptableEmergentCandidate } from '@/api/aiTeaching';
import { EMERGENT_ADOPTION_KEY, useEmergentCandidateAdoption, type EmergentAdoptionStore } from '@/components/learning/useEmergentCandidateAdoption';
import PathAdjustDialog from '../PathAdjustDialog.vue';

const baseProps = () => ({
  adjustDialogOpen: true,
  adjustMode: 'reshape' as 'reshape' | 'rebuild' | 'auto' | null,
  hasLearningProgress: true,
  adjustEntryAllowed: () => true,
  adjustEntryBlockReason: () => '',
  isRecommendedEntry: () => false,
  blockingSessions: [],
  clearingSessions: false,
  retryingAfterClear: false,
  sessionStatusLabel: () => '',
  reshapeScopeUsable: true,
  reshapeSingleScope: false,
  firstOpenStageNo: 2,
  adjustScope: 'next' as 'next' | 'rest' | 'from',
  adjustFromStage: null as number | null,
  restScopeEqualsRebuild: false,
  reshapeFromOptions: [{ stageNumber: 2, title: '第二阶段' }],
  reshapeFromStageOptions: [],
  adjustPlaceholder: '',
  adjustConfirmText: '确认调整未学部分',
  adjusting: false,
  aiAdvice: null,
  aiAdviceSignal: null,
  aiRecommendationText: '',
  aiActionText: '',
  aiPriorityText: '',
  aiScopeText: '',
  aiReasonLabels: [],
  aiStrugglingConcepts: [],
  rollbackAvailable: false,
  rollingBack: false,
});

function candidate(candidateId: string, state: 'pending' | 'accepted' = 'pending'): AdoptableEmergentCandidate {
  return {
    candidateId, label: `发现 ${candidateId}`, claim: `主张 ${candidateId}`,
    kind: 'new_knowledge_point', quote: `原话 ${candidateId}`, sessionId: 'sess-1', taskId: 'task-1',
    anchorKc: '成本曲线', anchorNodeId: 'node-cost', anchorNodeLabel: '成本曲线', state,
  };
}

const scopes: EffectScope[] = [];
function makeStore(items: AdoptableEmergentCandidate[]): EmergentAdoptionStore {
  aiMock.list.mockResolvedValue(items);
  const scope = effectScope();
  scopes.push(scope);
  const store = scope.run(() => useEmergentCandidateAdoption('path-1', { autoLoad: true }));
  if (!store) throw new Error('scope did not return store');
  return store;
}

async function mountDialog(store: EmergentAdoptionStore | null, mode: 'reshape' | 'rebuild' | 'auto' | null = 'reshape', overrides: Record<string, unknown> = {}) {
  const w = mount(PathAdjustDialog, {
    props: { ...baseProps(), adjustMode: mode, ...overrides },
    global: { stubs: { teleport: true }, ...(store ? { provide: { [EMERGENT_ADOPTION_KEY]: store } } : {}) },
  });
  await flushPromises();
  return w;
}

describe('PathAdjustDialog 课堂补充发现（A10）', () => {
  beforeEach(() => {
    aiMock.list.mockReset();
    aiMock.accept.mockReset();
  });
  afterEach(() => {
    for (const scope of scopes.splice(0)) scope.stop();
  });

  it('reshape：展示 pending（可勾选、待验证）与 accepted（只读已纳入待采用）', async () => {
    const store = makeStore([candidate('c1'), candidate('c2', 'accepted')]);
    const w = await mountDialog(store, 'reshape');

    const panel = w.find('.pea');
    expect(panel.exists()).toBe(true);
    expect(panel.text()).toContain('课堂补充发现');
    expect(panel.text()).toContain('发现 c1');
    expect(panel.text()).toContain('主张 c1');
    expect(panel.text()).toContain('原话 c1');
    expect(panel.text()).toContain('锚点：成本曲线');
    expect(panel.text()).toContain('待验证');
    expect(w.findAll('.eac-item--pending .eac-item__checkbox')).toHaveLength(1);
    expect(w.findAll('.eac-item[data-state="accepted"]')).toHaveLength(1);
    expect(w.find('.eac-item[data-state="accepted"] .eac-tag--accepted').text()).toContain('已纳入待采用');
    expect(w.find('.eac-item[data-state="accepted"] input[type="checkbox"]').exists()).toBe(false);
  });

  it('勾选 pending → store.selectedIds 更新并出现「将一并纳入」提示；accepted 不可勾选', async () => {
    const store = makeStore([candidate('c1'), candidate('c2', 'accepted')]);
    const w = await mountDialog(store, 'reshape');

    await w.find('.eac-item--pending .eac-item__checkbox').setValue(true);
    expect(store.selectedIds.value).toEqual(['c1']);
    expect(w.find('.pea__hint').text()).toContain('已勾选的 1 条');

    store.toggle('c2');
    expect(store.selectedIds.value).toEqual(['c1']);
    expect(w.findAll('.eac-item[data-state="accepted"] input')).toHaveLength(0);
  });

  it('auto 模式同样展示；rebuild-all 模式不展示（不承诺纳入候选）', async () => {
    const autoStore = makeStore([candidate('c1')]);
    const auto = await mountDialog(autoStore, 'auto');
    expect(auto.find('.pea').exists()).toBe(true);

    const rebuildStore = makeStore([candidate('c1')]);
    const rebuild = await mountDialog(rebuildStore, 'rebuild');
    expect(rebuild.find('.pea').exists()).toBe(false);
    expect(rebuild.find('.eac-item__checkbox').exists()).toBe(false);
  });

  it('弹窗关闭 / 空列表 / 无 provider：区块不渲染且不报错', async () => {
    const closedStore = makeStore([candidate('c1')]);
    const closed = await mountDialog(closedStore, 'reshape', { adjustDialogOpen: false });
    expect(closed.find('.pea').exists()).toBe(false);

    const emptyStore = makeStore([]);
    const empty = await mountDialog(emptyStore, 'reshape');
    expect(empty.find('.pea').exists()).toBe(false);

    const noProvider = await mountDialog(null, 'reshape');
    expect(noProvider.find('.pea').exists()).toBe(false);
    expect(noProvider.find('.adjust-dialog').exists()).toBe(true);
  });

  it('全部已 accepted：仍渲染区块供确认不可重复点，无 pending 勾选框', async () => {
    const store = makeStore([candidate('c1', 'accepted'), candidate('c2', 'accepted')]);
    const w = await mountDialog(store, 'reshape');

    expect(w.find('.pea').exists()).toBe(true);
    expect(w.findAll('.eac-item[data-state="accepted"]')).toHaveLength(2);
    expect(w.findAll('input[type="checkbox"]')).toHaveLength(0);
    expect(w.text()).toContain('✓ 已纳入待采用');
  });


  it('清场后自动重试期间：主表单显示正在提交并禁用确认，避免二次提交顶掉在途生成', async () => {
    const w = await mountDialog(null, 'reshape', { retryingAfterClear: true });
    await w.find('textarea').setValue('继续调整');
    const btn = w.findAll('button').find((b) => b.text().includes('正在提交'))!;
    expect(btn).toBeTruthy();
    expect(btn.attributes('disabled')).toBeDefined();
    expect(btn.attributes('aria-busy')).toBe('true');
    expect(w.find('textarea').attributes('disabled')).toBeUndefined();
    const cancel = w.findAll('button').find((b) => b.text() === '取消')!;
    expect(cancel.attributes('disabled')).toBeDefined();
    w.unmount();
  });
});
