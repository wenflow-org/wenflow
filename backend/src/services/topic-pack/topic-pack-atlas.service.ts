/**
 * 开放专题包 —— L0 专题全景地图（Topic Atlas）与离线低并发索引队列（2026-12-26 Topic Pack v2）。
 *
 * 设计目标：
 *   彻底解耦「专题包资料池容量（40–100+ 份）」与「单次 LLM 上下文窗口（恒定 Top-K）」：
 *   1) 入库/导入/重扫后立即同步编译一份 L0 地图 `_atlas.json`（<20ms，零 LLM 阻塞），
 *      存放在 `topic-<packId>/_atlas.json`（随删包 `purgeOwnerMaterials` 自动清理，无 DB 迁移风险）；
 *   2) 同时触发单飞后台低并发队列（并发 2 + 节流间隔）离线补齐每份资料的 Brief 与向量索引，
 *      消除首名学习者发首问时 48 路并发打爆上游 429 和 135s 卡顿；
 *   3) 地图按 `scopeInclude` 或文档类型自动聚类，每份压缩为 1 行结构化卡片（48 份仅 ~2.5k tokens），
 *      对同专题下所有学习者逐字节恒定，天然高命中 KV 前缀缓存。
 */
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { NotFoundError } from '../../core/app-error';
import { logger } from '../../utils/logger';
import { resolveEmbeddingModelId } from '../../core/embedding-model';
import { runBackgroundTask } from './topic-pack-background';
import {
  ensureMaterialVectorIndex,
  getOrGenerateMaterialBrief,
  isMaterialSemanticEnabled,
  isVectorIndexFresh,
  materialDirCandidates,
  materialPrimaryDir,
  readMaterial,
  readRecord,
  readVectorIndex,
  type MaterialRecord,
} from '../materials/topic-pack-bridge';
import { scopeListFromColumn, topicOwnerKey, type TopicPackAtlasSummary } from './topic-pack.contract';
import { findTopicPackById, listPackMaterialRows } from './topic-pack.repo';

const ATLAS_FILENAME = '_atlas.json';
const ATLAS_VERSION = 1;
const INDEX_CONCURRENCY = 2;
const INDEX_JITTER_MS = 120;

/**
 * 专题资料向量侧车在当前 embedding 模型下是否仍新鲜（D5-02）。
 * 期望模型必须取「当前配置」而非侧车自带的 `model`——自比恒真会让换模型后永不重建。
 */
export function isTopicPackVectorIndexFresh(
  index: ReturnType<typeof readVectorIndex>,
  markdown: string
): boolean {
  return isVectorIndexFresh(index, markdown, resolveEmbeddingModelId());
}

export interface TopicAtlasDocEntry {
  materialId: string;
  name: string;
  ordinal: number;
  docType: string | null;
  gist: string;
  headings: string[];
  charCount: number;
  hasBrief: boolean;
  hasVector: boolean;
  contentHash: string | null;
}

export interface TopicAtlasCluster {
  id: string;
  name: string;
  materialIds: string[];
}

export interface TopicPackAtlas {
  version: number;
  packId: string;
  fingerprint: string;
  status: 'ready' | 'indexing' | 'partial';
  totalDocs: number;
  briefReadyCount: number;
  vectorReadyCount: number;
  clusters: TopicAtlasCluster[];
  docs: TopicAtlasDocEntry[];
  uncoveredScopeItems: string[];
  updatedAt: string;
}

export interface PromptTopicAtlas {
  packTitle: string;
  totalDocs: number;
  clusters: Array<{ name: string; docIds: string[] }>;
  catalog: Array<{
    id: string;
    name: string;
    type?: string;
    gist: string;
    headings?: string[];
  }>;
}

/** 单飞中的后台索引包集合（进程内去重，防同一包重复开多个并发索引流）。 */
const indexingPackIds = new Set<string>();
/** 索引运行期间又发生新同步时置位，当前批结束后再补跑一轮。 */
const reindexRequestedPackIds = new Set<string>();

