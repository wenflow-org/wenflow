/**
 * 资料采集编排器 Skill（外挂能力，handler-only 主接口 + 一个 LLM 抽取环节）。
 *
 * 定位（goal → path 之间的资料补齐）：
 *   用户目标常依赖外部权威资料（如《3-6 岁儿童学习与发展指南》）。LLM 只知道「有这份资料」、
 *   写不出内容，于是 path 只能编泛化套路。本 Skill 在 goal→path 之间做一次**资料采集**，
 *   落盘成「资料包 Material Pack」：path 用大纲/要点设计路径，learn 按需引用选段。
 *
 * 分工（确定性优先，LLM 只碰抽取）：
 *   1. 检索（search）：把 goal 的 needsMaterial.queries 交给 backend/src/services/search；
 *   2. 选源（rank）：去重 + 丢黑名单 + 域白名单优先 + sourceTier 分级（官方/标准 > 教材 > 权威机构 > 社区）；
 *   3. 抓取（fetch）：交 backend/src/services/fetch（ttl 缓存复用、部分成功语义、suspicious 标记）；
 *   4. 抽取（LLM）：只把「目标资料 + 一条已抓取正文」交给 prompt，抽回带引文的要点；
 *   5. 组装（deterministic）：丢弃无引文/引文不在正文中的要点，生成 provenance / coverage。
 *
 * 与既有能力的关系：不重造 search/fetch（直接用 services/search、services/fetch）；
 * 与 profile-lesson-enrich 不抢职责（那个做课后知识台账、不抓网）。
 *
 * 依赖注入边界：`MaterialCollectorDeps` 可整体替换，单测注入假 search/fetch/extract，
 * 不触达真实网络与 LLM。
 */

import { searchWeb } from '../../services/search';
import { fetchWeb } from '../../services/fetch';
import { rerankDocuments } from '../../services/embedding';
import { chunkMaterialMarkdown } from '../../services/materials/material-chunker';
import { buildFastWebMaterialPack, ingestWebMaterial as ingestWebMaterialService } from '../../services/materials/material-web-ingest.service';
import { gateMaterialDocument, type MaterialGateVerdict } from '../../services/materials/material-quality-gate';
import type { MaterialRecord } from '../../services/materials/material-store';
import type { SearchCallOptions, SearchQuery, SearchResponse, SearchResultItem } from '../../services/search/types';
import type { FetchCallOptions, FetchContentItem, FetchRequest, FetchResponse } from '../../services/fetch/types';
import { SkillDefinition, SkillExecutionResult } from '../protocol';
import { createPromptExtractor } from './extractor';
import type {
  MaterialCoverage,
  MaterialExtractionDraft,
  MaterialExtractionRequest,
  MaterialExtractor,
  MaterialKeyPoint,
  MaterialNeed,
  MaterialPack,
  MaterialPackResult,
  MaterialProvenance,
  MaterialSection,
  SourceTier,
} from './types';

export * from './types';

/** 可 mock 的 provider 边界（默认实现 = services/search + services/fetch + prompt 抽取器 + 联网入库） */
export interface MaterialCollectorProviderDeps {
  searchWeb: (query: SearchQuery, options?: SearchCallOptions) => Promise<SearchResponse>;
  fetchWeb: (request: FetchRequest, options?: FetchCallOptions) => Promise<FetchResponse>;
  extract: MaterialExtractor;
  /**
   * 联网正文入库（活的 path 批次 A）：抓到的全文落成用户资料库正式记录，
   * 返回记录 id 回填 pack.materialId——此后引用走「库资料」通道（章节取回/brief/重建复用）。
   * deduped=true 表示命中 URL 去重复用了既有记录。返回 null = 入库失败（fail-open，不影响本次 pack）。
   */
  ingestWebMaterial: (input: {
    userId: string;
    url: string;
    title: string;
    text: string;
    quality?: MaterialGateVerdict | null;
  }) => Promise<{ record: Pick<MaterialRecord, 'id' | 'name' | 'charCount'>; deduped: boolean } | null>;
  /**
   * 入库前质量闸门（决策模型判定缺陷类型/可用性/主题一致性）。
   * 返回 null = 未启用或判定失败（fail-open，按放行处理）。
   * 可选：未注入时跳过闸门（单测只需关注 search/fetch/extract）。
   */
  gateMaterial?: (
    input: { topic: string; title: string; url: string; text: string; expectedTopics?: string[] | null },
    options?: { signal?: AbortSignal }
  ) => Promise<MaterialGateVerdict | null>;
  /**
   * 长网页精排（2026-12-07）：正文超过抽取预算时，先按段落切块、用 rerank 选与目标最相关的片段，
   * 再拼成高信噪比正文交给抽取器（替代「按前 6000 字硬截断」）。
   * 未配置/失败 → 调用方回退头部截断（fail-open）。
   */
  rerank?: (input: { query: string; documents: string[] })
    => Promise<Array<{ index: number; score: number }>>;
}

/** 依赖注入别名（对外可读名） */
export type MaterialCollectorDeps = MaterialCollectorProviderDeps;

export interface MaterialCollectorOptions {
  /** 依赖注入（单测注入假 provider，不打真实网络/LLM） */
  deps?: Partial<MaterialCollectorProviderDeps>;
  /** 覆盖检索词（缺省取 need.queries，否则由 need.title/kind/publisher 生成） */
  queries?: string[];
  maxResultsPerQuery?: number;
  /** 单次最多抓取几条候选（默认 5） */
  maxSources?: number;
  /** 抓取缓存新鲜度容忍（秒，默认 24h；0 = 强制实时） */
  ttlSeconds?: number;
  /** 每源返回的相关片段数（默认 3；仅 provider 支持查询定向抽取时生效） */
  chunksPerSource?: number;
  /** 抽取深度（默认 advanced：要正文，宁可多花 1 credit；basic 更便宜但内容更少） */
  extractDepth?: 'basic' | 'advanced';
  /** 域白名单（优先级加权；strictWhitelist=true 时同时作为 search.includeDomains） */
  domainWhitelist?: string[];
  /** 追加域黑名单（内容农场等；与内置黑名单合并） */
  domainBlocklist?: string[];
  /** true = 白名单直接作为检索 includeDomains（默认 false，只做排序加权，避免白名单空结果） */
  strictWhitelist?: boolean;
  /** 期望覆盖的主题（用于 coverage.missing；缺省由 need.queries 派生） */
  expectedTopics?: string[];
  /** 引文校验（默认 true：quote 必须能在给定正文中原样找到，否则丢弃该要点） */
  verifyQuotes?: boolean;
  language?: string;
  location?: string;
  signal?: AbortSignal;
  /** 可注入时钟（测试固定 fetchedAt） */
  now?: () => Date;
  /** 资料归属用户（联网正文入库用；缺省不入库，行为与批次 A 之前一致） */
  userId?: string;
}

const DEFAULT_TTL_SECONDS = 24 * 60 * 60;
/** 查询定向抽取：每源默认取的片段数（Tavily chunks_per_source 上限 5） */
const DEFAULT_CHUNKS_PER_SOURCE = 3;

/**
 * 交给抽取器的正文上限（字符）。2026-09-22 实测：UNICEF 的《指南》全文 29,466 字——
 * 直接塞进去会让模型输出超限、JSON 被截断（"response does not contain valid JSON"）。
 * 业界做法是"先切片再按查询取相关 span"；这里先做最小确定性版本：截断 + 明示已截断。
 */
