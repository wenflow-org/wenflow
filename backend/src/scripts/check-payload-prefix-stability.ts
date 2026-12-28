/**
 * Payload 稳定前缀门禁（prompts:payload-prefix:check）
 *
 * 目的：为「稳定键前置」提供**回归护栏**——用真实遥测校验各 skill 最近 payload 的
 * 首键是否仍在声明的稳定段内（声明见 services/ai-teaching/payload-stability.ts）。
 *
 * 判定：每条声明 skill 取最近 N 条 `prompt_call_logs.userPayload`（JSON 对象），
 * 若**最新一条**的首键不在声明内 → 记为违规；历史行仅统计占比（迁移期噪声）。
 *
 * 遥测瘦身兼容（2026-10-15）：成功行超过 4K 的 userPayload 会被 telemetry-writer 的
 * `slimPromptCallRow` 换成 `{__slim,bytes,sha256,head}` 标记（存储优化）——标记本身不是
 * 发给模型的那份载荷，首键会恒为 `__slim` ⇒ 护栏全线误报。故遇到标记时从 `head`
 * （原 JSON 的前 400 字符）还原首键，护栏继续盯真实载荷的稳定前缀。
 *
 * 用法：
 *   npm run prompts:payload-prefix:check               # 报告模式（默认，退出码恒 0）
 *   npm run prompts:payload-prefix:check -- --strict   # 严格模式：任一声明 skill 无有效遥测或最新键序违规 → 退出码 1
 *
 * 说明：干净空库没有真实遥测，strict 不能靠 SKIP 变成假绿；因此 strict 要求每个已声明
 * skill 至少有 1 条可解析样本。`prompts:check:all` 不再包含 strict（干净 CI 不具备真实样本），
 * 应在已有真实调用的环境中单独执行 strict。
 */
import telemetryPrisma from '../config/telemetry-database';
import {
  PAYLOAD_STABILITY,
  isFirstKeyStable,
  isStablePrefix,
  validateStabilityMap,
} from '../services/ai-teaching/payload-stability';

const TAKE = Number(process.env.PAYLOAD_PREFIX_TAKE || 30);

/** 从 JSON 文本开头取首个键名（供瘦身标记的 head 用：head 是被截断的 JSON，不能整体 parse）。 */
function firstKeyOfJsonHead(head: string): string | undefined {
  const m = head.match(/^\s*\{\s*"((?:[^"\\]|\\.)*)"/);
  return m ? m[1].replace(/\\(.)/g, '$1') : undefined;
}

export interface PayloadKeyInfo {
  keys: string[];
  /** true = 只能从瘦身 head 还原首键，完整键序不可得 */
  slim: boolean;
}

/** 提取 payload 顶层键序；含 topKeys 的瘦身行可直接按完整键序校验，老瘦身行回退首键并标记 slim。 */
export function keyInfoOf(userPayload: unknown): PayloadKeyInfo | undefined {
  if (typeof userPayload !== 'string' || !userPayload.trim().startsWith('{')) return undefined;
  try {
    const parsed = JSON.parse(userPayload);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const record = parsed as Record<string, unknown>;
    if (record.__slim === true) {
      if (Array.isArray(record.topKeys) && record.topKeys.length > 0 && record.topKeys.every((k) => typeof k === 'string')) {
        return { keys: record.topKeys as string[], slim: false };
      }
      const first = typeof record.head === 'string' ? firstKeyOfJsonHead(record.head) : undefined;
      return first ? { keys: [first], slim: true } : undefined;
    }
    return { keys: Object.keys(record), slim: false };
  } catch {
    return undefined;
  }
}

/** 兼容旧导出（测试/脚本可能只关心首键）。 */
export function firstKeyOf(userPayload: unknown): string | undefined {
  return keyInfoOf(userPayload)?.keys[0];
}

export interface PayloadPrefixSample {
  skillId: string;
  /** 最新在前（与 DB createdAt desc 一致）；未知/缺失行会被忽略 */
  payloads: readonly unknown[];
}

