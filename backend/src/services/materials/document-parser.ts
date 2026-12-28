/**
 * 上传资料解析（**只支持文本型文档**）——officeparser 抽取 + 「文本层闸门」。
 *
 * 口径（2026-09-22 定稿，与前端文案一致）：
 *   1. 只收**文本型**文件：pdf / docx / pptx / xlsx / md / txt（csv、html、rtf、epub 同路径）。
 *   2. 扫描件、图片型 PDF（**无文本层**）一律**拒收并告知**：不做 OCR、不伪造内容。
 *   3. legacy `.doc / .ppt / .xls`（OLE2 二进制）不支持，提示用户另存为 docx/pptx/xlsx。
 *   4. 输出除正文外还给**结构**（页/幻灯片/标题/表格计数）与**章节锚点**（closestHeading +
 *      页码/幻灯片号），供下游「资料画像」与「里程碑引用资料条目」的可核对性使用。
 *   5. Markdown（`.md/.markdown`）从 ATX 标题（`#`~`######`）建锚点——此前 txt/md 一律不建锚点，
 *      资料包会回退成「正文前 N 行」，网页另存的语料里排在最前的标题/来源/导航会把真正的章节挤掉
 *      （2026-09-23 四学段测试：四份 .md 语料的 pack 全是样板，引用只能引到页面标题与来源 URL）。
 *
 * 类型与纯函数契约在 `document-parser.types.ts`（那里不引解析库，可被 store / path 安全复用）。
 * 选型依据（实测）：officeparser 纯 JS、无原生依赖、无外发；结构保留与 markitdown 持平或更好
 * （pptx 标题 27/24 对 27/25），且**无文本层样本快 36 倍**（3.7s 对 133.7s）。
 */
import { parseOffice, type SupportedFileType } from 'officeparser';
import {
  MAX_ANCHORS,
  MAX_STORED_MARKDOWN_CHARS,
  MAX_TABLE_CELLS,
  MAX_UPLOAD_BYTES,
  MAX_ZIP_ENTRIES,
  PARSE_TIMEOUT_MS,
  PLAIN_TEXT_EXTS,
  classifyDocumentExtension,
  cleanPdfExtractedMarkdown,
  decodePlainTextBuffer,
  detectDocumentFormatMismatch,
  resolveMaxUncompressedBytes,
  evaluateTextLayer,
  gatePageCountForFormat,
  getDocumentExt,
  isProseTextLine,
  rejectMessageFor,
  type DocumentAnchor,
  type DocumentRejectReason,
  type DocumentStructure,
  type ParsedDocument,
} from './document-parser.types';
import { normalizeWebTextStructure } from './material-web-structure';

export * from './document-parser.types';

interface AstLike {
  type?: string;
  content?: unknown;
  warnings?: unknown;
  to?: (format: string) => Promise<unknown>;
}

/** 递归统计 AST 节点类型（content/children 两种容器都覆盖）。 */
function countNodeTypes(node: unknown, acc: Record<string, number>): Record<string, number> {
  if (!node || typeof node !== 'object') return acc;
  if (Array.isArray(node)) {
    for (const child of node) countNodeTypes(child, acc);
    return acc;
  }
  const record = node as Record<string, unknown>;
  if (typeof record.type === 'string') {
    acc[record.type] = (acc[record.type] || 0) + 1;
  }
  if (Array.isArray(record.children)) countNodeTypes(record.children, acc);
  return acc;
}

/** 取出 to() 的返回值（不同格式可能返回字符串或 { value } 信封）。 */
function unwrapToResult(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record.value === 'string') return record.value;
  }
  return '';
}

/**
 * PDF 的「物理页序号 → 页标签」映射（officeparser 把 getPageLabels() 写在 page 节点 metadata.pageLabel）。
 * 带封面/目录的 PDF 常见「物理第 3 页 = 印刷页码 1」，只报物理页码就是错位。
 */