const MAX_EXTRACTION_CHARS = 6000;
/** 长文精排：段落块大小与候选上限（只影响超预算正文的选段，不改变短文行为）。 */
const EXTRACTION_RERANK_CHUNK_CHARS = 900;
const EXTRACTION_RERANK_MAX_CHUNKS = 120;

/** 文档型 URL：这些扩展名基本等同于"资料原文"（而非通知/导航页） */
const DOCUMENT_URL_SUFFIXES = ['.pdf', '.doc', '.docx', '.docm', '.odt', '.rtf', '.ppt', '.pptx', '.xls', '.xlsx', '.csv'];
/** 标题/URL 里出现这些词，说明这条更可能是"原文/附件"而不是索引页 */
const DOCUMENT_HINT_PATTERN = /(全文|原文|附件|下载|电子版|pdf|docx?|标准文本|指南全文)/i;

/**
 * 文档型来源评分（2026-09-22，P0-b）。
 *
 * 为什么需要：实测"找《3-6 岁儿童学习与发展指南》"时，排序**只看域名权威度**，
 * 结果"官方域名的【印发通知】页"压过了"非官方域的【全文 PDF】"——而我们要的恰恰是后者。
 * 业界（Perplexity）按资料类型选源；这里用确定性规则做最小版本：**文档型优先**。
 * 不惩罚非文档源（通知页可能是入口），只把"更像原文"的往前放；万一放错，
 * 抽取侧的"资料名对不上 ⇒ not_found"仍会兜住（不冒充）。
 */
/**
 * 体裁闸（2026-11-25）：教材/课标类资料需求下，研究论文、教研综述、教材对比研究一律不采。
 *
 * 实证：找「人教版高中英语必修第一册」时抓到《人教版高中英语教材的对比与传承——以必修一阅读为例》
 * （期刊 PDF），任务层把论文的「引言/结语」硬绑到句子课，课堂上下文被污染。
 * 这是**体裁判断**，不是学科/关键词白名单：需求本身就是要研究论文时（标题含研究/综述）不拦。
 */
const META_LITERATURE_PATTERN = /(教材对比|对比与传承|研究|综述|反思|探析|调研|调查|学报|期刊|Advances in|Journal of|DOI)/;
const META_LITERATURE_NEED_PATTERN = /(研究|综述|论文|文献|学报|期刊)/;

export function isMetaLiteratureSource(url: string, title: string): boolean {
  const text = `${normalizeText(title)} ${normalizeText(url)}`;
  return META_LITERATURE_PATTERN.test(text);
}

export function matchesMetaLiteratureNeed(needTitle: string): boolean {
  return META_LITERATURE_NEED_PATTERN.test(normalizeText(needTitle));
}

export function documentSourceScore(url: string, title = ''): number {
  const lowerUrl = normalizeText(url).toLowerCase();
  const lowerTitle = normalizeText(title);
  const isDocumentUrl = DOCUMENT_URL_SUFFIXES.some((suffix) => lowerUrl.split('?')[0].endsWith(suffix));
  const hasHint = DOCUMENT_HINT_PATTERN.test(lowerTitle);
  return isDocumentUrl ? 2 : hasHint ? 1 : 0;
}

const DEFAULT_MAX_SOURCES = 5;
const PRIMARY_FETCH_BATCH_SIZE = 3;
const SEARCH_QUERY_CONCURRENCY = 3;
const COLLECT_NEEDS_CONCURRENCY = 2;
const DEFAULT_MAX_RESULTS_PER_QUERY = 8;
/** 同一 host 最多入选几条候选（2026-09-26）：防同站多页占满 maxSources 名额（原注释承诺、实现缺失） */
const DEFAULT_MAX_PER_HOST = 2;

/** 来源分级权重：官方/标准 > 教材 > 权威机构 > 社区 */
const SOURCE_TIER_RANK: Record<SourceTier, number> = {
  official: 5,
  standard: 4,
  textbook: 3,
  authority: 2,
  community: 1,
  unknown: 0,
};

/** 官方（政府/监管部门）域名后缀 */
const OFFICIAL_SUFFIXES = ['.gov', '.gov.cn', '.gov.uk', '.gov.au', '.gov.hk', '.gov.tw', '.go.jp'];
/** 标准机构 */
const STANDARD_DOMAINS = ['iso.org', 'iec.ch', 'ieee.org', 'w3.org', 'ietf.org', 'rfc-editor.org', 'open-std.org', 'sac.gov.cn'];
/** 教材/高校域名后缀 */
const TEXTBOOK_SUFFIXES = ['.edu', '.edu.cn', '.ac.cn', '.ac.uk', '.edu.hk', '.edu.tw'];
/** 权威机构/期刊/官方文档 */
const AUTHORITY_DOMAINS = [
  'who.int', 'unicef.org', 'unicef.cn', 'unesco.org', 'oecd.org', 'worldbank.org', 'un.org',
  'nature.com', 'science.org', 'sciencedirect.com', 'springer.com', 'arxiv.org',
  'acm.org', 'pubmed.ncbi.nlm.nih.gov', 'moe.gov.cn', 'nhc.gov.cn',
  'developer.mozilla.org', 'mozilla.org', 'python.org', 'nodejs.org', 'typescriptlang.org',
  'react.dev', 'vuejs.org', 'kubernetes.io', 'postgresql.org', 'rust-lang.org', 'go.dev',
];
/** 社区/自媒体/百科 */
const COMMUNITY_DOMAINS = [
  'zhihu.com', 'csdn.net', 'jianshu.com', 'cnblogs.com', 'segmentfault.com',
  'medium.com', 'substack.com', 'reddit.com', 'quora.com', 'baidu.com',
  'wikipedia.org', 'bilibili.com', 'douban.com', 'github.io', 'wordpress.com',
];
/** 内置黑名单：内容农场/文档搬运站/强反爬付费墙（默认丢弃） */
const DEFAULT_BLOCKLIST = [
  'wenku.baidu.com', 'docin.com', 'doc88.com', '360doc.com', 'renrendoc.com', 'book118.com',
  'scribd.com', 'coursehero.com', 'chegg.com', 'studocu.com', 'slideshare.net',
];

function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function isHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

function hostMatchesSuffix(host: string, suffixes: string[]): boolean {
  return suffixes.some((suffix) => {
    const bare = suffix.replace(/^\./, '');
    return host === bare || host.endsWith(suffix);
  });
}

