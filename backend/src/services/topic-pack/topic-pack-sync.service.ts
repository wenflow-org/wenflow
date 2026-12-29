/**
 * 开放专题包 —— 资料池同步（三种来源）。
 *
 * 三种来源统一落到同一处：文件系统 `topic-<packId>` 归属目录（`material-store.writeMaterial`），
 * 索引写 `topic_pack_materials`。**正文不复制到学习者目录**：路径生成时按 owner 回退读取。
 *
 * 为什么 MCP 只能做「同步快照」而不是逐轮实时检索：`material-refs.ts isQuoteVerbatim`
 * 要求引用逐字出现在 pack 文本中，实时检索结果不在快照里，引用会全数被丢弃，
 * 课堂随即失去资料落点。所以外部源一律「先同步成资料，再走原管线」。
 */
import { createHash } from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { logger } from '../../utils/logger';
import {
  MAX_UPLOAD_BYTES,
  archiveMaterial,
  parseDocument,
  writeMaterial,
  readRecord,
  purgeOwnerMaterials,
  warmMaterialVectorIndex,
  type MaterialRecord,
} from '../materials/topic-pack-bridge';
import { mcpGateway } from '../../core/mcp/McpGateway';import {
  TOPIC_PACK_MATERIAL_LIMIT,
  emptySyncResult,
  topicOwnerKey,
  type TopicSourceKind,
  type TopicSyncResult,
} from './topic-pack.contract';
import {
  countPackMaterials,
  deletePackMaterialRow,
  findPackMaterialRow,
  findTopicPackById,
  listPackMaterialRows,
  touchTopicPackSyncedAt,
  updatePackMaterialOrdinal,
  upsertPackMaterialRow,
} from './topic-pack.repo';
import { TopicPackError } from './topic-pack.service';
import { enqueueTopicPackIndex } from './topic-pack-atlas.service';

