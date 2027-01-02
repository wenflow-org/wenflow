/**
 * Announcements 列表布局冒烟（P1：两行公告下方 760px 全宽空白灰区修复）：
 * 1. 有数据时列表容器带 an-list 兜底高度类（复用空态 --mk-empty-min-h 口径），卡片铺满页面
 * 2. 空态（无数据）不渲染 an-list，走 mk-empty 空态
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import Announcements from '../Announcements.vue';
import { liveAnnouncements } from '../live';
import { setServerTimeZone, resetServerTimeZoneForTest } from '@/utils/serverClock';

const { apiObject } = vi.hoisted(() => ({
  apiObject: (): Record<string, unknown> =>
    new Proxy({} as Record<string, unknown>, {
      get: (_t, prop) => {
        if (typeof prop !== 'string' || prop === 'then') return undefined;
        return vi.fn(async () => ({ data: {} }));
      }
    })
}));

vi.mock('../live', async () => {
  const { ref } = await import('vue');
  return {
    liveAnnouncements: ref<Record<string, unknown>[]>([]),
    liveLoading: ref(false),
    liveFailures: ref<Record<string, string>>({}),
    liveCreateAnnouncement: vi.fn(async () => {}),
    liveUpdateAnnouncement: vi.fn(async () => {}),
    livePublishAnnouncement: vi.fn(async () => {}),
    liveArchiveAnnouncement: vi.fn(async () => {}),
    liveDeleteAnnouncement: vi.fn(async () => {}),
    timeAgo: () => 'x',
    errMsg: (e: unknown) => String(e),
    totalPagesOf: (total: number, pageSize: number) => Math.max(1, Math.ceil(total / Math.max(1, pageSize)))
  };
});

vi.mock('../store', async () => {
  const { ref } = await import('vue');
  return {
    dataSource: ref('live'),
    isLive: ref(true),
    intent: { quickAction: '' }
  };
});

vi.mock('@/api/adminApi', () => ({
  adminAnnouncementsApi: apiObject()
}));

function makeAnnouncement(id: string) {
  return {
    id,
    title: `公告 ${id}`,
    body: '正文',
    severity: 'info' as 'info' | 'warning' | 'critical',
    status: 'published' as 'draft' | 'published' | 'archived',
    audience: 'all' as const,
    publishedAt: '2026-07-25T02:00:00Z',
    expiresAt: null,
    createdBy: null,
    createdAt: '2026-07-20T02:00:00Z'
  };
}

async function mountAnnouncements() {
  const w = mount(Announcements);
  await flushPromises();
  await nextTick();
  return w;
}

describe('Announcements 列表布局（P1：空白灰区消除）', () => {
  beforeEach(() => {
    liveAnnouncements.value = [];
  });

  it('有数据时列表容器带 an-list 类（min-height 兜底，行数少时卡片铺满页面）', async () => {
    liveAnnouncements.value = [makeAnnouncement('a1'), makeAnnouncement('a2')];
    const w = await mountAnnouncements();
    const list = w.find('.an-list');
    expect(list.exists()).toBe(true);
    expect(list.classes()).toContain('mk-table-scroll');
    expect(list.find('table.mk-table').exists()).toBe(true);
    expect(w.findAll('tbody tr')).toHaveLength(2);
    w.unmount();
  });

  it('空态（无数据）不渲染 an-list，走 mk-empty 空态', async () => {
    const w = await mountAnnouncements();
    expect(w.find('.an-list').exists()).toBe(false);
    expect(w.find('.mk-empty').exists()).toBe(true);
    w.unmount();
  });

  /** 2026-10-26 用户「重新设计一下」：主操作曾独占页签条下面一整行、靠右浮在卡片之外 */
  it('「新建公告」在卡头右组（不再有卡外工具行，状态条也不再重复一个入口）', async () => {
    liveAnnouncements.value = [makeAnnouncement('a1')];
    const w = await mountAnnouncements();
    const right = w.find('.mk-card__head-right');
    expect(right.exists()).toBe(true);
    expect(right.text()).toContain('新建公告');
    expect(right.find('.mk-btn--primary').exists()).toBe(true);
    expect(w.find('.an-toolbar').exists()).toBe(false);
    expect(w.findAll('.mk-status__actions')).toHaveLength(0);
    w.unmount();
  });

  /** 2026-11-30：非破坏性高频操作平铺在左，下线 / 删除收进 ⋯，避免红色下线紧挨编辑。 */
  it('公告行操作：编辑在左，下线与删除收进更多菜单', async () => {
    liveAnnouncements.value = [makeAnnouncement('a1')];
    const w = await mountAnnouncements();
    const actions = w.find('tbody .mk-actions');
    expect(actions.findAll('button.mk-link').map((b) => b.text())).toEqual(['编辑']);
    expect(actions.text()).not.toContain('下线');

    await actions.find('.mk-menu__btn').trigger('click');
    await nextTick();
    expect(actions.findAll('.mk-menu__item').map((b) => b.text())).toEqual(['下线', '删除']);
    w.unmount();
  });

  /**
   * 2026-12-12 4K 走查：自动布局把 发布/过期 两列各撑到 ~600px、标题只有 762px。
   * 大屏按比例定宽，标题拿剩余空间，日期列收到内容宽。
   */
  it('大屏（≥2000px）公告表按比例定宽，标题列为主列', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/views/admin/Announcements.vue'), 'utf8');
    const block = src.match(/@media \(min-width: 2000px\) \{[\s\S]*?\n\}/)?.[0] ?? '';
    expect(block).toMatch(/\.ann-table \.ann-c-title \{ width: 36%; \}/);
    expect(block).toMatch(/\.ann-table \.ann-c-published \{ width: 11%; \}/);
    expect(block).toMatch(/\.ann-table \.ann-c-expires \{ width: 11%; \}/);
  expect(block).toMatch(/\.ann-table \.mk-c-act \{ width: 9%; min-width: 140px; \}/);
  });

  it('表头各列挂上定宽钩子类', async () => {
    liveAnnouncements.value = [makeAnnouncement('a1')];
    const w = await mountAnnouncements();
    const heads = w.findAll('thead th').map((th) => th.classes());
    for (const cls of ['ann-c-title', 'ann-c-audience', 'ann-c-severity', 'ann-c-status', 'ann-c-published', 'ann-c-expires', 'ann-c-author']) {
      expect(heads.some((c) => c.includes(cls))).toBe(true);
    }
    w.unmount();
  });

  /* 2027-01-02 用户「一致」：公告表是 R10 留下的同类左对齐特例，按平台规范（ADMIN_VISUAL_LAYER_SPEC §4.2）
     回到 th.mk-th--right.mk-c-act + .mk-actions 右对齐；移动端卡片内操作行仍由 ann-mobile.css 左对齐。 */
  it('操作列走平台规范右对齐：th.mk-th--right.mk-c-act，不再保留只在本页生效的左对齐特例', async () => {
    liveAnnouncements.value = [makeAnnouncement('a1')];
    const w = await mountAnnouncements();
    const actTh = w.findAll('thead th').at(-1)!;
    expect(actTh.text()).toBe('操作');
    expect(actTh.classes()).toContain('mk-th--right');
    expect(actTh.classes()).toContain('mk-c-act');
    expect(w.findAll('tbody tr')[0].findAll('td').at(-1)!.find('.mk-actions').exists()).toBe(true);
    w.unmount();

    const src = readFileSync(resolve(process.cwd(), 'src/views/admin/Announcements.vue'), 'utf8');
    expect(src).toContain('<th scope="col" class="mk-th--right mk-c-act">操作</th>');
    expect(src).not.toContain('.ann-table .ann-c-act { text-align: left; }');
    expect(src).not.toContain('.ann-table .an-td-actions .mk-actions { justify-content: flex-start; }');
    // 移动端卡片左对齐仍由 ann-mobile.css 负责，不受本页桌面规则影响
    const mobile = readFileSync(resolve(process.cwd(), 'src/views/admin/announcements/ann-mobile.css'), 'utf8');
    expect(mobile).toContain('.an-list .ann-table .mk-actions {');
    expect(mobile).toContain('justify-content: flex-start;');
  });

  /* 2026-12-21 R10：公告发布时间列必须按应用时区（不是浏览器本地时区）显示。
     此前 fmtDate 用 getFullYear/getHours：PST 浏览器下 2026-12-21 03:35（北京）会显示成 12-20。 */
  it('发布时间列按应用时区显示（浏览器在 PST 也不掉一天）', async () => {
    setServerTimeZone('America/Los_Angeles');
    try {
      liveAnnouncements.value = [{ ...makeAnnouncement('a1'), publishedAt: '2026-12-21T03:35:00+08:00' }];
      const w = await mountAnnouncements();
      const cells = w.findAll('tbody tr')[0].findAll('td');
      expect(cells[4].text()).toBe('2026-12-20 11:35');
      w.unmount();
    } finally {
      resetServerTimeZoneForTest();
    }
  });

  /* 2026-12-22 R16：用户所报「正文 2026-12-21 03:35 / 左侧发布 2026-12-20 03:35」是 R10 修复前的
     PST 本地格式化（浏览器本地时间 12-20 11:35），且原公告已被 R10-ops 删除，当前 dev.db 公告 0 行。
     这里用原公告的真实 publishedAt（2026-12-21 03:35 北京 = 2026-12-20T19:35Z）锁死：
     应用时区 Asia/Shanghai 下「发布」列与正文手写维护时间同为 2026-12-21 03:35，并在卡头可见标注。 */
  it('2026-12-21 03:35（北京）不改正文也显示 2026-12-21 03:35，卡头带可见时区标注', async () => {
    setServerTimeZone('Asia/Shanghai');
    try {
      liveAnnouncements.value = [{
        ...makeAnnouncement('a1'),
        title: '[R10-ops] 维护公告 2026-12-21',
        body: '维护时间：2026-12-21（北京时间）03:35 起，预计 30 分钟完成。',
        publishedAt: '2026-12-21T03:35:00+08:00'
      }];
      const w = await mountAnnouncements();
      const cells = w.findAll('tbody tr')[0].findAll('td');
      expect(cells[4].text()).toBe('2026-12-21 03:35');
      expect(cells[4].attributes('title')).toContain('2026-12-21 03:35:00 北京时间（UTC+8）');
      expect(w.text()).toContain('时间口径：北京时间（UTC+8）');
      w.unmount();
    } finally {
      resetServerTimeZoneForTest();
    }
  });
});

