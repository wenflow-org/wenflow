/**
 * 课堂防泄题统一守卫（Phase 1 · 输入物理隔离 + 确定性出口硬闸，2026-12-26）。
 *
 * 设计原则：
 * 1. 输入侧「未揭晓问题域（withheldContext）」只告诉白板「正在问什么 / 哪些 KC 尚未过关」，
 *    绝不把正确答案键原文写进白板提示词（避免粉红大象效应反向泄题）；
 * 2. 出口侧确定性硬闸同时覆盖 typed `knowledgeCanvas`（title + nodes[].label）与 legacy `html`：
 *    - 命中未揭晓检查点答案键（复用 board-answer-leak.collectAnswerFragments）→ 拦截；
 *    - 存在未答问题/待答检查点时，标题或节点标签出现显式剧透判词 → 拦截；
 *    - 首次拦截带违规标签清单定向重画一次，仍违规则 fail-safe 退回 keep（绝不展示泄题白板）。
 */
import { collectAnswerFragments, type BoardAnswerSource } from './board-answer-leak';
import { normalizeForKeywordMatch } from './checkpoint-shared';
import type { BoardState } from './board-state';

export interface BoardWithheldContext {
  /** 老师本轮末尾正在追问、学生尚未作答的开放问题 */
  openQuestion?: string;
  /** 本课是否存在未答完的检查点或正在等待学生作答 */
  awaitingCheckpoint: boolean;
  /** 本课契约里尚未取得独立通过证据的核心 KC 名 */
  unverifiedKcs: string[];
  /** 给白板绘图员的明确防泄指令（不含任何答案键原文） */
  instruction: string;
}

export interface BoardSpoilerIssue {
  code: 'CHECKPOINT_ANSWER_KEY_LEAK' | 'BOARD_SPOILER_CONCLUSION';
  location: string;
  text: string;
  matched: string;
}

const MAX_OPEN_QUESTION_CHARS = 160;
const MIN_CONTAINS_FRAGMENT = 4;

/** 节点/标题里的显式剧透判词（精度优先：只拦明确宣告答案/结论的措辞，不误杀中性现象标签） */
const EXPLICIT_SPOILER_LABEL_RE =
  /(?:正确答案|答案是|答案[:：]|应该?选|应当?选|必须选|所以选|故应?选|结论是|原因[:：]|错在[:：]|错误在于|正确改写|标准答案)/;

/**
 * 从教师本轮正文抽取末尾正在追问的开放问句（用于告知白板「这题还没答，别剧透」）。
 * 取最后一个含 `?` / `？` 的独立句；忽略极短反问语气词（<6 字）。
 */
export function extractTrailingOpenQuestion(teacherReply: unknown): string | null {
  const text = String(teacherReply ?? '').trim();
  if (!text) return null;
  const sentences = text
    .split(/(?<=[。！!？?\n])/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (let i = sentences.length - 1; i >= 0; i -= 1) {
    const candidate = sentences[i];
    if (/[？?]\s*$/.test(candidate) && candidate.length >= 6) {
      return candidate.length > MAX_OPEN_QUESTION_CHARS
        ? `${candidate.slice(0, MAX_OPEN_QUESTION_CHARS)}…`
        : candidate;
    }
  }
  return null;
}

/**
 * 组装喂给白板设计器的「未揭晓问题域」（不含任何答案键原文，避免粉红大象效应）。
 * 没有任何未答问题/待答检查点/未过关 KC 时返回 null（零额外 payload 开销）。
 */
export function buildBoardWithheldContext(params: {
  teacherReply?: string | null;
  awaitingCheckpoint?: boolean;
  pendingCheckpointQuestion?: string | null;
  unverifiedKcs?: string[];
}): BoardWithheldContext | null {
  const openQuestion = extractTrailingOpenQuestion(params.teacherReply)
    || (typeof params.pendingCheckpointQuestion === 'string' && params.pendingCheckpointQuestion.trim()
      ? params.pendingCheckpointQuestion.trim().slice(0, MAX_OPEN_QUESTION_CHARS)
      : undefined);
  const awaitingCheckpoint = params.awaitingCheckpoint === true;
  const unverifiedKcs = Array.from(
    new Set(
      (Array.isArray(params.unverifiedKcs) ? params.unverifiedKcs : [])
        .map((k) => String(k ?? '').trim())
        .filter(Boolean),
    ),
  ).slice(0, 6);

  if (!openQuestion && !awaitingCheckpoint && unverifiedKcs.length === 0) {
    return null;
  }

  return {
    ...(openQuestion ? { openQuestion } : {}),
    awaitingCheckpoint,
    unverifiedKcs,
    instruction:
      '上述问题与待验证知识点尚未由学生独立作答揭晓。白板只摆题目现象、材料条目与中性对比骨架，'
      + '严禁在标题或节点标签中直接写出待答问题的成因、判定结论或答案。',
  };
}

/** 从 legacy HTML 中剥离 style/script 与标签，抽取学生可见文本片段。 */
function extractVisibleHtmlTexts(html: string): string[] {
  const cleaned = String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, '\n')
    .replace(/<script[\s\S]*?<\/script>/gi, '\n')
    .replace(/<[^>]+>/g, '\n')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
  return cleaned
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length >= 2)
    .slice(0, 120);
}

