import { resolvePathDisplayTitle } from '../learningPathCardModel';
import { pickCurrentTask } from '@/composables/useCurrentTask';

type LooseRecord = Record<string, unknown>;

interface RawTask {
  id?: string;
  title?: string;
  status?: string;
}

interface RawWeek {
  title?: string;
  goal?: string;
  subtasks?: RawTask[];
  tasks?: RawTask[];
}

interface RawLifecycle {
  phase?: string;
  status?: string;
  canStartLearning?: boolean;
  retryType?: string | null;
  errorMessage?: string;
  learningProgress?: { percent?: number };
}

interface RawGuidanceSummary {
  path?: { pathId?: string; recommendedAction?: string };
  global?: { stateLevel?: string; hasWarnings?: boolean; warningLevel?: string };
}

interface RawGuidanceCopy {
  warningCopy?: string;
  paceHint?: string;
}

interface RawAchievement {
  unlocked?: boolean;
  name?: string;
  icon?: string;
  description?: string;
  progress?: { current?: number; total?: number; percentage?: number };
}

export interface StageView {
  title: string;
  status: 'done' | 'current' | 'todo' | 'blocked';
  note: string;
  taskCount: number;
}

export interface PathView {
  id: string;
  title: string;
  sub: string;
  percent: number;
  hours?: number;
  stages: StageView[];
  completed: boolean;
  failed: boolean;
  generating: boolean;
  retryType: string | null;
  errorText: string;
}

export interface SkillAction {
  label: string;
  to: string;
  primary: boolean;
}

export const NETWORK_FALLBACK = '暂时无法连接服务，请稍后重试。';
export const DISMISSED_ADVISORIES_KEY = 'learning_state_dismissed_advisories';

export const ACTION_LABEL_BY_TO: Record<string, string> = {
  'continue-learning': '继续学习',
  'learning-state': '查看学习状态',
  achievements: '查看成就',
  'create-goal': '规划新目标',
  'path-detail': '查看路径',
};

export const BENIGN_PACE_HINTS = new Set([
  '当前节奏稳定，继续保持。',
  '当前节奏正常，可以继续推进。',
]);

/** 正面状态文案（上游把「状态极佳」也塞进了 warning 通道）：不当告警上屏 */
export const POSITIVE_STATE_RE = /学习状态(极佳|充沛|良好|平稳|不错)|状态(极佳|很好|不错)|精力充沛/;

export function toPathView(p: LooseRecord): PathView {
  const lc = p.generationLifecycle as RawLifecycle | undefined;
  const failed = !!lc && lc.phase !== 'ready' && lc.canStartLearning !== true
    && (lc.status === 'failed' || lc.status === 'stale');
  const generating = !!lc && lc.phase !== 'ready' && !failed && lc.canStartLearning !== true;
  const weeks = ((p.milestones || p.weeks || []) as RawWeek[]);
  let total = 0;
  let done = 0;
  const stages: StageView[] = weeks.map((w, i) => {
    const tasks = w.subtasks || w.tasks || [];
    const doneCount = tasks.filter((t) => t.status === 'completed').length;
    total += tasks.length;
    done += doneCount;
    return {
      title: w.title || `阶段 ${i + 1}`,
      status: tasks.length && doneCount === tasks.length ? 'done' : 'todo',
      note: tasks.length ? `${doneCount}/${tasks.length} 任务` : (w.goal || ''),
      taskCount: tasks.length,
    };
  });
  const firstOpen = stages.findIndex((s) => s.status !== 'done');
  stages.forEach((s, i) => {
    if (s.status !== 'done') s.status = i === firstOpen ? (failed ? 'blocked' : 'current') : 'todo';
  });
  const title = (generating || failed)
    ? resolvePathDisplayTitle(p, failed ? 'failed' : 'generating')
    : (String(p.title || p.name || '') || '未命名路径');
  const completed = p.status === 'completed';
  const progress = (p.learningProgress ?? lc?.learningProgress) as { percent?: number } | undefined;
  const progressPercent = typeof progress?.percent === 'number'
    ? Math.round(progress.percent)
    : (total ? Math.round((done / total) * 100) : 0);
  const percent = completed ? 100 : Math.max(0, Math.min(99, progressPercent));
  return {
    id: String(p.id ?? ''),
    title,
    sub: p.deadlineText ? `目标 ${String(p.deadlineText)}` : String(p.subject || ''),
    percent,
    hours: typeof p.estimatedHours === 'number' ? p.estimatedHours : undefined,
    stages,
    completed,
    failed,
    generating,
    retryType: lc?.retryType ?? null,
    errorText: lc?.errorMessage || '',
  };
}

