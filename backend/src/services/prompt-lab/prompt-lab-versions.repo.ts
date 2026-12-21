import systemPrisma from '../../config/system-database';
import telemetryPrisma from '../../config/telemetry-database';
import type { SystemTransactionClient } from '../../utils/with-transaction';
import { UPSTREAM_FAILURE_CODES, CALLER_ABORT_CODE_FRAGMENT } from '../skill-registry/skill-runtime-contract.service';


/**
 * Prompt Lab 版本域仓储（routes/prompt-lab.ts 的取数层，系统库）。
 * coreVersion 推进、字段变更分级基准、版本历史与回滚翻转。
 */

/** v4：查询某 agentId 的下一个 coreVersion（无历史则从 1 起） */
export function findLatestCoreVersionRow(agentId: string) {
  return systemPrisma.agent_prompts.findFirst({
    where: { agentId, coreVersion: { not: null } },
    orderBy: { coreVersion: 'desc' },
    select: { coreVersion: true }
  });
}

/** 字段结构变更分级基准：ACTIVE 版本的 metadata（coreSnapshot 所在） */
export function findActivePromptMetadata(agentId: string) {
  return systemPrisma.agent_prompts.findFirst({
    // A/B 变体后：字段结构分类的基准口径 = 基线行（变体行不参与结构分类判定）
    where: { agentId, status: 'ACTIVE', variant: null },
    orderBy: { version: 'desc' },
    select: { metadata: true },
  });
}

export function listCoreVersionHistory(agentId: string) {
  return systemPrisma.agent_prompts.findMany({
    where: { agentId },
    orderBy: { version: 'desc' },
    select: {
      version: true,
      status: true,
      coreHash: true,
      coreVersion: true,
      createdBy: true,
      publishedAt: true,
      temperature: true,
      maxTokens: true,
      metadata: true,
    },
    take: 30,
  });
}

export function findPromptVersionRow(agentId: string, version: number) {
  return systemPrisma.agent_prompts.findFirst({
    where: { agentId, version },
    select: {
      id: true, version: true, systemPrompt: true, temperature: true, maxTokens: true,
      description: true, coreHash: true, coreVersion: true, metadata: true,
    },
  });
}

export function findActivePromptBrief(agentId: string) {
  return systemPrisma.agent_prompts.findFirst({
    // A/B 变体后："当前生效基线"= variant 为空的 ACTIVE（审计快照口径对齐实际基线）
    where: { agentId, status: 'ACTIVE', variant: null },
    orderBy: { version: 'desc' },
    select: { id: true, version: true, status: true, coreHash: true, coreVersion: true },
  });
}

/**
 * 回滚翻转（单事务）：目标版本置 ACTIVE 且以**基线**身份生效（变体行回滚 = 晋级语义，
 * variant/trafficWeight 一并清空），其余基线 ACTIVE 置 ARCHIVED（A/B 变体行继续服役）。
 *
 * 2026-12-01：归档与激活必须在同一事务内完成。拆成两次独立写时，若激活失败会留下
 * 「没有任何 ACTIVE 基线」的半状态——文件侧已回写、DB 侧无生效版本，只能等重启 sync 修复。
 */
export async function flipActivePromptToVersionTx(
  tx: SystemTransactionClient,
  agentId: string,
  targetId: string
): Promise<void> {
  await tx.agent_prompts.updateMany({
    where: { agentId, status: 'ACTIVE', variant: null, id: { not: targetId } },
    data: { status: 'ARCHIVED', updatedAt: new Date() },
  });
  await tx.agent_prompts.update({
    where: { id: targetId },
    data: { status: 'ACTIVE', variant: null, trafficWeight: null, updatedAt: new Date() },
  });
}

// ---------- A/B 实验变体（2026-10-01） ----------

/** 列出某 agent 的 ACTIVE 行集合（基线 + 变体臂），供变体管理页与分流诊断 */
export function listActivePromptRows(agentId: string) {
  return systemPrisma.agent_prompts.findMany({
    where: { agentId, status: 'ACTIVE' },
    orderBy: { version: 'desc' },
    select: {
      id: true,
      agentId: true,
      version: true,
      name: true,
      variant: true,
      trafficWeight: true,
      status: true,
      coreHash: true,
      coreVersion: true,
      createdBy: true,
      publishedAt: true,
      updatedAt: true,
      useCount: true,
    },
  });
}

export function findPromptRowById(id: string) {
  return systemPrisma.agent_prompts.findUnique({ where: { id } });
}

