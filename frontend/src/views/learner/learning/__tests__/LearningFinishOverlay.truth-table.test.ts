import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';

import LearningFinishOverlay from '../LearningFinishOverlay.vue';
import type { EvidenceTruthTableView, LessonContract } from '@/api/aiTeaching';

const lessonContract = { coreKcs: [{ id: 'kc-1a', kcId: 'kc-1a', name: 'KC A' }, { id: 'kc-1b', kcId: 'kc-1b', name: 'KC B' }] } as unknown as LessonContract;

const truthTable: EvidenceTruthTableView = {
  version: 'evidence-truth-table/v1',
  advisory: true,
  hardGate: false,
  labels: { covered: '覆盖', independent: '独立', learned: '已学会', mastered: '已掌握' },
  totals: { totalKcs: 2, covered: 2, independent: 2, learned: 2, mastered: 0, needsReviewRows: 4, ignoredRetentionProbeRows: 0 },
  blockedReasons: [
    { code: 'evidence-needs-review', message: '待审校：有证据待复核，暂不计入', count: 2, kcIds: ['kc-1a', 'kc-1b'] },
    { code: 'delayed-confirmation-pending', message: '待延迟确认：需 ≥24h 后再次独立正确（或延迟探针）', count: 2, kcIds: ['kc-1a', 'kc-1b'] },
  ],
  kcs: [
    {
      kcId: 'kc-1a', kcName: '向量线性组合是系数乘箭头再相加', covered: true, independent: true, learned: true, mastered: false,
      blockedReasons: [{ code: 'delayed-confirmation-pending', message: '待延迟确认：需 ≥24h 后再次独立正确（或延迟探针）' }],
      evidence: [
        { evidenceId: 'lev-1', quoteText: '系数为负时箭头反向，系数为零不参与', level: 'far', independence: 'spontaneous', correct: true, confidence: 0.9, counted: true, countedForIndependent: true },
        { evidenceId: 'lev-2', quoteText: '（待审校的旧行）', level: 'near', independence: 'open_invite', correct: true, confidence: 0.85, counted: false, countedForIndependent: false, status: 'needs_review', notCountedReasons: ['evidence-needs-review', 'truthcard-not-verified'] },
      ],
    },
    {
      kcId: 'kc-1b', kcName: '秩等于向量组中独立方向的个数', covered: true, independent: true, learned: true, mastered: false,
      blockedReasons: [],
      evidence: [{ evidenceId: 'lev-3', quoteText: '(4,6)=2×(2,0)+2×(0,3)', level: 'far', independence: 'spontaneous', correct: true, confidence: 0.8, counted: true, countedForIndependent: true }],
    },
  ],
};

function baseProps(overrides: Record<string, unknown> = {}) {
  return {
    completed: true, finishHeading: '本节完成', finishAction: 'complete_task' as const, wrapupText: '', finishStats: [],
    lessonContract, contractCoreKcs: [{ id: 'kc-1a', name: 'KC A' }, { id: 'kc-1b', name: 'KC B' }],
    contractCoveredCount: 1, lessonReport: null, independentProgressLabel: '1/1', contractParkingLot: [],
    isDialoguePhase: false, lessonPhase: null, evaluationUrl: '', isReviewMode: false, extensionMode: false,
    evaluationRedirectLeft: 0, truthTable: null,
    ...overrides,
  };
}

