/**
 * 文档级 RAG 选材服务（2026-12-26 Topic Pack v2）：
 *
 * 解决「大资料池（40–100+ 份）不能全量塞进 Prompt」的核心选材层：
 *   1) 词面锚点预打分（标题 3× + 章节锚点 2× + Brief 摘要/核心概念 2×），毫秒级、零依赖；
 *   2) 已缓存向量侧车（`.vectors.json`）文档级聚合打分（0.7 * Top1Chunk + 0.3 * Top2Chunk）——
 *      **只读已有侧车，绝不在在线查选期同步构建 48 份 Embedding**（离线队列负责预热）；
 *   3) 可选 Cross-Encoder Rerank 精排 Top-20 候选文档摘要；
 *   4) 全链路 fail-open：Embedding/Rerank 不可用或超时时平滑退回词面 + 原始序。
 */
import { logger } from '../../utils/logger';
import { resolveEmbeddingModelId } from '../../core/embedding-model';
import { readMaterial, type MaterialRecord } from './material-store';
import { isVectorIndexFresh, readVectorIndex } from './material-vector-store';
import { cosineSimilarity, embedTexts, isMaterialSemanticEnabled, rerankDocuments } from './material-semantic.service';

export interface RankedMaterialHit {
  record: MaterialRecord;
  score: number;
  lexicalScore: number;
  semanticScore: number | null;
  rerankScore: number | null;
  topChunkTitle: string | null;
}

export interface RankMaterialsForQueryParams {
  records: MaterialRecord[];
  query: string;
  topK: number;
  rerank?: boolean;
  timeoutMs?: number;
}

const DEFAULT_RANK_TIMEOUT_MS = 8_000;
const RERANK_CANDIDATE_CAP = 20;

