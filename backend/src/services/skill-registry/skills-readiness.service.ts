/**
 * W1-W5 技能 readiness 校验
 *
 * 全 warn 通道，不进 ReadinessResult.checks，不改变 ready 语义：
 * - readiness.service.ts check() 尾部 fire-and-forget 调用（60s 内存缓存，防 /readyz 轮询反复 fs 扫描）
 * - GET /api/admin/skills/readiness 按需重算（skipCache）
 *
 * 结构：analyzeSkillReadiness 纯函数（零 IO，可单测）+ runSkillReadinessChecks DB/fs 装配
 * （对标 check-core-hash-parity 的 analyze/check 双层模式）。
 *
 * 检查项：
 * - W1 ACTIVE 覆盖：户口簿活跃集 vs agent_prompts ACTIVE 双向差集；
 *   noPromptFile=true（handler-only）豁免方向 A（2026-09-15：course-design /
 *   basic-evaluator / goal-alignment-checker 三个僵尸项已正式退役，不再保留注册）
 *   的 ACTIVE 行视为"保留决策下的必需资产"（handler requireActivePrompt: true），
 *   不计入告警 items，仅保留 zombieSkillActive 数组供审计计数。
 * - W2 注册对账：户口簿活跃集 vs skill_registrations（name 无 skill: 前缀）双向差集；
 *   registrationPoint=agents（profile-learner-model 落 agentHandlers 注册）与 platform-direct
 *   （semantic-freeze-judge 平台守门直调）豁免方向 A（不落 skill_registrations 是预期）。
 * - W3 接线双向：ORCHESTRATOR_RUNTIME_DEFINITIONS steps vs 户口簿 coordinator 块；
 *   方向 A steps 引用不在户口簿 / 方向 B 户口簿登记未进 definition steps；
 *   豁免：steps:[] 三例（W3_STEPS_EMPTY_EXEMPT，notes 注明 service 侧接线）、
 *   platform-direct、无 coordinator 块的 aux/handler-only（service 直调）。
 * - W4 core 漂移：复用 check-core-hash-parity 的 analyzeCoreHashParity/checkCoreHashParity
 *   （同一漂移口径，单一实现）；薄壳过滤：missing-active 归 W1、not-declared 跳过、
 *   不在户口簿活跃集的文件跳过（缺 ACTIVE 由 W1 管）。
 * - W5 dataSource：P4 未定 → TBD 占位（不执行任何数据源存在性断言）。
 */

import {
  loadSkillsBookRaw,
  getActiveSkillIds,
  getSkillAliasMap,
  type SkillsBook,
  type SkillEntry,
} from './skills-file';
import { ORCHESTRATOR_RUNTIME_DEFINITIONS } from '../../coordinators/definitions-registry';
import { ALL_RETIRED_SKILLS } from '../../skills/retired-skills';
import {
  checkCoreHashParity,
  type CoreHashParityActiveRow,
  type CoreHashParityQueryAdapter,
  type CoreHashParityReport,
} from '../prompt-manifest/check-core-hash-parity';

/** 僵尸技能：保留注册但零生产调用（skills.yaml notes）。
 * 2026-09-15：course-design / basic-evaluator / goal-alignment-checker 已正式退役（四同步），
 * 名单清空；字段保留供审计计数。 */
export const ZOMBIE_SKILL_IDS: readonly string[] = [];

/**
 * 已退役技能（retired-skills.ts：PURGED + RESIDUE_ONLY）。
 *
 * 2026-10-08：W1/W2 的「幽灵残留」告警此前不看这份名单，于是 2026-10-06 退役的 triage-judge
 * 让 W1（DB 有生效 prompt 但户口簿活跃集没有）与 W2（注册表行不在活跃集）长期置异常——
 * 而退役口径明确是「不动历史数据」（名单里单独一类叫 RESIDUE_ONLY），两条提示语也写着
 * 「清理残留或纳入退役名单」。检查与既定口径不一致，会让健康中心永久显示 2 项异常，
 * 真出问题时反而看不出差别。名单内的幽灵位改为单列 retiredExempt：仍可审计，不算异常。
 */
const RETIRED_SKILL_SET = new Set<string>(ALL_RETIRED_SKILLS);

export function isRetiredSkill(skillId: string): boolean {
  return RETIRED_SKILL_SET.has(String(skillId || '').trim());
}

