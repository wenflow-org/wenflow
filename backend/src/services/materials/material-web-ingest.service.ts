/**
 * 联网资料入库（活的 path 批次 A，2026-09-24）。
 *
 * 把联网采集抓到的正文变成用户资料库里的**正式资料**（与上传附件同构）：
 *   - path 重建直接读库，零重采集；
 *   - extractSectionWindow 对它同样生效（「网络资料：域名」从跳链接升级为点开直达章节）；
 *   - path-material-brief 走 listMaterials 的既有惰性管线自动覆盖。
 *
 * 设计约束：
 *   - 走 parseDocument('.md') 复用文本闸门 + 锚点抽取（与上传同一套确定性解析）；
 *   - 入库前**洗掉抓取痕迹**：抓回来的 markdown 带着整页英文元数据头（Issued / Issuer /
 *     Body (Chinese) 十几行）与「整章挤一行」的正文，不清洗会污染锚点、切片与展示
 *     （2026-11-06 真机《党政机关公文处理工作条例》：英文 H1 被当成第一章，
 *     5752 字长行把 8 章硬切成 6 块、块标题是行内碎片）；
 *   - 入库前**恢复章节结构**：抓取 provider 常返回扁平文本（无 ATX 标题），不补的话
 *     锚点恒为空、path 资料包只能读开头（2026-10-17 真机：50 份里 48 份如此）；
 *   - URL 规范化去重：同一来源同一用户只存一份（刷新 fetchedAt，不堆副本）；
 *   - 文本 160K 截断（与分块上限 200 块 × ~900 字对齐；存储帽之上再收紧，控库膨胀）；
 *   - fail-open：任何失败返回 null，由调用方记 note，绝不阻塞采集主流程。
 */
import crypto from 'crypto';
import { logger } from '../../utils/logger';
import { parseDocument } from './document-parser';
import { MAX_MATERIAL_CHUNKS, chunkMaterialMarkdown } from './material-chunker';
import { listMaterials, readMaterial, updateRecord, writeMaterial, type MaterialRecord } from './material-store';
import type { MaterialGateVerdict } from './material-quality-gate';
import { warmMaterialVectorIndex } from './material-semantic.service';
import { normalizeWebTextStructure } from './material-web-structure';
import { sanitizeWebMaterialText } from './material-web-clean';

/**
 * 联网正文入库上限（字符）。
 * 2026-10-17：100K → 160K。原上限让 18 份长文在入库时就丢尾（语义层也救不回来）；
 * 160K ≈ 200 块（MAX_MATERIAL_CHUNKS）× 900 字预算，再长也只是撞分块上限、不再是"截断即丢"。
 */
const MAX_WEB_TEXT_CHARS = 160_000;

export interface IngestWebMaterialInput {
  userId: string;
  /** 来源页 URL（抓取最终 URL 优先）。 */
  url: string;
  /** 资料名（展示用；优先页面标题，回退 need.title）。 */
  title: string;
  /** 抓取到的正文（markdown 或纯文本）。 */
  text: string;
  /**
   * 页面发布时间（ISO，可空；2026-11-23 切口④）：搜索 Provider 拿到才填，
   * **绝不拿抓取时间冒充发布时间**。
   */
  publishedAt?: string | null;
  /** 入库前质量门的判决（可选）：有则随记录持久化，供自动选材链复用。 */
  quality?: MaterialGateVerdict | null;
}

export interface IngestWebMaterialResult {
  record: MaterialRecord;
  /** true=命中 URL 去重，返回的是库中既有记录（本次只刷新了 fetchedAt）。 */
  deduped: boolean;
}

/**
 * 渠道跟踪参数（utm_* / 广告点击 id）：不影响页面内容，只制造同一页面的重复记录。
 * 白名单式剔除——业务查询参数（如 ?id=、?page=）必须保留，否则会误伤详情页。
 */
const TRACKING_QUERY_PARAM_RE = /^(utm_[a-z0-9_]+|gclid|dclid|fbclid|msclkid|yclid|_hsenc|_hsmi|ref_src|ref_url)$/i;

