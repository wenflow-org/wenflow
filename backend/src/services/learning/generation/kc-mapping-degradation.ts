import { recordDegradation } from '../../../skills/degradation-telemetry';

/**
 * KC 映射降级落账（2026-12-01）：此前失败只写日志，路径/阶段仍报 succeeded，
 * 运营与学习者都看不到「图谱只有 1 个节点」是生成降级而非真实结构。
 */
export function recordKcMappingDegradation(rootCauseMessage: string | null): void {
  const timedOut = Boolean(rootCauseMessage && /timeout|timed out|超时/i.test(rootCauseMessage));
  recordDegradation({
    source: 'learning/path-generation.kc-mapping',
    faultCategory: timedOut ? 'NETWORK_TIMEOUT' : 'UPSTREAM_EMPTY',
    severity: 'P2_DEGRADED',
    impactedDimensions: ['path.kcAnnotation', 'path.conceptGraph'],
    mitigationApplied: 'path-without-kc-graph',
    rootCauseMessage,
  });
}
