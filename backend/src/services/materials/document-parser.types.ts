/**
 * 上传资料解析的**类型与纯函数契约**（不依赖任何解析库）。
 *
 * 单独成文件的原因：`material-store.ts` / `path.coordinator` 只需要「资料长什么样」，
 * 不应该把 officeparser（pdf/pptx/xlsx 解析）拖进它们的静态依赖图。
 * 真正的解析实现在 `document-parser.ts`（本文件被它 import 并 re-export）。
 */

/** 走 officeparser 的文本型扩展名（officeparser 覆盖 docx/pptx/xlsx/pdf/csv/rtf/epub）。 */
export const OFFICE_DOCUMENT_EXTS = [
  '.pdf',
  '.docx',
  '.pptx',
  '.xlsx',
  '.csv',
  '.rtf',
  '.epub',
] as const;

/** 纯文本直读（officeparser 对 txt 会直接报错，故这两类不走它）。 */
export const PLAIN_TEXT_EXTS = ['.txt', '.md', '.markdown'] as const;

/** 支持的文本型扩展名（对用户承诺的范围）。 */
export const SUPPORTED_DOCUMENT_EXTS = [...OFFICE_DOCUMENT_EXTS, ...PLAIN_TEXT_EXTS] as const;

/** legacy 二进制格式：不支持，提示另存。 */
export const LEGACY_DOCUMENT_EXTS = ['.doc', '.ppt', '.xls'] as const;

/** 文本层闸门：平均每页字符数低于此值即判「无文本层」（扫描件/图片型 PDF；**仅 PDF 走页均口径**）。 */
export const MIN_CHARS_PER_PAGE = 100;

/** 文本层闸门：整篇字符数绝对下限（页数未知时也生效）。 */
export const MIN_TOTAL_CHARS = 100;

/** 单文件解析超时（毫秒）；超时按解析失败处理，不阻塞请求。 */
export const PARSE_TIMEOUT_MS = 20_000;

/** 单文件大小上限（字节）。 */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

/**
 * ZIP 解压防线（S-6）：单个文件解压后的总字节 / 条目数 / 表格单元格上限，传给 officeparser
 * 的 decompressionLimits。10MB 上传的解压展开不设限时，几百 KB 的 ZIP 炸弹可膨胀到 GB 级；
 * 默认 64MB 足够覆盖正常课件（图片本身已压缩，不会再膨胀），并可按部署覆盖字节上限。
 */
export const DEFAULT_MAX_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;
export const MAX_ZIP_ENTRIES = 5_000;
export const MAX_TABLE_CELLS = 200_000;
export function resolveMaxUncompressedBytes(): number {
  const raw = Number(process.env.MATERIAL_MAX_UNCOMPRESSED_BYTES);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : DEFAULT_MAX_UNCOMPRESSED_BYTES;
}

/** 存储正文的长度上限（防超大文件撑爆磁盘；超出按截断处理并留 warning）。 */
export const MAX_STORED_MARKDOWN_CHARS = 400_000;

/** 保留的章节锚点数量上限。 */
export const MAX_ANCHORS = 500;

export type DocumentSupport = 'supported' | 'legacy' | 'unsupported';
export type DocumentParseStatus = 'ok' | 'rejected';
export type DocumentRejectReason =
  | 'legacy_format'
  | 'unsupported_format'
  | 'no_text_layer'
  | 'empty_document'
  | 'file_too_large'
  | 'decompression_limit'
  | 'quota_exceeded'
  | 'timeout'
  | 'format_mismatch'
  | 'parse_failed';

export interface DocumentStructure {
  /** 页数（PDF 有；pptx/xlsx 用 slides/sheets；docx 无页概念则为 null）。 */
  pageCount: number | null;
  slideCount: number;
  sheetCount: number;
  headingCount: number;
  tableCount: number;
  listCount: number;
  paragraphCount: number;
  chunkCount: number;
}

export interface DocumentAnchor {
  /** 该锚点所属章节标题（officeparser 的 closestHeading），可被路径里程碑直接引用核对。 */
  heading: string;
  /** 页码 / 幻灯片号 / 工作表名，取其一。 */
  location: string;
  /** 锚点正文前 80 字，供人工核对。 */
  preview: string;
}

