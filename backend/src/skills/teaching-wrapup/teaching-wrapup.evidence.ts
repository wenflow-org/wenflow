import { logger } from '../../utils/logger';
import { findArithmeticMismatches } from '../../services/ai-teaching/teaching-arithmetic-guard';
import {
  isSessionEvaluationTier,
  sessionEvaluationTierToValue,
  SESSION_EVALUATION_ZERO_EVIDENCE,
  type SessionEvaluationTier,
} from '../../services/learning/session-evaluation-scale';
import type { SessionWrapupEvaluation, SessionWrapupInput, SessionWrapupSummary } from './index';

export function parseContent(content: string): Record<string, unknown> | null {
  const candidates: string[] = [content];
  const fenced = content.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenced?.[1]) candidates.unshift(fenced[1]);

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object') {
        return parsed as Record<string, unknown>;
      }
    } catch {
      const match = candidate.match(/\{[\s\S]*\}/);
      if (!match) continue;
      try {
        const parsed = JSON.parse(match[0]);
        if (parsed && typeof parsed === 'object') {
          return parsed as Record<string, unknown>;
        }
      } catch {
        continue;
      }
    }
  }

  return null;
}

/**
 * P1-11 输出保真：输入未提供 reviewHints 时的「保持率 / 记得几成 + 数值」话术检测。
 *
 * 实证违规样本（pcl_b863d7d9，2026-09-23，success=1）：
 *   summary.metricInterpretation.longTerm = 「学生长期记忆保持率良好（lsb 4.6）…」
 * ——把 learningState 的内部字段（lsb，0-10）包装成"长期记忆保持率"渲染给真学生，
 * 同时违反 yaml 规则 9（无数据不得提及）/ 规则 10（不得复述内部字段名）/ 规则 21（不得编造数值）。
 * 合规样本（pcl_ca05e333）：明确声明"本次输入未提供长期记忆保持率的数值，因此不引用具体百分比"——
 * 无带数值的断言，本检测**不得**误伤该类声明（不命中）。
 *
 * 触发条件 = 同一小句内「保持率/记忆保持/记得N成/记得N% 话术」+「数值」并存。
 * 以逗号级小句为最小单位（而非整句）：违规的量化断言与其后的合理建议常同句，
 * 小句粒度既能命中又能只剥离违规部分。
 */
export const RETENTION_CLAIM_RE = /保持率|记忆保持|(?:记得|记住)[^，,；;。！？\n]{0,6}(?:[0-9零一二三四五六七八九十两]+\s*成|[0-9]+\s*%|百分之[0-9零一二三四五六七八九十百两]+)/;
export const NUMERIC_VALUE_RE = /[0-9]|[零一二三四五六七八九十百两]+成|百分之/;

/** 无 reviewHints 时，被整段剥离字段的确定性替代文案（本身不含保持率话术与数值） */
export const RETENTION_FREE_NEUTRAL_TEXT = '本节未提供长期记忆相关数据，此处不引用具体数值。';

/** 是否具备可引用的记忆保持率输入（空数组/缺失 = 无数据） */
export function hasReviewHints(input: SessionWrapupInput | undefined | null): boolean {
  const hints = input?.knowledgeContext?.reviewHints;
  return Array.isArray(hints) && hints.length > 0;
}

/** 按小句切分（保留分隔符），用于逐小句判定与剥离 */
export function splitClauses(text: string): string[] {
  return String(text).match(/[^，,、；;。！？\n]*[，,、；;。！？\n]?/g)?.filter((part) => part !== '') || [];
}

export function isUnsupportedRetentionClaim(clause: string): boolean {
  return RETENTION_CLAIM_RE.test(clause) && NUMERIC_VALUE_RE.test(clause);
}

/** summary 内所有学生可见文本（P1-11 检测面；不含内部字段 evaluation） */
export function collectSummaryTexts(summary: unknown): string[] {
  const record = (summary || {}) as Record<string, unknown>;
  const texts: string[] = [];
  const pushText = (value: unknown) => {
    if (typeof value === 'string') texts.push(value);
  };
  pushText(record.topicSummary);
  pushText(record.knowledgeSummary);
  pushText(record.practiceAdvice);
  pushText(record.learningEvaluation);
  if (Array.isArray(record.keyTakeaways)) (record.keyTakeaways as unknown[]).forEach(pushText);
  if (Array.isArray(record.actionPlan)) (record.actionPlan as unknown[]).forEach(pushText);
  const highlights = record.evaluationHighlights as Record<string, unknown> | undefined;
  if (Array.isArray(highlights?.strengths)) (highlights?.strengths as unknown[]).forEach(pushText);
  if (Array.isArray(highlights?.improvements)) (highlights?.improvements as unknown[]).forEach(pushText);
  const metric = record.metricInterpretation as Record<string, unknown> | undefined;
  pushText(metric?.session);
  pushText(metric?.longTerm);
  if (Array.isArray(record.knowledgeItems)) {
    (record.knowledgeItems as Array<Record<string, unknown>>).forEach((item) => pushText(item?.evidence));
  }
  return texts;
}