/** 变体行创建：克隆源版本的内容与元数据，单独占一个 version 号 */
export function createPromptVariantRow(data: {
  id: string;
  agentId: string;
  version: number;
  name: string;
  description: string | null;
  systemPrompt: string;
  temperature: number | null;
  maxTokens: number | null;
  metadata: string | null;
  coreHash: string | null;
  coreVersion: number | null;
  variant: string;
  trafficWeight: number;
  createdBy: string;
}) {
  return systemPrisma.agent_prompts.create({
    data: { ...data, status: 'ACTIVE', model: null, publishedAt: new Date() },
  });
}

export function updatePromptVariantWeight(id: string, trafficWeight: number) {
  return systemPrisma.agent_prompts.update({
    where: { id },
    data: { trafficWeight, updatedAt: new Date() },
  });
}

export function archivePromptRow(id: string) {
  return systemPrisma.agent_prompts.update({
    where: { id },
    data: { status: 'ARCHIVED', updatedAt: new Date() },
  });
}

/** 晋级：target 转为基线（variant/trafficWeight 清空），由调用方在事务内配合归档旧基线 */
export async function promoteVariantToBaselineTx(tx: SystemTransactionClient, id: string) {
  return tx.agent_prompts.update({
    where: { id },
    data: { variant: null, trafficWeight: null, status: 'ACTIVE', updatedAt: new Date() },
  });
}

/** 变体近 N 天调用指标（主库 prompt_call_logs，按 systemPromptVersion 归因；SQLite DateTime=epoch 毫秒） */
export async function variantCallMetrics(agentId: string, skillId: string, sinceMs: number) {
  const map: Record<string, { calls: number; successRate: number | null; avgDurationMs: number | null }> = {};
  try {
    const rows: Array<{ v: number | null; n: bigint | number; ok: bigint | number; dur: number | null }> =
      await telemetryPrisma.$queryRawUnsafe(
        `SELECT systemPromptVersion AS v, COUNT(*) AS n,
                SUM(CASE WHEN success = 1 THEN 1 ELSE 0 END) AS ok,
                AVG(durationMs) AS dur
         FROM prompt_call_logs
         WHERE agentId IN (?, ?) AND createdAt >= ?
         GROUP BY systemPromptVersion`,
        agentId, skillId, sinceMs,
      );
    for (const r of rows) {
      const calls = Number(r.n) || 0;
      map[String(r.v ?? 'null')] = {
        calls,
        successRate: calls ? Number(r.ok) / calls : null,
        avgDurationMs: r.dur == null ? null : Math.round(Number(r.dur)),
      };
    }
  } catch {
    // 指标是辅助信息：查询失败返回空表，不阻断变体管理
  }
  return map;
}

/**
 * 单个版本「生效后」的调用指标（2026-12-01）：变体表的指标口径改为「当前版本发布后」，
 * 不再与运行概览的「近 7 天」混读。sinceMs = 该版本 publishedAt。
 */
export async function variantCallMetricSince(
  agentId: string,
  skillId: string,
  version: number,
  sinceMs: number,
) {
  try {
    const rows: Array<{ n: bigint | number; ok: bigint | number; dur: number | null }> =
      await telemetryPrisma.$queryRawUnsafe(
        `SELECT COUNT(*) AS n,
                SUM(CASE WHEN success = 1 THEN 1 ELSE 0 END) AS ok,
                AVG(durationMs) AS dur
         FROM prompt_call_logs
         WHERE agentId IN (?, ?) AND systemPromptVersion = ? AND createdAt >= ?`,
        agentId, skillId, version, sinceMs,
      );
    const r = rows[0];
    const calls = Number(r?.n) || 0;
    return {
      calls,
      successRate: calls ? Number(r.ok) / calls : null,
      avgDurationMs: r?.dur == null ? null : Math.round(Number(r.dur)),
    };
  } catch {
    return { calls: 0, successRate: null, avgDurationMs: null };
  }
}

export interface AlignedVariantMetric {
  calls: number;
  successRate: number | null;
  avgDurationMs: number | null;
}

export interface VariantAlignedMetrics {
  /** 当前 ACTIVE 版本 → 同窗口、同剔除规则的 Prompt 调用；无调用版本也补 0 行 */
  byVersion: Record<string, AlignedVariantMetric>;
  /** systemPromptVersion 为空（未归因 / composer override 等） */
  unattributed: AlignedVariantMetric;
  /** 非当前 ACTIVE 版本（已归档/历史版本）的调用，不能悄悄丢掉 */
  otherVersions: AlignedVariantMetric;
  /** 本窗内全部 Prompt 调用（同剔除规则）：= 各版本 + 未归因 + 其他版本 */
  total: AlignedVariantMetric;
}