/** W3-B 免检清单：coordinator.steps=[] 条目（notes 注明 service 侧接线，不进主链 steps） */
export const W3_STEPS_EMPTY_EXEMPT: Record<string, string> = {
  'profile-adaptive-copy': 'dashboard / learning-state 两侧各自在 service 层调用（DashboardGuidanceSnapshotService / LearningStateGuidanceService），不在 ai-teaching.definition.ts steps 内；contracts 有登记',
  'simulation-persona-designer': '前置配置阶段（modules/virtual-lab/routes/virtual-learners.ts），不在 simulation.definition.ts 主链 steps 内',
  'simulation-scenario-designer': '前置配置阶段（同 persona-designer），不在主链 steps 内',
  'path-reviewer': 'service 侧调用（learning.service.ts 内联 CIDDP 评审），非 path.coordinator 编排，不在 path.definition.ts steps 内',
  'path-kc-mapping': 'service 侧调用（learning.service.ts KC 映射），非 path.coordinator 编排，不在 path.definition.ts steps 内',
  'profile-learning-predict': 'service 侧调用（ai-teaching/TeachingContextBuilder 任务前预测），非 profile.coordinator 编排',
  'simulation-epistemic-grounding': 'teaching 回合内部辅助（blackbox-runner.ts / simulation.coordinator.ts 认知判决），在 learn-turn-simulator 前调用，不在 simulation.definition.ts 主链 steps 内',
  'profile-learner-model': 'handler-only 拉取式 API（按 action 取快照/写增量），不在 learner.definition.ts steps 内；事件链四步为证据投影/课后增强/清缓存/快照重算',
};

export interface ReadinessWarningItem {
  code: 'W1' | 'W2' | 'W3' | 'W4';
  skillId?: string;
  message: string;
  hint?: string;
}

export interface W1Check {
  ok: boolean;
  activeCount: number;
  /** 户口簿登记的非 handler-only 条目但无 ACTIVE prompt（#235：判据用 kind） */
  missingActive: string[];
  /** agent_prompts ACTIVE 的 skill:<x> 不在户口簿活跃集（差集僵尸） */
  zombieActive: string[];
  /** 僵尸技能（保留注册零调用）的 ACTIVE 残留（任务指示单列） */
  zombieSkillActive: string[];
  /** 退役名单内的幽灵位：DB 历史行按「不动历史数据」口径保留，单列供审计但不算异常 */
  retiredExempt: string[];
  /** 旧名延续：DB 行用的是 ctx.skills.yaml 里已声明的 alias（改名遗留），单列审计不算异常 */
  aliasExempt: string[];
  items: ReadinessWarningItem[];
}

export interface W2Check {
  ok: boolean;
  bookCount: number;
  /** 户口簿有登记（非 agents/platform-direct 注册点）但 skill_registrations 无行 */
  missingRegistration: string[];
  /** skill_registrations 行不在户口簿活跃集（幽灵残留） */
  zombieRegistration: string[];
  /** 退役名单内的幽灵注册行（同上口径：保留历史数据，不计异常） */
  retiredExempt: string[];
  /** 旧名延续：注册行名是已声明 alias（改名遗留），单列审计不算异常 */
  aliasExempt: string[];
  items: ReadinessWarningItem[];
}

export interface W3Check {
  ok: boolean;
  /** coordinator 定义 steps 引用的 skill 不在户口簿活跃集 */
  stepWithoutBook: string[];
  /** 户口簿 coordinator.steps 非空但对应 definition steps 无该 skill（未接线） */
  bookWithoutStep: string[];
  /** 免检命中（steps:[] 等） */
  exempted: string[];
  items: ReadinessWarningItem[];
}

export interface W4Check {
  ok: boolean;
  /** 参与漂移对账的文件数（户口簿活跃集内且声明 coreHash） */
  scanned: number;
  /** drift / db-mismatch / core-file-missing / invalid-core-file */
  drifted: string[];
  items: ReadinessWarningItem[];
}

export interface W5Check {
  ok: true;
  note: 'TBD dataSource';
}

export interface SkillsReadinessChecks {
  W1: W1Check;
  W2: W2Check;
  W3: W3Check;
  W4: W4Check;
  W5: W5Check;
}

export interface SkillsReadinessReport {
  checks: SkillsReadinessChecks;
  generatedAt: string;
}

export interface SkillsReadinessQueryAdapter extends CoreHashParityQueryAdapter {
  skill_registrations: {
    findMany: (args?: {
      select?: { name: true; updatedAt?: true };
    }) => Promise<Array<{ name: string; updatedAt?: Date | string | null }>>;
  };
}

export interface AnalyzeSkillReadinessInput {
  book: SkillsBook;
  activeRows: CoreHashParityActiveRow[];
  registrations: Array<{ name: string }>;
  parityReport: CoreHashParityReport;
}