/** 找出无数据支撑的保持率数值断言（返回命中句，供校验失败原因/日志引用） */
export function findUnsupportedRetentionClaims(summary: unknown, hasHints: boolean): string[] {
  if (hasHints) return [];
  const hits: string[] = [];
  for (const text of collectSummaryTexts(summary)) {
    for (const clause of splitClauses(text)) {
      const trimmed = clause.trim();
      if (trimmed && isUnsupportedRetentionClaim(trimmed)) hits.push(trimmed);
    }
  }
  return hits;
}

/**
 * 确定性剥离（corrective retry 失效后的兜底）：把无数据支撑的保持率断言按小句移除，
 * 不重写语义；整字段被清空时补一句中性文案。返回新的 summary（浅拷贝），入参不被修改。
 */
export function stripUnsupportedRetentionClaims(
  summary: SessionWrapupSummary,
  hasHints: boolean,
): { summary: SessionWrapupSummary; removed: string[] } {
  const removed: string[] = [];
  if (hasHints) return { summary, removed };
  // emptyFallback：整段被清空时的替代——长文本字段补中性文案；数组项留空（调用方丢弃该项，
  // 避免 actionPlan/keyTakeaways 里剩一条无信息量的占位句）
  const clean = (text: string, emptyFallback: string): string => {
    const kept = splitClauses(text).filter((clause) => {
      const trimmed = clause.trim();
      if (!trimmed) return false;
      const hit = isUnsupportedRetentionClaim(trimmed);
      if (hit) removed.push(trimmed);
      return !hit;
    });
    const joined = kept.join('').replace(/^[，,、；;\s]+/, '').trim();
    if (joined) return joined;
    return String(text).trim() ? emptyFallback : text;
  };
  const cleanArray = (items: string[]): string[] =>
    items
      .map((item) => clean(String(item), ''))
      .filter((item) => item.trim() !== '');

  const metric = summary.metricInterpretation;
  return {
    summary: {
      ...summary,
      topicSummary: clean(summary.topicSummary, RETENTION_FREE_NEUTRAL_TEXT),
      knowledgeSummary: clean(summary.knowledgeSummary, RETENTION_FREE_NEUTRAL_TEXT),
      practiceAdvice: clean(summary.practiceAdvice, RETENTION_FREE_NEUTRAL_TEXT),
      learningEvaluation: clean(summary.learningEvaluation, RETENTION_FREE_NEUTRAL_TEXT),
      keyTakeaways: cleanArray(summary.keyTakeaways),
      actionPlan: cleanArray(summary.actionPlan),
      evaluationHighlights: {
        strengths: cleanArray(summary.evaluationHighlights.strengths),
        improvements: cleanArray(summary.evaluationHighlights.improvements),
      },
      knowledgeItems: summary.knowledgeItems.map((item) => ({
        ...item,
        evidence: clean(item.evidence, RETENTION_FREE_NEUTRAL_TEXT),
      })),
      metricInterpretation: {
        session: clean(metric.session, RETENTION_FREE_NEUTRAL_TEXT),
        longTerm: clean(metric.longTerm, RETENTION_FREE_NEUTRAL_TEXT),
      },
    },
    removed,
  };
}

/**
 * 证据回链校验（#52 P-26 第④例）：
 * 每条 knowledgeItem 的 evidence 必须是学员在本课真实说过的内容。此前只校验「是字符串」，
 * 模型可以编一条证据把点推到 mastered。这里按归一化后的 6 字窗口在**学员消息**里回链，
 * 找不到就标 evidenceUnverified 并把该点降级（mastered → learning，进度封顶 79）。
 * 学员消息太少（<2 条）时不判——证据不足不能反过来惩罚学生。
 */
/**
 * 证据回链用的文本归一：小写 + 只留字母数字。
 *
 * 2026-12-07 真人测试：`x²` / `x^2` / `x2` 是同一件事的不同写法，但 `²` 属 `\p{N}`，
 * 归一后变成 `x²2x4` 对 `x22x4` —— 学员键盘打的 `x^2` 与模型写的 `x²` 永远对不上，
 * 一条已判通过的作答被回链判死、KC 降档（校内学业 场景二终检题实测）。上标数字统一
 * 折叠成普通数字后，同一条证据即可回链。
 */
const SUPERSCRIPT_DIGITS: Record<string, string> = {
  '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9',
};

export function normalizeEvidenceCorpus(text: unknown): string {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]/g, (digit) => SUPERSCRIPT_DIGITS[digit] ?? digit)
    .replace(/[^\p{L}\p{N}]/gu, '');
}

