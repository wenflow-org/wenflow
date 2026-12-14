/**
 * 出站 LLM 请求限流（RPM，令牌桶）。
 *
 * 两条独立通道（互不共享额度），由 `ExecutionChannel.quota` 选择：
 *  - platformRpmLimiter：平台全局出站（真实用户 / 平台自身调用）
 *  - virtualLearnerRpmLimiter：虚拟学习者专属（ExecutionChannel.kind === 'simulation'）
 *
 * 身份字段 `sourceEntry === 'simulation'` 仍是追溯口径；策略选择统一走
 * `resolveExecutionChannel`（见 execution-channel.ts），本模块不自判 sourceEntry。
 *
 * 语义：rpm <= 0 表示不限。超过预算时「等待」而非报错，让自动驾驶自然变慢。
 * 突发额度约 1 秒（capacity = ceil(rpm/60)），避免闲置后一次性打出一分钟的请求。
 * 注意：按「逻辑调用」计数，单次调用内部的上游重试不额外计数（重试由网关 retryBudget 约束）。
 */

export interface RpmLimiterStats {
  name: string;
  /** 上限；0 = 不限 */
  rpm: number;
  /** 限额内剩余可立即发起的请求数 */
  available: number;
  /** 当前在途（已 acquire 未 release） */
  inFlight: number;
  /** 排队等待令牌的请求数 */
  queued: number;
}

export class RpmLimiter {
  private rpm: number;
  private tokens: number;
  private lastRefillMs: number;
  private inFlight = 0;
  private highWaiters: Array<(release: () => void) => void> = [];
  private normalWaiters: Array<(release: () => void) => void> = [];
  private timer: NodeJS.Timeout | null = null;

  constructor(public readonly name: string, rpm = 0) {
    this.rpm = normalizeRpm(rpm);
    this.tokens = this.capacity();
    this.lastRefillMs = Date.now();
  }

  private capacity(): number {
    return this.rpm > 0 ? Math.max(1, Math.ceil(this.rpm / 60)) : 0;
  }

  getRpm(): number {
    return this.rpm;
  }

  setRpm(value: number): void {
    this.rpm = normalizeRpm(value);
    this.tokens = this.capacity();
    this.lastRefillMs = Date.now();
    // 放宽后立刻唤醒排队者
    void this.drain();
  }

  private refill(now: number): void {
    if (this.rpm <= 0) return;
    const cap = this.capacity();
    const elapsed = now - this.lastRefillMs;
    if (elapsed <= 0) return;
    this.tokens = Math.min(cap, this.tokens + (elapsed * this.rpm) / 60000);
    this.lastRefillMs = now;
  }