export function collectPdfPageLabels(astContent: unknown): Map<number, string> {
  const labels = new Map<number, string>();
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    const record = node as Record<string, unknown>;
    const meta = record.metadata as Record<string, unknown> | undefined;
    if (record.type === 'page' && meta && typeof meta.pageNumber === 'number') {
      const label = typeof meta.pageLabel === 'string' ? meta.pageLabel.trim() : '';
      if (label) labels.set(meta.pageNumber, label);
    }
    if (record.children) walk(record.children);
  };
  walk(astContent);
  return labels;
}

/** 从 chunk metadata 解析锚点位置：PDF 优先用印刷页标签，再回退物理页码/幻灯片/工作表。 */
export function resolveAnchorLocation(
  meta: Record<string, unknown>,
  pageLabels?: ReadonlyMap<number, string>
): string {
  if (typeof meta.pageNumber === 'number' && pageLabels?.has(meta.pageNumber)) {
    return String(pageLabels.get(meta.pageNumber)).trim();
  }
  return String(
    meta.pageLabel ?? meta.pageNumber ?? meta.slideNumber ?? meta.sheetName ?? ''
  ).trim();
}

/** 统计 PDF 每页的字符数，供文本层闸门区分「扫描件」与「PPT 导出的课件 PDF」。 */
export function collectPdfPageCharCounts(astContent: unknown): number[] {
  const counts: number[] = [];
  const textChars = (node: unknown): number => {
    if (!node || typeof node !== 'object') return 0;
    if (Array.isArray(node)) return node.reduce((sum, child) => sum + textChars(child), 0);
    const record = node as Record<string, unknown>;
    let total = typeof record.text === 'string' ? record.text.trim().length : 0;
    if (Array.isArray(record.children)) total += textChars(record.children);
    return total;
  };
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    const record = node as Record<string, unknown>;
    if (record.type === 'page') {
      counts.push(textChars(record.children));
      return;
    }
    if (record.children) walk(record.children);
  };
  walk(astContent);
  return counts;
}

/** 章节锚点：officeparser chunks 带 closestHeading + 页码/幻灯片号/工作表名。
 * 2026-12-26：按 (heading, location) 归并相邻同节块，避免百页教材前 40 页就把 MAX_ANCHORS=500 打满；
 * 同节预览优先挑通过 isProseTextLine 的正文行。 */
function extractAnchors(chunks: unknown, pageLabels?: ReadonlyMap<number, string>): DocumentAnchor[] {
  if (!Array.isArray(chunks)) return [];
  const anchors: DocumentAnchor[] = [];
  for (const chunk of chunks) {
    if (!chunk || typeof chunk !== 'object') continue;
    const record = chunk as Record<string, unknown>;
    const meta = (record.metadata && typeof record.metadata === 'object')
      ? (record.metadata as Record<string, unknown>)
      : {};
    const heading = String(meta.closestHeading || '').trim() || '（无标题）';
    const location = resolveAnchorLocation(meta, pageLabels) || '';
    const text = String(record.text || '').trim();
    if (!text) continue;
    const proseLine = text.split(/\r?\n/).map((line) => line.trim()).find((line) => isProseTextLine(line));
    const preview = (proseLine || text).slice(0, 80);
    const prev = anchors.length > 0 ? anchors[anchors.length - 1] : null;
    if (prev && prev.heading === heading && prev.location === location) {
      if (!isProseTextLine(prev.preview) && proseLine) {
        prev.preview = proseLine.slice(0, 80);
      }
      continue;
    }
    anchors.push({ heading, location, preview });
    if (anchors.length >= MAX_ANCHORS) break;
  }
  return anchors;
}

/** Markdown ATX 标题（`#` ~ `######`），尾部可带闭合 `#`。 */
const MARKDOWN_HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*\s*$/;

/** 仅 Markdown 扩展名走标题锚点（ATX 标题语义确定，不会把 `# 注释` 误当章节）。 */
function isMarkdownExt(ext: string): boolean {
  return ext === '.md' || ext === '.markdown';
}

