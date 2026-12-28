/**
 * 联网采集资料的展示层清洗与排版（2026-11-06 走查）
 *
 * 病根：联网抓取的是双语法律库网页，入库正文原样保留了整页抓取痕迹——
 *  ① 开头十几行英文元数据（Institutions of Democratic Governance / Major Law /
 *     Issued: Sun, 07/01/2012 / State Council / Body (Chinese)）；
 *  ② 正文裸露 Markdown 源码（`## 第一章 总则`、`*第一条*`），且各法条之间没有换行，
 *     几千字挤成一坨；
 *  ③ 资料库列表直接拿英文标题当章节名。
 *
 * 这里只做**展示层**兜底：入库清洗归采集链路（backend），前端不再把原始脏文本
 * 直接铺到用户面前。全部是纯函数，便于单测与在资料库 / 路径详情 / 弹窗复用。
 */

/** 网页抓取器给正文打的标记：`Body (Chinese)` / `正文（中文）`（可带冒号） */
const BODY_MARKER = /(?:\bbody\b|正文)\s*(?:\(\s*chinese\s*\)|（\s*中文\s*）)/i;
/** 抓取元数据的键名（整行只有「键 + 值」且不含中文句读，才算元数据） */
const CRAWL_KEY = /^\s*(?:institutions?|major\s+law|issued|issuer|source|url|retrieved|publisher|jurisdiction|language|title|body|date|status|citation|document|about)\b/i;
/** 抓取器自己写的那句说明 */
const RETRIEVED_LINE = /^\s*(?:the\s+following\s+text\s+was\s+retrieved|retrieved\s+from)\b/i;
/** 中文（含 CJK 标点以外的汉字）判定 */
const CJK = /[\u3400-\u9fff]/;

/**
 * 去掉联网采集文本里的英文爬虫头。
 * 优先按 `Body (Chinese)` 标记切：标记行之后就是中文正文；
 * 没有标记时，丢掉开头连续的「无中文英文行」元数据块（遇到第一行中文即停）。
 */
export function stripCrawlMetadata(raw: string | null | undefined): string {
  const text = String(raw ?? '').replace(/\r\n?/g, '\n');
  if (!text.trim()) return '';

  const lines = text.split('\n');
  // ① 有 Body(Title) (Chinese) 标记：正文从标记行之后开始（同一行还带内容时保留其后半段）
  for (let i = 0; i < lines.length; i += 1) {
    const marker = BODY_MARKER.exec(lines[i]);
    if (!marker) continue;
    const tail = lines[i].slice(marker.index + marker[0].length).replace(/^\s*[:：]\s*/, '');
    const rest = [tail, ...lines.slice(i + 1)].join('\n');
    return cleanupTail(rest);
  }

  // ② 无标记：丢掉开头连续的英文元数据块（空行 / 无中文的短行 / 已知键名行）
  let start = 0;
  for (; start < lines.length; start += 1) {
    const line = lines[start];
    if (!line.trim()) continue;
    if (CJK.test(line)) break;
    if (line.length > 200) break;
    if (RETRIEVED_LINE.test(line) || CRAWL_KEY.test(line) || !CJK.test(line)) continue;
  }
  return cleanupTail(lines.slice(start).join('\n'));
}