function hostMatchesDomain(host: string, domains: string[]): boolean {
  return domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

/**
 * 来源分级（确定性，按域名 + 标题线索）。
 * 顺序即优先级：官方 > 标准 > 教材 > 权威机构 > 社区 > unknown。
 */
export function classifySourceTier(url: string, title = ''): SourceTier {
  const host = hostnameOf(url);
  if (!host) return 'unknown';
  if (hostMatchesSuffix(host, OFFICIAL_SUFFIXES)) return 'official';
  if (hostMatchesDomain(host, STANDARD_DOMAINS)) return 'standard';
  if (hostMatchesSuffix(host, TEXTBOOK_SUFFIXES) || /教材|教科书|textbook/i.test(title)) return 'textbook';
  if (hostMatchesDomain(host, AUTHORITY_DOMAINS)) return 'authority';
  if (hostMatchesDomain(host, COMMUNITY_DOMAINS)) return 'community';
  return 'unknown';
}

function isBlocked(url: string, blocklist: string[]): boolean {
  const host = hostnameOf(url);
  if (!host) return true;
  return hostMatchesDomain(host, blocklist);
}

function isWhitelisted(url: string, whitelist: string[]): boolean {
  if (whitelist.length === 0) return false;
  const host = hostnameOf(url);
  return hostMatchesDomain(host, whitelist);
}

/** 排序后的候选源（附 sourceTier 供后续 provenance/pack 使用） */
export interface RankedSource extends SearchResultItem {
  sourceTier: SourceTier;
  whitelisted: boolean;
}

/**
 * 选源排序：丢非法/黑名单 → 同 URL 去重 → 白名单优先 → 硬文档（可选）→ tier 降序 → 文档线索 → 原位置。
 * 注意：这里只做**同 URL** 去重；「同 host 多页挤占名额」由 selectDiversifiedSources 在入选时截断
 * （2026-09-26 拆分：原注释承诺"同 host 只留最高优先"但实现从未做过，同站 5 页会吃光全部抓取名额）。
 * preferDocuments=false（课中补充槽语义）：跳过"硬文档优先"——补充要的是可读讲解页，不是 PDF 原文。
 */
export function rankSources(
  results: SearchResultItem[],
  options: { whitelist?: string[]; blocklist?: string[]; preferDocuments?: boolean } = {}
): RankedSource[] {
  const whitelist = (options.whitelist ?? []).map((d) => d.toLowerCase());
  const blocklist = [...DEFAULT_BLOCKLIST, ...(options.blocklist ?? [])].map((d) => d.toLowerCase());

  const seenUrls = new Set<string>();
  const candidates: RankedSource[] = [];
  for (const item of results) {
    const url = normalizeText(item?.url);
    if (!url || !isHttpUrl(url) || isBlocked(url, blocklist)) continue;
    const key = url.replace(/\/+$/, '').toLowerCase();
    if (seenUrls.has(key)) continue;
    seenUrls.add(key);
    candidates.push({
      ...item,
      url,
      sourceTier: classifySourceTier(url, item?.title),
      whitelisted: isWhitelisted(url, whitelist),
    });
  }

  const preferDocuments = options.preferDocuments !== false;
  return candidates.sort((a, b) => {
    if (a.whitelisted !== b.whitelisted) return a.whitelisted ? -1 : 1;
    // ① 硬文档（真实文件扩展名，如 .pdf）优先——"官方域名的通知页"压过"非官方域的全文 PDF"
    //    是实测要修的（见 documentSourceScore 注释）。
    const aHard = documentSourceScore(a.url, a.title) === 2;
    const bHard = documentSourceScore(b.url, b.title) === 2;
    if (preferDocuments && aHard !== bHard) return aHard ? -1 : 1;
    // ② tier 必须压过**软文档线索**：标题里出现「下载/全文」只是线索，不足以让二手汇编越过权威源。
    //    2026-09-23 I-5 实测：unknown 层的「复习题汇编(文末下载)」因标题含「下载」排到了权威课标之前。
    const tierDiff = SOURCE_TIER_RANK[b.sourceTier] - SOURCE_TIER_RANK[a.sourceTier];
    if (tierDiff !== 0) return tierDiff;
    // ③ 同 tier 内再用文档线索做 tie-break（全文/附件 > 通知/导航页）
    const docDiff = documentSourceScore(b.url, b.title) - documentSourceScore(a.url, a.title);
    if (docDiff !== 0) return docDiff;
    return (a.position ?? 0) - (b.position ?? 0);
  });
}

export function buildQueries(need: MaterialNeed, options: MaterialCollectorOptions): string[] {
  const explicit = (options.queries ?? need.queries ?? []).map(normalizeText).filter(Boolean);
  if (explicit.length > 0) return Array.from(new Set(explicit)).slice(0, 5);
  const title = normalizeText(need.title);
  const parts = [title];
  if (need.publisher) parts.push(normalizeText(need.publisher));
  if (need.kind) parts.push(normalizeText(need.kind));
  const query = parts.filter(Boolean).join(' ');
  // 无显式查询时的兜底变体（2026-09-26，P0-b 教训的检索侧对齐）：我们要的常常是"原文"，
  // 加一条「标题 + 全文」变体提升文档型候选召回，选源侧的文档型优先负责把它用好。
  // 变体词跟随标题语言（英文标题拼「全文」是语言混搭，实测检索质量差）。
  if (query && !/全文|原文/.test(query)) {
    const variantSuffix = detectQueryLanguage(title) === 'en' ? 'full text' : '全文';
    return Array.from(new Set([query, `${title} ${variantSuffix}`]));
  }
  return query ? [query] : [];
}

/**
 * 入选截断（2026-09-26）：排序完成后按序入选 maxSources 条，但同一 host 至多 maxPerHost 条。
 * 修复：rankSources 原注释承诺"同 host 只留最高优先"但实现只去重了 URL——同站多页会占满
 * maxSources 名额，把真正的第二来源挤出去（host 多样性 = 抓取/抽取的容错面）。
 * strictWhitelist（检索已限定域）时调用方应放开 cap，否则白名单内多页会被误伤。
 */
export function selectDiversifiedSources(
  ranked: RankedSource[],
  options: { maxSources?: number; maxPerHost?: number } = {}
): RankedSource[] {
  const maxSources = Math.max(0, options.maxSources ?? DEFAULT_MAX_SOURCES);
  const maxPerHost = Math.max(1, options.maxPerHost ?? DEFAULT_MAX_PER_HOST);
  const hostCounts = new Map<string, number>();
  const selected: RankedSource[] = [];
  for (const item of ranked) {
    if (selected.length >= maxSources) break;
    const host = hostnameOf(item.url);
    const used = host ? hostCounts.get(host) ?? 0 : 0;
    if (host && used >= maxPerHost) continue;
    if (host) hostCounts.set(host, used + 1);
    selected.push(item);
  }
  return selected;
}

/**
 * 检索语言缺省推断（2026-09-26）：SearchQuery.language 从前没有任何调用方传入（tinyfish/tavily
 * 都真消费该参数），中文资料的检索一直按"无语言偏好"发给上游。按标题字符构成做确定性推断：
 * CJK ≥2 → zh-CN；无 CJK 且含 ASCII 词 → en；其余不推断（交上游默认）。
 * 2026-10-26 实证修复：tinyfish 对 `language=zh` 返回不相关结果，同一 query 换 `zh-CN` 即正常
 * （短横线区域码才是合法 BCP-47 值）；tavily 对未知值按无偏好处理，`zh-CN` 不劣化。
 */
export function detectQueryLanguage(text: string): 'zh-CN' | 'en' | undefined {
  const value = normalizeText(text);
  if (!value) return undefined;
  const cjk = (value.match(/[\u4e00-\u9fff]/g) ?? []).length;
  if (cjk >= 2) return 'zh-CN';
  if (cjk === 0 && /[a-zA-Z]{3,}/.test(value)) return 'en';
  return undefined;
}

/**
 * 正文截断（带可见标记）：确定性、可预期。标记会进 prompt，抽取器据此**只就所见部分抽取**、不补全。
 */
function truncateForExtraction(text: string): string {
  if (text.length <= MAX_EXTRACTION_CHARS) return text;
  return `${text.slice(0, MAX_EXTRACTION_CHARS)}

（正文过长，已截断：仅提供前 ${MAX_EXTRACTION_CHARS} 字，后续内容未提供，不要补全）`;
}

/**
 * 抽取输入准备（2026-12-07）：超预算正文先按段落切块、用 rerank 选与目标最相关的片段，
 * 再按原文顺序拼回；精排不可用/失败时回退头部截断（fail-open，不阻塞采集）。
 *
 * 为什么不是直接硬截：抓回来的长网页（考纲/指南/手册）关键章节常在正文中后段，
 * 按前 6000 字截断会让抽取器「只读了目录和前言」，产出泛化要点。
 */
async function prepareExtractionText(input: {
  text: string;
  need: MaterialNeed;
  deps: MaterialCollectorProviderDeps;
  notes: string[];
}): Promise<string> {
  const text = String(input.text || '');
  if (text.length <= MAX_EXTRACTION_CHARS) return text;
  const query = Array.from(new Set([
    normalizeText(input.need.title),
    ...(input.need.queries ?? []).map(normalizeText),
    normalizeText(input.need.why),
  ].filter(Boolean))).join(' ');
  if (!query || !input.deps.rerank) return truncateForExtraction(text);
  try {
    const chunks = chunkMaterialMarkdown(text, {
      maxChars: EXTRACTION_RERANK_CHUNK_CHARS,
      overlapChars: 0,
      maxChunks: EXTRACTION_RERANK_MAX_CHUNKS,
    });
    if (chunks.length <= 1) return truncateForExtraction(text);
    const scored = await input.deps.rerank({ query, documents: chunks.map((chunk) => chunk.text) });
    const scoreByIndex = new Map(scored.map((item) => [item.index, item.score]));
    const ranked = chunks
      .map((chunk, index) => ({ chunk, index, score: scoreByIndex.get(index) ?? Number.NEGATIVE_INFINITY }))
      .sort((left, right) => (right.score - left.score) || (left.index - right.index));
    const picked: Array<{ chunk: (typeof chunks)[number]; index: number }> = [];
    let used = 0;
    for (const item of ranked) {
      const cost = item.chunk.text.length + 2;
      if (used + cost > MAX_EXTRACTION_CHARS) continue;
      picked.push(item);
      used += cost;
    }
    if (picked.length === 0) return truncateForExtraction(text);
    picked.sort((left, right) => left.index - right.index);
    const joined = picked.map((item) => item.chunk.text).join('\n\n');
    if (picked.length >= chunks.length) return joined;
    input.notes.push(`正文超预算，已按目标相关性节选 ${picked.length}/${chunks.length} 段（${joined.length} 字）`);
    return `${joined}

（正文过长，已按与目标的相关性节选 ${picked.length}/${chunks.length} 段；未提供的部分不要补全）`;
  } catch (error) {
    input.notes.push(`长文精排失败，回退头部截断：${errorMessage(error)}`);
    return truncateForExtraction(text);
  }
}

/**
 * 期望覆盖主题：只看检索词（options.expectedTopics 覆盖 need.queries）。
 *
 * 2026-12-07：**不再把 need.kind 计入**。kind 是资料类型（指南/标准/教材），不是主题；
 * 它几乎不可能原样出现在章节标题或要点正文里，却会稳定制造一条 missing，
 * 让所有带 kind 的采集包恒为 partial，并污染下游 completeness 投影与准入判据。
 */
export function expectedTopicsOf(need: MaterialNeed, options: MaterialCollectorOptions): string[] {
  const explicit = (options.expectedTopics ?? need.queries ?? []).map(normalizeText).filter(Boolean);
  return Array.from(new Set(explicit));
}

/** 归一化便于 substring 比对：去空白 + 统一范围连字符（3～6 / 3—6 / 3-6） + 小写 */
function normalizeForMatch(value: string): string {
  return value.replace(/\s+/g, '').replace(/[～—–－~]/g, '-').toLowerCase();
}

const BOT_WALL_PATTERNS: RegExp[] = [
  /client\s+challenge/i,
  /checking\s+your\s+browser/i,
  /enable\s+javascript\s+and\s+cookies/i,
  /just\s+a\s+moment\.{0,3}/i,
  /cloudflare\s+ray\s+id/i,
  /please\s+verify\s+you\s+are\s+(?:a\s+)?human/i,
  /attention\s+required!\s*\|\s*cloudflare/i,
  /access\s+denied[\s\S]{0,80}you\s+don't\s+have\s+permission/i,
];

/** 确定性反爬/拦截页识别（短页面命中经典挑战特征直接拦截，避免白烧 10s+ LLM 抽取）。 */
export function isLikelyBotWallPage(text: string): boolean {
  const trimmed = String(text || '').trim();
  if (!trimmed || trimmed.length > 3000) return false;
  return BOT_WALL_PATTERNS.some((re) => re.test(trimmed));
}

const EDITION_TAG_RE = /(人教版|苏教版|北师大版|沪教版|鲁科版|教科版|湘教版|译林版|外研版|统编版|部编版|冀教版|粤教版|浙教版|仁爱版)/;

/**
 * 期望主题词面覆盖判定（2026-12-26 真实压测修复）：
 * 1) 先判整串连续子串（短主题/精确术语直过）；
 * 2) 多词检索串（如 `"3-6岁儿童学习与发展指南 健康领域 身心状况"` 或 `"MDN HTTP caching Cache-Control max-age"`）
 *    拆分为有意义词元（≥2 字符），命中 ≥50%（且至少 2 个词元）即判覆盖，消除无决策模型时 100% 误杀。
 */
export function topicMatchesHaystack(topic: string, normalizedHaystack: string): boolean {
  const normalizedTopic = normalizeForMatch(topic);
  const haystack = normalizeForMatch(normalizedHaystack);
  if (!normalizedTopic || !haystack) return false;
  if (haystack.includes(normalizedTopic)) return true;
  const rawTokens = String(topic || '')
    .split(/[\s,，、；;：:|/\\()（）《》【】「」]+/)
    .map((t) => normalizeForMatch(t))
    .filter((t) => t.length >= 2);
  const uniqueTokens = Array.from(new Set(rawTokens));
  if (uniqueTokens.length < 2) return false;
  const hits = uniqueTokens.filter((token) => {
    if (haystack.includes(token)) return true;
    if (token.length >= 4 && /(?:领域|模块|部分)$/.test(token)) {
      return haystack.includes(token.slice(0, -2));
    }
    return false;
  }).length;
  return hits >= Math.max(2, Math.ceil(uniqueTokens.length * 0.5));
}

const TRUSTED_FAST_INGEST_TIERS = new Set<SourceTier>(['official', 'standard', 'textbook', 'authority']);

/** 无决策模型时能否安全走快速直入库通道（仅限权威来源 tier，且严格核验正文长度、非拦截页、教材版本一致、主题相关性）。 */
export function passesDeterministicFastIngestGuard(
  item: FetchContentItem,
  need: MaterialNeed,
  expectedTopics: string[],
  sourceTier: SourceTier
): boolean {
  if (!TRUSTED_FAST_INGEST_TIERS.has(sourceTier)) return false;
  const text = String(item.text || '').trim();
  if (text.length < 1200) return false;
  if (isLikelyBotWallPage(text)) return false;
  const headAndTitle = `${normalizeText(item.title)} ${text.slice(0, 4000)}`;
  // 若明确指定了教材版本（如人教版），版本标识必须在标题或正文前部真实出现，防止教科版冒充人教版
  const editionMatch = EDITION_TAG_RE.exec(need.title);
  if (editionMatch && !headAndTitle.includes(editionMatch[1])) return false;
  const haystack = normalizeForMatch(`${normalizeText(item.title)}\n${text}`);
  if (expectedTopics.length > 0 && expectedTopics.some((t) => topicMatchesHaystack(t, haystack))) {
    return true;
  }
  return topicMatchesHaystack(need.title, normalizeForMatch(headAndTitle));
}

function quoteInText(quote: string, text: string): boolean {
  const normalizedQuote = normalizeForMatch(quote);
  if (!normalizedQuote) return false;
  return normalizeForMatch(text).includes(normalizedQuote);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function resolveDeps(partial?: Partial<MaterialCollectorProviderDeps>): MaterialCollectorProviderDeps {
  return {
    searchWeb: partial?.searchWeb ?? searchWeb,
    fetchWeb: partial?.fetchWeb ?? fetchWeb,
    extract: partial?.extract ?? createPromptExtractor(),
    ingestWebMaterial: partial?.ingestWebMaterial ?? ingestWebMaterialService,
    gateMaterial: partial?.gateMaterial ?? gateMaterialDocument,
    rerank: partial?.rerank ?? (async ({ query, documents }) => {
      const response = await rerankDocuments({ query, documents });
      return response.results.map((item) => ({ index: item.index, score: item.relevanceScore }));
    }),
  };
}

function notFound(coverage: MaterialCoverage, notes: string[]): MaterialPackResult {
  return { status: 'not_found', pack: null, provenance: [], coverage, notes };
}

/**
 * 语义覆盖判定（2026-12-07）：质量闸门在同一份正文上已经跑了决策模型，
 * 让它顺手判定「正文是否覆盖各期望主题」，比事后用字面匹配裁决覆盖率可靠得多
 * （`queries=["五大领域"]` 撞不上章节「健康领域」就是字面口径的典型误杀）。
 *
 * 只接受**主题全集**的判定结果：闸门没收到 expectedTopics、或某条主题判失败时，
 * 返回 null 由调用方回退字面口径（fail-open，不因闸门缺失而阻断采集）。
 */
function coverageFromGate(
  verdict: MaterialGateVerdict | null,
  need: MaterialNeed,
  options: MaterialCollectorOptions
): MaterialCoverage | null {
  const topicCoverage = verdict?.topicCoverage;
  if (!topicCoverage) return null;
  const expected = expectedTopicsOf(need, options);
  if (expected.length === 0) return { covered: [], missing: [] };
  const decided = new Set([...topicCoverage.covered, ...topicCoverage.missing]);
  if (expected.some((topic) => !decided.has(topic))) return null;
  return {
    covered: expected.filter((topic) => topicCoverage.covered.includes(topic)),
    missing: expected.filter((topic) => topicCoverage.missing.includes(topic)),
  };
}

/**
 * 组装 pack：丢弃无引文 / 引文不在正文中的要点（硬规则②），生成 provenance 与 coverage。
 * 返回 null 表示无任何可核验要点 → 上层显式 not_found。
 */
function assemblePack(input: {
  need: MaterialNeed;
  sourceUrl: string;
  sourceTier: SourceTier | null;
  draft: MaterialExtractionDraft;
  text: string;
  options: MaterialCollectorOptions;
  notes: string[];
  /**
   * 语义覆盖判定（决策模型 / gateMaterial 产出）。给定时覆盖确定性字面口径；
   * 缺失（未启用决策模型 / 判定失败）时回退字面匹配，保持 fail-open。
   */
  coverageOverride?: MaterialCoverage | null;
}): { pack: MaterialPack; provenance: MaterialProvenance[]; coverage: MaterialCoverage } | null {
  const { need, sourceUrl, sourceTier, draft, text, options, notes, coverageOverride } = input;
  const verifyQuotes = options.verifyQuotes !== false;
  const expectedTopics = expectedTopicsOf(need, options);

  // 章节：先过滤无标题项、再连续编号并去重。此前先 map 编号再 filter，无标题章节被清掉后会跳号；
  // 模型复写同一 id 时也不会被修正，下游按 id 反查章节会配错标题。
  const sections: MaterialSection[] = [];
  const usedSectionIds = new Set<string>();
  for (const section of draft.sections ?? []) {
    const title = normalizeText(section?.title);
    if (!title) continue;
    let id = normalizeText(section?.id);
    if (!id || usedSectionIds.has(id)) {
      // 缺 id / 复写同一 id：从「下一个连续序号」起找空位，避免跳号与重名。
      let ordinal = sections.length + 1;
      while (usedSectionIds.has(`s-${ordinal}`)) ordinal += 1;
      id = `s-${ordinal}`;
    }
    usedSectionIds.add(id);
    sections.push({ id, title, summary: normalizeText(section?.summary) });
  }

  const keyPoints: MaterialKeyPoint[] = [];
  const provenance: MaterialProvenance[] = [];
  let dropped = 0;
  let quoteNotVerified = 0;

  for (const point of draft.keyPoints ?? []) {
    const pointText = normalizeText(point?.text);
    const quote = normalizeText(point?.quote) || normalizeText(point?.cite);
    const pointUrl = normalizeText(point?.sourceUrl) || sourceUrl;
    // 硬规则②：没有引文（cite/sourceUrl）的要点不得进入 pack
    if (!pointText || !quote || !pointUrl) {
      dropped += 1;
      continue;
    }
    if (verifyQuotes && !quoteInText(quote, text)) {
      quoteNotVerified += 1;
      continue;
    }
    const pointId = `p-${keyPoints.length + 1}`;
    keyPoints.push({ text: pointText, cite: quote, sourceUrl: pointUrl });
    provenance.push({ pointId, sourceUrl: pointUrl, quote });
  }

  if (dropped > 0) notes.push(`因缺引文（cite/sourceUrl）丢弃要点 ${dropped} 条`);
  if (quoteNotVerified > 0) notes.push(`因引文无法在正文中原样找到而丢弃要点 ${quoteNotVerified} 条`);
  if (keyPoints.length === 0) return null;

  const tldr = normalizeText(draft.tldr) || sections.slice(0, 3).map((section) => section.summary || section.title).filter(Boolean).join('；');

  // 覆盖口径（2026-12-07）：covered / missing **两边统一为「期望主题」**，不再拿
  // 「条目数（章节标题+要点）」去和「主题数」比较——那是两个单位，admission 的
  // `missing > covered` 因而会误杀正常资料。可核对文本同时补上章节摘要与 tldr：
  // 此前只算标题/要点正文，摘要里已覆盖的主题会被误记为缺口。
  const coverageText = [
    ...sections.map((section) => `${section.title} ${section.summary}`),
    ...keyPoints.map((point) => `${point.text} ${point.cite}`),
    tldr,
  ].filter(Boolean).join('\n');
  // 与引文核对同一套归一（去空白 + 小写）+ 多词查询词元覆盖（2026-12-26 真实压测修复，防多词检索串 100% 误杀）。
  const coverageHaystack = normalizeForMatch(coverageText);
  const covered = coverageOverride?.covered
    ?? expectedTopics.filter((topic) => topicMatchesHaystack(topic, coverageHaystack));
  const missing = coverageOverride?.missing
    ?? expectedTopics.filter((topic) => !topicMatchesHaystack(topic, coverageHaystack));

  const pack: MaterialPack = {
    title: normalizeText(draft.title) || need.title,
    publisher: normalizeText(draft.publisher) || normalizeText(need.publisher) || null,
    // sourceTier 以编排器的确定性分级为准（抽取侧看不准）
    sourceTier,
    sourceUrl,
    // 来源权威分级（2026-11-23）：采集链产出一律 web——下游 task-design 只把它当参考/补充，
    // 不套「资料里没有的内容不要写进去」（Case 2 实证：一篇跑偏网页把整门学科绑架成资料摘要课）。
    origin: 'web',
    version: normalizeText(draft.version) || normalizeText(need.version) || null,
    fetchedAt: (options.now?.() ?? new Date()).toISOString(),
    license: normalizeText(draft.license) || null,
    tldr,
    sections,
    keyPoints,
  };

  return { pack, provenance, coverage: { covered, missing } };
}

/**
 * 主入口：goal 的 needsMaterial → 确定性采集 → Material Pack。
 * 永远不抛（除依赖注入自身错误外）：检索/抓取/抽取失败退化为显式 not_found 或 partial。
 */
export async function collectMaterialPack(
  need: MaterialNeed,
  options: MaterialCollectorOptions = {}
): Promise<MaterialPackResult> {
  const notes: string[] = [];
  const title = normalizeText(need?.title);
  const expectedTopics = expectedTopicsOf(need ?? { title: '' }, options);
  const emptyCoverage: MaterialCoverage = { covered: [], missing: expectedTopics };

  if (!title) {
    return notFound(emptyCoverage, ['缺少 need.title，无法采集外部资料（显式 not_found）']);
  }

  const deps = resolveDeps(options.deps);
  const whitelist = (options.domainWhitelist ?? []).map((domain) => domain.toLowerCase());
  const blocklist = (options.domainBlocklist ?? []).map((domain) => domain.toLowerCase());
  const maxSources = options.maxSources ?? DEFAULT_MAX_SOURCES;
  const callOptions: { signal?: AbortSignal } | undefined = options.signal ? { signal: options.signal } : undefined;

  // --- 1) 检索（受控并发，部分失败不影响其余 query） ---
  const queries = buildQueries(need, options);
  const candidates: SearchResultItem[] = [];
  if (queries.length > 0) {
    const queryResults: Array<SearchResultItem[]> = new Array(queries.length).fill(null).map(() => []);
    let qCursor = 0;
    const workerCount = Math.min(SEARCH_QUERY_CONCURRENCY, queries.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
      while (true) {
        const idx = qCursor;
        qCursor += 1;
        if (idx >= queries.length) break;
        const query = queries[idx];
        try {
          const response = await deps.searchWeb(
            {
              query,
              maxResults: options.maxResultsPerQuery ?? DEFAULT_MAX_RESULTS_PER_QUERY,
              purpose: `采集外部权威资料：${title}`,
              // 语言缺省推断（2026-09-26）：调用方不传时按标题判 zh/en，中文资料不再按无语言偏好检索
              language: options.language ?? detectQueryLanguage(title),
              location: options.location,
              includeDomains: options.strictWhitelist && whitelist.length > 0 ? whitelist : undefined,
            },
            callOptions
          );
          queryResults[idx] = response.results ?? [];
        } catch (error) {
          notes.push(`检索失败（${query}）：${errorMessage(error)}`);
        }
      }
    }));
    for (const batch of queryResults) candidates.push(...batch);
  }

  const rankedRaw = rankSources(candidates, { whitelist, blocklist });
  const ranked = matchesMetaLiteratureNeed(title)
    ? rankedRaw
    : rankedRaw.filter((source) => {
        if (!isMetaLiteratureSource(source.url, source.title || '')) return true;
        notes.push(`体裁闸丢弃元文献（研究/综述/教材对比）：${source.title || source.url}`);
        return false;
      });
  if (ranked.length === 0) {
    return notFound(emptyCoverage, [
      ...notes,
      '检索无可用候选源，显式返回 not_found（不使用模型记忆冒充资料内容）',
    ]);
  }
  // 入选截断（host 多样性）：同站多页不再占满抓取名额；strictWhitelist 时检索已限定域，放开 cap
  const selected = selectDiversifiedSources(ranked, {
    maxSources,
    maxPerHost: options.strictWhitelist && whitelist.length > 0 ? maxSources : undefined,
  });

  // --- 2) 分段抓取 + 2.5) 质量闸门（先抓 Top-3；命中可用正文就不抓剩余 URL，省 ~40% 抓取耗时与费用） ---
  const fetchQuery = Array.from(new Set([
    title,
    ...(need.queries ?? []).map(normalizeText),
    normalizeText(need.why),
    normalizeText(need.publisher),
    normalizeText(need.kind),
  ].filter(Boolean))).join(' ');

  const fetchBatch = async (batch: RankedSource[]): Promise<FetchResponse | null> => {
    try {
      return await deps.fetchWeb(
        {
          urls: batch.map((source) => source.url),
          format: 'markdown',
          ttl: options.ttlSeconds ?? DEFAULT_TTL_SECONDS,
          purpose: `采集外部权威资料：${title}`,
          query: fetchQuery,
          chunksPerSource: options.chunksPerSource ?? DEFAULT_CHUNKS_PER_SOURCE,
          extractDepth: options.extractDepth ?? 'advanced',
        },
        callOptions
      );
    } catch (error) {
      notes.push(`抓取失败：${errorMessage(error)}`);
      return null;
    }
  };

  const gate = deps.gateMaterial;
  const cappedUrls = new Set<string>();
  /** 质量判决随入库一起持久化，供后续自动选材链复用（不必重复判）。 */
  const qualityByUrl = new Map<string, MaterialGateVerdict>();

  const filterAndGateBatch = async (
    resp: FetchResponse
  ): Promise<{ usableCount: number; gated: FetchContentItem[] }> => {
    for (const itemError of resp.errors ?? []) {
      notes.push(`抓取失败（${itemError.url}）：${itemError.code}`);
    }
    for (const item of resp.results ?? []) {
      if (item.suspicious) notes.push(`丢弃可疑正文（suspicious）：${item.url}`);
    }
    const batchUsable: FetchContentItem[] = [];
    for (const item of resp.results ?? []) {
      if (item.suspicious) continue;
      if (typeof item.text !== 'string' || !item.text.trim()) continue;
      if (isLikelyBotWallPage(item.text)) {
        notes.push(`确定性规则拦截反爬/验证页：${item.url}`);
        continue;
      }
      batchUsable.push(item);
    }
    if (batchUsable.length === 0) return { usableCount: 0, gated: [] };
    if (!gate) return { usableCount: batchUsable.length, gated: batchUsable };

    try {
      const verdicts = await Promise.all(
        batchUsable.map((item) =>
          gate(
            {
              topic: title,
              title: normalizeText(item.title),
              url: item.url,
              text: String(item.text),
              expectedTopics,
            },
            callOptions
          ).catch(() => null)
        )
      );
      const kept: FetchContentItem[] = [];
      batchUsable.forEach((item, index) => {
        const verdict = verdicts[index];
        if (!verdict) {
          kept.push(item);
          return;
        }
        qualityByUrl.set(item.url, verdict);
        if (verdict.action === 'reject') {
          notes.push(`质量闸门拒收（${verdict.reason}）：${item.url}`);
          return;
        }
        if (verdict.action === 'cap') {
          cappedUrls.add(item.url);
          notes.push(`质量闸门限量收录（${verdict.reason}）：${item.url}`);
        }
        kept.push(item);
      });
      return { usableCount: batchUsable.length, gated: kept };
    } catch (error) {
      notes.push(`质量闸门异常，按放行处理：${errorMessage(error)}`);
      return { usableCount: batchUsable.length, gated: batchUsable };
    }
  };

  const primarySources = selected.length > PRIMARY_FETCH_BATCH_SIZE
    ? selected.slice(0, PRIMARY_FETCH_BATCH_SIZE)
    : selected;
  const fallbackSources = selected.length > PRIMARY_FETCH_BATCH_SIZE
    ? selected.slice(PRIMARY_FETCH_BATCH_SIZE)
    : [];
  const fetchBatches = fallbackSources.length > 0 ? [primarySources, fallbackSources] : [primarySources];

  const tierByUrl = new Map(selected.map((source) => [source.url, source.sourceTier]));
  const ingestUserId = normalizeText(options.userId);
  const canFastIngest = Boolean(
    ingestUserId
    && !options.deps?.extract
    && process.env.MATERIAL_COLLECT_FAST_INGEST !== '0'
  );
  const capChars = Math.max(2000, Number(process.env.MATERIAL_GATE_CAP_CHARS || 40_000));

  let attemptedSourceCount = 0;
  let totalFetchErrors = 0;
  let totalUsableCount = 0;
  let totalGatedCount = 0;
  let chosen: FetchContentItem | null = null;
  let draft: MaterialExtractionDraft | null = null;

  // 分段执行：先抓 Top-3 并尝试直入库/抽取；若整批失败（含版本不符/全部 not_found）再自动补抓后 2 条备选源
  for (const batch of fetchBatches) {
    if (options.signal?.aborted) break;
    attemptedSourceCount += batch.length;
    const batchResponse = await fetchBatch(batch);
    if (!batchResponse) continue;
    totalFetchErrors += batchResponse.errors?.length ?? 0;
    const batchResult = await filterAndGateBatch(batchResponse);
    totalUsableCount += batchResult.usableCount;
    const gatedItems = batchResult.gated;
    totalGatedCount += gatedItems.length;
    if (gatedItems.length === 0) continue;

    // --- 3a) 快速直入库通道（2026-12-26 提速优化 + 无决策模型确定性安全兜底）：
    // 质量闸门放行（accept/cap），或未配决策模型但通过确定性正文+版本+主题核验时，
    // 直接入库并建包，跳过 25–65s 的冗余重抽取 LLM。入库失败/无要点时无缝回退抽取。
    if (canFastIngest) {
      for (const item of gatedItems) {
        const sourceUrl = normalizeText(item.finalUrl) || item.url;
        const sourceTier = tierByUrl.get(item.url) ?? classifySourceTier(sourceUrl, normalizeText(item.title));
        const verdict = qualityByUrl.get(item.url) ?? qualityByUrl.get(sourceUrl) ?? null;
        const allowedByGate = verdict ? (verdict.action === 'accept' || verdict.action === 'cap') : false;
        const allowedByDeterministicGuard = !verdict
          && passesDeterministicFastIngestGuard(item, { ...need, title }, expectedTopics, sourceTier);
        if (!allowedByGate && !allowedByDeterministicGuard) continue;
        try {
          const capped = cappedUrls.has(sourceUrl) || cappedUrls.has(item.url);
          const ingestText = capped ? String(item.text).slice(0, capChars) : String(item.text);
          const ingested = await deps.ingestWebMaterial({
            userId: ingestUserId,
            url: sourceUrl,
            title: normalizeText(item.title) || title,
            text: ingestText,
            quality: verdict,
          });
          if (!ingested?.record?.id) continue;
          const built = await buildFastWebMaterialPack(ingestUserId, ingested.record.id);
          if (!built || built.status !== 'ok' || !built.pack || built.pack.keyPoints.length === 0) continue;
          const coverageOverride = coverageFromGate(verdict, need, options);
          const coverageText = [
            built.pack.title,
            ...built.pack.sections.map((section) => `${section.title} ${section.summary}`),
            ...built.pack.keyPoints.map((point) => `${point.text} ${point.cite}`),
            built.pack.tldr,
            ingestText.slice(0, 120_000),
          ].filter(Boolean).join('\n');
          const coverageHaystack = normalizeForMatch(coverageText);
          const coverage: MaterialCoverage = coverageOverride ?? {
            covered: expectedTopics.filter((topic) => topicMatchesHaystack(topic, coverageHaystack)),
            missing: expectedTopics.filter((topic) => !topicMatchesHaystack(topic, coverageHaystack)),
          };
          const fastPack: MaterialPack = {
            ...built.pack,
            title: normalizeText(item.title) || title || built.pack.title,
            publisher: normalizeText(need.publisher) || built.pack.publisher,
            sourceTier: tierByUrl.get(item.url) ?? classifySourceTier(sourceUrl),
            sourceUrl,
            origin: 'web',
            materialId: ingested.record.id,
            publishedAt: item.publishedAt ?? built.pack.publishedAt ?? null,
            fetchedAt: (options.now?.() ?? new Date()).toISOString(),
          };
          notes.push(ingested.deduped
            ? `质量核验通过且命中库中记录，跳过重复抽取 LLM：${ingested.record.name}`
            : `质量核验通过并直入库（${ingested.record.charCount ?? 0} 字），跳过冗余重抽取 LLM`);
          const fastDegraded =
            totalFetchErrors > 0 ||
            totalUsableCount < attemptedSourceCount ||
            coverage.missing.length > 0;
          return {
            status: fastDegraded ? 'partial' : 'ok',
            pack: fastPack,
            provenance: built.provenance,
            coverage,
            notes,
          };
        } catch (error) {
          notes.push(`快速直入库回退抽取（fail-open）：${errorMessage(error)}`);
        }
      }
    }

    // --- 3b) 抽取（LLM；按候选顺序直到拿到可用草稿，透传 abortSignal） ---
    for (const item of gatedItems) {
      if (options.signal?.aborted) {
        notes.push('采集已取消（AbortSignal），停止剩余候选抽取');
        break;
      }
      const sourceUrl = normalizeText(item.finalUrl) || item.url;
      const request: MaterialExtractionRequest = {
        need: { ...need, title },
        source: {
          url: sourceUrl,
          title: normalizeText(item.title),
          publishedAt: item.publishedAt,
          text: await prepareExtractionText({ text: String(item.text), need: { ...need, title }, deps, notes }),
        },
      };
      try {
        const candidate = await deps.extract(request, callOptions);
        if (candidate?.notes?.length) {
          notes.push(...candidate.notes.slice(0, 2).map((note) => `抽取诊断（${sourceUrl}）：${note}`));
        }
        if (
          candidate &&
          candidate.status !== 'not_found' &&
          Array.isArray(candidate.keyPoints) &&
          candidate.keyPoints.length > 0
        ) {
          chosen = item;
          draft = candidate;
          break;
        }
        notes.push(`候选源未产出可用要点（${sourceUrl}），继续尝试下一条来源`);
      } catch (error) {
        notes.push(`抽取失败（${sourceUrl}）：${errorMessage(error)}`);
      }
    }
    if (chosen && draft) break;
  }

  if (totalUsableCount === 0) {
    return notFound(emptyCoverage, [
      ...notes,
      '无可用正文（全部抓取失败或被判可疑），显式返回 not_found',
    ]);
  }
  if (totalGatedCount === 0) {
    return notFound(emptyCoverage, [...notes, '所有候选正文被质量闸门拒收，显式返回 not_found']);
  }

  if (!chosen || !draft) {
    return notFound(emptyCoverage, [...notes, '所有来源抽取均失败，显式返回 not_found（不使用模型记忆）']);
  }

  const sourceUrl = normalizeText(chosen.finalUrl) || chosen.url;

  // --- 4) 组装（确定性；无引文要点丢弃） ---
  // 覆盖判定优先用质量闸门的语义结果（同一份正文只判一次），缺失时回退字面口径。
  const gateVerdict = qualityByUrl.get(chosen.url) ?? qualityByUrl.get(sourceUrl) ?? null;
  const coverageOverride = coverageFromGate(gateVerdict, need, options);
  const assembled = assemblePack({
    need: { ...need, title },
    sourceUrl,
    sourceTier: tierByUrl.get(chosen.url) ?? classifySourceTier(sourceUrl),
    draft,
    text: String(chosen.text),
    options,
    notes,
    coverageOverride,
  });

  if (!assembled) {
    return notFound(emptyCoverage, [...notes, '抽取要点全部无有效引文，显式返回 not_found（无引文要点不得进入 pack）']);
  }

  const { pack, provenance, coverage } = assembled;

  // --- 5) 入库（活的 path 批次 A）：抓到的**全文**（非 6000 字抽取截断版）落成用户库正式资料。
  // 成功后回填 pack.materialId——同代 materialRefs 即为「库资料」引用（章节取回/brief/重建复用全打通）。
  // URL 去重 + 闸门拒收 + 任何异常都 fail-open：只记 note，不影响本次 pack 交付。
  if (ingestUserId) {
    try {
      // cap 档：限量收录（默认 4 万字），避免整本转储把块预算吃满、把尾部内容挤到不可召回。
      const capChars = Math.max(2000, Number(process.env.MATERIAL_GATE_CAP_CHARS || 40_000));
      const capped = cappedUrls.has(sourceUrl) || cappedUrls.has(chosen.url);
      const ingestText = capped ? String(chosen.text).slice(0, capChars) : String(chosen.text);
      const ingested = await deps.ingestWebMaterial({
        userId: ingestUserId,
        url: sourceUrl,
        title: pack.title,
        text: ingestText,
        quality: qualityByUrl.get(chosen.url) ?? qualityByUrl.get(sourceUrl) ?? null,
      });
      if (ingested?.record?.id) {
        pack.materialId = ingested.record.id;
        notes.push(ingested.deduped
          ? `联网资料已在库（按 URL 去重，复用既有记录）：${ingested.record.name}`
          : `联网资料已入库：${ingested.record.name}（${ingested.record.charCount ?? 0} 字），后续重建直接复用`);
      } else {
        notes.push('联网资料入库被闸门拒收（正文过短或解析失败），本次仅交付资料包');
      }
    } catch (error) {
      notes.push(`联网资料入库失败（fail-open）：${errorMessage(error)}`);
    }
  }

  const degraded =
    totalFetchErrors > 0 ||
    totalUsableCount < attemptedSourceCount ||
    coverage.missing.length > 0 ||
    notes.some((note) => note.startsWith('因'));

  return {
    status: degraded ? 'partial' : 'ok',
    pack,
    provenance,
    coverage,
    notes: [...(draft.notes ?? []).map(normalizeText).filter(Boolean), ...notes],
  };
}

