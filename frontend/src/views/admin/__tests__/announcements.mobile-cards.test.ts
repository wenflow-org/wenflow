/**
 * REAL-B-WRITES-02：390 下公告 8 列表（876–981px）横排在 348px 滚动口内，状态 / 发布 / 编辑 / ⋯ 全在屏外，
 * 发布后列宽随状态漂移还会把 ⋯ 再甩出可视区。修复：≤760px 逐条卡片化（td 挂 data-label 回显列语义，
 * 操作列整行垫底），桌面 1440 的八列表格不变。行为断言 + 源码守卫（样式独立成 announcements/ann-mobile.css，
 * 以守住 Announcements.vue 的 filesize 冻结）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import Announcements from '../Announcements.vue';
import { liveAnnouncements } from '../live';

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
  return { dataSource: ref('live'), isLive: ref(true), intent: { quickAction: '' } };
});

vi.mock('@/api/adminApi', () => ({ adminAnnouncementsApi: apiObject() }));

type Status = 'draft' | 'published' | 'archived';
type Severity = 'info' | 'warning' | 'critical';
type Audience = 'all' | 'learner' | 'admin';

function makeAnnouncement(
  id: string,
  overrides: Partial<{ status: Status; severity: Severity; audience: Audience; title: string; createdBy: string | null }> = {}
) {
  return {
    id,
    title: `公告 ${id}`,
    body: '正文',
    severity: 'info' as Severity,
    status: 'published' as Status,
    audience: 'all' as Audience,
    publishedAt: '2026-07-25T02:00:00Z',
    expiresAt: null,
    createdBy: 'admin' as string | null,
    createdAt: '2026-07-20T02:00:00Z',
    ...overrides
  };
}

const VUE_PATH = resolve(process.cwd(), 'src/views/admin/Announcements.vue');
const CSS_PATH = resolve(process.cwd(), 'src/views/admin/announcements/ann-mobile.css');
const LABELS = ['受众', '级别', '状态', '发布', '过期', '创建人', '操作'];

async function mountAnnouncements() {
  const w = mount(Announcements);
  await flushPromises();
  await nextTick();
  return w;
}

describe('公告 390 移动卡片（REAL-B-WRITES-02）', () => {
  beforeEach(() => {
    liveAnnouncements.value = [];
  });

  it('三态公告的 8 个单元格全部保留：标题不挂 data-label，后 7 列带 data-label 供卡片回显', async () => {
    liveAnnouncements.value = [
      makeAnnouncement('draft', { status: 'draft', severity: 'warning', audience: 'learner' }),
      makeAnnouncement('published'),
      makeAnnouncement('archived', { status: 'archived', audience: 'admin', createdBy: 'ops-oncall@example.com' })
    ];
    const w = await mountAnnouncements();
    const rows = w.findAll('tbody tr');
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      const tds = row.findAll('td');
      expect(tds).toHaveLength(8);
      expect(tds[0].attributes('data-label')).toBeUndefined();
      expect(tds.slice(1).map((td) => td.attributes('data-label'))).toEqual(LABELS);
      // 操作列：卡片底部整行（CSS .an-td-actions）
      expect(tds[7].classes()).toContain('an-td-actions');
      expect(tds[7].find('.mk-actions').exists()).toBe(true);
    }
    w.unmount();
  });

  it('卡片内操作不缺项：草稿/已下线有发布+编辑+⋯，生效中只有编辑+⋯，⋯ 菜单仍可打开', async () => {
    liveAnnouncements.value = [
      makeAnnouncement('draft', { status: 'draft' }),
      makeAnnouncement('published'),
      makeAnnouncement('archived', { status: 'archived' })
    ];
    const w = await mountAnnouncements();
    const rows = w.findAll('tbody tr');
    expect(rows[0].findAll('.an-td-actions button.mk-link').map((b) => b.text())).toEqual(['发布', '编辑']);
    expect(rows[1].findAll('.an-td-actions button.mk-link').map((b) => b.text())).toEqual(['编辑']);
    expect(rows[2].findAll('.an-td-actions button.mk-link').map((b) => b.text())).toEqual(['发布', '编辑']);
    for (const row of rows) expect(row.find('.an-td-actions .mk-menu__btn').exists()).toBe(true);

    await rows[1].find('.an-td-actions .mk-menu__btn').trigger('click');
    await nextTick();
    expect(rows[1].findAll('.mk-menu__item').map((b) => b.text())).toEqual(['下线', '删除']);
    w.unmount();
  });

  it('Announcements.vue 通过 scoped 外部样式挂载移动卡片 CSS，模板与样式已接上', () => {
    const vue = readFileSync(VUE_PATH, 'utf8');
    expect(vue).toContain('<style scoped src="./announcements/ann-mobile.css"></style>');
    expect(vue.match(/data-label="受众"/g)).toHaveLength(1);
    expect(vue.match(/data-label="级别"/g)).toHaveLength(1);
    expect(vue.match(/data-label="状态"/g)).toHaveLength(1);
    expect(vue.match(/data-label="发布"/g)).toHaveLength(1);
    expect(vue.match(/data-label="过期"/g)).toHaveLength(1);
    expect(vue.match(/data-label="创建人"/g)).toHaveLength(1);
    expect(vue).toContain('<td data-label="操作" class="an-td-actions">');
  });

  it('≤760px 卡片化规则齐全且全部关在 media query 内；桌面 1440 的八列表格 / 4K 定宽规则不变', () => {
    const vue = readFileSync(VUE_PATH, 'utf8');
    const css = readFileSync(CSS_PATH, 'utf8');
    const block = css.match(/@media \(max-width: 760px\) \{[\s\S]*?\n\}/)?.[0] ?? '';
    expect(block).not.toBe('');
    // 隐藏表头；每条 tr 变成可换行的卡片；td 取消 nowrap 与桌面行高
    expect(block).toContain('.an-list .ann-table thead { display: none; }');
    expect(block).toContain('.an-list .ann-table tbody tr {');
    expect(block).toContain('display: flex;');
    expect(block).toContain('flex-wrap: wrap;');
    expect(block).toContain('white-space: normal;');
    expect(block).toContain('overflow-wrap: anywhere;');
    // 标题完整换行、取消桌面 ellipsis；正文预览不限宽
    expect(block).toContain('.an-list .ann-table tbody td:first-child .notice-title {');
    expect(block).toContain('text-overflow: clip;');
    expect(block).toContain('.an-list .ann-table tbody td:first-child .an-body { max-width: none; }');
    // 后 7 列靠 data-label 回显；操作列整行垫底可点
    expect(block).toContain('content: attr(data-label);');
    expect(block).toContain('.an-list .ann-table tbody td.an-td-actions {');
    expect(block).toMatch(/\.an-td-actions \{[\s\S]*?flex: 1 1 100%;/);
    // 无横向滚动口；关掉 fill 表格的 mask（否则最后一张卡片的操作行被渐隐）
    expect(block).toContain('overflow-x: visible;');
    expect(block).toContain('mask-image: none;');
    expect(block).toContain('animation: none;');
    // 全部规则都在媒体查询内：桌面（含 1440 / ≥2000）读不到任何卡片规则
    expect(css.replace(block, '')).not.toContain('.an-list');
    // 桌面规则留在原文件且未被改：标题列下限 + 4K 比例定宽块
    expect(vue).toContain('.ann-table .ann-c-title { min-width: 220px; }');
    expect(vue).toMatch(/@media \(min-width: 2000px\) \{[\s\S]*?\.ann-table \.ann-c-title \{ width: 36%; \}/);
    expect(css).not.toContain('min-width: 2000px');
    expect(block).not.toContain('.ann-c-title');
  });
});
