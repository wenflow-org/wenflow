/**
 * Sandbox Resolver（L2 声明化装配）
 *
 * 让 core 文件声明的 `sandbox:<agentAlias>.<key>` ref 在运行时真正可解析：
 *  - 解析失败打 warn（把"纯文档/静默脱节"变成运行时可见）
 *  - 不改变现有装配行为（当前仍是编排代码装配，本服务做声明↔运行时对账）
 *
 * 第三阶段（2026-08）：状态池 shape 以 provider 注册表集中声明——
 * 各业务链只提供原始 context，池形状由 provider 决定，为声明驱动装配提供统一挂点。
 */

export interface SandboxResolveResult {
  path: string;
  value: unknown;
  resolved: boolean;
  missing: string | null;
}

/**
 * 按点路径从状态池取值。
 * @param path   不含 agent 前缀的沙盘键，形如 `collectedData.state`
 * @param pool   该 agent 的状态池对象（由编排代码按声明键组装）
 */
export function resolveSandboxPath(path: string, pool: Record<string, unknown>): SandboxResolveResult {
  const parts = path.split('.');
  let cur: unknown = pool;
  for (const part of parts) {
    if (cur && typeof cur === 'object' && part in (cur as Record<string, unknown>)) {
      cur = (cur as Record<string, unknown>)[part];
    } else {
      return {
        path,
        value: undefined,
        resolved: false,
        missing: `缺少 ${part}（路径 ${path}）`,
      };
    }
  }
  return { path, value: cur, resolved: true, missing: null };
}

export interface SandboxRefsCheckResult {
  refs: SandboxResolveResult[];
  missingCount: number;
  resolvedCount: number;
}

/**
 * 批量校验某 agent 声明的 sandbox refs 能否从状态池解析。
 * 纯对账：缺键不抛错，返回明细供调用方打 warn/落观测。
 */
export function checkSandboxRefs(
  agentAlias: string,
  sandboxPaths: string[],
  pools: Record<string, Record<string, unknown>>
): SandboxRefsCheckResult {
  const pool = pools[agentAlias];
  if (!pool) {
    const refs = sandboxPaths.map((path) => ({
      path,
      value: undefined,
      resolved: false,
      missing: `${path}（agent ${agentAlias} 无状态池）`,
    }));
    return { refs, missingCount: refs.length, resolvedCount: 0 };
  }

  const refs = sandboxPaths.map((path) => resolveSandboxPath(path, pool));
  return {
    refs,
    missingCount: refs.filter((r) => !r.resolved).length,
    resolvedCount: refs.filter((r) => r.resolved).length,
  };
}

/**
 * 从 core 文件声明的 inputs 里提取 sandbox ref（拆分 agent 别名与池内路径）。
 * 动态读取声明，core yaml 变更后自动生效。
 * 例：`sandbox:goal.collectedData.state` → { agentAlias: 'goal', path: 'collectedData.state' }
 *
 * @param options.includeOptional 置 true 时连 `type: <t>?` 的可选输入一起纳入（path-task-design/
 *   path-kc-mapping 这类「声明即通道」的 skill 用它做通道级对账：#192 之前可选键被整类跳过，
 *   于是声明了一堆沙盘键、池里一个都没有也没人发现）。
 */
export async function extractSandboxRefsFromCore(
  skillId: string,
  options: { includeOptional?: boolean } = {}
): Promise<Array<{ agentAlias: string; path: string }>> {
  try {
    const { scanCoreFiles } = await import('../prompt-lab/core-file-loader');
    const core = scanCoreFiles().files.find((file) => file.skillId === skillId);
    if (!core?.inputs) return [];
    const refs: Array<{ agentAlias: string; path: string }> = [];
    for (const input of core.inputs) {
      if (input.kind !== 'sandbox' || !input.sandboxPath) continue;
      // 可选输入（声明 type 以 ? 结尾，如 string?）默认不参与必填对账：
      // 这类键只在特定场景注入（如 path 的 adjustments 只在「补充说明重规划」出现），
      // 普通流程缺失属正常，不应刷「声明与装配脱节」告警。
      if (!options.includeOptional && typeof input.type === 'string' && input.type.trim().endsWith('?')) continue;
      const dotIndex = input.sandboxPath.indexOf('.');
      if (dotIndex === -1) {
        refs.push({ agentAlias: input.sandboxPath, path: '' });
        continue;
      }
      refs.push({
        agentAlias: input.sandboxPath.slice(0, dotIndex),
        path: input.sandboxPath.slice(dotIndex + 1),
      });
    }
    return refs;
  } catch {
    return [];
  }
}

// ============================================================
// 统一对账入口：extract + filter + check + warn（各业务链一行接入）
// ============================================================

export interface CheckAgentSandboxRefsOptions {
  /** 对账失败时 warn 日志的附加上下文 */
  warnContext?: Record<string, unknown>;
  /** 连同 `type: <t>?` 的可选输入一起对账（见 extractSandboxRefsFromCore） */
  includeOptional?: boolean;
}

