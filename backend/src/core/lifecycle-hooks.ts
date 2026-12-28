/**
 * 全平台统一生命周期 Hook 内核（core 层，零业务依赖）。
 *
 * 设计目标：
 * 1. 全仓唯一 Hook 执行原语，供 skill / goal / path / teaching / wrapup / profile 六层共用，
 *    消除平行数组循环与散装内联护栏的混用；
 * 2. 强制按 `stage × phase × role` 分层打标与聚合统计，清晰区分：
 *    - gate（阻断/裁决）
 *    - observe（只读采样，框架层禁止改写下游值）
 *    - rewrite（确定性文本/结构卫生改写）
 *    - effect（落库/完成后的旁路副作用）
 * 3. 明确 transform / side-effect Hook 的故障边界（`failMode: 'open' | 'closed'`），兼顾课堂容错与 outbox 重投语义；
 *    动态注册的 observe phase 始终 fail-open（只记录/回调 onError，不上抛）。
 */

export type HookStage = 'skill' | 'goal' | 'path' | 'teaching' | 'wrapup' | 'profile';
export type HookPhase = 'before' | 'afterModel' | 'afterCommit' | 'onError';
export type HookRole = 'gate' | 'observe' | 'rewrite' | 'effect';
export type HookFailMode = 'open' | 'closed';

export type TransformHookAction = 'pass' | 'flag' | 'rewrite';

export type TransformHookOutcome<TValue> =
  | { action: 'pass' }
  | { action: 'flag'; reason?: string }
  | { action: 'rewrite'; value: TValue; reason?: string };

export interface HookMetadata {
  readonly id: string;
  readonly stage: HookStage;
  readonly phase: HookPhase;
  readonly role: HookRole;
  readonly priority: number;
  readonly failMode?: HookFailMode;
}

export interface SyncTransformHook<TContext, TValue> extends HookMetadata {
  readonly role: 'observe' | 'rewrite';
  enabled?: (ctx: TContext, value: TValue) => boolean;
  run: (ctx: TContext, value: TValue) => TransformHookOutcome<TValue>;
}

export interface AsyncTransformHook<TContext, TValue> extends HookMetadata {
  readonly role: 'observe' | 'rewrite';
  enabled?: (ctx: TContext, value: TValue) => boolean;
  run: (ctx: TContext, value: TValue) => TransformHookOutcome<TValue> | Promise<TransformHookOutcome<TValue>>;
}

export interface SideEffectHook<TContext> extends HookMetadata {
  readonly role: 'effect';
  enabled?: (ctx: TContext) => boolean;
  run: (ctx: TContext) => void | Promise<void>;
}

export interface HookTraceRecord {
  id: string;
  stage: HookStage;
  phase: HookPhase;
  role: HookRole;
  action: 'pass' | 'flag' | 'rewrite' | 'veto' | 'ran' | 'skipped' | 'error';
  durationMs: number;
  reason?: string;
  error?: string;
}

export interface HookPipelineRunOptions {
  onError?: (hook: HookMetadata, error: unknown) => void;
}

export interface LifecycleHookStatEntry {
  id: string;
  stage: HookStage;
  phase: HookPhase;
  role: HookRole;
  calls: number;
  passes: number;
  flags: number;
  rewrites: number;
  vetoes: number;
  effects: number;
  skipped: number;
  errors: number;
  totalLatencyMs: number;
  maxLatencyMs: number;
  avgLatencyMs: number;
}

export interface LifecycleHookStatsSnapshot {
  generatedAt: string;
  entries: LifecycleHookStatEntry[];
  byStage: Record<HookStage, {
    totalCalls: number;
    byRole: Record<HookRole, { calls: number; hits: number; errors: number }>;
  }>;
}

const HOOK_STAGES: readonly HookStage[] = ['skill', 'goal', 'path', 'teaching', 'wrapup', 'profile'];
const HOOK_ROLES: readonly HookRole[] = ['gate', 'observe', 'rewrite', 'effect'];

interface InternalStatBucket {
  id: string;
  stage: HookStage;
  phase: HookPhase;
  role: HookRole;
  calls: number;
  passes: number;
  flags: number;
  rewrites: number;
  vetoes: number;
  effects: number;
  skipped: number;
  errors: number;
  totalLatencyMs: number;
  maxLatencyMs: number;
}