/* 2026-12-21 R10：编辑公告未改动任何字段时「保存修改」不得可点（避免空写/误以为有改动）。 */
describe('编辑公告 · 未改动时保存按钮禁用', () => {
  beforeEach(() => {
    liveAnnouncements.value = [makeAnnouncement('a1')];
  });

  it('打开编辑弹窗未改动 → 保存修改 disabled；改标题后才可点', async () => {
    const w = await mountAnnouncements();
    const edit = w.findAll('button').find((b) => b.text() === '编辑');
    expect(edit).toBeTruthy();
    await edit!.trigger('click');
    await nextTick();
    const save = () => [...document.body.querySelectorAll<HTMLButtonElement>('.mk-modal__foot button')]
      .find((b) => b.textContent?.includes('保存修改'));
    expect(save()).toBeTruthy();
    expect(save()!.disabled).toBe(true);
    const input = document.body.querySelector<HTMLInputElement>('.mk-modal input');
    expect(input).toBeTruthy();
    input!.value = '改过的标题';
    input!.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    expect(save()!.disabled).toBe(false);
    w.unmount();
  });
});

/* 2026-12-12 走查：只填标题时「存为草稿 / 创建并发布」整组置灰，页面上没有任何说明。
   现在页脚左贴一句「还缺：…」，补齐即消失——灰按钮不再是无解释的死路。 */
