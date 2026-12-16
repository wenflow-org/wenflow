/**
 * 教学图渲染共享层：主题状态、文本度量与基础图元（原 render.ts 拆出）。
 *
 * 渲染全程同步（组件 computed 内调用）：主题/材质/暗色由 renderSpecFigure 设置并在
 * finally 中复位；各图型模块只读这些绑定，不直接写。
 */
import { resolveTheme, type FigurePalette, type FigureTheme } from '../style';


/* 当前主题：渲染入口设置、结束后复位。渲染全程同步（组件 computed 内调用），不存在交叉执行。 */
export let T: FigureTheme = resolveTheme('indigo');
export let MAT: RenderOptions['material'] = 'none';
/** 当前渲染是否为暗色课堂：决定画布底色与文字描边色（SVG 内联样式，CSS 令牌进不去）。 */
export let DARK = false;
export let uid = 0;

export interface RenderedFigure {
  svg: string;
  width: number;
  height: number;
}

export interface RenderOptions {
  palette?: FigurePalette;
  /**
   * 画布材质（可选，默认 none）。只做**底纹**，不承载任何信息：
   * - paper：暖白纸纹（feTurbulence 极低透明度），用于人文/地理类，缓解纯白界面的冷硬；
   * - grid：淡网格纸，用于需要「按格子对齐」的内容（矩阵/坐标）。
   * 刻意只提供浅色材质：深色底（黑板）需要整套反白配色，在会话内联场景里过于抢眼。
   */
  material?: 'none' | 'paper' | 'grid';
  /**
   * 宿主卡片给到的可用宽度（px，2026-11-08 外评 #2）。写死 620 的画布塞进 1080px 的
   * 消息卡时，右侧整块留白、左侧列宽却不够 CJK 一行——「② 消息进队/列」就是这来的。
   * 渲染器取 max(自然宽, min(target, 自身上限))：宽卡撑满、窄卡不裁剪。缺省 = 不干预
   * （旧调用方与测试的快照宽度不变）。
   */
  targetWidth?: number;
  /** 暗色课堂：画布/卡片换深灰底，SVG 文字描边与底色同色（2026-12-03 白板暗色适配） */
  dark?: boolean;
}

/**
 * 画布宽度按宿主卡片放宽（2026-11-08 外评 #2）：自然宽为下限，max 为防拉伸上限，
 * 未传 target 时原样返回自然宽（旧调用方与测试快照零变化）。
 */
export function hostW(target: number | undefined, natural: number, max: number): number {
  if (!target || target <= natural) return natural;
  return Math.round(Math.min(target, max));
}

/** 粗估文本宽度：CJK 1em，ASCII 0.56em。用于排版避让，不追求像素级。 */
export function est(text: unknown, size: number): number {
  let w = 0;  for (const ch of String(text ?? '')) {
    w += /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch) ? size : size * 0.56;
  }
  return w;
}

/** 按字数换行（桥接框这类固定宽度的窄栏没有溢出空间，只能折行）。 */
export function wrapChars(text: string, maxChars: number): string[] {
  const chars = Array.from(String(text ?? ''));
  const out: string[] = [];
  let i = 0;
  while (i < chars.length) {
    if (chars.length - i <= maxChars) {
      out.push(chars.slice(i).join(''));
      break;
    }
    let end = i + maxChars;
    // 不从 ASCII 词/数字中间切：「0.5」被切成「0 / .5」就变成两个数了
    if (/[0-9A-Za-z._%]/.test(chars[end - 1]) && /[0-9A-Za-z._%]/.test(chars[end])) {
      let back = end;
      while (back > i && /[0-9A-Za-z._%]/.test(chars[back - 1])) back--;
      if (back > i) end = back;
    } else {
      // 优先在空格处断行（回退不超过窗口的四成，免得末行只剩一两个字）
      let space = -1;
      for (let k = end; k > i + Math.max(1, Math.floor(maxChars * 0.6)); k--) {
        if (chars[k - 1] === ' ') {
          space = k - 1;
          break;
        }
      }
      if (space > i) end = space;
    }
    if (end <= i) end = i + maxChars;
    // 行首不留收尾标点：把「，；。：、）」这类字符拉回上一行（CJK 排版的避头点）
    while (end < chars.length && /[，。；：、）」』”！？…]/.test(chars[end])) end += 1;
    out.push(chars.slice(i, end).join('').trim());
    i = end;
  }
  return out.length ? out : [''];
}

