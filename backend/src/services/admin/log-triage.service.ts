/**
 * 决策模型日志分诊兜底（2026-10-21，T5 补测 PASS 后生产化）。
 *
 * 问题：agent_call_logs 的失败归因里，errorCategory 为空的行（老平台/skill 行）由词面
 * 启发式兜底，落到 internal 的是一个巨型黑桶——T5 实测（78 例真实日志，判定一致率 100%、
 * 增量归因 29.2%、unclear 0%）jev-1.14 能把这个桶可靠地分出 rate_limit / provider_http /
 * protocol 等网关侧根因，且 p50 261ms、78 次 ≈ $0.003。
 *
 * 设计（全部来自 T5 补测结论）：
 * - **只对 errorCategory 为空且尚未分诊的失败行过模型**（T5：增量集中在该子集，占失败 58%）；
 * - **按错误签名去重**：同一 (errorCode + 错误文本前 400 字) 签名只调一次模型，结论批量回写
 *   同签名的全部行——RETRY_BUDGET_EXHAUSTED 这类高频签名一次调用覆盖成百上千行；
 * - **只兜底不覆盖**：写 triageCategory 列，网关 errorCategory 永远优先（读侧优先级见
 *   failure-classification.ts）；unclear/success/非法答案一律不写（fail-open，行保持 internal）；
 * - 类目与提示词逐字沿用 T5 已验证版本（GatewayFailureCategory 词表 + unclear 兜底），
 *   state 只喂生产日志行字段，**不喂 errorCategory/success**（那是考题答案）；
 * - 触发：管理端日志/总览路由访问即暖（内部节流）+ POST /agents/logs/triage 手动补跑。
 */
import telemetryPrisma from '../../config/telemetry-database';
import { logger } from '../../utils/logger';
import { decide } from '../decision';
import { getInfraModelConfigSync } from '../embedding/infra-config.service';
import { TRIAGE_CATEGORIES } from './failure-classification';

/** 自动触发最小间隔（访问即暖路径的节流；手动端点传 force 绕过） */
const AUTO_TRIGGER_MIN_INTERVAL_MS = 10 * 60 * 1000;
/** 单次批次的扫描窗口与签名上限（成本硬帽：15 签名 × ~500 token ≈ 0.005 美元级） */
const SCAN_LIMIT = 500;
const MAX_SIGNATURES_PER_RUN = 15;
const SIGNATURE_CONCURRENCY = 4;

/** 与 T5 补测逐字一致的 choice criteria（含 success/unclear 兜底键） */
const TRIAGE_CRITERIA: Record<string, string> = {
  success: '调用成功，正常返回了结果，没有失败根因。不是：任何带错误码或错误消息的失败日志。',
  caller_abort: '调用方在结果返回前主动取消或中止（用户关闭页面、上层流程放弃、CANCELLED）。不是：上游服务自己报错或超时。',
  provider_timeout: '上游模型请求等待超时：timed out、ETIMEDOUT、deadline exceeded、请求超时。不是：调用方主动取消，也不是上游拒绝。',
  rate_limit: '上游限流：HTTP 429、rate limit、throttl、请求过快被拒。不是：账户配额总量耗尽（那是 quota）。',
  provider_http: '上游返回了非 2xx 的 HTTP 错误：402/404/500/502/503、bad gateway、容量不足、上游内部错误。不是：429 限流，也不是响应内容格式坏。',
  protocol: '上游返回了 2xx 但响应体不符合约定：非 JSON、JSON 解析失败、does not contain valid JSON、缺字段、schema 不符。不是：HTTP 层错误。',
  network: '网络层瞬断：ECONNRESET、connection refused、socket hang up、DNS 失败、fetch failed。不是：长时间等待后超时。',
  authentication: '鉴权或授权失败：401/403、invalid api key、unauthorized、permission denied。不是：配额或限流问题。',
  quota: '账户或模型配额耗尽：insufficient quota、balance insufficient、额度用尽。不是：瞬时限流 429。',
  configuration: '提供方接入配置错误：缺少凭证、base URL 配错、模型名在该提供方不存在、凭证解密失败。不是：密钥被远端拒绝（那是 authentication）。',
  internal: '平台内部代码错误：JS 运行时异常（如 Cannot read properties of undefined）、重试预算耗尽且重试轨迹看不出上游根因、其他无法归到上游的失败。不是：上游明确返回的错误码或错误消息。',
  unclear: '以上都无法判断：错误信息太模糊、上下文不足，无法归因。按错误消息与上下文仍无法判断时必须选这个，不要硬塞。',
};

