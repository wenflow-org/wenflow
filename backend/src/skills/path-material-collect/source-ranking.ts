import type { SearchResultItem } from '../../services/search/types';
import type { MaterialNeed, SourceTier } from './types';

/** 文档型 URL：这些扩展名基本等同于"资料原文"（而非通知/导航页） */
const DOCUMENT_URL_SUFFIXES = ['.pdf', '.doc', '.docx', '.docm', '.odt', '.rtf', '.ppt', '.pptx', '.xls', '.xlsx', '.csv'];
/** 标题/URL 里出现这些词，说明这条更可能是"原文/附件"而不是索引页 */
const DOCUMENT_HINT_PATTERN = /(全文|原文|附件|下载|电子版|pdf|docx?|标准文本|指南全文)/i;

/**
 * 体裁闸（2026-11-25）：教材/课标类资料需求下，研究论文、教研综述、教材对比研究一律不采。
 * 这是**体裁判断**，不是学科/关键词白名单：需求本身就是要研究论文时（标题含研究/综述）不拦。
 */
const META_LITERATURE_PATTERN = /(教材对比|对比与传承|研究|综述|反思|探析|调研|调查|学报|期刊|Advances in|Journal of|DOI)/;
const META_LITERATURE_NEED_PATTERN = /(研究|综述|论文|文献|学报|期刊)/;

export const DEFAULT_MAX_SOURCES = 5;
/** 同一 host 最多入选几条候选：防同站多页占满 maxSources 名额 */
export const DEFAULT_MAX_PER_HOST = 2;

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

export function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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

/** 排序后的候选源（附 sourceTier 供后续 provenance/pack 使用） */
export interface RankedSource extends SearchResultItem {
  sourceTier: SourceTier;
  whitelisted: boolean;
}

/**
 * 选源排序：丢非法/黑名单 → 同 URL 去重 → 白名单优先 → 硬文档（可选）→ tier 降序 → 文档线索 → 原位置。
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
    const aHard = documentSourceScore(a.url, a.title) === 2;
    const bHard = documentSourceScore(b.url, b.title) === 2;
    if (preferDocuments && aHard !== bHard) return aHard ? -1 : 1;
    const tierDiff = SOURCE_TIER_RANK[b.sourceTier] - SOURCE_TIER_RANK[a.sourceTier];
    if (tierDiff !== 0) return tierDiff;
    const docDiff = documentSourceScore(b.url, b.title) - documentSourceScore(a.url, a.title);
    if (docDiff !== 0) return docDiff;
    return (a.position ?? 0) - (b.position ?? 0);
  });
}

export function buildQueries(need: MaterialNeed, options: { queries?: string[] }): string[] {
  const explicit = (options.queries ?? need.queries ?? []).map(normalizeText).filter(Boolean);
  if (explicit.length > 0) return Array.from(new Set(explicit)).slice(0, 5);
  const title = normalizeText(need.title);
  const parts = [title];
  if (need.publisher) parts.push(normalizeText(need.publisher));
  if (need.kind) parts.push(normalizeText(need.kind));
  const query = parts.filter(Boolean).join(' ');
  if (query && !/全文|原文/.test(query)) {
    const variantSuffix = detectQueryLanguage(title) === 'en' ? 'full text' : '全文';
    return Array.from(new Set([query, `${title} ${variantSuffix}`]));
  }
  return query ? [query] : [];
}

/**
 * 入选截断：排序完成后按序入选 maxSources 条，但同一 host 至多 maxPerHost 条。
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
 * 检索语言缺省推断：CJK ≥2 → zh-CN；无 CJK 且含 ASCII 词 → en；其余交上游默认。
 */
export function detectQueryLanguage(text: string): 'zh-CN' | 'en' | undefined {
  const value = normalizeText(text);
  if (!value) return undefined;
  const cjk = (value.match(/[\u4e00-\u9fff]/g) ?? []).length;
  if (cjk >= 2) return 'zh-CN';
  if (cjk === 0 && /[a-zA-Z]{3,}/.test(value)) return 'en';
  return undefined;
}