function normalizeForLexical(text: string): string {
  return String(text || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

function queryTokens(query: string): string[] {
  const tokens = new Set<string>();
  const ascii = String(query || '').toLowerCase().match(/[a-z0-9]{2,}/g) || [];
  for (const w of ascii) tokens.add(w);
  const cjk = normalizeForLexical(query).replace(/[a-z0-9]/g, '');
  for (let i = 0; i + 2 <= cjk.length; i += 1) {
    tokens.add(cjk.slice(i, i + 2));
  }
  return [...tokens].slice(0, 48);
}

function computeLexicalScore(tokens: string[], record: MaterialRecord): number {
  if (tokens.length === 0) return 0;
  const nameText = normalizeForLexical(record.name);
  const headingsText = normalizeForLexical(
    (record.anchors || []).map((anchor) => anchor?.heading || '').slice(0, 12).join(' ')
  );
  const briefText = normalizeForLexical([
    record.brief?.overview || '',
    ...(record.brief?.coreConcepts || []),
    ...(record.brief?.toc || []).map((t) => `${t.title} ${t.gist}`),
  ].join(' '));

  let weightedHits = 0;
  for (const token of tokens) {
    if (nameText.includes(token)) weightedHits += 3;
    else if (headingsText.includes(token)) weightedHits += 2;
    else if (briefText.includes(token)) weightedHits += 1.5;
  }
  return Math.min(1, weightedHits / (Math.min(tokens.length, 10) * 3));
}

function buildDocRerankText(record: MaterialRecord, topChunkText: string | null): string {
  const parts = [
    record.name,
    record.brief?.overview || '',
    (record.anchors || []).map((a) => a?.heading || '').filter(Boolean).slice(0, 6).join(' / '),
    topChunkText ? topChunkText.slice(0, 450) : '',
  ].filter(Boolean);
  return parts.join('\n').slice(0, 900);
}

/**
 * 从大型资料池中按 query 选出最相关的 Top-K 份文档（词面 + 缓存向量聚合 + 可选 Rerank）。
 * 若 `records.length <= topK`，直接原样返回，零额外开销。
 */
export async function rankMaterialsForQuery(
  params: RankMaterialsForQueryParams
): Promise<RankedMaterialHit[]> {
  const { records, topK } = params;
  const limit = Math.max(1, Math.floor(Number(topK) || 1));
  if (!Array.isArray(records) || records.length === 0) return [];
  if (records.length <= limit) {
    return records.map((record, index) => ({
      record,
      score: 1 - index * 0.001,
      lexicalScore: 0,
      semanticScore: null,
      rerankScore: null,
      topChunkTitle: null,
    }));
  }

  const query = String(params.query || '').trim();
  if (!query) {
    return records.slice(0, limit).map((record, index) => ({
      record,
      score: 1 - index * 0.001,
      lexicalScore: 0,
      semanticScore: null,
      rerankScore: null,
      topChunkTitle: null,
    }));
  }

  const tokens = queryTokens(query);
  const timeoutMs = params.timeoutMs ?? DEFAULT_RANK_TIMEOUT_MS;

  // 1) 词面打分 + 检查缓存向量侧车（只读已有 .vectors.json，绝不在线重建 48 份向量）
  const cachedVectors = new Map<string, ReturnType<typeof readVectorIndex>>();
  let anyVectorAvailable = false;
  if (isMaterialSemanticEnabled()) {
    const currentModel = resolveEmbeddingModelId();
    let staleVectorCount = 0;
    for (const record of records) {
      const idx = readVectorIndex(record.userId, record.id);
      if (!idx || !Array.isArray(idx.chunks) || idx.chunks.length === 0) continue;
      // 新鲜度 = 结构版本 + 正文哈希 + 当前 embedding 模型（D5-02）：换模型或正文变更后，
      // 旧向量不得再参与余弦打分（同维也会静默错乱），一律按「无缓存向量」处理并告警。
      const found = readMaterial(record.userId, record.id);
      if (!found || !isVectorIndexFresh(idx, found.markdown, currentModel)) {
        staleVectorCount += 1;
        continue;
      }
      cachedVectors.set(record.id, idx);
      anyVectorAvailable = true;
    }
    if (staleVectorCount > 0) {
      logger.warn('[material-doc-retrieval] 忽略陈旧的向量侧车（模型或正文已变更），回退词面排序', {
        staleVectorCount,
        currentModel,
      });
    }
  }

  let queryVec: number[] | null = null;
  if (anyVectorAvailable) {
    try {
      const embedded = await embedTexts({ input: query }, { timeoutMs });
      const vec = embedded.vectors?.[0]?.embedding;
      if (Array.isArray(vec) && vec.length > 0) queryVec = vec;
    } catch (error) {
      logger.warn('[material-doc-retrieval] 查询向量化失败，降级词面排序（fail-open）', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  interface ScoredCandidate {
    record: MaterialRecord;
    originalIndex: number;
    lexicalScore: number;
    semanticScore: number | null;
    score: number;
    rerankScore: number | null;
    topChunkTitle: string | null;
    topChunkText: string | null;
  }

  const candidates: ScoredCandidate[] = records.map((record, originalIndex) => {
    const lexicalScore = computeLexicalScore(tokens, record);
    let semanticScore: number | null = null;
    let topChunkTitle: string | null = null;
    let topChunkText: string | null = null;

    if (queryVec) {
      const idx = cachedVectors.get(record.id);
      if (idx) {
        let best1 = -1;
        let best2 = -1;
        for (const chunk of idx.chunks) {
          if (!chunk.vector || chunk.vector.length !== queryVec.length) continue;
          const sim = cosineSimilarity(queryVec, chunk.vector);
          if (sim > best1) {
            best2 = best1;
            best1 = sim;
            topChunkTitle = chunk.title || null;
            topChunkText = chunk.text || null;
          } else if (sim > best2) {
            best2 = sim;
          }
        }
        if (best1 > -1) {
          const clamped1 = Math.max(0, best1);
          const clamped2 = best2 > -1 ? Math.max(0, best2) : clamped1;
          semanticScore = 0.7 * clamped1 + 0.3 * clamped2;
        }
      }
    }

    // 混合分：有向量时 0.75 语义 + 0.25 词面；冷文档（暂无向量）按词面分兜底
    const score = semanticScore !== null
      ? 0.75 * semanticScore + 0.25 * lexicalScore
      : lexicalScore;
    return {
      record,
      originalIndex,
      lexicalScore,
      semanticScore,
      score,
      rerankScore: null,
      topChunkTitle,
      topChunkText,
    };
  });

  candidates.sort((a, b) => (b.score - a.score) || (a.originalIndex - b.originalIndex));

  // 2) 可选 Rerank 精排 Top-20 候选
  if (params.rerank !== false && candidates.length > limit) {
    const shortlist = candidates.slice(0, Math.min(RERANK_CANDIDATE_CAP, Math.max(limit * 2, 12)));
    try {
      const reranked = await rerankDocuments({
        query,
        documents: shortlist.map((item) => buildDocRerankText(item.record, item.topChunkText)),
      });
      if (Array.isArray(reranked?.results) && reranked.results.length > 0) {
        const picked: ScoredCandidate[] = [];
        const used = new Set<number>();
        for (const row of reranked.results) {
          const item = shortlist[row.index];
          if (!item || used.has(row.index)) continue;
          used.add(row.index);
          picked.push({
            ...item,
            rerankScore: row.relevanceScore,
            score: row.relevanceScore,
          });
          if (picked.length >= limit) break;
        }
        if (picked.length > 0) {
          // 补足不足 limit 的位置
          if (picked.length < limit) {
            for (let i = 0; i < shortlist.length && picked.length < limit; i += 1) {
              if (!used.has(i)) picked.push(shortlist[i]);
            }
          }
          return picked.map(({ record, score, lexicalScore, semanticScore, rerankScore, topChunkTitle }) => ({
            record,
            score,
            lexicalScore,
            semanticScore,
            rerankScore,
            topChunkTitle,
          }));
        }
      }
    } catch (error) {
      logger.warn('[material-doc-retrieval] 文档精排失败，保留粗排结果（fail-open）', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return candidates.slice(0, limit).map(({ record, score, lexicalScore, semanticScore, rerankScore, topChunkTitle }) => ({
    record,
    score,
    lexicalScore,
    semanticScore,
    rerankScore,
    topChunkTitle,
  }));
}
