/**
 * 门控最小遥测（2026-12-01）。
 *
 * 只做三件事：进程内计数、异常/慢调用结构化日志、供健康面读取的快照。
 * 不新建表——正常判定量大且价值低；失败、超时、掉档才值得长期留痕（走 degradation_events）。
 */
import { logger } from '../../utils/logger';
import type { GateAction, GateFallback, GateVerdict } from './types';

export interface GateTelemetrySample extends GateVerdict {
  /** 输入规模，便于定位「大材料把上游打超时」 */
  inputChars?: number;
  /** 命中的字段/路径数，不记录原文 */
  hitCount?: number;
  /** 是否命中缓存（离线门常用） */
  cached?: boolean;
}

export interface GateStats {
  calls: number;
  pass: number;
  drop: number;
  cap: number;
  mask: number;
  ask: number;
  escalate: number;
  fallbacks: number;
  totalLatencyMs: number;
  maxLatencyMs: number;
}

const stats = new Map<string, GateStats>();

function emptyStats(): GateStats {
  return {
    calls: 0,
    pass: 0,
    drop: 0,
    cap: 0,
    mask: 0,
    ask: 0,
    escalate: 0,
    fallbacks: 0,
    totalLatencyMs: 0,
    maxLatencyMs: 0,
  };
}

function bumpAction(target: GateStats, action: GateAction): void {
  target[action] += 1;
}

export interface GateTelemetryOptions {
  /**
   * always = 每次记一条（低频离线门用）；
   * anomaly（默认）= 只记非 pass / 有 fallback / 慢调用，避免课堂逐轮刷日志；
   * never = 只计数。
   */
  log?: 'always' | 'anomaly' | 'never';
  /** 慢调用阈值；默认 1500ms（覆盖决策模型 p95） */
  slowMs?: number;
}

/** 记录一次门控判决；任何字段都不含密钥/原文。 */
export function recordGateTelemetry(
  sample: GateTelemetrySample,
  options: GateTelemetryOptions = {},
): GateVerdict {
  const { gate, action, fallback, latencyMs } = sample;
  const current = stats.get(gate) ?? emptyStats();
  current.calls += 1;
  bumpAction(current, action);
  if (fallback) current.fallbacks += 1;
  if (Number.isFinite(latencyMs)) {
    const value = Math.max(0, Number(latencyMs));
    current.totalLatencyMs += value;
    current.maxLatencyMs = Math.max(current.maxLatencyMs, value);
  }
  stats.set(gate, current);

  const slowMs = options.slowMs ?? 1_500;
  const anomaly = action !== 'pass'
    || Boolean(fallback)
    || (Number.isFinite(latencyMs) && Number(latencyMs) >= slowMs);
  const logMode = options.log ?? 'anomaly';
  if (logMode === 'always' || (logMode === 'anomaly' && anomaly)) {
    logger.info('[gate] 判定', {
      gate,
      action,
      band: sample.band,
      confidence: Number(sample.confidence.toFixed(3)),
      reason: String(sample.reason || '').slice(0, 160),
      provider: sample.provider ?? null,
      model: sample.model ?? null,
      latencyMs: sample.latencyMs ?? null,
      fallback: sample.fallback ?? null,
      inputChars: sample.inputChars ?? null,
      hitCount: sample.hitCount ?? null,
      cached: sample.cached ?? null,
    });
  }

  return sample;
}

/** 供健康面/脚本读取；平均耗时在读取时算，不污染热路径。 */
export function snapshotGateStats(): Record<string, GateStats & { avgLatencyMs: number }> {
  const out: Record<string, GateStats & { avgLatencyMs: number }> = {};
  for (const [gate, value] of stats.entries()) {
    out[gate] = {
      ...value,
      avgLatencyMs: value.calls > 0 ? Math.round(value.totalLatencyMs / value.calls) : 0,
    };
  }
  return out;
}

/** 测试用：清空计数。 */
export function resetGateStatsForTests(): void {
  stats.clear();
}

/** 给调用方拼 fallback 原因用，避免各门自己发明字符串。 */
export function fallbackOf(error: unknown): GateFallback {
  const err = error as { name?: unknown; code?: unknown; message?: unknown; cause?: { name?: unknown; code?: unknown; message?: unknown } } | null | undefined;
  const code = String(err?.code ?? '').trim().toUpperCase();
  const causeCode = String(err?.cause?.code ?? '').trim().toUpperCase();
  const name = String(err?.name ?? '');
  const causeName = String(err?.cause?.name ?? '');

  // 类型化错误码 / 错误名优先于中文文案启发式
  if (code === 'DECISION_DISABLED' || causeCode === 'DECISION_DISABLED') return 'disabled';
  if (code === 'DECISION_PROVIDER_NOT_CONFIGURED' || causeCode === 'DECISION_PROVIDER_NOT_CONFIGURED') {
    return 'not-configured';
  }
  if (
    name === 'AbortError'
    || causeName === 'AbortError'
    || code === 'ETIMEDOUT'
    || code === 'ECONNABORTED'
    || code === 'ABORT_ERR'
    || code.includes('TIMEOUT')
    || causeCode === 'ETIMEDOUT'
    || causeCode === 'ECONNABORTED'
    || causeCode === 'ABORT_ERR'
    || causeCode.includes('TIMEOUT')
  ) {
    return 'timeout';
  }

  const message = String(err?.message ?? error ?? '');
  // 决策 provider 的超时/未配置信息在 DecisionError.cause 里；只看顶层 message 会把
  // 「所有 provider 均调用失败」误判成 error，遥测里就看不到真实降级原因。
  const causeMessage = String(err?.cause?.message ?? '');
  const text = `${message} ${causeMessage}`;
  if (/timeout|timed out|abort|超时/i.test(text)) return 'timeout';
  if (/not.?configured|未配置|没有可用/i.test(text)) return 'not-configured';
  if (/disabled|停用/i.test(text)) return 'disabled';
  return 'error';
}
