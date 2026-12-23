/**
 * V2LearningState（P3-3：学习状态英文内部指标词直出）回归测试：
 * 指标卡/图例/区间说明必须为中文标签（学习负荷/学习疲劳/整体状态），不出现 fitness/fatigue/form 英文直出。
 * 口径：后端 /state/trends 权威数据（LSS/KTL/LF/LSB，与指标卡同源），前端不再自算。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import V2LearningState from '../V2LearningState.vue';

const getMock = vi.hoisted(() => vi.fn());

vi.mock('@/utils/api', () => ({
  default: { get: getMock }
}));

vi.mock('@/api/metrics', () => ({
  metricsAPI: {
    getCurrentState: vi.fn(async () => ({ lss: 30, ktl: 1, lf: 20, lsb: 50 })),
    getTrends: vi.fn(async () => ({ days: 42, data: [] }))
  }
}));

vi.mock('../V2Nav.vue', () => ({ default: { template: '<nav class="stub-nav" />' } }));
vi.mock('../V2Footer.vue', () => ({ default: { template: '<footer class="stub-footer" />' } }));

/** 生成一段 /state/trends 返回（含 LSB 有值的天） */
function trendsData(days = 42, startLsb = 50) {
  const out: Array<{ date: string; lss: number; ktl: number; lf: number; lsb: number }> = [];
  const now = new Date();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(now.getDate() - i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    out.push({
      date: key,
      lss: 30,
      ktl: 45 + i * 0.2,
      lf: 30,
      lsb: startLsb - i * 0.1
    });
  }
  return out;
}

async function mountState(sessions: unknown[] = [], trends: unknown[] = []) {
  getMock.mockImplementation((url: string) => {
    if (String(url).includes('/state/trends')) {
      return Promise.resolve({ success: true, data: { trends: trends.length ? trends : trendsData(), range: 'recent' } });
    }
    if (String(url).includes('/users/me/sessions')) {
      return Promise.resolve({ success: true, data: sessions });
    }
    if (String(url).includes('/state/warnings')) {
      return Promise.resolve({ success: true, data: { warnings: [] } });
    }
    if (String(url).includes('/users/me/learner-center')) {
      return Promise.resolve({ success: true, data: {} });
    }
    return Promise.resolve({ success: true, data: {} });
  });
  const w = mount(V2LearningState);
  await flushPromises();
  return w;
}

describe('V2LearningState 中文指标标签（P3-3）', () => {
  beforeEach(() => {
    getMock.mockReset();
  });

  it('会话窗口与学习台/个人中心一致：最近 500 条 + calendar，不带 90 天日期窗口', async () => {
    await mountState();
    expect(getMock).toHaveBeenCalledWith('/users/me/sessions', {
      params: { limit: 500, fields: 'calendar' }
    });
  });

  it('状态四项全中文标签：整体状态/学习压力/学习负荷/学习疲劳（2026-11-05 改 2×2 网格）', async () => {
    const w = await mountState();
    const labels = w.findAll('.vitals__item small').map((n) => n.text());
    expect(labels).toEqual(['整体状态', '学习压力', '学习负荷', '学习疲劳']);
  });

  it('指标即图例：四项各带圆点，独立图例行不再重复指标名（2026-11-05 屏效比）', async () => {
    const w = await mountState();
    const items = w.findAll('.vitals__item');
    expect(items.length).toBe(4);
    // 每项前置一枚圆点，颜色与折线同源（lss 未画线 → 中性点）
    const dots = items.map((it) => it.find('.ff-dot').classes().join(' '));
    expect(dots[0]).toContain('ff-dot--lsb');
    expect(dots[1]).toContain('ff-dot--plain');
    expect(dots[2]).toContain('ff-dot--fitness');
    expect(dots[3]).toContain('ff-dot--fatigue');
    // 指标名只在四项里出现一次；图表上方不再另起图例行
    expect(w.find('.ff-legend').exists()).toBe(false);
  });

  it('分档依据收进标题旁 ⓘ，不再常驻图表上方；说明只讲三档人话', async () => {
    const w = await mountState([{ startTime: new Date().toISOString(), durationMinutes: 30 }]);
    expect(w.find('.ff-legend').exists(), '图表上方的说明行又回来了').toBe(false);
    const help = w.find('.legend');
    expect(help.exists()).toBe(true);
    expect(help.text()).toContain('整体状态');
    // 2026-12-16 设计契约·人话化：公式与阈值留在代码/注释，不直出给用户
    expect(help.text()).not.toMatch(/疲劳\s*[÷/]\s*负荷/);
    expect(help.text()).not.toMatch(/0\.85|1\.15|−100|0–100/);
  });

  it('没有可执行建议时不渲染「采用建议 / 保持原计划」按钮', async () => {
    const w = await mountState([{ startTime: new Date().toISOString(), durationMinutes: 30 }]);
    expect(w.find('.advisory__actions').exists()).toBe(false);
  });

  it('三档口径收进指标说明（精力充沛/最优训练区/需要减量）——相对量分档', async () => {
    const w = await mountState([{ startTime: new Date().toISOString(), durationMinutes: 30 }]);
    const legend = w.find('.legend');
    expect(legend.exists()).toBe(true);
    const text = legend.text();
    expect(text).toContain('精力充沛');
    expect(text).toContain('最优训练区');
    expect(text).toContain('需要减量');
  });

  it('页面可见文本无英文内部指标词直出，也不直出公式与分档阈值', async () => {
    const w = await mountState();
    const text = w.text();
    expect(text).not.toMatch(/fitness|fatigue/i);
    expect(text).not.toMatch(/疲劳\s*[÷/]\s*负荷|≤0\.85|≥1\.15|−100|0–100/);
  });
});