function skillIdOf(agentId: string): string {
  return String(agentId || '').replace(/^skill:/, '').trim();
}

function registrationPointOf(entry: SkillEntry): string {
  return entry.registrationPoint || 'skillHandlers';
}

export function analyzeW1(book: SkillsBook, activeRows: CoreHashParityActiveRow[]): W1Check {
  const activeIds = getActiveSkillIds(book);
  const aliasMap = getSkillAliasMap(book);
  const activePromptIds = new Set(activeRows.map((row) => row.agentId));

  const missingActive = book.skills
    // #235：ACTIVE prompt 的豁免判据是「handler-only（代码 handler 实现）」，
    // 不是 noPromptFile——后者现在只表示「没有提示词文件」，teaching-board-design 这类
    // 有独立提示词产物、但同样不走 DB prompt 的 handler-only 仍必须豁免。
    .filter((entry) => entry.kind !== 'handler-only' && !activePromptIds.has(`skill:${entry.skillId}`))
    .map((entry) => entry.skillId)
    .sort();

  const zombieActiveAll = [...activePromptIds]
    .filter((agentId) => agentId.startsWith('skill:'))
    .map(skillIdOf)
    .filter((skillId) => skillId && !activeIds.has(skillId))
    .sort();
  // 退役名单内的幽灵位：DB 历史行按既定口径保留，单列审计、不计异常
  const retiredExempt = zombieActiveAll.filter((skillId) => isRetiredSkill(skillId));
  // 旧名延续（2026-12-09）：改名后 DB ACTIVE 行仍是旧 agentId，能通过 alias 映射到**仍活跃**的
  // skill 才说明"能力还在、只是名字换了"，不是残留。归入 aliasExempt：可审计、不算异常。
  // 注意 alias 目标本身可能已退役（learner-progress-report → profile-progress-report），
  // 那种情况仍按残留处理——否则退役能力的旧名会被 alias 洗白。
  const isActiveAlias = (skillId: string): boolean => {
    const canonical = aliasMap.get(skillId);
    return canonical !== undefined && activeIds.has(canonical);
  };
  const restAfterRetired = zombieActiveAll.filter((skillId) => !isRetiredSkill(skillId));
  const aliasExempt = restAfterRetired.filter(isActiveAlias);
  const zombieActive = restAfterRetired.filter((skillId) => !isActiveAlias(skillId));

  const zombieSkillActive = book.skills
    .filter((entry) => (ZOMBIE_SKILL_IDS as readonly string[]).includes(entry.skillId) && activePromptIds.has(`skill:${entry.skillId}`))
    .map((entry) => entry.skillId)
    .sort();

  // 告警 items：仅缺 ACTIVE（missingActive）与幽灵 ACTIVE（zombieActive）。
  // zombieSkillActive 由 ZOMBIE_SKILL_IDS 驱动；2026-09-15 三个僵尸项正式退役后该名单为空，
  // 字段保留供审计（未来若再出现"保留注册但零调用"的项，填回名单即可豁免其 ACTIVE 告警）。
  const items: ReadinessWarningItem[] = [
    ...missingActive.map((skillId) => ({
      code: 'W1' as const,
      skillId,
      message: '技能注册表有登记，但缺少「当前生效」的 prompt 版本（有文件未同步）',
      hint: '执行同步（prompts:sync-core 或 prompts:sync；启动时会自动 sync）',
    })),
    ...zombieActive.map((skillId) => ({
      code: 'W1' as const,
      skillId,
      message: '数据库有「当前生效」版本，但技能注册表里已没有这个技能（残留记录）',
      hint: '登记回户口簿或清理残留',
    })),
  ];

  return {
    ok: missingActive.length === 0 && zombieActive.length === 0,
    activeCount: activePromptIds.size,
    missingActive,
    zombieActive,
    zombieSkillActive,
    retiredExempt,
    aliasExempt,
    items,
  };
}

