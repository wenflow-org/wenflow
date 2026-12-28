/**
 * 资料采集编排器 Skill（外挂能力，handler-only 主接口 + 一个生成式 LLM 抽取环节；另有可选的决策模型质量闸门）。
 *
 * 分工（确定性优先；生成式 LLM 仅用于抽取，质量闸门另调决策模型）：
 *   1. 检索（search）：services/search；
 *   2. 选源（rank）：./source-ranking；
 *   3. 抓取（fetch）+ 防反爬/质量闸门：services/fetch + ./guards + services/materials/material-quality-gate；
 *   4. 抽取（生成式 LLM）：./extractor；
 *   5. 组装（deterministic）：./pack-assembler。
 */

import { searchWeb } from '../../services/search';
import { fetchWeb } from '../../services/fetch';
import { rerankDocuments } from '../../services/embedding';
import { buildFastWebMaterialPack, ingestWebMaterial as ingestWebMaterialService } from '../../services/materials/material-web-ingest.service';
import { gateMaterialDocument, type MaterialGateVerdict } from '../../services/materials/material-quality-gate';
import type { MaterialRecord } from '../../services/materials/material-store';
import type { SearchCallOptions, SearchQuery, SearchResponse, SearchResultItem } from '../../services/search/types';
import type { FetchCallOptions, FetchContentItem, FetchRequest, FetchResponse } from '../../services/fetch/types';
import { SkillDefinition, SkillExecutionResult } from '../protocol';
import { createPromptExtractor } from './extractor';
import {
  DEFAULT_MAX_SOURCES,
  buildQueries,
  classifySourceTier,
  detectQueryLanguage,
  errorMessage,
  isMetaLiteratureSource,
  matchesMetaLiteratureNeed,
  normalizeText,
  rankSources,
  selectDiversifiedSources,
  type RankedSource,
} from './source-ranking';
import {
  coverageFromGate,
  expectedTopicsOf,
  isLikelyBotWallPage,
  normalizeForMatch,
  passesDeterministicFastIngestGuard,
  prepareExtractionText,
  topicMatchesHaystack,
} from './guards';
import { assemblePack, notFound } from './pack-assembler';
import type {
  MaterialCoverage,
  MaterialExtractionDraft,
  MaterialExtractionRequest,
  MaterialExtractor,
  MaterialNeed,
  MaterialPack,
  MaterialPackResult,
} from './types';

export * from './types';
export {
  isMetaLiteratureSource,
  matchesMetaLiteratureNeed,
  documentSourceScore,
  classifySourceTier,
  rankSources,
  buildQueries,
  selectDiversifiedSources,
  detectQueryLanguage,
  type RankedSource,
} from './source-ranking';
export {
  expectedTopicsOf,
  isLikelyBotWallPage,
  topicMatchesHaystack,
  passesDeterministicFastIngestGuard,
} from './guards';

/** 可 mock 的 provider 边界（默认实现 = services/search + services/fetch + prompt 抽取器 + 联网入库） */
export interface MaterialCollectorProviderDeps {
  searchWeb: (query: SearchQuery, options?: SearchCallOptions) => Promise<SearchResponse>;
  fetchWeb: (request: FetchRequest, options?: FetchCallOptions) => Promise<FetchResponse>;
  extract: MaterialExtractor;
  ingestWebMaterial: (input: {
    userId: string;
    url: string;
    title: string;
    text: string;
    quality?: MaterialGateVerdict | null;
  }) => Promise<{ record: Pick<MaterialRecord, 'id' | 'name' | 'charCount'>; deduped: boolean } | null>;
  gateMaterial?: (
    input: { topic: string; title: string; url: string; text: string; expectedTopics?: string[] | null },
    options?: { signal?: AbortSignal }
  ) => Promise<MaterialGateVerdict | null>;
  rerank?: (input: { query: string; documents: string[] })
    => Promise<Array<{ index: number; score: number }>>;
}

/** 依赖注入别名（对外可读名） */
export type MaterialCollectorDeps = MaterialCollectorProviderDeps;

export interface MaterialCollectorOptions {
  deps?: Partial<MaterialCollectorProviderDeps>;
  queries?: string[];
  maxResultsPerQuery?: number;
  maxSources?: number;
  ttlSeconds?: number;
  chunksPerSource?: number;
  extractDepth?: 'basic' | 'advanced';
  domainWhitelist?: string[];
  domainBlocklist?: string[];
  strictWhitelist?: boolean;
  expectedTopics?: string[];
  verifyQuotes?: boolean;
  language?: string;
  location?: string;
  signal?: AbortSignal;
  now?: () => Date;
  userId?: string;
}

const DEFAULT_TTL_SECONDS = 24 * 60 * 60;
const DEFAULT_CHUNKS_PER_SOURCE = 3;
const PRIMARY_FETCH_BATCH_SIZE = 3;
const SEARCH_QUERY_CONCURRENCY = 3;
const COLLECT_NEEDS_CONCURRENCY = 2;
const DEFAULT_MAX_RESULTS_PER_QUERY = 8;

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
  const selected = selectDiversifiedSources(ranked, {
    maxSources,
    maxPerHost: options.strictWhitelist && whitelist.length > 0 ? maxSources : undefined,
  });

  // --- 2) 分段抓取 + 2.5) 质量闸门（先抓 Top-3；命中可用正文就不抓剩余 URL） ---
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

    // --- 3a) 快速直入库通道（无决策模型时需通过确定性安全兜底；失败无缝回退抽取） ---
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
          text: await prepareExtractionText({
            text: String(item.text),
            need: { ...need, title },
            rerank: deps.rerank,
            notes,
          }),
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

  // --- 5) 入库：抓到的全文落成用户库正式资料，fail-open ---
  if (ingestUserId) {
    try {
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
 * status=not_found 属于**合法业务结果**：success 仍为 true，由调用方按 status 分支。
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