export function verifyKnowledgeEvidence(
  summary: SessionWrapupSummary,
  messages: Array<{ role?: string; content?: string }> | undefined,
): { summary: SessionWrapupSummary; unverified: number; teacherSupplied: string[] } {
  const userTexts = (Array.isArray(messages) ? messages : [])
    .filter((message) => message?.role === 'user' && typeof message.content === 'string')
    .map((message) => String(message.content));
  if (userTexts.length < 2) return { summary, unverified: 0, teacherSupplied: [] };
  const corpus = normalizeEvidenceCorpus(userTexts.join('\n'));
  // 教师语料（修复批 11-③，交流体验评审 §20.4#3「教师口径记成学员自查」）：归一 ≥12 字的
  // evidence 整句逐字命中**教师消息**时，该证据是教师口径（学员若复述过，也仍是教师原文的
  // 回声）——不算学员独立产出，按未回链同形态降档。u01 实证：教师轮 16 先给口径、学员轮 17
  // 复读「明白了」，wrapup 把该口径记成「学生自己指出」mastered 95。只拦整句逐字（≥12 字）
  // ——正常转述/学员自己的话不会与教师文本逐字全同，不误伤。
  const teacherCorpus = normalizeEvidenceCorpus((Array.isArray(messages) ? messages : [])
    .filter((message) => message?.role !== 'user' && typeof message.content === 'string')
    .map((message) => String(message.content))
    .join('\n'));
  let unverified = 0;
  const teacherSupplied: string[] = [];
  const knowledgeItems = (summary.knowledgeItems || []).map((item) => {
    const evidence = typeof item.evidence === 'string' ? item.evidence : '';
    const normalized = normalizeEvidenceCorpus(evidence);
    if (normalized.length < 6) return item;
    if (normalized.length >= 12 && teacherCorpus.includes(normalized)) {
      teacherSupplied.push(item.name);
      unverified += 1;
      return {
        ...item,
        evidenceUnverified: true,
        teacherSuppliedEvidence: true,
        ...(item.status === 'mastered'
          ? { status: 'learning' as const, progress: Math.min(Number(item.progress) || 79, 79) }
          : {}),
      };
    }
    // 任一 6 字窗口出现在学员原话里即算回链成功（允许转述，不要求整句照抄）
    let linked = false;
    for (let i = 0; i + 6 <= normalized.length; i += 1) {
      if (corpus.includes(normalized.slice(i, i + 6))) { linked = true; break; }
    }
    if (linked) return item;
    unverified += 1;
    return {
      ...item,
      evidenceUnverified: true,
      ...(item.status === 'mastered'
        ? { status: 'learning' as const, progress: Math.min(Number(item.progress) || 79, 79) }
        : {}),
    };
  });
  return { summary: { ...summary, knowledgeItems }, unverified, teacherSupplied };
}

/* ──────────── 课内负证据核对（修复批 6，WRAPUP_MASTERY_OVERCLAIM 课堂聚类 major×8） ────────────
 * 证据回链闸（#52 ④）只看「学员说过点什么」——evidence 能回链到学员原话，点就能标 mastered；
 * 课内的**客观反面记录**被完全忽略。病历单形态：收束把「核对基本条款一致性」标 mastered/100，
 * 同一收束的 learningEvaluation 却承认学习者工时判断一度混档、要教师纠正——「说过但被纠过错」
 * 一路绿灯。这里按可复算的课内记录收口：
 *   - checkpointHistory 里该概念（conceptName/conceptKey 归一匹配点名）存在未通过/跳过行
 *     （voided 不算），且其后没有更晚的 passed=true 行 → 反面成立 → 降档；
 *   - misconception 概念名单命中 → 反面成立 → 降档；
 *   - 概念无任何匹配行 → 判不了，不动（证据不足不惩罚学生，与 ④ 同纪律）。
 * 降档形态与 ④ 一致：mastered → learning、progress 封顶 79，另打 negativeEvidenceDowngraded 标记。
 */
/**
 * 一次降档的可追溯证据（2026-12-05）。
 *
 * 此前降档只返回概念名，台账上写着「mastered claims contradicted by lesson negative
 * evidence: 判断期限起算点」——**看不出是哪一次判错造成的**，复盘时无法核对是对的还是误降。
 * 降档是不可逆的状态改写（mastered → learning、进度封顶 79），必须能一路查到来源行。
 */
export interface MasteryDowngradeTrace {
  /** 被降档的知识点名 */
  name: string;
  /** 触发原因：课内有反面记录 / 命中误解台账 */
  cause: 'negative-checkpoint' | 'misconception-hit';
  /** 参考来源（检查点行）的定位信息：概念名 + 提交时间 + 判定结果 */
  evidence: Array<{ conceptName: string; submittedAt: string; passed: boolean | null; skipped: boolean; checkpointId?: string }>;
  /** 最后一条正面记录时间（有则说明「先错后对」也被降档，可据此复核是否合理） */
  lastPositiveAt: string | null;
}

