import { skillDisplayName, isKnownSkillId, type LiveOverviewFull } from '../live';
import { formatPct } from '../costFormat';

export type Tone = 'ok' | 'warn' | 'bad' | 'muted';

// 简报数据即 live.ts 的总览全量类型（单一事实源）
export type BriefData = LiveOverviewFull;

/** P2 异常→动作闭环：五环各接深链（跳目标页 scene），点击行为与 title 同步披露 */
export interface LoopStage {
  name: string;
  val: string;
  tone: 'done' | 'alert';
  title?: string;
  scene: string;
  sceneQuery?: Record<string, string>;
  failN?: number;
  ringFailed?: boolean;
}

export interface KpiCard {
  key?: string;
  label: string;
  value: string;
  valueNote?: string;
  foot: string;
  hint: string;
  note?: string;
  trend?: { pct: string; up: boolean };
}

export type KpiJump = {
  scene: string;
  tab?: string;
  statusFilter?: string;
  timeRange?: string;
  query?: Record<string, string>;
};

export type ClosureSummary = {
  total: number;
  byTrack: Record<string, number>;
  bySource: Record<string, number>;
  virtualCount: number;
  pathCompletions: number;
};

export interface FeedView {
  time: string;
  text: string;
  desc: string;
  tone: BriefData['feed'][number]['tone'];
  errorCategory?: string;
  count: number;
}

export interface TodoItem {
  key: string;
  text: string;
  main: string;
  tone: Tone;
  actLabel: string;
  action: () => void;
  title?: string;
}

export const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/* 卡名带口径（2026-12-08 外部走查 V-1）：顶部五卡里前四张是「今日」，只有本卡是全时累计；
   不标窗口时「完课量 14」与「今日调用 0」并排会被读成同一个时间口径。 */
export const CLOSURE_LABEL = '完课量（累计）';

/* KPI 目标：按稳定 key 匹配——只按展示名或数组下标都会在改文案/调顺序时静默跳错页。
   「今日」卡同时带上时间窗，「今日成功率」再带失败筛：卡面读的是今日失败 N 次，
   落地页要同口径，不能在今日全部调用里让人自己翻（2026-10-24 层级审计）。 */
export const KPI_TARGETS: Record<string, KpiJump> = {
  todayCalls: { scene: 'execution-logs', timeRange: 'today' },
  todaySuccessRate: { scene: 'execution-logs', statusFilter: 'err', timeRange: 'today' },
  activeUsers: { scene: 'people' },
  todayCost: { scene: 'token-cost' },
};

/** 旧夹具/旧缓存可能没有 key：按展示名兜底，仍不退回数组下标 */
export const KPI_TARGET_BY_LABEL: Record<string, KpiJump> = {
  今日调用: KPI_TARGETS.todayCalls,
  今日成功率: KPI_TARGETS.todaySuccessRate,
  用户活跃: KPI_TARGETS.activeUsers,
  今日课堂活跃: KPI_TARGETS.activeUsers,
  今日预估成本: KPI_TARGETS.todayCost,
};

/** 与 TokenCost.trendCols 同规则：零值不画残影柱（0%），微值保底 6% 可见 */
export const barPct = (v: number, max: number) => (v > 0 ? `${Math.max(Math.round((v / max) * 100), 6)}%` : '0%');

/** 百分比取整（全站判例）：0<rate<1 显「<1%」，避免 3/685 被舍入成「0%」读成「一个也没完成」 */
export function vlPct(rate: number | null | undefined): string {
  const v = rate ?? 0;
  return v > 0 && v < 1 ? '<1%' : `${Math.round(v)}%`;
}

export function kpiJumpOf(k: KpiCard): KpiJump {
  return (k.key ? KPI_TARGETS[k.key] : undefined) ?? KPI_TARGET_BY_LABEL[k.label] ?? { scene: 'execution-logs' };
}

/**
 * 卡面副行（口径短语）：成功率在「今日没有调用」时值为「—」，副行若继续讲成功率怎么算，
 * 会被读成「监控坏了」。这种零分母的情况必须在卡面上直说（2026-11-01 外部评审三轮 P0）。
 */
export function kpiHint(k: KpiCard): string {
  const rate = k.key === 'todaySuccessRate' || k.label === '今日成功率';
  if (rate && (k.value === '—' || k.value === '-')) return '今日 00:00 至今还没有调用，成功率没有可算的样本';
  return k.hint;
}

/** 卡面点击去向（2026-11-11 可用性）：可点 KPI 的 title / 读屏名要说出「点了去哪」 */
export function kpiDestination(k: KpiCard): string {
  const scene = kpiJumpOf(k).scene;
  if (scene === 'execution-logs') return '点击前往执行日志';
  if (scene === 'people') return '点击前往用户账号';
  if (scene === 'token-cost') return '点击前往成本分析';
  return '';
}

export function kpiAria(k: KpiCard): string {
  const dest = kpiDestination(k);
  return `${k.label} ${k.value}${dest ? `，${dest}` : ''}`;
}

