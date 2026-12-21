/**
 * 2026-12-21 R10：C 端成就页交互补全回归。
 * ① 点卡片 → 详情弹窗（条件/进度/解锁时间/Esc 关闭）；
 * ② 点分享 → 预览弹窗（先看文案，再复制或系统分享；复制有明确成功/失败反馈）；
 * ③ 骨架屏与最终网格复用同一列定义（不再先单列再跳四列）；
 * ④ 『速成高手』类型文案为「学习效率」，与管理员端共用同一份映射。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import V2Achievements from '../V2Achievements.vue';

const getMock = vi.hoisted(() => vi.fn());

vi.mock('@/utils/api', () => ({
  default: { get: getMock },
  USER_SESSION_KEY: 'wenflow_session',
  hasUserSession: () => false
}));
vi.mock('@/components/user/CapabilityShell.vue', () => ({ default: { template: '<div><slot /></div>' } }));
vi.mock('vue-router', () => ({
  useRoute: () => ({ query: {} }),
  useRouter: () => ({ replace: vi.fn(async () => {}) })
}));

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(resolve(here, '../V2Achievements.vue'), 'utf8');

const ITEMS = [
  {
    id: 'ktl_5', name: '知识积累', description: '掌握 3 个知识点', type: 'mastery',
    unlocked: true, earnedAt: '2026-12-18T04:56:00',
    progress: { current: 3, total: 3, percentage: 100 },
  },
  {
    id: 'speed_learner', name: '速成高手', description: '比预计时间提前 50% 完成任务', type: 'efficiency',
    unlocked: false, progress: { current: 0, total: 1, percentage: 0 },
  },
];

async function mountAch(items: unknown[] = ITEMS) {
  getMock.mockResolvedValue({ success: true, data: items });
  const w = mount(V2Achievements);
  await flushPromises();
  await nextTick();
  return w;
}

function panel(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('[role="dialog"]');
}
function buttonByText(root: ParentNode, text: string): HTMLButtonElement | undefined {
  return Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent?.trim() === text);
}

beforeEach(() => {
  getMock.mockReset();
  document.body.innerHTML = '';
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('成就详情弹窗', () => {
  it('点卡片打开详情：条件、状态、解锁时间齐全；Esc 关闭', async () => {
    const w = await mountAch();
    await w.find('.ach-card__hit').trigger('click');
    await nextTick();
    const dialog = panel();
    expect(dialog).toBeTruthy();
    expect(dialog!.textContent).toContain('知识积累');
    expect(dialog!.textContent).toContain('解锁条件');
    expect(dialog!.textContent).toContain('掌握 3 个知识点');
    expect(dialog!.textContent).toContain('已解锁');
    expect(dialog!.textContent).toContain('解锁时间');
    expect(dialog!.textContent).toContain('2026-12-18 04:56');

    dialog!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();
    expect(panel()).toBeNull();
    w.unmount();
  });

  it('未解锁卡显示当前进度；学习效率类型文案与图标区分', async () => {
    const w = await mountAch();
    await w.findAll('.ach-card__hit')[1].trigger('click');
    await nextTick();
    const dialog = panel();
    expect(dialog).toBeTruthy();
    expect(dialog!.textContent).toContain('速成高手');
    expect(dialog!.textContent).toContain('学习效率');
    expect(dialog!.textContent).toContain('未解锁');
    expect(dialog!.textContent).toContain('当前进度');
    expect(dialog!.textContent).toContain('0 / 1');
    expect(dialog!.textContent).not.toContain('知识掌握');
    w.unmount();
  });

  it('详情里的「分享成就」叠开分享预览，关闭分享后详情仍在', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn(async () => {}) } });
    const w = await mountAch();
    await w.find('.ach-card__hit').trigger('click');
    await nextTick();
    buttonByText(panel()!, '分享成就')!.click();
    await nextTick();
    const dialogs = document.body.querySelectorAll('[role="dialog"]');
    expect(dialogs.length).toBe(2);
    expect(dialogs[1].textContent).toContain('分享成就');
    buttonByText(dialogs[1], '关闭')!.click();
    await nextTick();
    expect(document.body.querySelectorAll('[role="dialog"]').length).toBe(1);
    expect(panel()!.textContent).toContain('解锁条件');
    w.unmount();
  });
});

describe('分享预览弹窗', () => {
  it('点分享只是开预览（不直接写剪贴板）；复制有成功反馈与 toast', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const w = await mountAch();
    await w.find('.ach-share').trigger('click');
    await flushPromises();
    await nextTick();
    expect(writeText).not.toHaveBeenCalled();
    const dialog = panel();
    expect(dialog).toBeTruthy();
    expect(dialog!.textContent).toContain('分享成就');
    expect(dialog!.textContent).toContain('我在问流解锁了成就');
    expect(dialog!.querySelector('textarea')?.value).toBe('我在问流解锁了成就「知识积累」');

    buttonByText(dialog!, '复制分享文案')!.click();
    await flushPromises();
    await nextTick();
    expect(writeText).toHaveBeenCalledWith('我在问流解锁了成就「知识积累」');
    expect(dialog!.textContent).toContain('已复制到剪贴板');
    expect(w.find('.ach-toast').text()).toContain('已复制到剪贴板');
    w.unmount();
  });

  it('剪贴板不可用时给出明确失败提示，并保留可选中的文案', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn(async () => { throw new Error('denied'); }) } });
    const w = await mountAch();
    await w.find('.ach-share').trigger('click');
    await flushPromises();
    await nextTick();
    const dialog = panel()!;
    buttonByText(dialog, '复制分享文案')!.click();
    await flushPromises();
    await nextTick();
    expect(dialog.textContent).toContain('复制失败，请长按或全选上方文案手动复制');
    expect(dialog.querySelector('textarea')?.readOnly).toBe(true);
    w.unmount();
  });
});

describe('骨架屏与最终网格同列', () => {
  it('loading 容器直接复用 .grid，内层 cards 骨架改为 display: contents 成为同一网格项', async () => {
    getMock.mockReturnValue(new Promise(() => {}));
    const w = mount(V2Achievements);
    await nextTick();
    expect(w.find('.ach__loading.grid').exists()).toBe(true);
    expect(w.find('.ach__loading .skeleton-loader--cards').exists()).toBe(true);
    expect(w.findAll('.ach__loading .skel-card').length).toBe(8);
    expect(source).toMatch(/\.ach__loading :deep\(\.skeleton-loader--cards\) \{ display: contents; \}/);
    w.unmount();
  });

  it('学习效率类型进入 C 端筛选文案（与管理员端共用映射）', async () => {
    const w = await mountAch([ITEMS[1]]);
    expect(w.findAll('.filter').some((b) => b.text() === '学习效率')).toBe(true);
    w.unmount();
  });
});