export function pickPrimaryPath(
  paths: LooseRecord[],
  guidance: LooseRecord | null,
): PathView | null {
  if (!paths.length) return null;
  const summary = guidance?.summary as RawGuidanceSummary | undefined;
  const guidedId = String(summary?.path?.pathId || '');
  const guided = guidedId ? paths.find((x) => x.id === guidedId) : undefined;
  const candidates = paths.filter((x) => {
    const lc = x.generationLifecycle as RawLifecycle | undefined;
    return x.status !== 'completed' && (lc?.canStartLearning === true || lc?.phase === 'ready');
  });
  const mostRecent = [...candidates].sort((a, b) => {
    const ta = Date.parse(String(a.updatedAt || ''));
    const tb = Date.parse(String(b.updatedAt || ''));
    return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
  })[0];
  const p = guided ?? mostRecent ?? paths[0];
  return toPathView(p);
}

export function buildPathRail(paths: LooseRecord[], primaryPathId?: string) {
  if (paths.length < 2) return [];
  return paths
    .map((raw) => ({ raw, view: toPathView(raw) }))
    .filter(({ view }) => !view.completed && !view.failed)
    .map(({ raw, view }) => {
      const weeks = (raw.milestones || raw.weeks || []) as RawWeek[];
      const tasks: RawTask[] = weeks.flatMap((w) => w.subtasks || w.tasks || []);
      const task = pickCurrentTask(tasks);
      return {
        id: view.id,
        title: view.title,
        percent: view.percent,
        taskTitle: task?.title || '',
        to: task?.id
          ? `/learn/${task.id}?pathId=${encodeURIComponent(view.id)}`
          : `/learning-path/${view.id}`,
        current: view.id === primaryPathId,
      };
    })
    .sort((a, b) => Number(b.current) - Number(a.current));
}

export function buildSkillActions(input: {
  list: unknown;
  todayTask: { id?: string } | null;
  todayTaskStatus: string | null;
  primaryPath: PathView | null;
  allPathDone: boolean;
}): SkillAction[] {
  const { list, todayTask, todayTaskStatus, primaryPath, allPathDone } = input;
  if (!Array.isArray(list) || !list.length) return [];
  const resolve = (to?: string): string => {
    switch (to) {
      case 'continue-learning':
        if (todayTask?.id) {
          return primaryPath ? `/learn/${todayTask.id}?pathId=${primaryPath.id}` : `/learn/${todayTask.id}`;
        }
        return primaryPath ? `/learning-path/${primaryPath.id}` : '/learning-paths';
      case 'learning-state':
        return '/learning-state';
      case 'achievements':
        return '/user/achievements';
      case 'create-goal':
        return '/goal-conversation';
      case 'path-detail':
        return primaryPath ? `/learning-path/${primaryPath.id}` : '/learning-paths';
      default:
        return '/learning-paths';
    }
  };
  return list.slice(0, 1).map((raw) => {
    const item = (raw && typeof raw === 'object' ? raw : {}) as { to?: string; action?: string; title?: string };
    const to = typeof item.to === 'string' ? item.to : '';
    if (!todayTask && to === 'continue-learning') {
      return {
        label: allPathDone ? '查看学习记录' : (primaryPath ? '查看路径详情' : '查看全部路径'),
        to: allPathDone ? '/user/learning-history' : resolve('path-detail'),
        primary: true,
      };
    }
    if (to === 'continue-learning') {
      return {
        label: todayTaskStatus === 'in_progress' ? '继续学习' : '开始学习',
        to: resolve(to),
        primary: true,
      };
    }
    return {
      label: item.action || item.title || ACTION_LABEL_BY_TO[to] || '去学习',
      to: resolve(to),
      primary: true,
    };
  });
}

export function computeActionDesc(
  todayTask: { desc?: string; title?: string } | null,
  tipVisible: boolean,
): string {
  const desc = todayTask?.desc?.trim();
  if (!desc || desc === todayTask?.title) return '';
  const firstSentence = desc.split(/(?<=[。！？!?])/)[0] || desc;
  if (tipVisible) return firstSentence.split(/[，；]/)[0];
  return firstSentence;
}

export function computeActionReason(
  todayTask: { status?: string } | null,
  guidanceSummary: LooseRecord | null,
): string {
  if (!todayTask) return '';
  const summary = guidanceSummary as RawGuidanceSummary | null;
  const rec = summary?.path?.recommendedAction;
  if (rec === 'review-prerequisites') return '前面的任务发现有前置缺口，这个任务先补基础再推进';
  if (rec === 'slow-down') return '最近节奏偏紧，今天先稳住这一个任务';
  if (todayTask.status === 'in_progress') return '接着上次的进度继续';
  return '';
}

export function computeTipTone(
  pageState: 'active' | 'attention' | 'generating' | 'empty',
  stats: LooseRecord | null,
  guidanceSummary: LooseRecord | null,
): 'attention' | 'normal' | 'recover' | 'warn' {
  if (pageState === 'attention') return 'attention';
  if (pageState === 'generating') return 'normal';
  const sugLevel = (stats?.suggestion as { level?: unknown } | null | undefined)?.level;
  if (sugLevel === 'critical') return 'recover';
  if (sugLevel === 'warning') return 'warn';
  if (sugLevel === 'optimal' || sugLevel === 'normal') return 'normal';
  const summary = guidanceSummary as RawGuidanceSummary | null;
  const level = summary?.global?.stateLevel;
  if (level === 'recover') return 'recover';
  if (summary?.global?.hasWarnings || summary?.global?.warningLevel === 'critical') return 'warn';
  return 'normal';
}

