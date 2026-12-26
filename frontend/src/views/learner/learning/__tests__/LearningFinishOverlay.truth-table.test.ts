import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';

import LearningFinishOverlay from '../LearningFinishOverlay.vue';
import type { EvidenceTruthTableView, LessonContract } from '@/api/aiTeaching';

const lessonContract = { coreKcs: [{ id: 'kc-1a', kcId: 'kc-1a', name: 'KC A' }, { id: 'kc-1b', kcId: 'kc-1b', name: 'KC B' }] } as unknown as LessonContract;

/** 旧 fixture：真值表 covered/independent/learned=2，但 mastered=0（延迟确认未满足）。
 *  R19 完成弹窗曾把它当「已掌握 0/2」展示，和课内看板 2/2、反馈页 2/2 打架。 */
const truthTable: EvidenceTruthTableView = {
  version: 'evidence-truth-table/v1',
  advisory: true,
  hardGate: false,
  labels: { covered: '覆盖', independent: '独立', learned: '已学会', mastered: '已掌握' },
  totals: { totalKcs: 2, covered: 2, independent: 2, learned: 2, mastered: 0, needsReviewRows: 4, ignoredRetentionProbeRows: 2 },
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
        { evidenceId: 'lev-2', quoteText: '（一条较早的作答）', level: 'near', independence: 'open_invite', correct: true, confidence: 0.85, counted: false, countedForIndependent: false, status: 'needs_review', notCountedReasons: ['evidence-needs-review', 'truthcard-not-verified'] },
      ],
    },
    {
      kcId: 'kc-1b', kcName: '秩等于向量组中独立方向的个数', covered: true, independent: true, learned: true, mastered: false,
      blockedReasons: [],
      evidence: [{ evidenceId: 'lev-3', quoteText: '(4,6)=2×(2,0)+2×(0,3)', level: 'far', independence: 'spontaneous', correct: true, confidence: 0.8, counted: true, countedForIndependent: true }],
    },
  ],
};

/** R19 本地第 2 课真值表原样：truthCard 全为 draft → 全 0、blockedReasons 带内部词。 */
const draftTruthTable: EvidenceTruthTableView = {
  version: 'evidence-truth-table/v1',
  advisory: true,
  hardGate: false,
  labels: { covered: '覆盖', independent: '独立', learned: '已学会', mastered: '已掌握' },
  totals: { totalKcs: 2, covered: 0, independent: 0, learned: 0, mastered: 0, needsReviewRows: 0, ignoredRetentionProbeRows: 0 },
  blockedReasons: [
    { code: 'no-transfer-evidence', message: '待证据：还没有可计入的迁移证据', count: 1, kcIds: ['kc-1a'] },
    { code: 'truthcard-not-verified', message: '待审校：truthCard 尚未通过学科审校', count: 2, kcIds: ['kc-1a', 'kc-1b'] },
  ],
  kcs: [
    { kcId: 'kc-1a', kcName: '向量线性组合是系数乘箭头再相加', covered: false, independent: false, learned: false, mastered: false, blockedReasons: [{ code: 'no-transfer-evidence', message: '待证据：还没有可计入的迁移证据' }, { code: 'truthcard-not-verified', message: '待审校：truthCard 尚未通过学科审校' }], evidence: [] },
    { kcId: 'kc-1b', kcName: '秩等于向量组中独立方向的个数', covered: false, independent: false, learned: false, mastered: false, blockedReasons: [{ code: 'truthcard-not-verified', message: '待审校：truthCard 尚未通过学科审校' }], evidence: [] },
  ],
};

const FORBIDDEN_INTERNAL_WORDS = ['truthCard', 'truthcard', '待审校', '待证据', '待复核', '试教', '延迟确认', '延迟探针', '保持探针', '未见情境', 'spontaneous', 'independence 未记录', 'level 未记录'];
function assertNoInternalWords(text: string) {
  for (const word of FORBIDDEN_INTERNAL_WORDS) expect(text, `不应出现内部词「${word}」`).not.toContain(word);
}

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