export interface ParsedDocument {
  status: DocumentParseStatus;
  ext: string;
  format: string;
  charCount: number;
  structure: DocumentStructure;
  anchors: DocumentAnchor[];
  markdown: string;
  warnings: string[];
  rejectReason?: DocumentRejectReason;
  /** 面向用户的中文说明（成功时为空）。 */
  message?: string;
}

/** 取小写扩展名（含点）；无扩展名返回空串。 */
export function getDocumentExt(filename: string): string {
  const base = String(filename || '').split(/[\\/]/).pop() || '';
  const index = base.lastIndexOf('.');
  return index > 0 ? base.slice(index).toLowerCase() : '';
}

/** 判定扩展名的支持档位。 */
export function classifyDocumentExtension(ext: string): DocumentSupport {
  const normalized = String(ext || '').toLowerCase();
  if ((SUPPORTED_DOCUMENT_EXTS as readonly string[]).includes(normalized)) return 'supported';
  if ((LEGACY_DOCUMENT_EXTS as readonly string[]).includes(normalized)) return 'legacy';
  return 'unsupported';
}

const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const RTF_MAGIC = Buffer.from('{\\rtf', 'ascii');
const PDF_MAGIC = Buffer.from('%PDF-', 'ascii');
const OLE2_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

function startsWithMagic(buffer: Buffer, magic: Buffer): boolean {
  return buffer.byteLength >= magic.byteLength && buffer.subarray(0, magic.byteLength).equals(magic);
}

/** UTF-16 BOM（LE: FF FE / BE: FE FF）：文本文件含 NUL 但仍是合法纯文本（Windows 记事本“Unicode”）。 */
function hasUtf16Bom(buffer: Buffer): boolean {
  return buffer.byteLength >= 2
    && ((buffer[0] === 0xff && buffer[1] === 0xfe) || (buffer[0] === 0xfe && buffer[1] === 0xff));
}

/** 文本类扩展名：二进制内容（含 NUL）不允许伪装成 txt/md/csv/html 进解析器 */
function looksBinary(buffer: Buffer): boolean {
  // UTF-16 BOM 文本天然含 NUL，不能按含 NUL 判二进制（T7-03）。
  if (hasUtf16Bom(buffer)) return false;
  const sample = buffer.subarray(0, Math.min(buffer.byteLength, 512));
  return sample.includes(0x00);
}

/**
 * 纯文本解码（T7-03）：按 BOM 识别 UTF-16LE/BE 与 UTF-8 BOM；非法 UTF-8 时回退 GBK。
 * 返回去掉 BOM 的字符串；旧实现只走 UTF-8，会把 UTF-16 文本判成二进制、把 GBK 中文解成乱码。
 */
export function decodePlainTextBuffer(buffer: Buffer): string {
  if (!Buffer.isBuffer(buffer) || buffer.byteLength === 0) return '';
  if (buffer.byteLength >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.subarray(2).toString('utf16le').replace(/^\uFEFF/, '');
  }
  if (buffer.byteLength >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    // Node 无 utf16be 解码：两两交换字节后按 utf16le 读。
    const body = Buffer.from(buffer.subarray(2));
    for (let i = 0; i + 1 < body.length; i += 2) {
      const swapped = body[i];
      body[i] = body[i + 1];
      body[i + 1] = swapped;
    }
    return body.toString('utf16le').replace(/^\uFEFF/, '');
  }
  const utf8 = buffer.toString('utf8').replace(/^\uFEFF/, '');
  if (!utf8.includes('\uFFFD')) return utf8;
  // 非法 UTF-8 字节序列：中文文本常见 GBK/GB18030；TextDecoder 不可用时回退原 UTF-8（含替换符）。
  try {
    return new TextDecoder('gbk').decode(buffer).replace(/^\uFEFF/, '');
  } catch {
    return utf8;
  }
}