export function downgradeMasteredOnNegativeEvidence(
  summary: SessionWrapupSummary,
  evidence: { checkpointHistory?: unknown; misconceptionConceptNames?: string[] },
): { summary: SessionWrapupSummary; downgraded: string[]; traces: MasteryDowngradeTrace[] } {
  // summary-only 等兜底路径可能没有 summary/knowledgeItems——无点可核，原样返回
  if (!summary || !Array.isArray((summary as { knowledgeItems?: unknown }).knowledgeItems)) {
    return { summary, downgraded: [], traces: [] };
  }
  const normalize = (value: unknown): string =>
    String(value ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const rows = Array.isArray(evidence?.checkpointHistory)
    ? (evidence.checkpointHistory as Array<Record<string, unknown>>)
    : [];
  const misconceptionKeys = (Array.isArray(evidence?.misconceptionConceptNames)
    ? evidence.misconceptionConceptNames : [])
    .map((name) => normalize(name))
    .filter(Boolean);
  const downgraded: string[] = [];
  const traces: MasteryDowngradeTrace[] = [];
  const knowledgeItems = (summary.knowledgeItems || []).map((item) => {
    if (item?.status !== 'mastered') return item;
    const key = normalize(item.name);
    if (!key) return item;
    const active = rows.filter((row) =>
      row?.voided !== true && normalize(row?.conceptName ?? row?.conceptKey) === key);
    if (active.length === 0 && !misconceptionKeys.includes(key)) return item;
    const negative = active.filter((row) => row?.passed === false || row?.skipped === true);
    const positive = active.filter((row) => row?.passed === true);
    const misconceptionHit = misconceptionKeys.includes(key);
    let contradicted = misconceptionHit;
    if (!contradicted && negative.length > 0) {
      if (positive.length === 0) {
        contradicted = true;
      } else {
        const lastNegativeAt = negative
          .map((row) => String(row?.submittedAt ?? '')).sort().pop() ?? '';
        const lastPositiveAt = positive
          .map((row) => String(row?.submittedAt ?? '')).sort().pop() ?? '';
        contradicted = !lastPositiveAt || lastNegativeAt > lastPositiveAt;
      }
    }
    if (!contradicted) return item;
    downgraded.push(item.name);
    traces.push({
      name: item.name,
      cause: misconceptionHit && negative.length === 0 ? 'misconception-hit' : 'negative-checkpoint',
      evidence: negative.slice(0, 3).map((row) => ({
        conceptName: String(row?.conceptName ?? row?.conceptKey ?? ''),
        submittedAt: String(row?.submittedAt ?? ''),
        passed: typeof row?.passed === 'boolean' ? row.passed : null,
        skipped: row?.skipped === true,
        ...(typeof row?.checkpointId === 'string' ? { checkpointId: row.checkpointId } : {}),
      })),
      lastPositiveAt: positive
        .map((row) => String(row?.submittedAt ?? '')).sort().pop() || null,
    });
    return {
      ...item,
      status: 'learning' as const,
      progress: Math.min(Number(item.progress) || 79, 79),
      negativeEvidenceDowngraded: true,
    };
  });
  return {
    summary: downgraded.length > 0 ? { ...summary, knowledgeItems } : summary,
    downgraded,
    traces,
  };
}

/* ──────────── 掌握证据强度门（修复批 10-D2，交流体验评审 §19.2#2 证据通胀） ────────────
 * 批 6 闸只拦「有反面记录」；交流体验子代理盲评抓到的新形态是「零/弱正面证据也标 mastered」：
 *   - Gate A（全复述）：概念命中的检查点通过行**全部**带 answerAlreadyGiven（批 4 复述问标记）
 *     → 复述不是独立产出 → mastered→learning 封顶 79（u01 实证：期限/补偿两格教师讲授+学员
 *     复述过关即 mastered 88/85）；
 *   - Gate B（零行零证据）：概念在本课**没有任何**检查点行、knowledgeItem.evidence 又给不出
 *     可回链的独立产出句（归一 <6 字，与证据回链闸 ④ 同阈值）→ 降档形态同 A（u04 实证：
 *     净额学员从未报出却进 newlyMastered——批 6 纪律「无匹配行不动」管反面，这里管「零正面」）；
 *   - Gate C（单例通过）：恰好 1 行独立通过 → 状态保留（真快学者不惩罚），progress 封顶 89
 *     （u17 实证：单例首答即 mastered 90）。
 * 与批 6 负证据闸可叠加：负证据降档后 status 已非 mastered 的点，本闸自然不再处理。
 */
export function capMasteredOnInsufficientEvidence(
  summary: SessionWrapupSummary,
  evidence: { checkpointHistory?: unknown },
): {
  summary: SessionWrapupSummary;
  recallDowngraded: string[];
  unverifiedDowngraded: string[];
  singlePassCapped: string[];
  /** 每个降档点的可追溯说明（2026-12-05：台账要能回答「凭什么降这个点」） */
  traces: Array<{ name: string; cause: 'recall-only' | 'no-lesson-evidence' | 'single-pass-capped'; detail: string }>;
} {
  if (!summary || !Array.isArray((summary as { knowledgeItems?: unknown }).knowledgeItems)) {
    return { summary, recallDowngraded: [], unverifiedDowngraded: [], singlePassCapped: [], traces: [] };
  }
  const normalize = (value: unknown): string =>
    String(value ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const rows = Array.isArray(evidence?.checkpointHistory)
    ? (evidence.checkpointHistory as Array<Record<string, unknown>>)
    : [];
  const recallDowngraded: string[] = [];
  const unverifiedDowngraded: string[] = [];
  const singlePassCapped: string[] = [];
  const traces: Array<{ name: string; cause: 'recall-only' | 'no-lesson-evidence' | 'single-pass-capped'; detail: string }> = [];
  const knowledgeItems = (summary.knowledgeItems || []).map((item) => {
    if (item?.status !== 'mastered') return item;
    const key = normalize(item.name);
    if (!key) return item;
    const active = rows.filter((row) =>
      row?.voided !== true && normalize(row?.conceptName ?? row?.conceptKey) === key);
    const passedRows = active.filter((row) => row?.passed === true);
    if (active.length > 0 && passedRows.length > 0 && passedRows.every((row) => row?.answerAlreadyGiven === true)) {
      recallDowngraded.push(item.name);
      traces.push({
        name: item.name,
        cause: 'recall-only',
        detail: `${passedRows.length} 次通过全部是复述（answerAlreadyGiven），无独立产出`,
      });
      return {
        ...item,
        status: 'learning' as const,
        progress: Math.min(Number(item.progress) || 79, 79),
        recallEvidenceDowngraded: true,
      };
    }
    if (active.length === 0) {
      const evidenceText = typeof item.evidence === 'string'
        ? item.evidence.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
        : '';
      if (evidenceText.length < 6) {
        unverifiedDowngraded.push(item.name);
        traces.push({
          name: item.name,
          cause: 'no-lesson-evidence',
          detail: `本课无该概念的检查点行，knowledgeItem.evidence 归一后仅 ${evidenceText.length} 字`,
        });
        return {
          ...item,
          status: 'learning' as const,
          progress: Math.min(Number(item.progress) || 79, 79),
          lessonEvidenceMissing: true,
        };
      }
      return item;
    }
    if (active.length === 1 && passedRows.length === 1 && passedRows[0]?.answerAlreadyGiven !== true) {
      const progress = Number(item.progress) || 0;
      if (progress > 89) {
        singlePassCapped.push(item.name);
        traces.push({
          name: item.name,
          cause: 'single-pass-capped',
          detail: `仅 1 行独立通过，原 progress=${progress}，封顶 89`,
        });
        return { ...item, progress: 89, singlePassEvidenceCapped: true };
      }
    }
    return item;
  });
  const changed = recallDowngraded.length + unverifiedDowngraded.length + singlePassCapped.length > 0;
  return {
    summary: changed ? { ...summary, knowledgeItems } : summary,
    recallDowngraded,
    unverifiedDowngraded,
    singlePassCapped,
    traces,
  };
}

/**
 * 算式自检 · 确定性剥离（内容正确性第二刀，2026-10-08）：summary 的**文本要点**（数组项）
 * 逐条跑 findArithmeticMismatches，命中即剔除该要点、其余保留。长文本字段（topicSummary 等）
 * 不整段剔除——它们是 summary 契约的必填字段，整体丢弃破坏远大于保留；数组项剔除后仍为数组，
 * 契约形状不变。与保持率剥离（stripUnsupportedRetentionClaims）相互独立、可叠加。
 */
export function stripArithmeticMismatchItems(
  summary: SessionWrapupSummary,
): { summary: SessionWrapupSummary; removed: string[] } {
  const removed: string[] = [];
  const cleanArray = (items: string[]): string[] =>
    (Array.isArray(items) ? items : []).filter((item) => {
      const hit = typeof item === 'string' && findArithmeticMismatches(item).length > 0;
      if (hit) removed.push(item);
      return !hit;
    });
  const keyTakeaways = cleanArray(summary.keyTakeaways);
  const actionPlan = cleanArray(summary.actionPlan);
  const strengths = cleanArray(summary.evaluationHighlights?.strengths ?? []);
  const improvements = cleanArray(summary.evaluationHighlights?.improvements ?? []);
  if (removed.length === 0) return { summary, removed };
  return {
    summary: {
      ...summary,
      keyTakeaways,
      actionPlan,
      evaluationHighlights: { strengths, improvements },
    },
    removed,
  };
}

export function requireNumber(value: unknown, min: number, max: number): number | null {
  if (typeof value !== 'number' || Number.isNaN(value)) return null;
  if (value < min || value > max) return null;
  return value;
}

export function requireReasoning(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/**
 * 课后总结的固定常量（2026-12-07）：`summaryVersion` 与 `evaluation.metricMetadata`
 * 是 100% 确定性的结构标记，由后端注入，不再要求 LLM 每轮抄写。
 * - 提示词已撤掉这两个字段的输出要求；
 * - `normalizeSummaryConstants` 在 isSummary 校验前补齐，旧模型输出/存量数据仍兼容。
 */
export const WRAPUP_SUMMARY_VERSION = 'v2';

/**
 * 评估置信度的平台默认权重（2026-12-09 起模型不再输出该字段）。
 * 与 `prepareSessionScoreCommit` 对 `confidence === undefined` 的默认值同口径；
 * 低置信度会话的部分池化由此值驱动，零证据分支另有确定式 0.1 覆盖。
 */
export const WRAPUP_DEFAULT_EVALUATION_CONFIDENCE = 0.75;

export const WRAPUP_METRIC_METADATA = {
  sessionLss: {
    isDirectMeasurement: false,
    proxyBasis: '基于交互节奏与文本语义特征推断的学习压力，非生理测量',
  },
  sessionLf: {
    isDirectMeasurement: false,
    proxyBasis: '基于对话语义与投入变化的疲劳推断，非生理测量',
  },
  sessionKtl: {
    isDirectMeasurement: false,
    proxyBasis: '基于本节课产出证据的知识获得质量评估',
  },
} as const;

function nonEmptyText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function stringItems(value: unknown): string[] {
  return Array.isArray(value)
    ? value.map((item) => (typeof item === 'string' ? item.trim() : '')).filter(Boolean)
    : [];
}

function formatActionPlan(value: unknown): string {
  const items = stringItems(value);
  return items.map((item, index) => `${index + 1}. ${item}`).join('\n');
}

function formatEvaluationHighlights(value: unknown): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '';
  const record = value as Record<string, unknown>;
  const strengths = stringItems(record.strengths);
  const improvements = stringItems(record.improvements);
  return [
    strengths.length ? `亮点：${strengths.join('；')}` : '',
    improvements.length ? `改进：${improvements.join('；')}` : '',
  ].filter(Boolean).join('；');
}

export function formatKnowledgeSummary(value: unknown): string {
  if (!Array.isArray(value)) return '';
  const items = value.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object');
  const namesBy = (status: string) => items
    .filter((item) => item.status === status && typeof item.name === 'string' && item.name.trim())
    .map((item) => String(item.name).trim())
    .slice(0, 5);
  const mastered = namesBy('mastered');
  const learning = items
    .filter((item) => ['learning', 'review', 'pending'].includes(String(item.status)))
    .map((item) => (typeof item.name === 'string' ? item.name.trim() : ''))
    .filter(Boolean)
    .slice(0, 5);
  return [
    mastered.length ? `已掌握：${mastered.join('、')}` : '',
    learning.length ? `仍在学：${learning.join('、')}` : '',
  ].filter(Boolean).join('；') || (items.length === 0 ? '本节暂无可评估的知识点。' : '');
}

/**
 * 知识点口径对齐（2026-12-19 LLM-CLASS-02）：`wrapup.summary.knowledgeItems` 是模型自由产出，
 * 而评估页的「x/y 已学会」、`wrapup.progress`、后续课堂都以 `session.knowledgeState`（平台知识看板）
 * 为权威事实源。模型自报 mastered、平台仍 learning（如 88% 未达晋升阈值）时，同一屏会同时出现
 * 「0/1 已学会」与「已学会」，还会多出一个不在看板里的幽灵点（不进分母）。
 *
 * 单一事实源：条目顺序 / 状态 / 进度一律取平台看板；同名条目的模型证据原样保留（不丢真实性），
 * 看板里没有的模型独有点移出列表；`knowledgeSummary` 同步由对齐后的条目确定性重建。
 * 不修改入参；平台看板为空（零证据/旧数据）时原样返回，避免把空错误当成口径。
 */
export function alignKnowledgeSummaryToPlatformState(
  summary: SessionWrapupSummary,
  knowledgePoints: Array<{ name?: unknown; status?: unknown; progress?: unknown }> | null | undefined,
): { summary: SessionWrapupSummary; changed: boolean; corrected: string[]; dropped: string[] } {
  const points = (Array.isArray(knowledgePoints) ? knowledgePoints : [])
    .filter((point) => point && typeof point.name === 'string' && point.name.trim());
  if (
    !summary
    || !Array.isArray((summary as { knowledgeItems?: unknown }).knowledgeItems)
    || points.length === 0
  ) {
    return { summary, changed: false, corrected: [], dropped: [] };
  }
  const normalizeName = (value: unknown): string => String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  const modelItems = summary.knowledgeItems;
  const modelByKey = new Map<string, SessionWrapupSummary['knowledgeItems'][number]>();
  for (const item of modelItems) {
    const key = normalizeName(item?.name);
    if (key && !modelByKey.has(key)) modelByKey.set(key, item);
  }
  const platformKeys = new Set<string>();
  const corrected: string[] = [];
  const knowledgeItems = points.map((point) => {
    const name = String(point.name).trim();
    const key = normalizeName(name);
    platformKeys.add(key);
    const status = String(point.status || 'learning');
    const progress = Number.isFinite(Number(point.progress)) ? Number(point.progress) : 0;
    const modelItem = modelByKey.get(key);
    if (modelItem) {
      if (modelItem.status !== status || Number(modelItem.progress) !== progress) corrected.push(name);
      return { ...modelItem, name, status, progress };
    }
    // 平台看板有、模型摘要漏掉的点：补一条平台事实条目（证据不编造学员原话，只陈述看板记录）
    corrected.push(name);
    return { name, status, progress, evidence: `本节课堂已记录该知识点的学习进度（${progress}%）。` };
  });
  const dropped = modelItems
    .filter((item) => !platformKeys.has(normalizeName(item?.name)))
    .map((item) => String(item?.name ?? '').trim())
    .filter(Boolean);
  const knowledgeSummary = formatKnowledgeSummary(knowledgeItems);
  const next: SessionWrapupSummary = { ...summary, knowledgeItems, knowledgeSummary };
  const changed = corrected.length > 0 || dropped.length > 0 || knowledgeSummary !== summary.knowledgeSummary;
  return { summary: changed ? next : summary, changed, corrected, dropped };
}

/**
 * 给 summary 补齐后端固定常量与**兼容字段**（2026-12-07）：
 * - `summaryVersion`：固定 v2；
 * - `practiceAdvice` / `learningEvaluation` / `knowledgeSummary`：模型不再重复输出，
 *   由 `actionPlan` / `evaluationHighlights` / `knowledgeItems` 确定性合成，保证前端空态兜底、
 *   `isSummary` 结构与历史消费方全部不破。
 * 非对象原样返回，交给 isSummary 判非法。
 */
export function normalizeSummaryConstants(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  return {
    ...record,
    summaryVersion: WRAPUP_SUMMARY_VERSION,
    practiceAdvice: nonEmptyText(record.practiceAdvice) ?? formatActionPlan(record.actionPlan),
    learningEvaluation: nonEmptyText(record.learningEvaluation) ?? formatEvaluationHighlights(record.evaluationHighlights),
    knowledgeSummary: nonEmptyText(record.knowledgeSummary) ?? formatKnowledgeSummary(record.knowledgeItems),
  };
}

export function isSummary(value: unknown): value is SessionWrapupSummary {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  const evaluationHighlights = record.evaluationHighlights as Record<string, unknown> | undefined;
  const metricInterpretation = record.metricInterpretation as Record<string, unknown> | undefined;
  const knowledgeItems = record.knowledgeItems as Array<Record<string, unknown>> | undefined;
  return (
    typeof record.topicSummary === 'string' &&
    typeof record.knowledgeSummary === 'string' &&
    typeof record.practiceAdvice === 'string' &&
    typeof record.learningEvaluation === 'string' &&
    Array.isArray(knowledgeItems) &&
    knowledgeItems.every((item) => typeof item?.name === 'string' && typeof item?.status === 'string' && typeof item?.progress === 'number' && typeof item?.evidence === 'string') &&
    Array.isArray(record.keyTakeaways) &&
    (record.keyTakeaways as unknown[]).every((item) => typeof item === 'string') &&
    Array.isArray(record.actionPlan) &&
    (record.actionPlan as unknown[]).every((item) => typeof item === 'string') &&
    typeof evaluationHighlights === 'object' &&
    Array.isArray(evaluationHighlights?.strengths) &&
    Array.isArray(evaluationHighlights?.improvements) &&
    (evaluationHighlights?.strengths as unknown[]).every((item) => typeof item === 'string') &&
    (evaluationHighlights?.improvements as unknown[]).every((item) => typeof item === 'string') &&
    typeof metricInterpretation === 'object' &&
    typeof metricInterpretation?.session === 'string' &&
    typeof metricInterpretation?.longTerm === 'string' &&
    typeof record.summaryVersion === 'string'
  );
}

/**
 * 解析单个评估指标。为兼容历史数据与新旧输出，支持三种形态：
 * - 档位对象：{ "tier": "low|mid|high", "evidence": "…" }（2026-09-22 起的主形态）
 * - 档位字符串："low" | "mid" | "high"
 * - legacy 数值：0-10
 * 未能识别返回 undefined。档位→数值映射统一走 session-evaluation-scale（唯一来源）。
 */
export function readEvaluationMetric(
  value: unknown,
): { value: number; tier?: SessionEvaluationTier; evidence?: string } | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    if (isSessionEvaluationTier(record.tier)) {
      return {
        value: sessionEvaluationTierToValue(record.tier),
        tier: record.tier,
        evidence: typeof record.evidence === 'string' && record.evidence.trim()
          ? record.evidence.trim()
          : undefined,
      };
    }
    const numeric = requireNumber(record.tier, 0, 10);
    if (numeric !== null) return { value: numeric };
    return undefined;
  }
  if (isSessionEvaluationTier(value)) {
    return { value: sessionEvaluationTierToValue(value), tier: value };
  }
  const numeric = requireNumber(value, 0, 10);
  return numeric !== null ? { value: numeric } : undefined;
}

