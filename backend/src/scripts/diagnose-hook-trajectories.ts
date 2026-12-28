/**
 * 离线分层轨迹诊断脚本（只读，不修改任何数据库或 Prompt 文件）。
 *
 * 解决历史观测数据「未分层、系统故障与正常观察/改写混杂」的问题：
 * 1. 盘点全平台 6 层（skill / goal / path / teaching / wrapup / profile）统一注册的生命周期 Hook；
 * 2. 将历史 `degradation_events` 按统一坐标 `stage × role`（observe / rewrite / gate / system_fault）
 *    重新分层聚类，并结合遥测库 `llm_execution_attempts` 的 KV 缓存命中与失败情况输出离线迭代线索。
 *
 * 用法（backend 目录）：
 *   npx ts-node --transpile-only src/scripts/diagnose-hook-trajectories.ts --days=14 --top=10
 */
import 'dotenv/config';
import prisma from '../config/database';
import telemetryPrisma from '../config/telemetry-database';
import { GOAL_OUTPUT_CONSISTENCY_HOOKS } from '../skills/goal-conversation/output-consistency';
import { PATH_STAGE_DESIGN_HOOKS } from '../services/learning/generation/stage-design-hooks';
import { TEACHING_REPLY_GUARD_HOOKS } from '../services/ai-teaching/teaching-turn-reply-guards';
import { TEACHING_COMMIT_EFFECT_HOOKS } from '../services/ai-teaching/teaching-turn-engine.commit-effects';
import { WRAPUP_SUMMARY_HOOKS } from '../skills/teaching-wrapup';
import { PROFILE_EVENT_HOOKS } from '../events/learner-event-consumer';
import { listToolExecutionHooks } from '../skills/tool-execution-hooks';
import type { HookMetadata } from '../core/lifecycle-hooks';

export type DiagnosticStage =
  | 'goal'
  | 'path'
  | 'teaching'
  | 'wrapup'
  | 'profile'
  | 'skill'
  | 'virtual-lab'
  | 'infra';

export type DiagnosticLayerRole = 'observe' | 'rewrite' | 'gate' | 'system_fault';

export interface LegacyDegradationRow {
  source: string;
  faultCategory: string;
  severity: string;
  mitigationApplied: string | null;
  rootCauseMessage: string | null;
}

export interface LayeredClusterItem {
  stage: DiagnosticStage;
  role: DiagnosticLayerRole;
  faultCategory: string;
  mitigationApplied: string;
  count: number;
  sampleMessage: string | null;
}

export interface LayeredDiagnosticSummary {
  totalRows: number;
  byStage: Record<DiagnosticStage, Record<DiagnosticLayerRole, number>>;
  topClusters: LayeredClusterItem[];
}

const SYSTEM_FAULT_CATEGORIES: ReadonlySet<string> = new Set([
  'NETWORK_TIMEOUT',
  'RATE_LIMITED',
  'UPSTREAM_EMPTY',
  'DB_READ_FAILED',
  'DB_WRITE_FAILED',
  'PARSE_FAILED',
  'SCHEMA_VIOLATION',
]);

const GATE_CATEGORIES: ReadonlySet<string> = new Set([
  'CHECKPOINT_SUPPRESSED',
  'MODEL_ANSWER_KEY_WEAK',
  'MODEL_ANSWER_KEY_MISSING',
  'MODEL_CHECKPOINT_MISSING_OPTIONS',
  'ANCHOR_CANDIDATE_SKIPPED',
  'BOARD_REFRESH_STALE_OVERLAP',
  'CONTENT_DEDUP_DROPPED',
]);

