/**
 * 难度调整审计（只读 CLI 单入口）：台账回看 / 个体公平 / 分层公平。
 *
 * 三个视角共用同一份 `learner_evidence: task:difficulty:adjustment` 台账：
 * - `--mode=ledger`：生产锚点 → 效果度量（relieved / still_triggered），按虚拟学习者汇总；
 * - `--mode=fairness`：按学习者复算降档画像，标出长期低于基线 / 总是降档 / 多数贴地板的候选；
 * - `--mode=cohorts`：按虚拟画像的队列标签聚合降档画像，并给出组间差异（disparity）摘要。
 * 三者都**只读**，输出为观察性结论，不做因果判定。
 *
 * 口径（与台账一致，勿在此处改判据）：
 * - 主指标 `relieved` = 下一条同路径状态不再触发同类降档理由；
 * - 辅指标 Δlsb / Δlf 只给数值，不做判定；
 * - 知识类理由（fragile/struggling/prerequisite_gaps）需学习者快照才能复算 → `not_measurable`；
 * - 台账只在出现理由时写入 → "keep 且无理由"的任务不在样本里，覆盖率天然不完整；
 * - `floor`/`floorApplied` 仅含 D_floor 上线后（2026-09-18）新写入的数据才有值；
 * - 真实用户无敏感属性/分层标签，fairness 只做行为分层，cohorts 只纳入有虚拟画像的用户。
 *
 * 用法：
 *   npx ts-node --transpile-only tools/experiments/audit-difficulty.ts --mode=ledger [--user=<ID>] [--days=30]
 *   npx ts-node --transpile-only tools/experiments/audit-difficulty.ts --mode=fairness [--days=90] [--user=<ID>] [--top=20] [--json] [--include-virtual]
 *   npx ts-node --transpile-only tools/experiments/audit-difficulty.ts --mode=cohorts [--days=90] [--strategy=personaTag] [--json]
 */
import 'dotenv/config';
import prisma from '../../src/config/database';
import {
  ADJUSTMENT_EVIDENCE_TYPE,
  listTaskDifficultyAdjustments,
  measureTaskDifficultyEffects,
  parseAdjustment,
} from '../../src/services/learner/TaskDifficultyAdjustmentLedger';
import {
  auditDifficultyFairness,
  type DifficultyAdjustmentEvent,
} from '../../src/services/learner/difficulty-fairness-audit';
import {
  auditDifficultyByCohort,
  resolveCohortKey,
  isDifficultyCohortStrategy,
  DEFAULT_DIFFICULTY_COHORT_STRATEGY,
  DIFFICULTY_COHORT_STRATEGIES,
  UNKNOWN_COHORT_KEY,
  type DifficultyCohortLabels,
  type DifficultyCohortStrategy,
} from '../../src/services/learner/difficulty-cohort-audit';

type Mode = 'ledger' | 'fairness' | 'cohorts';

const MODES: Mode[] = ['ledger', 'fairness', 'cohorts'];

