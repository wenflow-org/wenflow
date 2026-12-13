// @vitest-environment node
/**
 * 收课阶段缺口卡可见性（2026-12-04 外部深测 P1-6）。
 *
 * 病历单：第 2 课老师已说「咱们这节课就到这里」，但知识点停在 1/2、契约缺独立证据，
 * 页面既没有「完成本节」也没有缺口卡；学员唯一出路是 ⋯ 菜单里的「结束学习（不计完成）」。
 * 新口径：契约未达成 + 课堂已收束（phase=close / 知识点已全掌握）→ 显示缺口卡。
 */
import { describe, expect, it } from 'vitest';
import { shouldShowFinishGapBanner, type FinishGapInput } from '../closureGate';

const base: FinishGapInput = {
  hasLessonReport: true,
  contractMet: false,
  checkpointPending: false,
  settleBlockVisible: false,
  finalizing: false,
  allKpMastered: false,
  lessonPhase: 'build',
};

describe('shouldShowFinishGapBanner', () => {
  it('老师已收尾（phase=close）+ 契约未达成 + 知识点没全掌握 → 显示缺口卡', () => {
    expect(shouldShowFinishGapBanner({ ...base, lessonPhase: 'close' })).toBe(true);
  });

  it('知识点已全掌握、只差课末终检 → 显示（旧口径保留）', () => {
    expect(shouldShowFinishGapBanner({ ...base, allKpMastered: true })).toBe(true);
  });

  it('课堂仍在中段、契约未达成 → 不提前显示（避免开课即催进度）', () => {
    expect(shouldShowFinishGapBanner(base)).toBe(false);
  });

  it('契约已达成 / 小测待答 / 结算门禁在场 / 结算中 → 让位', () => {
    expect(shouldShowFinishGapBanner({ ...base, lessonPhase: 'close', contractMet: true })).toBe(false);
    expect(shouldShowFinishGapBanner({ ...base, lessonPhase: 'close', checkpointPending: true })).toBe(false);
    expect(shouldShowFinishGapBanner({ ...base, lessonPhase: 'close', settleBlockVisible: true })).toBe(false);
    expect(shouldShowFinishGapBanner({ ...base, lessonPhase: 'close', finalizing: true })).toBe(false);
  });

  it('没有契约报告（无契约轻量课）→ 不显示', () => {
    expect(shouldShowFinishGapBanner({ ...base, lessonPhase: 'close', hasLessonReport: false })).toBe(false);
  });
});