export function extractEvaluation(value: unknown): SessionWrapupEvaluation | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;

  const sessionLss = readEvaluationMetric(record.sessionLss);
  const sessionKtl = readEvaluationMetric(record.sessionKtl);
  const sessionLf = readEvaluationMetric(record.sessionLf);
  // 2026-12-09：confidence 退出模型输出（模型自评恒落在 0.7-0.9，见 ReplanAdvisoryService
  // 的 41 节实测），缺失时取平台默认权重 0.75——与 prepareSessionScoreCommit 对
  // `confidence === undefined` 的默认值同口径。零证据会话仍由确定式兜底覆盖为 0.1，
  // 不依赖这里。
  const confidence = requireNumber(record.confidence, 0, 1) ?? WRAPUP_DEFAULT_EVALUATION_CONFIDENCE;
  const reasoning = requireReasoning(record.reasoning);

  if (
    !sessionLss ||
    !sessionKtl ||
    !sessionLf ||
    reasoning === null
  ) {
    return null;
  }

  const metricTiers = {
    ...(sessionKtl.tier ? { sessionKtl: sessionKtl.tier } : {}),
    ...(sessionLss.tier ? { sessionLss: sessionLss.tier } : {}),
    ...(sessionLf.tier ? { sessionLf: sessionLf.tier } : {}),
  };
  const metricEvidence = {
    ...(sessionKtl.evidence ? { sessionKtl: sessionKtl.evidence } : {}),
    ...(sessionLss.evidence ? { sessionLss: sessionLss.evidence } : {}),
    ...(sessionLf.evidence ? { sessionLf: sessionLf.evidence } : {}),
  };

  return {
    sessionLss: sessionLss.value,
    sessionKtl: sessionKtl.value,
    sessionLf: sessionLf.value,
    confidence,
    reasoning,
    // 效度元数据由后端固定注入：LLM 不再输出、但落库结构保持完整。
    metricMetadata: WRAPUP_METRIC_METADATA,
    ...(Object.keys(metricTiers).length > 0 ? { metricTiers } : {}),
    ...(Object.keys(metricEvidence).length > 0 ? { metricEvidence } : {}),
  };
}