/**
 * 扩展名与内容魔数是否明显不符（上传前的低成本防线）。
 *
 * 目的不是完整文件类型识别，而是拦住最常见的伪装/损坏：`.docx` 里其实是一段 HTML、
 * `.pdf` 其实是文本、`.txt` 其实是二进制。真正能否解析仍由 officeparser 决定。
 * 不认识的扩展名一律放行给上层 classifyDocumentExtension 处理。
 */
export function detectDocumentFormatMismatch(buffer: Buffer | null | undefined, ext: string): boolean {
  if (!Buffer.isBuffer(buffer) || buffer.byteLength === 0) return false;
  const normalized = String(ext || '').toLowerCase();
  switch (normalized) {
    case '.pdf':
      return !startsWithMagic(buffer, PDF_MAGIC);
    case '.docx':
    case '.pptx':
    case '.xlsx':
    case '.epub':
      return !startsWithMagic(buffer, ZIP_MAGIC);
    case '.rtf':
      return !startsWithMagic(buffer, RTF_MAGIC);
    case '.html':
    case '.htm':
    case '.csv':
    case '.txt':
    case '.md':
    case '.markdown':
      return looksBinary(buffer);
    case '.doc':
    case '.ppt':
    case '.xls':
      // legacy 格式本就会被拒；内容不是 OLE2 说明连老格式都不是
      return !startsWithMagic(buffer, OLE2_MAGIC);
    default:
      return false;
  }
}

/** 面向用户的拒收文案（单点，前端可直接展示）。 */
export function rejectMessageFor(reason: DocumentRejectReason): string {
  switch (reason) {
    case 'legacy_format':
      return '暂不支持 .doc / .ppt / .xls 老格式，请用 Word / PowerPoint / Excel 另存为 .docx / .pptx / .xlsx 后重试';
    case 'unsupported_format':
      return '仅支持文本型文件：PDF、Word(.docx)、PPT(.pptx)、Excel(.xlsx)、TXT、Markdown、CSV、RTF、EPUB';
    case 'no_text_layer':
      return '这份文件没有可提取的文本（多为扫描件或图片型 PDF），暂时读不了；请先转成可选中文字的版本，或直接把内容粘贴进来';
    case 'empty_document':
      return '这份文件几乎是空的，没读到可用内容';
    case 'file_too_large':
      return `文件太大，单个文件不超过 ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)} MB`;
    case 'decompression_limit':
      return '文件内部结构过大（解压后内容或条目数超出限制），已拒绝处理；请精简/压缩文件后重试';
    case 'format_mismatch':
      return '文件内容与扩展名不符（可能被改过后缀或已损坏），请确认文件类型后重新上传';
    case 'quota_exceeded':
      return '资料库空间不足，请先删除一些旧资料再上传';
    case 'timeout':
      return '文件解析超时，请换一份文件或直接把内容粘贴进来';
    case 'parse_failed':
    default:
      return '文件解析失败，请换一份文件或直接把内容粘贴进来';
  }
}

/** 课件型 PDF 放行下限：总字数 ≥300、页均 ≥40、且稀疏页（<20 字）占比 ≤50%。 */
export const SLIDE_PDF_MIN_TOTAL_CHARS = 300;
export const SLIDE_PDF_MIN_CHARS_PER_PAGE = 40;
export const SLIDE_PDF_SPARSE_PAGE_CHARS = 20;
export const SLIDE_PDF_MAX_SPARSE_PAGE_RATIO = 0.5;

/**
 * 文本层闸门（纯函数，单测锚点）：判断抽取结果是否够得上「文本型」。
 * 未知页数（docx 等）时只按绝对下限判定——**未知不等于最小**，不额外收紧。
 * 2026-12-26 课件型 PDF 优化：提供 `pageCharCounts` 时，区分「扫描件（大量空白/极稀疏页）」
 * 与「PPT 导出的课件 PDF（多数页都有 40–95 字要点）」，避免误杀合法课件 PDF。
 */