export function esc(s: unknown): string {
  return String(s ?? '')
    // 有意匹配控制字符区间并清掉（模型输出清洗，非残留控制码）
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** 颜色白名单：只认 hex（后端已过滤一次，这里是二道防线）。 */
export function color(value: unknown, fallback: string): string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(value.trim()) ? value.trim() : fallback;
}

/** 虚线白名单：只认数字与空格/逗号。 */
export function dash(value: unknown): string {
  return typeof value === 'string' && /^[0-9][0-9\s,.]{0,18}$/.test(value.trim()) ? value.trim() : '';
}

/** 纯色 → 透明色（焦点底色用）：只接受 6 位 hex。 */
export function tint(hex: string, alpha: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

export function shadowId(): string {
  uid += 1;
  return `tfx-sh${uid}`;
}

export function shadowDef(id: string): string {
  if (!T.shadow) return '';
  return `<defs><filter id="${id}" x="-12%" y="-12%" width="124%" height="130%">
  <feDropShadow dx="0" dy="1.5" stdDeviation="2.2" flood-color="${T.ink}" flood-opacity="0.12"/>
</filter></defs>`;
}

/**
 * 画布壳：字阶与配色全部走主题。
 * 作用域用 `.tfx`，同一页多张图不互相染样式；font-family 只作用于本图。
 */
export function wrap(body: string, w: number, h: number, material: RenderOptions['material'] = MAT): string {
  const base = DARK ? '#161b22' : material === 'paper' ? '#fdfaf4' : '#ffffff';
  let materialLayer = '';
  if (DARK) {
    // 暗色下不再叠纸纹/网格：深灰面板本身就是材质，纹理只会让板书发脏
    materialLayer = `<rect x="0" y="0" width="${w}" height="${h}" fill="${base}"/>`;
  } else if (material === 'paper') {
    // 纸纹：极低透明度的分形噪声 + 边缘轻微暖晕；只影响观感，不影响对比度（文字仍在 7:1 以上）
    materialLayer = `<defs>
  <filter id="tfx-grain"><feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" seed="11"/><feColorMatrix type="saturate" values="0"/></filter>
  <radialGradient id="tfx-vign" cx="50%" cy="45%" r="75%">
    <stop offset="55%" stop-color="#000" stop-opacity="0"/><stop offset="100%" stop-color="#7a5c33" stop-opacity="0.045"/>
  </radialGradient>
</defs>
<rect x="0" y="0" width="${w}" height="${h}" fill="${base}"/>
<rect x="0" y="0" width="${w}" height="${h}" filter="url(#tfx-grain)" opacity="0.045"/>
<rect x="0" y="0" width="${w}" height="${h}" fill="url(#tfx-vign)"/>`;
  } else if (material === 'grid') {
    materialLayer = `<defs>
  <pattern id="tfx-grid" width="12" height="12" patternUnits="userSpaceOnUse">
    <path d="M12 0H0V12" fill="none" stroke="${T.line}" stroke-width="0.6" opacity="0.55"/>
  </pattern>
</defs>
<rect x="0" y="0" width="${w}" height="${h}" fill="${base}"/>
<rect x="0" y="0" width="${w}" height="${h}" fill="url(#tfx-grid)"/>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" class="tfx" data-theme="${T.id}" ${
    material !== 'none' ? `data-material="${material}"` : ''
  }>
<style>
  .tfx text{font-family:"PingFang SC","Microsoft YaHei","Segoe UI",system-ui,sans-serif;fill:${T.ink};paint-order:stroke;stroke:${DARK ? '#161b22' : '#ffffff'};stroke-width:3px;stroke-linejoin:round}
  .tfx .t-hero{font-size:${T.fontHero}px;font-weight:700;letter-spacing:-0.2px}
  .tfx .t-title{font-size:${T.fontTitle}px;font-weight:650}
  .tfx .t-key{font-size:${T.fontKey}px;font-weight:650}
  .tfx .t-label{font-size:${T.fontBody}px}
  .tfx .t-small{font-size:${T.fontSmall}px;fill:${T.muted}}
  .tfx .t-tiny{font-size:${T.fontMicro}px;fill:${T.faint}}
</style>
${materialLayer}
${body}
</svg>`;
}

/* ---------------- 基础图元 ---------------- */

export function rect(
  x: number,
  y: number,
  w: number,
  h: number,
  {
    r = T.radius,
    fill = T.surface,
    stroke = T.line,
    sw = T.stroke,
    dash: dashAttr = '',
    filter = '',
  }: Record<string, unknown> = {},
): string {
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${
    dashAttr ? ` stroke-dasharray="${dashAttr}"` : ''
  }${filter ? ` filter="url(#${filter})"` : ''}/>`;
}

export function text(x: number, y: number, s: unknown, cls = 't-label', anchor = 'middle', extra = ''): string {
  return `<text x="${x}" y="${y}" class="${cls}" text-anchor="${anchor}" ${extra}>${esc(s)}</text>`;
}

/** 标题：保持纯净排版，不额外叠加装饰色块。 */
export function titleBlock(title: string | null | undefined, x = 12): string[] {
  if (!title) return [];
  return [
    text(x, T.fontTitle + 6, title, 't-title', 'start'),
  ];
}

/** 正交/直线箭头（带箭头头部） */
export function arrow(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  { color: strokeColor = T.lineStrong, dash: dashAttr = '', sw = 1.4, head = true, curve = null } = {} as {
    color?: string;
    dash?: string;
    sw?: number;
    head?: boolean;
    curve?: { cx: number; cy: number } | null;
  },
): string {
  const d = curve ? `M${x1} ${y1} Q${curve.cx} ${curve.cy} ${x2} ${y2}` : `M${x1} ${y1} L${x2} ${y2}`;
  let headPath = '';
  if (head) {
    const angle = Math.atan2(y2 - (curve ? curve.cy : y1), x2 - (curve ? curve.cx : x1));
    const L = 8;
    const W = 4.2;
    const ax = x2 - L * Math.cos(angle);
    const ay = y2 - L * Math.sin(angle);
    const px = W * Math.sin(angle);
    const py = -W * Math.cos(angle);
    headPath = `<path d="M${x2} ${y2} L${ax + px} ${ay + py} L${ax - px} ${ay - py} Z" fill="${strokeColor}"/>`;
  }
  return `<path d="${d}" fill="none" stroke="${strokeColor}" stroke-width="${sw}"${
    dashAttr ? ` stroke-dasharray="${dashAttr}"` : ''
  } stroke-linecap="round"/>${headPath}`;
}

/** 按估算宽度折行（CJK 按字断行，ASCII 尽量不切断单词）。 */
export function wrapLines(str: unknown, maxW: number, size: number): string[] {
  const out: string[] = [];
  let cur = '';
  /** 断行；若断点落在 ASCII 词/数字中间，把整个词挪到下一行 */
  const flush = (next: string) => {
    const isWord = (c: string) => /[0-9A-Za-z._%]/.test(c);
    if (cur && isWord(cur[cur.length - 1]) && isWord(next)) {
      let k = cur.length;
      while (k > 0 && isWord(cur[k - 1])) k--;
      if (k > 0) {
        out.push(cur.slice(0, k).trimEnd());
        cur = cur.slice(k);
        return;
      }
    }
    out.push(cur.trimEnd());
    cur = '';
  };
  for (const ch of String(str ?? '')) {
    if (cur && est(cur + ch, size) > maxW) {
      flush(ch);
      if (ch !== ' ' || cur) cur += ch;
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trimEnd());
  return out;
}

/**
 * 按行数均分的折行：先按宽度粗切，再按行数重排。
 * 否则一行 note 会切成「…只认主活动 / 落科」——末行只剩两三个字（2026-10-22 夜间跑批实测）。
 */
export function balancedWrap(str: unknown, maxW: number, size: number): string[] {
  const lines = wrapLines(str, maxW, size);
  if (lines.length < 2) return lines;
  const total = Array.from(String(str ?? '')).length;
  // V4 修复（外盲评：SYN_SENT 被截成 SYN_SE）：均分重排时英文词/数字/下划线是
  // 不可拆单元——放不下整个词就换行，绝不从词中间切
  return wrapCharsKeepTokens(String(str ?? ''), Math.max(6, Math.ceil(total / lines.length)));
}

/** 与 wrapChars 同按「均分字符数」断行，但 ASCII 词（含 _ . %）整词不拆。 */
function wrapCharsKeepTokens(str: string, maxChars: number): string[] {
  const isWord = (c: string) => /[0-9A-Za-z._%]/.test(c);
  const units: string[] = [];
  let tok = '';
  for (const ch of str) {
    if (tok && isWord(ch) === isWord(tok[0]) && isWord(ch)) tok += ch;
    else if (tok && isWord(ch)) { units.push(tok); tok = ch; }
    else if (tok && isWord(tok[0])) { units.push(tok); tok = ch; }
    else { tok += ch; }
  }
  if (tok) units.push(tok);
  // 连串非词字符（中文/标点）仍可逐字断：拆成单字符单元
  const atoms: string[] = [];
  for (const u of units) {
    if (isWord(u[0])) atoms.push(u);
    else for (const c of u) atoms.push(c);
  }
  const out: string[] = [];
  let line = '';
  for (const a of atoms) {
    if (line && Array.from(line + a).length > maxChars && !isWord(a[0])) {
      out.push(line.trimEnd());
      line = a === ' ' ? '' : a;
    } else if (line && Array.from(line + a).length > maxChars && isWord(a[0])) {
      // 词放不下：整词换行
      out.push(line.trimEnd());
      line = a;
    } else line += a;
  }
  if (line.trim()) out.push(line.trimEnd());
  return out.filter((l) => l.length);
}

/**
 * 单行文本收进给定宽度：超宽就截断加省略号（用估宽而不是字数，CJK/ASCII 混排才准）。
 * 用在**固定宽度容器**里（对账卡条目、阶梯步名这类框宽由布局决定的地方）：
 * 宁可显示「输入「北京」，发出…」，也不让字捅出边框。
 */
export function fitText(str: unknown, maxW: number, size: number): string {
  const text = String(str ?? '');
  if (est(text, size) <= maxW) return text;
  let out = '';
  for (const ch of text) {
    if (est(out + ch + '…', size) > maxW) break;
    out += ch;
  }
  return out ? out + '…' : text.slice(0, 1) + '…';
}

/* ---------------- 一、网格（二维排布，每格是内容） ---------------- */

/**
 * 各图型的输入形状（2026-10-30 类型化）：spec 来自后端 JSON、天然松散，
 * 做法是「已知字段按渲染实际用法具体化，其余保持 unknown」。叶子字段大量走
 * esc/est/text 这类 unknown 入参（不引入任何新的运行时收窄），只有进算术、
 * Map 键、白名单索引（TONE/GLYPH）的字段才收成 number/string。
 */

export interface RenderStateSnapshot {
  theme: FigureTheme;
  material: RenderOptions['material'];
  dark: boolean;
}

export function captureRenderState(): RenderStateSnapshot {
  return { theme: T, material: MAT, dark: DARK };
}

export function applyRenderState(
  theme: FigureTheme,
  material: RenderOptions['material'],
  dark: boolean,
  resetUid = false,
): void {
  T = theme;
  MAT = material;
  DARK = dark;
  if (resetUid) uid = 0;
}

