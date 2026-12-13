/**
 * 记忆与复习面板 redesign 契约（原独立页 2026-10-12 用户拍板并入学习者详情页签；
 * 列表态——到期时间轴 MkDistBand / 用户列表 / 跨用户 KPI——随页退役，相关用例一并撤除）：
 * - 挂载即按 userId 取明细；明细缺失给「暂无可复盘」兜底
 * - 到期清单预览：到期列「已逾期 N 天 / N 天后」相对表达，逾期着色，绝对时刻进 title
 * - P1#12：apply / rollback / recompute 失败不再静默——toast + 明细区 error 双出口
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const detail = vi.hoisted(() => vi.fn());
const recompute = vi.hoisted(() => vi.fn());
const apply = vi.hoisted(() => vi.fn());
const rollback = vi.hoisted(() => vi.fn());
const reject = vi.hoisted(() => vi.fn());

vi.mock('@/api/adminApi', () => ({
  adminMemoryReviewApi: { detail, recompute, apply, rollback, reject },
}));
vi.mock('../store', () => ({ openSubPage: vi.fn(), subPage: { value: null } }));
vi.mock('@/utils/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
// P1#12：明细态动作失败测试需要 askConfirm 直接放行（真实实现要人工点确认）
vi.mock('../useConfirm', () => ({ askConfirm: vi.fn(async () => true) }));

import MemoryReview from '../MemoryReview.vue';
import { toast } from '@/utils/toast';

// 到期日以「测试运行当天 0 点」为锚：页面用真实 new Date() 分桶，同一运行日内口径一致
const midnight = (() => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
})();
const at = (dayOffset: number) => {
  const d = new Date(midnight);
  d.setDate(d.getDate() + dayOffset);
  d.setHours(12, 0, 0, 0);
  return d.toISOString();
};

/** 明细响应夹具：audit 带 1 条可自动 proposal（默认勾选）+ 1 条可回滚归并 */
const makeDetail = (over: Record<string, unknown> = {}) => ({
  user: { name: '小明' },
  summary: { traces: 7, due: 2, duplicatedFamilies: 0, duplicatedTraces: 0, neverExtracted: 0, withFsrsState: 5 },
  reviewPlan: null,
  audit: {
    mode: 'observe',
    generatedAt: new Date().toISOString(),
    stats: { candidates: 2, proposed: 1, autoApplicable: 1, ambiguous: 0, applied: 0, deleted: 0 },
    proposals: [{ canonical: 'k1', aliases: ['k1a'], confidence: 0.9, lexicalSimilarity: 0.9, autoApplicable: true, rationale: '同义' }],
    ambiguous: [],
  },
  appliedMerges: {
    rollbackable: [{ mergeId: 'm1', canonical: 'k1', aliases: ['k1a'], appliedAt: new Date().toISOString(), rolledBackAt: null, deletedRows: 1 }],
    rolledBack: [],
    legacyWindowOnly: [],
  },
  duplicatedFamilies: [],
  duePreview: [],
  ...over,
});

async function mountPanels(detailBody: Record<string, unknown>) {
  detail.mockResolvedValue({ data: { data: detailBody } });
  const w = mount(MemoryReview, { props: { userId: 'u1' } });
  await flushPromises();
  return w;
}

