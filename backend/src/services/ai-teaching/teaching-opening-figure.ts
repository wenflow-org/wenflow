/**
 * 开场可视化兜底（R15）：A/B/C 型对比材料在开场就给出一个低成本图形抓手。
 *
 * 为什么需要确定性兜底：开场生成发生在任何教学回合之前，白板/visual-canvas 只在学生首次
 * 回复后的回合里才生成；提示词虽要求 A/B/C 材料附 figure，但模型漏给时不能退回三段纯文字。
 * 这里只把材料里「片段A/B/C」的标题行与可直接核对的原话整理成 state-strip（时间线/过程条带），
 * 不推断结论、不补写材料里没有的内容。找不到 ≥2 个 A/B/C 段时返回原样（不强行画）。
 */
import type { TeachingOpening } from './AITeachingCoordinator';
import type { TeachingScenarioContext } from './teaching-context-types';
import { sanitizeOpeningFigureAgainstSpoilers } from './answer-leak-guard';

const SEGMENT_HEADER_RE = /^([（(]?\s*(?:(?:片段|材料|案例|观点|立场|方案|示例|记录|情境|情景|样本|时期|阶段|项目|版本|说法|主张|部分)\s*)?([A-Fa-fＡ-Ｆ]|[一二三四五六七八九十]))\s*(?:[)）组段]|[：:.、)）])\s*(.*)$/;
const MAX_LABEL = 18;
const MAX_ITEM = 18;
const MAX_FRAMES = 6;

interface OpeningSegment { label: string; lines: string[] }

const SECTION_BREAK_RE = /^(?:【[^】]+】|#{1,3}\s+|-{3,}$)/;

function parseSegments(material: string): OpeningSegment[] {
  const out: OpeningSegment[] = [];
  let closed = false;
  for (const rawLine of String(material || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const m = SEGMENT_HEADER_RE.exec(line);
    if (m) {
      const label = m[1].replace(/^[（(]\s*/, '').replace(/[：:.、)）\s]+$/, '').trim();
      if (label && label.length <= MAX_LABEL && out.length < MAX_FRAMES) {
        const rest = m[3].trim();
        out.push({ label, lines: rest ? [rest] : [] });
        closed = false;
      }
      continue;
    }
    if (out.length && SECTION_BREAK_RE.test(line)) {
      closed = true;
      continue;
    }
    if (out.length && !closed) out[out.length - 1].lines.push(line);
  }
  return out;
}

/** 只取跨段不同、长度不超过图内上限的原话；各段都相同的开场句（如「甲：我昨天…」）不重复占帧。 */
/**
 * 材料原话压进单帧上限：按 Unicode 码点截断到 MAX_ITEM（含末尾省略号），不把略长的真实材料整行丢掉。
 * 2026-12-24 走查：旧实现 `line.length > MAX_ITEM` 直接 continue，长句材料三段全空，
 * 重建出「材料速览：记录A / 记录B」空卡——不是材料没有内容，是过滤规则把内容静默删空了。
 */
function clipMaterialItem(line: string): string {
  const chars = Array.from(line);
  if (chars.length <= MAX_ITEM) return line;
  return chars.slice(0, MAX_ITEM - 1).join('').trimEnd() + '…';
}

function pickItems(segments: OpeningSegment[]): string[][] {
  const counts = new Map<string, number>();
  for (const seg of segments) {
    for (const line of new Set(seg.lines)) counts.set(line, (counts.get(line) || 0) + 1);
  }
  return segments.map((seg) => {
    const candidates = seg.lines.filter((line, index) => (
      line.trim().length > 0
      && (counts.get(line) || 0) < segments.length
      && seg.lines.indexOf(line) === index
    ));
    // 先取无需截断的短句（原话完整、信息不丢），再取需截断的长句；两组内部保持材料原顺序。
    const shortLines = candidates.filter((line) => Array.from(line).length <= MAX_ITEM);
    const longLines = candidates.filter((line) => Array.from(line).length > MAX_ITEM);
    const picked: string[] = [];
    for (const line of [...shortLines, ...longLines]) {
      if (picked.length >= 2) break;
      const clipped = clipMaterialItem(line);
      if (!clipped || picked.includes(clipped)) continue;
      picked.push(clipped);
    }
    return picked;
  });
}

/** 由材料确定性地构造 state-strip；材料不是 A/B/C 型多段对照时返回 null。 */
export function buildOpeningMaterialFigure(material: string): NonNullable<TeachingOpening['figure']> | null {
  const segments = parseSegments(material);
  if (segments.length < 2) return null;
  const items = pickItems(segments);
  // 整段过滤后没有任何可摆的原话（全相同/全空）→ 不渲染空壳 state-strip。
  if (!items.some((list) => list.length > 0)) return null;
  const labels = segments.map((seg) => seg.label);
  const title = `材料速览：${labels.join(' / ')}`.slice(0, 42);
  return {
    engine: 'svg',
    kind: 'state-strip',
    caption: null,
    spec: {
      title,
      frames: segments.map((seg, i) => ({ label: seg.label, items: items[i], tone: 'neutral' })),
    },
  };
}

/** 移除开场内联图底部的图注与附注字段（caption / spec.note），保持图面只呈现结构化材料本身。 */
function stripOpeningFigureMetaText(
  figure: TeachingOpening['figure']
): TeachingOpening['figure'] {
  if (!figure) return figure;
  const spec = figure.spec && typeof figure.spec === 'object'
    ? (() => {
        const { note: _dropped, ...rest } = figure.spec as Record<string, unknown>;
        return rest;
      })()
    : figure.spec;
  return {
    ...figure,
    caption: null,
    ...(spec !== undefined ? { spec } : {}),
  } as TeachingOpening['figure'];
}

/**
 * 开场出参收口：
 * - 模型主动给出了结构增值的 figure（如 matrix 或真实时序 state-strip）→ 过防剧透清洗与去冗余图注后保留；
 * - 模型未给 figure 时，若本课已挂载独立「本课材料」区（opening.material?.text），不再把同段文字强塞成带箭头的
 *   state-strip 重复展示；仅在无独立材料区且为 A/B/C 多段结构时才启用确定性兜底。
 */
export function ensureOpeningFigure(opening: TeachingOpening, context: TeachingScenarioContext): TeachingOpening {
  if (opening.figure) {
    const cleaned = sanitizeOpeningFigureAgainstSpoilers(
      opening.figure as { caption?: string | null; spec?: Record<string, unknown> },
      { openingMode: opening.mode },
    );
    const nextFigure = stripOpeningFigureMetaText(
      (cleaned.sanitized.length > 0 ? cleaned.figure : opening.figure) as TeachingOpening['figure']
    );
    return { ...opening, figure: nextFigure };
  }
  if (opening.material?.text && opening.material.text.trim().length > 0) {
    return opening;
  }
  const material = String(context.taskMaterialPayload || '');
  const figure = buildOpeningMaterialFigure(material);
  return figure ? { ...opening, figure } : opening;
}