/** 收尾：删掉残留的抓取说明行、压掉多余空行与首尾空白 */
function cleanupTail(text: string): string {
  return text
    .split('\n')
    .filter((line) => !RETRIEVED_LINE.test(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 断行只认句末标点之后：避免把「依照本条例第十条规定」从句子中间劈开 */
const CLAUSE_BREAK = /([。；;！!？?）)])\s*(第[〇零一二三四五六七八九十百千]+条)/g;

/**
 * 资料正文 → 可渲染的 markdown：
 *  - 先去爬虫头；
 *  - `*第一条*` / `**第一条**` 统一成加粗小标题（斜体读起来像错字）；
 *  - 每条法条独立成段（只在句末标点后断行，句中的「第X条规定」不拆）；
 *  - 压掉多余空行。
 */
export function normalizeMaterialMarkdown(raw: string | null | undefined): string {
  let text = stripCrawlMetadata(raw);
  if (!text) return '';
  text = text.replace(/(\*{1,3})\s*(第[〇零一二三四五六七八九十百千]+条)\s*\1/g, '**$2**');
  text = text.replace(CLAUSE_BREAK, '$1\n\n$2');
  text = reflowHardWrappedLines(text);
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

/** 结构性行：标题 / 列表 / 表格 / 引用 / 条文 / 编号节 / 目录装饰，不能被当成折行续句拼起来 */
const STRUCTURAL_LINE_RES: RegExp[] = [
  /^\s*#{1,6}\s/,
  /^\s*\|/,
  /^\s*[-*+•·]\s/,
  /^\s*>\s/,
  /^\s*\d{1,2}[.、．)]\s*/,
  /^\s*[（(][一二三四五六七八九十\d]+[）)]/,
  /^\s*第[〇零一二三四五六七八九十百千\d]+[条章节篇部编]/,
  /^\s*\*{1,3}第[〇零一二三四五六七八九十百千]+条/,
  /^\s*<[a-z]/i,
];

/**
 * 把 PDF / 网页抽取常见的「硬折行」在段落内拼回去（2026-12-21 R10 走查）。
 *
 * 病根：PDF 文本层或旧采集正文常按固定宽度（约 25~35 个汉字）换行；markdown-it 的
 * `breaks: true` 会把每个单换行渲染成 `<br>`，整段文字就缩在弹窗左半边的~400px 窄列里，
 * 右侧大片留白。这里只在**纯正文段落**内合并单换行：空行分段、标题/列表/表格/条文/
 * 编号节保持原样。汉字之间直接拼接，西文之间补一个空格。
 */
export function reflowHardWrappedLines(markdown: string | null | undefined): string {
  const source = String(markdown ?? '').replace(/\r\n?/g, '\n');
  if (!source.trim()) return source;
  const blocks = source.split(/\n{2,}/);
  const out = blocks.map((block) => {
    const lines = block.split('\n').map((line) => line.trim()).filter((line) => line.length > 0);
    if (lines.length < 2) return block.trim();
    if (lines.some((line) => STRUCTURAL_LINE_RES.some((re) => re.test(line)))) return block.trim();
    let joined = lines[0];
    for (let i = 1; i < lines.length; i += 1) {
      const prev = joined.slice(-1);
      const next = lines[i].slice(0, 1);
      const cjkBoundary = CJK.test(prev) || CJK.test(next) || /[，。；：！？、）】》」』]/.test(prev) || /[（【《「『]/.test(next);
      joined += cjkBoundary ? '' : ' ';
      joined += lines[i];
    }
    return joined;
  });
  return out.join('\n\n');
}

/**
 * 资料引用去重：同一章节只留一条。
 *
 * 后端引用层（material-refs.ts）的去重键是 `sectionId|quote`，同一章节下**不同引文**
 * 会并存（最多 3 条）；而前端的标签只显示章节名 —— 于是同一条任务下会连排三颗
 * 「公文种类」按钮（2026-11-06 走查 图1/2/3 的实测根因）。按章节身份去重：
 * 引用是「指向哪一节」的入口，不是「摘了哪几句话」的清单。
 */
export function dedupeMaterialRefs<T>(refs: T[] | null | undefined): T[] {
  const list = Array.isArray(refs) ? refs : [];
  const seen = new Set<string>();
  const out: T[] = [];
  for (const ref of list) {
    const r = ref as Record<string, unknown> | null | undefined;
    const section = String(r?.sectionId || r?.sectionTitle || '').trim();
    const key = section
      ? `${String(r?.materialId || '')}|${section}`
      : `${String(r?.materialId || '')}|${String(r?.quote || r?.sourceUrl || '')}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ref);
  }
  return out;
}

/** 一段文字是否像「英文标题」（无中文且不是纯数字/符号）——资料库章节名过滤用 */
export function looksLikeEnglishTitle(value: string | null | undefined): boolean {
  const text = String(value ?? '').trim();
  if (!text || CJK.test(text)) return false;
  return /[a-z]/i.test(text);
}

/** 结构标记：第X章/节/篇/部/编 */
const STRUCT_TOKEN = /^(第[〇零一二三四五六七八九十百千]+[章节篇部编])/;
/** 条文编号：章节名到「第X条」为止（锚点里标题与正文被挤在同一行时靠它切） */
const CLAUSE_CUT = /\s*第[〇零一二三四五六七八九十百千]+条/;
const HEADING_MAX = 20;

/**
 * 锚点标题 → 卡片上可读的章节名。
 *
 * 实测病根：抓取页把「第一章 总则」与后续全部条文挤在同一个 markdown 行里，
 * `document-parser` 抽出的锚点标题就是那 5752 字的整行，资料库卡片直接把它铺成
 * 两行长文（还带着裸露的 `*第一条*`）。展示层只做一件事：切到第一个「第X条」为止、
 * 去掉 markdown 标记、压掉汉字间空格、超长截断。
 */
export function materialHeadingOf(raw: string | null | undefined): string {
  let text = String(raw ?? '').replace(/^#{1,6}\s*/, '');
  text = text.replace(/[*_`>]/g, '').replace(/[\s\u3000]+/g, ' ').trim();
  if (!text) return '';

  // 目录 / 页眉常把页码连在标题尾部（一、健康3 / （一）身心状况3 / 引言 12）。
  // 不剥掉的话同一章的每一页会被当成不同章节（实测《指南》页眉按页拆出 77 章）。
  text = text.replace(/([\u3400-\u9fff)）])\s*\d{1,4}\s*$/, '$1').trim();
  // 表格行/目录与目标粘在标题后的形态（（一）身心状况目标1 具有健康的体态3~4岁…）：
  // 章节名只取到「目标N」之前。
  const targetCut = text.search(/目标\s*\d/);
  if (targetCut > 0) text = text.slice(0, targetCut).trim();

  const token = STRUCT_TOKEN.exec(text);
  if (token) {
    // 结构标记之后到「第X条」之间是章节名：章节名内部不保留空白（「总 则」→「总则」）
    const rest = text.slice(token[1].length).split(CLAUSE_CUT)[0].replace(/\s+/g, '');
    const heading = `${token[1]}${rest ? ` ${rest}` : ''}`.trim();
    return heading.length > HEADING_MAX ? `${heading.slice(0, HEADING_MAX)}…` : heading;
  }

  // 没有结构标记：多半是锚点把正文首句当成了标题——切到第一个句末标点，再截断
  const firstSentence = text.split(/[。；;]/)[0].trim();
  const heading = firstSentence || text;
  return heading.length > HEADING_MAX ? `${heading.slice(0, HEADING_MAX)}…` : heading;
}

/**
 * 章节名列表（资料库卡片与路径详情共用同一口径）。
 * 先清洗锚点标题、按去重后的可读标题计数；英文抓取标题不当中文章节。
 */
export function materialHeadingListOf(rawHeadings: Array<string | null | undefined> | null | undefined): string[] {
  const seen = new Set<string>();
  const headings: string[] = [];
  for (const raw of rawHeadings ?? []) {
    if (String(raw ?? '').trim() === '（无标题）') continue;
    const heading = materialHeadingOf(raw);
    if (!heading || seen.has(heading)) continue;
    seen.add(heading);
    headings.push(heading);
  }
  const zh = headings.filter((heading) => !looksLikeEnglishTitle(heading));
  return zh.length ? zh : headings;
}