export function evaluateTextLayer(input: {
  charCount: number;
  pageCount: number | null;
  pageCharCounts?: number[] | null;
}): { ok: boolean; reason?: DocumentRejectReason; isSlidePdf?: boolean } {
  const charCount = Math.max(0, Math.floor(Number(input.charCount) || 0));
  if (charCount < MIN_TOTAL_CHARS) return { ok: false, reason: 'empty_document' };
  const pageCount = Number(input.pageCount || 0);
  if (pageCount > 0 && charCount / pageCount < MIN_CHARS_PER_PAGE) {
    const perPage = Array.isArray(input.pageCharCounts) ? input.pageCharCounts : null;
    if (
      perPage
      && perPage.length >= 2
      && charCount >= SLIDE_PDF_MIN_TOTAL_CHARS
      && charCount / pageCount >= SLIDE_PDF_MIN_CHARS_PER_PAGE
    ) {
      const sparsePages = perPage.filter((n) => (Number(n) || 0) < SLIDE_PDF_SPARSE_PAGE_CHARS).length;
      if (sparsePages / perPage.length <= SLIDE_PDF_MAX_SPARSE_PAGE_RATIO) {
        return { ok: true, isSlidePdf: true };
      }
    }
    return { ok: false, reason: 'no_text_layer' };
  }
  return { ok: true };
}

/**
 * 页均字符闸门的格式分档（纯函数，单测锚点；2026-11-22 外部评审切口 A）：
 * 只有 PDF 把真实页数交给页均闸门（扫描件误判的主战场）；pptx/xlsx 的「页」是
 * 幻灯片/工作表——教学课件一页常只有标题+3~5 个短要点，页均 40~80 字非常常见，
 * 拿 100/页去卡会成批误杀合法文件，故不参与页均口径，回退 null（只按整篇下限判）。
 */
export function gatePageCountForFormat(input: {
  ext: string;
  pageCount: number | null;
  slideCount: number;
  sheetCount: number;
}): number | null {
  const pageCount = Number(input.pageCount || 0);
  if (String(input.ext || '').toLowerCase() === '.pdf' && pageCount > 0) return pageCount;
  return null;
}

/** 「像正文」判定的最短长度（剥掉 markdown 记号后剩下的文字）。 */
export const MIN_PROSE_CHARS = 6;

