/**
 * 学习状态页 KTL 刻度回归（2026-11-29 生命周期走查）：
 * 指标卡与趋势图注的 KTL 已是 0–100 展示刻度（/state/current 实测 28.75），
 * 旧阈值 7/4（0–10 内部刻度）把 28.75 判成「偏高」，与同屏后端建议
 * 「长期学习负荷很低」正面打架；图注还写着「负荷 28.75 / 10」。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import V2LearningState from '../V2LearningState.vue';
import { metricsAPI } from '@/api/metrics';

const getMock = vi.hoisted(() => vi.fn());

vi.mock('@/utils/api', () => ({
  default: { get: getMock }
}));

vi.mock('@/api/metrics', () => ({
  metricsAPI: {
    getCurrentState: vi.fn(async () => ({ lss: 28.75, ktl: 28.75, lf: 28.75, lsb: 0, mature: true })),
    getTrends: vi.fn(async () => ({ days: 7, data: [] }))
  }
}));

vi.mock('@/api/learning', () => ({
  learningAPI: { getPaths: vi.fn(async () => []) }
}));

vi.mock('vue-router', () => ({
  useRoute: () => ({ query: { days: '7' } }),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  RouterLink: { template: '<a><slot /></a>' }
}));

vi.mock('../V2Nav.vue', () => ({ default: { template: '<nav class="stub-nav" />' } }));
vi.mock('../V2Footer.vue', () => ({ default: { template: '<footer class="stub-footer" />' } }));
vi.mock('@/components/AiContentNote.vue', () => ({ default: { template: '<p class="stub-ai-note" />' } }));

function todayTrend() {
  const d = new Date();
  const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return [{ date: key, lss: 28.75, ktl: 28.75, lf: 28.75, lsb: 0, mature: true }];
}

describe('学习状态：KTL 按 0–100 展示刻度分档', () => {
  beforeEach(() => {
    getMock.mockReset();
    getMock.mockImplementation((url: string) => {
      const u = String(url);
      if (u.includes('/state/trends')) {
        return Promise.resolve({ success: true, data: { trends: todayTrend(), range: 'recent' } });
      }
      if (u.includes('/users/me/sessions')) {
        return Promise.resolve({ success: true, data: [{ startTime: new Date().toISOString(), durationMinutes: 8 }] });
      }
      if (u.includes('/state/warnings')) return Promise.resolve({ success: true, data: { warnings: [] } });
      return Promise.resolve({ success: true, data: {} });
    });
  });

  it('KTL 28.75 判「较低」，不判「偏高」', async () => {
    const w = mount(V2LearningState);
    await flushPromises();
    const ktl = w.findAll('.vitals__item').find((n) => n.text().includes('学习负荷'));
    expect(ktl?.text()).toContain('较低');
    expect(ktl?.text()).not.toContain('偏高');
    w.unmount();
  });

  it('R20：同值 58 的学习负荷与学习疲劳都标「适中」（疲劳不再标「较低」）', async () => {
    vi.mocked(metricsAPI.getCurrentState).mockResolvedValueOnce({ lss: 40, ktl: 58, lf: 58, lsb: 0, mature: true } as never);
    const w = mount(V2LearningState);
    await flushPromises();
    const items = w.findAll('.vitals__item');
    const load = items.find((n) => n.text().includes('学习负荷'));
    const fatigue = items.find((n) => n.text().includes('学习疲劳'));
    expect(load?.text()).toContain('适中');
    expect(fatigue?.text()).toContain('适中');
    expect(fatigue?.text()).not.toContain('较低');
    w.unmount();
  });

  it('趋势读数保留一位小数（读屏口径不再写 /100 这类开发刻度）', async () => {
    const w = mount(V2LearningState);
    await flushPromises();
    const sr = w.find('p.visually-hidden[aria-live="polite"]').text();
    expect(sr).toContain('负荷 28.8');
    expect(sr).toContain('疲劳 28.8');
    expect(w.find('.ff-info').exists(), '常驻读数行又回到图下了').toBe(false);
    w.unmount();
  });
});
