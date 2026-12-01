/**
 * 学生可见图面的答案泄漏硬闸（2026-12-01）。
 *
 * 为什么单独成文件：白板（BoardState）与随堂补充图（assistantMessage.figures / visualIntent）
 * 是两条产物链，但学生看到的是同一块屏幕。此前 `isCheckpointAnswerAlreadyGiven` 只做
 * 「布题轮板面是否已出现答案键」的检测，检测到也只打遥测、不遮蔽；本模块把检测升级为
 * **下发前确定性遮蔽**，并同时覆盖两条链。
 *
 * 纪律：
 * - 只认结构化答案源（correctOptionIds 对应选项文本 + expectedKeywords），不从自由文本猜答案；
 * - 只做确定性匹配，不调模型，不增加课堂延迟；
 * - 短答案（如「前提/结论」）只认整叶相等，避免把普通标签误挖；
 * - 未揭晓时额外撤掉结论字段（takeaway/delta/note）；揭晓后原样放行。
 */
import { normalizeForKeywordMatch } from './checkpoint-shared';
import { gateVerdict, recordGateTelemetry } from '../gates';

export interface BoardAnswerSource {
  options?: Array<{ id?: string; text?: string }>;
  correctOptionIds?: string[];
  expectedKeywords?: string[];
}

export type BoardLeakKind = 'answer-key' | 'conclusion';

export interface BoardLeak {
  path: string;
  text: string;
  fragment: string;
  kind: BoardLeakKind;
}

export interface ProtectOptions {
  /** 未揭晓 = true（默认）；揭晓后传 false，答案与结论都保留。 */
  beforeReveal?: boolean;
}

const MIN_FRAGMENT_CHARS = 2;
const MIN_CONTAINS_CHARS = 4;
const CONCLUSION_KEYS = new Set(['takeaway', 'delta', 'note']);

/** 从检查点答案键收集归一化片段；没有答案键返回空数组。 */
export function collectAnswerFragments(source: BoardAnswerSource | null | undefined): string[] {
  if (!source) return [];
  const correctIds = new Set(
    (Array.isArray(source.correctOptionIds) ? source.correctOptionIds : []).map((id) => String(id)),
  );
  const out: string[] = [];
  for (const option of Array.isArray(source.options) ? source.options : []) {
    if (!correctIds.has(String(option?.id))) continue;
    const normalized = normalizeForKeywordMatch(option?.text);
    if (normalized.length >= MIN_FRAGMENT_CHARS) out.push(normalized);
  }
  for (const keyword of Array.isArray(source.expectedKeywords) ? source.expectedKeywords : []) {
    const normalized = normalizeForKeywordMatch(keyword);
    if (normalized.length >= MIN_FRAGMENT_CHARS) out.push(normalized);
  }
  return Array.from(new Set(out)).sort((left, right) => right.length - left.length);
}

function matchesAnswer(text: string, fragment: string): boolean {
  const leaf = normalizeForKeywordMatch(text);
  if (!leaf || !fragment) return false;
  if (leaf === fragment) return true;
  // 长片段才做包含匹配：短词（前提/结论）只认整叶，避免把普通标签全挖掉。
  if (fragment.length >= MIN_CONTAINS_CHARS && leaf.includes(fragment)) return true;
  return false;
}

interface WalkHit {
  path: string;
  text: string;
}

function walkStrings(value: unknown, path: string, out: WalkHit[], depth = 0): void {
  if (depth > 8 || out.length > 400) return;
  if (typeof value === 'string') {
    out.push({ path, text: value });
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => walkStrings(item, `${path}[${index}]`, out, depth + 1));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      walkStrings(child, path ? `${path}.${key}` : key, out, depth + 1);
    }
  }
}

/** 找出 spec 里命中答案键的叶子；返回路径供遮蔽，不修改入参。 */
export function findAnswerLeaks(
  value: unknown,
  fragments: readonly string[],
): BoardLeak[] {
  if (!fragments.length) return [];
  const hits: WalkHit[] = [];
  walkStrings(value, '', hits);
  const leaks: BoardLeak[] = [];
  for (const hit of hits) {
    const fragment = fragments.find((item) => matchesAnswer(hit.text, item));
    if (fragment) leaks.push({ ...hit, fragment, kind: 'answer-key' });
  }
  return leaks;
}

function rebuildWithoutLeaks(
  value: unknown,
  leaksByPath: ReadonlyMap<string, BoardLeak>,
  path = '',
): unknown {
  if (typeof value === 'string') {
    return leaksByPath.has(path) ? '?' : value;
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => rebuildWithoutLeaks(item, leaksByPath, `${path}[${index}]`));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      out[key] = rebuildWithoutLeaks(child, leaksByPath, path ? `${path}.${key}` : key);
    }
    return out;
  }
  return value;
}

