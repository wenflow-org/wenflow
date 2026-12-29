/**
 * 硬清理脚本（用户软删除 Phase 2）：物理删除已软删用户及其关联数据。
 *
 * 软删除只做标记（deletedAt/deletedBy），历史数据长期保留；本脚本用于
 * 满足合规/存储清理需求时的彻底清除。流程：
 *   ① 查目标软删用户（deletedAt 非空，按 --before / --ids 过滤）
 *   ② 清无 FK 表（memory_traces / learner_evidence / learner_projections /
 *      goal_scheduling_ledger / agent_call_logs /
 *      prompt_call_logs / llm_execution_attempts / domain_event_outbox /
 *      prediction_records / misconception_ledger / answer_exposure_log /
 *      judge_call_logs 等表的 userId 匹配行）——
 *      其中 domain_event_inbox 只有 eventId（无 userId/无 FK），会在删除
 *      domain_event_outbox 之前按「目标用户 outbox 的 id」先清回执并计入统计（D6-04）；
 *      这些表没有外键，users 级联不会波及。配置 TELEMETRY_DATABASE_URL 时，
 *      三张遥测表在独立库里的行也会按 userId 清理（主库残留的分库前历史同理）。
 *   ③ prisma.users.deleteMany（触发其余带 FK 表的级联删除）
 *   ④ 输出每用户每表统计
 *
 * 为何用户目录不查遥测库：`users` / `virtual_learner_profiles` 只存在于主库
 * schema（`prisma/schema.prisma`），遥测库（`prisma/telemetry/schema.prisma`）
 * 只有 agent_call_logs / prompt_call_logs / llm_execution_attempts 三张日志表，
 * 没有用户或档案表。因此目标用户查询与 `users.deleteMany` 固定走主库；
 * 遥测库仅按 userId 清理上述三张表，不存在「遥测库里还有一份用户」的情况。
 *
 * 虚拟学习者保护：虚拟学习者账号由「虚拟学习者管理」模块维护（Phase 1 起保持
 * 物理删除口径），若目标中含虚拟学习者底层账号则跳过并告警，绝不在此清除。
 *
 * 用法：
 *   npx ts-node --transpile-only tools/ops/purge-soft-deleted-users.ts                 # 只统计（默认 dry-run）
 *   npx ts-node --transpile-only tools/ops/purge-soft-deleted-users.ts --apply         # 实际删除
 *   npx ts-node --transpile-only tools/ops/purge-soft-deleted-users.ts --before=2026-01-01T00:00:00Z --apply
 *   npx ts-node --transpile-only tools/ops/purge-soft-deleted-users.ts --ids=u1,u2,u3 --apply
 * 参数：
 *   --before=<ISO 日期>  只清 deletedAt < 该时间的用户（默认全部）
 *   --ids=a,b,c          只清指定用户 id（逗号分隔，与 --before 同时生效时取交集）
 *   --apply              实际删除（默认只统计）
 *   --dry-run            兼容旧用法，显式声明只统计
 * 注意：实际删除须在服务停机时执行（避免运行期窗口故障）。
 */
import 'dotenv/config';
import prisma from '../../src/config/database';
import telemetryPrisma, { disconnectTelemetryDatabase, isTelemetryDatabaseSplit } from '../../src/config/telemetry-database';
import { purgeOwnerMaterials } from '../../src/services/materials/material-store';

/**
 * 无 FK 表：无外键约束（或有 FK 但指向同样无 users 外键的父表），users 级联删除不会波及，
 * 必须先手动清 userId 行。
 * 注意：concepts / concept_aliases / concept_edges / learning_pmc_checkpoints 是用户级学习记忆，
 * user_sessions / login_attempts 是会话与登录审计——均无 users 外键，漏一张就会在硬删后残留。
 */
const FK_LESS_TABLES = [
  'memory_traces',
  'learner_evidence',
  'learner_projections',
  'goal_scheduling_ledger',
  'agent_call_logs',
  'prompt_call_logs',
  'llm_execution_attempts',
  'domain_event_outbox',
  'prediction_records',
  'misconception_ledger',
  'learning_pmc_checkpoints',
  'concept_edges',
  'concept_aliases',
  'concepts',
  'user_sessions',
  'login_attempts',
  // D6-01：答案暴露元数据与判定调用留痕同样只有 userId、无 users 外键，且无 TTL 清理。
  'answer_exposure_log',
  'judge_call_logs'
] as const;