export function analyzeW2(book: SkillsBook, registrations: Array<{ name: string }>): W2Check {
  const activeIds = getActiveSkillIds(book);
  const aliasMap = getSkillAliasMap(book);
  const registeredNames = new Set(registrations.map((row) => row.name.trim()).filter(Boolean));

  const missingRegistration = book.skills
    .filter((entry) => {
      const rp = registrationPointOf(entry);
      // agents（profile-learner-model 落 agentHandlers）/ platform-direct（semantic-freeze-judge 守门直调）
      // / none（teaching-board-design 等不进派发表、无注册语义）不落 skill_registrations 是预期行为，豁免方向 A
      if (rp === 'agents' || rp === 'platform-direct' || rp === 'none') return false;
      return !registeredNames.has(entry.skillId);
    })
    .map((entry) => entry.skillId)
    .sort();

  const zombieRegistrationAll = [...registeredNames].filter((name) => !activeIds.has(name)).sort();
  // 同 W1：退役名单内的注册行按「不动历史数据」保留，单列审计、不计异常
  const retiredExempt = zombieRegistrationAll.filter((name) => isRetiredSkill(name));
  // 旧名延续（2026-12-09）：与 W1 同一判据——alias 目标必须仍活跃，否则退役旧名会被洗白
  const isActiveAlias = (name: string): boolean => {
    const canonical = aliasMap.get(name);
    return canonical !== undefined && activeIds.has(canonical);
  };
  const restAfterRetired = zombieRegistrationAll.filter((name) => !isRetiredSkill(name));
  const aliasExempt = restAfterRetired.filter(isActiveAlias);
  const zombieRegistration = restAfterRetired.filter((name) => !isActiveAlias(name));

  const items: ReadinessWarningItem[] = [
    ...missingRegistration.map((skillId) => ({
      code: 'W2' as const,
      skillId,
      message: '技能注册表有登记，但系统注册表里没有对应行（启动注册时被跳过）',
      hint: '注册片段未落 skills/index.ts：补充注册后重启',
    })),
    ...zombieRegistration.map((name) => ({
      code: 'W2' as const,
      skillId: name,
      message: '系统注册表里有这一行，但技能注册表里没有这个技能（残留记录，启动时会重载）',
      hint: '手工清理或纳入退役名单',
    })),
  ];

  return {
    ok: items.length === 0,
    bookCount: book.skills.length,
    missingRegistration,
    zombieRegistration,
    retiredExempt,
    aliasExempt,
    items,
  };
}

export interface W3DefinitionLike {
  id: string;
  steps?: Array<{ agentId?: unknown; [key: string]: unknown }>;
}

export function analyzeW3(
  book: SkillsBook,
  definitions: W3DefinitionLike[] = ORCHESTRATOR_RUNTIME_DEFINITIONS,
): W3Check {
  const activeIds = getActiveSkillIds(book);
  const stepWithoutBook: string[] = [];
  const bookWithoutStep: string[] = [];
  const exempted: string[] = [];

  // 方向 A：coordinator 定义 steps 引用的 skill:<x> 不在户口簿活跃集
  for (const definition of definitions) {
    for (const step of definition.steps || []) {
      const agentId = String((step as { agentId?: unknown }).agentId || '');
      if (!agentId.startsWith('skill:')) continue;
      const skillId = skillIdOf(agentId);
      if (!skillId || activeIds.has(skillId)) continue;
      stepWithoutBook.push(`${definition.id} → ${skillId}`);
    }
  }
  stepWithoutBook.sort();

  // 方向 B：户口簿 coordinator 登记未进对应 definition steps
  for (const entry of book.skills) {
    if (!entry.coordinator) continue; // 无 coordinator 块的 aux/handler-only（service 直调）豁免
    if (registrationPointOf(entry) === 'platform-direct') continue; // 平台守门直调豁免
    if (entry.coordinator.steps.length === 0) {
      // steps:[] 条目：service 侧接线免检（W3_STEPS_EMPTY_EXEMPT 硬编码清单，含 notes 引用）
      if (W3_STEPS_EMPTY_EXEMPT[entry.skillId]) exempted.push(entry.skillId);
      continue;
    }
    const definition = definitions.find(
      (item) => item.id === entry.coordinator!.agentId,
    );
    const wired = definition?.steps?.some(
      (step) => String((step as { agentId?: unknown }).agentId || '') === `skill:${entry.skillId}`,
    );
    if (!wired) bookWithoutStep.push(entry.skillId);
  }
  bookWithoutStep.sort();
  exempted.sort();

  const items: ReadinessWarningItem[] = [
    ...stepWithoutBook.map((target) => ({
      code: 'W3' as const,
      skillId: target.split(' → ')[1],
      message: `coordinator 定义里的步骤引用了 ${target}，但技能注册表里没有它`,
      hint: '登记回 skills.yaml 或移除 definition steps 引用',
    })),
    ...bookWithoutStep.map((skillId) => ({
      code: 'W3' as const,
      skillId,
      message: '技能注册表声明了 coordinator.steps，但对应的 definition steps 里没有这个 skill（未接线）',
      hint: '在 coordinator definition.ts 补 steps 或改 notes 说明 service 侧接线',
    })),
  ];

  return { ok: items.length === 0, stepWithoutBook, bookWithoutStep, exempted, items };
}

