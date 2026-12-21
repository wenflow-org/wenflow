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

/** 章节锚点：officeparser chunks 带 closestHeading + 页码/幻灯片号/工作表名。 */
function extractAnchors(chunks: unknown, pageLabels?: ReadonlyMap<number, string>): DocumentAnchor[] {
  if (!Array.isArray(chunks)) return [];
  const anchors: DocumentAnchor[] = [];
  for (const chunk of chunks) {
    if (!chunk || typeof chunk !== 'object') continue;
    const record = chunk as Record<string, unknown>;
    const meta = (record.metadata && typeof record.metadata === 'object')
      ? (record.metadata as Record<string, unknown>)
      : {};
    const heading = String(meta.closestHeading || '').trim();
    const location = resolveAnchorLocation(meta, pageLabels);
    const text = String(record.text || '').trim();
    if (!text) continue;
    anchors.push({
      heading: heading || '（无标题）',
      location: location || '',
      preview: text.slice(0, 80),
    });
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
    // Markdown 从 ATX 标题建锚点；其余纯文本保持无锚点（下游 pack 回退到正文行）
    const anchors = isMarkdownExt(ext) ? extractMarkdownAnchors(text) : [];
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
  // S-6：ZIP 解压上限 + 超时主动 abort（officeparser v8 在解压/页间检查 abortSignal）。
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
    ast = (await withTimeout(parseOffice(file, parseConfig), PARSE_TIMEOUT_MS, abortController)) as AstLike;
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

  let markdown = '';
  try {
    markdown = unwrapToResult(await withTimeout(Promise.resolve(ast?.to?.('md')), PARSE_TIMEOUT_MS, abortController));
  } catch {
    markdown = '';
  }
  if (!markdown) {
    try {
      markdown = unwrapToResult(await withTimeout(Promise.resolve(ast?.to?.('text')), PARSE_TIMEOUT_MS, abortController));
    } catch {
      markdown = '';
    }
  }

  let anchors: DocumentAnchor[] = [];
  try {
    const chunks = await withTimeout(Promise.resolve(ast?.to?.('chunks')), PARSE_TIMEOUT_MS, abortController);
    anchors = extractAnchors(
      (chunks as Record<string, unknown>)?.value ?? chunks,
      collectPdfPageLabels(ast?.content)
    );
  } catch {
    anchors = [];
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
  const structure: DocumentStructure = {
    pageCount,
    slideCount: counts.slide || 0,
    sheetCount: counts.sheet || 0,
    headingCount: counts.heading || 0,
    tableCount: counts.table || 0,
    listCount: counts.list || 0,
    paragraphCount: counts.paragraph || 0,
    chunkCount: anchors.length,
  };

  // 文本层闸门格式分档（2026-11-22 外部评审切口 A）：页均 ≥100 只对 PDF 生效——扫描件误判的
  // 痛点在图片型 PDF；教学 pptx 一页常只有标题+3~5 个短要点（页均 40~80 字）、xlsx 工作表密度
  // 更低，拿「页均」卡它们会成批误杀合法课件。pptx/xlsx/docx/txt 统一只按整篇 ≥MIN_TOTAL_CHARS
  // 判；slide/sheet 数仍进 structure 供展示与锚点，不参与闸门。
  const evaluated = evaluateTextLayer({
    charCount: markdown.length,
    pageCount: gatePageCountForFormat({ ext, pageCount, slideCount: structure.slideCount, sheetCount: structure.sheetCount }),
  });
  if (!evaluated.ok) {
    return { ...reject(ext, evaluated.reason as DocumentRejectReason, format), warnings };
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
