/**
 * 执行通道（ExecutionChannel）：从请求上下文派生的**执行策略**视图。
 *
 * 身份 vs 策略边界：
 * - `sourceEntry` 是**身份/追溯**字段（user/test/admin/platform/arena/lab/simulation/
 *   system-canary），继续用于遥测、日志与落库；本模块只读取它，**不改写、不重命名、
 *   不删除**，也不把它替换成策略字段。
 * - `ExecutionChannel` 只承载**执行策略**：通道类别（real/simulation）、排队优先级
 *   （high/normal）、配额桶（platform/virtual-learner）。它是从 context 派生的纯函数
 *   结果，**不落库**。
 *
 * 本模块无 IO、无全局可变状态（`INTERACTIVE_SKILLS` 为构建后只读的常量集合）。
 */
import type { SourceEntry } from './context';

export type ExecutionChannelKind = 'real' | 'simulation';

export type ExecutionChannelPriority = 'high' | 'normal';

export type ExecutionChannelQuota = 'platform' | 'virtual-learner';

export interface ExecutionChannel {
  kind: ExecutionChannelKind;
  priority: ExecutionChannelPriority;
  quota: ExecutionChannelQuota;
}

/**
 * 交互式技能：用户正在等待回复的对话链环节，出站限流排队时优先放行。
 * 该集合的**唯一声明处**——原 api-gateway/index.ts 的副本已迁到这里。
 */
const INTERACTIVE_SKILLS: ReadonlySet<string> = new Set([
  'teaching-turn',
  'teaching-opening',
  'goal-conversation',
  'teaching-wrapup',
]);

export interface ExecutionChannelInput {
  /**
   * 身份字段。接受 `SourceEntry` 与 `ExecutionContext` 中已有的 `'system-canary'`
   * （两者当前未统一；此处仅读取用于派生策略，绝不回写）。
   */
  sourceEntry?: SourceEntry | 'system-canary';
  skillId?: string;
}

/**
 * 解析执行策略通道（纯函数，无副作用）：
 * - simulation → kind=simulation、quota=virtual-learner；其余（含空输入）→ real/platform；
 * - 交互式技能 → priority=high，其余 → normal。
 */
export function resolveExecutionChannel(input: ExecutionChannelInput): ExecutionChannel {
  const simulation = input.sourceEntry === 'simulation';
  const interactive = Boolean(input.skillId && INTERACTIVE_SKILLS.has(input.skillId));
  return {
    kind: simulation ? 'simulation' : 'real',
    priority: interactive ? 'high' : 'normal',
    quota: simulation ? 'virtual-learner' : 'platform',
  };
}
