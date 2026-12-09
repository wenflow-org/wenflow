/**
 * 冷启动预测的统计剔除（2026-12-09）。
 *
 * 背景：`profile-learning-predict` 的提示词有「冷启动豁免」——无知识状态摘要、
 * 四个硬证据键全缺、疲劳=low 时允许给 0.45–0.55 的保守基线。实测（92 行落库记录）：
 *   · 64/92 落在 0.45–0.55，其中 0.5 独占 52 行；
 *   · 已结算的 23 行里 9 行是冷启动，剔除后命中率 56.5% → 50.0%（真样本只有 14 行）。
 * 这些值不是判断，混进分母只会把指标抹成随机水平——所以统计侧单列并剔除。
 */
import {
  COLD_START_ECHO_PREFIX,
  isColdStartPrediction,
  isColdStartRow,
} from '../PredictionCalibrationService';

describe('isColdStartPrediction：写入侧的精确判据', () => {
  it('无摘要 + 无硬证据 + 疲劳 low = 冷启动', () => {
    expect(isColdStartPrediction({ knowledgeStateSummary: '', fatigueSignal: 'low', hardEvidence: {} })).toBe(true);
    expect(isColdStartPrediction({ knowledgeStateSummary: '无历史摘要', fatigueSignal: 'low' })).toBe(true);
    expect(isColdStartPrediction({ knowledgeStateSummary: null, fatigueSignal: undefined })).toBe(true);
  });

  it('任一硬证据存在 → 不是冷启动（那是真判断）', () => {
    for (const key of ['contractGaps', 'checkpointEvidence', 'retentionHints', 'paceMode']) {
      expect(isColdStartPrediction({
        knowledgeStateSummary: '',
        fatigueSignal: 'low',
        hardEvidence: { [key]: [{ any: true }] },
      })).toBe(false);
    }
  });

  it('有实质摘要 / 中高疲劳 → 不是冷启动', () => {
    expect(isColdStartPrediction({ knowledgeStateSummary: '上节在边界判断上反复混淆' })).toBe(false);
    expect(isColdStartPrediction({ knowledgeStateSummary: '', fatigueSignal: 'high' })).toBe(false);
    expect(isColdStartPrediction({ knowledgeStateSummary: '', fatigueSignal: 'medium' })).toBe(false);
  });
});

describe('isColdStartRow：历史行的读时判定（不依赖新增列）', () => {
  it('写入侧打过 [cold-start] 前缀 → 冷启动', () => {
    expect(isColdStartRow({ summaryEcho: `${COLD_START_ECHO_PREFIX} 无历史摘要` })).toBe(true);
  });

  it.each([
    '冷启动，无历史信号，取保守基线',
    '缺乏历史知识摘要，且任务涉及目录结构探索',
    '没有历史摘要，按中等复杂度处理',
  ])('rationale 命中冷启动措辞：%s', (rationale) => {
    expect(isColdStartRow({ summaryEcho: null, rationale })).toBe(true);
  });

  it.each([
    ['有摘要且有实判断依据', { summaryEcho: '上一节在形状兼容上反复混淆', rationale: '疲劳 high + 认知负荷 0.9' }],
    ['无摘要但 rationale 是具体判断', { summaryEcho: null, rationale: '前序任务在边界判断上反复混淆，本任务同构，故中高风险' }],
  ])('%s → 不是冷启动（宁可少剔，不可多剔）', (_label, row) => {
    expect(isColdStartRow(row as any)).toBe(false);
  });

  it('空 echo 且空 rationale 不判冷启动（没有证据就不推断）', () => {
    expect(isColdStartRow({ summaryEcho: null, rationale: null })).toBe(false);
  });
});