type AlignedAcc = { calls: number; ok: number; durSum: number; durN: number };

function alignedMetricOf(acc: AlignedAcc): AlignedVariantMetric {
  return {
    calls: acc.calls,
    successRate: acc.calls > 0 ? acc.ok / acc.calls : null,
    avgDurationMs: acc.durN > 0 ? Math.round(acc.durSum / acc.durN) : null,
  };
}

function addAligned(target: AlignedAcc, src: AlignedAcc): void {
  target.calls += src.calls;
  target.ok += src.ok;
  target.durSum += src.durSum;
  target.durN += src.durN;
}

/**
 * 版本卡「同 KPI 口径」数据（2026-12-21 用户确认 A 方案）：
 * - 时间窗 = 上方 KPI 同一个 `liveSkillStatsRange`（滚动 24h/7d/30d 或 all）；
 * - 剔除规则 = getUnifiedSkillStats 的 Prompt 侧同一份：上游/基础设施失败与 caller_abort；
 * - 归因 = prompt_call_logs.systemPromptVersion（版本发布后窗口里没有版本号的仍算未归因）。
 * 返回 total = byVersion + unattributed + otherVersions，避免「版本行加起来对不上总数」。
 * 注意：KPI 的「调用次数」优先取 Skill 执行行（一次执行可能包含多次模型调用），本函数始终按
 * Prompt 调用数；所以同口径指「同窗 + 同剔除」，不保证与 KPI 的总次数逐位相等，UI 必须同时标注。
 * 查询失败返回 null，路由返回 aligned:null，页面显示失败而不是把全库伪装成 0。
 */
export async function variantCallMetricsAligned(
  agentId: string,
  skillId: string,
  sinceMs: number | null,
  knownVersions: number[],
): Promise<VariantAlignedMetrics | null> {
  try {
    const codes = [...UPSTREAM_FAILURE_CODES];
    const conditions = ['agentId IN (?, ?)'];
    const params: unknown[] = [agentId, skillId];
    if (sinceMs != null) {
      conditions.push('createdAt >= ?');
      params.push(sinceMs);
    }
    conditions.push(
      '(success = 1 OR errorCode IS NULL OR (errorCode NOT IN (' + codes.map(() => '?').join(', ') + ') AND errorCode NOT LIKE ?))'
    );
    params.push(...codes, `%${CALLER_ABORT_CODE_FRAGMENT}%`);
    const rows: Array<{ v: number | null; n: bigint | number; ok: bigint | number; dsum: number | bigint | null; dn: bigint | number }> =
      await telemetryPrisma.$queryRawUnsafe(
        `SELECT systemPromptVersion AS v, COUNT(*) AS n,
                SUM(CASE WHEN success = 1 THEN 1 ELSE 0 END) AS ok,
                SUM(COALESCE(durationMs, 0)) AS dsum, COUNT(durationMs) AS dn
         FROM prompt_call_logs
         WHERE ${conditions.join(' AND ')}
         GROUP BY systemPromptVersion`,
        ...params,
      );
    const known = new Set(knownVersions.map((v) => String(v)));
    const byVersionAcc = new Map<string, AlignedAcc>();
    for (const v of known) byVersionAcc.set(v, { calls: 0, ok: 0, durSum: 0, durN: 0 });
    const unattributed: AlignedAcc = { calls: 0, ok: 0, durSum: 0, durN: 0 };
    const otherVersions: AlignedAcc = { calls: 0, ok: 0, durSum: 0, durN: 0 };
    const total: AlignedAcc = { calls: 0, ok: 0, durSum: 0, durN: 0 };
    for (const r of rows) {
      const src: AlignedAcc = {
        calls: Number(r.n) || 0,
        ok: Number(r.ok) || 0,
        durSum: Number(r.dsum) || 0,
        durN: Number(r.dn) || 0,
      };
      addAligned(total, src);
      if (r.v == null) addAligned(unattributed, src);
      else {
        const key = String(r.v);
        const hit = byVersionAcc.get(key);
        if (hit) addAligned(hit, src);
        else addAligned(otherVersions, src);
      }
    }
    return {
      byVersion: Object.fromEntries([...byVersionAcc.entries()].map(([k, a]) => [k, alignedMetricOf(a)])),
      unattributed: alignedMetricOf(unattributed),
      otherVersions: alignedMetricOf(otherVersions),
      total: alignedMetricOf(total),
    };
  } catch {
    return null;
  }
}
