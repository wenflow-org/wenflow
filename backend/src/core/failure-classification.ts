import { isUpstreamFailureCategory } from '../gateway/api-gateway/upstream-failure';

/**
 * Skill 成功率口径剔除清单的 errorCode 真源（与 gateway 的 UPSTREAM_FAILURE_CATEGORIES 同口径，
 * 供只有 errorCode、没有 errorCategory 的旧行/表回退判定）。
 * - 命中上游/基础设施失败码，或 errorCode 含调用方中止片段 → 不计入 skill 成功率分子/分母。
 * - skill-runtime-contract.service.ts 保留同名兼容重导出；prompt-lab 版本仓储直接引用此处。
 */
/** 上游/基础设施失败错误码（重试预算耗尽 / 尝试超时 / 网络瞬断 / 上游限流） */
export const UPSTREAM_FAILURE_CODES = ['RETRY_BUDGET_EXHAUSTED', 'ATTEMPT_TIMEOUT', 'NETWORK_TRANSIENT', 'RATE_LIMITED'] as const;
/** 调用方中止（caller_abort）错误码片段：errorCode 含该片段即视为调用方取消 */
export const CALLER_ABORT_CODE_FRAGMENT = 'CALLER_ABORTED';

/**
 * Agent 调用失败归因分类（调用级，agent_call_logs）。
 * 由 routes/admin/platform.ts 下沉：概览失败归因 / 活动流异常事件 / /agents/logs 类别筛选
 * 三处消费，口径必须同源（归因计数 ↔ 日志列表闭环一致）。
 */
export const timeoutErrorSignals = [
  'timeout',
  'timed out',
  'etimedout',
  'deadline exceeded',
  'request timeout',
  'socket hang up'
];

// 超时识别：优先 errorCode/errorCategory（现代 gateway 行写 errorCode=ATTEMPT_TIMEOUT、errorCategory=provider_timeout），
// 兼容旧行 errorCode 中直接含 timeout 字样（ETIMEDOUT 等）。
// errorCode 允许缺省（2026-09-30 性能批）：7d 趋势行只取 calledAt+success（覆盖索引），超时分类由失败行覆盖层完成
export const isTimeoutLog = (log: { errorCode?: string | null; errorCategory?: string | null }) => {
  const errorCode = String(log.errorCode || '').toLowerCase();
  const errorCategory = String(log.errorCategory || '').toLowerCase();
  return errorCategory.includes('timeout')
    || timeoutErrorSignals.some(signal => errorCode.includes(signal));
};

/**
 * 日志行级超时信号：errorCode 或 error 文本含任一超时信号。
 * `/agents/logs` 的 where 筛选（buildTimeoutCondition）、列表状态标签、计数拆分共用此谓词，
 * 避免「筛选能查到但状态标签不是超时」或列表与计数对不上的口径分裂。
 */
export function isTimeoutSignal(log: { errorCode?: string | null; error?: string | null }): boolean {
  const errorCode = String(log.errorCode || '').toLowerCase();
  const errorText = String(log.error || '').toLowerCase();
  return timeoutErrorSignals.some(signal => errorCode.includes(signal) || errorText.includes(signal));
}

/**
 * 失败归因分类（调用级，agent_call_logs）：
 * - 现代 gateway 行带 errorCategory 列 → 直接采用；
 * - 老平台/skill 行 errorCategory 为空 → 由 errorCode/error 文本启发式归并
 *   （CALLER_ABORTED/取消 → caller_abort；超时信号 → provider_timeout；限流信号 → rate_limit；其余 → internal）。
 * - 决策模型分诊兜底（2026-10-21，T5 补测 PASS 后落库）：启发式落到 internal 的行若带
 *   triageCategory（log-triage.service 按签名批量过 jev 的产出），采用之——T5 实测 78 例
 *   一致率 100%、把 internal 桶分出 rate_limit/provider_http/protocol（增量 29.2%）。
 * 与 buildErrorCategoryWhere（/agents/logs 筛选）同源，保证「归因计数 ↔ 日志列表」闭环一致。
 *
 * 优先级：网关 errorCategory（现代行，权威）→ 词面启发式（abort/timeout/rate 三类，
 * T5 实测与 jev 全一致，不被分诊覆盖）→ triageCategory（合法词表内）→ internal。
 */
export const TRIAGE_CATEGORIES = [
  'caller_abort',
  'security',
  'configuration',
  'authentication',
  'quota',
  'rate_limit',
  'network',
  'provider_timeout',
  'provider_http',
  'protocol',
  'internal',
] as const;

export function classifyFailureCategory(row: {
  errorCategory: string | null;
  errorCode: string | null;
  error: string | null;
  /** 决策模型分诊兜底类目（triageCategory 列）；仅当启发式落 internal 时被采用 */
  triageCategory?: string | null;
}): string {
  const category = String(row.errorCategory || '').toLowerCase();
  if (category) return category;
  const code = String(row.errorCode || '').toUpperCase();
  const text = String(row.error || '').toLowerCase();
  if (code.includes('CALLER_ABORTED') || text.includes('cancel')) return 'caller_abort';
  if (isTimeoutLog(row) || timeoutErrorSignals.some(signal => text.includes(signal))) return 'provider_timeout';
  if (code.includes('RATE') || code.includes('429') || text.includes('rate limit') || text.includes('throttl')) {
    return 'rate_limit';
  }
  const triage = String(row.triageCategory || '').toLowerCase();
  if (triage && (TRIAGE_CATEGORIES as readonly string[]).includes(triage)) return triage;
  return 'internal';
}