const statsStore = new Map<string, InternalStatBucket>();

function statKey(meta: Pick<HookMetadata, 'stage' | 'phase' | 'role' | 'id'>): string {
  return `${meta.stage}:${meta.phase}:${meta.role}:${meta.id}`;
}

export function recordLifecycleHookOutcome(
  meta: Pick<HookMetadata, 'stage' | 'phase' | 'role' | 'id'>,
  action: HookTraceRecord['action'],
  durationMs: number,
): void {
  const key = statKey(meta);
  let bucket = statsStore.get(key);
  if (!bucket) {
    bucket = {
      id: meta.id,
      stage: meta.stage,
      phase: meta.phase,
      role: meta.role,
      calls: 0,
      passes: 0,
      flags: 0,
      rewrites: 0,
      vetoes: 0,
      effects: 0,
      skipped: 0,
      errors: 0,
      totalLatencyMs: 0,
      maxLatencyMs: 0,
    };
    statsStore.set(key, bucket);
  }

  const safeMs = Number.isFinite(durationMs) ? Math.max(0, durationMs) : 0;
  if (action === 'skipped') {
    bucket.skipped += 1;
    return;
  }

  bucket.calls += 1;
  bucket.totalLatencyMs += safeMs;
  if (safeMs > bucket.maxLatencyMs) bucket.maxLatencyMs = safeMs;

  switch (action) {
    case 'pass':
      bucket.passes += 1;
      break;
    case 'flag':
      bucket.flags += 1;
      break;
    case 'rewrite':
      bucket.rewrites += 1;
      break;
    case 'veto':
      bucket.vetoes += 1;
      break;
    case 'ran':
      bucket.effects += 1;
      break;
    case 'error':
      bucket.errors += 1;
      break;
  }
}

export function getLifecycleHookStatsSnapshot(): LifecycleHookStatsSnapshot {
  const entries: LifecycleHookStatEntry[] = [...statsStore.values()]
    .sort((a, b) =>
      a.stage.localeCompare(b.stage)
      || a.phase.localeCompare(b.phase)
      || a.role.localeCompare(b.role)
      || a.id.localeCompare(b.id),
    )
    .map((bucket) => ({
      ...bucket,
      avgLatencyMs: bucket.calls > 0 ? Math.round((bucket.totalLatencyMs / bucket.calls) * 100) / 100 : 0,
    }));

  const byStage = {} as LifecycleHookStatsSnapshot['byStage'];
  for (const stage of HOOK_STAGES) {
    const byRole = {} as Record<HookRole, { calls: number; hits: number; errors: number }>;
    for (const role of HOOK_ROLES) {
      byRole[role] = { calls: 0, hits: 0, errors: 0 };
    }
    byStage[stage] = { totalCalls: 0, byRole };
  }

  for (const entry of entries) {
    const stageSummary = byStage[entry.stage];
    stageSummary.totalCalls += entry.calls;
    const roleSummary = stageSummary.byRole[entry.role];
    roleSummary.calls += entry.calls;
    roleSummary.errors += entry.errors;
    roleSummary.hits += entry.flags + entry.rewrites + entry.vetoes + entry.effects;
  }

  return {
    generatedAt: new Date().toISOString(),
    entries,
    byStage,
  };
}

export function resetLifecycleHookStatsForTests(): void {
  statsStore.clear();
}

function stableSortByPriority<T extends HookMetadata>(hooks: ReadonlyArray<T>): T[] {
  return hooks
    .map((hook, index) => ({ hook, index }))
    .sort((a, b) => (a.hook.priority - b.hook.priority) || (a.index - b.index))
    .map((item) => item.hook);
}