describe('MemoryReview 面板（学习者详情页签内）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('挂载即按 userId 拉明细；取数失败在面板顶层亮错误条（不冒充「暂无数据」）', async () => {
    const w = await mountPanels(makeDetail());
    // 排序口径随请求下发（默认记忆强度升序）——到期预览只发前 20 条，排序须由后端在截断前做
    expect(detail).toHaveBeenCalledWith('u1', { dueSort: 'retention', dueOrder: 'asc' });
    expect(w.find('.mr__detail').exists()).toBe(true);

    detail.mockRejectedValueOnce(new Error('学习者不存在'));
    const failed = mount(MemoryReview, { props: { userId: 'u2' } });
    await flushPromises();
    expect(failed.find('.mr__detail').exists()).toBe(false);
    expect(failed.find('.mr__detail-error').exists()).toBe(true);
    expect(failed.find('.mr__detail-error').text()).toContain('学习者不存在');
    failed.unmount();
  });

  /** 2026-10-23 用户「还有后面的这几种文案」：卡头的机制/指路句撤除，
   *  未观察状态落成卡内一行空态（动作钮「重新观察」在面板栏）。 */
  it('卡头不再复述机制：课内温故计划/同族重复无 meta，归并审计未观察只给一行空态', async () => {
    const w = await mountPanels(makeDetail({ audit: null }));
    const cardOf = (title: string) =>
      w.findAll('section.mk-card').find((c) => c.find('.mk-card__title').text() === title)!;
    expect(cardOf('课内温故计划').find('.mk-card__meta').exists()).toBe(false);
    expect(cardOf('同族重复').find('.mk-card__meta').exists()).toBe(false);
    const audit = cardOf('概念归并审计');
    expect(audit.find('.mk-card__meta').exists()).toBe(false);
    expect(audit.text()).toContain('尚未观察过这个学习者的记忆归并');
    // 2026-10-23 用户「有什么意义吗下面表格都有了」：顶部摘要条整条撤除，重新观察并入审计卡头
    expect(w.find('.mr-panels__bar').exists()).toBe(false);
    expect(w.text()).not.toContain('有强度数据');
    expect(audit.findAll('.mk-card__head button').map((b) => b.text())).toContain('重新观察');
    expect(w.text()).not.toContain('点「重新观察」跑一次');
    expect(w.text()).not.toContain('按负担预算排队');
    w.unmount();
  });

  /** 2026-10-18 用户走查「排序呢」：到期预览列头可排序，且排序是**服务端**的
   *  （卡片只发前 20 条，客户端只会在那 20 条里换序——useTableSort 头注明的截断列表禁用判例）。 */
  it('到期预览列表头排序：排序键当请求参数下发（服务端截断前排序），caret 与卡头口径跟随', async () => {
    const w = await mountPanels(makeDetail({
      duePreview: [
        { conceptKey: 'k1', label: '甲', retention: 0.4, masteryScore: 0.2, extractionCount: 1, source: null, dueAt: at(-3) },
        { conceptKey: 'k2', label: '乙', retention: 0.6, masteryScore: 0.9, extractionCount: 5, source: null, dueAt: at(1) },
      ],
    }));

    const sortableTh = w.findAll('.mr__detail th.mk-th--sortable');
    expect(sortableTh.map((th) => th.text().trim())).toEqual(['记忆强度', '掌握', '提取次数', '到期']);
    const thOf = (label: string) => sortableTh.find((th) => th.text().includes(label))!;
    /* 卡头口径取「到期清单预览」这张卡的 meta（同页多张卡，不能用 .mk-card__head 选中第一张） */
    const dueMetaOf = (wrapper: ReturnType<typeof mount>) =>
      wrapper.findAll('section.mk-card').find((c) => c.find('.mk-card__title').text() === '到期清单预览')!.find('.mk-card__meta');
    // 默认口径 = 记忆强度升序（后端默认）：状态由列头 aria-sort 表达
    expect(thOf('记忆强度').attributes('aria-sort')).toBe('ascending');
    expect(thOf('掌握').attributes('aria-sort')).toBe('none');
    // 卡头只说截断（2026-10-23 用户「这几种文案」：排序/机制文字已撤）
    expect(dueMetaOf(w).text()).toBe('仅前 20 条');
    expect(dueMetaOf(w).text()).not.toContain('升序');

    // 点「掌握」→ 以该键重取（截断前排序），caret 跟到新口径
    detail.mockClear();
    await thOf('掌握').find('button').trigger('click');
    await flushPromises();
    expect(detail).toHaveBeenLastCalledWith('u1', { dueSort: 'mastery', dueOrder: 'asc' });
    expect(thOf('掌握').attributes('aria-sort')).toBe('ascending');
    expect(thOf('记忆强度').attributes('aria-sort')).toBe('none');

    // 再点同列 → 翻转方向
    detail.mockClear();
    await thOf('掌握').find('button').trigger('click');
    await flushPromises();
    expect(detail).toHaveBeenLastCalledWith('u1', { dueSort: 'mastery', dueOrder: 'desc' });
    expect(thOf('掌握').attributes('aria-sort')).toBe('descending');
    // 「到期」列同款：方向由 aria-sort 表达，卡头不再写「逾期最久在前」
    detail.mockClear();
    await thOf('到期').find('button').trigger('click');
    await flushPromises();
    expect(detail).toHaveBeenLastCalledWith('u1', { dueSort: 'due', dueOrder: 'asc' });
    expect(thOf('到期').attributes('aria-sort')).toBe('ascending');
    expect(dueMetaOf(w).text()).toBe('仅前 20 条');

    // 截断口径仍可悬停读到（排序在截断之前完成）
    expect(dueMetaOf(w).attributes('title')).toContain('排序在截断之前');

    // 后端回显才是生效口径：接口回 mastery/desc 时列头跟回显走（本地默认是记忆强度升序）
    const echoed = await mountPanels(makeDetail({
      dueSort: { key: 'mastery', order: 'desc' },
      duePreview: [{ conceptKey: 'k1', label: '甲', retention: 0.4, masteryScore: 0.2, extractionCount: 1, source: null, dueAt: at(-3) }],
    }));
    expect(echoed.findAll('.mr__detail th.mk-th--sortable').find((th) => th.text().includes('掌握'))!.attributes('aria-sort')).toBe('descending');
    expect(echoed.findAll('.mr__detail th.mk-th--sortable').find((th) => th.text().includes('记忆强度'))!.attributes('aria-sort')).toBe('none');
  });

  /** P1#13：到期清单预览的到期列改相对表达 + 逾期着色（绝对时刻进 title） */
  it('到期清单预览：到期列「已逾期 N 天 / N 天后」相对表达，逾期着色，绝对时刻进 title', async () => {
    const w = await mountPanels(makeDetail({
      duePreview: [
        { conceptKey: 'k1', label: '逾期点', retention: 0.5, masteryScore: 0.6, extractionCount: 2, source: null, dueAt: at(-3) },
        { conceptKey: 'k2', label: '未来点', retention: 0.5, masteryScore: 0.6, extractionCount: 2, source: null, dueAt: at(4) },
        { conceptKey: 'k3', label: '无到期', retention: 0.5, masteryScore: 0.6, extractionCount: 2, source: null, dueAt: null },
      ],
    }));

    const detailRoot = w.find('.mr__detail');
    expect(detailRoot.text()).toContain('已逾期 3 天');
    expect(detailRoot.text()).toContain('4 天后');
    const overdue = w.find('.mr__overdue');
    expect(overdue.exists()).toBe(true);
    expect(overdue.text()).toBe('已逾期 3 天');
    expect(overdue.attributes('title')).toContain('到期时刻');
  });

  /** P1#12：明细态 apply / rollback / recompute 失败不再静默——toast + 明细区 error 双出口 */
  it('明细态动作失败：只弹带动作名的 toast，不把写动作失败写进取数错误条', async () => {
    const w = await mountPanels(makeDetail());
    expect(w.find('.mr__detail').exists()).toBe(true);

    // apply 失败（proposal 默认勾选，直接点「执行选中」）
    apply.mockRejectedValueOnce(new Error('归并冲突'));
    await w.findAll('button').find((b) => b.text().startsWith('执行选中'))!.trigger('click');
    await flushPromises();
    expect(toast.error).toHaveBeenCalledWith('执行归并失败：归并冲突');
    // 写动作失败不再复用取数 error 条：否则同一失败会同时出现顶部条与 toast
    expect(w.find('.mr__detail-error').exists()).toBe(false);

    // rollback 失败
    rollback.mockRejectedValueOnce(new Error('快照缺失'));
    await w.findAll('button').find((b) => b.text() === '回滚')!.trigger('click');
    await flushPromises();
    expect(toast.error).toHaveBeenCalledWith('回滚失败：快照缺失');

    // recompute 失败（面板栏「重新观察」）
    recompute.mockRejectedValueOnce(new Error('复盘引擎超时'));
    await w.findAll('button').find((b) => b.text() === '重新观察')!.trigger('click');
    await flushPromises();
    expect(toast.error).toHaveBeenCalledWith('重新观察失败：复盘引擎超时');
  });

  /** 2026-10-12 用户走查「这个地方再优化一下」：两族全空时两个幽灵标题（h4+「没有可回滚的…」×2）
      收成一行留痕；任一族有记录（默认夹具）则两段式保留，单族空态承担对照语义 */
  it('已执行历史两族全空：收成一行；任一族有记录：两段式与单族空态保留', async () => {
    const empty = await mountPanels(makeDetail({
      appliedMerges: { rollbackable: [], rolledBack: [], legacyWindowOnly: [] },
      appliedAliasMerges: { rollbackable: [], rolledBack: [], legacyWindowOnly: [] },
    }));
    const et = empty.find('.mr__detail').text();
    expect(et).toContain('已执行的归并 / 别名归并：暂无记录');
    expect(et).not.toContain('没有可回滚的归并。');
    expect(et).not.toContain('没有可回滚的别名归并。');
    empty.unmount();

    const filled = await mountPanels(makeDetail());
    const ft = filled.find('.mr__detail').text();
    expect(ft).toContain('已执行归并（可回滚 · 按次留档）');
    /* 别名族空但主族有记录：别名标题与其空态保留（对照语义）。
       2026-12-09 文案降噪：标题括号里的机制说明「不删除记录：登记别名并改指向」撤除
       —— 那一层由空态与行内证据承担，标题只留族名。 */
    expect(ft).toContain('别名归并');
    expect(ft).not.toContain('登记别名并改指向');
    expect(ft).toContain('没有可回滚的别名归并。');
    filled.unmount();
  });
});