/** 允许挂载的本地目录白名单（支持逗号/换行/平台 path.delimiter，Linux 下兼容 `:`）。未配置 ⇒ 本地目录源 fail-closed 禁用。 */
export function resolveAllowedLocalRoots(delimiter: string = path.delimiter): string[] {
  const raw = String(process.env.TOPIC_PACK_ALLOWED_ROOTS || '').trim();
  if (!raw) return [];
  const pattern = delimiter === ':' ? /[,;:\n]/ : /[,;\n]/;
  return raw
    .split(pattern)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function isLocalDirSourceEnabled(): boolean {
  return resolveAllowedLocalRoots().length > 0;
}

/** 本地目录可接受的文本型扩展名（与上传口径一致）。 */
const LOCAL_DIR_EXTS = ['.md', '.markdown', '.txt', '.pdf', '.docx', '.pptx', '.xlsx', '.csv'] as const;

/** 单次同步最多处理多少文件（2026-12-26 随单包 100 份上限提档，防误挂巨型目录）。 */
export const LOCAL_DIR_MAX_FILES = 120;

/** 稳定 materialId：同 packId + 同来源标识 ⇒ 同 id，重扫天然幂等。 */
function stableMaterialId(packId: string, sourceKey: string): string {
  const hash = createHash('md5').update(`topic-pack::${packId}::${sourceKey}`).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20, 32)}`;
}

function hashText(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

async function requirePack(packId: string) {
  const pack = await findTopicPackById(packId);
  if (!pack) throw new TopicPackError('方向不存在', 404);
  return pack;
}

/**
 * 同一 packId 的写操作单飞队列：upload / sync-local / sync-mcp / detach / reorder 串行执行。
 * slots 与 nextOrdinal 是「读 → 内存递减 → 写」三步，不加锁时并发请求会同时看到同一个剩余名额、
 * 拿到相同 ordinal，最终突破 100 份上限或排序号重复。单实例部署下进程内锁足够；
 * 多实例部署需改为 DB 事务/行锁（见审计 D5-11）。
 */
const packWriteChains = new Map<string, Promise<void>>();

async function withPackWriteLock<T>(packId: string, run: () => Promise<T>): Promise<T> {
  const previous = packWriteChains.get(packId) ?? Promise.resolve();
  let release!: () => void;
  const currentGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.catch(() => {}).then(() => currentGate);
  packWriteChains.set(packId, tail);
  await previous.catch(() => {});
  try {
    return await run();
  } finally {
    release();
    if (packWriteChains.get(packId) === tail) packWriteChains.delete(packId);
  }
}

/** 剩余可挂份数（TOPIC_PACK_MATERIAL_LIMIT 份上限）。 */
async function remainingSlots(packId: string): Promise<number> {
  const used = await countPackMaterials(packId);
  return Math.max(0, TOPIC_PACK_MATERIAL_LIMIT - used);
}

function maxOrdinal(rows: Array<{ ordinal: number }>): number {
  return rows.reduce((max, row) => Math.max(max, Number(row.ordinal) || 0), -1);
}

interface WriteMaterialInput {
  packId: string;
  materialId: string;
  sourceKind: TopicSourceKind;
  displayName: string;
  sourceRef: string | null;
  markdown: string;
  ext: string;
  format: string;
  structure: MaterialRecord['structure'];
  anchors: MaterialRecord['anchors'];
  warnings: string[];
  sizeBytes: number;
}

/** 写正文 + 索引；已存在则覆盖正文、更新索引（幂等）。
 *  2026-12-26：正文哈希未变时保留既有 brief/quality/fitScores（避免重传/重扫毁掉摘要缓存）；
 *  新增或正文变化时后台触发向量预热，消除首名学习者面对整包资料（最多 100 份）的冷启动卡顿。 */
async function writeOne(
  input: WriteMaterialInput,
  ordinal: number,
  knownExisting?: { ordinal: number } | null
): Promise<'added' | 'updated'> {
  const owner = topicOwnerKey(input.packId);
  const contentHash = hashText(input.markdown);
  // 调用方已拿到现有行（或明确知道不存在）时不再重复查 DB：满额时避免逐份查询（D5-15）。
  const existing = knownExisting === undefined
    ? await findPackMaterialRow(input.packId, input.materialId)
    : knownExisting;
  const prevRecord = readRecord(owner, input.materialId);
  const unchangedBody = Boolean(prevRecord && prevRecord.contentHash && prevRecord.contentHash === contentHash);
  const record: MaterialRecord = {
    id: input.materialId,
    userId: owner,
    name: input.displayName,
    ext: input.ext,
    format: input.format,
    size: input.sizeBytes,
    charCount: input.markdown.length,
    structure: input.structure,
    anchors: input.anchors,
    warnings: input.warnings,
    createdAt: prevRecord?.createdAt || new Date().toISOString(),
    contentHash,
    origin: 'upload',
    sourceUrl: input.sourceRef,
    ...(unchangedBody && prevRecord?.brief ? { brief: prevRecord.brief } : {}),
    ...(unchangedBody && prevRecord?.briefGeneratedAt ? { briefGeneratedAt: prevRecord.briefGeneratedAt } : {}),
    ...(unchangedBody && prevRecord?.quality ? { quality: prevRecord.quality } : {}),
    ...(unchangedBody && prevRecord?.fitScores ? { fitScores: prevRecord.fitScores } : {}),
  };
  writeMaterial(record, input.markdown);
  if (!unchangedBody) {
    warmMaterialVectorIndex(record, input.markdown);
  }
  await upsertPackMaterialRow(input.packId, {
    packId: input.packId,
    materialId: input.materialId,
    sourceKind: input.sourceKind,
    displayName: input.displayName,
    sourceRef: input.sourceRef,
    contentHash,
    ordinal: existing ? existing.ordinal : ordinal,
  });
  return existing ? 'updated' : 'added';
}

function rejectMessage(result: { message?: string; rejectReason?: string }): string {
  return result.message || result.rejectReason || '解析失败';
}

/** 1) B 端直接上传：复用现成解析闸门，落专题归属目录。 */
export async function syncFromUpload(
  packId: string,
  files: Array<{ originalName: string; buffer: Buffer }>
): Promise<TopicSyncResult> {
  return withPackWriteLock(packId, async () => {
  await requirePack(packId);
  const result = emptySyncResult();
  let slots = await remainingSlots(packId);
  let nextOrdinal = maxOrdinal(await listPackMaterialRows(packId)) + 1;

  for (const file of files) {
    const displayName = String(file.originalName || '未命名文件').trim() || '未命名文件';
    const materialId = stableMaterialId(packId, `upload::${displayName}`);
    // 与本地目录重扫同口径：满额只拦「新资料」；同名资料已存在时是更新，不占新名额。
    // 旧实现先看 slots，满员后重新上传同名修订版会被误报「已达到 12 份上限」。
    const existing = await findPackMaterialRow(packId, materialId);
    if (slots <= 0 && !existing) {
      result.failed.push({ name: displayName, reason: `已达到 ${TOPIC_PACK_MATERIAL_LIMIT} 份上限` });
      continue;
    }
    if (file.buffer.byteLength > MAX_UPLOAD_BYTES) {
      result.failed.push({ name: displayName, reason: '文件超过 10MB' });
      continue;
    }
    const parsed = await parseDocument(file.buffer, displayName);
    if (parsed.status !== 'ok') {
      result.failed.push({ name: displayName, reason: rejectMessage(parsed) });
      continue;
    }
    const outcome = await writeOne(
      {
        packId,
        materialId,
        sourceKind: 'upload',
        displayName,
        sourceRef: null,
        markdown: parsed.markdown,
        ext: parsed.ext,
        format: parsed.format,
        structure: parsed.structure,
        anchors: parsed.anchors,
        warnings: parsed.warnings,
        sizeBytes: Math.min(file.buffer.byteLength, MAX_UPLOAD_BYTES),
      },
      nextOrdinal,
      existing
    );
    if (outcome === 'added') {
      result.added.push(displayName);
      slots -= 1;
      nextOrdinal += 1;
    } else {
      result.updated.push(displayName);
    }
  }

  if (result.added.length || result.updated.length) {
    await touchTopicPackSyncedAt(packId, new Date());
    enqueueTopicPackIndex(packId);
  }
  return result;
  });
}

interface LocalDirListing {
  files: string[];
  /** 目录里的文件比上限多：清单是截断的，不能拿它判断「哪些文件从目录里消失了」。 */
  truncated: boolean;
}

/** 最多只多看一个文件来判断是否截断：找满上限再加 1 就停，不会把巨型目录整个走完。 */
async function listLocalDirFiles(rootDir: string): Promise<LocalDirListing> {
  const found: string[] = [];
  const enough = () => found.length > LOCAL_DIR_MAX_FILES;
  async function walk(dir: string): Promise<void> {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (enough()) return;
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      const ext = path.extname(entry.name).toLowerCase();
      if ((LOCAL_DIR_EXTS as readonly string[]).includes(ext)) found.push(full);
    }
  }
  await walk(rootDir);
  return { files: found.slice(0, LOCAL_DIR_MAX_FILES), truncated: enough() };
}

/** 来源路径的归一化比较键：Windows 路径不分大小写，其余系统照常区分。 */
function pathKey(value: string): string {
  const slashed = value.replace(/\\/g, '/');
  return process.platform === 'win32' ? slashed.toLowerCase() : slashed;
}

/** 这份资料是不是这次扫的目录树里的文件（本地目录来源的记录路径形如 `<目录>/<相对路径>`）。 */
function isUnderScannedDir(sourceRef: string | null, dirSlash: string): boolean {
  return !!sourceRef && pathKey(sourceRef).startsWith(`${pathKey(dirSlash)}/`);
}

/**
 * 2) 本地目录挂载 + 一键重扫：白名单沙箱内列文件，按 contentHash 做三态 diff。
 * 消失的文件从索引与磁盘一并移除，但只认两种情况为「消失」：记录来自这次扫的目录树，
 * 且目录清单完整。资料池满额、文件读不出、换扫别的目录，都不会摘掉已有资料。
 */
export async function syncFromLocalDir(
  packId: string,
  subPath: string
): Promise<TopicSyncResult> {
  return withPackWriteLock(packId, async () => {
  await requirePack(packId);
  const roots = resolveAllowedLocalRoots();
  if (roots.length === 0) {
    throw new TopicPackError('未配置允许挂载的本地目录（TOPIC_PACK_ALLOWED_ROOTS），该来源不可用', 400);
  }
  const requested = String(subPath ?? '').trim();
  if (!requested) throw new TopicPackError('请填写要挂载的子目录');

  // 白名单校验：readFileWithinRoots 的沙箱语义复用到「目录存在性 + 范围」判断。
  const probe = path.isAbsolute(requested)
    ? requested
    : path.join(roots[0], requested);
  let realDir: string;
  try {
    realDir = await fs.realpath(probe);
  } catch {
    throw new TopicPackError('目录不存在或不可访问', 400);
  }
  const within = await isWithinAnyRoot(realDir, roots);
  if (!within) throw new TopicPackError('目录不在允许范围内', 403);
  // 传文件路径时 realpath 会成功，但后面 readdir 抛 ENOTDIR 会被路由当成 500。
  // 在进入扫描前按目录校验，给出可行动的 400（不是白名单 403，也不落 500）。
  const dirStat = await fs.stat(realDir).catch(() => null);
  if (!dirStat) throw new TopicPackError('目录不存在或不可访问', 400);
  if (!dirStat.isDirectory()) {
    throw new TopicPackError('请填写目录路径，不支持直接传文件', 400);
  }

  const dirSlash = realDir.replace(/\\/g, '/');
  const { files, truncated } = await listLocalDirFiles(realDir);
  const result = emptySyncResult();
  let slots = await remainingSlots(packId);
  const existingRows = await listPackMaterialRows(packId);
  const localRowsByPath = new Map(
    existingRows
      .filter((row) => row.sourceKind === 'local_dir' && row.sourceRef)
      .map((row) => [pathKey(row.sourceRef as string), row] as const)
  );
  let nextOrdinal = maxOrdinal(existingRows) + 1;
  const seenMaterialIds = new Set<string>();

  for (const filePath of files) {
    const displayName = path.basename(filePath);
    const relative = path.relative(realDir, filePath).split(path.sep).join('/');
    const sourceRef = `${dirSlash}/${relative}`;
    let materialId = stableMaterialId(packId, `local_dir::${sourceRef}`);
    // 文件还在目录里就先记「见过」。后面无论因为满额、读不出还是解析不过被跳过，
    // 都只是这一轮没同步上；消失检测不能把它当成「从目录里删了」。
    seenMaterialIds.add(materialId);
    let existing = existingRows.find((row) => row.materialId === materialId);
    if (!existing) {
      // 同一个文件换个大小写再扫（Windows 路径不分大小写）时认回原来那条记录，不另起一份重复资料。
      const byPath = localRowsByPath.get(pathKey(sourceRef));
      if (byPath) {
        materialId = byPath.materialId;
        seenMaterialIds.add(materialId);
        existing = byPath;
      }
    }
    // 上限只拦新文件。已在池里的文件不占新名额：内容变了就更新，没变就跳过。
    if (slots <= 0 && !existing) {
      result.failed.push({ name: displayName, reason: `已达到 ${TOPIC_PACK_MATERIAL_LIMIT} 份上限` });
      continue;
    }

    let parsed;
    try {
      const buffer = await readLocalFileSafely(filePath, roots);
      parsed = await parseDocument(buffer, displayName);
    } catch (error) {
      result.failed.push({ name: displayName, reason: error instanceof Error ? error.message : '读取失败' });
      continue;
    }
    if (parsed.status !== 'ok') {
      result.failed.push({ name: displayName, reason: rejectMessage(parsed) });
      continue;
    }

    const contentHash = hashText(parsed.markdown);
    if (existing && existing.contentHash === contentHash) continue; // 未变化，零写入

    const currentRecord = readRecord(topicOwnerKey(packId), materialId);
    const sizeBytes = currentRecord?.size ?? parsed.markdown.length;
    const outcome = await writeOne(
      {
        packId,
        materialId,
        sourceKind: 'local_dir',
        displayName,
        sourceRef,
        markdown: parsed.markdown,
        ext: parsed.ext,
        format: parsed.format,
        structure: parsed.structure,
        anchors: parsed.anchors,
        warnings: parsed.warnings,
        sizeBytes,
      },
      nextOrdinal,
      existing ?? null
    );
    if (outcome === 'added') {
      result.added.push(displayName);
      slots -= 1;
      nextOrdinal += 1;
    } else {
      result.updated.push(displayName);
    }
  }

  // 消失检测只管这次扫的目录树：从别的目录挂进来的资料不归这次重扫管。
  // 清单被截断时不知道后面的文件还在不在，索性一份都不摘，并如实说明。
  const staleMaterialIds = truncated
    ? []
    : existingRows
      .filter(
        (row) =>
          row.sourceKind === 'local_dir' &&
          !seenMaterialIds.has(row.materialId) &&
          isUnderScannedDir(row.sourceRef, dirSlash)
      )
      .map((row) => row.materialId);
  for (const materialId of staleMaterialIds) {
    const row = existingRows.find((item) => item.materialId === materialId);
    // 2026-12-27：软归档（退出活跃索引/RAG，保留历史正文防进行中渐进路径引用 404）
    archiveMaterial(topicOwnerKey(packId), materialId);
    await deletePackMaterialRow(packId, materialId);
    if (row) result.removed.push(row.displayName);
  }
  if (truncated) {
    result.failed.push({
      name: '消失检测',
      reason: `目录里的文件超过 ${LOCAL_DIR_MAX_FILES} 个，清单不完整，本次没有摘除任何资料`,
    });
  }

  if (result.added.length || result.updated.length || result.removed.length) {
    await touchTopicPackSyncedAt(packId, new Date());
    enqueueTopicPackIndex(packId);
  }
  return result;
  });
}

async function isWithinAnyRoot(realDir: string, roots: string[]): Promise<boolean> {
  for (const root of roots) {
    try {
      const realRoot = await fs.realpath(root);
      const rel = path.relative(realRoot, realDir);
      if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) return true;
    } catch {
      // 单个根不可用不影响其它根
    }
  }
  return false;
}

/**
 * 沙箱内读**二进制**文件（PDF/DOCX 等不能被当 utf-8 文本读，否则解析必坏）。
 *
 * canonical path 语义：先 realpath 文件，再比对是否落在任一 realpath 后的白名单根内，
 * 最后 stat 校验大小。自持实现（原先的 `utils/secure-file-reader` 已于 2026-12 退役）；
 * 不复用文本读取工具的原因：它按 utf-8 返回 string，会破坏二进制文档。
 */
async function readLocalFileSafely(filePath: string, roots: string[]): Promise<Buffer> {
  let canonical: string;
  try {
    canonical = await fs.realpath(filePath);
  } catch {
    throw new Error('文件不存在或不可访问');
  }
  const allowed = await isWithinAnyRoot(path.dirname(canonical), roots);
  if (!allowed) throw new Error('文件路径不在允许范围内');
  const stat = await fs.stat(canonical);
  if (!stat.isFile()) throw new Error('不是文件');
  if (stat.size > MAX_UPLOAD_BYTES) throw new Error('文件超过 10MB');
  return fs.readFile(canonical);
}

/** MCP 返回体 → 纯文本（兼容 content[] / structuredContent / 裸字符串）。 */
export function extractMcpText(payload: unknown): string {
  if (payload === null || payload === undefined) return '';
  if (typeof payload === 'string') return payload;
  const record = payload as { content?: unknown; structuredContent?: unknown; data?: unknown };
  if (Array.isArray(record.content)) {
    return record.content
      .map((block) => {
        if (typeof block === 'string') return block;
        const b = block as { type?: unknown; text?: unknown; resource?: { text?: unknown } };
        if (typeof b?.text === 'string') return b.text;
        if (b?.type === 'resource' && typeof b.resource?.text === 'string') return b.resource.text;
        return '';
      })
      .filter(Boolean)
      .join('\n\n');
  }
  if (record.structuredContent !== undefined) return JSON.stringify(record.structuredContent, null, 2);
  if (record.data !== undefined) return extractMcpText(record.data);
  return '';
}

/**
 * 长文本按一级/二级标题切分为多份文档。无标题时整篇作为单份。
 * 每份都强制带 H1，保证后续 `material-chunker` 的章节锚点可识别。
 *
 * maxDocs：最多产出多少份（默认 TOPIC_PACK_MATERIAL_LIMIT）。外部 MCP 响应最长 2MB，
 * 每行一个标题可产出数万份文档；不设上限会让同步循环与 failed 列表无界膨胀（D5-15）。
 */
export function splitMcpDocument(
  title: string,
  text: string,
  maxDocs: number = TOPIC_PACK_MATERIAL_LIMIT
): Array<{ title: string; markdown: string }> {
  const body = String(text || '').trim();
  if (!body) return [];
  const limit = Number.isFinite(maxDocs)
    ? Math.max(0, Math.floor(maxDocs))
    : TOPIC_PACK_MATERIAL_LIMIT;
  if (limit === 0) return [];
  const lines = body.split(/\r?\n/);
  const sections: Array<{ title: string; lines: string[] }> = [];
  let current: { title: string; lines: string[] } | null = null;
  let truncated = false;

  const flushCurrent = (): void => {
    if (!current || !current.lines.join('\n').trim()) return;
    if (sections.length >= limit) {
      truncated = true;
      return;
    }
    sections.push(current);
  };

  for (const line of lines) {
    const heading = /^(#{1,2})\s+(.+?)\s*$/.exec(line);
    if (heading) {
      if (current) {
        flushCurrent();
        if (truncated) break;
      }
      current = { title: heading[2].trim(), lines: [line] };
      continue;
    }
    if (!current) current = { title, lines: [] };
    current.lines.push(line);
  }
  if (!truncated && current) flushCurrent();

  if (sections.length === 0) return [];
  if (sections.length === 1) {
    const only = sections[0];
    const onlyBody = only.lines.join('\n').trim();
    const markdown = /^#{1,2}\s/.test(onlyBody) ? onlyBody : `# ${only.title || title}\n\n${onlyBody}`;
    return [{ title: only.title || title, markdown }];
  }
  return sections.map((section) => ({
    title: section.title,
    markdown: `# ${section.title}\n\n${section.lines.join('\n').trim()}`,
  }));
}

