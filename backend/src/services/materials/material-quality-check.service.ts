/**
 * 上传资料的离线质量检查（2026-12-01）。
 *
 * 用户上传是显式意图：**不阻塞上传、不自动删除文件**。这里只把质量判决异步写进资料记录，
 * 供自动选材链过滤（`quality.action === 'reject'`）；显式挂载仍可按用户自己的选择使用。
 *
 * 与 path-material-collect 的联网质量门共用 `gateMaterialDocument` 同一套口径，
 * 但体裁拒收（教研论文/教材评论）也在这里生效。
 */
import { logger } from '../../utils/logger';
import { gateMaterialDocument, isMaterialQualityGateEnabled, type MaterialGateVerdict } from './material-quality-gate';
import { readMaterial, readRecord, updateRecord, type MaterialRecord } from './material-store';

export interface MaterialQualityCheckOptions {
  /** 目标主题；上传时通常只有文件名，优先用已有 brief.subject。 */
  topic?: string;
  /** 测试注入。 */
  gate?: typeof gateMaterialDocument;
}

export async function checkUploadedMaterialQuality(
  userId: string,
  materialId: string,
  text: string,
  options: MaterialQualityCheckOptions = {},
): Promise<MaterialGateVerdict | null> {
  const record = readRecord(userId, materialId);
  if (!record) return null;
  const gate = options.gate ?? gateMaterialDocument;
  const verdict = await gate({
    topic: options.topic || record.brief?.subject || record.name,
    title: record.name,
    url: record.sourceUrl || '',
    text,
  });
  if (!verdict) return null;
  updateRecord(userId, materialId, { quality: verdict });
  return verdict;
}

/**
 * 上传成功后 fire-and-forget 调度。质量门未启用/未配置时直接跳过，不在测试里留定时器。
 */
export function scheduleUploadedMaterialQualityCheck(
  userId: string,
  materialId: string,
  text: string,
  options: MaterialQualityCheckOptions = {},
): void {
  if (!options.gate && !isMaterialQualityGateEnabled()) return;
  setImmediate(() => {
    void checkUploadedMaterialQuality(userId, materialId, text, options).catch((error) => {
      logger.warn('[material-quality-check] 上传资料离线质检失败（fail-open）', {
        userId,
        materialId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  });
}

/**
 * 路径生成前的兜底：上传后异步质检可能还没跑完，这里只对「尚无 quality」的选中资料补判，
 * 最多等 deadlineMs（默认 3s）。超时/失败都按原记录继续——路径生成不被质检拖死。
 */
export async function ensureMaterialQualityVerdicts(
  userId: string,
  records: MaterialRecord[],
  options: { deadlineMs?: number; gate?: typeof gateMaterialDocument } = {},
): Promise<MaterialRecord[]> {
  const pending = records.filter((record) => !record.quality);
  if (pending.length === 0) return records;
  if (!options.gate && !isMaterialQualityGateEnabled()) return records;
  const gate = options.gate ?? gateMaterialDocument;

  const jobs = pending.map(async (record) => {
    try {
      const source = readMaterial(userId, record.id);
      if (!source || !String(source.markdown || '').trim()) return record;
      const verdict = await gate({
        topic: record.brief?.subject || record.name,
        title: record.name,
        url: record.sourceUrl || '',
        text: source.markdown,
      });
      if (!verdict) return record;
      return updateRecord(userId, record.id, { quality: verdict }) ?? { ...record, quality: verdict };
    } catch (error) {
      logger.warn('[material-quality-check] 路径生成前补判失败（fail-open）', {
        userId,
        materialId: record.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return record;
    }
  });

  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), options.deadlineMs ?? 3_000);
  });
  try {
    const updated = await Promise.race([Promise.all(jobs), timeout]);
    if (!updated) return records;
    const byId = new Map(updated.map((record) => [record.id, record]));
    return records.map((record) => byId.get(record.id) ?? record);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