interface AuditableTextEntry {
  location: string;
  text: string;
  /** 是否为短标签/标题（可跑显式剧透判词检查） */
  isLabelOrTitle: boolean;
}

function collectVisualCanvasAuditableTexts(spec: Record<string, unknown>): AuditableTextEntry[] {
  const entries: AuditableTextEntry[] = [];
  if (typeof spec.title === 'string' && spec.title.trim()) {
    entries.push({ location: 'spec.title', text: spec.title.trim(), isLabelOrTitle: true });
  }
  const kc = spec.knowledgeCanvas;
  if (kc && typeof kc === 'object' && !Array.isArray(kc)) {
    const kcRec = kc as Record<string, unknown>;
    if (typeof kcRec.title === 'string' && kcRec.title.trim()) {
      entries.push({ location: 'knowledgeCanvas.title', text: kcRec.title.trim(), isLabelOrTitle: true });
    }
    const nodes = Array.isArray(kcRec.nodes) ? kcRec.nodes : [];
    nodes.forEach((node, idx) => {
      if (!node || typeof node !== 'object') return;
      const rec = node as Record<string, unknown>;
      if (typeof rec.label === 'string' && rec.label.trim()) {
        entries.push({
          location: `knowledgeCanvas.nodes[${idx}](${String(rec.id ?? idx)})`,
          text: rec.label.trim(),
          isLabelOrTitle: true,
        });
      }
    });
  } else if (typeof spec.html === 'string' && spec.html.trim()) {
    extractVisibleHtmlTexts(spec.html).forEach((line, idx) => {
      entries.push({
        location: `html.text[${idx}]`,
        text: line,
        isLabelOrTitle: line.length <= 40,
      });
    });
  }
  return entries;
}

function matchesAnswerFragment(text: string, fragment: string): boolean {
  const leaf = normalizeForKeywordMatch(text);
  if (!leaf || !fragment) return false;
  if (leaf === fragment) return true;
  if (fragment.length >= MIN_CONTAINS_FRAGMENT && leaf.includes(fragment)) return true;
  return false;
}

/**
 * 落板前确定性防泄题审计（同时覆盖 typed knowledgeCanvas 与 legacy visual-canvas）。
 * 返回空数组 = 通过；非空 = 命中泄题或显式剧透，调用方应触发定向重画或 fail-safe keep。
 */
export function auditVisualCanvasAgainstLeaks(params: {
  figure: { kind?: unknown; spec?: unknown } | null | undefined;
  withheldContext?: BoardWithheldContext | null;
  answerSource?: BoardAnswerSource | null;
}): BoardSpoilerIssue[] {
  const spec = params.figure?.spec;
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return [];
  const entries = collectVisualCanvasAuditableTexts(spec as Record<string, unknown>);
  if (entries.length === 0) return [];

  const issues: BoardSpoilerIssue[] = [];
  const answerFragments = collectAnswerFragments(params.answerSource);
  const checkExplicitSpoilers = Boolean(
    params.withheldContext?.openQuestion
    || params.withheldContext?.awaitingCheckpoint
    || answerFragments.length > 0,
  );

  for (const entry of entries) {
    if (answerFragments.length > 0) {
      const hitFragment = answerFragments.find((frag) => matchesAnswerFragment(entry.text, frag));
      if (hitFragment) {
        issues.push({
          code: 'CHECKPOINT_ANSWER_KEY_LEAK',
          location: entry.location,
          text: entry.text.slice(0, 60),
          matched: hitFragment,
        });
        continue;
      }
    }
    if (checkExplicitSpoilers && entry.isLabelOrTitle) {
      const spoilerMatch = entry.text.match(EXPLICIT_SPOILER_LABEL_RE);
      if (spoilerMatch) {
        issues.push({
          code: 'BOARD_SPOILER_CONCLUSION',
          location: entry.location,
          text: entry.text.slice(0, 60),
          matched: spoilerMatch[0],
        });
      }
    }
  }
  return issues;
}

