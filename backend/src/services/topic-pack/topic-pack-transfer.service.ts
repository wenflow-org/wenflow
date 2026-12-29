/**
 * 开放专题包 —— 导出 / 导入（共建与迁移用）。
 *
 * 为什么需要：专题包由「声明 + 一批资料正文」构成，只导出声明等于空壳，只导出资料
 * 又丢失边界；两者必须同包移动。导出物 = 声明 + 每份资料的正文与内容校验和，
 * 不包含任何账号信息、口令哈希、创建人等运维字段。
 *
 * 口径：
 *   - 导入总是建**新包**（新 id、新 slug），从不覆盖已有包——共建场景下同名包并存是常态；
 *   - 正文按 `parseDocument` 重新走一遍解析闸门（与上传同口径），不信任外部文本的结构声明；
 *   - 单包资料上限、slug 规则、范围归一化全部复用 `topic-pack.contract`，不另立标准；
 *   - 校验和不匹配只记 failed（该份不入库），不整体失败。
 */
import { createHash, randomUUID } from 'crypto';
import type { Prisma } from '@prisma/client';
import {
  parseDocument,
  MAX_UPLOAD_BYTES,
  purgeOwnerMaterials,
  readMaterialFromOwners,
  writeMaterial,
  type MaterialRecord,
} from '../materials/topic-pack-bridge';
import { logger } from '../../utils/logger';
import {
  TOPIC_PACK_MATERIAL_LIMIT,
  emptySyncResult,
  normalizeScopeList,
  normalizeSlug,
  scopeListFromColumn,
  topicOwnerKey,
  type TopicSyncResult,
} from './topic-pack.contract';
import {
  createTopicPack as createTopicPackRow,
  deleteTopicPack as deleteTopicPackRow,
  findTopicPackBySlug,
  findTopicPackById,
  listPackMaterialRows,
  touchTopicPackSyncedAt,
  upsertPackMaterialRow,
} from './topic-pack.repo';
import { TopicPackError } from './topic-pack.service';
import { enqueueTopicPackIndex } from './topic-pack-atlas.service';

/** 导出格式版本：结构变更时递增，导入端据此拒绝不认识的版本。 */
export const TOPIC_PACK_EXPORT_VERSION = 1;

/** 导入资料数组的硬上限：超过直接 400，避免对 50MB 请求体里的超大数组做逐条校验/失败展开。 */
export const TOPIC_PACK_IMPORT_HARD_MATERIAL_LIMIT = 1000;

/** 导入结果 failed 明细最多保留的条数；其余只汇总到 failedCount/failedTruncated。 */
export const TOPIC_PACK_IMPORT_FAILED_DETAIL_LIMIT = 20;

/** slug 唯一约束（P2002）冲突时的建包重试次数。 */
const IMPORT_SLUG_CREATE_ATTEMPTS = 10;

export interface TopicPackExportMaterial {
  displayName: string;
  sourceKind: string;
  /** 正文的 SHA-256（sha256:<hex>）；导入端据此校验正文完整性。 */
  checksum: string;
  /** 抽取后的 Markdown 正文。 */
  markdown: string;
}

export interface TopicPackExportBundle {
  format: 'topic-pack';
  version: number;
  exportedAt: string;
  pack: {
    slug: string;
    title: string;
    summary: string | null;
    audience: string | null;
    scopeInclude: string[];
    scopeExclude: string[];
  };
  materials: TopicPackExportMaterial[];
}

function sha256(text: string): string {
  return `sha256:${createHash('sha256').update(text).digest('hex')}`;
}

/** 导出：声明 + 资料正文（含校验和）。资料正文缺失的记录跳过并记入 failed。 */
export async function exportTopicPack(packId: string): Promise<TopicPackExportBundle & {
  skipped: Array<{ name: string; reason: string }>;
}> {
  const pack = await findTopicPackById(packId);
  if (!pack) throw new TopicPackError('方向不存在', 404);
  const owner = topicOwnerKey(pack.id);
  const rows = await listPackMaterialRows(pack.id);
  const materials: TopicPackExportMaterial[] = [];
  const skipped: Array<{ name: string; reason: string }> = [];
  for (const row of rows) {
    const material = readMaterialFromOwners([owner], row.materialId);
    if (!material || !material.markdown.trim()) {
      skipped.push({ name: row.displayName, reason: '正文缺失或为空' });
      continue;
    }
    materials.push({
      displayName: row.displayName,
      sourceKind: row.sourceKind,
      checksum: sha256(material.markdown),
      markdown: material.markdown,
    });
  }
  return {
    format: 'topic-pack',
    version: TOPIC_PACK_EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
    pack: {
      slug: pack.slug,
      title: pack.title,
      summary: pack.summary,
      audience: pack.audience,
      scopeInclude: scopeListFromColumn(pack.scopeInclude),
      scopeExclude: scopeListFromColumn(pack.scopeExclude),
    },
    materials,
    skipped,
  };
}