/**
 * Skill handler（Capability Runtime 入口）。
 * status=not_found 属于**合法业务结果**（不是执行失败）：success 仍为 true，由调用方按 status 分支。
 */
export async function executeMaterialCollector(
  input: { need: MaterialNeed } & MaterialCollectorOptions
): Promise<SkillExecutionResult<MaterialPackResult>> {
  const startedAt = Date.now();
  try {
    const result = await collectMaterialPack(input?.need, input ?? {});
    return {
      success: true,
      output: result,
      duration: Date.now() - startedAt,
      quality: 'model',
    };
  } catch (error) {
    return {
      success: false,
      error: { code: 'MATERIAL_COLLECTOR_EXECUTION_FAILED', message: errorMessage(error) },
      duration: Date.now() - startedAt,
    };
  }
}

// ============================================================
// goal → path 接线缝（接口已备好，调用点见下方注释）
// ============================================================

/**
 * 读取 goal 层的可见输出，批量采集资料包。
 *
 * 调用位置（已接线，2026-10）：`coordinators/path.coordinator.materials.ts` 的
 * `resolveMaterialPacksImpl`——从 goal 的 `needsMaterial` 读取需求（goal-conversation 的
 * hidden 字段，落 goal_conversations.collectedData），在 goal 确认后、path-planning 前采集：
 *   - 库优先：need 标题命中用户库里的联网资料 → 直接打包，跳过联网（path 重建零重采）；
 *   - 模式：sync 等采集完成 / async 先占位后台回填（生产默认），超时与失败 fail-open；
 *   - 开关：`MATERIAL_COLLECTION_DISABLED=1` 或联网插件被管理员停用 → 零调用；
 *   - 结果写 `normalizedInput.resources.materials`，供 path-planning 读大纲、teaching 按需引用选段。
 *   - learn 侧只留接口：由教学层在需要选段时按 sourceUrl+quote 引用即可，不在此实现。
 */
