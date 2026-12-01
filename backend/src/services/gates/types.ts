/**
 * 语义门控的统一判决契约（2026-12-01）。
 *
 * 定位：不是模型路由，也不是 provider 适配层。Embedding / Rerank / Decision 仍各走各的
 * 配置与调用协议；这里只统一「一次判定怎么表达」——动作、置信度、三段式档位、失败语义。
 *
 * 三段式（用户 2026-12-01 定调）：
 *   high   ≥ 0.85  直接采信，交给代码硬闸；
 *   mid    0.45–0.85 主模型复核或向学生追问，不硬裁；
 *   low    < 0.45  忽略，按保守默认继续。
 *
 * 每个门自己决定失败语义（fail-open / fail-closed），但必须把 fallback 原因写进判决，
 * 不允许出现「静默降级、下游把缺失当正常」。
 */

export type GateAction = 'pass' | 'drop' | 'cap' | 'mask' | 'ask' | 'escalate';
export type GateBand = 'high' | 'mid' | 'low';
export type GateFallback = 'disabled' | 'not-configured' | 'timeout' | 'error';

export interface GateThresholds {
  high: number;
  low: number;
}

export const DEFAULT_GATE_THRESHOLDS: GateThresholds = { high: 0.85, low: 0.45 };

export interface GateVerdict<T = unknown> {
  /** 门名，用于日志/计数，如 material-quality / board-spoiler / teaching-precheck */
  gate: string;
  action: GateAction;
  /** 0–1；确定性门用 1，模型门用校准概率；没有概率时给 0 并带 fallback */
  confidence: number;
  band: GateBand;
  reason: string;
  evidence?: T;
  provider?: string;
  model?: string;
  latencyMs?: number;
  /** 非空表示这次没有采信模型结果，按该原因走了保守路径 */
  fallback?: GateFallback;
}

export function gateBand(
  confidence: number,
  thresholds: GateThresholds = DEFAULT_GATE_THRESHOLDS,
): GateBand {
  const value = Number.isFinite(confidence) ? confidence : 0;
  if (value >= thresholds.high) return 'high';
  if (value >= thresholds.low) return 'mid';
  return 'low';
}

/** 统一构造，避免各门手写 band 时口径漂移。 */
export function gateVerdict<T = unknown>(
  input: Omit<GateVerdict<T>, 'band'> & { thresholds?: GateThresholds },
): GateVerdict<T> {
  const { thresholds, ...rest } = input;
  return { ...rest, band: gateBand(rest.confidence, thresholds) };
}
