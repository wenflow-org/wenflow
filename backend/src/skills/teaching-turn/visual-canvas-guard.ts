/**
 * 生成式知识可视化画布（visual-canvas）的规格归一化与静态安全守卫。
 *
 * 纵深防御第一道防线（后端）：
 * - 校验标题、视觉摘要与 HTML 载荷上限；
 * - 静态拦截外链、网络请求、宿主逃逸、Cookie/Storage 访问、答题文本输入框；
 * - 合法片段交由前端 `<iframe sandbox="allow-scripts">` + 严格 CSP 隔离渲染（第二道防线）。
 */

import {
  deriveBoardFacts,
  renderKnowledgeCanvasSvg,
  validateKnowledgeCanvas,
  type KnowledgeCanvasV1,
} from '../../core/knowledge-canvas';
import {
  deriveInteractiveBoardSummary,
  renderInteractiveBoardHtml,
  validateInteractiveBoard,
  type InteractiveBoardV1,
} from '../../core/interactive-board';

export interface VisualCanvasSpec {
  title: string;
  html: string;
  visualSummary: string;
  interactive: boolean;
  mode: 'grow' | 'replace';
  /** typed knowledge-canvas/v1（可选）：存在且校验通过时 html/visualSummary 由 facts 确定性派生。 */
  knowledgeCanvas?: KnowledgeCanvasV1;
  /** 声明式交互白板 interactive-board/v1（可选）：存在且校验通过时由核心渲染器确定性生成安全 HTML/SVG。 */
  interactiveBoard?: InteractiveBoardV1;
}

export const VISUAL_CANVAS_HTML_MAX = 24000;
export const VISUAL_CANVAS_TITLE_MAX = 60;
export const VISUAL_CANVAS_SUMMARY_MAX = 400;

interface HtmlViolationRule {
  code: string;
  pattern: RegExp;
}