const TRIAGE_INSTRUCTIONS = '这是学习平台管理端执行日志里的一条 Agent 调用记录。请根据错误码、错误消息、重试轨迹与耗时，把这次调用的根因归入唯一类目：调用成功选 success；失败则归到最贴近的根因类目；无法判断必须选 unclear。';

const VALID_TRIAGE_ANSWERS = new Set<string>(TRIAGE_CATEGORIES);

export interface TriageScanRow {
  id: string;
  agentId: string | null;
  executionLayer: string | null;
  model: string | null;
  durationMs: number | null;
  statusCode: number | null;
  attemptCount: number | null;
  maxAttempts: number | null;
  errorCode: string | null;
  error: string | null;
}

export interface TriageOutcome {
  skipped: boolean;
  reason?: string;
  scannedRows: number;
  signaturesTotal: number;
  signaturesTriaged: number;
  rowsUpdated: number;
  unclearSignatures: number;
  failedSignatures: number;
}

/** 错误签名：同签名共享一次模型调用（错误码 + 文本前 400 字归一） */
export function triageSignatureKey(row: Pick<TriageScanRow, 'errorCode' | 'error'>): string {
  const code = String(row.errorCode || '').trim();
  const text = String(row.error || '').replace(/\s+/g, ' ').trim().slice(0, 400);
  return `${code}\u0001${text}`;
}

/** 组装决策请求 state：只喂生产日志行字段，不喂 errorCategory/success（考题答案） */
export function triageStateOf(row: TriageScanRow): Record<string, unknown> {
  return {
    错误码: String(row.errorCode || '（无）'),
    错误消息: String(row.error || '').slice(0, 800) || '（无）',
    模型: String(row.model || '（未知）'),
    HTTP状态码: row.statusCode ?? '（无）',
    已尝试次数: row.attemptCount ?? '（未知）',
    重试上限: row.maxAttempts ?? '（未知）',
    耗时毫秒: row.durationMs ?? '（未知）',
    执行层: String(row.executionLayer || '（未知）'),
    技能: String(row.agentId || '（未知）'),
  };
}

export interface TriageDeps {
  /** 决策调用注入（测试用）；缺省走 services/decision（custom provider → jev） */
  decideImpl?: typeof decide;
  /** DB 注入（测试用） */
  db?: typeof telemetryPrisma;
}

let lastAutoTriggerAt = 0;

/**
 * 分诊提示词是 JEV/custom 端点验证过的，不自动套用到 StartLux。
 * 旧 env 里残留的 custom 地址不触发；只有新平台能力明确选了 custom 才启用。
 */
function isTriageDecisionReady(): boolean {
  const decision = getInfraModelConfigSync().decision;
  return decision.provider === 'custom' && Boolean(decision.endpoint);
}

/**
 * 分诊一批未分类失败行：扫描 → 签名去重 → 逐签名决策 → 批量回写。
 * 任何一步失败都只记日志不抛出（fail-open：行保持 internal，主链路无感）。
 */