export interface TopicPackImportResult extends TopicSyncResult {
  packId: string;
  slug: string;
  title: string;
  /** 正文校验和不匹配而未入库的份数 */
  checksumMismatch: number;
  /** 失败总条数（含 failed 明细被截断未列出的部分） */
  failedCount: number;
  /** failed 明细中被截断省略的条数（failedCount - failed.length） */
  failedTruncated: number;
}

function optionalText(raw: unknown, maxChars: number): string | null {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  return text.slice(0, maxChars);
}

/** slug 冲突时追加 `-2`、`-3`…（导入不覆盖既有包，但也不因同名而失败）。 */
async function uniqueSlug(base: string): Promise<string> {
  const normalized = normalizeSlug(base) || `imported-${randomUUID().slice(0, 8)}`;
  let candidate = normalized;
  for (let i = 2; i <= 50; i += 1) {
    const existing = await findTopicPackBySlug(candidate);
    if (!existing) return candidate;
    const suffix = `-${i}`;
    candidate = `${normalized.slice(0, 64 - suffix.length)}${suffix}`;
  }
  return `imported-${randomUUID().slice(0, 12)}`;
}

function isUniqueConstraintError(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'P2002';
}

/**
 * 建包并处理 slug 竞态：uniqueSlug 是「查重 → 建行」两步，两个并发导入可能同时通过查重，
 * 后到者会在 slug 唯一约束上抛 P2002。捕获后重新查重取下一个后缀重试，而不是落 500。
 */
async function createPackWithUniqueSlug(
  baseSlug: string,
  data: Omit<Prisma.topic_packsUncheckedCreateInput, 'slug'>
): Promise<Awaited<ReturnType<typeof createTopicPackRow>>> {
  for (let attempt = 0; attempt < IMPORT_SLUG_CREATE_ATTEMPTS; attempt += 1) {
    const slug = await uniqueSlug(baseSlug);
    try {
      return await createTopicPackRow({ data: { ...data, slug } });
    } catch (error) {
      if (!isUniqueConstraintError(error)) throw error;
      logger.warn('[topic-pack] 导入建包 slug 冲突，重试下一个后缀', { slug, attempt: attempt + 1 });
    }
  }
  throw new TopicPackError('导入标识冲突，请稍后重试', 409);
}