  /**
   * 获取一个令牌；返回 release()，调用方必须在请求结束后调用（用于在途计数）。
   * rpm<=0 时立即返回，仅计在途。
   * opts.maxWaitMs > 0 时排队超时返回 null（调用方按 rate_limit 处理）——
   * 防止饱和时无界排队把延迟越叠越高（调用方重试 → 队列更长 的放大回路）。
   */
  async acquire(opts?: {
    maxWaitMs?: number;
    priority?: 'high' | 'normal';
    signal?: AbortSignal;
  }): Promise<(() => void) | null> {
    if (opts?.signal?.aborted) {
      return null;
    }
    const maxWaitMs = opts?.maxWaitMs ?? 0;
    const priority = opts?.priority ?? 'normal';
    const signal = opts?.signal;
    if (this.rpm <= 0) {
      this.inFlight += 1;
      return () => { this.inFlight = Math.max(0, this.inFlight - 1); };
    }
    this.refill(Date.now());
    if (this.tokens >= 1) {
      this.tokens -= 1;
      this.inFlight += 1;
      return () => { this.inFlight = Math.max(0, this.inFlight - 1); };
    }
    return new Promise<(() => void) | null>((resolve) => {
      let settled = false;
      let timer: NodeJS.Timeout | null = null;
      const queue = priority === 'high' ? this.highWaiters : this.normalWaiters;
      const cleanup = () => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        if (signal) {
          signal.removeEventListener('abort', onAbort);
        }
      };
      const removeWaiter = () => {
        const i = queue.indexOf(waiter);
        if (i >= 0) queue.splice(i, 1);
      };
      const onAbort = () => {
        removeWaiter();
        if (settled) return;
        settled = true;
        cleanup();
        resolve(null);
      };
      const waiter = (release: () => void) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(release);
      };
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }
      if (maxWaitMs > 0) {
        timer = setTimeout(() => {
          timer = null;
          removeWaiter();
          if (settled) return;
          settled = true;
          cleanup();
          resolve(null);
        }, maxWaitMs);
        if (typeof timer.unref === 'function') timer.unref();
      }
      queue.push(waiter);
      this.schedule();
    });
  }

  private nextWaiter(): ((release: () => void) => void) | undefined {
    if (this.highWaiters.length > 0) return this.highWaiters.shift();
    return this.normalWaiters.shift();
  }

  private totalQueued(): number {
    return this.highWaiters.length + this.normalWaiters.length;
  }

  private schedule(): void {
    if (this.timer) return;
    const waitMs = this.rpm > 0 ? Math.max(5, Math.ceil(60000 / this.rpm)) : 25;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.drain();
    }, waitMs);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  private drain(): void {
    // 放宽为「不限」：立即放行所有排队者
    if (this.rpm <= 0) {
      while (this.totalQueued() > 0) {
        const waiter = this.nextWaiter() as (release: () => void) => void;
        this.inFlight += 1;
        waiter(() => { this.inFlight = Math.max(0, this.inFlight - 1); });
      }
      return;
    }
    this.refill(Date.now());
    while (this.tokens >= 1 && this.totalQueued() > 0) {
      const waiter = this.nextWaiter() as (release: () => void) => void;
      this.tokens -= 1;
      this.inFlight += 1;
      waiter(() => { this.inFlight = Math.max(0, this.inFlight - 1); });
    }
    if (this.totalQueued() > 0) this.schedule();
  }

  stats(): RpmLimiterStats {
    return {
      name: this.name,
      rpm: this.rpm,
      available: this.rpm > 0 ? Math.floor(this.tokens) : -1,
      inFlight: this.inFlight,
      queued: this.totalQueued(),
    };
  }
}

function normalizeRpm(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.min(100_000, Math.max(1, Math.round(num)));
}

/** 平台全局出站限流（真实用户 / 平台自身调用） */
export const platformRpmLimiter = new RpmLimiter('platform', 0);

/**
 * 虚拟学习者专属出站限流（ExecutionChannel.kind === 'simulation'，平台默认模型走此主桶）。
 * 由 `virtualLearnerRpmLimit` 配置；配额桶语义见 execution-channel.ts。
 */
export const virtualLearnerRpmLimiter = new RpmLimiter('virtual-learner', 0);

/**
 * simulation 通道的非默认模型子桶（如经 user-provider 绑定 agnes 的分组）：
 * 与主桶同吃 virtualLearnerRpmLimit（按模型各一份），彼此独立——ds/agnes 的并发与
 * RPM 互不挤占（2026-10-02 模型分组 A/B 跑批引入）。
 */
const simulationModelLimiters = new Map<string, RpmLimiter>();
let simulationModelRpm = 0;

export function getSimulationModelLimiter(model: string): RpmLimiter {
  const key = String(model || '').trim() || 'default';
  let limiter = simulationModelLimiters.get(key);
  if (!limiter) {
    limiter = new RpmLimiter(`virtual-learner:${key}`, simulationModelRpm);
    simulationModelLimiters.set(key, limiter);
  }
  return limiter;
}

/** 设置同步：主桶与全部模型子桶统一对齐（新子桶创建时继承 simulationModelRpm） */
export function setSimulationModelRpm(value: number): void {
  simulationModelRpm = normalizeRpm(value);
  for (const limiter of simulationModelLimiters.values()) limiter.setRpm(simulationModelRpm);
}

export function getSimulationModelStats(): RpmLimiterStats[] {
  return Array.from(simulationModelLimiters.values()).map((limiter) => limiter.stats());
}