export async function triageUnclassifiedFailures(
  options: {
    /** 覆盖单次签名上限 */
    maxSignatures?: number;
    scanLimit?: number;
  } = {},
  deps: TriageDeps = {}
): Promise<TriageOutcome> {
  const outcome: TriageOutcome = {
    skipped: false, scannedRows: 0, signaturesTotal: 0,
    signaturesTriaged: 0, rowsUpdated: 0, unclearSignatures: 0, failedSignatures: 0,
  };
  if (process.env.LOG_TRIAGE_DISABLED === '1') {
    return { ...outcome, skipped: true, reason: 'LOG_TRIAGE_DISABLED=1' };
  }
  const db = deps.db ?? telemetryPrisma;
  const decideImpl = deps.decideImpl ?? decide;
  // 注入 decideImpl 的调用方（测试 / 离线脚本）自行保证 provider；生产路径只认新平台能力。
  if (!deps.decideImpl && !isTriageDecisionReady()) {
    return { ...outcome, skipped: true, reason: 'decision custom provider 未配置' };
  }

  const rows = (await db.agent_call_logs.findMany({
    where: { success: false, errorCategory: null, triageCategory: null },
    select: {
      id: true, agentId: true, executionLayer: true, model: true, durationMs: true,
      statusCode: true, attemptCount: true, maxAttempts: true, errorCode: true, error: true,
    },
    orderBy: { calledAt: 'desc' },
    take: options.scanLimit ?? SCAN_LIMIT,
  })) as TriageScanRow[];
  outcome.scannedRows = rows.length;
  if (!rows.length) return outcome;

  const bySignature = new Map<string, TriageScanRow[]>();
  for (const row of rows) {
    const key = triageSignatureKey(row);
    const bucket = bySignature.get(key);
    if (bucket) bucket.push(row);
    else bySignature.set(key, [row]);
  }
  // 高频签名优先（一次调用覆盖最多行）
  const signatures = [...bySignature.entries()]
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, options.maxSignatures ?? MAX_SIGNATURES_PER_RUN);
  outcome.signaturesTotal = bySignature.size;

  const model = (process.env.LOG_TRIAGE_DECISION_MODEL || 'jev-1.14.0').trim();
  let cursor = 0;
  async function worker() {
    while (cursor < signatures.length) {
      const [key, sigRows] = signatures[cursor++];
      try {
        const response = await decideImpl(
          {
            state: triageStateOf(sigRows[0]),
            questions: { triage: { type: 'choice', instructions: TRIAGE_INSTRUCTIONS, criteria: TRIAGE_CRITERIA } },
            model,
          },
          { providerOrder: ['custom'], timeoutMs: 15_000 }
        );
        const answer = String(response.answers?.triage?.choice || '').trim();
        if (!VALID_TRIAGE_ANSWERS.has(answer) || answer === 'success') {
          outcome.unclearSignatures += 1;
          continue;
        }
        const result = await db.agent_call_logs.updateMany({
          where: { id: { in: sigRows.map((row) => row.id) } },
          data: { triageCategory: answer, triageSource: 'decision', triageAt: new Date() },
        });
        outcome.signaturesTriaged += 1;
        outcome.rowsUpdated += result.count ?? 0;
      } catch (error) {
        outcome.failedSignatures += 1;
        logger.warn('[log-triage] 签名分诊失败（跳过，行保持 internal）', {
          signature: key.slice(0, 120),
          rows: sigRows.length,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
  await Promise.all(Array.from({ length: SIGNATURE_CONCURRENCY }, () => worker()));

  logger.info('[log-triage] 批次完成', {
    scannedRows: outcome.scannedRows,
    signaturesTotal: outcome.signaturesTotal,
    signaturesTriaged: outcome.signaturesTriaged,
    rowsUpdated: outcome.rowsUpdated,
    unclearSignatures: outcome.unclearSignatures,
    failedSignatures: outcome.failedSignatures,
  });
  return outcome;
}

/**
 * 访问即暖入口（管理端日志/总览路由触发）：内部按 AUTO_TRIGGER_MIN_INTERVAL_MS 节流，
 * 节流窗口内直接跳过（不扫库）。调用方 runBackgroundTask 包裹、自行 catch。
 * 测试环境（JEST_WORKER_ID）直接跳过：路由级测试会连带触发本入口，
 * 不隔离会把 mock 库行喂给真网关（2026-10-21 实测 platform-overview-stats 路由用例踩中）。
 */
export async function triageUnclassifiedFailuresAuto(): Promise<TriageOutcome> {
  if (process.env.JEST_WORKER_ID) {
    return {
      skipped: true, reason: '测试环境', scannedRows: 0, signaturesTotal: 0,
      signaturesTriaged: 0, rowsUpdated: 0, unclearSignatures: 0, failedSignatures: 0,
    };
  }
  const now = Date.now();
  if (now - lastAutoTriggerAt < AUTO_TRIGGER_MIN_INTERVAL_MS) {
    return {
      skipped: true, reason: '节流窗口内', scannedRows: 0, signaturesTotal: 0,
      signaturesTriaged: 0, rowsUpdated: 0, unclearSignatures: 0, failedSignatures: 0,
    };
  }
  lastAutoTriggerAt = now;
  return triageUnclassifiedFailures();
}

/** 测试挂钩：重置节流（仅测试用） */
export function resetTriageThrottleForTests(): void {
  lastAutoTriggerAt = 0;
}