export async function collectMaterialForGoal(
  needsMaterial: MaterialNeed | MaterialNeed[] | null | undefined,
  options: MaterialCollectorOptions = {}
): Promise<MaterialPackResult[]> {
  const needs = (Array.isArray(needsMaterial) ? needsMaterial : needsMaterial ? [needsMaterial] : [])
    .filter((need): need is MaterialNeed => Boolean(need && normalizeText(need.title)));
  if (needs.length === 0) return [];
  if (needs.length === 1) return [await collectMaterialPack(needs[0], options)];
  const results: MaterialPackResult[] = new Array(needs.length);
  let cursor = 0;
  const workerCount = Math.min(COLLECT_NEEDS_CONCURRENCY, needs.length);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= needs.length) break;
      results[idx] = await collectMaterialPack(needs[idx], options);
    }
  }));
  return results;
}

/** goal 输出是否声明了外部资料需求（供调用点做 0 成本早退判断） */
export function hasMaterialNeed(goalOutput: unknown): boolean {
  const record: Record<string, unknown> = goalOutput && typeof goalOutput === 'object'
    ? (goalOutput as Record<string, unknown>)
    : {};
  const visible = record.visibleSummary as Record<string, unknown> | undefined;
  const understanding = record.understanding as Record<string, unknown> | undefined;
  const need = record.needsMaterial ?? visible?.needsMaterial ?? understanding?.needsMaterial;
  if (Array.isArray(need)) {
    return need.some((item) => {
      const needRecord = item as Record<string, unknown> | null;
      return Boolean(item && normalizeText(needRecord?.title));
    });
  }
  const needRecord = need as Record<string, unknown> | null;
  return Boolean(need && normalizeText(needRecord?.title));
}