/** 导入失败补偿：删除刚建的包（级联清索引行）并清掉专题归属目录里已写入的正文。 */
async function rollbackImportedPack(packId: string): Promise<void> {
  try {
    await deleteTopicPackRow(packId);
  } catch (error) {
    logger.warn('[topic-pack] 导入失败回滚：删除专题包行失败', {
      packId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  try {
    purgeOwnerMaterials(topicOwnerKey(packId));
  } catch (error) {
    logger.warn('[topic-pack] 导入失败回滚：清理资料目录失败', {
      packId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * 导入：校验 bundle 形状 → 建新包（draft）→ 逐份解析正文并落专题目录 + 索引。
 * 导入的包默认 draft：必须由运营确认声明后才能开放入口（避免未经审阅的包直接对外）。
 *
 * 失败回滚：任何一步抛错或最终 added === 0 时，删除刚建的包并清理已写入的专题资料目录，
 * 避免留下空/半成品 draft 包。
 */
export async function importTopicPack(
  raw: unknown,
  adminId: string | null
): Promise<TopicPackImportResult> {
  const bundle = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  if (!bundle) throw new TopicPackError('导入内容不是有效的方向数据');
  if (bundle.format !== 'topic-pack') throw new TopicPackError('导入内容不是方向导出文件');
  const version = Number(bundle.version);
  if (!Number.isInteger(version) || version < 1 || version > TOPIC_PACK_EXPORT_VERSION) {
    throw new TopicPackError(`不支持的导出文件版本：${String(bundle.version)}`);
  }
  const packInput = bundle.pack && typeof bundle.pack === 'object'
    ? (bundle.pack as Record<string, unknown>)
    : null;
  // 与 createTopicPack 同一口径：标题最多 80 字。旧实现按 120 截断，可导入出后台表单
  // 自己都保存不了的超长方向名（create/update 会拒绝 >80）。
  const title = String(packInput?.title ?? '').trim();
  if (!title) throw new TopicPackError('导入内容缺少方向名称');
  if (title.length > 80) throw new TopicPackError('方向名称不能超过 80 字');
  const materialsRaw = Array.isArray(bundle.materials) ? bundle.materials : [];
  if (!materialsRaw.length) throw new TopicPackError('导入内容没有任何资料');
  if (materialsRaw.length > TOPIC_PACK_IMPORT_HARD_MATERIAL_LIMIT) {
    throw new TopicPackError(
      `导入资料数超过 ${TOPIC_PACK_IMPORT_HARD_MATERIAL_LIMIT} 份硬上限，请拆分后导入`
    );
  }

  const pack = await createPackWithUniqueSlug(String(packInput?.slug || ''), {
    title,
    summary: optionalText(packInput?.summary, 300),
    audience: optionalText(packInput?.audience, 120),
    scopeInclude: normalizeScopeList(packInput?.scopeInclude).length
      ? JSON.stringify(normalizeScopeList(packInput?.scopeInclude))
      : null,
    scopeExclude: normalizeScopeList(packInput?.scopeExclude).length
      ? JSON.stringify(normalizeScopeList(packInput?.scopeExclude))
      : null,
    status: 'draft',
    entryEnabled: false,
    createdBy: adminId,
  });

  const owner = topicOwnerKey(pack.id);
  const result: TopicPackImportResult = {
    ...emptySyncResult(),
    packId: pack.id,
    slug: pack.slug,
    title: pack.title,
    checksumMismatch: 0,
    failedCount: 0,
    failedTruncated: 0,
  };

  let failedCount = 0;
  // failed 明细有上限：50MB 请求体可塞入海量超限条目，逐条展开会形成请求→响应放大。
  const pushFailed = (name: string, reason: string) => {
    failedCount += 1;
    if (result.failed.length < TOPIC_PACK_IMPORT_FAILED_DETAIL_LIMIT) {
      result.failed.push({ name, reason });
    }
  };

  try {
    let ordinal = 0;
    for (const item of materialsRaw.slice(0, TOPIC_PACK_MATERIAL_LIMIT)) {
      const record = item && typeof item === 'object' ? (item as Record<string, unknown>) : null;
      const displayName = String(record?.displayName || '').trim().slice(0, 200) || '未命名资料';
      const markdown = typeof record?.markdown === 'string' ? record.markdown : '';
      const expected = typeof record?.checksum === 'string' ? record.checksum : '';
      if (!markdown.trim()) {
        pushFailed(displayName, '正文为空');
        continue;
      }
      if (expected && sha256(markdown) !== expected) {
        result.checksumMismatch += 1;
        pushFailed(displayName, '正文校验和不匹配（文件可能被改动）');
        continue;
      }
      if (Buffer.byteLength(markdown, 'utf-8') > MAX_UPLOAD_BYTES) {
        pushFailed(displayName, '文件超过 10MB');
        continue;
      }
      const parsed = await parseDocument(Buffer.from(markdown, 'utf-8'), displayName.endsWith('.md') ? displayName : `${displayName}.md`);
      if (parsed.status !== 'ok') {
        pushFailed(displayName, parsed.message || parsed.rejectReason || '解析失败');
        continue;
      }
      // 资料 id 用新包 id + 序号派生，保证同包内稳定且不与既有资料冲突
      const materialId = uuidFromSeed(`topic-import::${pack.id}::${ordinal}::${displayName}`);
      const materialRecord: MaterialRecord = {
        id: materialId,
        userId: owner,
        name: displayName,
        ext: parsed.ext,
        format: parsed.format,
        size: Buffer.byteLength(markdown, 'utf-8'),
        charCount: parsed.markdown.length,
        structure: parsed.structure,
        anchors: parsed.anchors,
        warnings: parsed.warnings,
        createdAt: new Date().toISOString(),
        contentHash: sha256(parsed.markdown).slice('sha256:'.length),
        origin: 'upload',
      };
      writeMaterial(materialRecord, parsed.markdown);
      await upsertPackMaterialRow(pack.id, {
        packId: pack.id,
        materialId,
        sourceKind: 'upload',
        displayName,
        sourceRef: `import:${pack.slug}`,
        contentHash: materialRecord.contentHash ?? null,
        ordinal,
      });
      result.added.push(displayName);
      ordinal += 1;
    }
    // 超过上限的份必须如实报 failed：静默 slice 会让运营看到「导入成功」却丢了资料。
    for (const extra of materialsRaw.slice(TOPIC_PACK_MATERIAL_LIMIT)) {
      const extraName = String((extra as { displayName?: unknown } | null)?.displayName || '').trim()
        || '未命名资料';
      pushFailed(extraName, `超过 ${TOPIC_PACK_MATERIAL_LIMIT} 份上限，未导入`);
    }

    if (result.added.length === 0) {
      throw new TopicPackError(`导入失败：没有任何资料通过校验（共 ${failedCount} 份失败）`, 400);
    }

    await touchTopicPackSyncedAt(pack.id, new Date());
    enqueueTopicPackIndex(pack.id);
    result.failedCount = failedCount;
    result.failedTruncated = Math.max(0, failedCount - result.failed.length);
    logger.info('[topic-pack] 导入专题包', {
      packId: pack.id,
      slug: pack.slug,
      added: result.added.length,
      failed: failedCount,
      failedTruncated: result.failedTruncated,
      by: adminId,
    });
    return result;
  } catch (error) {
    await rollbackImportedPack(pack.id);
    throw error;
  }
}

/** 由种子生成稳定的 uuid 形态 id（与 sync 服务的 stableMaterialId 同思路）。 */
function uuidFromSeed(seed: string): string {
  const hash = createHash('md5').update(seed).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20, 32)}`;
}