export function resolveBaseTipText(
  pageState: 'active' | 'attention' | 'generating' | 'empty',
  tipTone: 'attention' | 'normal' | 'recover' | 'warn',
  stats: LooseRecord | null,
  guidanceCopy: LooseRecord | null,
): string {
  if (pageState === 'empty' || pageState === 'generating' || pageState === 'attention') return '';
  const copy = guidanceCopy as RawGuidanceCopy | null;
  const warning = copy?.warningCopy;
  let text = '';
  if (warning && warning !== '当前没有明显风险。') {
    text = warning;
  } else {
    const sug = stats?.suggestion as { message?: unknown; action?: unknown; level?: unknown } | null | undefined;
    if (sug?.message) {
      const action = typeof sug.action === 'string' ? sug.action.trim() : '';
      text = sug.level === 'normal' && action ? action : String(sug.message);
    } else if (!(typeof copy?.warningCopy === 'string' && !copy.warningCopy.trim() && tipTone === 'normal')) {
      if (copy?.paceHint && !BENIGN_PACE_HINTS.has(copy.paceHint)) text = copy.paceHint;
    }
  }
  if (!text || tipTone === 'normal' || POSITIVE_STATE_RE.test(text)) return '';
  return text;
}

export function computeStateTag(
  tipVisible: boolean,
  stats: LooseRecord | null,
  guidanceSummary: LooseRecord | null,
): { label: string } | null {
  if (tipVisible) return null;
  const state = stats?.state as { ktl?: unknown } | null | undefined;
  if (!state || typeof state.ktl !== 'number' || state.ktl <= 0) return null;
  const sugLevel = (stats?.suggestion as { level?: unknown } | null | undefined)?.level;
  if (sugLevel === 'optimal') return { label: '精力充沛' };
  if (sugLevel === 'normal') return { label: '平稳' };
  const summary = guidanceSummary as RawGuidanceSummary | null;
  const level = summary?.global?.stateLevel;
  if (level === 'strong') return { label: '精力充沛' };
  if (level === 'balanced') return { label: '平稳' };
  return null;
}

export function computePathBadge(primaryPath: PathView | null) {
  if (!primaryPath) return { text: '', cls: '' };
  if (primaryPath.failed) return { text: '需要处理', cls: 'badge--red' };
  if (primaryPath.generating) return { text: '生成中', cls: 'badge--cyan' };
  if (primaryPath.completed) return { text: '已完成', cls: 'badge--green' };
  return { text: '进行中', cls: 'badge--blue' };
}

export function computeNearestAchievement(achievements: RawAchievement[]) {
  const locked = achievements.filter((a) => !a.unlocked && a.progress);
  if (!locked.length) return null;
  const nearest = locked.sort((a, b) => (b.progress?.percentage ?? 0) - (a.progress?.percentage ?? 0))[0];
  const fmt = (n: number) => (Number.isInteger(n) ? String(n) : (Math.round(n * 10) / 10).toString());
  const prog = `${fmt(nearest.progress?.current ?? 0)}/${fmt(nearest.progress?.total ?? 1)}`;
  return {
    iconUrl: typeof nearest.icon === 'string' && nearest.icon.startsWith('http') ? nearest.icon : '',
    name: nearest.name ?? '',
    achieved: (nearest.progress?.current ?? 0) >= (nearest.progress?.total ?? 1),
    goal: nearest.description || '',
    progress: `进度 ${prog}`,
  };
}

export function computeStreakNote(input: {
  weekFailed: boolean;
  streakDays: number;
  todayMinutes: number;
  pageState: 'active' | 'attention' | 'generating' | 'empty';
  primaryPathPercent: number;
  pathRailLength: number;
}): string {
  if (input.weekFailed) return '';
  if (input.streakDays > 0) return input.todayMinutes > 0 ? '连续学习已保持' : '今日尚未记录 · 学习后即可延续连续学习';
  if (input.pageState === 'empty') return '';
  if (input.pageState === 'generating') return '路径还在生成，生成完成后才能开始第一个任务';
  if (input.pageState === 'attention') return '路径尚未就绪，处理完成后才能开始第一个任务';
  if (input.primaryPathPercent > 0 || input.pathRailLength > 1) {
    return '最近暂未继续学习，接着上次进度推进即可';
  }
  return '还没开始学习，随时可以从第一个任务切入';
}

export function heatLevel(m: number): 0 | 1 | 2 | 3 {
  if (m <= 0) return 0;
  if (m < 30) return 1;
  if (m <= 60) return 2;
  return 3;
}

export function fmtDuration(minutes: number) {
  if (minutes < 60) return `${minutes} 分钟`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} 小时 ${m} 分` : `${h} 小时`;
}

export function minutesParts(minutes: number): { value: string; unit: string } {
  return minutes >= 120
    ? { value: (minutes / 60).toFixed(1), unit: '小时' }
    : { value: String(minutes), unit: '分钟' };
}
