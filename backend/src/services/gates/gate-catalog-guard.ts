/**
 * 门控目录 ↔ 实际遥测发射点的静态对账（纯函数，无 IO / 无 DB）。
 *
 * 背景（2026-12-09 审计）：`gate-catalog.ts` 是健康面的唯一数据源，但它的条目与实际
 * `recordGateTelemetry({ gate: '<id>' })` 的发射点之间**没有任何机器对账**。实测三类错位：
 *   ① id 不一致：目录写 `path-topology-decision`，代码 emit `path-planning-topology-decision`
 *      ⇒ 健康面该条目永远 idle，看起来「没跑过」，实际每轮路径生成都在跑；
 *   ② 孤儿 decision-gate：目录登记了 4 条 decision-gate，TS 里 0 个发射点
 *      （简答判分已迁到 rubric 模型、retention probe 复用同一判分链）⇒ 计数失真；
 *   ③ 未登记：`board-spoiler` / `material-fit` / `material-quality` / `material-rerank`
 *      四个真实在发遥测的 gate 完全不在目录里 ⇒ 健康面看不见。
 *
 * 三类错位都会让「契约层说得很满、实际承重很少」这件事**看起来像正常**。本模块把它们变成
 * 可判定的缺口清单，由 `scripts/check-gate-catalog.ts` 渲染成退出码。
 *
 * 口径：
 *   - **decision-gate 必须有发射点**——它代表「有模型判定在跑」，没有发射点就是虚假健康面；
 *   - **发射点必须登记**——任何 `gate: '<id>'` 都要在目录里有条目，否则遥测无处可读；
 *   - **code-gate 不要求发射点**——确定性门可以只在代码路径里跑、不记遥测（如 FSRS 引擎），
 *     目录里登记它是为了让健康面能显示「这一层存在」。
 */

import type { GateCatalogEntry, GateCatalogKind } from './gate-catalog';

/** 一处 `recordGateTelemetry({ gate: '<id>' })` 发射点（CLI 扫描结果）。 */
export interface GateEmitter {
  gateId: string;
  /** 相对 src 的路径，便于定位 */
  file: string;
}

export type GateCatalogViolationKind =
  | 'catalog-id-duplicate'
  | 'decision-gate-without-emitter'
  | 'emitted-not-in-catalog';

export interface GateCatalogViolation {
  kind: GateCatalogViolationKind;
  gateId: string;
  detail: string;
  /** 相关文件（发射点或目录侧），便于定位 */
  files: string[];
}

export interface GateCatalogReport {
  /** 目录条目数 */
  catalogSize: number;
  /** 发射点去重后的 gate id 数 */
  emittedSize: number;
  /** 按 kind 分组的计数，便于健康面/日志摘要 */
  byKind: Record<GateCatalogViolationKind, number>;
  violations: GateCatalogViolation[];
}

function kindOf(entry: GateCatalogEntry): GateCatalogKind {
  return entry.kind;
}

/**
 * 对账目录与发射点。
 *
 * 只判「是否可达 / 是否对得上」，不判阈值、不判 kind 是否合理（后者属产品口径）。
 */
export function collectGateCatalogGaps(
  catalog: ReadonlyArray<GateCatalogEntry>,
  emitters: ReadonlyArray<GateEmitter>,
): GateCatalogReport {
  const violations: GateCatalogViolation[] = [];

  // ① 目录 id 唯一性：重名会让健康面两行同名、统计互相覆盖
  const catalogById = new Map<string, GateCatalogEntry>();
  const duplicateIds = new Set<string>();
  for (const entry of catalog) {
    if (catalogById.has(entry.id)) duplicateIds.add(entry.id);
    else catalogById.set(entry.id, entry);
  }
  for (const id of [...duplicateIds].sort()) {
    violations.push({
      kind: 'catalog-id-duplicate',
      gateId: id,
      detail: `门控目录里 ${id} 出现了多次（健康面统计会互相覆盖）`,
      files: ['services/gates/gate-catalog.ts'],
    });
  }

  // ② 发射点按 id 汇聚
  const emitterFiles = new Map<string, Set<string>>();
  for (const e of emitters) {
    if (!emitterFiles.has(e.gateId)) emitterFiles.set(e.gateId, new Set());
    emitterFiles.get(e.gateId)!.add(e.file);
  }

  // ③ 模型判定门必须有发射点（code-gate / rerank-gate 豁免：确定性/打分路径可以不记遥测）
  // decision-gate = 经统一判定层的语义判定；llm-judge = 主对话模型 rubric 复核 —— 两者都代表
  // 「有模型判定在跑」，没有发射点就是虚假健康面。
  const checkedGates = new Set<string>();
  for (const entry of catalog) {
    if (checkedGates.has(entry.id)) continue;
    checkedGates.add(entry.id);
    if (kindOf(entry) !== 'decision-gate' && kindOf(entry) !== 'llm-judge') continue;
    if (emitterFiles.has(entry.id)) continue;
    violations.push({
      kind: 'decision-gate-without-emitter',
      gateId: entry.id,
      detail: `目录登记为 ${entry.kind}（「${entry.label}」），但 TS 里没有任何 gate: '${entry.id}' 发射点`
        + '——健康面会永远显示 idle，看起来像没跑过。要么接线发射点，要么从目录移除。',
      files: ['services/gates/gate-catalog.ts'],
    });
  }

  // ④ 发射点必须登记（否则遥测无处可读）
  for (const [gateId, files] of [...emitterFiles.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (catalogById.has(gateId)) continue;
    violations.push({
      kind: 'emitted-not-in-catalog',
      gateId,
      detail: `代码在发 gate: '${gateId}' 的遥测，但门控目录里没有它`
        + '——健康面看不见这个门，降级/失败率无从观测。请在 GATE_CATALOG 里登记。',
      files: [...files].sort(),
    });
  }

  const byKind: Record<GateCatalogViolationKind, number> = {
    'catalog-id-duplicate': 0,
    'decision-gate-without-emitter': 0,
    'emitted-not-in-catalog': 0,
  };
  for (const v of violations) byKind[v.kind] += 1;

  return {
    catalogSize: catalog.length,
    emittedSize: emitterFiles.size,
    byKind,
    violations,
  };
}

const KIND_LABEL: Record<GateCatalogViolationKind, string> = {
  'catalog-id-duplicate': '目录 id 重复',
  'decision-gate-without-emitter': 'decision-gate 无发射点',
  'emitted-not-in-catalog': '发射点未登记',
};

export function formatGateCatalogReport(report: GateCatalogReport): string {
  const lines: string[] = [
    `目录 ${report.catalogSize} 条 / 发射点 ${report.emittedSize} 个`,
  ];
  for (const v of report.violations) {
    lines.push(`✖ [${KIND_LABEL[v.kind]}] ${v.gateId}`);
    lines.push(`  ${v.detail}`);
    if (v.files.length > 0) lines.push(`  位置：${v.files.join(', ')}`);
  }
  return lines.join('\n');
}
