/**
 * R12 回归：/learning-paths 删除路径内联确认
 * - 文案含具体路径标题（截断显示 + title 全文）与课数/阶段数（单位明确，无数据不编造）；
 * - 打开聚焦安全按钮「取消」；Tab/Shift+Tab 在确认条内循环、不逃出；
 * - Esc 关闭并归还焦点到触发 ⋯；取消按钮同样归还；
 * - 删除中 aria-busy + 按钮禁用 + 焦点留在确认条；Esc/Tab/重复点击不生效；
 * - 成功后焦点落到原位置下一条 ⋯（无卡则页面标题），失败后回原卡 ⋯；
 * - 同页归档内联确认复用同一套标题/Esc/焦点行为。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DOMWrapper, flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
/* eslint-disable @typescript-eslint/no-explicit-any -- 夹具/假服务端行按后端多版本 DTO 宽松构造 */

const apiGet = vi.hoisted(() => vi.fn());
const apiPatch = vi.hoisted(() => vi.fn());
const apiDelete = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }));
const pushMock = vi.hoisted(() => vi.fn());
const replaceMock = vi.hoisted(() => vi.fn());
const routeQuery = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));

vi.mock('@/utils/api', () => ({
  default: { get: apiGet, patch: apiPatch, delete: apiDelete },
  AI_REQUEST_TIMEOUT: 300000,
}));
vi.mock('@/utils/toast', () => ({ toast }));
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: pushMock, replace: replaceMock }),
  useRoute: () => ({ query: routeQuery.value }),
}));

import V2LearningPaths from '../V2LearningPaths.vue';

type Row = Record<string, any>;
let serverRows: Row[] = [];

function makeRow(id: string, title: string, milestoneCount = 2, tasksPerMilestone = 2, extra: Row = {}): Row {
  const at = extra.createdAt ?? '2026-12-01T00:00:00.000Z';
  const milestones = Array.from({ length: milestoneCount }, (_, mi) => ({
    id: `m_${id}_${mi}`, stageNumber: mi + 1, title: `阶段${mi + 1}`, goal: null, estimatedHours: 1,
    status: 'active', order: mi, coreConceptId: null, coreConceptName: null,
    subtasks: Array.from({ length: tasksPerMilestone }, (_, ti) => ({
      id: `t_${id}_${mi}_${ti}`, title: `任务${mi + 1}-${ti + 1}`, status: 'todo', estimatedMinutes: 30, completedAt: null, order: ti,
    })),
  }));
  return {
    id, userId: 'u1', title, name: title, description: `描述-${id}`, summary: null, subject: '测试',
    status: 'active', difficulty: 'beginner', estimatedHours: 1, totalMilestones: milestoneCount, completedMilestones: 0,
    aiGenerated: true, aiPromptTemplate: null, createdAt: at, updatedAt: at,
    deadline: null, deadlineText: null, replanMode: null, replanReason: null, replanTriggerSource: null,
    sourcePathId: null, pinnedAt: null, activeGenerationRunId: null, activeGenerationRun: null,
    milestones, ...extra,
  };
}

function visibleRows(): Row[] {
  return serverRows.filter((r) => r.status !== 'archived');
}

async function settle() {
  await flushPromises();
  await nextTick();
  await flushPromises();
}

const mounted: Array<{ unmount: () => void }> = [];

async function mountPage() {
  const w = mount(V2LearningPaths, {
    attachTo: document.body,
    global: {
      stubs: {
        V2Nav: true, V2Footer: true, AiContentNote: true, V2ResultState: true, SkeletonLoader: true, MkSelect: true,
        RouterLink: { props: ['to'], template: '<a><slot /></a>' },
      },
    },
  });
  mounted.push(w);
  await settle();
  return w;
}

type Page = Awaited<ReturnType<typeof mountPage>>;

function menuItemByText(w: Page, text: string) {
  const item = w.findAll('[role="menuitem"]').find((el) => el.text().trim() === text);
  if (!item) throw new Error(`menu item not found: ${text}`);
  return item;
}
function findConfirmEl() {
  return document.body.querySelector<HTMLElement>('.pcard__confirm');
}
function findConfirmMask() {
  return document.body.querySelector<HTMLElement>('.pcard-confirm-mask');
}
function confirmWrapper() {
  const el = findConfirmEl();
  return el ? new DOMWrapper(el) : null;
}
async function openConfirm(w: Page, action: '删除路径' | '归档', cardIndex = 0) {
  const card = w.findAll('.pcard')[cardIndex];
  await card.find('.pcard__more').trigger('click');
  await settle();
  await menuItemByText(w, action).trigger('click');
  await settle();
  const confirm = confirmWrapper();
  if (!confirm) throw new Error('confirm modal not mounted');
  return confirm;
}
function confirmButtons() {
  const confirm = confirmWrapper();
  if (!confirm) throw new Error('confirm modal not mounted');
  return {
    yes: confirm.findAll('button').find((b) => ['永久删除', '归档', '删除中…', '归档中…'].includes(b.text().trim()))!,
    cancel: confirm.findAll('button').find((b) => b.text().trim() === '取消')!,
  };
}
function pressKey(target: EventTarget, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}
function activeTrigger(): string | null {
  return (document.activeElement as HTMLElement | null)?.getAttribute?.('data-path-actions-trigger') ?? null;
}

