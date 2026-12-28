/**
 * `materialRefs` —— 里程碑/任务 → **资料条目**的结构化引用（可自动验收）。
 *
 * 为什么需要它：此前只在提示词里"要求模型提到资料章节名"，代码不校验、也不落库，
 * 于是无法自动验收（英文资料 + 中文讲解时字符串比对命中 0），也无法让学习者回看原文。
 *
 * 本模块只做**确定性的核对**（不含语义判断）：
 *   - `quote` 必须能在该资料包的文本里**逐字找到**（空白归一后比对）；
 *   - `sectionId` 给了就按 id 核对并采用；给了不存在的 id 或没给时，按 quote 命中章节标题定位，命不中则置空（不因 sectionId 丢弃引用）；
 *   - 核对不通过的引用**一律丢弃**（宁缺勿编）。
 *
 * 形状：`{ packIndex, sectionId, sectionTitle, quote }`。
 */
import type { PromptMaterial } from './material-prompt-projection';

export interface MaterialRef {
  /** 资料包下标（0 = 附件最先、联网在后，与提示词里的顺序一致）。 */
  packIndex: number;
  /** 本地附件 id（联网资料为 null）：前端「点开看原文」用 */
  materialId: string | null;
  /** 资料章节 id（如 s-3）；无法定位时为 null。 */
  sectionId: string | null;
  /** 资料章节标题（便于前端直接展示"对应资料哪一节"）。 */
  sectionTitle: string | null;
  /** 逐字引文（已核对存在于资料正文/章节/要点中）。 */
  quote: string;
  /**
   * 联网资料出处（仅 materialId=null 的联网引用携带；2026-09-24）。
   * 学习者侧据此展示「网络资料：域名」并可跳原文，而不是哑禁用按钮。
   * 旧路径落库的引用没有这两个字段（undefined），前端按空处理。
   */
  sourceUrl?: string | null;
  sourceTitle?: string | null;
}

/** 单个里程碑/任务最多保留几条资料引用（防提示词与前端被刷屏）。 */
export const MAX_MATERIAL_REFS = 3;
/** 引文最短长度（太短无鉴别力，如"图"）。 */
const MIN_QUOTE_CHARS = 4;
/** 引文最长长度（前端展示用）。 */
const MAX_QUOTE_CHARS = 120;