export interface McpSyncInput {
  /** 工具寻址：`<serverId>:<toolName>` 或已配置工具 id。 */
  toolId: string;
  /** 调用参数（如 { query: '...' }）。 */
  params?: Record<string, unknown>;
  /** 单份文档标题前缀（默认用专题名称）。 */
  titlePrefix?: string;
}

/** 3) MCP 知识库同步：调一次工具，按标题切分为多份资料快照。 */
export async function syncFromMcp(packId: string, input: McpSyncInput): Promise<TopicSyncResult> {
  return withPackWriteLock(packId, async () => {
  const pack = await requirePack(packId);
  const toolId = String(input.toolId ?? '').trim();
  if (!toolId) throw new TopicPackError('请选择 MCP 工具');
  const result = emptySyncResult();

  let payload: unknown;
  try {
    payload = await mcpGateway.callTool(toolId, input.params || {});
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn('[topic-pack] MCP 同步失败', { packId, toolId, message });
    throw new TopicPackError(`MCP 工具调用失败：${message}`, 502);
  }

  if ((payload as { isError?: boolean })?.isError) {
    throw new TopicPackError('MCP 工具返回错误，请检查查询参数', 502);
  }

  const text = extractMcpText(payload).trim();
  if (!text) throw new TopicPackError('MCP 工具未返回可解析文本', 502);

  // 多切 1 份用于识别「响应超过单包上限」，避免把 2MB 响应切出数万份文档。
  const docsAll = splitMcpDocument(input.titlePrefix || pack.title, text, TOPIC_PACK_MATERIAL_LIMIT + 1);
  const truncated = docsAll.length > TOPIC_PACK_MATERIAL_LIMIT;
  const docs = truncated ? docsAll.slice(0, TOPIC_PACK_MATERIAL_LIMIT) : docsAll;
  if (truncated) {
    result.failed.push({
      name: 'MCP 同步',
      reason: `MCP 返回文档超过 ${TOPIC_PACK_MATERIAL_LIMIT} 份上限，仅同步前 ${TOPIC_PACK_MATERIAL_LIMIT} 份`,
    });
  }
  // 文档序号进 materialId 种子：同名标题（如多个「概述」）不再互相覆盖；改名/删除后旧快照可被消失检测摘除。
  const entries = docs.map((doc, index) => ({
    doc,
    displayName: `${doc.title}.md`,
    materialId: stableMaterialId(packId, `mcp::${toolId}::${index}::${doc.title}`),
  }));
  const seenMaterialIds = new Set(entries.map((entry) => entry.materialId));
  const existingRows = await listPackMaterialRows(packId);
  // 消失检测只圈定同一 toolId 的 mcp 来源；截断时清单不完整，不摘除任何旧快照（与本地目录同口径）。
  const staleRows = truncated
    ? []
    : existingRows.filter(
        (row) => row.sourceKind === 'mcp' && row.sourceRef === toolId && !seenMaterialIds.has(row.materialId)
      );
  const staleIds = new Set(staleRows.map((row) => row.materialId));
  const activeRows = existingRows.filter((row) => !staleIds.has(row.materialId));
  // 满额判断与「是否已存在」全走内存：避免每份文档先查一次 DB（尤其满额后仍逐份查询）。
  const existingById = new Map<string, { ordinal: number }>(
    activeRows.map((row) => [row.materialId, { ordinal: row.ordinal }])
  );
  let slots = Math.max(0, TOPIC_PACK_MATERIAL_LIMIT - activeRows.length);
  let nextOrdinal = maxOrdinal(existingRows) + 1;

  for (const entry of entries) {
    const { doc, displayName, materialId } = entry;
    const existing = existingById.get(materialId) ?? null;
    if (slots <= 0 && !existing) {
      result.failed.push({ name: displayName, reason: `已达到 ${TOPIC_PACK_MATERIAL_LIMIT} 份上限` });
      continue;
    }
    const parsed = await parseDocument(Buffer.from(doc.markdown, 'utf-8'), displayName);
    if (parsed.status !== 'ok') {
      result.failed.push({ name: displayName, reason: rejectMessage(parsed) });
      continue;
    }
    const outcome = await writeOne(
      {
        packId,
        materialId,
        sourceKind: 'mcp',
        displayName,
        sourceRef: toolId,
        markdown: parsed.markdown,
        ext: parsed.ext,
        format: parsed.format,
        structure: parsed.structure,
        anchors: parsed.anchors,
        warnings: parsed.warnings,
        sizeBytes: Buffer.byteLength(doc.markdown, 'utf-8'),
      },
      nextOrdinal,
      existing
    );
    if (outcome === 'added') {
      result.added.push(displayName);
      slots -= 1;
      existingById.set(materialId, { ordinal: nextOrdinal });
      nextOrdinal += 1;
    } else {
      result.updated.push(displayName);
    }
  }

  // 本次响应里没出现的同来源快照 → 软归档 + 删索引行（上游改名/删除不再留下僵尸快照）。
  for (const row of staleRows) {
    archiveMaterial(topicOwnerKey(packId), row.materialId);
    await deletePackMaterialRow(packId, row.materialId);
    result.removed.push(row.displayName);
  }

  if (result.added.length || result.updated.length || result.removed.length) {
    await touchTopicPackSyncedAt(packId, new Date());
    enqueueTopicPackIndex(packId);
  }
  return result;
  });
}