beforeEach(() => {
  vi.clearAllMocks();
  routeQuery.value = {};
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  serverRows = [
    makeRow('p1', '路径一', 2, 2, { createdAt: '2026-12-03T00:00:00.000Z' }),
    makeRow('p2', '路径二', 3, 1, { createdAt: '2026-12-02T00:00:00.000Z' }),
    makeRow('p3', '路径三', 1, 1, { createdAt: '2026-12-01T00:00:00.000Z' }),
  ];
  apiGet.mockImplementation(async (url: string) => {
    if (url === '/learning/paths') return { data: visibleRows().map((row) => JSON.parse(JSON.stringify(row))) };
    if (String(url).endsWith('/generation-status')) return { data: {} };
    return { data: {} };
  });
  apiPatch.mockResolvedValue({ data: {} });
  apiDelete.mockResolvedValue({ data: {} });
});

afterEach(() => {
  for (const w of mounted.splice(0)) w.unmount();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
});

describe('删除确认：文案含具体路径与课数', () => {
  it('写明路径标题与「N 节课 · M 个阶段」，保留后果说明；当前卡实际为 4 节课 / 2 阶段', async () => {
    const w = await mountPage();
    const confirm = await openConfirm(w, '删除路径', 0);
    expect(confirm.find('.pcard__confirm-heading').text()).toBe('删除学习路径');
    expect(confirm.find('.pcard__confirm-msg').text().replace(/\s+/g, ' ').trim()).toBe(
      '删除「路径一」？含 4 节课 · 2 个阶段。这条路径及学习进度、掌握记录、知识图谱关联将永久删除，无法恢复；历史课堂记录保留在学习历史。'
    );
    const title = confirm.find('.pcard__confirm-title');
    expect(title.text()).toBe('路径一');
    expect(title.attributes('title')).toBe('路径一');
    expect(confirm.attributes('role')).toBe('dialog');
    expect(confirm.attributes('aria-modal')).toBe('true');
    expect(confirm.attributes('aria-label')).toBe('确认删除路径：路径一');
    expect(document.body.style.overflow).toBe('hidden');
  });

  it('长标题：DOM 保留全文给读屏/悬停，title 属性是全文；样式负责截断', async () => {
    const longTitle = '这是一条非常非常长的学习路径标题用于验证确认条截断与全文提示';
    serverRows = [makeRow('pl', longTitle, 2, 3)];
    const w = await mountPage();
    const confirm = await openConfirm(w, '删除路径', 0);
    const title = confirm.find('.pcard__confirm-title');
    expect(title.text()).toBe(longTitle);
    expect(title.attributes('title')).toBe(longTitle);
    expect(confirm.attributes('aria-label')).toContain(longTitle);
    expect(confirm.text()).toContain('含 6 节课 · 2 个阶段');
  });

  it('待重试卡无课时数据时只写「N 个阶段」，不出现未定义/NaN；生成中卡也能打开确认', async () => {
    serverRows = [
      makeRow('pf', '失败路径', 2, 0, { status: 'failed', createdAt: '2026-12-03T00:00:00.000Z' }),
      makeRow('pg', '生成中路径', 1, 0, { status: 'generating', createdAt: '2026-12-02T00:00:00.000Z' }),
    ];
    const w = await mountPage();
    const failed = await openConfirm(w, '删除路径', 0);
    expect(failed.text()).toContain('失败路径');
    expect(failed.text()).toContain('含 2 个阶段。');
    expect(failed.text()).not.toContain('节课');
    expect(failed.text()).not.toMatch(/undefined|NaN/);
    await confirmButtons().cancel.trigger('click');
    await settle();
    const generating = await openConfirm(w, '删除路径', 1);
    expect(generating.text()).toContain('生成中路径');
    expect(generating.text()).not.toMatch(/undefined|NaN/);
  });
});

describe('删除确认：打开焦点 / Tab 圈定 / Esc 归还焦点', () => {
  it('打开即聚焦安全按钮「取消」（不是红色删除、也不是 ⋯ 触发器）', async () => {
    const w = await mountPage();
    await openConfirm(w, '删除路径', 0);
    expect(document.activeElement).toBe(confirmButtons().cancel.element);
    expect(activeTrigger()).toBeNull();
  });

  it('Tab / Shift+Tab 只在弹窗两个按钮间循环，事件被拦截、不触发卡片跳转', async () => {
    const w = await mountPage();
    const confirm = await openConfirm(w, '删除路径', 0);
    const { yes, cancel } = confirmButtons();
    expect(document.activeElement).toBe(cancel.element);

    const tab1 = pressKey(cancel.element, 'Tab');
    await nextTick();
    expect(tab1.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(yes.element);
    expect(confirm.element.contains(document.activeElement)).toBe(true);

    const tab2 = pressKey(yes.element, 'Tab');
    await nextTick();
    expect(tab2.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(cancel.element);

    const back = pressKey(cancel.element, 'Tab', { shiftKey: true });
    await nextTick();
    expect(back.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(yes.element);
    expect(pushMock).not.toHaveBeenCalled();
    expect(apiDelete).not.toHaveBeenCalled();
  });

  it('Esc 关闭确认、不调 API，焦点归还该卡 ⋯ 触发器并恢复页面滚动', async () => {
    const w = await mountPage();
    await openConfirm(w, '删除路径', 1);
    expect(document.activeElement).toBe(confirmButtons().cancel.element);
    const trigger = w.findAll('.pcard__more')[1].element as HTMLElement;
    pressKey(document.activeElement!, 'Escape');
    await settle();
    expect(findConfirmEl()).toBeNull();
    expect(document.body.style.overflow).toBe('');
    expect(apiDelete).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);
  });

  it('点「取消」或点遮罩同样关闭并归还焦点到 ⋯；焦点不在弹窗时按 Esc 也能关', async () => {
    const w = await mountPage();
    await openConfirm(w, '删除路径', 0);
    const trigger = w.findAll('.pcard__more')[0].element as HTMLElement;
    await confirmButtons().cancel.trigger('click');
    await settle();
    expect(findConfirmEl()).toBeNull();
    expect(document.activeElement).toBe(trigger);

    await openConfirm(w, '删除路径', 0);
    findConfirmMask()!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await settle();
    expect(findConfirmEl()).toBeNull();
    expect(document.activeElement).toBe(trigger);

    await openConfirm(w, '删除路径', 0);
    trigger.focus();
    pressKey(trigger, 'Escape');
    await settle();
    expect(findConfirmEl()).toBeNull();
    expect(apiDelete).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);
  });
});

describe('删除中与删除后的焦点/状态', () => {
  it('删除中：aria-busy、按钮禁用、焦点留在弹窗；Esc/Tab/遮罩/重复点击不生效；成功后焦点到下一条 ⋯', async () => {
    let resolveDelete!: (value: unknown) => void;
    apiDelete.mockImplementationOnce(() => new Promise((resolve) => { resolveDelete = resolve; }));
    const w = await mountPage();
    await openConfirm(w, '删除路径', 0);
    const triggerBefore = w.findAll('.pcard__more')[0].element as HTMLElement;
    const { yes } = confirmButtons();
    await yes.trigger('click');
    await settle();

    const root = findConfirmEl()!;
    expect(apiDelete).toHaveBeenCalledTimes(1);
    expect(root.getAttribute('aria-busy')).toBe('true');
    expect(yes.attributes('disabled')).toBeDefined();
    expect(confirmButtons().cancel.attributes('disabled')).toBeDefined();
    expect(yes.text()).toBe('删除中…');
    expect(document.activeElement).toBe(root);

    // 重复点击被 deleteBusy 拦住；Esc/遮罩在提交中不关闭；Tab 无可用按钮时停在容器上
    await yes.trigger('click');
    await nextTick();
    expect(apiDelete).toHaveBeenCalledTimes(1);
    findConfirmMask()!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await nextTick();
    expect(findConfirmEl()).not.toBeNull();
    pressKey(document.activeElement!, 'Escape');
    await nextTick();
    expect(findConfirmEl()).not.toBeNull();
    const tab = pressKey(root, 'Tab');
    await nextTick();
    expect(tab.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(root);

    resolveDelete({ data: {} });
    await settle();
    await settle();
    expect(findConfirmEl()).toBeNull();
    expect(document.body.style.overflow).toBe('');
    expect(w.findAll('.pcard')).toHaveLength(2);
    expect(toast.success).toHaveBeenCalledWith('已删除「路径一」');
    // 原位置的下一条（路径二）的 ⋯ 接管焦点，不再掉到 body
    expect(document.activeElement).toBe(w.findAll('.pcard__more')[0].element);
    expect(triggerBefore.isConnected).toBe(false);
  });

  it('删除失败：确认关闭、卡片保留、错误 toast，焦点回原卡 ⋯', async () => {
    apiDelete.mockRejectedValueOnce(new Error('network'));
    const w = await mountPage();
    await openConfirm(w, '删除路径', 1);
    const trigger = w.findAll('.pcard__more')[1].element as HTMLElement;
    await confirmButtons().yes.trigger('click');
    await settle();
    await settle();
    expect(toast.error).toHaveBeenCalledWith('删除失败，请稍后再试');
    expect(findConfirmEl()).toBeNull();
    expect(w.findAll('.pcard')).toHaveLength(3);
    expect(document.activeElement).toBe(trigger);
  });

  it('删除最后一张可见卡：无下一条 ⋯ 时焦点落到页面标题（不是 body）', async () => {
    serverRows = [makeRow('p1', '唯一路径', 1, 1)];
    const w = await mountPage();
    await openConfirm(w, '删除路径', 0);
    await confirmButtons().yes.trigger('click');
    await settle();
    await settle();
    expect(w.findAll('.pcard')).toHaveLength(0);
    expect(document.activeElement?.tagName).toBe('H1');
    expect(document.activeElement?.textContent).toContain('学习路径');
  });
});

describe('同页归档确认弹窗一致性', () => {
  it('归档确认也写明路径标题；打开聚焦取消、Esc 关闭还焦点；取消按钮同样归还', async () => {
    const w = await mountPage();
    const confirm = await openConfirm(w, '归档', 0);
    expect(confirm.find('.pcard__confirm-heading').text()).toBe('归档学习路径');
    expect(confirm.find('.pcard__confirm-msg').text().replace(/\s+/g, ' ').trim()).toBe(
      '归档路径「路径一」？归档后将从你的路径列表移除，无法继续学习；学习记录会保留，暂不支持自助恢复，如需恢复请联系管理员。'
    );
    expect(confirm.attributes('role')).toBe('dialog');
    expect(confirm.attributes('aria-modal')).toBe('true');
    expect(confirm.attributes('aria-label')).toBe('确认归档路径：路径一');
    expect(confirm.find('.pcard__confirm-title').attributes('title')).toBe('路径一');
    expect(document.activeElement).toBe(confirmButtons().cancel.element);
    const trigger = w.findAll('.pcard__more')[0].element as HTMLElement;
    pressKey(document.activeElement!, 'Escape');
    await settle();
    expect(findConfirmEl()).toBeNull();
    expect(apiPatch).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);

    await openConfirm(w, '归档', 0);
    await confirmButtons().cancel.trigger('click');
    await settle();
    expect(findConfirmEl()).toBeNull();
    expect(apiPatch).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);
  });
});

describe('静态契约', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const read = (rel: string) => readFileSync(resolve(here, rel), 'utf8');
  const page = read('../V2LearningPaths.vue');
  const confirm = read('../PathInlineConfirm.vue');
  const helper = read('../pathInlineConfirm.ts');

  it('确认弹窗由 PathInlineConfirm 承载：Teleport + v2-portal + dialog 语义 + 标题截断 + useEscape + Tab 圈定 + aria-busy', () => {
    expect(page).toContain('<PathInlineConfirm');
    expect(confirm).toContain('<Teleport to="body">');
    expect(confirm).toContain('v2-portal');
    expect(confirm).toContain('role="dialog"');
    expect(confirm).toContain('aria-modal="true"');
    expect(confirm).toContain('class="pcard__confirm-title"');
    expect(confirm).toContain(':title="title"');
    expect(confirm).toMatch(/\.pcard__confirm-name \{[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap;/s);
    expect(confirm).toMatch(/\.pcard__confirm-name \{[^}]*max-width: 100%;/s);
    expect(confirm).toContain("import { useEscape } from '@/views/admin/useEscape'");
    expect(confirm).toContain("event.key !== 'Tab'");
    expect(confirm).toContain("event.preventDefault()");
    expect(confirm).toContain(':aria-busy="busy ? \'true\' : undefined"');
    expect(confirm).toContain(':disabled="busy"');
    expect(confirm).toContain('这条路径及学习进度、掌握记录、知识图谱关联将永久删除，无法恢复');
    expect(confirm).toContain('历史课堂记录保留在学习历史');
    expect(confirm).toContain("props.kind === 'delete' ? '永久删除' : '归档'");
    expect(helper).toContain('节课');
    expect(helper).toContain('个阶段');
  });

  it('删除与归档共用页面级单一弹窗；归档留旧后果文案常量不回归', () => {
    expect(page.match(/<PathInlineConfirm/g)?.length).toBe(1);
    expect(page).not.toContain('CONFIRM_DELETE_PATH_MSG');
    expect(page).toContain("const CONFIRM_ARCHIVE_PATH_MSG = '归档后将从你的路径列表移除，无法继续学习；学习记录会保留，暂不支持自助恢复，如需恢复请联系管理员。';");
  });
});