/**
 * R18：跨页调用统计的「失败三分类」单点（总览 Top5/usage、Skill 目录、Skill 详情共用）。
 *
 * 此前总览用 classifyFailureCategory（含 error 文本与 triageCategory 兜底），
 * Skill 统计却只在 SQL 里看 errorCategory→errorCode，导致同一行在两页被分进不同桶：
 *   - goal-conversation 12 条 errorCategory=NULL / errorCode=SKILL_EXECUTION_FAILED /
 *     error='API request canceled'：总览判 caller_abort，目录判有效失败；
 *   - profile-learning-predict 22 条 SKILL_TIMEOUT：总览判 provider_timeout(上游)，目录判有效失败。
 * 统一由本函数产出 caller_abort | upstream | failure（成功返回 null），
 * 上游类别集合仍引用 gateway 的 UPSTREAM_FAILURE_CATEGORIES 单一真源。
 */
export type FailureKind = 'caller_abort' | 'upstream' | 'failure';
export function classifyFailureKind(row: {
  success?: boolean;
  errorCategory: string | null;
  errorCode: string | null;
  error: string | null;
  triageCategory?: string | null;
}): FailureKind | null {
  if (row.success === true) return null;
  const category = classifyFailureCategory(row);
  if (category === 'caller_abort') return 'caller_abort';
  if (isUpstreamFailureCategory(category)) return 'upstream';
  return 'failure';
}

/** 限流信号条件（classifyFailureCategory 的 rate_limit 分支镜像；throttl 与纯函数同源，2026-10-22 补齐） */
const RATE_LIMIT_CONDITION = {
  OR: [
    { errorCode: { contains: 'RATE' } },
    { errorCode: { contains: '429' } },
    { error: { contains: 'rate limit' } },
    { error: { contains: 'throttl' } },
  ],
};

/** 取消信号条件（classifyFailureCategory 的 caller_abort 分支镜像） */
const CALLER_ABORT_CONDITION = {
  OR: [
    { errorCode: { contains: 'CALLER_ABORTED' } },
    { error: { contains: 'cancel' } },
  ],
};

/** 超时信号条件（与 /agents/logs 状态筛选同构；provider_timeout 分支镜像） */
const TIMEOUT_CONDITION = {
  OR: [
    { errorCode: { contains: 'TIMEOUT' } },
    ...timeoutErrorSignals.filter(signal => signal !== 'timeout').map(signal => ({ errorCode: { contains: signal } })),
    ...timeoutErrorSignals.map(signal => ({ error: { contains: signal } })),
  ],
};

/**
 * /agents/logs 的 errorCategory 筛选条件：列值精确匹配 + errorCategory 为空行的
 * 启发式归并（与 classifyFailureCategory 同口径，纯函数便于单测）。
 * 决策模型分诊兜底（2026-10-21）：triageCategory 臂与分类优先级逐字镜像——
 * 词面启发式信号（abort/timeout/rate）优先于 triage，故 triage 臂必须排除三信号；
 * internal 额外排除已被分诊改判的行（triage 有值且 ≠ internal）。
 * 未知类别 → 仅精确匹配 + triage 臂（分诊可产出词表内任意类目，如 security/quota）。
 */
export function buildErrorCategoryWhere(category: string): { OR: Record<string, unknown>[] } | null {
  const cat = String(category || '').toLowerCase();
  if (!cat) return null;
  const extra: Record<string, unknown>[] = [];
  if (cat === 'caller_abort') {
    extra.push({ errorCategory: null, ...CALLER_ABORT_CONDITION });
  } else if (cat === 'provider_timeout') {
    extra.push({ errorCategory: null, ...TIMEOUT_CONDITION });
  } else if (cat === 'rate_limit') {
    extra.push({ errorCategory: null, ...RATE_LIMIT_CONDITION });
  }
  // triage 兜底臂：启发式未接管的空类别行（镜像 classifyFailureCategory 的优先级）
  if (cat === 'internal') {
    extra.push({
      errorCategory: null,
      AND: [
        { NOT: CALLER_ABORT_CONDITION },
        { NOT: TIMEOUT_CONDITION },
        { NOT: RATE_LIMIT_CONDITION },
        { OR: [{ triageCategory: null }, { triageCategory: 'internal' }] },
      ],
    });
  } else {
    extra.push({
      errorCategory: null,
      triageCategory: cat,
      AND: [
        { NOT: CALLER_ABORT_CONDITION },
        { NOT: TIMEOUT_CONDITION },
        { NOT: RATE_LIMIT_CONDITION },
      ],
    });
  }
  return { OR: [{ errorCategory: cat }, ...extra] };
}

/** 超时信号 where 条件（TIMEOUT_CONDITION 的函数形式，/agents/logs 状态筛选与计数共用） */
export function buildTimeoutCondition(): { OR: Record<string, unknown>[] } {
  return TIMEOUT_CONDITION;
}