function arg(name: string): string | null {
  const hit = process.argv.find((item) => item.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
}
const hasFlag = (name: string) => process.argv.includes(`--${name}`);

const fmt = (value: number | null) => (value === null ? '-' : String(value));
const pct = (value: number, digits: 0 | 1 = 0) => `${(value * 100).toFixed(digits)}%`;

function parseJsonObject(value: string | null | undefined): Record<string, unknown> {
  if (!value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function parseJsonArray(value: string | null | undefined): unknown[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** 将 evidence 行解析为审计事件；解析失败返回 null 由调用方计数。 */
function toEvent(row: {
  userId: string;
  occurredAt: Date | string;
  payload: string;
}): DifficultyAdjustmentEvent | null {
  const parsed = parseAdjustment(row.payload);
  if (!parsed) return null;
  const evidence = (parsed.evidence ?? {}) as Record<string, unknown>;
  return {
    userId: row.userId,
    occurredAt: row.occurredAt instanceof Date ? row.occurredAt.toISOString() : String(row.occurredAt),
    baseline: parsed.baseline,
    adjusted: parsed.adjusted,
    direction: parsed.direction,
    reasons: parsed.reasons,
    floor: typeof evidence.floor === 'number' ? evidence.floor : null,
    floorApplied: evidence.floorApplied === true,
  };
}

// ── ledger ──────────────────────────────────────────────────────────────

async function runLedger(): Promise<void> {
  const requested = arg('user');
  const days = Number(arg('days')) || 30;
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const learners = requested
    ? [{ id: requested, name: '(指定)' }]
    : await prisma.users.findMany({ where: { isVirtualLearner: true }, select: { id: true, name: true } });

  let anchorsTotal = 0;
  for (const learner of learners) {
    const anchors = await listTaskDifficultyAdjustments({ userId: learner.id, since });
    if (anchors.length === 0) continue;
    anchorsTotal += anchors.length;
    const { effects, groups } = await measureTaskDifficultyEffects({ userId: learner.id, since });

    console.log(`\n## ${learner.name || learner.id}｜锚点 ${anchors.length} 条（近 ${days} 天）`);
    for (const effect of effects) {
      console.log(
        `  · ${effect.taskId.slice(0, 8)} ${effect.baseline}→${effect.adjusted} applied=${effect.applied}` +
          ` reasons=[${effect.reasons.join(',')}] outcome=${effect.outcome}` +
          `${effect.stillTriggeredReasons.length ? ` still=[${effect.stillTriggeredReasons.join(',')}]` : ''}` +
          `｜Δlsb=${fmt(effect.lsbDelta)} Δlf=${fmt(effect.lfDelta)}`
      );
    }
    if (groups.length > 0) {
      console.log('  汇总（reason|applied → 缓解率；辅指标为均值）:');
      for (const group of groups) {
        console.log(
          `    ${group.reason}|applied=${group.applied}｜n=${group.total} relieved=${group.relieved}` +
            ` rate=${(group.relievedRate * 100).toFixed(0)}%｜avgΔlsb=${fmt(group.avgLsbDelta)} avgΔlf=${fmt(group.avgLfDelta)}`
        );
      }
    } else {
      console.log('  汇总：暂无可度量样本（全为 not_measurable / no_next_state）');
    }
  }

  if (anchorsTotal === 0) {
    console.log(`近 ${days} 天没有任何难度调整锚点（说明：只有出现降档/升档理由时才会留痕）。`);
  }
}

// ── fairness ────────────────────────────────────────────────────────────

async function runFairness(): Promise<void> {
  const days = Number(arg('days')) || 90;
  const top = Number(arg('top')) || 20;
  const requestedUser = arg('user');
  const includeVirtual = hasFlag('include-virtual');
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  const rows = await prisma.learner_evidence.findMany({
    where: { evidenceType: ADJUSTMENT_EVIDENCE_TYPE, occurredAt: { gte: since }, ...(requestedUser ? { userId: requestedUser } : {}) },
    orderBy: { occurredAt: 'asc' },
    select: { userId: true, occurredAt: true, payload: true },
  });

  const realUsers = await prisma.users.findMany({
    where: { isVirtualLearner: false, deletedAt: null },
    select: { id: true, name: true },
  });
  const nameById = new Map(realUsers.map((user) => [user.id, user.name || user.id]));
  const realIds = new Set(realUsers.map((user) => user.id));

  const events: DifficultyAdjustmentEvent[] = [];
  let droppedVirtual = 0;
  let unparsed = 0;
  for (const row of rows) {
    if (!includeVirtual && !realIds.has(row.userId)) {
      droppedVirtual += 1;
      continue;
    }
    const event = toEvent(row);
    if (!event) {
      unparsed += 1;
      continue;
    }
    events.push(event);
  }

  const report = auditDifficultyFairness(events);

  if (hasFlag('json')) {
    console.log(JSON.stringify({ windowDays: days, coverage: { rows: rows.length, used: events.length, droppedVirtual, unparsed }, report }, null, 2));
    return;
  }

  console.log(`\n难度分配公平审计｜近 ${days} 天｜样本 ${events.length} 条（原始 ${rows.length}；剔除虚拟 ${droppedVirtual}；解析失败 ${unparsed}）`);
  console.log('注意：观察性数据，非因果结论；台账只记"有理由"的任务，覆盖率不完整。\n');
  console.log(
    `总计：学习者 ${report.totals.learners}｜任务 ${report.totals.tasks}｜降档 ${report.totals.decreaseTasks}` +
      `｜升档 ${report.totals.increaseTasks}｜持平 ${report.totals.keepTasks}` +
      `｜平均 Δ=${report.totals.meanDelta.toFixed(2)}｜被地板抬回 ${report.totals.floorAppliedTasks}`
  );

  const sorted = [...report.learners].sort((a, b) => b.tasks - a.tasks).slice(0, top);
  console.log(`\n按任务数 Top ${Math.min(top, sorted.length)}：`);
  for (const item of sorted) {
    console.log(
      `  · ${(nameById.get(item.userId) || item.userId).slice(0, 18)}｜n=${item.tasks}` +
        ` 降档占比=${pct(item.tasks ? item.decreaseTasks / item.tasks : 0)}` +
        ` 平均Δ=${item.meanDelta.toFixed(2)}｜连续低于基线 max=${item.maxConsecutiveBelowBaseline}` +
        `｜贴地板 ${item.pinnedLowTasks}｜地板抬回 ${item.floorAppliedTasks}`
    );
  }

  console.log(`\n待人工复核（${report.flagged.length} 人）：`);
  for (const item of report.flagged) {
    console.log(`  ! ${(nameById.get(item.userId) || item.userId).slice(0, 18)} → [${item.flags.join(', ')}]`);
  }
  if (report.flagged.length === 0) console.log('  （无）');
  console.log('');
}

// ── cohorts ─────────────────────────────────────────────────────────────

/** `tags` 命中 `preset:<key>` 时返回 key（去掉前缀），否则空串。 */
function personaTagFromTags(tags: string[]): string {
  const hit = tags.find((tag) => tag.startsWith('preset:'));
  return hit ? hit.slice('preset:'.length).trim() : '';
}

const SOURCE_TYPES = ['work', 'study', 'life', 'self_management'];

/** 从 DB 行构造分层标签（所有字段都可能缺失，交由 resolveCohortKey 决定回退）。 */
function buildLabels(row: {
  presetKey: string | null;
  tags: string | null;
  profile: string;
}): DifficultyCohortLabels {
  const tags = parseJsonArray(row.tags).map((tag) => String(tag));
  const profile = parseJsonObject(row.profile);
  const storyPool = Array.isArray(profile.storyPool) ? profile.storyPool : [];
  const firstStory = storyPool[0] && typeof storyPool[0] === 'object' ? (storyPool[0] as Record<string, unknown>) : {};
  const runtimePrefs = profile.runtimePrefs && typeof profile.runtimePrefs === 'object'
    ? (profile.runtimePrefs as Record<string, unknown>)
    : {};
  return {
    personaTag: personaTagFromTags(tags),
    presetKey: row.presetKey ?? '',
    sourceType: tags.find((tag) => SOURCE_TYPES.includes(tag)) ?? '',
    storyId: firstStory.id !== undefined ? firstStory.id : '',
    frictionBudget: runtimePrefs.frictionBudget ?? '',
  };
}

function resolveStrategy(raw: string | null): DifficultyCohortStrategy {
  if (!raw) return DEFAULT_DIFFICULTY_COHORT_STRATEGY;
  if (isDifficultyCohortStrategy(raw)) return raw;
  throw new Error(
    `未知的 --strategy=${raw}；可选：${DIFFICULTY_COHORT_STRATEGIES.join(' / ')}`,
  );
}

async function runCohorts(): Promise<void> {
  const days = Number(arg('days')) || 90;
  const strategy = resolveStrategy(arg('strategy'));
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  // 只读：难度台账事件
  const evidenceRows = await prisma.learner_evidence.findMany({
    where: { evidenceType: ADJUSTMENT_EVIDENCE_TYPE, occurredAt: { gte: since } },
    orderBy: { occurredAt: 'asc' },
    select: { userId: true, occurredAt: true, payload: true },
  });

  // 只读：虚拟学习者队列标签
  const profileRows = await prisma.virtual_learner_profiles.findMany({
    select: { userId: true, presetKey: true, tags: true, profile: true },
  });

  const cohortByUserId: Record<string, string> = {};
  const profileUserIds = new Set<string>();
  let profilesWithLabel = 0;
  for (const row of profileRows) {
    profileUserIds.add(row.userId);
    const key = resolveCohortKey(buildLabels(row), strategy);
    cohortByUserId[row.userId] = key;
    if (key !== UNKNOWN_COHORT_KEY) profilesWithLabel += 1;
  }

  const events: DifficultyAdjustmentEvent[] = [];
  let excludedNoProfile = 0;
  let unparsed = 0;
  for (const row of evidenceRows) {
    if (!profileUserIds.has(row.userId)) {
      excludedNoProfile += 1; // 真实用户 / 无虚拟画像：无队列标签，剔除
      continue;
    }
    const event = toEvent(row);
    if (!event) {
      unparsed += 1;
      continue;
    }
    events.push(event);
  }

  const report = auditDifficultyByCohort(events, cohortByUserId);

  const eventUsers = new Set(events.map((event) => event.userId));
  let eventUsersWithLabel = 0;
  for (const userId of eventUsers) {
    if ((cohortByUserId[userId] ?? UNKNOWN_COHORT_KEY) !== UNKNOWN_COHORT_KEY) eventUsersWithLabel += 1;
  }

  const coverage = {
    windowDays: days,
    strategy,
    since: since.toISOString(),
    // 台账侧
    evidenceRows: evidenceRows.length,
    usedRows: events.length,
    excludedNoProfile, // 无虚拟画像（含真实用户）→ 无队列标签，剔除
    unparsed,
    // 标签侧
    virtualProfiles: profileRows.length,
    profilesWithLabel,
    profilesUnknownLabel: profileRows.length - profilesWithLabel,
    eventUsers: eventUsers.size,
    eventUsersWithLabel,
    eventUsersUnknownLabel: eventUsers.size - eventUsersWithLabel,
  };

  const caveat =
    '观察性数据，非因果结论：队列间差异可能来自样本量/任务分布/标签覆盖等混杂因素；' +
    '分层基于虚拟学习者（真实用户无队列标签已剔除），不代表真实用户人口学公平性；' +
    '台账只在“出现理由”时写入，“keep 且无理由”的任务不在样本内，覆盖率天然不完整。';

  if (hasFlag('json')) {
    console.log(JSON.stringify({ coverage, caveat, report }, null, 2));
    return;
  }

  console.log(`\n难度分配分层公平审计｜近 ${days} 天｜策略=${strategy}`);
  console.log(caveat);
  console.log(
    `台账：原始 ${evidenceRows.length} 条 → 采用 ${events.length} 条` +
      `（无虚拟画像剔除 ${excludedNoProfile}；解析失败 ${unparsed}）`,
  );
  console.log(
    `标签覆盖：虚拟画像 ${profileRows.length} 个，解析出队列键 ${profilesWithLabel} 个` +
      `（unknown ${profileRows.length - profilesWithLabel}）；` +
      `事件用户 ${eventUsers.size} 个，其中有队列键 ${eventUsersWithLabel} 个`,
  );

  if (report.cohorts.length === 0) {
    console.log('\n（无可用队列样本）\n');
    return;
  }

  const header = ['队列', '学习者', '任务', '降档', '升档', '均值Δ', '贴地板', '地板抬回', '标记'];
  const rows = report.cohorts.map((cohort) => [
    cohort.cohortKey,
    String(cohort.learners),
    String(cohort.tasks),
    pct(cohort.decreaseShare, 1),
    pct(cohort.increaseShare, 1),
    cohort.meanDelta.toFixed(2),
    pct(cohort.pinnedLowShare, 1),
    pct(cohort.floorAppliedShare, 1),
    pct(cohort.flaggedShare, 1),
  ]);
  const widths = header.map((title, col) =>
    Math.max(title.length, ...rows.map((row) => row[col].length)),
  );
  const formatRow = (cells: string[]) =>
    cells.map((cell, col) => cell.padEnd(widths[col])).join('  ');

  console.log(`\n${formatRow(header)}`);
  console.log(widths.map((width) => '-'.repeat(width)).join('  '));
  for (const row of rows) console.log(formatRow(row));

  console.log('\n组间差异（disparity = max - min，观测值，非因果）：');
  for (const metric of [report.disparity.increaseShare, report.disparity.meanDelta]) {
    const minKey = metric.minCohortKey ?? '—';
    const maxKey = metric.maxCohortKey ?? '—';
    const asPct = metric.metric === 'increaseShare';
    const show = (value: number) => (asPct ? pct(value, 1) : value.toFixed(2));
    console.log(
      `  · ${metric.metric}: span=${asPct ? pct(metric.span, 1) : metric.span.toFixed(2)}` +
        `（min ${show(metric.min)} @ ${minKey}｜max ${show(metric.max)} @ ${maxKey}）`,
    );
  }
  console.log('');
}

// ── dispatch ────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const mode = arg('mode') as Mode | null;
  if (!mode || !MODES.includes(mode)) {
    console.error(`用法：npx ts-node --transpile-only tools/experiments/audit-difficulty.ts --mode=${MODES.join('|')}`);
    console.error('  ledger   台账回看（生产锚点 → 效果度量）');
    console.error('  fairness 个体公平审计（行为分层，真实用户）');
    console.error('  cohorts  分层公平审计（虚拟画像队列标签）');
    process.exitCode = 1;
    return;
  }
  if (mode === 'ledger') return runLedger();
  if (mode === 'fairness') return runFairness();
  return runCohorts();
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });