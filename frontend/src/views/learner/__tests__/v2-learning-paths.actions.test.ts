/**
 * P2 路径卡片菜单补齐（置顶 / 重命名 / 归档）前端流程回归：
 * - 菜单项齐全（failed 保留重试；generating 禁用重命名/归档并说明）；
 * - 置顶/取消置顶：乐观更新 → PATCH → 刷新列表顺序 → toast；失败还原 + 错误提示；
 * - 重命名：可访问弹层（role=dialog / aria-modal / 聚焦输入框 / Enter 提交 / Esc 取消 / 焦点圈定 / 还原焦点），
 *   成功落库刷新 + toast；失败留在弹层内联错误 + 还原原标题；空白/超长本地拦截；
 * - 归档：卡内确认（如实写明从列表隐藏、暂不支持自助恢复）→ 成功从列表消失 + 数据保留由后端测试覆盖；
 *   失败还原 + 提示；取消不调用 API；
 * - 键盘可达（菜单 ↑↓ Home End Esc、触发器 ArrowDown）与移动端触控尺寸（静态样式契约）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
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

function makeRow(id: string, title: string, extra: Row = {}): Row {
  const at = extra.createdAt ?? '2026-12-01T00:00:00.000Z';
  return {
    id, userId: 'u1', title, name: title, description: `描述-${id}`, summary: null, subject: '测试',
    status: 'active', difficulty: 'beginner', estimatedHours: 1, totalMilestones: 1, completedMilestones: 0,
    aiGenerated: true, aiPromptTemplate: null, createdAt: at, updatedAt: at,
    deadline: null, deadlineText: null, replanMode: null, replanReason: null, replanTriggerSource: null,
    sourcePathId: null, pinnedAt: null, activeGenerationRunId: null, activeGenerationRun: null,
    milestones: [{
      id: `m_${id}`, stageNumber: 1, title: '阶段一', goal: null, estimatedHours: 1, status: 'active', order: 0,
      coreConceptId: null, coreConceptName: null,
      subtasks: [{ id: `t_${id}`, title: '任务一', status: 'todo', estimatedMinutes: 30, completedAt: null, order: 0 }],
    }],
    ...extra,
  };
}

function visibleRows(): Row[] {
  return serverRows
    .filter((r) => r.status !== 'archived')
    .sort((a, b) => {
      const ap = a.pinnedAt ? Date.parse(a.pinnedAt) : null;
      const bp = b.pinnedAt ? Date.parse(b.pinnedAt) : null;
      if ((ap !== null) !== (bp !== null)) return ap !== null ? -1 : 1;
      if (ap !== null && bp !== null && ap !== bp) return bp - ap;
      return Date.parse(b.createdAt) - Date.parse(a.createdAt);
    });
}

function applyPatch(url: string, payload: Row) {
  const id = String(url).split('/').pop() as string;
  const row = serverRows.find((r) => r.id === id);
  if (!row) return Promise.reject({ message: '学习路径不存在' });
  if (row.status === 'archived') return Promise.reject({ message: '已归档的路径不可修改' });
  if (payload.archived === true) {
    if (row.status === 'generating') return Promise.reject({ message: '路径正在生成中，生成完成后才能归档' });
    row.status = 'archived';
    row.pinnedAt = null;
  } else {
    if (payload.title !== undefined) {
      if (row.status === 'generating') return Promise.reject({ message: '路径正在生成中，生成完成后才能重命名' });
      const title = String(payload.title).trim();
      if (!title) return Promise.reject({ message: '路径标题不能为空' });
      row.title = title; row.name = title;
    }
    if (payload.pinned !== undefined) {
      row.pinnedAt = payload.pinned ? (row.pinnedAt || new Date().toISOString()) : null;
    }
  }
  return Promise.resolve({ data: { id: row.id, title: row.title, name: row.name, status: row.status, pinnedAt: row.pinnedAt, updatedAt: new Date().toISOString() } });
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

function cardTitles(w: Awaited<ReturnType<typeof mountPage>>): string[] {
  return w.findAll('.pcard__title').map((el) => el.text());
}

function menuItems(w: Awaited<ReturnType<typeof mountPage>>) {
  return w.findAll('[role="menuitem"]');
}

async function openMenu(w: Awaited<ReturnType<typeof mountPage>>, cardIndex = 0) {
  await w.findAll('.pcard__more')[cardIndex].trigger('click');
  await settle();
}

function menuItemByText(w: Awaited<ReturnType<typeof mountPage>>, text: string) {
  const item = menuItems(w).find((el) => el.text().trim() === text);
  if (!item) throw new Error(`menu item not found: ${text}; got ${menuItems(w).map((x) => x.text().trim()).join(',')}`);
  return item;
}

function renameDialog(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]');
}
function renameInput(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>('#path-rename-input');
  if (!input) throw new Error('rename input not mounted');
  return input;
}
async function typeTitle(value: string) {
  const input = renameInput();
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await nextTick();
}
async function pressEnter() {
  renameInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await settle();
}
async function pressEscapeOnDialog() {
  renameInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await settle();
}

beforeEach(() => {
  vi.clearAllMocks();
  routeQuery.value = {};
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  serverRows = [
    makeRow('p1', '路径一', { createdAt: '2026-12-03T00:00:00.000Z' }),
    makeRow('p2', '路径二', { createdAt: '2026-12-02T00:00:00.000Z' }),
    makeRow('p3', '路径三', { createdAt: '2026-12-01T00:00:00.000Z' }),
  ];
  apiGet.mockImplementation(async (url: string) => {
    if (url === '/learning/paths') {
      return { data: visibleRows().map((row) => JSON.parse(JSON.stringify(row))) };
    }
    if (String(url).endsWith('/generation-status')) return { data: {} };
    return { data: {} };
  });
  apiPatch.mockImplementation(async (url: string, payload: Row) => applyPatch(url, payload));
  apiDelete.mockResolvedValue({ data: {} });
});

afterEach(() => {
  for (const w of mounted.splice(0)) w.unmount();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
});

describe('路径卡片菜单：项目与状态边界', () => {
  it('ready 卡片菜单：置顶 / 重命名 / 归档 / 删除路径（不再只有删除）', async () => {
    const w = await mountPage();
    await openMenu(w, 0);
    expect(w.find('[role="menu"]').exists()).toBe(true);
    expect(menuItems(w).map((el) => el.text().trim())).toEqual(['置顶', '重命名', '归档', '删除路径']);
    // 菜单项可点区：高度与语义角色
    for (const item of menuItems(w)) expect(item.attributes('role')).toBe('menuitem');
    expect(w.find('.pcard__more').attributes('aria-haspopup')).toBe('menu');
    expect(w.find('.pcard__more').attributes('aria-expanded')).toBe('true');
  });

  it('failed 卡片保留原有「重试」入口，并补齐新操作', async () => {
    serverRows = [makeRow('pf', '失败路径', { status: 'failed', createdAt: '2026-12-03T00:00:00.000Z' })];
    const w = await mountPage();
    await openMenu(w, 0);
    const labels = menuItems(w).map((el) => el.text().trim());
    expect(labels[0]).toBe('重新生成路径');
    expect(labels.slice(1)).toEqual(['置顶', '重命名', '归档', '删除路径']);
  });

  it('generating 卡片：置顶可用，重命名/归档禁用并给出原因说明', async () => {
    serverRows = [
      makeRow('pg', '生成中路径', { status: 'generating', createdAt: '2026-12-04T00:00:00.000Z' }),
      makeRow('p1', '普通路径', { createdAt: '2026-12-03T00:00:00.000Z' }),
    ];
    const w = await mountPage();
    await openMenu(w, 0);
    const byText = (t: string) => menuItems(w).find((el) => el.text().trim() === t)!;
    expect(byText('置顶').attributes('disabled')).toBeUndefined();
    expect(byText('重命名').attributes('disabled')).toBeDefined();
    expect(byText('归档').attributes('disabled')).toBeDefined();
    expect(w.find('.pcard__menu-note').text()).toContain('路径正在生成中，完成后再重命名或归档');
    expect(byText('删除路径').attributes('disabled')).toBeUndefined();
  });
});

describe('置顶 / 取消置顶', () => {
  it('置顶：乐观标记 → PATCH pinned:true → 服务端置顶排序刷新 → toast', async () => {
    const w = await mountPage();
    expect(cardTitles(w)).toEqual(['路径一', '路径二', '路径三']);
    await openMenu(w, 0);
    await menuItemByText(w, '置顶').trigger('click');
    await settle();
    expect(apiPatch).toHaveBeenCalledWith('/learning/paths/p1', { pinned: true });
    expect(apiGet.mock.calls.filter(([url]) => url === '/learning/paths').length).toBeGreaterThanOrEqual(2);
    expect(w.findAll('.pcard__pinned')).toHaveLength(1);
    expect(w.find('.pcard__pinned').text()).toContain('已置顶');
    expect(toast.success).toHaveBeenCalledWith('已置顶「路径一」');
    expect(w.find('[role="menu"]').exists()).toBe(false);

    // 已置顶卡再开菜单 → 显示「取消置顶」；取消后置顶标记消失、顺序还原
    await openMenu(w, 0);
    await menuItemByText(w, '取消置顶').trigger('click');
    await settle();
    expect(apiPatch).toHaveBeenLastCalledWith('/learning/paths/p1', { pinned: false });
    expect(w.findAll('.pcard__pinned')).toHaveLength(0);
    expect(toast.success).toHaveBeenCalledWith('已取消置顶「路径一」');
    expect(cardTitles(w)).toEqual(['路径一', '路径二', '路径三']);
  });

  it('置顶先落乐观标记；PATCH 失败时还原并给出错误提示（不刷新列表）', async () => {
    const w = await mountPage();
    let rejectPatch!: (reason?: unknown) => void;
    apiPatch.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectPatch = reject; }));
    await openMenu(w, 1);
    await menuItemByText(w, '置顶').trigger('click');
    await nextTick();
    // 乐观：请求未返回前卡片已显示置顶
    expect(w.findAll('.pcard__pinned')).toHaveLength(1);
    expect(w.find('.pcard__pinned').text()).toContain('已置顶');
    rejectPatch({ message: '置顶失败，请稍后再试' });
    await settle();
    expect(w.findAll('.pcard__pinned')).toHaveLength(0);
    expect(cardTitles(w)).toEqual(['路径一', '路径二', '路径三']);
    expect(toast.error).toHaveBeenCalledWith('置顶失败，请稍后再试');
    expect(toast.success).not.toHaveBeenCalled();
    expect(apiGet.mock.calls.filter(([url]) => url === '/learning/paths')).toHaveLength(1);
  });

  it('取消置顶失败时还原为已置顶并提示', async () => {
    serverRows[0].pinnedAt = '2026-12-10T00:00:00.000Z';
    const w = await mountPage();
    expect(w.findAll('.pcard__pinned')).toHaveLength(1);
    apiPatch.mockRejectedValueOnce({ message: '服务暂时不可用' });
    await openMenu(w, 0);
    await menuItemByText(w, '取消置顶').trigger('click');
    await settle();
    expect(w.findAll('.pcard__pinned')).toHaveLength(1);
    expect(cardTitles(w)).toEqual(['路径一', '路径二', '路径三']);
    expect(toast.error).toHaveBeenCalledWith('服务暂时不可用');
  });
});

describe('重命名弹层（可访问）', () => {
  async function openRenameFlow(w: Awaited<ReturnType<typeof mountPage>>, cardIndex = 0) {
    await openMenu(w, cardIndex);
    await menuItemByText(w, '重命名').trigger('click');
    await settle();
  }

  it('打开即聚焦并全选原标题；Esc 取消且不调用 API，焦点还给卡片触发器', async () => {
    const w = await mountPage();
    const trigger = w.findAll('.pcard__more')[1].element as HTMLButtonElement;
    await openRenameFlow(w, 1);
    const dialog = renameDialog();
    expect(dialog).not.toBeNull();
    expect(dialog!.getAttribute('aria-labelledby')).toBe('path-rename-title');
    expect(document.getElementById('path-rename-title')?.textContent).toContain('重命名路径');
    const input = renameInput();
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('路径二');
    expect(input.maxLength).toBe(120);
    expect(document.body.style.overflow).toBe('hidden');

    await pressEscapeOnDialog();
    expect(renameDialog()).toBeNull();
    expect(apiPatch).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);
    expect(document.body.style.overflow).toBe('');
  });

  it('Enter 提交 → PATCH title → 弹层关闭 + 卡片标题更新 + toast + 列表刷新 + 焦点回触发器', async () => {
    const w = await mountPage();
    const trigger = w.findAll('.pcard__more')[1].element as HTMLButtonElement;
    await openRenameFlow(w, 1);
    await typeTitle('  路径二 · 新标题  ');
    await pressEnter();
    expect(apiPatch).toHaveBeenCalledWith('/learning/paths/p2', { title: '路径二 · 新标题' });
    expect(renameDialog()).toBeNull();
    expect(cardTitles(w)).toEqual(['路径一', '路径二 · 新标题', '路径三']);
    expect(toast.success).toHaveBeenCalledWith('已重命名为「路径二 · 新标题」');
    expect(apiGet.mock.calls.filter(([url]) => url === '/learning/paths').length).toBeGreaterThanOrEqual(2);
    expect(document.activeElement).toBe(trigger);
    expect(serverRows.find((r) => r.id === 'p2')?.title).toBe('路径二 · 新标题');
  });

  it('空白标题：Enter 本地拦截（内联错误），不发请求、不关闭', async () => {
    const w = await mountPage();
    await openRenameFlow(w, 0);
    await typeTitle('   ');
    await pressEnter();
    expect(apiPatch).not.toHaveBeenCalled();
    expect(renameDialog()).not.toBeNull();
    expect(document.querySelector('#path-rename-error')?.textContent).toContain('路径标题不能为空');
    expect(renameInput().getAttribute('aria-invalid')).toBe('true');
  });

  it('超长标题（121 字）：Enter 本地拦截，不发请求', async () => {
    const w = await mountPage();
    await openRenameFlow(w, 0);
    await typeTitle('长'.repeat(121));
    await pressEnter();
    expect(apiPatch).not.toHaveBeenCalled();
    expect(renameDialog()).not.toBeNull();
    expect(document.querySelector('#path-rename-error')?.textContent).toContain('120');
  });

  it('服务端拒绝（如生成中/无权）：弹层保留、原值不改、内联错误 + toast 提示', async () => {
    const w = await mountPage();
    apiPatch.mockRejectedValueOnce({ message: '路径正在生成中，生成完成后才能重命名' });
    await openRenameFlow(w, 0);
    await typeTitle('不会生效的新标题');
    await pressEnter();
    expect(renameDialog()).not.toBeNull();
    expect(document.querySelector('#path-rename-error')?.textContent).toContain('路径正在生成中');
    expect(toast.error).toHaveBeenCalledWith('路径正在生成中，生成完成后才能重命名');
    expect(cardTitles(w)).toEqual(['路径一', '路径二', '路径三']);
    // 失败后可重试：输入框仍可用、按钮重新可用
    expect(renameInput().disabled).toBe(false);
    expect((document.querySelector('.rename-dialog__save') as HTMLButtonElement).disabled).toBe(false);
  });

  it('点击遮罩取消；Tab 在弹层内循环（焦点圈定）', async () => {
    const w = await mountPage();
    await openRenameFlow(w, 0);
    // 改一下标题让「保存」可用（未改动时保存按钮禁用，Tab 圈定只在可用控件间循环）
    await typeTitle('新的标题');
    const input = renameInput();
    const save = document.querySelector('.rename-dialog__save') as HTMLButtonElement;
    save.focus();
    save.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    await nextTick();
    expect(document.activeElement).toBe(input);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    await nextTick();
    expect(document.activeElement).toBe(save);
    // 遮罩 mousedown.self → 取消
    const mask = document.querySelector('.rename-mask') as HTMLElement;
    mask.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    await settle();
    expect(renameDialog()).toBeNull();
    expect(apiPatch).not.toHaveBeenCalled();
  });
});

function confirmModal(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('.pcard__confirm');
}
function confirmButtonByText(text: string): HTMLButtonElement {
  const btn = Array.from(confirmModal()?.querySelectorAll<HTMLButtonElement>('button') ?? []).find((b) => b.textContent?.trim() === text);
  if (!btn) throw new Error(`confirm button not found: ${text}`);
  return btn;
}

describe('归档', () => {
  it('确认弹窗如实说明后果（移出列表且无法继续学习、暂不支持自助恢复、数据保留）', async () => {
    const w = await mountPage();
    await openMenu(w, 2);
    await menuItemByText(w, '归档').trigger('click');
    await settle();
    const confirm = confirmModal();
    expect(confirm).not.toBeNull();
    expect(confirm!.textContent).toContain('归档后将从你的路径列表移除，无法继续学习');
    expect(confirm!.textContent).toContain('暂不支持自助恢复');
    expect(confirm!.textContent).toContain('如需恢复请联系管理员');
    expect(confirm!.textContent).toContain('学习记录会保留');
    // 防误触：确认前不调用 API；取消后弹窗消失
    expect(apiPatch).not.toHaveBeenCalled();
    confirmButtonByText('取消').click();
    await settle();
    expect(confirmModal()).toBeNull();
    expect(apiPatch).not.toHaveBeenCalled();
    expect(cardTitles(w)).toEqual(['路径一', '路径二', '路径三']);
  });

  it('确认归档 → PATCH archived:true → 卡片从列表消失 + toast + 刷新；数据库保留在 fake server 中', async () => {
    const w = await mountPage();
    await openMenu(w, 2);
    await menuItemByText(w, '归档').trigger('click');
    await settle();
    confirmButtonByText('归档').click();
    await settle();
    expect(apiPatch).toHaveBeenCalledWith('/learning/paths/p3', { archived: true });
    expect(w.findAll('.pcard')).toHaveLength(2);
    expect(cardTitles(w)).toEqual(['路径一', '路径二']);
    expect(toast.success).toHaveBeenCalledWith('已归档「路径三」，已移出列表且无法继续学习；如需恢复请联系管理员');
    expect(apiGet.mock.calls.filter(([url]) => url === '/learning/paths').length).toBeGreaterThanOrEqual(2);
    // 归档保留数据，但学习者侧无法继续学习
    expect(serverRows.find((r) => r.id === 'p3')?.status).toBe('archived');
    expect(confirmModal()).toBeNull();
  });

  it('归档失败：卡片还原回列表 + 后端错误 toast', async () => {
    const w = await mountPage();
    apiPatch.mockRejectedValueOnce({ message: '路径正在生成中，生成完成后才能归档' });
    await openMenu(w, 0);
    await menuItemByText(w, '归档').trigger('click');
    await settle();
    confirmButtonByText('归档').click();
    await settle();
    expect(cardTitles(w)).toEqual(['路径一', '路径二', '路径三']);
    expect(toast.error).toHaveBeenCalledWith('路径正在生成中，生成完成后才能归档');
    expect(confirmModal()).toBeNull();
    expect(serverRows.find((r) => r.id === 'p1')?.status).toBe('active');
  });
});

describe('菜单键盘可达 / 防误触 / 删除回归', () => {
  it('触发器 ArrowDown 打开并聚焦首项；↑↓/Home/End 循环；Esc 关闭并还焦点；菜单项可用 Enter 触发', async () => {
    const w = await mountPage();
    const trigger = w.find('.pcard__more');
    await trigger.trigger('keydown', { key: 'ArrowDown' });
    await settle();
    expect(w.find('[role="menu"]').exists()).toBe(true);
    const items = menuItems(w);
    expect(document.activeElement).toBe(items[0].element);
    items[0].element.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    await nextTick();
    expect(document.activeElement).toBe(items[1].element);
    items[1].element.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
    await nextTick();
    expect(document.activeElement).toBe(items[items.length - 1].element);
    items[items.length - 1].element.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    await nextTick();
    expect(document.activeElement).toBe(items[0].element);
    items[0].element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await settle();
    expect(w.find('[role="menu"]').exists()).toBe(false);
    expect(document.activeElement).toBe(trigger.element);

    // 键盘打开菜单后原生 button 的 Enter 激活（浏览器会合成 click；jsdom 不合成，这里直接派发 click）
    await trigger.trigger('keydown', { key: 'ArrowDown' });
    await settle();
    expect(document.activeElement).toBe(menuItems(w)[0].element);
    await menuItems(w)[0].trigger('click');
    await settle();
    expect(apiPatch).toHaveBeenCalledWith('/learning/paths/p1', { pinned: true });
  });

  it('菜单开着时页面滚动 / 点击遮罩会收起（滚动不残留菜单）', async () => {
    const w = await mountPage();
    await openMenu(w, 0);
    document.dispatchEvent(new Event('scroll'));
    await nextTick();
    expect(w.find('[role="menu"]').exists()).toBe(false);
    await openMenu(w, 0);
    await w.find('.pcard__menu-scrim').trigger('click');
    await nextTick();
    expect(w.find('[role="menu"]').exists()).toBe(false);
  });

  it('删除路径仍走原确认流程（不回归）', async () => {
    const w = await mountPage();
    await openMenu(w, 0);
    await menuItemByText(w, '删除路径').trigger('click');
    await settle();
    expect(confirmModal()?.textContent).toContain('删除「路径一」？');
    expect(confirmModal()?.textContent).toContain('学习进度、掌握记录、知识图谱关联将永久删除，无法恢复');
    expect(confirmModal()?.textContent).toContain('历史课堂记录保留在学习历史');
    expect(apiDelete).not.toHaveBeenCalled();
    confirmButtonByText('永久删除').click();
    await settle();
    expect(apiDelete).toHaveBeenCalledWith('/learning/paths/p1', { timeout: 300000 });
    expect(cardTitles(w)).toEqual(['路径二', '路径三']);
    expect(toast.success).toHaveBeenCalledWith('已删除「路径一」');
  });
});

describe('移动端与可访问静态契约', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const read = (rel: string) => readFileSync(resolve(here, rel), 'utf8');
  const page = read('../V2LearningPaths.vue');
  const menu = read('../PathCardMenu.vue');
  const dialog = read('../PathRenameDialog.vue');

  it('菜单触发器 36×36 可点区（窄屏再外扩），菜单项移动 44 触控带；有 focus-visible', () => {
    expect(menu).toMatch(/\.pcard__more \{[^}]*width: 36px; height: 36px;/s);
    expect(menu).toMatch(/@media \(max-width: 1100px\)[\s\S]*?\.pcard__more::before \{[^}]*inset: -8px -7px;/);
    expect(menu).toMatch(/@media \(max-width: 1100px\)[\s\S]*?\.pcard__menu-item \{ min-height: 44px; \}/);
    expect(menu).toContain('.pcard__menu-item:focus-visible');
    expect(menu).toContain('min-height: 40px');
  });

  it('重命名不使用 window.prompt；弹层 aria 语义/焦点管理/移动端按钮 44 高齐全', () => {
    expect(page).not.toContain('window.prompt');
    expect(page).not.toMatch(/[^a-zA-Z]prompt\(/);
    expect(dialog).toContain('role="dialog"');
    expect(dialog).toContain('aria-modal="true"');
    expect(dialog).toContain('aria-labelledby="path-rename-title"');
    expect(dialog).toContain('@keydown.enter.prevent="onSubmit"');
    expect(dialog).toContain('Escape');
    expect(dialog).toContain('@media (max-width: 1023px)');
    expect(dialog).toMatch(/@media \(max-width: 1023px\)[\s\S]*?min-height: 44px;/);
    expect(dialog).toContain('@mousedown.self="onCancel"');
  });

  it('归档确认文案不含「可恢复」误导；明确移出列表且无法继续学习 + 联系管理员恢复', () => {
    expect(page).toContain('归档后将从你的路径列表移除，无法继续学习；学习记录会保留，暂不支持自助恢复，如需恢复请联系管理员。');
  });
});
