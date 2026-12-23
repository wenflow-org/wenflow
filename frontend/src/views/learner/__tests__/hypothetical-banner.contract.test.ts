/**
 * 假设推演态状态条（2026-12-04）：后端回合后异步判定 → teachingState.activeHypothetical
 * → 回合载荷 + /detail 轮询 → 头部状态条。前端不读对话文本、不做关键词判断。
 */



import { describe, expect, it } from 'vitest';
import { readLearningPageSource } from '../../../test-utils/learningPageSource';

const page = readLearningPageSource();

describe('假设推演态状态条', () => {
  it('模板按 hypotheticalActive 渲染确定性状态条', () => {
    expect(page).toContain('v-if="hypotheticalActive"');
    expect(page).toContain('假设推演中 · 板书未变更');
  });

  it('回合载荷与 /detail 轮询都只认 activeHypothetical 布尔值', () => {
    expect(page).toContain("if (typeof r.activeHypothetical === 'boolean') hypotheticalActive.value = r.activeHypothetical");
    expect(page).toContain('activeHypothetical?.active');
  });

  it('回合后补一次短延迟拉取，覆盖异步判定晚于响应的窗口', () => {
    expect(page).toContain('scheduleHypotheticalRefresh()');
    expect(page).toContain('[2500, 9000]');
  });
});
