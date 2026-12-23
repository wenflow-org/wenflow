/**
 * 资料上传规则（页面文案 / input accept / 上传前拦截 / 大小提示）的单一来源 —— R13。
 *
 * 此前 /library 把同一份规则写了四遍（accept、SUPPORTED_EXTS、格式提示、空态描述），
 * 且各自漂移：文案写「Word / PPT / Excel」，accept 只认 .docx/.pptx/.xlsx，用户拿
 * .doc 来才被打回；单文件上限（后端 MAX_UPLOAD_BYTES=10MB）也只字未提。
 *
 * 后端真相见 backend/src/services/materials/document-parser.types.ts：
 *   SUPPORTED_DOCUMENT_EXTS = pdf/docx/pptx/xlsx/csv/rtf/epub + txt/md/markdown
 *   LEGACY_DOCUMENT_EXTS    = doc/ppt/xls（拒收，提示另存）
 *   MAX_UPLOAD_BYTES        = 10 * 1024 * 1024
 * 单测 v2library.upload-rules.test.ts 会直接读后端源码核对清单与上限，
 * 后端增删格式/改上限而这里没跟上时会失败。
 */

export interface MaterialUploadFormat {
  /** 用户可读格式名（页面提示与报错共用）。 */
  label: string;
  /** 对应扩展名（不带点）。 */
  exts: readonly string[];
}

/** 与后端 SUPPORTED_DOCUMENT_EXTS 同集合；顺序按用户认知排列（PDF / Office / 文本 / 其他）。 */
export const MATERIAL_UPLOAD_FORMATS: readonly MaterialUploadFormat[] = [
  { label: 'PDF', exts: ['pdf'] },
  { label: 'Word(.docx)', exts: ['docx'] },
  { label: 'PPT(.pptx)', exts: ['pptx'] },
  { label: 'Excel(.xlsx)', exts: ['xlsx'] },
  { label: 'TXT', exts: ['txt'] },
  { label: 'Markdown(.md/.markdown)', exts: ['md', 'markdown'] },
  { label: 'CSV', exts: ['csv'] },
  { label: 'RTF', exts: ['rtf'] },
  { label: 'EPUB', exts: ['epub'] },
];

/** 允许上传的扩展名（小写、不带点），accept 与前端拦截共用这一份。 */
export const MATERIAL_UPLOAD_EXTS: readonly string[] = MATERIAL_UPLOAD_FORMATS.flatMap((format) => format.exts);

/** input[type=file] 的 accept：由同一份清单生成，不再手写第二份。 */
export const MATERIAL_UPLOAD_ACCEPT = MATERIAL_UPLOAD_EXTS.map((ext) => `.${ext}`).join(',');

/** 页面格式提示：由同一份清单生成。 */
export const MATERIAL_UPLOAD_FORMAT_HINT = MATERIAL_UPLOAD_FORMATS.map((format) => format.label).join(' / ');

/** legacy 二进制格式：后端明确拒收（legacy_format），只能另存为新格式。 */
export const MATERIAL_UPLOAD_LEGACY_EXTS: readonly string[] = ['doc', 'ppt', 'xls'];
export const MATERIAL_UPLOAD_LEGACY_HINT = '旧版 .doc / .ppt / .xls 不支持，请先另存为 .docx / .pptx / .xlsx 后重试';

/** 单文件上限，与后端 MAX_UPLOAD_BYTES 同值（10 MiB；multer 与 parseDocument 双重拦截）。 */
export const MATERIAL_MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

/** 字节展示（与资料库页头/卡片同一口径：单位与数值间留一个空格）。 */
export function formatMaterialBytes(bytes: number): string {
  const value = Number(bytes) || 0;
  if (value <= 0) return '0 B';
  if (value >= 1024 * 1024) return `${Math.round((value / 1024 / 1024) * 10) / 10} MB`;
  if (value >= 1024) return `${Math.round(value / 1024)} KB`;
  return `${value} B`;
}

/**
 * 大小提示：单文件上限始终显示；总计（quotaBytes 来自后端 library.quotaBytes，0=不限）
 * 在首屏 loading 时先留空，避免把「还没拉到配额」误写成「不限」。
 */
export function formatMaterialUploadLimit(quotaBytes: number, loading = false): string {
  const single = `单文件 ≤ ${formatMaterialBytes(MATERIAL_MAX_UPLOAD_BYTES)}`;
  if (loading) return single;
  const quota = Number(quotaBytes) || 0;
  return quota > 0 ? `${single}，总计 ${formatMaterialBytes(quota)}` : `${single}，总计不限`;
}

/** 页面常驻的完整上传规则一句话（格式 / 单文件与总计 / 旧版提示）。 */
export function formatMaterialUploadRules(quotaBytes: number, loading = false): string {
  return `支持 ${MATERIAL_UPLOAD_FORMAT_HINT}。${formatMaterialUploadLimit(quotaBytes, loading)}。${MATERIAL_UPLOAD_LEGACY_HINT}。`;
}

/** 取小写扩展名（不含点）；无扩展名返回空串。 */
export function materialExtOf(name: string): string {
  return (/\.([a-z0-9]+)$/i.exec(name || '')?.[1] || '').toLowerCase();
}

/**
 * 上传前拦截（拖拽不受 accept 约束，后端的 400 也只会给一句概述）：
 * 返回 null 表示可交给后端；否则返回可直接展示的中文原因。
 * 顺序：旧版/不支持格式 → 空文件 → 单文件上限 → 剩余配额。
 */
export function materialUploadProblem(
  file: { name: string; size: number },
  usedBytes: number,
  quotaBytes: number
): string | null {
  const ext = materialExtOf(file.name);
  if (MATERIAL_UPLOAD_LEGACY_EXTS.includes(ext)) {
    return `「${file.name}」${MATERIAL_UPLOAD_LEGACY_HINT}`;
  }
  if (!MATERIAL_UPLOAD_EXTS.includes(ext)) {
    return `「${file.name}」格式不支持，可上传 ${MATERIAL_UPLOAD_FORMAT_HINT} 文件`;
  }
  if (file.size <= 0) {
    return `「${file.name}」是空文件，换一份试试`;
  }
  if (file.size > MATERIAL_MAX_UPLOAD_BYTES) {
    return `「${file.name}」超过单文件上限（${formatMaterialBytes(MATERIAL_MAX_UPLOAD_BYTES)}），请压缩或拆分后重试`;
  }
  if (quotaBytes > 0) {
    const remaining = quotaBytes - usedBytes;
    if (file.size > remaining) {
      return `「${file.name}」超出剩余容量（剩余 ${formatMaterialBytes(Math.max(0, remaining))}）`;
    }
  }
  return null;
}
