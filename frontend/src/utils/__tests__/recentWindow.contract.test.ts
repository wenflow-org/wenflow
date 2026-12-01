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

const dashboard = read('frontend/src/views/v2/V2Dashboard.vue');
const state = read('frontend/src/views/v2/V2LearningState.vue');
const overview = read('frontend/src/views/admin-redesign/Overview.vue');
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
    expect(overview).toContain('{{ RECENT_WINDOW_LABEL }}活跃学习者');
  });

  it('后端运营看板同用滚动 7 天（now - 7d，而非自然周）', () => {
    expect(backend).toContain('const RECENT_WINDOW_DAYS = 7');
    expect(backend).toContain('nowTs - RECENT_WINDOW_DAYS * 86400000');
  });
});