/**
 * 校验某 skill 声明的、归属某 agent 的 sandbox refs 能否从状态池解析。
 * 缺键打 warn（不阻断）；无声明/无状态池时静默返回。
 */
export async function checkAgentSandboxRefs(
  skillId: string,
  agentAlias: string,
  pools: Record<string, Record<string, unknown>>,
  options: CheckAgentSandboxRefsOptions = {}
): Promise<SandboxRefsCheckResult | null> {
  try {
    const refs = await extractSandboxRefsFromCore(skillId, { includeOptional: options.includeOptional });
    const agentRefs = refs.filter((ref) => ref.agentAlias === agentAlias);
    if (agentRefs.length === 0) return null;

    const result = checkSandboxRefs(agentAlias, agentRefs.map((ref) => ref.path), pools);
    if (result.missingCount > 0) {
      const { logger } = await import('../../utils/logger');
      logger.warn(`[sandbox-resolver] ${skillId} 沙盘声明键运行时不可解析（声明与装配脱节）`, {
        agentAlias,
        ...(options.warnContext || {}),
        missing: result.refs.filter((r) => !r.resolved).map((r) => r.missing),
      });
    }
    return result;
  } catch {
    return null;
  }
}

// ============================================================
// Provider 注册表（L2 第三阶段）：agentAlias → 状态池构造函数
// 各业务链只提供原始 context，池形状由 provider 决定。
// ============================================================

export type SandboxPoolProvider = (context: Record<string, unknown>) => Record<string, Record<string, unknown>>;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function asMessages(value: unknown): Array<{ role: string; content: string }> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
    const record = item as Record<string, unknown>;
    return typeof record.role === 'string' && typeof record.content === 'string'
      ? [{ role: record.role, content: record.content }]
      : [];
  });
}

const poolProviders = new Map<string, SandboxPoolProvider>();

/** 注册某 agent 的状态池构造函数（幂等，重复注册覆盖） */
export function registerSandboxPoolProvider(agentAlias: string, provider: SandboxPoolProvider): void {
  poolProviders.set(agentAlias, provider);
}

export function getSandboxPoolProvider(agentAlias: string): SandboxPoolProvider | undefined {
  return poolProviders.get(agentAlias);
}

export interface CheckFromContextOptions extends CheckAgentSandboxRefsOptions {
  /** 缺 provider 时静默返回（不视为错误） */
  allowMissingProvider?: boolean;
}

/**
 * 从注册表取 provider 构造状态池并校验声明 refs。
 * 业务链接入方式：只传原始 context，池形状由 provider 声明。
 */
export async function checkAgentSandboxRefsFromContext(
  skillId: string,
  agentAlias: string,
  context: Record<string, unknown>,
  options: CheckFromContextOptions = {}
): Promise<SandboxRefsCheckResult | null> {
  const provider = poolProviders.get(agentAlias);
  if (!provider) {
    if (options.allowMissingProvider) return null;
    return null;
  }
  let pools: Record<string, Record<string, unknown>>;
  try {
    pools = provider(context);
  } catch {
    return null;
  }
  return checkAgentSandboxRefs(skillId, agentAlias, pools, options);
}

// ============================================================
// 各业务链的状态池 builder（provider 内部使用；形状集中于此）
// ============================================================

/** goal 链：goal.conversation.service buildPreviousState + 可见历史 */
export function buildGoalSandboxPool(
  previousState: { understanding?: unknown; confirmedProposal?: unknown },
  history: Array<{ role: string; content: string }>
): Record<string, Record<string, unknown>> {
  const latestMessage = history.length > 0 ? history[history.length - 1]?.content : undefined;
  return {
    goal: {
      collectedData: {
        state: previousState,
        history: history.map((msg) => ({ role: msg.role, text: msg.content })),
        understanding: previousState.understanding,
        confirmedProposal: previousState.confirmedProposal ?? null,
        latestMessage,
      },
    },
  };
}

/** teaching 链：AITeachingCoordinator.buildTeachingTurnInput 组装产物 */
export function buildTeachingSandboxPool(options: {
  sessionMessages: Array<{ role: string; content: string }>;
  sessionId: string;
  mode: string;
  topic?: string;
  learnerProjection?: unknown;
  knowledgeState?: unknown;
  classroomContext?: Record<string, unknown>;
  classroomEventContext?: Record<string, unknown>;
  teachingControlContext?: unknown;
  scenario?: Record<string, unknown>;
}): Record<string, Record<string, unknown>> {
  return {
    teaching: {
      session: {
        messages: options.sessionMessages,
        topic: options.topic,
        info: { sessionId: options.sessionId, mode: options.mode },
        evidence: options.sessionMessages,
      },
      learner: { learnerProjection: options.learnerProjection },
      knowledge: { state: options.knowledgeState },
      classroomContext: options.classroomContext || {},
      classroomEventContext: options.classroomEventContext || {},
      controls: { teachingControlContext: options.teachingControlContext },
      scenario: {
        ...(options.scenario || {}),
      },
    },
  };
}