/**
 * 零证据分支（确定式）：输入缺少会话消息（<2 条）、知识看板为空或回合数 < 1
 * 时视为"会话未产生可评估内容"。与 prompts/core/teaching-wrapup.yaml 规则一致，
 * 三项固定取 3、confidence 0.1 —— 由代码保证，不依赖 LLM 是否遵守提示词。
 */
export function isZeroEvidenceSessionInput(input: SessionWrapupInput): boolean {
  const messageCount = Array.isArray(input.messages) ? input.messages.length : 0;
  if (messageCount < 2) return true;
  const knowledgeCount = Array.isArray(input.knowledgePoints) ? input.knowledgePoints.length : 0;
  if (knowledgeCount === 0) return true;
  const turnCount = input.sessionEvidence?.turnCount ?? 0;
  return turnCount < 1;
}

/**
 * The primary prompt promises both blocks. Validate that raw contract before
 * normalization so malformed model output gets one corrective retry instead
 * of silently bypassing the model result and falling back immediately.
 *
 * P1-11 追加确定性校验：输入无 reviewHints 时，summary 不得出现
 * 「保持率/记得几成 + 数值」话术（编造量化记忆状态）→ 触发 corrective retry。
 * `input` 省略时跳过该检查（保持既有单参调用点/历史测试行为不变）。
 */
