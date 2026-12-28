/**
 * 文档「单一结构坐标」：从解析层 `anchors` 确定性生成全篇 sectionId。
 *
 * 为什么需要：同一份上传文档此前被切出三套互不相认的坐标——
 *   - `material-pack.builder` 从 anchors 造 `pack.sections[].id = s-N`（但只在 pack 内编号）；
 *   - `material-chunker` 造 `c-N` 向量块，只带 heading 文本、没有 section 坐标；
 *   - `path-material-brief` 让 LLM 从 24k 采样里手抄 `toc`，截断即丢后半篇。
 *
 * 本模块只做一件事：**按 anchors 的出现顺序生成稳定、连续、去重的 `s-N`**。
 * pack 的章节、向量块的 sectionId、brief 的目录都从这里取号，任何一方都不再自行编号。
 *
 * 规则：
 *   - 过滤空标题与「（无标题）」占位；
 *   - 标题归一（去空白 + 小写）后去重，保留首次出现位置；
 *   - id 连续（s-1、s-2…），跳号/重名的来源被彻底消除；
 *   - 文档级坐标**不设 24 条上限**（pack 只取前 N 条，向量块可覆盖全文）；
 *     调用方需要窗口时自己传 limit。
 */
import type { DocumentAnchor } from './document-parser.types';

export interface MaterialSectionCoordinateEntry {
  /** 稳定章节键：s-1、s-2… */
  id: string;
  /** 章节标题（原文措辞，未截断） */
  title: string;
  /** 该章第一条锚点的正文预览（可空） */
  preview: string;
}

const UNTITLED_HEADING = '（无标题）';

/** 标题比对归一：去空白 + 小写（仅用于去重/对齐，不改变展示标题）。 */
export function normalizeSectionTitle(title: string): string {
  return String(title || '').replace(/\s+/g, '').toLowerCase();
}

/**
 * anchors → 全篇章节坐标。
 * 同一标题只保留首次出现（后续同名锚点归入同一章）。
 * 2026-12-26 真实压测修复：当 `stratified=true` 且章节数超过 `limit`（如 MDN 40 节 > 24 节上限）时，
 * 先按全文分配规范坐标 `s-1..s-M`，再均匀分层抽样保留首/中/尾 `limit` 个章节，
 * 避免后半文档（如 ETag / 304 / Validation）在 path-planning 阶段彻底不可见。
 */
export function buildSectionCoordinate(
  anchors: readonly DocumentAnchor[] | null | undefined,
  options: { limit?: number; stratified?: boolean } = {}
): MaterialSectionCoordinateEntry[] {
  const limit = Math.max(0, Math.floor(Number(options.limit ?? Number.POSITIVE_INFINITY)));
  if (limit === 0) return [];
  const all: MaterialSectionCoordinateEntry[] = [];
  const seen = new Set<string>();
  for (const anchor of anchors ?? []) {
    const title = String(anchor?.heading || '').trim();
    if (!title || title === UNTITLED_HEADING) continue;
    const key = normalizeSectionTitle(title);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    all.push({
      id: `s-${all.length + 1}`,
      title,
      preview: String(anchor?.preview || '').trim(),
    });
    if (!options.stratified && all.length >= limit) break;
  }
  if (!options.stratified || all.length <= limit) return all;
  if (limit === 1) return [all[0]];
  const sampled: MaterialSectionCoordinateEntry[] = [];
  const pickedIndexes = new Set<number>();
  for (let i = 0; i < limit; i += 1) {
    const idx = Math.round((i * (all.length - 1)) / (limit - 1));
    if (!pickedIndexes.has(idx)) {
      pickedIndexes.add(idx);
      sampled.push(all[idx]);
    }
  }
  return sampled;
}