const FORBIDDEN_HTML_RULES: HtmlViolationRule[] = [
  { code: 'forbidden-tag', pattern: /<\s*(?:iframe|object|embed|applet|meta|base|link|form|textarea)\b/i },
  { code: 'text-input-quiz', pattern: /<\s*input\b(?![^>]*\btype\s*=\s*["']?(?:range|checkbox|radio)["']?)[^>]*>/i },
  { code: 'external-url', pattern: /\b(?:src|href|action|xlink:href)\s*=\s*["']?\s*(?:https?:|\/\/|javascript:|vbscript:)/i },
  { code: 'css-external-url', pattern: /@import\b|url\(\s*["']?\s*(?:https?:|\/\/)/i },
  { code: 'network-api', pattern: /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon)\b/i },
  { code: 'host-escape', pattern: /\b(?:window\s*\.\s*parent|window\s*\.\s*top|top\s*\.\s*location|parent\s*\.\s*location|document\s*\.\s*domain|window\s*\.\s*open)\b/i },
  { code: 'storage-access', pattern: /\b(?:document\s*\.\s*cookie|localStorage|sessionStorage|indexedDB)\b/i },
  { code: 'dynamic-code', pattern: /\b(?:eval\s*\(|new\s+Function\b)/i },
];

/** 剥除模型偶尔包在 html 字段外的 markdown 代码块围栏 */
function stripCodeFence(raw: string): string {
  return raw
    .trim()
    .replace(/^```(?:html|svg|xml)?[ \t]*\r?\n/i, '')
    .replace(/\r?\n?```[ \t]*$/, '')
    .trim();
}

export function validateVisualCanvasHtml(html: string): { ok: true } | { ok: false; reason: string } {
  if (!html || html.length < 24) return { ok: false, reason: 'html-too-short' };
  if (html.length > VISUAL_CANVAS_HTML_MAX) return { ok: false, reason: 'html-too-large' };
  if (!/<\s*(?:svg|div|section|article|canvas|figure|main)\b/i.test(html)) {
    return { ok: false, reason: 'missing-visual-root' };
  }
  for (const rule of FORBIDDEN_HTML_RULES) {
    if (rule.pattern.test(html)) {
      return { ok: false, reason: rule.code };
    }
  }
  return { ok: true };
}

/**
 * visual-canvas 的 interactive 必须由真实控件推导，不能信模型自报（看板硬约束）。
 * 要求同时存在「可操作控件」与「绑定行为」：只有 raw.interactive=true 或只有静态 SVG 都判 false；
 * 只有 script 也没有可操作控件，同样判 false（避免“脚本在画但用户没有可操作入口”的假交互）。
 */
export function hasRealInteractiveControls(html: string): boolean {
  const source = String(html || '');
  const hasControl = /<\s*(?:input\b(?=[^>]*\btype\s*=\s*["']?(?:range|checkbox|radio)["']?)|button\b|select\b)/i.test(source);
  const hasBehavior = /<\s*script\b|\bon(?:input|change|click|pointerdown|pointermove|mousedown|mousemove|touchstart|touchmove|keydown)\s*=/i.test(source);
  return hasControl && hasBehavior;
}

export interface VisualCanvasGeometryIssue {
  code: 'svg-text-overflow-rect' | 'svg-text-clip' | 'svg-path-overlaps-text' | 'svg-label-overlap';
  message: string;
}

function parseAttrNum(attrs: string, name: string): number | null {
  const m = attrs.match(new RegExp(`\\b${name}\\s*=\\s*["']?(-?\\d+(?:\\.\\d+)?)`, 'i'));
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

function parseAttrStr(attrs: string, name: string): string {
  const m = attrs.match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`, 'i'));
  return m ? m[1].trim() : '';
}

function parseFontSize(attrs: string): number {
  const attrVal = parseAttrNum(attrs, 'font-size');
  if (attrVal && attrVal > 0) return attrVal;
  const styleMatch = attrs.match(/font-size\s*:\s*(\d+(?:\.\d+)?)\s*px/i);
  if (styleMatch) {
    const n = Number(styleMatch[1]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return 13;
}

function estimateSvgTextWidth(text: string, fontSize: number): number {
  let w = 0;
  for (const ch of text) {
    if (/[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/.test(ch)) {
      w += fontSize * 1.02;
    } else if (/[\s.,·:;'"!|()[\]{}]/.test(ch)) {
      w += fontSize * 0.42;
    } else {
      w += fontSize * 0.62;
    }
  }
  return w;
}

interface RectBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Segment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** 线段与矩形是否相交（Liang-Barsky），用于挡住“虚线括号从标签文字中间穿过去”。 */
function segmentIntersectsRect(seg: Segment, rect: RectBox): boolean {
  const { x1, y1, x2, y2 } = seg;
  const dx = x2 - x1;
  const dy = y2 - y1;
  let t0 = 0;
  let t1 = 1;
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  if (!clip(-dx, x1 - rect.x)) return false;
  if (!clip(dx, rect.x + rect.w - x1)) return false;
  if (!clip(-dy, y1 - rect.y)) return false;
  if (!clip(dy, rect.y + rect.h - y1)) return false;
  return true;
}

function sampleQuadratic(p0: { x: number; y: number }, p1: { x: number; y: number }, p2: { x: number; y: number }): Segment[] {
  const out: Segment[] = [];
  let prev = p0;
  for (let i = 1; i <= 12; i += 1) {
    const t = i / 12;
    const mt = 1 - t;
    const pt = {
      x: mt * mt * p0.x + 2 * mt * t * p1.x + t * t * p2.x,
      y: mt * mt * p0.y + 2 * mt * t * p1.y + t * t * p2.y,
    };
    out.push({ x1: prev.x, y1: prev.y, x2: pt.x, y2: pt.y });
    prev = pt;
  }
  return out;
}

function sampleCubic(p0: { x: number; y: number }, p1: { x: number; y: number }, p2: { x: number; y: number }, p3: { x: number; y: number }): Segment[] {
  const out: Segment[] = [];
  let prev = p0;
  for (let i = 1; i <= 16; i += 1) {
    const t = i / 16;
    const mt = 1 - t;
    const pt = {
      x: mt * mt * mt * p0.x + 3 * mt * mt * t * p1.x + 3 * mt * t * t * p2.x + t * t * t * p3.x,
      y: mt * mt * mt * p0.y + 3 * mt * mt * t * p1.y + 3 * mt * t * t * p2.y + t * t * t * p3.y,
    };
    out.push({ x1: prev.x, y1: prev.y, x2: pt.x, y2: pt.y });
    prev = pt;
  }
  return out;
}

/** 只解析常见的 M/L/H/V/Q/C/Z（含相对命令），够覆盖白板里的括号、箭头与连线。 */
function parsePathSegments(d: string): Segment[] {
  const tokens = d.match(/[MmLlHhVvQqCcTtSsZz]|-?\d*\.?\d+(?:[eE][-+]?\d+)?/g) || [];
  const segs: Segment[] = [];
  let i = 0;
  let cmd = '';
  let cur = { x: 0, y: 0 };
  let start = { x: 0, y: 0 };
  const num = (): number => Number(tokens[i++]);
  while (i < tokens.length) {
    const token = tokens[i];
    if (/^[A-Za-z]$/.test(token)) {
      cmd = token;
      i += 1;
      if (cmd === 'Z' || cmd === 'z') {
        if (cur.x !== start.x || cur.y !== start.y) {
          segs.push({ x1: cur.x, y1: cur.y, x2: start.x, y2: start.y });
          cur = { ...start };
        }
        continue;
      }
    }
    if (!cmd) break;
    const rel = cmd === cmd.toLowerCase();
    const c = cmd.toUpperCase();
    if (c === 'M') {
      const x = num();
      const y = num();
      if (!Number.isFinite(x) || !Number.isFinite(y)) break;
      cur = rel ? { x: cur.x + x, y: cur.y + y } : { x, y };
      start = { ...cur };
      cmd = rel ? 'l' : 'L';
    } else if (c === 'L') {
      const x = num();
      const y = num();
      if (!Number.isFinite(x) || !Number.isFinite(y)) break;
      const next = rel ? { x: cur.x + x, y: cur.y + y } : { x, y };
      segs.push({ x1: cur.x, y1: cur.y, x2: next.x, y2: next.y });
      cur = next;
    } else if (c === 'H') {
      const x = num();
      if (!Number.isFinite(x)) break;
      const nextX = rel ? cur.x + x : x;
      segs.push({ x1: cur.x, y1: cur.y, x2: nextX, y2: cur.y });
      cur = { x: nextX, y: cur.y };
    } else if (c === 'V') {
      const y = num();
      if (!Number.isFinite(y)) break;
      const nextY = rel ? cur.y + y : y;
      segs.push({ x1: cur.x, y1: cur.y, x2: cur.x, y2: nextY });
      cur = { x: cur.x, y: nextY };
    } else if (c === 'Q') {
      const cx = num();
      const cy = num();
      const x = num();
      const y = num();
      if (![cx, cy, x, y].every(Number.isFinite)) break;
      const ctrl = rel ? { x: cur.x + cx, y: cur.y + cy } : { x: cx, y: cy };
      const end = rel ? { x: cur.x + x, y: cur.y + y } : { x, y };
      segs.push(...sampleQuadratic(cur, ctrl, end));
      cur = end;
    } else if (c === 'C') {
      const x1 = num();
      const y1 = num();
      const x2 = num();
      const y2 = num();
      const x = num();
      const y = num();
      if (![x1, y1, x2, y2, x, y].every(Number.isFinite)) break;
      const c1 = rel ? { x: cur.x + x1, y: cur.y + y1 } : { x: x1, y: y1 };
      const c2 = rel ? { x: cur.x + x2, y: cur.y + y2 } : { x: x2, y: y2 };
      const end = rel ? { x: cur.x + x, y: cur.y + y } : { x, y };
      segs.push(...sampleCubic(cur, c1, c2, end));
      cur = end;
    } else if (c === 'T' || c === 'S') {
      // 平滑曲线没有显式控制点，直接取终点连线，避免解析状态机过度复杂。
      const x = num();
      const y = num();
      if (!Number.isFinite(x) || !Number.isFinite(y)) break;
      const end = rel ? { x: cur.x + x, y: cur.y + y } : { x, y };
      segs.push({ x1: cur.x, y1: cur.y, x2: end.x, y2: end.y });
      cur = end;
    } else {
      // 不识别的命令（A 等）跳过参数，避免死循环。
      while (i < tokens.length && !/^[A-Za-z]$/.test(tokens[i])) i += 1;
    }
  }
  return segs;
}

function parseLineSegments(attrs: string): Segment[] {
  const x1 = parseAttrNum(attrs, 'x1');
  const y1 = parseAttrNum(attrs, 'y1');
  const x2 = parseAttrNum(attrs, 'x2');
  const y2 = parseAttrNum(attrs, 'y2');
  if (x1 === null || y1 === null || x2 === null || y2 === null) return [];
  return [{ x1, y1, x2, y2 }];
}

function parsePolylineSegments(attrs: string): Segment[] {
  const points = parseAttrStr(attrs, 'points');
  const nums = points.match(/-?\d*\.?\d+(?:[eE][-+]?\d+)?/g)?.map(Number) || [];
  const segs: Segment[] = [];
  for (let i = 2; i + 1 < nums.length; i += 2) {
    segs.push({ x1: nums[i - 2], y1: nums[i - 1], x2: nums[i], y2: nums[i + 1] });
  }
  return segs;
}

/**
 * 确定性 SVG 几何质检（0 延迟、无 LLM 调用）：
 * 检测 `<svg>` 内是否存在文字超出 `<rect>` 边框或被 `viewBox` 裁切的明显缺陷，
 * 供后端按需触发定向修复。
 */
export function auditVisualCanvasGeometry(html: string): VisualCanvasGeometryIssue[] {
  const issues: VisualCanvasGeometryIssue[] = [];
  if (!html || !/<svg\b/i.test(html)) return issues;

  const svgRe = /<svg\b([^>]*)>([\s\S]*?)<\/svg>/gi;
  let svgMatch: RegExpExecArray | null;
  while ((svgMatch = svgRe.exec(html)) !== null) {
    const svgAttrs = svgMatch[1] || '';
    const svgBody = svgMatch[2] || '';
    const vbStr = parseAttrStr(svgAttrs, 'viewBox');
    const vbParts = vbStr.split(/[\s,]+/).map(Number);
    if (vbParts.length !== 4 || vbParts.some((n) => !Number.isFinite(n))) continue;
    const [vbX, _vbY, vbW] = vbParts;
    if (vbW <= 0) continue;

    // Collect non-background rects (exclude transform-translated groups to avoid false positives)
    const rects: Array<{ x: number; y: number; w: number; h: number; rx: number }> = [];
    const rectRe = /<rect\b([^>]*)\/?>/gi;
    let rm: RegExpExecArray | null;
    while ((rm = rectRe.exec(svgBody)) !== null) {
      const attrs = rm[1] || '';
      if (/\btransform\s*=/i.test(attrs)) continue;
      const x = parseAttrNum(attrs, 'x') ?? 0;
      const y = parseAttrNum(attrs, 'y') ?? 0;
      const w = parseAttrNum(attrs, 'width');
      const h = parseAttrNum(attrs, 'height');
      const rx = parseAttrNum(attrs, 'rx') ?? parseAttrNum(attrs, 'ry') ?? 0;
      if (w && h && w > 20 && h > 14 && w < vbW * 0.88) {
        rects.push({ x, y, w, h, rx });
      }
    }

    // 连线/箭头/注释括号与文字碰撞：只取 defs 外的可见几何，避免把 marker 的局部坐标误判。
    const geometryBody = svgBody.replace(/<defs\b[\s\S]*?<\/defs>/gi, '');
    const lineSegments: Segment[] = [];
    const pathRe = /<path\b([^>]*)\/?>/gi;
    let pm: RegExpExecArray | null;
    while ((pm = pathRe.exec(geometryBody)) !== null) {
      const attrs = pm[1] || '';
      if (/\btransform\s*=/i.test(attrs)) continue;
      lineSegments.push(...parsePathSegments(parseAttrStr(attrs, 'd')));
    }
    const lineRe = /<line\b([^>]*)\/?>/gi;
    let lm: RegExpExecArray | null;
    while ((lm = lineRe.exec(geometryBody)) !== null) {
      const attrs = lm[1] || '';
      if (/\btransform\s*=/i.test(attrs)) continue;
      lineSegments.push(...parseLineSegments(attrs));
    }
    const polylineRe = /<polyline\b([^>]*)\/?>/gi;
    let plm: RegExpExecArray | null;
    while ((plm = polylineRe.exec(geometryBody)) !== null) {
      const attrs = plm[1] || '';
      if (/\btransform\s*=/i.test(attrs)) continue;
      lineSegments.push(...parsePolylineSegments(attrs));
    }

    // Check <text> nodes not inside transformed <g> (quick heuristic: skip if body uses heavy translate on groups)
    const hasGroupTransform = /<g\b[^>]*\btransform\s*=/i.test(svgBody);
    const textBoxes: RectBox[] = [];
    const textRe = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
    let tm: RegExpExecArray | null;
    while ((tm = textRe.exec(svgBody)) !== null) {
      const attrs = tm[1] || '';
      if (/\btransform\s*=/i.test(attrs) || hasGroupTransform) continue;
      const x = parseAttrNum(attrs, 'x');
      const y = parseAttrNum(attrs, 'y');
      if (x === null || y === null) continue;

      const rawInner = tm[2] || '';
      const tspanLines: string[] = [];
      const tspanRe = /<tspan\b[^>]*>([\s\S]*?)<\/tspan>/gi;
      let tsm: RegExpExecArray | null;
      while ((tsm = tspanRe.exec(rawInner)) !== null) {
        const line = tsm[1].replace(/<[^>]+>/g, '').trim();
        if (line) tspanLines.push(line);
      }
      const lines = tspanLines.length > 0
        ? tspanLines
        : [rawInner.replace(/<[^>]+>/g, '').trim()].filter(Boolean);
      if (lines.length === 0) continue;

      const fontSize = parseFontSize(attrs);
      const anchor = parseAttrStr(attrs, 'text-anchor').toLowerCase() || 'start';

      for (const line of lines) {
        const estW = estimateSvgTextWidth(line, fontSize);
        let left = x;
        let right = x + estW;
        if (anchor === 'middle') {
          left = x - estW / 2;
          right = x + estW / 2;
        } else if (anchor === 'end') {
          left = x - estW;
          right = x;
        }

        if (left < vbX - 2 || right > vbX + vbW + 2) {
          issues.push({
            code: 'svg-text-clip',
            message: `SVG 文字「${line.slice(0, 18)}」（估宽 ${Math.round(estW)}px）超出 viewBox 边界 [${vbX}, ${vbX + vbW}]`,
          });
          if (issues.length >= 4) return issues;
          continue;
        }

        // Check if text sits inside a specific rect and overflows it
        const container = rects.find(
          (r) => x >= r.x - 4 && x <= r.x + r.w + 4 && y >= r.y + 4 && y <= r.y + r.h + 4,
        );
        if (container && (left < container.x - 2 || right > container.x + container.w + 2 || estW > container.w - 8)) {
          issues.push({
            code: 'svg-text-overflow-rect',
            message: `SVG 文字「${line.slice(0, 18)}」（估宽 ${Math.round(estW)}px）超出所在方框宽度 ${Math.round(container.w)}px，请改用 HTML 卡片或加宽方框/缩短标签`,
          });
          if (issues.length >= 4) return issues;
        }

        // 注释括号/箭头从标签文字中间穿过：几何护栏此前只查裁切与方框溢出，
        // 实测会放过「虚线括号 + 标签」重叠，视觉上等于给文字加删除线。
        const baseline = parseAttrStr(attrs, 'dominant-baseline').toLowerCase();
        let textTop = y - fontSize * 0.95;
        let textBottom = y + fontSize * 0.25;
        if (baseline === 'middle' || baseline === 'central') {
          textTop = y - fontSize / 2;
          textBottom = y + fontSize / 2;
        } else if (baseline === 'hanging') {
          textTop = y;
          textBottom = y + fontSize;
        }
        const textBox: RectBox = {
          x: left,
          y: textTop,
          w: Math.max(1, right - left),
          h: Math.max(1, textBottom - textTop),
        };
        textBoxes.push(textBox);
        if (lineSegments.some((seg) => segmentIntersectsRect(seg, textBox))) {
          issues.push({
            code: 'svg-path-overlaps-text',
            message: `SVG 连线/括号从文字「${line.slice(0, 18)}」中间穿过；请把标签移出路径，或改用 HTML caption 承载说明`,
          });
          if (issues.length >= 4) return issues;
        }
      }
    }

    // 圆角标签胶囊互相压叠：两个「装着文字的 pill」重叠时，文字必叠成一团。
    // 只查小尺寸圆角框（宽/高像标签），并跳过嵌套关系，避免把卡片底框误判成重叠。
    const labelPills = rects.filter((r) => {
      if (r.rx <= 0 || r.h > 48 || r.w > 320) return false;
      return textBoxes.some((t) => {
        const cx = t.x + t.w / 2;
        const cy = t.y + t.h / 2;
        return cx >= r.x && cx <= r.x + r.w && cy >= r.y && cy <= r.y + r.h;
      });
    });
    for (let i = 0; i < labelPills.length; i += 1) {
      for (let j = i + 1; j < labelPills.length; j += 1) {
        const a = labelPills[i];
        const b = labelPills[j];
        const overlapX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
        const overlapY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        if (overlapX <= 4 || overlapY <= 4) continue;
        const nested = (a.x <= b.x + 1 && a.y <= b.y + 1 && a.x + a.w >= b.x + b.w - 1 && a.y + a.h >= b.y + b.h - 1)
          || (b.x <= a.x + 1 && b.y <= a.y + 1 && b.x + b.w >= a.x + a.w - 1 && b.y + b.h >= a.y + a.h - 1);
        if (nested) continue;
        issues.push({
          code: 'svg-label-overlap',
          message: `SVG 两个圆角标签框（含文字）互相重叠 ${Math.round(overlapX)}×${Math.round(overlapY)}px；请错开位置，或只保留一个标签并用箭头/虚线指向新位置`,
        });
        if (issues.length >= 4) return issues;
      }
    }
  }

  return issues;
}

export function normalizeVisualCanvasSpec(
  raw: Record<string, unknown>,
): { spec: VisualCanvasSpec; reason: 'ok' } | { spec: null; reason: string } {
  // typed knowledge-canvas 优先（typed 走确定性 SVG，visual-canvas 仅作表现层 escape hatch）。
  // 合法 typed spec → html 由 renderKnowledgeCanvasSvg 生成、visualSummary 由 deriveBoardFacts 派生，
  // 不读模型自写的 html / visualSummary / interactive（模型自报只能被忽略，不能当事实）。
  // typed spec 无效 → fail-open 回退旧 html 路径（不发明语义、不因语义层坏而拒掉整块板）。
  const rawTyped = raw.knowledgeCanvas;
  let typedCanvas: KnowledgeCanvasV1 | null = null;
  if (rawTyped !== undefined) {
    const checkedTyped = validateKnowledgeCanvas(rawTyped);
    if (checkedTyped.ok) typedCanvas = checkedTyped.canvas;
  }
  if (typedCanvas) {
    const facts = deriveBoardFacts(typedCanvas);
    const html = renderKnowledgeCanvasSvg(typedCanvas);
    const htmlCheck = validateVisualCanvasHtml(html);
    if (htmlCheck.ok) {
      return {
        spec: {
          title: facts.title,
          html,
          visualSummary: facts.summary,
          // typed spec 只提供结构化事实，不提供自由控件 → 永远不是 interactive。
          interactive: false,
          mode: raw.mode === 'grow' ? 'grow' : 'replace',
          knowledgeCanvas: typedCanvas,
        },
        reason: 'ok',
      };
    }
  }
  // 声明式交互白板 interactive-board/v1（借鉴 OpenBlocks 组件原语 + 共享状态）：
  // 模型只给参数/公式/情境，渲染器确定性产出安全 HTML/SVG，零手写 JS 报错。
  if (raw.interactiveBoard !== undefined) {
    const checkedInteractive = validateInteractiveBoard(raw.interactiveBoard);
    if (checkedInteractive.ok) {
      const renderedHtml = renderInteractiveBoardHtml(checkedInteractive.board);
      const renderedCheck = validateVisualCanvasHtml(renderedHtml);
      if (renderedCheck.ok) {
        return {
          spec: {
            title: checkedInteractive.board.title,
            html: renderedHtml,
            visualSummary: deriveInteractiveBoardSummary(checkedInteractive.board),
            interactive: true,
            mode: raw.mode === 'grow' ? 'grow' : 'replace',
            interactiveBoard: checkedInteractive.board,
          },
          reason: 'ok',
        };
      }
    }
  }
  const title = String(raw.title ?? '').trim().slice(0, VISUAL_CANVAS_TITLE_MAX);
  if (!title) return { spec: null, reason: 'missing-title' };

  const htmlRaw = typeof raw.html === 'string' ? stripCodeFence(raw.html) : '';
  const check = validateVisualCanvasHtml(htmlRaw);
  if (check.ok === false) return { spec: null, reason: check.reason };

  const summaryRaw = String(raw.visualSummary ?? raw.summary ?? '').trim().slice(0, VISUAL_CANVAS_SUMMARY_MAX);
  const visualSummary = summaryRaw || title;

  // interactive 只由 HTML 中的真实控件 + 行为推导，不再采信 raw.interactive。
  const interactive = hasRealInteractiveControls(htmlRaw);
  const mode: 'grow' | 'replace' = raw.mode === 'grow' ? 'grow' : 'replace';

  return {
    spec: {
      title,
      html: htmlRaw,
      visualSummary,
      interactive,
      mode,
    },
    reason: 'ok',
  };
}