/** 去掉行首的列表/引用/标题/缩进标记（含 mediawiki 的 `:` 缩进）。 */
export function stripLineMarkers(line: string): string {
  return String(line ?? '').replace(/^[#>*\-\s:]+/, '').trim();
}

/** 网页样板/元数据行（不是知识内容）：纯 URL、来源行、日期、署名统计行。 */
const BOILERPLATE_LINE_RES: RegExp[] = [
  /^https?:\/\/\S+$/i,
  /^(来源|出处|原文链接|source)\s*[:：]/i,
  /^\d{4}\s*[-/年]\s*\d{1,2}/,
  /^(原创|作者|编辑|责编|发布|浏览|阅读|时间|日期|更新时间)\s*[:：]/,
  /^(进入词条|全站搜索|当前位置|联系电话|联系|客服|版权|备案|京ICP|沪ICP|粤ICP)/i,
  /^(copyright|all rights reserved|©)/i,
];

/** 明确是样板的关键词（出现在行内即判样板：联系方式、关注引导、备案号）。 */
const BOILERPLATE_KEYWORD_RE = /(公众号|客服微信|扫码关注|长按识别|版权所有|all rights reserved|京ICP备|沪ICP备|粤ICP备|公网安备|换绑)/i;

/** 目录行（含全角空格/点线连页码，如 `（一）身心状况   4`）：不得进入正文要点或引文。 */
const PROSE_TOC_LINE_RE = /(?:\.{3,}|…{2,}|·{3,}|[\s\u3000]{3,})\s*\d{1,4}\s*$/;

/**
 * 是否是「像正文」的一行：剥掉链接/图片/URL 与 markdown 记号后，仍要有足够文字。
 *
 * 两处共用（单点）：
 *   - 解析器：Markdown 章节的**正文预览**（预览会变成下游的可核对引文）；
 *   - 资料包：无锚点/锚点不足时的**回退切片**。
 * 目的：网页另存的语料里，导航、来源、日期、署名会排在最前；若不过滤，
 * 它们会挤掉真正的章节与要点，引用核对只能在样板文本上"通过"。
 */
export function isProseTextLine(line: string): boolean {
  const bare = stripLineMarkers(line);
  if (!bare) return false;
  // 图片开头的行基本是图标/配图，不是知识内容
  if (bare.startsWith('![')) return false;
  if (BOILERPLATE_LINE_RES.some((re) => re.test(bare))) return false;
  if (BOILERPLATE_KEYWORD_RE.test(bare)) return false;
  if (PROSE_TOC_LINE_RE.test(bare)) return false;
  // 关键：**链接文字不计入正文长度**。导航行常是「当前位置：[首页](/)」这种形态，
  // 若把链接文字算进去就会被误判成正文；正文只算链接/图片/URL 之外的部分。
  const outsideLinks = bare
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[`*_>#|~=+[\]()-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return outsideLinks.length >= MIN_PROSE_CHARS;
}

const PDF_STANDALONE_PAGE_NO_RE = /^(?:[-—–\s]*第?\s*\d{1,4}\s*(?:页|\/\s*\d{1,4})?\s*[-—–\s]*|page\s+\d{1,4}(?:\s+of\s+\d{1,4})?)$/i;
const CJK_CHAR_END_RE = /[\u4e00-\u9fff]$/;
const CJK_CHAR_START_RE = /^[\u4e00-\u9fff]/;
const HEADING_OR_LIST_START_RE = /^(?:#{1,6}\s|[-*+•·]\s|\d+[.、)）]\s*|第[一二三四五六七八九十百零〇\d]+[篇章节讲]|[一二三四五六七八九十]+[、.．]|[（(][一二三四五六七八九十\d]+[）)])/;

function stripPdfControlChars(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if ((code <= 0x08) || code === 0x0b || code === 0x0c || (code >= 0x0e && code <= 0x1f) || code === 0x7f) {
      continue;
    }
    out += text[i];
  }
  return out;
}

/**
 * 轻量 PDF 抽取正文清洗（2026-12-26）：
 * 1) 剥离控制字符与每页重复出现的页眉/页脚（短行 ≤60 字且重复 ≥4 次）与孤立页码行；
 * 2) 修复中文句中硬断行（前一行以汉字结尾且非短标题、下一行以汉字开头且非标题/列表），
 *    避免截断词句破坏语义分块与逐字引文。
 */
export function cleanPdfExtractedMarkdown(markdown: string): {
  text: string;
  strippedLines: number;
  joinedBreaks: number;
} {
  const source = stripPdfControlChars(String(markdown || '').replace(/\r\n?/g, '\n'));
  if (!source.trim()) return { text: source, strippedLines: 0, joinedBreaks: 0 };

  const lines = source.split('\n');
  const freq = new Map<string, number>();
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 60) continue;
    if (HEADING_OR_LIST_START_RE.test(trimmed)) continue;
    freq.set(trimmed, (freq.get(trimmed) || 0) + 1);
  }
  const repeatedNoise = new Set<string>();
  for (const [line, count] of freq) {
    if (count >= 4) repeatedNoise.add(line);
  }

  let strippedLines = 0;
  const filtered: string[] = [];
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (trimmed && (repeatedNoise.has(trimmed) || PDF_STANDALONE_PAGE_NO_RE.test(trimmed))) {
      strippedLines += 1;
      continue;
    }
    filtered.push(raw);
  }

  let joinedBreaks = 0;
  const merged: string[] = [];
  for (const raw of filtered) {
    const prev = merged.length > 0 ? merged[merged.length - 1] : null;
    const prevTrim = prev?.trim() ?? '';
    const currTrim = raw.trim();
    if (
      prev !== null
      && prevTrim.length >= 18
      && currTrim.length > 0
      && CJK_CHAR_END_RE.test(prevTrim)
      && CJK_CHAR_START_RE.test(currTrim)
      && !HEADING_OR_LIST_START_RE.test(prevTrim)
      && !HEADING_OR_LIST_START_RE.test(currTrim)
    ) {
      merged[merged.length - 1] = `${prevTrim}${currTrim}`;
      joinedBreaks += 1;
      continue;
    }
    merged.push(raw);
  }

  return {
    text: merged.join('\n').replace(/\n{3,}/g, '\n\n').trim(),
    strippedLines,
    joinedBreaks,
  };
}
