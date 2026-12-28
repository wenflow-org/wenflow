import { chunkMaterialMarkdown } from '../../services/materials/material-chunker';
import type { MaterialGateVerdict } from '../../services/materials/material-quality-gate';
import type { FetchContentItem } from '../../services/fetch/types';
import type { MaterialCoverage, MaterialNeed, SourceTier } from './types';
import { errorMessage, normalizeText } from './source-ranking';

/** 交给抽取器的正文上限（字符）。超预算时优先精排节选，回退头部截断。 */
const MAX_EXTRACTION_CHARS = 6000;
/** 长文精排：段落块大小与候选上限（只影响超预算正文的选段，不改变短文行为）。 */
const EXTRACTION_RERANK_CHUNK_CHARS = 900;
const EXTRACTION_RERANK_MAX_CHUNKS = 120;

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

const EDITION_TAG_RE = /(人教版|苏教版|北师大版|沪教版|鲁科版|教科版|湘教版|译林版|外研版|统编版|部编版|冀教版|粤教版|浙教版|仁爱版)/;
const TRUSTED_FAST_INGEST_TIERS = new Set<SourceTier>(['official', 'standard', 'textbook', 'authority']);

/**
 * 期望覆盖主题：只看检索词（options.expectedTopics 覆盖 need.queries），不计入 need.kind。
 */
export function expectedTopicsOf(need: MaterialNeed, options: { expectedTopics?: string[] }): string[] {
  const explicit = (options.expectedTopics ?? need.queries ?? []).map(normalizeText).filter(Boolean);
  return Array.from(new Set(explicit));
}

/** 归一化便于 substring 比对：去空白 + 统一范围连字符（3～6 / 3—6 / 3-6） + 小写 */
export function normalizeForMatch(value: string): string {
  return value.replace(/\s+/g, '').replace(/[～—–－~]/g, '-').toLowerCase();
}

/** 确定性反爬/拦截页识别（短页面命中经典挑战特征直接拦截，避免白烧 LLM 抽取）。 */
export function isLikelyBotWallPage(text: string): boolean {
  const trimmed = String(text || '').trim();
  if (!trimmed || trimmed.length > 3000) return false;
  return BOT_WALL_PATTERNS.some((re) => re.test(trimmed));
}

/**
 * 期望主题词面覆盖判定：
 * 1) 先判整串连续子串；
 * 2) 多词检索串拆分为词元（≥2 字符），命中 ≥50%（且至少 2 个词元）即判覆盖。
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

/** 无决策模型时能否安全走快速直入库通道（仅限权威来源 tier，严格核验正文长度、非拦截页、教材版本一致、主题相关性）。 */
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
  // 若明确指定了教材版本（如人教版），版本标识必须在标题或正文前部真实出现，防止版本张冠李戴
  const editionMatch = EDITION_TAG_RE.exec(need.title);
  if (editionMatch && !headAndTitle.includes(editionMatch[1])) return false;
  const haystack = normalizeForMatch(`${normalizeText(item.title)}\n${text}`);
  if (expectedTopics.length > 0 && expectedTopics.some((t) => topicMatchesHaystack(t, haystack))) {
    return true;
  }
  return topicMatchesHaystack(need.title, normalizeForMatch(headAndTitle));
}

export function quoteInText(quote: string, text: string): boolean {
  const normalizedQuote = normalizeForMatch(quote);
  if (!normalizedQuote) return false;
  return normalizeForMatch(text).includes(normalizedQuote);
}

/**
 * 语义覆盖判定：只接受**主题全集**的判定结果，缺失时返回 null 由调用方回退字面口径（fail-open）。
 */
export function coverageFromGate(
  verdict: MaterialGateVerdict | null,
  need: MaterialNeed,
  options: { expectedTopics?: string[] }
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

/** 正文截断（带可见标记）：抽取器据此只就所见部分抽取、不补全。 */
function truncateForExtraction(text: string): string {
  if (text.length <= MAX_EXTRACTION_CHARS) return text;
  return `${text.slice(0, MAX_EXTRACTION_CHARS)}

（正文过长，已截断：仅提供前 ${MAX_EXTRACTION_CHARS} 字，后续内容未提供，不要补全）`;
}

/**
 * 抽取输入准备：超预算正文先按段落切块、用 rerank 选与目标最相关的片段，
 * 再按原文顺序拼回；精排不可用/失败时回退头部截断（fail-open）。
 */
export async function prepareExtractionText(input: {
  text: string;
  need: MaterialNeed;
  rerank?: (input: { query: string; documents: string[] }) => Promise<Array<{ index: number; score: number }>>;
  notes: string[];
}): Promise<string> {
  const text = String(input.text || '');
  if (text.length <= MAX_EXTRACTION_CHARS) return text;
  const query = Array.from(new Set([
    normalizeText(input.need.title),
    ...(input.need.queries ?? []).map(normalizeText),
    normalizeText(input.need.why),
  ].filter(Boolean))).join(' ');
  if (!query || !input.rerank) return truncateForExtraction(text);
  try {
    const chunks = chunkMaterialMarkdown(text, {
      maxChars: EXTRACTION_RERANK_CHUNK_CHARS,
      overlapChars: 0,
      maxChunks: EXTRACTION_RERANK_MAX_CHUNKS,
    });
    if (chunks.length <= 1) return truncateForExtraction(text);
    const scored = await input.rerank({ query, documents: chunks.map((chunk) => chunk.text) });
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