function stripTrackingQueryParams(params: URLSearchParams): string {
  const kept = new URLSearchParams();
  for (const [key, value] of params) {
    if (!TRACKING_QUERY_PARAM_RE.test(key)) kept.append(key, value);
  }
  const text = kept.toString();
  return text ? `?${text}` : '';
}

/** URL 规范化：小写 host、去 hash、去尾斜杠、去渠道跟踪参数——同一页面的琐碎变体归一。 */
export function normalizeSourceUrl(url: string): string {
  const raw = String(url || '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    parsed.hash = '';
    const path = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, '') : parsed.pathname;
    return `${parsed.protocol}//${parsed.host.toLowerCase()}${path}${stripTrackingQueryParams(parsed.searchParams)}`;
  } catch {
    return raw;
  }
}

/** 标题归一（库优先查找用）：去书名号/括号/空白/连字符变体、小写——「《指南》」与「指南全文」可对上。 */
export function normalizeTitleForMatch(title: string): string {
  return String(title || '')
    .toLowerCase()
    .replace(/[《》〔〕\s（）()【】[\]—–\-·、，,。.：:；;"'「」]/g, '');
}

/** 按 sourceUrl 精确查找库中联网记录（教学引用取回 / 备课补采去重用）。 */
export function findWebRecordBySourceUrl(userId: string, url: string): MaterialRecord | null {
  const userIdTrimmed = String(userId || '').trim();
  const normalized = normalizeSourceUrl(url);
  if (!userIdTrimmed || !normalized) return null;
  return listMaterials(userIdTrimmed).find(
    (record) => record.origin === 'web' && normalizeSourceUrl(String(record.sourceUrl || '')) === normalized
  ) || null;
}

/**
 * 库优先查找（path 重建零重采）：按 need 标题在用户库里找已入库的联网资料。
 * 归一后完全相等，或较长标题包含较短标题且长度覆盖率 ≥ 0.55（防 `"HTTP"` / `"线代"` 短词误命中不相关网页）。
 */
export function findWebRecordByTitle(userId: string, title: string): MaterialRecord | null {
  const userIdTrimmed = String(userId || '').trim();
  const needle = normalizeTitleForMatch(title);
  if (!userIdTrimmed || !needle) return null;
  let best: { record: MaterialRecord; ratio: number } | null = null;
  for (const record of listMaterials(userIdTrimmed)) {
    if (record.origin !== 'web') continue;
    const haystack = normalizeTitleForMatch(record.name);
    if (!haystack) continue;
    if (haystack === needle) return record;
    const minLen = Math.min(haystack.length, needle.length);
    const maxLen = Math.max(haystack.length, needle.length);
    if (minLen < 4) continue;
    if (!haystack.includes(needle) && !needle.includes(haystack)) continue;
    const ratio = minLen / maxLen;
    if (ratio < 0.55) continue;
    if (!best || ratio > best.ratio) best = { record, ratio };
  }
  return best?.record ?? null;
}

/**
 * 把联网正文落成用户库里的一份资料。已存在同 URL 记录 → 刷新 fetchedAt 并返回既有记录。
 * 返回 null = 入库失败（正文过短被闸门拒收等），调用方 fail-open。
 */
export async function ingestWebMaterial(input: IngestWebMaterialInput): Promise<IngestWebMaterialResult | null> {
  const userId = String(input?.userId || '').trim();
  const url = normalizeSourceUrl(input?.url);
  const title = String(input?.title || '').trim().slice(0, 200) || '联网资料';
  const text = String(input?.text || '');
  if (!userId || !url || !text.trim()) return null;

  // --- 去重：同用户同 URL 只存一份 ---
  const existing = listMaterials(userId).find(
    (record) => record.origin === 'web' && normalizeSourceUrl(String(record.sourceUrl || '')) === url
  );
  if (existing) {
    const updated = updateRecord(userId, existing.id, {
      fetchedAt: new Date().toISOString(),
      ...(input.quality && !existing.quality ? { quality: input.quality } : {}),
    });
    return updated ? { record: updated, deduped: true } : null;
  }

  // --- 清洗抓取痕迹 + 截断 + 结构恢复 + 复用上传解析（文本闸门 + 锚点） ---
  // 先洗再截：英文元数据头（实测 13 行，含整行英文 H1）不该占截断额度，更不该变成锚点
  const cleaned = sanitizeWebMaterialText(text);
  const overLong = cleaned.text.length > MAX_WEB_TEXT_CHARS;
  const bounded = overLong
    ? `${cleaned.text.slice(0, MAX_WEB_TEXT_CHARS)}\n\n<!-- 联网正文超长，已截断：仅保留前 ${MAX_WEB_TEXT_CHARS} 字 -->`
    : cleaned.text;
  if (cleaned.strippedHeaderLines > 0) {
    logger.info('[material-web-ingest] 已剥离网页抓取头', {
      userId,
      url,
      title,
      strippedHeaderLines: cleaned.strippedHeaderLines,
      clauseBreaks: cleaned.clauseBreaks,
    });
  }
  // 扁平正文补 ATX 标题：不做这一步 anchors 恒为空，path 资料包退化成"前 24 行"（真机根因）
  const structured = normalizeWebTextStructure(bounded);
  const parsed = await parseDocument(Buffer.from(structured.markdown, 'utf-8'), 'web-source.md');
  if (parsed.status === 'rejected') return null;

  // 无内容闸门（真机发现）：采集有时抓到的是下载落地页/纯导航页——正文全是面包屑与元信息，
  // 被样板规则过滤后**切不出任何可召回块**。这种记录入库只会占位并让语义层静默不可用，
  // 按「采集未取到内容」处理（返回 null，由调用方记 note），而不是写一条垃圾资料。
  const chunks = chunkMaterialMarkdown(parsed.markdown);
  if (chunks.length === 0) {
    logger.info('[material-web-ingest] 网页正文无可召回内容，不入库', {
      userId,
      url,
      title,
      charCount: parsed.charCount,
    });
    return null;
  }
  if (chunks.length >= MAX_MATERIAL_CHUNKS) {
    // 撞分块上限意味着正文尾部在建索引时不可见；留痕以便区分"内容没了"与"索引装不下"
    logger.warn('[material-web-ingest] 正文块数撞上限，尾部不会进入语义索引', {
      userId,
      url,
      charCount: parsed.charCount,
      chunks: chunks.length,
      maxChunks: MAX_MATERIAL_CHUNKS,
    });
  }

  const record: MaterialRecord = {
    id: crypto.randomUUID(),
    userId,
    name: title,
    ext: '.md',
    format: 'web',
    size: Buffer.byteLength(structured.markdown, 'utf-8'),
    charCount: parsed.charCount,
    structure: parsed.structure,
    anchors: parsed.anchors,
    warnings: overLong
      ? [...parsed.warnings, `联网正文超长，已截断：仅保留前 ${MAX_WEB_TEXT_CHARS} 字`]
      : parsed.warnings,
    createdAt: new Date().toISOString(),
    origin: 'web',
    sourceUrl: url,
    fetchedAt: new Date().toISOString(),
    // 发布时间与抓取时间严格分立（切口④）：Provider 没给就留空，不冒充
    publishedAt: input.publishedAt ?? null,
    ...(input.quality ? { quality: input.quality } : {}),
  };
  writeMaterial(record, parsed.markdown);
  // 后台预热向量索引（失败静默；联网资料与附件同享语义召回）
  warmMaterialVectorIndex(record, parsed.markdown);
  return { record, deduped: false };
}

/** 供采集快速直入库通道复用：按入库记录直接构建确定性资料包，免去重复 LLM 抽取。 */
export async function buildFastWebMaterialPack(userId: string, recordId: string) {
  const stored = readMaterial(userId, recordId);
  if (!stored) return null;
  const { buildPackFromMaterial } = await import('./material-pack.builder');
  return buildPackFromMaterial(stored.record, stored.markdown);
}