/**
 * stage 链（path-task-design / path-kc-mapping）在 path 池里声明的通道键。
 *
 * #192：这两个 skill 的真实载荷由编排层手工拼装（`stageDesignerInput` / path-kc-mapping 的
 * `{subtasks, milestones, cognitiveCore, prerequisiteTree}`），从不经过 `normalizedInput`；
 * 此前池里没有这些键 ⇒ 「声明 ≠ 载荷」，且这两个 skill 未纳入运行期对账，问题一直不可见。
 * 现在：① 池按本清单显式登记通道（本次未注入的显式 null）；② 真实载荷（injected）覆盖同名键；
 * ③ 调用点在 executeSkill 之前跑 checkAgentSandboxRefs 对账，声明/载荷一旦再次漂移就会 warn。
 *
 * #192 复核残留：path-kc-mapping / path-reviewer 声明的它是**顶层** `prerequisiteTree`
 * （载荷即 `kcMapperInput.prerequisiteTree` / path-generation 的评审入参），此前只在
 * AgentContractView 登记了从不存在的 `normalizedInput.prerequisiteTree` ⇒ 声明恒不可解析。
 */
export const PATH_STAGE_SANDBOX_KEYS = [
  'milestones',
  'subtasks',
  'cognitiveCore',
  'prerequisiteTree',
  'existingKcs',
  'candidateKcs',
  'materials',
  'repairHints',
  'supplementRequest',
  'schoolAnchor',
  'pathStageMap',
  'allPreviousStageTasks',
  'previousStageOutcome',
] as const;

/** path 链：path.coordinator.buildNormalizedGoalInput 确定性定帧结果 + stage 链手工拼装载荷 */
export function buildPathSandboxPool(
  normalizedInputV1: object,
  /** path-task-design / path-kc-mapping 本次真实注入的载荷（键 ∪ PATH_STAGE_SANDBOX_KEYS） */
  injected: Record<string, unknown> = {}
): Record<string, Record<string, unknown>> {
  const pathPool: Record<string, unknown> = {
    normalizedInput: normalizedInputV1,
    replan: null, // goal→path 生成场景无 replan（replan 走 learn 链）
    previousMilestone: null,
    previousStageOutcome: null,
  };
  // 通道登记：声明了但本次未注入的键显式置 null（通道存在≠必须有值），
  // 使 core 的 sandbox:path.* 声明在池里恒可解析；新声明未登记 → 对账 warn。
  for (const key of PATH_STAGE_SANDBOX_KEYS) pathPool[key] = null;
  for (const [key, value] of Object.entries(injected)) pathPool[key] = value;
  return { path: pathPool };
}

// ============================================================
// 内置 provider 注册（各业务链的"状态池装配声明"集中于此）
// ============================================================

/** goal 链：调用方 context = { previousState, history } */
registerSandboxPoolProvider('goal', (context) => {
  const previousStateRaw = context?.previousState;
  const previousState = previousStateRaw && typeof previousStateRaw === 'object' && !Array.isArray(previousStateRaw)
    ? previousStateRaw as { understanding?: unknown; confirmedProposal?: unknown }
    : {};
  return buildGoalSandboxPool(previousState, asMessages(context?.history));
});

/** teaching 链：调用方 context = buildTeachingSandboxPool 的同名字段 */
registerSandboxPoolProvider('teaching', (context) => {
  const mode = typeof context?.mode === 'string' ? context.mode : '';
  const sessionId = typeof context?.sessionId === 'string' ? context.sessionId : '';
  const topic = typeof context?.topic === 'string' ? context.topic : undefined;
  return buildTeachingSandboxPool({
    sessionMessages: asMessages(context?.sessionMessages),
    sessionId,
    mode,
    topic,
    learnerProjection: context?.learnerProjection,
    knowledgeState: context?.knowledgeState,
    classroomContext: asRecord(context?.classroomContext),
    classroomEventContext: asRecord(context?.classroomEventContext),
    teachingControlContext: context?.teachingControlContext,
    scenario: asRecord(context?.scenario),
  });
});

/** path 链：调用方 context = { normalizedInputV1, injected? } */
registerSandboxPoolProvider('path', (context) => {
  const normalizedInputV1 = context?.normalizedInputV1;
  const injected = asRecord(context?.injected);
  return buildPathSandboxPool(
    normalizedInputV1 && typeof normalizedInputV1 === 'object' ? normalizedInputV1 : {},
    injected
  );
});

/**
 * simulation 链：调用方 context = { input }，仿真 skill 的输入字段即状态池
 * （learner/story/visibleContext/currentPhase/previousLearnerState/task 等）。
 * 注意：simulation 是实验链，键为人工约定（seed 不建输入行），对账仅做运行时可见性。
 */
registerSandboxPoolProvider('simulation', (context) => ({
  simulation: asRecord(context?.input),
}));