function normalizeText(value: unknown): string {
  return String(value ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

function inferDocType(name: string, briefDocType?: string | null): string | null {
  if (briefDocType && briefDocType.trim()) return briefDocType.trim().slice(0, 24);
  const hay = name.toLowerCase();
  if (/sop|流程|排查|手册|作业指导/.test(hay)) return 'SOP';
  if (/模板|话术|表单|清单|checklist/.test(hay)) return '模板';
  if (/案例|复盘|事故|postmortem|工单/.test(hay)) return '案例';
  if (/指标|sla|看板|考核|度量/.test(hay)) return '指标';
  if (/岗位|职责|角色|入职|规范/.test(hay)) return '岗位规范';
  if (/概念|原理|架构|入门|总览|导论/.test(hay)) return '概念';
  return null;
}

function deriveGist(record: MaterialRecord | null, fallbackName: string): string {
  const overview = record?.brief?.overview?.trim();
  if (overview) return overview.replace(/\s+/g, ' ').slice(0, 80);
  const headings = (record?.anchors || [])
    .map((anchor) => String(anchor?.heading || '').trim())
    .filter((heading) => heading && heading !== '（无标题）')
    .slice(0, 4);
  if (headings.length > 0) return headings.join(' / ').slice(0, 80);
  return fallbackName.replace(/\.[^.]+$/, '').slice(0, 80);
}

function extractTopHeadings(record: MaterialRecord | null): string[] {
  if (!record) return [];
  if (Array.isArray(record.brief?.toc) && record.brief!.toc.length > 0) {
    return record.brief!.toc
      .map((entry) => String(entry?.title || '').trim())
      .filter(Boolean)
      .slice(0, 5);
  }
  return (record.anchors || [])
    .map((anchor) => String(anchor?.heading || '').trim())
    .filter((heading) => heading && heading !== '（无标题）')
    .slice(0, 5);
}

function computeAtlasFingerprint(
  rows: Array<{ materialId: string; contentHash: string | null; ordinal: number }>,
  scopeInclude: string[]
): string {
  const materialPart = rows
    .map((row) => `${row.ordinal}:${row.materialId}:${row.contentHash || ''}`)
    .join('|');
  const scopePart = scopeInclude.join('|');
  return createHash('sha1').update(`${ATLAS_VERSION}::${materialPart}::${scopePart}`).digest('hex');
}

function tokenizeChineseAndWords(text: string): string[] {
  const cleaned = normalizeText(text);
  if (!cleaned) return [];
  const tokens = new Set<string>();
  // 英文/数字词 + 中文 2-gram（轻量确定性归类，不调 LLM）
  const words = String(text || '').toLowerCase().match(/[a-z0-9]{2,}/g) || [];
  for (const w of words) tokens.add(w);
  const cjk = cleaned.replace(/[a-z0-9]/g, '');
  for (let i = 0; i + 2 <= cjk.length; i += 1) {
    tokens.add(cjk.slice(i, i + 2));
  }
  return [...tokens];
}

function overlapScore(aTokens: string[], bText: string): number {
  if (aTokens.length === 0) return 0;
  const hay = normalizeText(bText);
  if (!hay) return 0;
  let hits = 0;
  for (const token of aTokens) {
    if (hay.includes(token)) hits += 1;
  }
  return hits / Math.max(1, Math.min(aTokens.length, 12));
}

export function clusterAtlasDocs(
  docs: TopicAtlasDocEntry[],
  scopeInclude: string[]
): { clusters: TopicAtlasCluster[]; uncoveredScopeItems: string[] } {
  if (docs.length === 0) {
    return { clusters: [], uncoveredScopeItems: [...scopeInclude] };
  }

  // 1) 运营声明了 scopeInclude：优先按 scopeInclude 归簇，同时识别 0 文档支撑的缺口项
  if (scopeInclude.length > 0) {
    const scopeBuckets = scopeInclude.map((item, idx) => ({
      id: `scope-${idx + 1}`,
      name: item,
      tokens: tokenizeChineseAndWords(item),
      materialIds: [] as string[],
    }));
    const overflowIds: string[] = [];

    for (const doc of docs) {
      const docText = `${doc.name} ${doc.docType || ''} ${doc.gist} ${doc.headings.join(' ')}`;
      let bestIdx = -1;
      let bestScore = 0;
      for (let i = 0; i < scopeBuckets.length; i += 1) {
        const score = overlapScore(scopeBuckets[i].tokens, docText);
        if (score > bestScore) {
          bestScore = score;
          bestIdx = i;
        }
      }
      if (bestIdx >= 0 && bestScore >= 0.15) {
        scopeBuckets[bestIdx].materialIds.push(doc.materialId);
      } else {
        overflowIds.push(doc.materialId);
      }
    }

    const uncoveredScopeItems = scopeBuckets
      .filter((bucket) => bucket.materialIds.length === 0)
      .map((bucket) => bucket.name);
    const clusters: TopicAtlasCluster[] = scopeBuckets
      .filter((bucket) => bucket.materialIds.length > 0)
      .map(({ id, name, materialIds }) => ({ id, name, materialIds }));
    if (overflowIds.length > 0) {
      clusters.push({ id: 'scope-general', name: '通用与补充资料', materialIds: overflowIds });
    }
    return { clusters, uncoveredScopeItems };
  }

  // 2) 未声明 scopeInclude：按 docType 聚成可读模块（≤8 组）
  const byType = new Map<string, string[]>();
  for (const doc of docs) {
    const group = doc.docType || '核心资料';
    const list = byType.get(group) ?? [];
    list.push(doc.materialId);
    byType.set(group, list);
  }
  const clusters: TopicAtlasCluster[] = [...byType.entries()].map(([name, materialIds], idx) => ({
    id: `type-${idx + 1}`,
    name,
    materialIds,
  }));
  return { clusters, uncoveredScopeItems: [] };
}

function atlasReadPath(packId: string): string | null {
  const owner = topicOwnerKey(packId);
  for (const dir of materialDirCandidates(owner)) {
    const candidate = path.join(dir, ATLAS_FILENAME);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

export function readTopicPackAtlas(packId: string): TopicPackAtlas | null {
  try {
    const filePath = atlasReadPath(packId);
    if (!filePath) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as TopicPackAtlas;
    if (!parsed || parsed.version !== ATLAS_VERSION || parsed.packId !== packId || !Array.isArray(parsed.docs)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function writeTopicPackAtlas(packId: string, atlas: TopicPackAtlas): boolean {
  try {
    const dir = materialPrimaryDir(topicOwnerKey(packId));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, ATLAS_FILENAME), JSON.stringify(atlas, null, 2), 'utf-8');
    return true;
  } catch (error) {
    logger.warn('[topic-pack-atlas] 写入 _atlas.json 失败（fail-open）', {
      packId,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

export function summarizeTopicPackAtlas(atlas: TopicPackAtlas | null): TopicPackAtlasSummary | null {
  if (!atlas) return null;
  return {
    status: atlas.status,
    totalDocs: atlas.totalDocs,
    briefReadyCount: atlas.briefReadyCount,
    vectorReadyCount: atlas.vectorReadyCount,
    clusterCount: atlas.clusters.length,
    uncoveredScopeItems: atlas.uncoveredScopeItems,
    updatedAt: atlas.updatedAt,
  };
}

/** 同步编译并落盘 L0 专题全景地图（纯本地磁盘读取，<20ms，零 LLM 调用）。 */
export function compileTopicPackAtlasSync(
  pack: { id: string; scopeInclude?: string | null },
  rows: Array<{ materialId: string; displayName: string; contentHash: string | null; ordinal: number }>
): TopicPackAtlas {
  const owner = topicOwnerKey(pack.id);
  const scopeInclude = scopeListFromColumn(pack.scopeInclude);
  const fingerprint = computeAtlasFingerprint(rows, scopeInclude);
  const docs: TopicAtlasDocEntry[] = [];
  let briefReadyCount = 0;
  let vectorReadyCount = 0;

  for (const row of rows) {
    const record = readRecord(owner, row.materialId);
    const hasBrief = Boolean(record?.brief?.overview || (record?.brief?.toc && record.brief.toc.length > 0));
    const vecIndex = readVectorIndex(owner, row.materialId);
    const hasVector = Boolean(vecIndex && Array.isArray(vecIndex.chunks) && vecIndex.chunks.length > 0);
    if (hasBrief) briefReadyCount += 1;
    if (hasVector) vectorReadyCount += 1;
    docs.push({
      materialId: row.materialId,
      name: record?.name || row.displayName,
      ordinal: row.ordinal,
      docType: inferDocType(record?.name || row.displayName, record?.brief?.docType),
      gist: deriveGist(record, row.displayName),
      headings: extractTopHeadings(record),
      charCount: record?.charCount ?? 0,
      hasBrief,
      hasVector,
      contentHash: row.contentHash ?? record?.contentHash ?? null,
    });
  }

  const { clusters, uncoveredScopeItems } = clusterAtlasDocs(docs, scopeInclude);
  const allIndexed = docs.length === 0 || (briefReadyCount === docs.length && (!isMaterialSemanticEnabled() || vectorReadyCount === docs.length));
  const status: TopicPackAtlas['status'] = indexingPackIds.has(pack.id)
    ? 'indexing'
    : allIndexed
      ? 'ready'
      : 'partial';

  const atlas: TopicPackAtlas = {
    version: ATLAS_VERSION,
    packId: pack.id,
    fingerprint,
    status,
    totalDocs: docs.length,
    briefReadyCount,
    vectorReadyCount,
    clusters,
    docs,
    uncoveredScopeItems,
    updatedAt: new Date().toISOString(),
  };
  writeTopicPackAtlas(pack.id, atlas);
  return atlas;
}

/** 读取最新 L0 地图；若缓存不存在或指纹变更则立即同步重建。 */
export async function getOrBuildTopicPackAtlas(packId: string): Promise<TopicPackAtlas | null> {
  const pack = await findTopicPackById(packId);
  if (!pack) return null;
  const rows = await listPackMaterialRows(pack.id);
  const scopeInclude = scopeListFromColumn(pack.scopeInclude);
  const expectedFingerprint = computeAtlasFingerprint(rows, scopeInclude);
  const cached = readTopicPackAtlas(pack.id);
  if (cached && cached.fingerprint === expectedFingerprint) {
    // 若后台正在索引，保证状态位反映实时运行态
    if (indexingPackIds.has(pack.id) && cached.status !== 'indexing') {
      return { ...cached, status: 'indexing' };
    }
    return cached;
  }
  return compileTopicPackAtlasSync(pack, rows);
}

/** 将 L0 专题全景地图投影为紧凑 Prompt 视图（48 份 ≈ 2.2–2.8k tokens，跨用户逐字节稳定）。 */
export function formatTopicAtlasForPrompt(
  atlas: TopicPackAtlas,
  packTitle: string,
  maxDocs = 100
): PromptTopicAtlas {
  const docs = atlas.docs.slice(0, maxDocs);
  const allowedIds = new Set(docs.map((doc) => doc.materialId));
  return {
    packTitle,
    totalDocs: atlas.totalDocs,
    clusters: atlas.clusters
      .map((cluster) => ({
        name: cluster.name,
        docIds: cluster.materialIds.filter((id) => allowedIds.has(id)),
      }))
      .filter((cluster) => cluster.docIds.length > 0),
    catalog: docs.map((doc) => ({
      id: doc.materialId,
      name: doc.name,
      ...(doc.docType ? { type: doc.docType } : {}),
      gist: doc.gist,
      ...(doc.headings.length > 0 ? { headings: doc.headings.slice(0, 3) } : {}),
    })),
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (timer && typeof timer === 'object' && 'unref' in timer) timer.unref();
  });
}

/**
 * 离线低并发索引队列（并发 2 + 轻量间隔）：
 * 入库/导入/重扫后异步触发，为缺失的文档补齐 Brief 摘要与向量侧车，并滚动刷新 `_atlas.json`。
 * 严禁在用户在线首问时并发打爆 48 路 LLM；此处 fail-open，单份失败不阻断其余。
 */
export function enqueueTopicPackIndex(packId: string): void {
  const id = String(packId || '').trim();
  if (!id) return;
  if (indexingPackIds.has(id)) {
    reindexRequestedPackIds.add(id);
    return;
  }
  indexingPackIds.add(id);

  runBackgroundTask(
    'topic-pack.index',
    async () => {
      try {
        let round = 0;
        do {
          reindexRequestedPackIds.delete(id);
          round += 1;
          const pack = await findTopicPackById(id);
          if (!pack) break;
          const rows = await listPackMaterialRows(id);
          compileTopicPackAtlasSync(pack, rows);
          const owner = topicOwnerKey(id);

          let cursor = 0;
          let processed = 0;
          const workerCount = Math.min(INDEX_CONCURRENCY, Math.max(1, rows.length));
          await Promise.all(Array.from({ length: workerCount }, async () => {
            while (true) {
              const idx = cursor;
              cursor += 1;
              if (idx >= rows.length) break;
              const row = rows[idx];
              const found = readMaterial(owner, row.materialId);
              if (!found) continue;
              try {
                if (!found.record.brief?.overview) {
                  await getOrGenerateMaterialBrief(found.record).catch(() => null);
                }
                if (isMaterialSemanticEnabled()) {
                  const existingVec = readVectorIndex(owner, row.materialId);
                  if (!isTopicPackVectorIndexFresh(existingVec, found.markdown)) {
                    await ensureMaterialVectorIndex(found.record, found.markdown).catch(() => null);
                  }
                }
              } catch {
                // 单份索引失败 fail-open，不阻断整包
              }
              processed += 1;
              if (processed % 8 === 0) {
                compileTopicPackAtlasSync(pack, rows);
              }
              if (INDEX_JITTER_MS > 0) await sleep(INDEX_JITTER_MS);
            }
          }));

          // 最终刷新地图（先退出 indexing 集合前若无二次请求，状态写 ready/partial）
          if (!reindexRequestedPackIds.has(id)) {
            indexingPackIds.delete(id);
            const finalAtlas = compileTopicPackAtlasSync(pack, rows);
            logger.info('[topic-pack-atlas] 专题包离线索引完成', {
              packId: id,
              round,
              totalDocs: finalAtlas.totalDocs,
              briefReadyCount: finalAtlas.briefReadyCount,
              vectorReadyCount: finalAtlas.vectorReadyCount,
              clusters: finalAtlas.clusters.length,
              status: finalAtlas.status,
            });
          }
        } while (reindexRequestedPackIds.has(id) && round < 3);
      } finally {
        indexingPackIds.delete(id);
        reindexRequestedPackIds.delete(id);
      }
    },
    { meta: { packId: id } }
  );
}

/**
 * 运营手动触发重建 L0 地图 + 离线低并发索引（Brief + 向量）：
 * 同步重编 `_atlas.json` 并把索引任务送入后台队列，立即返回最新索引摘要。
 */
export async function triggerTopicPackReindex(packId: string): Promise<TopicPackAtlasSummary> {
  const pack = await findTopicPackById(packId);
  if (!pack) throw new NotFoundError('专题包不存在');
  const rows = await listPackMaterialRows(pack.id);
  const atlas = compileTopicPackAtlasSync(pack, rows);
  if (rows.length > 0) {
    enqueueTopicPackIndex(pack.id);
  }
  const summary = summarizeTopicPackAtlas(atlas)!;
  return {
    ...summary,
    status: rows.length > 0 && indexingPackIds.has(pack.id) ? 'indexing' : summary.status,
  };
}