/** 空白归一：全角/半角空格、换行、制表符统一成单空格，便于逐字比对。 */
function normalizeWhitespace(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

/** 资料包的"可核对文本"：章节标题/摘要 + 要点引文 + 要点正文 + tldr + brief（目录/概述）。 */
function packText(material: PromptMaterial): string {
  const parts: string[] = [];
  for (const section of material.sections || []) {
    if (section.title) parts.push(section.title);
    const extra = section as unknown as { excerpt?: unknown; summary?: unknown; gist?: unknown };
    if (typeof extra.excerpt === 'string' && extra.excerpt) parts.push(extra.excerpt);
    if (typeof extra.summary === 'string' && extra.summary) parts.push(extra.summary);
    if (typeof extra.gist === 'string' && extra.gist) parts.push(extra.gist);
  }
  for (const point of material.keyPoints || []) {
    if (point.cite) parts.push(point.cite);
    if (point.text) parts.push(point.text);
  }
  if (material.tldr) parts.push(material.tldr);
  if (material.brief) {
    if (material.brief.overview) parts.push(material.brief.overview);
    for (const item of material.brief.toc || []) {
      if (item.title) parts.push(item.title);
      if (item.gist) parts.push(item.gist);
    }
  }
  return normalizeWhitespace(parts.join(' '));
}

/** 逐字核对：归一化后的引文必须出现在该包的可核对文本里。 */
export function isQuoteVerbatim(quote: string, material: PromptMaterial): boolean {
  const normalized = normalizeWhitespace(quote);
  if (normalized.length < MIN_QUOTE_CHARS) return false;
  return packText(material).includes(normalized);
}

/** 按 sectionId 或标题反查章节标题（用于补全展示信息）。 */
function resolveSection(material: PromptMaterial, sectionId: string | null, quote: string) {
  const sections = material.sections || [];
  if (sectionId) {
    const byId = sections.find((section) => section.id === sectionId);
    if (byId) return byId;
  }
  // 未给 id（或给了不存在的 id）：用引文去命中章节标题，命不中就留空
  const normalizedQuote = normalizeWhitespace(quote);
  const byQuote = sections.find((section) => section.title && normalizedQuote.includes(normalizeWhitespace(section.title)));
  return byQuote || null;
}

/**
 * 把模型给的引用归一成**可核对**的引用列表：核对不过的丢弃、去重、截断。
 * 拿不到资料或引用全不可核对 → 返回空数组（调用方据此不落该键）。
 */
export function normalizeMaterialRefs(raw: unknown, materials: PromptMaterial[] | null | undefined): MaterialRef[] {
  if (!Array.isArray(raw) || !Array.isArray(materials) || materials.length === 0) return [];
  const out: MaterialRef[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const quote = normalizeWhitespace(record.quote ?? record.cite ?? record.text).slice(0, MAX_QUOTE_CHARS);
    if (!quote) continue;
    const packIndex = Number(record.packIndex);
    // packIndex 缺省/越界时，按引文在所有资料里找（模型经常忘记填 packIndex）
    const candidates = Number.isInteger(packIndex) && packIndex >= 0 && packIndex < materials.length
      ? [materials[packIndex]]
      : materials;
    const hit = candidates.find((material) => isQuoteVerbatim(quote, material));
    if (!hit) continue;
    const section = resolveSection(
      hit,
      typeof record.sectionId === 'string' && record.sectionId ? record.sectionId : null,
      quote
    );
    const key = `${section?.id || ''}|${quote}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      packIndex: materials.indexOf(hit),
      materialId: hit.materialId || null,
      sectionId: section?.id || null,
      sectionTitle: section?.title || null,
      quote,
      // 出处钉在写入侧（联网引用在路径详情可溯源）；本地附件的出处就是附件本身
      sourceUrl: hit.materialId ? null : hit.sourceUrl,
      sourceTitle: hit.materialId ? null : hit.title,
    });
    if (out.length >= MAX_MATERIAL_REFS) break;
  }
  return out;
}

/** 面向学习者的短标签：优先章节标题，其次引文片段。 */
export function describeMaterialRef(ref: MaterialRef): string {
  if (ref.sectionTitle) return ref.sectionTitle;
  return ref.quote.length > 24 ? `${ref.quote.slice(0, 24)}…` : ref.quote;
}

/**
 * 引用列表 → 章节序号覆盖摘要（运行期守卫用，纯函数）。
 *
 * 为什么需要：20 goal 复核发现 cpa/mbsr 的末阶段**有资料却一条引用都没写**，
 * 而日志只在有引用时输出，缺口完全不可见。这里把「几条、覆盖到第几节」变成
 * 可记录/可告警的事实（只观测，不补写引用——自动绑定会制造不可核对的伪引用）。
 */
export function summarizeSectionRefPositions(refs: unknown): {
  count: number;
  minSection: number | null;
  maxSection: number | null;
} {
  const ordinals: number[] = [];
  if (Array.isArray(refs)) {
    for (const ref of refs) {
      const sectionId = typeof (ref as { sectionId?: unknown })?.sectionId === 'string'
        ? String((ref as { sectionId?: string }).sectionId)
        : '';
      if (!/^s-\d+$/.test(sectionId)) continue;
      const ordinal = Number(sectionId.slice(2));
      if (Number.isFinite(ordinal) && ordinal > 0) ordinals.push(ordinal);
    }
  }
  return {
    count: ordinals.length,
    minSection: ordinals.length ? Math.min(...ordinals) : null,
    maxSection: ordinals.length ? Math.max(...ordinals) : null,
  };
}

export interface MaterialCoverageStage {
  stageNumber: number;
  refs: number;
  minSection: number | null;
  maxSection: number | null;
}

export interface MaterialCoverageAssessment {
  /** 有资料但零引用的阶段（按序号升序）。 */
  zeroRefStages: number[];
  /** 全路径引用触达的最大章节序号；无引用时为 null。 */
  maxSection: number | null;
  /** 阶段数 ≥3、资料 ≥9 节，但所有引用都停在文档前半（运行期「后半覆盖」缺口）。 */
  lowCoverage: boolean;
}

/**
 * 全路径资料覆盖体检（纯函数，运行期告警用）。
 * 只判断「缺口是否存在」，不做任何补写——引用必须逐字可核对，系统不能替模型编。
 */
export function assessMaterialCoverage(
  stages: MaterialCoverageStage[],
  totalSections: number
): MaterialCoverageAssessment {
  const list = Array.isArray(stages) ? stages : [];
  const zeroRefStages = list
    .filter((stage) => Number(stage?.refs) === 0)
    .map((stage) => Number(stage?.stageNumber))
    .filter((stageNumber) => Number.isFinite(stageNumber))
    .sort((a, b) => a - b);
  const sections = list
    .filter((stage) => Number(stage?.refs) > 0 && stage?.maxSection !== null && Number.isFinite(Number(stage?.maxSection)))
    .map((stage) => Number(stage.maxSection));
  const maxSection = sections.length ? Math.max(...sections) : null;
  const lowCoverage = list.length >= 3
    && Number(totalSections) >= 9
    && maxSection !== null
    && maxSection <= Number(totalSections) / 2;
  return { zeroRefStages, maxSection, lowCoverage };
}
