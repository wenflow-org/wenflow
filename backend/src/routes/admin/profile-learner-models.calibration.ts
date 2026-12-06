/**
 * 校准记录投影（证据页「校准记录」表，2026-12-06）。
 *
 * 三类证据（判分前预测 / 复习评分 / 难度调整）此前只被压成一句 detail 文本，
 * 页面上读不出「哪条判准了、哪条翻车」。这里把结构化字段拆出来，供表格分列渲染：
 * 类型 / 预测·调整 / 实测·状态 / 偏差判定 / 依据 / 时间。
 * detail 仍保留，供旧调用与纯文本兜底。
 */

/** 安全解析 JSON 文本（learner_evidence.payload 等），失败返回 null */
function safeJsonParse<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export interface CalibrationDetailItem {
  type: string;
  kind: 'checkpoint' | 'review' | 'difficulty';
  detail: string;
  predictedPct?: number | null;
  predictionSource?: string | null;
  passed?: boolean | null;
  direction?: string | null;
  baseline?: number | null;
  adjusted?: number | null;
  applied?: boolean | null;
  rating?: string | null;
  masteryPct?: number | null;
  rationale?: string | null;
  reasons?: string[];
  sessionId?: string;
  taskId?: string;
  /** 概念稳定的内核 id（cpt_…），用于和知识台账对齐 */
  conceptKey?: string;
  /** 概念的人类可读名（payload.conceptName；复习记录没有，直接落 conceptKey） */
  conceptName?: string;
  happenedAt: string;
}

interface CalibrationPayload {
  predictedMastery?: number | string;
  predictionSource?: string;
  passed?: boolean;
  detail?: unknown;
  rating?: string;
  masteryScore?: number | string;
  direction?: string;
  baseline?: number | string;
  adjusted?: number | string;
  applied?: boolean;
  reasons?: unknown;
  conceptKey?: string;
  conceptName?: string;
}

export function buildCalibrationDetail(row: {
  evidenceType: string;
  payload: string | null;
  sessionId?: string | null;
  taskId?: string | null;
  occurredAt: Date;
}): CalibrationDetailItem {
  const payload = safeJsonParse<CalibrationPayload>(row.payload) || {};
  let detail = '';
  let structured: Partial<CalibrationDetailItem> = { kind: 'checkpoint' };
  if (row.evidenceType === 'checkpoint:result') {
    const predicted = Number(payload.predictedMastery);
    const source = String(payload.predictionSource || '');
    const hasPrediction = Number.isFinite(predicted);
    const predictedText = hasPrediction
      ? `预测 ${Math.round(predicted * 100)}%${source === 'kt-estimate' ? '（KT 估算）' : source === 'knowledge-state' ? '（知识状态）' : ''}`
      : '无预测';
    detail = `${predictedText} · 实际 ${payload.passed === true ? '通过' : '未通过'}${payload.detail ? `（${String(payload.detail)}）` : ''}`;
    structured = {
      kind: 'checkpoint',
      predictedPct: hasPrediction ? Math.round(predicted * 100) : null,
      // `none` 是「这条没跑预测」的占位来源码，前端不该把它当来源展示
      predictionSource: hasPrediction && source && source !== 'none' ? source : null,
      passed: payload.passed === true,
      rationale: payload.detail ? String(payload.detail) : '',
    };
  } else if (row.evidenceType === 'review:completed') {
    const ratingZh: Record<string, string> = { again: '重来', hard: '困难', good: '良好', easy: '轻松' };
    const rating = String(payload.rating || '');
    const masteryPct = Number.isFinite(Number(payload.masteryScore))
      ? Math.round(Number(payload.masteryScore) * 100)
      : null;
    detail = `复习「${String(payload.conceptKey || '未命名概念')}」→ ${ratingZh[rating] || rating || '—'}（掌握 ${masteryPct ?? 0}%）`;
    structured = { kind: 'review', rating: rating || null, masteryPct };
  } else {
    // 真实载荷的 direction 是 decrease/increase（旧映射只认 down/up，于是英文原样漏出）
    const dirZh: Record<string, string> = {
      up: '上调', increase: '上调', down: '下调', decrease: '下调', keep: '维持',
    };
    const direction = dirZh[String(payload.direction)] || String(payload.direction || '—');
    detail = `${direction} ${payload.baseline ?? '—'} → ${payload.adjusted ?? '—'}${payload.applied === false ? '（未生效）' : ''}`;
    /* 调整理由在载荷里是稳定码，管理端要读中文；未知码原样保留，不吞掉。
       码表与 TaskDifficultyAdjustmentService 的产出集合对齐（负荷类 + 知识类 + 成功率带），
       真实数据里出现最多的是 fragile/struggling/prerequisite，不是负荷类。 */
    const reasonZh: Record<string, string> = {
      lesson_stress_high: '课堂压力高',
      path_load_unbalanced: '路径负荷失衡',
      fatigue_high: '疲劳偏高',
      global_imbalance: '全局负荷失衡',
      frustration_streak: '连续受挫',
      fragile_concepts: '概念记忆脆弱',
      struggling_concepts: '有概念在挣扎',
      severe_struggling_concepts: '概念严重受阻',
      prerequisite_gaps: '前置知识缺口',
      success_rate_below_band: '正确率低于目标区间',
      success_rate_above_band: '正确率高于目标区间',
      ready_to_accelerate: '可加速推进',
      stable_mastery: '掌握稳定',
    };
    const rawReasons = Array.isArray(payload.reasons) ? payload.reasons.map(String) : [];
    structured = {
      kind: 'difficulty',
      direction,
      baseline: Number.isFinite(Number(payload.baseline)) ? Number(payload.baseline) : null,
      adjusted: Number.isFinite(Number(payload.adjusted)) ? Number(payload.adjusted) : null,
      applied: payload.applied !== false,
      reasons: rawReasons.map((r) => reasonZh[r] || r),
    };
  }
  return {
    type: row.evidenceType,
    ...structured,
    detail,
    sessionId: row.sessionId || undefined,
    taskId: row.taskId || undefined,
    conceptKey: typeof payload.conceptKey === 'string' ? payload.conceptKey : undefined,
    conceptName: typeof payload.conceptName === 'string' ? payload.conceptName : undefined,
    happenedAt: row.occurredAt.toISOString(),
  } as CalibrationDetailItem;
}