export function classifyLegacyStage(source: string, faultCategory: string): DiagnosticStage {
  const s = String(source || '').toLowerCase();
  const fc = String(faultCategory || '').toUpperCase();
  if (s.includes('virtual-lab') || s.includes('simulation')) return 'virtual-lab';
  if (s.includes('wrapup') || fc.startsWith('WRAPUP_')) return 'wrapup';
  if (s.includes('goal')) return 'goal';
  if (s.includes('stage-enrichment') || s.includes('path') || s.includes('kc-') || s.includes('material') || fc.startsWith('PATH_')) {
    return 'path';
  }
  if (s.includes('ai-teaching') || s.includes('teaching')) return 'teaching';
  if (s.includes('learner') || s.includes('profile') || s.includes('memory') || s.includes('review')) return 'profile';
  if (s.includes('skill')) return 'skill';
  return 'infra';
}

export function classifyLegacyRole(faultCategory: string, mitigationApplied: string | null): DiagnosticLayerRole {
  const fc = String(faultCategory || '').toUpperCase();
  const m = String(mitigationApplied || '').toLowerCase();

  if (SYSTEM_FAULT_CATEGORIES.has(fc)) return 'system_fault';
  if (fc === 'PATH_SEMANTIC_GUARD_OBSERVED' || m === 'flagged-only') return 'observe';
  if (
    fc === 'MODEL_OUTPUT_REWRITTEN'
    || m.startsWith('strip-')
    || m.startsWith('fix-')
    || m.startsWith('replace-')
    || m.startsWith('prepend-')
  ) {
    return 'rewrite';
  }
  if (GATE_CATEGORIES.has(fc)) return 'gate';
  return 'observe';
}

export function clusterLegacyDegradations(
  rows: ReadonlyArray<LegacyDegradationRow>,
  topLimit = 10,
): LayeredDiagnosticSummary {
  const stages: DiagnosticStage[] = ['goal', 'path', 'teaching', 'wrapup', 'profile', 'skill', 'virtual-lab', 'infra'];
  const byStage = {} as Record<DiagnosticStage, Record<DiagnosticLayerRole, number>>;
  for (const stage of stages) {
    byStage[stage] = { observe: 0, rewrite: 0, gate: 0, system_fault: 0 };
  }

  const clusterMap = new Map<string, LayeredClusterItem>();
  for (const row of rows) {
    const stage = classifyLegacyStage(row.source, row.faultCategory);
    const role = classifyLegacyRole(row.faultCategory, row.mitigationApplied);
    byStage[stage][role] += 1;

    const mitigation = row.mitigationApplied || 'none';
    const key = `${stage}:${role}:${row.faultCategory}:${mitigation}`;
    const existing = clusterMap.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      clusterMap.set(key, {
        stage,
        role,
        faultCategory: row.faultCategory,
        mitigationApplied: mitigation,
        count: 1,
        sampleMessage: row.rootCauseMessage ? row.rootCauseMessage.slice(0, 120) : null,
      });
    }
  }

  const topClusters = [...clusterMap.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, topLimit);

  return {
    totalRows: rows.length,
    byStage,
    topClusters,
  };
}

export function listUnifiedHookInventory(): ReadonlyArray<Pick<HookMetadata, 'stage' | 'phase' | 'role' | 'id' | 'priority'>> {
  const staticHooks: ReadonlyArray<HookMetadata> = [
    ...GOAL_OUTPUT_CONSISTENCY_HOOKS,
    ...PATH_STAGE_DESIGN_HOOKS,
    ...TEACHING_REPLY_GUARD_HOOKS,
    ...TEACHING_COMMIT_EFFECT_HOOKS,
    ...WRAPUP_SUMMARY_HOOKS,
    ...PROFILE_EVENT_HOOKS,
  ];
  return staticHooks.map(({ stage, phase, role, id, priority }) => ({
    stage,
    phase,
    role,
    id,
    priority,
  }));
}