export const materialCollectorDefinition: SkillDefinition = {
  name: 'path-material-collect',
  displayName: '资料采集编排器 Skill',
  version: '1.0.0',
  category: 'retrieval',
  description: '在 goal→path 之间采集外部权威资料：确定性编排 search→选源→fetch，LLM 仅抽取带引文的要点，产出 Material Pack',
  status: 'working',
  inputSchema: {
    type: 'object',
    properties: {
      need: { type: 'object', description: '外部资料需求 { kind, title, why, queries[] }', required: true },
      queries: { type: 'array', description: '覆盖检索词（缺省取 need.queries）' },
      maxSources: { type: 'number', description: '单次最多抓取候选数（默认 5）' },
      ttlSeconds: { type: 'number', description: '抓取缓存新鲜度容忍（秒，默认 86400）' },
      domainWhitelist: { type: 'array', description: '域白名单（排序优先）' },
      domainBlocklist: { type: 'array', description: '追加域黑名单' },
      expectedTopics: { type: 'array', description: '期望覆盖主题（用于 coverage.missing）' },
    },
  },
  outputSchema: {
    type: 'object',
    properties: {
      status: { type: 'string', description: 'ok | partial | not_found' },
      pack: { type: 'object', description: '资料包（not_found 时为 null）' },
      provenance: { type: 'array', description: '引文溯源台账' },
      coverage: { type: 'object', description: '{ covered, missing }' },
      notes: { type: 'array', description: '退化说明与丢弃台账' },
    },
  },
  capabilities: ['material-collection', 'external-retrieval', 'material-pack', 'source-tiering'],
  stats: { callCount: 0, successRate: 1, avgLatency: 0 },
};

export default executeMaterialCollector;
