/**
 * 「近 7 天」窗口契约（2026-12-01 P2）：
 * 学习台 / 学习状态 / 运营看板必须从 utils/recentWindow.ts 取窗口与文案，
 * 且不再各自实现「本周一 → 今天」的自然周窗口。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, '../../../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');

const dashboard = read('frontend/src/views/learner/V2Dashboard.vue');
const state = read('frontend/src/views/learner/V2LearningState.vue');
const overview = read('frontend/src/views/admin/Overview.vue');
const backend = read('backend/src/services/admin/platform-overview.service.ts');

describe('近 7 天窗口契约', () => {
  it('三个页面都从共享 recentWindow 取口径', () => {
    for (const [name, source] of [
      ['学习台', dashboard],
      ['学习状态', state],
      ['运营看板', overview],
    ] as const) {
      expect(source, `${name}未接共享窗口`).toContain("from '@/utils/recentWindow'");
    }
  });

  it('学习台横条 = 含今天的滚动 7 天，不再按自然周切', () => {
    expect(dashboard).toContain('recentDays(RECENT_WINDOW_DAYS)');
    expect(dashboard).toContain('{{ RECENT_WINDOW_LABEL }}节奏');
    expect(dashboard).not.toContain('本周');
    expect(dashboard, '自然周起始算法应退役').not.toContain("(now.getDay() + 6) % 7");
  });

  it('学习状态的 KPI 与趋势图使用同一滚动窗口', () => {
    expect(state).toContain('recentDays(effectiveRange.value)');
    expect(state).toContain('recentDays(RECENT_WINDOW_DAYS)');
    expect(state).toContain('const VALID_RANGES = [RECENT_WINDOW_DAYS, 30, 90]');
    expect(state).not.toContain('kpiWeekMinutes');
    expect(state).not.toContain('本周分钟');
  });

  it('运营看板的「近 7 天」文案来自同一常量', () => {
    expect(overview).toContain('RECENT_WINDOW_LABEL');
    expect(overview).toContain('{{ RECENT_WINDOW_LABEL }}课堂活跃学习者');
  });

  it('后端运营看板同用 7 个本地日桶（今天 + 前 6 天，与前端 recentDays 逐日对齐）', () => {
    /* 2026-12-06 数据复查：原断言锁的是 `nowTs - RECENT_WINDOW_DAYS * 86400000`（滚动 168h），
       而前端 recentDays 生成的是 7 个本地日桶，执行日志 / 成本也按日桶算——
       同一个「近 7 天」两套起点，总览 210 次与执行日志 162 次并存。
       现在后端改走 day-boundary 的 recentDaysStart（与执行日志路由 / 预热同源），
       断言跟着实现改：锁「日桶」这个算法，不再锁某个算式。 */
    expect(backend).toContain('const RECENT_WINDOW_DAYS = 7')
    expect(backend).toContain('recentDaysStart(RECENT_WINDOW_DAYS)')
    expect(backend, '滚动窗应退役').not.toContain('nowTs - RECENT_WINDOW_DAYS * 86400000')
  });
});
