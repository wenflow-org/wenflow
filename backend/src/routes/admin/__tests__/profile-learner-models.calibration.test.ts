/**
 * 证据页「校准记录」投影（2026-12-06 走查）。
 *
 * 页面上要分列读出「预测多少 / 实际过没过 / 差得远不远 / 依据是什么」，
 * 这些字段此前被压成一句 detail，读不出来。这里锁住三类证据的结构化投影：
 * checkpoint（有/无预测）、review（评分 + 掌握度）、difficulty（方向中文、未生效、理由码翻译）。
 * 未知理由码必须原样保留，不能吞掉——管理端要能看到新码。
 */
import { buildCalibrationDetail } from '../profile-learner-models.calibration';

describe('buildCalibrationDetail', () => {
  const at = new Date('2026-12-05T04:00:00.000Z');

  it('checkpoint：拆出预测百分比、来源、通过与否与判分依据', () => {
    const item = buildCalibrationDetail({
      evidenceType: 'checkpoint:result',
      payload: JSON.stringify({
        predictedMastery: 0,
        predictionSource: 'kt-estimate',
        passed: true,
        detail: '选项集合与答案键一致（B）',
        conceptKey: 'cpt_123',
        conceptName: '条件判断',
      }),
      sessionId: 's1',
      taskId: 't1',
      occurredAt: at,
    });

    expect(item.type).toBe('checkpoint:result');
    expect(item.kind).toBe('checkpoint');
    expect(item.predictedPct).toBe(0);
    expect(item.predictionSource).toBe('kt-estimate');
    expect(item.passed).toBe(true);
    expect(item.rationale).toBe('选项集合与答案键一致（B）');
    expect(item.conceptKey).toBe('cpt_123');
    expect(item.conceptName).toBe('条件判断');
    expect(item.sessionId).toBe('s1');
    expect(item.taskId).toBe('t1');
    expect(item.happenedAt).toBe('2026-12-05T04:00:00.000Z');
    expect(item.detail).toContain('实际 通过');
  });

  it('checkpoint：没有预测时 predictedPct 为 null，detail 标「无预测」', () => {
    const item = buildCalibrationDetail({
      evidenceType: 'checkpoint:result',
      payload: JSON.stringify({ passed: false, predictionSource: 'none' }),
      occurredAt: at,
    });

    expect(item.predictedPct).toBeNull();
    // `none` 只是占位码，不该当成预测来源展示
    expect(item.predictionSource).toBeNull();
    expect(item.passed).toBe(false);
    expect(item.detail).toContain('无预测');
    expect(item.detail).toContain('实际 未通过');
  });

  it('review：评分与掌握度按百分数投影', () => {
    const item = buildCalibrationDetail({
      evidenceType: 'review:completed',
      payload: JSON.stringify({ rating: 'good', masteryScore: 0.62, conceptKey: '递归' }),
      occurredAt: at,
    });

    expect(item.kind).toBe('review');
    expect(item.rating).toBe('good');
    expect(item.masteryPct).toBe(62);
    expect(item.conceptKey).toBe('递归');
    expect(item.detail).toContain('良好');
  });

  it('difficulty：decrease 译成「下调」，applied=false 记未生效，理由码译中文并保留未知码', () => {
    const item = buildCalibrationDetail({
      evidenceType: 'task:difficulty:adjustment',
      payload: JSON.stringify({
        direction: 'decrease',
        baseline: 5,
        adjusted: 4,
        applied: false,
        reasons: ['lesson_stress_high', 'fragile_concepts', 'prerequisite_gaps', 'future_signal_v2'],
      }),
      sessionId: 's2',
      occurredAt: at,
    });

    expect(item.kind).toBe('difficulty');
    expect(item.direction).toBe('下调');
    expect(item.baseline).toBe(5);
    expect(item.adjusted).toBe(4);
    expect(item.applied).toBe(false);
    expect(item.reasons).toEqual(['课堂压力高', '概念记忆脆弱', '前置知识缺口', 'future_signal_v2']);
    expect(item.detail).toContain('下调 5 → 4');
    expect(item.detail).toContain('未生效');
  });

  it('difficulty：applied 缺省视为已生效，increase 译成「上调」', () => {
    const item = buildCalibrationDetail({
      evidenceType: 'task:difficulty:adjustment',
      payload: JSON.stringify({ direction: 'increase', baseline: 5, adjusted: 6 }),
      occurredAt: at,
    });

    expect(item.direction).toBe('上调');
    expect(item.applied).toBe(true);
    expect(item.detail).not.toContain('未生效');
  });

  it('payload 不是合法 JSON 时不抛错，退化为空载荷', () => {
    const item = buildCalibrationDetail({
      evidenceType: 'task:difficulty:adjustment',
      payload: '{broken',
      occurredAt: at,
    });

    expect(item.type).toBe('task:difficulty:adjustment');
    expect(item.kind).toBe('difficulty');
    expect(item.applied).toBe(true);
    expect(item.reasons).toEqual([]);
    expect(item.happenedAt).toBe('2026-12-05T04:00:00.000Z');
  });
});
