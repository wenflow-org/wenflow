// @vitest-environment node
/**
 * 收课阶段缺口卡可见性（2026-12-04 外部深测 P1-6）。
 *
 * 病历单：第 2 课老师已说「咱们这节课就到这里」，但知识点停在 1/2、契约缺独立证据，
 * 页面既没有「完成本节」也没有缺口卡；学员唯一出路是 ⋯ 菜单里的「结束学习（不计完成）」。
 * 新口径：契约未达成 + 课堂已收束（phase=close / 知识点已全掌握）→ 显示缺口卡。
 */
import { describe, expect, it } from 'vitest';
import { buildFinishConfirmCopy, isEvidenceV2Report, shouldShowFinishGapBanner, type FinishGapInput } from '../closureGate';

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

describe('完成确认文案：有缺口时如实告知，不再伪装「先核验再计入」', () => {
  it('met=false + 缺 1 个重点：列出缺口、说明仍可结算并写入报告，确认按钮是「仍然完成并结算」', () => {
    const copy = buildFinishConfirmCopy({ missingItems: ['还有 1 个重点需要练习'], contractMet: false });
    expect(copy.title).toBe('带着缺口完成本节');
    expect(copy.message).toContain('还有 1 个重点需要练习');
    expect(copy.message).toContain('缺口会如实留在报告里');
    expect(copy.message).toContain('想补上就继续练习');
    expect(copy.cancelText).toBe('继续练习');
    expect(copy.message).not.toContain('先核验');
    expect(copy.message).not.toContain('核验并结算');
    expect(copy.confirmText).toBe('仍然完成并结算');
  });

  it('met=false 但没有缺口文案：仍不伪装核验，给通用缺口说明', () => {
    const copy = buildFinishConfirmCopy({ missingItems: [], contractMet: false });
    expect(copy.title).toBe('带着缺口完成本节');
    expect(copy.message).toContain('还有未完成的课堂要求');
    expect(copy.confirmText).toBe('仍然完成并结算');
  });

  it('契约达成且无缺口：普通完成确认（不出现「缺口」）', () => {
    const copy = buildFinishConfirmCopy({ missingItems: [], contractMet: true });
    expect(copy.title).toBe('完成本节');
    expect(copy.message).toContain('计入本次学习进度');
    expect(copy.message).not.toContain('缺口');
    expect(copy.confirmText).toBe('完成并结算');
    expect(copy.cancelText).toBe('取消');
  });
});

describe('evidence-v2 报告识别', () => {
  it('只有 evidenceMode==="v2" 才算课后取证报告；baseline / 空报告不误判', () => {
    expect(isEvidenceV2Report({ evidenceMode: 'v2' })).toBe(true);
    expect(isEvidenceV2Report({ evidenceMode: 'legacy' })).toBe(false);
    expect(isEvidenceV2Report({})).toBe(false);
    expect(isEvidenceV2Report(null)).toBe(false);
  });
});