export interface PayloadPrefixEvaluation {
  lines: string[];
  violations: number;
  missing: number;
  withData: number;
  exitCode: number;
}

/** 纯判定核心：按声明表单源遍历，samples 漏传某 skill 也按缺遥测计入 strict；便于覆盖空库/缺项/键序违规。 */
export function evaluatePayloadPrefix(samples: readonly PayloadPrefixSample[], strict: boolean): PayloadPrefixEvaluation {
  const lines: string[] = [];
  let violations = 0;
  let missing = 0;
  let withData = 0;

  for (const issue of validateStabilityMap()) {
    lines.push(`[payload-prefix] FAIL(map) ${issue.skillId}: ${issue.detail}`);
    violations += 1;
  }

  const payloadsBySkill = new Map<string, readonly unknown[]>();
  for (const sample of samples) payloadsBySkill.set(sample.skillId, sample.payloads);

  for (const skillId of Object.keys(PAYLOAD_STABILITY)) {
    const spec = PAYLOAD_STABILITY[skillId];
    const infos = (payloadsBySkill.get(skillId) ?? [])
      .map((payload) => keyInfoOf(payload))
      .filter((info): info is PayloadKeyInfo => Boolean(info));
    if (infos.length === 0) {
      missing += 1;
      lines.push(
        `[payload-prefix] ${strict ? 'FAIL(missing)' : 'SKIP'} ${skillId}: 无可用遥测` +
          (strict ? '（strict 要求每个已声明 skill 至少有 1 条真实 payload）' : '')
      );
      continue;
    }

    withData += 1;
    const declared = spec.stable;
    const isOk = (info: PayloadKeyInfo) =>
      info.slim ? isFirstKeyStable(skillId, info.keys[0]) : isStablePrefix(skillId, info.keys);
    const stableCount = infos.filter(isOk).length;
    const latest = infos[0];
    const ok = isOk(latest);
    if (!ok) violations += 1;
    const expected = latest.slim ? `首键∈{${declared.join(',')}}（瘦身行）` : `前缀=${declared.join('→')}`;
    lines.push(
      `[payload-prefix] ${ok ? 'OK  ' : 'FAIL'} ${skillId}: 最新键序=${latest.keys.slice(0, declared.length + 1).join('→')}` +
        `（期望 ${expected}） 近${infos.length}条稳定占比=${Math.round((100 * stableCount) / infos.length)}%`
    );
  }

  return {
    lines,
    violations,
    missing,
    withData,
    exitCode: strict && (violations > 0 || missing > 0) ? 1 : 0,
  };
}

async function main() {
  const strict = process.argv.includes('--strict');
  const skillIds = Object.keys(PAYLOAD_STABILITY);
  const samples: PayloadPrefixSample[] = [];

  for (const skillId of skillIds) {
    // 独立遥测库配置 TELEMETRY_DATABASE_URL 时读遥测库；未拆库时 telemetryPrisma 复用主库。
    const rows = await telemetryPrisma.prompt_call_logs.findMany({
      where: { agentId: `skill:${skillId}` },
      orderBy: { createdAt: 'desc' },
      take: TAKE,
      select: { userPayload: true },
    });
    samples.push({ skillId, payloads: rows.map((row) => row.userPayload) });
  }

  const evaluation = evaluatePayloadPrefix(samples, strict);
  for (const line of evaluation.lines) console.log(line);
  console.log(
    `[payload-prefix] 声明 ${skillIds.length} 项（有遥测 ${evaluation.withData} 项，缺遥测 ${evaluation.missing} 项）；违规=${evaluation.violations}；模式=${strict ? 'strict' : 'report'}`
  );
  process.exitCode = evaluation.exitCode;
}

if (require.main === module) {
  main()
    .catch((error) => {
      console.error('[payload-prefix] 执行失败:', error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    })
    .finally(async () => {
      await telemetryPrisma.$disconnect();
    });
}