/** 摘除单份资料（DB 行移除 + 磁盘软归档，保留历史原文供在学路径引用回看）。 */
export async function detachPackMaterial(packId: string, materialId: string): Promise<void> {
  return withPackWriteLock(packId, async () => {
  await requirePack(packId);
  const row = await findPackMaterialRow(packId, materialId);
  if (!row) throw new TopicPackError('资料不存在', 404);
  await deletePackMaterialRow(packId, materialId);
  archiveMaterial(topicOwnerKey(packId), materialId);
  enqueueTopicPackIndex(packId);
  });
}

/** 批量重排（按传入 materialId 顺序写 ordinal）。 */
export async function reorderPackMaterials(packId: string, orderedMaterialIds: string[]): Promise<void> {
  return withPackWriteLock(packId, async () => {
  await requirePack(packId);
  const rows = await listPackMaterialRows(packId);
  const known = new Set(rows.map((row) => row.materialId));
  // 去重 + 补齐未列出的资料：旧实现只给传入 id 顺序写 ordinal，部分列表/重复 id 会让
  // 未传入的行保留旧 ordinal（与重新编号后的行撞号），注入顺序退化成不确定。
  const seen = new Set<string>();
  const finalOrder: string[] = [];
  for (const materialId of orderedMaterialIds) {
    if (!known.has(materialId) || seen.has(materialId)) continue;
    seen.add(materialId);
    finalOrder.push(materialId);
  }
  for (const row of rows) {
    if (!seen.has(row.materialId)) finalOrder.push(row.materialId);
  }
  let ordinal = 0;
  for (const materialId of finalOrder) {
    await updatePackMaterialOrdinal(packId, materialId, ordinal);
    ordinal += 1;
  }
  enqueueTopicPackIndex(packId);
  });
}

/** 删除专题包时清理其资料目录（DB 行由外键级联删除）。 */
export async function purgeTopicPackMaterials(packId: string): Promise<number> {
  return purgeOwnerMaterials(topicOwnerKey(packId));
}
