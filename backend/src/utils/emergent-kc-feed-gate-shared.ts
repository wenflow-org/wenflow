/**
 * feed-gate 共享常量 / 模式（2026-12-21 夜间拆分：utils 600 行预算；原 emergent-kc-feed-gate-feed.ts 超预算）。
 * 只放跨模块常量与纯函数，无 DB/IO 依赖；对外仍由 emergent-kc-feed-gate-feed.ts re-export 保持导出兼容。
 */
export const EMERGENT_KC_FEED_GATE_RUN_EVIDENCE_KEY = 'kc:emergent-feed-gate-run';
export const EMERGENT_KC_FEED_GATE_RUN_SCHEMA = 'kc:emergent-feed-gate-run/v1';
/** gate 决策读投影的 schema 标识（投影不新写库：直接读 gate-run 账本，保留原审计行）。 */
export const EMERGENT_FEED_GATE_PROJECTION_SCHEMA = 'kc:emergent-feed-gate-projection/v1';

export type EmergentFeedGateMode = 'off' | 'shadow' | 'on';

export function resolveEmergentFeedGateMode(raw: string | undefined = process.env.KC_EMERGENT_FEED_GATE): EmergentFeedGateMode {
  if (raw === 'on') return 'on';
  if (raw === 'off') return 'off';
  return 'shadow';
}
