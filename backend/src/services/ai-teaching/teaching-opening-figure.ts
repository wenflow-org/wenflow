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

const SEGMENT_HEADER_RE = /^([（(]?\s*(?:(?:片段|材料|案例|观点|立场|方案|示例|记录|情境|情景|样本|时期|阶段|项目|版本|说法|主张|部分)\s*)?([A-Fa-fＡ-Ｆ]|[一二三四五六七八九十]))\s*(?:[)）组段]|[：:.、)）])\s*(.*)$/;
const MAX_LABEL = 18;
const MAX_ITEM = 18;
const MAX_FRAMES = 6;

interface OpeningSegment { label: string; lines: string[] }

function parseSegments(material: string): OpeningSegment[] {
  const out: OpeningSegment[] = [];
  for (const rawLine of String(material || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const m = SEGMENT_HEADER_RE.exec(line);
    if (m) {
      const label = m[1].replace(/^[（(]\s*/, '').replace(/[：:.、)）\s]+$/, '').trim();
      if (label && label.length <= MAX_LABEL && out.length < MAX_FRAMES) {
        const rest = m[3].trim();
        out.push({ label, lines: rest ? [rest] : [] });
      }
      continue;
    }
    if (out.length) out[out.length - 1].lines.push(line);
  }
  return out;
}

/** 只取跨段不同、长度不超过图内上限的原话；各段都相同的开场句（如「甲：我昨天…」）不重复占帧。 */
function pickItems(segments: OpeningSegment[]): string[][] {
  const counts = new Map<string, number>();
  for (const seg of segments) {
    for (const line of new Set(seg.lines)) counts.set(line, (counts.get(line) || 0) + 1);
  }
  return segments.map((seg) => {
    const picked: string[] = [];
    for (const line of seg.lines) {
      if (picked.length >= 2) break;
      if ((counts.get(line) || 0) >= segments.length) continue;
      if (line.length > MAX_ITEM || picked.includes(line)) continue;
      picked.push(line);
    }
    return picked;
  });
}

/** 由材料确定性地构造 state-strip；材料不是 A/B/C 型多段对照时返回 null。 */
export function buildOpeningMaterialFigure(material: string): NonNullable<TeachingOpening['figure']> | null {
  const segments = parseSegments(material);
  if (segments.length < 2) return null;
  const items = pickItems(segments);
  const labels = segments.map((seg) => seg.label);
  const title = `材料速览：${labels.join(' / ')}`.slice(0, 42);
  return {
    engine: 'svg',
    kind: 'state-strip',
    caption: null,
    spec: {
      title,
      frames: segments.map((seg, i) => ({ label: seg.label, items: items[i], tone: 'neutral' })),
      note: '只摆材料原话，结论留给你判断。',
    },
  };
}

/** 开场出参收口：已有（经白名单归一化的）figure 直接保留，否则对 A/B/C 材料补确定性 state-strip。 */
export function ensureOpeningFigure(opening: TeachingOpening, context: TeachingScenarioContext): TeachingOpening {
  if (opening.figure) return opening;
  const material = String(opening.material?.text || context.taskMaterialPayload || '');
  const figure = buildOpeningMaterialFigure(material);
  return figure ? { ...opening, figure } : opening;
}