describe('LearningFinishOverlay：掌握数与课内/反馈页同源 + 内部文案不泄露（R19）', () => {
  it('掌握数取父级平台口径（masteredCount/totalCount=2/2），不再读真值表的 mastered=0', () => {
    const w = mount(LearningFinishOverlay, { props: baseProps({ truthTable, masteredCount: 2, totalCount: 2 }) as never });
    expect(w.find('[data-testid="finish-mastery"]').text().replace(/\s+/g, ' ')).toContain('已掌握要点 2/2');
    expect(w.text()).not.toContain('已掌握 0/2');
    expect(w.text()).not.toContain('已掌握要点 0/2');
  });

  /**
   * 2026-12-24 真人走查（心理学课）：知识看板里多出一个「本课重点以外」的补充要点时，
   * 完成卡同时出现「已掌握要点 2/3」与「本课重点 2/2 已覆盖」，读起来像完成了还差一个。
   * 补一句说明这 1 个是课堂补充要点，两个读数就都说得通；无补充点时不多说一个字。
   */
  it('知识看板含本课重点以外的补充要点时，掌握读数标明「含 N 个课堂补充要点」', () => {
    const w = mount(LearningFinishOverlay, { props: baseProps({ masteredCount: 2, totalCount: 3 }) as never });
    const mastery = w.find('[data-testid="finish-mastery"]').text().replace(/\s+/g, ' ');
    expect(mastery).toContain('已掌握要点 2/3');
    expect(mastery).toContain('（含 1 个课堂补充要点）');
  });

  it('没有补充要点时掌握读数保持原样（不多一句解释）', () => {
    const w = mount(LearningFinishOverlay, { props: baseProps({ masteredCount: 2, totalCount: 2 }) as never });
    const mastery = w.find('[data-testid="finish-mastery"]').text().replace(/\s+/g, ' ');
    expect(mastery).toContain('已掌握要点 2/2');
    expect(mastery).not.toContain('补充要点');
  });

  it('R19 实测 draft 真值表（全 0 + 待审校/待证据）：弹窗仍显示 2/2，且不渲染内部证据块', () => {
    const w = mount(LearningFinishOverlay, { props: baseProps({ truthTable: draftTruthTable, masteredCount: 2, totalCount: 2, lessonReport: { met: true } }) as never });
    expect(w.find('[data-testid="finish-mastery"]').text().replace(/\s+/g, ' ')).toContain('已掌握要点 2/2');
    expect(w.find('.finish__truth').exists()).toBe(false);
    assertNoInternalWords(w.text());
    // 无「可计入作答」时回退课堂契约口径（已覆盖 + 独立证据），而不是把 0/2 当掌握结论
    expect(w.text()).toContain('本课重点：已覆盖 1/2');
    expect(w.text()).toContain('独立证据：1/1');
  });

  it('有可计入作答时展示学员可理解的「已练到 / 独立答对」标签，不出现内部四标签/字段名', () => {
    const w = mount(LearningFinishOverlay, { props: baseProps({ truthTable, masteredCount: 2, totalCount: 2 }) as never });
    const labels = w.find('.finish__truth-labels').text().replace(/\s+/g, ' ');
    expect(labels).toContain('已练到 2/2');
    expect(labels).toContain('独立答对 2/2');
    expect(labels).not.toContain('已掌握');
    // 旧四标签叫法不再出现（覆盖/独立/已学会/已掌握）
    expect(labels).not.toMatch(/覆盖 \d/);
    expect(labels).not.toMatch(/· 独立 \d/);
    assertNoInternalWords(w.text());
  });

  it('blocked reason 按 code 翻成学员话术（不直出后端内部 message）', () => {
    const w = mount(LearningFinishOverlay, { props: baseProps({ truthTable, masteredCount: 2, totalCount: 2 }) as never });
    const hint = w.find('.finish__truth-hint').text();
    expect(hint).toContain('部分作答还在确认中，暂未计入本次统计');
    expect(hint).toContain('隔天再独立答对一次');
    expect(hint).not.toContain('待审校');
    expect(hint).not.toContain('待复核');
    expect(hint).not.toContain('延迟确认');
    expect(hint).not.toContain('待延迟确认');
    expect(hint).not.toContain('×2');
    const note = w.find('.finish__truth-note').text();
    expect(note).toContain('另有 4 条作答还在确认中，暂未计入本次统计');
    expect(note).toContain('课后复习作答 2 条不计入本节统计');
    assertNoInternalWords(note);
  });

  it('作答记录逐条展示原话与学员可读元信息；未计入行不暴露 truthCard/审校态', () => {
    const w = mount(LearningFinishOverlay, { props: baseProps({ truthTable, masteredCount: 2, totalCount: 2 }) as never });
    const rows = w.findAll('.finish__evidence-row');
    expect(rows).toHaveLength(3);
    expect(rows[0].text()).toContain('系数为负时箭头反向，系数为零不参与');
    expect(rows[0].text()).toContain('新情境');
    expect(rows[0].text()).toContain('自发作答');
    expect(rows[0].text()).toContain('计入独立答对');
    expect(rows[0].text()).not.toContain('置信');
    expect(rows[0].text()).not.toContain('spontaneous');
    expect(rows[1].classes()).toContain('is-uncounted');
    expect(rows[1].text()).toContain('未计入本次统计（还在确认中、要点核对中）');
    expect(rows[1].text()).not.toContain('truthCard');
    expect(rows[1].text()).not.toContain('待审校');
    const firstKc = w.find('.finish__evidence-kc');
    expect(firstKc.find('.finish__evidence-tags').text().replace(/\s+/g, '')).toContain('已练到独立答对已巩固');
    expect(firstKc.text()).toContain('向量线性组合是系数乘箭头再相加');
    assertNoInternalWords(w.text());
  });

  it('无真值表（旧后端/加载失败）回退原契约口径，且掌握数仍显示平台口径', () => {
    const w = mount(LearningFinishOverlay, { props: baseProps({ truthTable: null, masteredCount: 1, totalCount: 2, contractCoveredCount: 1, lessonReport: { met: false } }) as never });
    expect(w.find('.finish__truth').exists()).toBe(false);
    expect(w.find('[data-testid="finish-mastery"]').text().replace(/\s+/g, ' ')).toContain('已掌握要点 1/2');
    expect(w.text()).toContain('本课重点：已覆盖 1/2');
    expect(w.text()).toContain('独立证据：1/1');
    expect(w.text()).not.toContain('独立完成');
  });

  it('真值表 kcs 为空数组时回退，不显示 0/0 四标签', () => {
    const empty: EvidenceTruthTableView = { ...truthTable, kcs: [], totals: { totalKcs: 0 } };
    const w = mount(LearningFinishOverlay, { props: baseProps({ truthTable: empty, masteredCount: 1, totalCount: 2 }) as never });
    expect(w.find('.finish__truth').exists()).toBe(false);
    expect(w.text()).toContain('本课重点：已覆盖 1/2');
  });

  it('「刷新记录」按钮 emit refresh-evidence（不改变任何标签/不触发 met）', async () => {
    const w = mount(LearningFinishOverlay, { props: baseProps({ truthTable, masteredCount: 2, totalCount: 2 }) as never });
    await w.find('.finish__truth-refresh').trigger('click');
    expect(w.emitted('refresh-evidence')).toHaveLength(1);
  });

  it('全部已巩固且无 blockedReasons 时不渲染提示行，也不出现 0/2 掌握数', () => {
    const mastered: EvidenceTruthTableView = {
      ...truthTable,
      totals: { totalKcs: 2, covered: 2, independent: 2, learned: 2, mastered: 2, needsReviewRows: 0 },
      blockedReasons: [],
      kcs: truthTable.kcs.map((kc) => ({ ...kc, mastered: true, blockedReasons: [] })),
    };
    const w = mount(LearningFinishOverlay, { props: baseProps({ truthTable: mastered, masteredCount: 2, totalCount: 2 }) as never });
    expect(w.find('.finish__truth-labels').text()).toContain('已巩固 2/2');
    expect(w.find('.finish__truth-hint').exists()).toBe(false);
    expect(w.text()).not.toContain('0/2');
  });

  it('父级未传掌握数（旧调用方）时回退到真值表 learned 而非 mastered（不误报 0/2）', () => {
    const w = mount(LearningFinishOverlay, { props: baseProps({ truthTable }) as never });
    expect(w.find('[data-testid="finish-mastery"]').text().replace(/\s+/g, ' ')).toContain('已掌握要点 2/2');
  });
});