export function kpiTitle(k: KpiCard): string {
  const trend = k.trend ? `较昨日同时刻 ${k.trend.pct}` : '';
  /* foot 里的 baseNote（「较昨日同时刻」/「昨日同时刻无对照」）在有趋势数字时与 trend 重复，
     只在无趋势（无对照）时才由 foot 单独承载这条说明 */
  const foot = k.trend ? k.foot.replace(/(?:^| · )较昨日同时刻$/, '') : k.foot;
  /* 双语义（2026-10-24 层级审计）：本卡是「调用成功率」，健康中心是系统检查清单；
     两处都带健康字样，不点明会被当成同一指标。 */
  const scope = k.key === 'todaySuccessRate' || k.label === '今日成功率'
    ? '本卡按当日调用统计，与健康中心的系统检查清单不是同一指标'
    : '';
  return [k.hint, k.note, trend, foot, scope, kpiDestination(k)].filter(Boolean).join(' · ');
}

/* 最近事件（原型 feed：时间列 + 标题/描述两行；坏/警事件可点进日志） */
export const isTestAccount = (text: string) => {
  const email = String(text || '').replace(/^新用户注册：/, '');
  if (email.startsWith('virtual_') || email.endsWith('@test.local')) return true;
  return /^(audit_probe_|e2e_|ui_check|motion_review|qa_audit_)/.test(email);
};

/* Skill 标签三件套：agentId 形如 "skill:goal-conversation"（agent_call_logs 口径），
   而 Skill 详情二级页与四个只读端点都按注册表裸 id 取数。 */
export const skillIdOf = (agentId: string) => String(agentId || '').replace(/^(?:skill|agent):/, '');

/**
 * 调用量行点击：带 `skill:` 前缀或目录登记过才可点。
 */
export const isSkillCaller = (agentId: string) => String(agentId || '').startsWith('skill:') || isKnownSkillId(agentId);

/** 中文别名（目录 displayName）：只在它确实是别名（≠ id）时返回，供英文主行后括注。 */
export const skillAliasOf = (agentId: string): string => {
  const id = skillIdOf(agentId);
  const alias = skillDisplayName(agentId);
  return alias && alias !== id ? alias : '';
};

export const skillNameTitle = (agentId: string): string => {
  const id = skillIdOf(agentId);
  const alias = skillAliasOf(agentId);
  return alias ? `${id} · ${alias}` : id;
};

/** 事件/待办文本里的 Skill 标签：英文 id 为主，别名存在时以「id · 别名」括注（2026-10-25） */
export const skillLabelOf = (agentId: string): string => skillNameTitle(agentId);

export function feedDesc(f: BriefData['feed'][number]): string {
  if (f.agentId) return `Skill · ${skillLabelOf(f.agentId)}`;
  // 失败类别不再回填副行（2026-10-04 全站评审 P3）：标题括注「（调用方中止）」已把类别说了一次
  return '';
}

/** 事件副行是否还有增量：标题（如「执行失败：路径规划（…）」）已经写出 Skill 名时，
 *  副行「Skill · 路径规划」是逐字复读，不渲染；折叠成多条来源时（「a、b」）仍保留。 */
export function showFeedDesc(f: { text: string; desc: string }): boolean {
  if (!f.desc) return false;
  const source = f.desc.replace(/^Skill · /, '').trim();
  return !source || !f.text.includes(source);
}

/** 折叠后的 Skill 清单可长达十余个：卡面只留前 2 个 + 「等 N 个 Skill」，
 *  完整清单仍在行 title（feedTitle 用原 desc）里可读。 */
export function feedDescShown(f: { desc: string }): string {
  const prefix = 'Skill · ';
  if (!f.desc.startsWith(prefix)) return f.desc;
  const names = f.desc.slice(prefix.length).split('、').map((s) => s.trim()).filter(Boolean);
  if (names.length <= 2) return f.desc;
  return `${prefix}${names.slice(0, 2).join('、')} 等 ${names.length} 个 Skill`;
}

/** 悬浮看全文（评审 2026-10-10）：标题/副行截断后原文进 title */
export function feedTitle(f: { text: string; desc: string; tone: string }) {
  const full = f.desc ? `${f.text} ${f.desc}` : f.text;
  return full;
}

/** 失败率 = failed / calls；无调用不给率（—），不拿 0 冒充 */
export function skillFailRateNum(s: { calls: number; failed: number }): number {
  const calls = Number(s.calls) || 0;
  if (calls <= 0) return 0;
  return ((Number(s.failed) || 0) / calls) * 100;
}

export function skillFailRate(s: { calls: number; failed: number }): string {
  if (!Number(s.calls) || !Number(s.failed)) return '—';
  return formatPct(skillFailRateNum(s));
}

/** Top5 堆叠条：总长以榜首调用量为分母（下限 4% 保证末名可见），
    其中失败段占该行调用数的比例；剩余部分为成功蓝。 */
export function computeTopBarWidths(s: { calls: number; failed: number }, topMaxCalls: number) {
  const calls = Number(s.calls) || 0;
  const failed = Math.min(calls, Number(s.failed) || 0);
  const totalPct = calls > 0
    ? Math.max((calls / (topMaxCalls || 1)) * 100, 4)
    : 0;
  const failedPct = calls > 0 ? (failed / calls) * totalPct : 0;
  return { success: `${totalPct - failedPct}%`, failed: `${failedPct}%` };
}