describe('新建公告 · 置灰主按钮的缺项提示', () => {
  beforeEach(() => {
    liveAnnouncements.value = [];
  });

  it('未填必填时写明缺项，补齐后提示消失且主按钮可点', async () => {
    const w = await mountAnnouncements();
    const openBtn = w.findAll('button').find((b) => b.text().includes('新建公告'));
    expect(openBtn).toBeTruthy();
    await openBtn!.trigger('click');
    await nextTick();

    const need = () => document.body.querySelector('.mk-modal__need')?.textContent?.trim();
    expect(need()).toBe('还缺：标题、正文');

    const input = document.body.querySelector<HTMLInputElement>('.mk-modal input');
    expect(input).toBeTruthy();
    input!.value = '走查标题';
    input!.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    expect(need()).toBe('还缺：正文');

    const textarea = document.body.querySelector<HTMLTextAreaElement>('.mk-modal textarea');
    expect(textarea).toBeTruthy();
    textarea!.value = '走查正文';
    textarea!.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    expect(document.body.querySelector('.mk-modal__need')).toBeNull();

    const publish = [...document.body.querySelectorAll<HTMLButtonElement>('.mk-modal__foot button')]
      .find((b) => b.textContent?.includes('创建并发布'));
    expect(publish).toBeTruthy();
    expect(publish!.disabled).toBe(false);
    w.unmount();
  });
});