/**
 * 从标题下正文里挑**第一段像正文的行**（样板过滤见 `isProseTextLine`）。
 * 返回**原行**（不剥 markdown 记号）——引文要逐字可回溯到原文。
 */
function firstProseLine(lines: string[]): string {
  for (const raw of lines) {
    const trimmed = String(raw || '').trim();
    if (!trimmed || MARKDOWN_HEADING_RE.test(trimmed)) continue;
    if (!isProseTextLine(trimmed)) continue;
    return trimmed;
  }
  return '';
}

/**
 * Markdown 标题锚点：把 `#`~`######` 标题与其下第一段正文切成锚点。
 *
 * 标题本身可能是链接（网页另存的 markdown 常见）：取链接文字当标题。
 * 正文预览取标题下第一段"像正文"的行；若整节只有样板（如页面标题下的"来源/导航"），
 * preview 留空 → 下游 `buildKeyPoints` 会跳过它，不会产出样板引用。
 */
function extractMarkdownAnchors(markdown: string): DocumentAnchor[] {
  const anchors: DocumentAnchor[] = [];
  let heading = '';
  let bodyLines: string[] = [];

  const flush = () => {
    if (!heading) return;
    anchors.push({ heading, location: '', preview: firstProseLine(bodyLines).slice(0, 80) });
    heading = '';
    bodyLines = [];
  };

  for (const raw of String(markdown || '').split(/\r?\n/)) {
    const match = MARKDOWN_HEADING_RE.exec(String(raw).trim());
    if (match) {
      flush();
      heading = match[2].replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').trim();
      continue;
    }
    if (heading) bodyLines.push(raw);
  }
  flush();

  return anchors.slice(0, MAX_ANCHORS);
}

function emptyStructure(): DocumentStructure {
  return {
    pageCount: null,
    slideCount: 0,
    sheetCount: 0,
    headingCount: 0,
    tableCount: 0,
    listCount: 0,
    paragraphCount: 0,
    chunkCount: 0,
  };
}

function reject(ext: string, reason: DocumentRejectReason, format = ''): ParsedDocument {
  return {
    status: 'rejected',
    ext,
    format,
    charCount: 0,
    structure: emptyStructure(),
    anchors: [],
    markdown: '',
    warnings: [],
    rejectReason: reason,
    message: rejectMessageFor(reason),
  };
}

/**
 * 超时并**主动取消**（S-6）：旧实现只 race 不取消，超时后 officeparser 的 ZIP 解压 / PDF 逐页解析
 * 仍在后台吃 CPU/内存。officeparser v8 支持 abortSignal（ZIP 解压期间、PDF 页间检查），
 * 到点先 abort 再让调用方拿到 PARSE_TIMEOUT。
 */
function withTimeout<T>(task: Promise<T>, timeoutMs: number, controller?: AbortController): Promise<T> {
  return new Promise<T>((resolve, rejectPromise) => {
    const timer = setTimeout(() => {
      try { controller?.abort(); } catch { /* ignore */ }
      rejectPromise(new Error('PARSE_TIMEOUT'));
    }, timeoutMs);
    task.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); rejectPromise(error); }
    );
  });
}

/** 从 officeparser 错误提取 ZIP 解压上限相关错误码（ZIP 炸弹命中）。 */
function decompressionLimitCode(error: unknown): string | null {
  if (!error || typeof error !== 'object') return null;
  const issue = (error as { officeIssue?: { code?: unknown } }).officeIssue;
  const code = issue && typeof issue.code === 'string' ? issue.code : '';
  return code === 'ZIP_SIZE_LIMIT_EXCEEDED' || code === 'ZIP_ENTRY_COUNT_LIMIT_EXCEEDED' ? code : null;
}

/**
 * 解析一份上传文件。**不抛异常**：一切失败都落到 `status: 'rejected'` + 用户可读 message。
 * @param file 文件内容（Buffer）或磁盘路径
 * @param filename 原始文件名（用于取扩展名）
 */