/**
 * 采集常驻白板（含 visual-canvas typed knowledgeCanvas 与 legacy html/visualSummary）
 * 上的学生可见文本，供布题轮 `isCheckpointAnswerAlreadyGiven` 复述/暴露核对使用。
 */
export function collectPersistentBoardVisibleText(board: BoardState | unknown): string {
  const fig = (board as BoardState | null | undefined)?.figure;
  if (!fig) return '';
  const spec = (fig.maskedSpec ?? fig.fullSpec) as Record<string, unknown> | undefined;
  if (!spec || typeof spec !== 'object') return '';
  const parts: string[] = [];
  const entries = collectVisualCanvasAuditableTexts(spec);
  for (const entry of entries) parts.push(entry.text);
  if (typeof spec.visualSummary === 'string' && spec.visualSummary.trim()) {
    parts.push(spec.visualSummary.trim());
  }
  return parts.join('\n');
}

// ==================== Phase 2：流式控流 + 开场图防剧透 + 防泄题（同构/题干自泄） ====================

/**
 * 判断本轮是否为「高泄答案风险回合」：
 * - 判错重答轮且未共享答案键（checkpointVerdict / exitTicketVerdict）：必须先过防泄答案守卫再发给学生；
 * - 同轮出题轮（emitCheckpoint === true）：防止流式先透出答案后再落检查点卡片。
 * 常规讲解/对话轮返回 false，保持实时 token 级流式体验零回退。
 */
export function shouldDeferTeachingReplyStream(input: {
  controls?: {
    emitCheckpoint?: boolean;
    checkpointVerdict?: { passed?: boolean; correctAnswer?: string | null } | null;
    exitTicketVerdict?: { passed?: boolean; correctAnswer?: string | null } | null;
  } | null;
} | null | undefined): boolean {
  const c = input?.controls;
  if (!c) return false;
  if (c.checkpointVerdict && c.checkpointVerdict.passed === false && !c.checkpointVerdict.correctAnswer) {
    return true;
  }
  if (c.exitTicketVerdict && c.exitTicketVerdict.passed === false && !c.exitTicketVerdict.correctAnswer) {
    return true;
  }
  if (c.emitCheckpoint === true) {
    return true;
  }
  return false;
}

const OPENING_FIGURE_SPOILER_RE =
  /(?:正确答案|标准答案|答案是|结论是|原因[:：]|错在[:：]|错误在于|所以(?:应|该)?选|应该?选|接不下去的是|断掉的是|正确选项)/;

/**
 * 开场可视化抓手防剧透清洗（Phase 2）：
 * 保留合法材料原话图，只清洗 note/caption/title 里的显式结论/剧透语；不修改入参。
 */
export function sanitizeOpeningFigureAgainstSpoilers<
  T extends { caption?: string | null; spec?: Record<string, unknown> },
>(
  figure: T,
  options: { openingMode?: string | null } = {},
): { figure: T; sanitized: string[] } {
  if (!figure || typeof figure !== 'object') return { figure, sanitized: [] };
  const sanitized: string[] = [];
  let nextCaption = figure.caption;
  if (typeof nextCaption === 'string' && OPENING_FIGURE_SPOILER_RE.test(nextCaption)) {
    sanitized.push(`caption:${nextCaption.slice(0, 40)}`);
    nextCaption = null;
  }
  const rawSpec = figure.spec && typeof figure.spec === 'object' ? figure.spec : null;
  if (!rawSpec) {
    return sanitized.length
      ? { figure: { ...figure, caption: nextCaption }, sanitized }
      : { figure, sanitized };
  }
  const nextSpec: Record<string, unknown> = { ...rawSpec };
  if (typeof nextSpec.note === 'string' && OPENING_FIGURE_SPOILER_RE.test(nextSpec.note)) {
    sanitized.push(`spec.note:${nextSpec.note.slice(0, 40)}`);
    nextSpec.note = '只摆材料原话，结论留给你判断。';
  }
  if (
    typeof nextSpec.title === 'string'
    && (OPENING_FIGURE_SPOILER_RE.test(nextSpec.title)
      || (options.openingMode === 'predict' && /(?:为什么错|错因|正解)/.test(nextSpec.title)))
  ) {
    sanitized.push(`spec.title:${nextSpec.title.slice(0, 40)}`);
    nextSpec.title = '材料对比速览';
  }
  if (sanitized.length === 0) return { figure, sanitized };
  return {
    figure: { ...figure, caption: nextCaption, spec: nextSpec },
    sanitized,
  };
}