function normalizeTransformOutcome<TValue>(
  hook: Pick<HookMetadata, 'role'>,
  outcome: TransformHookOutcome<TValue>,
  currentValue: TValue,
): { nextValue: TValue; action: 'pass' | 'flag' | 'rewrite'; reason?: string } {
  if (outcome.action === 'pass') {
    return { nextValue: currentValue, action: 'pass' };
  }
  if (outcome.action === 'flag') {
    return { nextValue: currentValue, action: 'flag', reason: outcome.reason };
  }
  // 框架级防篡改约束：observe 角色绝对不允许改写下游业务值。
  if (hook.role === 'observe') {
    return { nextValue: currentValue, action: 'flag', reason: outcome.reason ?? 'observe-rewrite-blocked' };
  }
  return { nextValue: outcome.value, action: 'rewrite', reason: outcome.reason };
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function runTransformHooksSync<TContext, TValue>(
  hooks: ReadonlyArray<SyncTransformHook<TContext, TValue>>,
  ctx: TContext,
  initialValue: TValue,
  options: HookPipelineRunOptions = {},
): { value: TValue; traces: HookTraceRecord[] } {
  let current = initialValue;
  const traces: HookTraceRecord[] = [];

  for (const hook of stableSortByPriority(hooks)) {
    if (hook.enabled && !hook.enabled(ctx, current)) {
      recordLifecycleHookOutcome(hook, 'skipped', 0);
      traces.push({
        id: hook.id,
        stage: hook.stage,
        phase: hook.phase,
        role: hook.role,
        action: 'skipped',
        durationMs: 0,
      });
      continue;
    }

    const startedAt = Date.now();
    try {
      const rawOutcome = hook.run(ctx, current);
      const durationMs = Date.now() - startedAt;
      const normalized = normalizeTransformOutcome(hook, rawOutcome, current);
      current = normalized.nextValue;
      recordLifecycleHookOutcome(hook, normalized.action, durationMs);
      traces.push({
        id: hook.id,
        stage: hook.stage,
        phase: hook.phase,
        role: hook.role,
        action: normalized.action,
        durationMs,
        ...(normalized.reason ? { reason: normalized.reason } : {}),
      });
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      recordLifecycleHookOutcome(hook, 'error', durationMs);
      traces.push({
        id: hook.id,
        stage: hook.stage,
        phase: hook.phase,
        role: hook.role,
        action: 'error',
        durationMs,
        error: errorMessageOf(error),
      });
      options.onError?.(hook, error);
      if (hook.failMode === 'closed') {
        throw error;
      }
    }
  }

  return { value: current, traces };
}

export async function runTransformHooks<TContext, TValue>(
  hooks: ReadonlyArray<AsyncTransformHook<TContext, TValue>>,
  ctx: TContext,
  initialValue: TValue,
  options: HookPipelineRunOptions = {},
): Promise<{ value: TValue; traces: HookTraceRecord[] }> {
  let current = initialValue;
  const traces: HookTraceRecord[] = [];

  for (const hook of stableSortByPriority(hooks)) {
    if (hook.enabled && !hook.enabled(ctx, current)) {
      recordLifecycleHookOutcome(hook, 'skipped', 0);
      traces.push({
        id: hook.id,
        stage: hook.stage,
        phase: hook.phase,
        role: hook.role,
        action: 'skipped',
        durationMs: 0,
      });
      continue;
    }

    const startedAt = Date.now();
    try {
      const rawOutcome = await hook.run(ctx, current);
      const durationMs = Date.now() - startedAt;
      const normalized = normalizeTransformOutcome(hook, rawOutcome, current);
      current = normalized.nextValue;
      recordLifecycleHookOutcome(hook, normalized.action, durationMs);
      traces.push({
        id: hook.id,
        stage: hook.stage,
        phase: hook.phase,
        role: hook.role,
        action: normalized.action,
        durationMs,
        ...(normalized.reason ? { reason: normalized.reason } : {}),
      });
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      recordLifecycleHookOutcome(hook, 'error', durationMs);
      traces.push({
        id: hook.id,
        stage: hook.stage,
        phase: hook.phase,
        role: hook.role,
        action: 'error',
        durationMs,
        error: errorMessageOf(error),
      });
      options.onError?.(hook, error);
      if (hook.failMode === 'closed') {
        throw error;
      }
    }
  }

  return { value: current, traces };
}

export async function runSideEffectHooks<TContext>(
  hooks: ReadonlyArray<SideEffectHook<TContext>>,
  ctx: TContext,
  options: HookPipelineRunOptions = {},
): Promise<{ traces: HookTraceRecord[] }> {
  const traces: HookTraceRecord[] = [];

  for (const hook of stableSortByPriority(hooks)) {
    if (hook.enabled && !hook.enabled(ctx)) {
      recordLifecycleHookOutcome(hook, 'skipped', 0);
      traces.push({
        id: hook.id,
        stage: hook.stage,
        phase: hook.phase,
        role: hook.role,
        action: 'skipped',
        durationMs: 0,
      });
      continue;
    }

    const startedAt = Date.now();
    try {
      await hook.run(ctx);
      const durationMs = Date.now() - startedAt;
      recordLifecycleHookOutcome(hook, 'ran', durationMs);
      traces.push({
        id: hook.id,
        stage: hook.stage,
        phase: hook.phase,
        role: hook.role,
        action: 'ran',
        durationMs,
      });
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      recordLifecycleHookOutcome(hook, 'error', durationMs);
      traces.push({
        id: hook.id,
        stage: hook.stage,
        phase: hook.phase,
        role: hook.role,
        action: 'error',
        durationMs,
        error: errorMessageOf(error),
      });
      options.onError?.(hook, error);
      if (hook.failMode === 'closed') {
        throw error;
      }
    }
  }

  return { traces };
}

export interface DynamicLifecycleHook<TInfo, TPayload, TVeto> extends HookMetadata {
  run: (info: TInfo, payload?: TPayload) => Promise<void | TVeto> | void | TVeto;
}

export interface LifecycleHookRegistry<TInfo, TPayload, TVeto> {
  register: (hook: DynamicLifecycleHook<TInfo, TPayload, TVeto>) => () => void;
  clear: () => void;
  list: () => ReadonlyArray<Pick<HookMetadata, 'id' | 'stage' | 'phase' | 'role' | 'priority'>>;
  runGatePhase: (
    phase: HookPhase,
    info: TInfo,
    isVeto: (outcome: unknown) => outcome is TVeto,
    options?: HookPipelineRunOptions,
  ) => Promise<TVeto | null>;
  runObservePhase: (
    phase: HookPhase,
    info: TInfo,
    payload?: TPayload,
    options?: HookPipelineRunOptions,
  ) => Promise<void>;
}

/**
 * 动态注册型 Hook 容器（供 Skill 执行层等可插拔扩展点复用同一内核与分层统计）。
 */
export function createHookRegistry<TInfo, TPayload = unknown, TVeto = unknown>(): LifecycleHookRegistry<TInfo, TPayload, TVeto> {
  const entries: Array<DynamicLifecycleHook<TInfo, TPayload, TVeto>> = [];

  return {
    register(hook) {
      const existing = entries.findIndex((item) => item.id === hook.id && item.phase === hook.phase);
      if (existing >= 0) entries.splice(existing, 1);
      entries.push(hook);
      return () => {
        const index = entries.findIndex((item) => item === hook);
        if (index >= 0) entries.splice(index, 1);
      };
    },
    clear() {
      entries.length = 0;
    },
    list() {
      return stableSortByPriority(entries).map(({ id, stage, phase, role, priority }) => ({
        id,
        stage,
        phase,
        role,
        priority,
      }));
    },
    async runGatePhase(phase, info, isVeto, options = {}) {
      const selected = stableSortByPriority(entries.filter((item) => item.phase === phase));
      for (const hook of selected) {
        const startedAt = Date.now();
        try {
          const outcome = await hook.run(info);
          const durationMs = Date.now() - startedAt;
          if (isVeto(outcome)) {
            recordLifecycleHookOutcome(hook, 'veto', durationMs);
            return outcome;
          }
          recordLifecycleHookOutcome(hook, 'pass', durationMs);
        } catch (error) {
          const durationMs = Date.now() - startedAt;
          recordLifecycleHookOutcome(hook, 'error', durationMs);
          options.onError?.(hook, error);
          if (hook.failMode === 'closed') {
            throw error;
          }
        }
      }
      return null;
    },
    async runObservePhase(phase, info, payload, options = {}) {
      const selected = stableSortByPriority(entries.filter((item) => item.phase === phase));
      for (const hook of selected) {
        const startedAt = Date.now();
        try {
          await hook.run(info, payload);
          const durationMs = Date.now() - startedAt;
          recordLifecycleHookOutcome(hook, 'pass', durationMs);
        } catch (error) {
          const durationMs = Date.now() - startedAt;
          recordLifecycleHookOutcome(hook, 'error', durationMs);
          options.onError?.(hook, error);
        }
      }
    },
  };
}
