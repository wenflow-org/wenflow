/**
 * 当堂会话的「已讲 / 已漏」上下文（2026-12-22）。
 *
 * 模型其实已经拿到本会话完整 messages（真实 history），但在长 prompt 里会忽略「刚讲过什么」，
 * 把同一段定义/例子再讲一遍。这里从**本会话** assistant 历史确定性派生一个显式卡片：
 *  - recentTeaching：最近 3 轮教师讲了哪个 KC、原文摘录、是否已出现段级重复（repeatPressure）；
 *  - materialCoverage：本课清单材料逐项是否在教师回复里出现过（漏项提醒）。
 * 不使用跨会话记忆、不写死任何具体案例词。
 */
import type { MaterialCoverageContext, RecentTeachingContext, RecentTeachingTurn } from '../../skills/teaching-turn/types';
import { assessRecentRepetition, recentMainAssistantReplies } from './teaching-repetition-guard';

interface HistoryMessageLike {
  role?: string | null;
  content?: unknown;
  peer?: unknown;
  knowledgePoint?: unknown;
  strategies?: unknown;
}

function assistantHistory(messages: ReadonlyArray<HistoryMessageLike> | null | undefined): HistoryMessageLike[] {
  return (Array.isArray(messages) ? messages : []).filter((m) => m?.role === 'assistant' && m.peer !== true);
}

/** 最近三轮教师回复 + 本轮重复压力（全部来自当堂会话）。 */
export function buildRecentTeachingContext(
  messages: ReadonlyArray<HistoryMessageLike> | null | undefined,
  options: { gapKcs?: string[]; maxTurns?: number } = {},
): RecentTeachingContext | null {
  const all = assistantHistory(messages);
  if (all.length === 0) return null;
  const maxTurns = Math.max(1, options.maxTurns ?? 3);
  const recent = all.slice(-maxTurns);
  const replies = recentMainAssistantReplies(messages, Math.max(maxTurns, 6));
  const currentReply = replies[replies.length - 1] ?? '';
  const previousReplies = replies.slice(0, -1);
  const blockAssessment = assessRecentRepetition(previousReplies, currentReply);
  const recentKps = recent
    .map((m) => (typeof m.knowledgePoint === 'string' && m.knowledgePoint.trim() ? m.knowledgePoint.trim() : null))
    .filter((k): k is string => !!k);
  const lastKc = recentKps[recentKps.length - 1] ?? null;
  const prevKc = recentKps[recentKps.length - 2] ?? null;
  const gapSet = new Set((options.gapKcs ?? []).map((x) => String(x || '').trim()).filter(Boolean));
  const sameKcGap = !!lastKc && lastKc === prevKc && gapSet.has(lastKc);
  const repeatPressure = blockAssessment.repeated || sameKcGap;
  // 正常轮历史原文已紧贴在真 messages 中，动态尾部仅留紧凑摘要（72 字）；触发重复压力时放宽至 160 字并附完整去重指令。
  const excerptLimit = repeatPressure ? 160 : 72;
  const recentTurns: RecentTeachingTurn[] = recent.map((m, idx) => ({
    turn: all.length - recent.length + idx + 1,
    knowledgePoint: typeof m.knowledgePoint === 'string' && m.knowledgePoint.trim() ? m.knowledgePoint.trim() : null,
    excerpt: String(m.content ?? '').replace(/\s+/g, ' ').trim().slice(0, excerptLimit),
  }));
  const windowStartTurn = Math.max(1, all.length - replies.length + 1);
  const repeatedBlocks = blockAssessment.hits.slice(0, 3).map((hit) => ({
    matchedTurn: windowStartTurn + Math.max(0, hit.previousIndex),
    excerpt: hit.block.slice(0, 80),
    similarity: Number(hit.similarity.toFixed(2)),
  }));
  const repeatedFocusKc = sameKcGap ? lastKc : null;
  const directive = repeatPressure
    ? `【去重换法】最近教师回复已出现整段重复${sameKcGap ? `（同一知识点「${lastKc}」连续两轮未通过，仍是缺口）` : ''}。`
      + `本轮禁止再整段复述已讲过的定义、结论和例子；只保留一句承接，必须换一个新情境/新反例/新问法，或改成让学生独立判断、对照、产出。`
      + (repeatedBlocks.length ? `上轮重复段：${repeatedBlocks.map((b) => `「${b.excerpt}」`).join('；')}。` : '')
      + '同一段“定义+例子+纠错”不得改几个词再讲一遍。'
    : null;
  return { recentTurns, repeatPressure, repeatedFocusKc, repeatedBlocks, directive };
}

/** 从 taskMaterial 抽「材料条目」：编号清单或「标签：说明」清单（≥3 项）。 */
export function extractMaterialChecklistItems(material: string): string[] {
  const lines = String(material || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const numbered = lines.map((line) => line.match(/^\d{1,2}\s*[.、)]\s+(.+)$/)?.[1]?.trim() ?? '').filter(Boolean);
  if (numbered.length >= 3) return numbered.map((item) => item.slice(0, 16));
  const labels = lines.map((line) => line.match(/^([^\s：:]{1,16})\s*[:：]\s*\S/)?.[1]?.trim() ?? '')
    .filter((label) => label && !/^(示例|材料|注|说明|备注)$/.test(label));
  if (labels.length >= 3) return labels;
  return [];
}

/** 本课清单材料逐项覆盖：只统计「教师回复」中出现过的项（板书/材料卡不算教师点名）。 */
export function buildMaterialCoverage(
  material: string | null | undefined,
  messages: ReadonlyArray<HistoryMessageLike> | null | undefined,
): MaterialCoverageContext | null {
  const items = extractMaterialChecklistItems(String(material || ''));
  if (items.length < 3) return null;
  const teacherText = assistantHistory(messages).map((m) => String(m.content ?? '')).join('\n').toLowerCase();
  const covered: string[] = [];
  const missing: string[] = [];
  for (const item of items) {
    const token = item.slice(0, 12).toLowerCase();
    if (token && teacherText.includes(token)) covered.push(item);
    else missing.push(item);
  }
  const directive = missing.length > 0
    ? `【材料覆盖】本课材料共 ${items.length} 项，以下尚未在教师回复中出现：${missing.join('、')}。收束前必须逐项覆盖（可各用一两句，已讲过的不要复述）；学生指出漏项时先承认再补，不要声称「没漏」。`
    : null;
  return { total: items.length, covered, missing, directive };
}
