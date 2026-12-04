/**
 * 选身份卡列表的排版与信息层级（2026-12-04 走查）。
 *
 * 此前选卡行直接复用 `.mk-field--switch`（grid + flex-wrap: wrap）：文本一长整块折到
 * 勾选框下方，勾选框孤零零悬在文字上方；标题 / 目标 / 档位 / 卡号还挤在同一段内联文字里，
 * 长卡号被硬拆成两行。这里钉住重构后的结构：
 * 1. 勾选框与正文横向排列，且勾选框不参与收缩；
 * 2. 标题与「档位 + 卡号」在第一行两端对齐，目标描述单独第二行；
 * 3. 卡号等宽且禁止断词。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import CardDeriveDialog from '../CardDeriveDialog.vue';

vi.mock('@/api/adminApi', () => ({
  adminVirtualLearnersApi: {
    cardsTasks: vi.fn(async () => ({ data: { data: { groups: [] } } })),
    cardsClone: vi.fn(async () => ({ data: { data: { created: [], failed: [] } } }))
  }
}));

const CARDS = [
  {
    profileId: 'p_e10',
    name: '今天要交总表的行政',
    goal: '今天把两张表头不一样的月度表拼成一张能交差的总表',
    cardKey: 'golden-E10-excel-oneoff',
    tags: ['E', 'negative']
  },
  {
    profileId: 'p_e04',
    name: '串并联总分不清的初三生',
    goal: '看懂串并联——给你一张混联电路图能稳定说清谁和谁并联',
    cardKey: 'golden-E04-circuit-basics',
    tags: ['E']
  }
];

function mountDialog() {
  return mount(CardDeriveDialog, { global: { stubs: { teleport: true } } });
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('CardDeriveDialog 选卡列表排版（2026-12-04）', () => {
  it('勾选框与正文横向排列：行容器是 flex，勾选框不收缩', async () => {
    const w = mountDialog();
    (w.vm as unknown as { openPicker: (c: unknown) => void }).openPicker(CARDS);
    await nextTick();

    const row = w.find('.cdd-cards li .cdd-card__row');
    expect(row.exists()).toBe(true);
    // 行内直接子节点 = 勾选框 + 正文块（不再把 checkbox 塞进 grid 表单域里）
    expect(row.find('.cdd-card__check').exists()).toBe(true);
    expect(row.find('.cdd-card__body').exists()).toBe(true);
    expect(row.element.firstElementChild?.classList.contains('cdd-card__check')).toBe(true);
    // 旧的纵向表单域类不再出现（那正是勾选框独占一行的根因）
    expect(w.find('.cdd-card__pick').exists()).toBe(false);
    expect(w.find('.mk-field--switch').exists()).toBe(false);
    w.unmount();
  });

  it('第一行左标题、右「档位 + 卡号」；目标描述单独第二行', async () => {
    const w = mountDialog();
    (w.vm as unknown as { openPicker: (c: unknown) => void }).openPicker(CARDS);
    await nextTick();

    const first = w.findAll('.cdd-cards li')[0];
    const line = first.find('.cdd-card__line');
    expect(line.find('.cdd-card__title').text()).toBe('今天要交总表的行政');
    // 元信息在标题同一行的右侧容器里，不跟标题混成一段内联文字
    const meta = line.find('.cdd-card__meta');
    expect(meta.find('.cdd-card__badge').text()).toContain('E · 窄目标');
    expect(meta.find('.cdd-card__key').text()).toBe('#E10');
    // 目标描述不在第一行容器内
    expect(line.text()).not.toContain('两张表头不一样');
    expect(first.find('.cdd-card__summary').text()).toContain('两张表头不一样');
    w.unmount();
  });

  it('E 档标签是「窄目标」而非「边界负样本」（负样本身份走 tags 徽标）', async () => {
    const w = mountDialog();
    (w.vm as unknown as { openPicker: (c: unknown) => void }).openPicker(CARDS);
    await nextTick();

    const badges = w.findAll('.cdd-card__badge').map((b) => b.text());
    expect(badges.every((t) => !t.includes('边界负样本'))).toBe(true);
    expect(badges[0]).toContain('窄目标');
    w.unmount();
  });

  it('角色名剥掉「想…」前缀，长目标不再占标题位', async () => {
    const w = mountDialog();
    (w.vm as unknown as { openPicker: (c: unknown) => void }).openPicker(CARDS);
    await nextTick();

    const titles = w.findAll('.cdd-card__title').map((t) => t.text());
    expect(titles).toEqual(['今天要交总表的行政', '串并联总分不清的初三生']);
    w.unmount();
  });

  it('卡号等宽且禁止断词（CSS 契约：不再被连字符硬拆两行）', async () => {
    const Source = (await import('../CardDeriveDialog.vue?raw')).default as string;
    const rule = Source.slice(
      Source.indexOf('.cdd-card__key {'),
      Source.indexOf('}', Source.indexOf('.cdd-card__key {'))
    );
    expect(rule).toContain('white-space: nowrap');
    const listRule = Source.slice(
      Source.indexOf('.cdd-cards {'),
      Source.indexOf('}', Source.indexOf('.cdd-cards {'))
    );
    // 上下 padding 消除首项被滚动区顶边裁切
    expect(listRule).toContain('padding: 4px 0');
    expect(listRule).toContain('max-height');
  });

  it('选卡步用更宽的面板（720px 下信息挤爆）', async () => {
    const w = mountDialog();
    (w.vm as unknown as { openPicker: (c: unknown) => void }).openPicker(CARDS);
    await nextTick();

    expect(w.find('.cdd-panel--picker').exists()).toBe(true);
    const Source = (await import('../CardDeriveDialog.vue?raw')).default as string;
    expect(Source).toContain('width: min(760px, 100%)');
    w.unmount();
  });
});