function stripConclusionFields(spec: Record<string, unknown>): Record<string, unknown> {
  const out = { ...spec };
  for (const key of CONCLUSION_KEYS) delete out[key];
  return out;
}

export interface ProtectedFigure<T extends { spec?: unknown }> {
  figure: T;
  masked: BoardLeak[];
}

/** 随堂图/一次性配图的下发前遮蔽；不改变入参。 */
export function protectFigureAgainstAnswers<T extends { spec?: unknown }>(
  figure: T,
  source: BoardAnswerSource | null | undefined,
  options: ProtectOptions = {},
): ProtectedFigure<T> {
  const beforeReveal = options.beforeReveal !== false;
  if (!beforeReveal || !figure?.spec || typeof figure.spec !== 'object') {
    return { figure, masked: [] };
  }
  const baseSpec = stripConclusionFields(figure.spec as Record<string, unknown>);
  const fragments = collectAnswerFragments(source);
  const leaks = fragments.length ? findAnswerLeaks(baseSpec, fragments) : [];
  if (!leaks.length) {
    return {
      figure: { ...figure, spec: baseSpec },
      masked: [],
    };
  }
  const leaksByPath = new Map(leaks.map((leak) => [leak.path, leak]));
  const spec = rebuildWithoutLeaks(baseSpec, leaksByPath) as Record<string, unknown>;
  return {
    figure: { ...figure, spec: stripConclusionFields(spec) },
    masked: leaks,
  };
}

/** 白板学生可见面的下发前遮蔽；只改 maskedSpec，不动 fullSpec。 */
export function protectBoardAgainstAnswers<
  T extends { figure?: { maskedSpec?: Record<string, unknown>; hiddenTakeaway?: string | null } | null },
>(
  board: T,
  source: BoardAnswerSource | null | undefined,
  options: ProtectOptions = {},
): { board: T; masked: BoardLeak[] } {
  const figure = board?.figure;
  if (!figure || !figure.maskedSpec || typeof figure.maskedSpec !== 'object') {
    return { board, masked: [] };
  }
  const beforeReveal = options.beforeReveal !== false;
  if (!beforeReveal) return { board, masked: [] };
  let spec = stripConclusionFields(figure.maskedSpec);
  const fragments = collectAnswerFragments(source);
  const leaks = fragments.length ? findAnswerLeaks(spec, fragments) : [];
  if (leaks.length) {
    const leaksByPath = new Map(leaks.map((leak) => [leak.path, leak]));
    spec = rebuildWithoutLeaks(spec, leaksByPath) as Record<string, unknown>;
  }
  return {
    board: {
      ...board,
      figure: {
        ...figure,
        maskedSpec: spec,
        hiddenTakeaway: null,
      },
    },
    masked: leaks,
  };
}

export interface TurnFigureGuardInput<TBoard, TFigure extends { spec?: unknown }> {
  board: TBoard | null;
  figures?: TFigure[];
  answerSource: BoardAnswerSource | null;
  revealAnswers?: boolean;
}

/**
 * 引擎单回合出口：白板 + 随堂图一次过闸。
 * 放在本文件是为了让 teaching-turn-engine 不再增长（超大文件棘轮）；返回值直接可回写。
 */
export function applyTurnFigureAnswerGate<
  TBoard extends { figure?: { maskedSpec?: Record<string, unknown>; hiddenTakeaway?: string | null } | null },
  TFigure extends { spec?: unknown },
>(input: TurnFigureGuardInput<TBoard, TFigure>): {
  board: TBoard | null;
  figures?: TFigure[];
  maskedLeaves: number;
} {
  if (!input.answerSource || input.revealAnswers) {
    return { board: input.board, figures: input.figures, maskedLeaves: 0 };
  }
  let maskedLeaves = 0;
  const figures = input.figures?.map((figure) => {
    const guarded = protectFigureAgainstAnswers(figure, input.answerSource, { beforeReveal: true });
    maskedLeaves += guarded.masked.length;
    return guarded.figure;
  });
  let board = input.board;
  if (board) {
    const guarded = protectBoardAgainstAnswers(board, input.answerSource, { beforeReveal: true });
    board = guarded.board;
    maskedLeaves += guarded.masked.length;
  }
  if (maskedLeaves > 0) {
    recordGateTelemetry(gateVerdict({
      gate: 'board-spoiler',
      action: 'mask',
      confidence: 1,
      reason: '学生可见图面命中检查点答案键，已挖空后下发',
      evidence: { maskedLeaves },
    }), { log: 'always' });
  }
  return { board, figures, maskedLeaves };
}