describe('LearningFinishOverlay：证据派生四标签 + 证据卡（C3）', () => {
  it('有真值表时展示覆盖/独立/已学会/已掌握四标签，不把覆盖说成独立完成', () => {
    const w = mount(LearningFinishOverlay, { props: baseProps({ truthTable }) as never });
    const labels = w.find('.finish__truth-labels').text().replace(/\s+/g, ' ');
    expect(labels).toContain('覆盖 2/2');
    expect(labels).toContain('独立 2/2');
    expect(labels).toContain('已学会 2/2');
    expect(labels).toContain('已掌握 0/2');
    expect(w.text()).not.toContain('独立完成');
    // 有真值表时不再重复旧的「本课重点：已覆盖」口径
    expect(w.text()).not.toContain('本课重点：已覆盖');
  });

  it('blocked reason 如实显示（待审校/待延迟确认），并说明待复核证据不计入', () => {
    const w = mount(LearningFinishOverlay, { props: baseProps({ truthTable }) as never });
    const blocked = w.find('.finish__truth-blocked').text();
    expect(blocked).toContain('待延迟确认');
    expect(blocked).toContain('待审校');
    expect(blocked).toContain('×2');
    expect(w.find('.finish__truth-note').text()).toContain('4 条证据待审校/复核，未计入四标签');
  });

  it('证据卡逐条展示原话 quote、level/independence/置信与计入状态；待审校行标为未计入', () => {
    const w = mount(LearningFinishOverlay, { props: baseProps({ truthTable }) as never });
    const rows = w.findAll('.finish__evidence-row');
    expect(rows).toHaveLength(3);
    expect(rows[0].text()).toContain('系数为负时箭头反向，系数为零不参与');
    expect(rows[0].text()).toContain('未见情境 far');
    expect(rows[0].text()).toContain('自发 spontaneous');
    expect(rows[0].text()).toContain('置信 0.9');
    expect(rows[0].text()).toContain('计入独立');
    expect(rows[1].classes()).toContain('is-uncounted');
    expect(rows[1].text()).toContain('未计入（待审校/复核、truthCard 未验证）');
    // 每个要点的四个小标签都在
    const firstKc = w.find('.finish__evidence-kc');
    expect(firstKc.find('.finish__evidence-tags').text().replace(/\s+/g, '')).toContain('覆盖独立已学会已掌握');
    expect(firstKc.text()).toContain('向量线性组合是系数乘箭头再相加');
  });

  it('无真值表（旧后端/加载失败）回退原契约口径：已覆盖 + 独立证据，且不出现四标签块', () => {
    const w = mount(LearningFinishOverlay, { props: baseProps({ truthTable: null, contractCoveredCount: 1, lessonReport: { met: false } }) as never });
    expect(w.find('.finish__truth').exists()).toBe(false);
    expect(w.text()).toContain('本课重点：已覆盖 1/2');
    expect(w.text()).toContain('独立证据：1/1');
    expect(w.text()).not.toContain('独立完成');
  });

  it('真值表 kcs 为空数组时同样回退，不显示 0/0 四标签', () => {
    const empty: EvidenceTruthTableView = { ...truthTable, kcs: [], totals: { totalKcs: 0 } };
    const w = mount(LearningFinishOverlay, { props: baseProps({ truthTable: empty }) as never });
    expect(w.find('.finish__truth').exists()).toBe(false);
    expect(w.text()).toContain('本课重点：已覆盖 1/2');
  });

  it('「刷新证据」按钮 emit refresh-evidence（不改变任何标签/不触发 met）', async () => {
    const w = mount(LearningFinishOverlay, { props: baseProps({ truthTable }) as never });
    await w.find('.finish__truth-refresh').trigger('click');
    expect(w.emitted('refresh-evidence')).toHaveLength(1);
  });

  it('无 blockedReasons 时（全部已掌握）不渲染待完成行', () => {
    const mastered: EvidenceTruthTableView = {
      ...truthTable,
      totals: { totalKcs: 2, covered: 2, independent: 2, learned: 2, mastered: 2, needsReviewRows: 0 },
      blockedReasons: [],
      kcs: truthTable.kcs.map((kc) => ({ ...kc, mastered: true, blockedReasons: [] })),
    };
    const w = mount(LearningFinishOverlay, { props: baseProps({ truthTable: mastered }) as never });
    expect(w.find('.finish__truth-labels').text()).toContain('已掌握 2/2');
    expect(w.find('.finish__truth-blocked').exists()).toBe(false);
  });
});