/**
 * 配了独立遥测库（TELEMETRY_DATABASE_URL）时，这三张表的实时行在遥测库里，
 * 主库同名列只会残留分库前的历史数据——两边都要按 userId 清理。
 */
const TELEMETRY_TABLES = ['agent_call_logs', 'prompt_call_logs', 'llm_execution_attempts'] as const;

type PurgeTableModel = {
  groupBy: (args: unknown) => Promise<Array<{ userId: string; _count: { _all: number } }>>;
  deleteMany: (args: unknown) => Promise<{ count: number }>;
};

export interface PurgeArgs {
  /** 只清 deletedAt < before 的用户；undefined = 全部 */
  before?: Date;
  /** 只清指定用户 id（空 = 全部） */
  ids: string[];
  /** 只统计不删除 */
  dryRun: boolean;
}

export function parsePurgeArgs(argv: string[]): PurgeArgs {
  const args: PurgeArgs = { ids: [], dryRun: true };

  for (const arg of argv) {
    if (arg === '--dry-run') {
      args.dryRun = true;
    } else if (arg === '--apply') {
      args.dryRun = false;
    } else if (arg.startsWith('--before=')) {
      const raw = arg.slice('--before='.length);
      if (!raw) throw new Error('--before 需要 ISO 日期值，例如 --before=2026-01-01T00:00:00Z');
      const parsed = new Date(raw);
      if (Number.isNaN(parsed.getTime())) {
        throw new Error(`--before 不是合法日期：${raw}（需 ISO 格式）`);
      }
      args.before = parsed;
    } else if (arg.startsWith('--ids=')) {
      const raw = arg.slice('--ids='.length).trim();
      args.ids = raw ? raw.split(',').map((id) => id.trim()).filter(Boolean) : [];
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }

  return args;
}

export interface PurgeResult {
  /** 实际纳入清理的目标用户数（不含被跳过的虚拟学习者） */
  targetCount: number;
  /** 被跳过的虚拟学习者底层账号数 */
  virtualSkipped: number;
  /** 每表合计（dry-run 为预估，apply 为实际删除） */
  tableTotals: Record<string, number>;
  /** 每用户每表行数 */
  perUser: Record<string, Record<string, number>>;
  /** 每用户删除的资料文件数（磁盘目录 data/uploads/materials/<userId>；dry-run 为空） */
  materialsDeleted: Record<string, number>;
}

/** purge 所需的数据库访问面（可注入，便于单测断言删除调用） */
interface PurgeDatabase {
  users: {
    findMany: (args: unknown) => Promise<Array<{
      id: string;
      email: string | null;
      name: string | null;
      deletedAt: Date;
      deletedBy: string | null;
    }>>;
    deleteMany: (args: unknown) => Promise<{ count: number }>;
  };
  virtual_learner_profiles: {
    findMany: (args: unknown) => Promise<Array<{ userId: string }>>;
  };
}

/** 遥测库清理面（独立遥测库启用时注入；未启用时主库已覆盖这三张表） */
export interface PurgeTelemetryDatabase {
  agent_call_logs: PurgeTableModel;
  prompt_call_logs: PurgeTableModel;
  llm_execution_attempts: PurgeTableModel;
}

interface PurgeInboxDatabase {
  domain_event_outbox?: {
    findMany?: (args: unknown) => Promise<Array<{ id: string; userId: string }>>;
  };
  domain_event_inbox?: {
    groupBy?: (args: unknown) => Promise<Array<{ eventId: string; _count: { _all: number } }>>;
    deleteMany?: (args: unknown) => Promise<{ count: number }>;
  };
}

/**
 * D6-04：domain_event_inbox 只有 eventId（无 userId、无 FK），必须在 outbox 删除之前
 * 按「目标用户 outbox 的 id」清理对应消费者回执；outbox 删掉后这些回执永远匹配不到。
 * 计数按 eventId→userId 映射回填到 perUser/tableTotals（dry-run 与 apply 共用口径）。
 */
async function purgeEventInboxForUsers(
  database: PurgeInboxDatabase,
  userIds: string[],
  dryRun: boolean,
  perUser: Record<string, Record<string, number>>,
  tableTotals: Record<string, number>,
): Promise<void> {
  const outbox = database.domain_event_outbox;
  const inbox = database.domain_event_inbox;
  if (!outbox?.findMany || !inbox?.groupBy || !inbox?.deleteMany) {
    console.warn('[purge] domain_event_inbox 清理面不可用，跳过回执清理（outbox 删除后回执将成孤儿）');
    return;
  }
  const outboxRows = await outbox.findMany({
    where: { userId: { in: userIds } },
    select: { id: true, userId: true },
  });
  if (outboxRows.length === 0) return;
  const ownerByEventId = new Map(outboxRows.map((row) => [row.id, row.userId]));
  const eventIds = [...ownerByEventId.keys()];
  // 分批 IN（每批 500）：多个用户的目标事件可能上千，避免撞 SQLite 变量上限（默认 999）。
  const IN_CHUNK_SIZE = 500;
  let total = 0;
  for (let offset = 0; offset < eventIds.length; offset += IN_CHUNK_SIZE) {
    const chunk = eventIds.slice(offset, offset + IN_CHUNK_SIZE);
    const counts = await inbox.groupBy({
      by: ['eventId'],
      where: { eventId: { in: chunk } },
      _count: { _all: true },
    });
    let chunkTotal = 0;
    for (const row of counts) {
      const count = row._count._all;
      chunkTotal += count;
      const owner = ownerByEventId.get(row.eventId);
      if (!owner) continue;
      perUser[owner] = perUser[owner] ?? {};
      perUser[owner].domain_event_inbox = (perUser[owner].domain_event_inbox || 0) + count;
    }
    total += chunkTotal;
    if (!dryRun && chunkTotal > 0) {
      const deleted = await inbox.deleteMany({ where: { eventId: { in: chunk } } });
      if (deleted.count !== chunkTotal) {
        console.warn(`[purge] domain_event_inbox：预估 ${chunkTotal} 行，实际删除 ${deleted.count} 行（并发变化）`);
        total -= chunkTotal - deleted.count;
      }
    }
  }
  tableTotals.domain_event_inbox = (tableTotals.domain_event_inbox || 0) + total;
}

/** 执行软删用户硬清理（物理删除）；返回清理统计，行为与原 main 一致。 */
export async function purgeSoftDeletedUsers(
  args: PurgeArgs,
  database: PurgeDatabase = prisma as unknown as PurgeDatabase,
  telemetryDatabase?: PurgeTelemetryDatabase,
  options: { purgeMaterials?: (ownerKey: string) => number } = {}
): Promise<PurgeResult> {
  const { before, ids, dryRun } = args;

  const where: Record<string, unknown> = { deletedAt: { not: null } };
  if (before) where.deletedAt = { lt: before };
  if (ids.length > 0) where.id = { in: ids };

  // ① 查目标软删用户
  const targets = await database.users.findMany({
    where,
    select: { id: true, email: true, name: true, deletedAt: true, deletedBy: true },
    orderBy: { deletedAt: 'desc' }
  });

  if (targets.length === 0) {
    console.log('[purge] 无匹配的已软删用户（已清理或过滤条件无命中）');
    return { targetCount: 0, virtualSkipped: 0, tableTotals: {}, perUser: {}, materialsDeleted: {} };
  }

  // 虚拟学习者保护：跳过并告警，绝不物理清除（虚拟学习者保持物理删除口径，不应出现在软删列表中）
  const virtualProfiles = await database.virtual_learner_profiles.findMany({
    where: { userId: { in: targets.map((t) => t.id) } },
    select: { userId: true }
  });
  const virtualIds = new Set(virtualProfiles.map((p) => p.userId));
  const purgeTargets = targets.filter((t) => !virtualIds.has(t.id));
  if (virtualIds.size > 0) {
    console.warn(`[purge] 跳过 ${virtualIds.size} 个虚拟学习者底层账号（由虚拟学习者管理模块维护，不在本脚本清理范围）：${[...virtualIds].join(', ')}`);
  }
  if (purgeTargets.length === 0) {
    console.log('[purge] 目标全部为虚拟学习者账号，无可清理用户');
    return { targetCount: 0, virtualSkipped: virtualIds.size, tableTotals: {}, perUser: {}, materialsDeleted: {} };
  }

  const userIds = purgeTargets.map((t) => t.id);

  // ② 逐表清无 FK 表：先 groupBy 取每用户计数（dry-run 与报告共用），非 dry-run 时再 deleteMany
  const perUser: Record<string, Record<string, number>> = {};
  for (const t of purgeTargets) perUser[t.id] = {};
  const tableTotals: Record<string, number> = {};

  // D6-04：先清 domain_event_inbox 回执（按目标用户 outbox 的 eventId），再删 outbox。
  await purgeEventInboxForUsers(
    database as unknown as PurgeInboxDatabase,
    userIds,
    dryRun,
    perUser,
    tableTotals,
  );

  const purgeTables = async (models: Record<string, PurgeTableModel>, tables: readonly string[]) => {
    for (const table of tables) {
      const counts = await models[table].groupBy({
        by: ['userId'],
        where: { userId: { in: userIds } },
        _count: { _all: true }
      });
      const tableTotal = counts.reduce((sum, row) => sum + row._count._all, 0);
      tableTotals[table] = (tableTotals[table] || 0) + tableTotal;
      for (const row of counts) {
        perUser[row.userId][table] = (perUser[row.userId][table] || 0) + row._count._all;
      }
      if (!dryRun && tableTotal > 0) {
        const deleted = await models[table].deleteMany({ where: { userId: { in: userIds } } });
        if (deleted.count !== tableTotal) {
          console.warn(`[purge] ${table}：预估 ${tableTotal} 行，实际删除 ${deleted.count} 行（并发变化）`);
          tableTotals[table] = (tableTotals[table] || 0) - tableTotal + deleted.count;
        }
      }
    }
  };

  await purgeTables(database as unknown as Record<string, PurgeTableModel>, FK_LESS_TABLES);

  // 遥测分库后，三张遥测表的实时行在遥测库；主库同名列（分库前历史数据）上面已一并清掉。
  const telemetry = telemetryDatabase
    ?? (isTelemetryDatabaseSplit() ? telemetryPrisma as unknown as PurgeTelemetryDatabase : undefined);
  if (telemetry) {
    await purgeTables(telemetry as unknown as Record<string, PurgeTableModel>, TELEMETRY_TABLES);
  }

  // ③ 物理删除 users（触发 FK 级联：路径/会话/成就等带外键的子表）
  if (!dryRun) {
    const result = await database.users.deleteMany({
      where: { id: { in: userIds }, deletedAt: { not: null } }
    });
    if (result.count !== purgeTargets.length) {
      console.warn(`[purge] users：预估 ${purgeTargets.length} 个，实际删除 ${result.count} 个（并发变化）`);
    }
  }

  // ③b 磁盘资料（data/uploads/materials/<userId>/）：无 FK 可级联，必须在 DB 删除成功后显式清理。
  // 与虚拟学习者级联删除（virtual-cleanup）同一口径：事务/DB 落定后再删文件，失败只告警不阻断。
  const materialsDeleted: Record<string, number> = {};
  if (!dryRun) {
    const purgeMaterials = options.purgeMaterials ?? purgeOwnerMaterials;
    for (const userId of userIds) {
      try {
        materialsDeleted[userId] = purgeMaterials(userId);
      } catch (error) {
        materialsDeleted[userId] = 0;
        console.warn(`[purge] ${userId} 资料目录清理失败（不阻断其余清理）`, {
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }
  }

  // ④ 输出统计
  console.log(
    `[purge] mode=${dryRun ? 'dry-run' : 'apply'}${dryRun ? '（只统计未删除；加 --apply 执行清除）' : ''}` +
    ` targets=${purgeTargets.length}${before ? ` before=${before.toISOString()}` : ''}${ids.length > 0 ? ` ids=${ids.join(',')}` : ''}`
  );
  console.log('[purge] 按表合计：');
  console.log(JSON.stringify(tableTotals, null, 2));
  console.log('[purge] 按用户统计：');
  for (const t of purgeTargets) {
    const detail = Object.entries(perUser[t.id])
      .filter(([, count]) => count > 0)
      .map(([table, count]) => `${table}=${count}`)
      .join(' ');
    const materialDetail = materialsDeleted[t.id] !== undefined ? ` · materials=${materialsDeleted[t.id]}` : '';
    console.log(`  ${t.id}（${t.email || t.name}）deletedAt=${t.deletedAt.toISOString()}${t.deletedBy ? ` deletedBy=${t.deletedBy}` : ''}${detail ? ` · ${detail}` : ''}${materialDetail}`);
  }

  return {
    targetCount: purgeTargets.length,
    virtualSkipped: virtualIds.size,
    tableTotals,
    perUser,
    materialsDeleted
  };
}

async function main(): Promise<void> {
  await purgeSoftDeletedUsers(parsePurgeArgs(process.argv.slice(2)));
}

if (require.main === module) {
  main()
    .catch((error) => { console.error(error); process.exit(1); })
    .finally(async () => {
      await prisma.$disconnect();
      await disconnectTelemetryDatabase();
    });
}
