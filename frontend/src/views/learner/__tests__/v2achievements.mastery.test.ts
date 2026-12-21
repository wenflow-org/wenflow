/**
 * V2Achievements 掌握类成就口径 + 去游戏化回归测试（2026-12-16 设计契约）：
 * ① 条件描述直接展示已掌握知识点数，不再把 KTL（学习负荷）包装成掌握水平；
 * ② C 端不再出现 XP / Lv. / 经验值奖励文案：概览条只讲解锁进度，已解锁状态为「已解锁」，
 *    分享文案不带奖励值；成就卡保持 1px 边框、0 阴影。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import V2Achievements from '../V2Achievements.vue';

const getMock = vi.hoisted(() => vi.fn());

// 组件经 api 模块取数据（会话键/会话判断的命名导出保持齐备）
vi.mock('@/utils/api', () => ({
  default: { get: getMock },
  USER_SESSION_KEY: 'wenflow_session',
  hasUserSession: () => false
}));

// 页面已收进个人中心壳：壳负责导航/页头/页脚，测试只关心页面内容，用透传 slot 的桩替掉
vi.mock('@/components/user/CapabilityShell.vue', () => ({ default: { template: '<div><slot /></div>' } }));
vi.mock('vue-router', () => ({
  useRoute: () => ({ query: {} }),
  useRouter: () => ({ replace: vi.fn(async () => {}) })
}));

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(resolve(here, '../V2Achievements.vue'), 'utf8');

function achievement(description: string) {
  return {
    id: 'a1',
    name: '成就一',
    description,
    xpReward: 100,
    type: 'mastery',
    unlocked: false,
    progress: { current: 5, total: 9, percentage: 55 }
  };
}

async function mountAch(descriptions: string[]) {
  // 后端统一响应体 { success, data }（axios 拦截器解包后的形态）
  getMock.mockResolvedValue({ success: true, data: descriptions.map(achievement) });
  const w = mount(V2Achievements);
  await flushPromises();
  return w;
}

describe('V2Achievements 掌握类成就口径', () => {
  it('直接展示已掌握知识点数，不再出现 KTL', async () => {
    const w = await mountAch(['掌握 3 个知识点', '掌握 5 个知识点', '掌握 10 个知识点']);
    const texts = w.findAll('.ach-card__desc').map((n) => n.text());
    expect(texts).toEqual([
      '掌握 3 个知识点',
      '掌握 5 个知识点',
      '掌握 10 个知识点'
    ]);
    expect(w.text()).not.toContain('KTL');
  });

  it('非掌握类描述原样展示', async () => {
    const w = await mountAch(['连续学习 7 天']);
    expect(w.text()).toContain('连续学习 7 天');
  });

  it('请求 /achievements/all 带浏览器 IANA tz（成就连续天数与页面 streak localDateKey 同源）', async () => {
    await mountAch(['连续学习 7 天']);
    const call = getMock.mock.calls.at(-1);
    expect(call?.[0]).toBe('/achievements/all');
    expect(call?.[1]).toEqual({ params: { tz: Intl.DateTimeFormat().resolvedOptions().timeZone } });
  });
});

describe('V2Achievements 去游戏化（2026-12-16 设计契约）', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    getMock.mockReset();
  });

  function mountMixed() {
    getMock.mockResolvedValue({
      success: true,
      data: [
        { ...achievement('掌握 3 个知识点'), id: 'u1', name: '知识积累', unlocked: true },
        { ...achievement('掌握 5 个知识点'), id: 'l1', name: '知识进阶', unlocked: false, progress: { current: 2, total: 5, percentage: 40 } }
      ]
    });
    return mount(V2Achievements);
  }

  it('概览条只保留解锁进度，不再输出奖励数值行', async () => {
    const w = mountMixed();
    await flushPromises();

    const kpi = w.find('.ov-line');
    expect(kpi.text()).toContain('1 / 2');
    expect(kpi.text()).toContain('个成就已解锁');
    expect(kpi.find('.ov-line__xp').exists()).toBe(false);
    expect(kpi.text()).not.toMatch(/\bXP\b/);
    expect(kpi.text()).not.toContain('10');
    expect(w.text()).not.toMatch(/Lv\./);
    w.unmount();
  });

  it('已解锁状态只写「已解锁」，未解锁仍保留进度读数', async () => {
    const w = mountMixed();
    await flushPromises();

    const states = w.findAll('.ach-card__state').map((n) => n.text());
    expect(states).toContain('已解锁');
    expect(states).toContain('未解锁 · 2 / 5');
    expect(w.text()).not.toContain('+100');
    expect(w.text()).not.toMatch(/\bXP\b/);
    expect(w.text()).not.toContain('经验');
    w.unmount();
  });

  it('分享先开预览（不静默调用系统分享）；确认后系统分享带同一文案，不带奖励值', async () => {
    const share = vi.fn(async (_payload: { title: string; text: string }) => {});
    vi.stubGlobal('navigator', { share });
    getMock.mockResolvedValue({
      success: true,
      data: [{ ...achievement('掌握 3 个知识点'), name: '知识积累', unlocked: true }]
    });
    const w = mount(V2Achievements);
    await flushPromises();

    await w.find('.ach-share').trigger('click');
    await flushPromises();
    // 点分享只开预览，不能直接调系统分享/静默复制
    expect(share).not.toHaveBeenCalled();
    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog).toBeTruthy();
    expect(dialog?.textContent).toContain('分享成就');
    expect(dialog?.querySelector('textarea')?.value).toBe('我在问流解锁了成就「知识积累」');
    const sysShare = Array.from(document.body.querySelectorAll('button'))
      .find((b) => b.textContent?.trim() === '系统分享');
    expect(sysShare).toBeTruthy();
    sysShare!.click();
    await flushPromises();
    expect(share).toHaveBeenCalledTimes(1);
    const payload = share.mock.calls[0][0];
    expect(payload).toEqual({ title: '知识积累', text: '我在问流解锁了成就「知识积累」' });
    expect(payload.text).not.toMatch(/XP|经验/);
    w.unmount();
    document.body.innerHTML = '';
  });

  it('成就卡 1px 边框、0 阴影；概览奖励行与账户经验值死代码已清', () => {
    const card = source.match(/\.card\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(card).toContain('border: 1px solid var(--line)');
    // 显式清零全局 .v2-page .card 的 --shadow-sm；只写「本地没提阴影」会在实机上仍带阴影。
    expect(card).toContain('box-shadow: none;');
    expect(source).not.toContain('.ov-line__xp');
    expect(source).not.toContain('totalXp');
    expect(source).not.toContain('useUserStore');
    expect(source).not.toContain('fetchProfile');
  });
});