function charBigrams(text: string): Map<string, number> {
  const map = new Map<string, number>();
  for (let i = 0; i < text.length - 1; i += 1) {
    const bg = text.slice(i, i + 2);
    map.set(bg, (map.get(bg) || 0) + 1);
  }
  return map;
}

function bigramDiceSimilarity(a: string, b: string): number {
  if (a.length < 2 || b.length < 2) return 0;
  const mapA = charBigrams(a);
  const mapB = charBigrams(b);
  let intersection = 0;
  for (const [bg, cntA] of mapA.entries()) {
    const cntB = mapB.get(bg) || 0;
    if (cntB > 0) intersection += Math.min(cntA, cntB);
  }
  return (2 * intersection) / ((a.length - 1) + (b.length - 1));
}

export interface ExitTicketItemLeakResult {
  leaked: boolean;
  kind: 'isomorphic-question' | 'stem-self-leak' | null;
  similarity?: number;
  matchedQuestion?: string;
  detail?: string;
}

const STEM_ANSWER_SELF_LEAK_RE =
  /(?:正确答案(?:是|为)?|答案(?:是|为)?|正确选项(?:是|为)?)\s*[:：]?\s*(?:选项\s*)?[A-D](?![A-Za-z])/;

/**
 * 防「泄题（考题复用/同构）」与题干自泄检测（Phase 2 · 终检题 / 独立迁移题出口闸）：
 * 1) 题干或 hint 中直接写出「正确答案是 A/B/C/D」→ stem-self-leak；
 * 2) 题干与 avoidQuestions 中任一课内原题高度重合（归一化包含或字符二元组 Dice ≥ 0.62）→ isomorphic-question。
 */
export function auditExitTicketItemLeak(params: {
  question: string;
  hint?: string | null;
  avoidQuestions?: readonly string[];
}): ExitTicketItemLeakResult {
  const rawQuestion = String(params.question ?? '').trim();
  const rawHint = String(params.hint ?? '').trim();
  if (STEM_ANSWER_SELF_LEAK_RE.test(rawQuestion) || STEM_ANSWER_SELF_LEAK_RE.test(rawHint)) {
    return {
      leaked: true,
      kind: 'stem-self-leak',
      detail: '题干或提示直接暴露了正确选项字母',
    };
  }

  const normQ = normalizeForKeywordMatch(rawQuestion);
  if (normQ.length < 12) return { leaked: false, kind: null };

  const avoids = Array.isArray(params.avoidQuestions) ? params.avoidQuestions : [];
  for (const rawAvoid of avoids) {
    const normAvoid = normalizeForKeywordMatch(rawAvoid);
    if (normAvoid.length < 12) continue;
    const shorter = Math.min(normQ.length, normAvoid.length);
    if (shorter >= 18 && (normQ.includes(normAvoid) || normAvoid.includes(normQ))) {
      return {
        leaked: true,
        kind: 'isomorphic-question',
        similarity: 1,
        matchedQuestion: String(rawAvoid).slice(0, 120),
        detail: '终检题干直接复用了课内已出题面',
      };
    }
    const sim = bigramDiceSimilarity(normQ, normAvoid);
    if (sim >= 0.62) {
      return {
        leaked: true,
        kind: 'isomorphic-question',
        similarity: Number(sim.toFixed(3)),
        matchedQuestion: String(rawAvoid).slice(0, 120),
        detail: `终检题干与课内原题相似度过高（Dice=${sim.toFixed(2)}）`,
      };
    }
  }
  return { leaked: false, kind: null };
}