function parseArgNumber(argv: string[], key: string, fallback: number): number {
  const prefix = `--${key}=`;
  const hit = argv.find((arg) => arg.startsWith(prefix));
  if (!hit) return fallback;
  const parsed = Number(hit.slice(prefix.length));
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const days = parseArgNumber(argv, 'days', 14);
  const top = parseArgNumber(argv, 'top', 10);
  const sinceMs = BigInt(Date.now() - days * 86_400_000);
  const sinceDate = new Date(Date.now() - days * 86_400_000);

  const inventory = listUnifiedHookInventory();
  const dynamicSkillHooks = listToolExecutionHooks();

  console.log('=== 全平台统一生命周期 Hook 资产盘点 ===');
  const stageCounts = new Map<string, number>();
  for (const h of inventory) {
    stageCounts.set(h.stage, (stageCounts.get(h.stage) ?? 0) + 1);
  }
  console.log(`静态声明 Hook 合计: ${inventory.length} 条 | 动态 Skill Hook: ${dynamicSkillHooks.length} 条`);
  for (const [stage, count] of stageCounts.entries()) {
    console.log(`  - ${stage}: ${count} 条`);
  }

  const rows = await prisma.degradation_events.findMany({
    where: { createdAt: { gte: sinceMs } },
    select: {
      source: true,
      faultCategory: true,
      severity: true,
      mitigationApplied: true,
      rootCauseMessage: true,
    },
    orderBy: { createdAt: 'desc' },
    take: 5000,
  });

  const summary = clusterLegacyDegradations(rows, top);
  console.log(`\n=== 近 ${days} 天历史降级台账分层重构（共 ${summary.totalRows} 条）===`);
  for (const [stage, roles] of Object.entries(summary.byStage)) {
    const total = roles.observe + roles.rewrite + roles.gate + roles.system_fault;
    if (total === 0) continue;
    console.log(
      `  - ${stage.padEnd(11)} total=${String(total).padStart(4)} | observe=${roles.observe} rewrite=${roles.rewrite} gate=${roles.gate} system_fault=${roles.system_fault}`,
    );
  }

  if (summary.topClusters.length > 0) {
    console.log(`\n=== Top ${summary.topClusters.length} 迭代线索（按 stage × role 分层）===`);
    for (const item of summary.topClusters) {
      console.log(
        `  [${item.stage}/${item.role}] ${item.faultCategory} (${item.mitigationApplied}) × ${item.count}`
        + (item.sampleMessage ? ` — ${item.sampleMessage}` : ''),
      );
    }
  }

  const attempts = await telemetryPrisma.llm_execution_attempts.findMany({
    where: { startedAt: { gte: sinceDate }, success: true },
    select: {
      providerId: true,
      promptTokens: true,
      promptCacheHitTokens: true,
    },
    orderBy: { startedAt: 'desc' },
    take: 2000,
  });
  let withCache = 0;
  let totalPromptTokens = 0;
  let totalHitTokens = 0;
  for (const row of attempts) {
    if (row.promptCacheHitTokens != null && row.promptTokens && row.promptTokens > 0) {
      withCache += 1;
      totalPromptTokens += row.promptTokens;
      totalHitTokens += row.promptCacheHitTokens;
    }
  }
  console.log(`\n=== 近 ${days} 天遥测库 KV 缓存摘要（采样 ${attempts.length} 次成功调用）===`);
  if (withCache > 0 && totalPromptTokens > 0) {
    console.log(
      `  上报缓存样本=${withCache} | 综合缓存命中率=${((totalHitTokens / totalPromptTokens) * 100).toFixed(1)}% (${totalHitTokens}/${totalPromptTokens} tokens)`,
    );
  } else {
    console.log('  暂无带 promptCacheHitTokens 的样本。');
  }
}

if (require.main === module) {
  main()
    .catch((error) => {
      console.error('[diagnose-hook-trajectories] 执行失败:', error);
      process.exitCode = 1;
    })
    .finally(async () => {
      await prisma.$disconnect();
      if (telemetryPrisma !== prisma) await telemetryPrisma.$disconnect();
    });
}