export async function parseDocument(file: Buffer | string, filename: string): Promise<ParsedDocument> {
  const ext = getDocumentExt(filename);
  const support = classifyDocumentExtension(ext);
  if (support === 'legacy') return reject(ext, 'legacy_format');
  if (support === 'unsupported') return reject(ext, 'unsupported_format');
  // 魔数闸门：拦住“改后缀”的 HTML/二进制文件，避免把伪装内容直接喂给 officeparser
  if (Buffer.isBuffer(file) && detectDocumentFormatMismatch(file, ext)) {
    return reject(ext, 'format_mismatch');
  }
  if (Buffer.isBuffer(file) && file.byteLength > MAX_UPLOAD_BYTES) return reject(ext, 'file_too_large');

  // 纯文本直读（officeparser 不接 txt/md）
  if ((PLAIN_TEXT_EXTS as readonly string[]).includes(ext)) {
    const text = Buffer.isBuffer(file) ? decodePlainTextBuffer(file) : '';
    const evaluated = evaluateTextLayer({ charCount: text.length, pageCount: null });
    if (!evaluated.ok) return reject(ext, evaluated.reason as DocumentRejectReason, 'text');
    // Markdown 从 ATX 标题建锚点；.txt 不把 `# 注释` 当标题，仅识别保守中文/编号章节结构（第X章/一、/1.2）
    let anchors: DocumentAnchor[] = [];
    if (isMarkdownExt(ext)) {
      anchors = extractMarkdownAnchors(text);
    } else {
      const sanitizedNoAtx = text
        .split(/\r?\n/)
        .map((line) => (MARKDOWN_HEADING_RE.test(line.trim()) ? '' : line))
        .join('\n');
      const recovered = normalizeWebTextStructure(sanitizedNoAtx);
      if (recovered.headings > 0) anchors = extractMarkdownAnchors(recovered.markdown);
    }
    const stored = text.slice(0, MAX_STORED_MARKDOWN_CHARS);
    return {
      status: 'ok',
      ext,
      format: 'text',
      charCount: text.length,
      structure: { ...emptyStructure(), headingCount: anchors.length, chunkCount: anchors.length },
      anchors,
      markdown: stored,
      // 截断留痕与 office 路径同口径（此前 txt/md 路径静默截断，2026-11-22 补齐）
      warnings: stored.length < text.length ? ['内容过长，已截断存储'] : [],
    };
  }

  const warnings: string[] = [];
  // S-6 + 2026-12-26：parseOffice / to('md') / to('chunks') 共用单份总截止时间（20s），
  // 避免三步各开 20s 定时器导致最坏阻塞 60s。
  const deadlineAt = Date.now() + PARSE_TIMEOUT_MS;
  const remainingTimeoutMs = () => Math.max(500, deadlineAt - Date.now());
  const abortController = new AbortController();
  const parseConfig = {
    // 扩展名已由 classifyDocumentExtension + 魔数双重确认：显式给 fileType 跳过 file-type 自动探测，
    // 否则低 decompressionLimits 下 ZIP 类型探测自身会因限额失败而退化成 IMPROPER_BUFFERS，掩盖真实原因。
    fileType: ext.replace('.', '') as SupportedFileType,
    abortSignal: abortController.signal,
    decompressionLimits: {
      maxUncompressedBytes: resolveMaxUncompressedBytes(),
      maxZipEntries: MAX_ZIP_ENTRIES,
      maxTableCells: MAX_TABLE_CELLS,
    },
  };
  let ast: AstLike;
  try {
    ast = (await withTimeout(parseOffice(file, parseConfig), remainingTimeoutMs(), abortController)) as AstLike;
  } catch (error) {
    const reason: DocumentRejectReason = error instanceof Error && error.message === 'PARSE_TIMEOUT'
      ? 'timeout'
      : decompressionLimitCode(error) ? 'decompression_limit' : 'parse_failed';
    return reject(ext, reason);
  }

  const format = typeof ast?.type === 'string' ? ast.type : ext.replace('.', '');
  let counts: Record<string, number> = {};
  try {
    counts = countNodeTypes(ast?.content, {});
  } catch {
    counts = {};
  }

  const [mdRes, chunksRes] = await Promise.all([
    withTimeout(Promise.resolve(ast?.to?.('md')), remainingTimeoutMs(), abortController)
      .then((val) => unwrapToResult(val))
      .catch(() => ''),
    withTimeout(Promise.resolve(ast?.to?.('chunks')), remainingTimeoutMs(), abortController)
      .catch(() => null),
  ]);

  let markdown = mdRes;
  if (!markdown) {
    try {
      markdown = unwrapToResult(await withTimeout(Promise.resolve(ast?.to?.('text')), remainingTimeoutMs(), abortController));
    } catch {
      markdown = '';
    }
  }

  if (format === 'pdf' && markdown) {
    const cleaned = cleanPdfExtractedMarkdown(markdown);
    if (cleaned.text) markdown = cleaned.text;
  }

  let anchors: DocumentAnchor[] = [];
  if (chunksRes) {
    try {
      anchors = extractAnchors(
        (chunksRes as Record<string, unknown>)?.value ?? chunksRes,
        collectPdfPageLabels(ast?.content)
      );
    } catch {
      anchors = [];
    }
  }

  // 无样式 Word / 扁平 PDF 结构恢复：当 AST 未识别到标题且锚点均无标题时，用保守规则补出章节锚点
  const hasRealHeading = anchors.some((anchor) => anchor.heading && anchor.heading !== '（无标题）');
  let derivedHeadingCount = counts.heading || 0;
  if (derivedHeadingCount === 0 && !hasRealHeading && markdown) {
    const recovered = normalizeWebTextStructure(markdown);
    if (recovered.headings > 0) {
      const derivedAnchors = extractMarkdownAnchors(recovered.markdown);
      if (derivedAnchors.length > 0) {
        anchors = derivedAnchors;
        derivedHeadingCount = derivedAnchors.length;
      }
    }
  }

  if (Array.isArray(ast?.warnings) && ast.warnings.length) {
    for (const warning of ast.warnings.slice(0, 5)) {
      const text = typeof warning === 'string'
        ? warning
        : String((warning as Record<string, unknown>)?.message || '');
      if (text) warnings.push(text.slice(0, 200));
    }
  }

  const pageCount = format === 'pdf' ? (counts.page || null) : null;
  const pageCharCounts = format === 'pdf' ? collectPdfPageCharCounts(ast?.content) : null;
  const structure: DocumentStructure = {
    pageCount,
    slideCount: counts.slide || 0,
    sheetCount: counts.sheet || 0,
    headingCount: derivedHeadingCount,
    tableCount: counts.table || 0,
    listCount: counts.list || 0,
    paragraphCount: counts.paragraph || 0,
    chunkCount: anchors.length,
  };

  // 文本层闸门格式分档（2026-11-22 切口 A + 2026-12-26 课件型 PDF 识别）：
  // 仅 PDF 走页均闸门；提供每页字数时自动放行 PPT 导出的课件型 PDF（多数页 40-95 字），仍拒收扫描件。
  const evaluated = evaluateTextLayer({
    charCount: markdown.length,
    pageCount: gatePageCountForFormat({ ext, pageCount, slideCount: structure.slideCount, sheetCount: structure.sheetCount }),
    pageCharCounts,
  });
  if (!evaluated.ok) {
    return { ...reject(ext, evaluated.reason as DocumentRejectReason, format), warnings };
  }
  if (evaluated.isSlidePdf) {
    warnings.push('检测到课件型 PDF（每页文字较精简），已按课件放行');
  }

  let stored = markdown;
  if (stored.length > MAX_STORED_MARKDOWN_CHARS) {
    stored = stored.slice(0, MAX_STORED_MARKDOWN_CHARS);
    warnings.push('内容过长，已截断存储');
  }

  return {
    status: 'ok',
    ext,
    format,
    charCount: markdown.length,
    structure,
    anchors,
    markdown: stored,
    warnings,
  };
}