export function analyzeW4(book: SkillsBook, parityReport: CoreHashParityReport): W4Check {
  const activeIds = getActiveSkillIds(book);
  const warnStatuses = new Set(['drift', 'db-mismatch', 'core-file-missing', 'invalid-core-file']);

  const inScope = parityReport.results.filter((result) => {
    const skillId = skillIdOf(result.agentId);
    // 不在户口簿 → 归 W1（缺 ACTIVE 差集）；not-declared（v2 文件）不参与对账
    return skillId && activeIds.has(skillId) && result.status !== 'not-declared';
  });

  const drifted = [...new Set(
    inScope
      .filter((result) => warnStatuses.has(result.status))
      .map((result) => result.agentId),
  )].sort();

  const items: ReadinessWarningItem[] = drifted.map((agentId) => ({
    code: 'W4' as const,
    skillId: skillIdOf(agentId),
    message: '哈希漂移（W4）：core.yaml 与 DB ACTIVE 的 coreHash 不一致（已无落盘编译产物），文件改了但没同步数据库',
    hint: '回补 prompts/core/<id>.yaml 后执行同步（prompts:sync-core 或启动自动 sync；详见哈希漂移对账明细）',
  }));

  return { ok: items.length === 0, scanned: inScope.length, drifted, items };
}

export function analyzeSkillReadiness(input: AnalyzeSkillReadinessInput): SkillsReadinessReport {
  return {
    checks: {
      W1: analyzeW1(input.book, input.activeRows),
      W2: analyzeW2(input.book, input.registrations),
      W3: analyzeW3(input.book),
      W4: analyzeW4(input.book, input.parityReport),
      W5: { ok: true, note: 'TBD dataSource' },
    },
    generatedAt: new Date().toISOString(),
  };
}

/** DB/fs 装配：读户口簿 + 查 agent_prompts ACTIVE + 查 skill_registrations + 复用 core-hash-parity 全量对账 */
export async function runSkillReadinessChecks(
  systemDb: SkillsReadinessQueryAdapter,
): Promise<SkillsReadinessReport> {
  const book = loadSkillsBookRaw();
  const [activeRows, registrations, parityReport] = await Promise.all([
    // 只取**基线**行（variant: null，与 core-hash-parity 同口径）：户口簿按 skill 只有一个身份，
    // A/B 实验臂（variant='xxx'）不参与基线对账。
    systemDb.agent_prompts.findMany({
      where: { status: 'ACTIVE', variant: null },
      select: { agentId: true, metadata: true, coreHash: true, coreVersion: true },
    }),
    systemDb.skill_registrations.findMany({
      select: { name: true, updatedAt: true },
    }),
    checkCoreHashParity(systemDb),
  ]);
  return analyzeSkillReadiness({ book, activeRows, registrations, parityReport });
}

const CACHE_TTL_MS = 60_000;
let lastComputedAt = 0;
let cachedReport: SkillsReadinessReport | null = null;

/**
 * 服务接口：60s 内存缓存（防 /readyz 轮询反复 fs 扫描；W4 需 computeCoreHash，非零成本）。
 * skipCache=true 时总是重算（admin 端点按需正确性优先）。
 */
export async function checkSkillsReadiness(
  systemDb: SkillsReadinessQueryAdapter,
  options?: { skipCache?: boolean },
): Promise<SkillsReadinessReport> {
  const now = Date.now();
  if (!options?.skipCache && cachedReport && now - lastComputedAt < CACHE_TTL_MS) {
    return cachedReport;
  }
  const report = await runSkillReadinessChecks(systemDb);
  cachedReport = report;
  lastComputedAt = now;
  return report;
}

/** 清缓存（测试用） */
export function resetSkillsReadinessCache(): void {
  cachedReport = null;
  lastComputedAt = 0;
}

/**
 * 生产装配：以 system 库单例为查询适配器执行 readiness 检查，供路由层直接调用，
 * 避免 `routes/**` 直接 import system-database（边界棘轮）。动态 import 与
 * skill-completion.service 的 defaultActivePromptIds 同款，避免模块加载期副作用。
 */
export async function checkSkillsReadinessFromSystemDb(
  options?: { skipCache?: boolean },
): Promise<SkillsReadinessReport> {
  const systemPrisma = (await import('../../config/system-database')).default;
  return checkSkillsReadiness(systemPrisma as unknown as SkillsReadinessQueryAdapter, options);
}
