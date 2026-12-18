// V2NotifCenter AI 任务记录流：日志 → Feed 事件与课堂回合合并（从 SFC 抽出，控制单文件体积）。
import { timeAgo } from '@/views/admin/live';
import { agentLabelOf } from './agent-labels';

export interface AgentLog {
  id: string; agentId: string; success: boolean; durationMs?: number;
  calledAt: string; errorCode?: string | null; metadata?: string | null;
}

export interface FeedEvent {
  key: string; label: string; subject?: string;
  time: string; tone: 'ok' | 'err' | 'muted'; rawTime: number;
  /** 有明确业务对象时给站内深链（路径/任务/目标对话）；没有就保持纯信息行，不做假可点 */
  link?: string;
  /** 路径行按 pathId 回填主题名（metadata 本身不带 subject） */
  pathId?: string;
  /** 合并后的课堂互动次数（仅同一任务的 teaching-turn 合并行） */
  count?: number;
  /** 课堂回合归并键（内部用，不渲染） */
  turnGroupKey?: string;
}

export function unwrapLogs(payload: unknown): AgentLog[] {
  const body = payload as { data?: { logs?: AgentLog[] } } | null;
  return Array.isArray(body?.data?.logs) ? body!.data!.logs! : [];
}

/**
 * 同一学习任务的多次课堂回合（skill:teaching-turn）只显示一条：
 * 学员一节课会产生 8–10 条同名调用，逐条上屏只是一个没有信息价值的重复列表。
 * 按 metadata.taskId 归并（缺省退到 sessionId / conversationId）；失败回合并入会让
 * 「未完成」被藏起来，因此失败行仍逐条保留。
 */
function mergeTeachingTurns(events: FeedEvent[]): FeedEvent[] {
  const groups = new Map<string, FeedEvent[]>();
  for (const ev of events) {
    if (!ev.turnGroupKey) continue;
    const list = groups.get(ev.turnGroupKey);
    if (list) list.push(ev);
    else groups.set(ev.turnGroupKey, [ev]);
  }
  const out: FeedEvent[] = [];
  const emitted = new Set<string>();
  for (const ev of events) {
    const key = ev.turnGroupKey;
    if (!key) { out.push(ev); continue; }
    if (emitted.has(key)) continue;
    emitted.add(key);
    const list = groups.get(key)!;
    if (list.length <= 1) { out.push(ev); continue; }
    const latest = list.reduce((a, b) => (b.rawTime >= a.rawTime ? b : a));
    out.push({ ...latest, key: `turn:${key}`, count: list.length });
  }
  return out;
}

export function toFeed(logs: AgentLog[], dismissed: ReadonlySet<string>): FeedEvent[] {
  const events: FeedEvent[] = logs.map((log) => {
    const meta = (() => {
      try { return log.metadata ? JSON.parse(log.metadata) : {}; }
      catch { return {}; }
    })() as Record<string, unknown>;
    const label = agentLabelOf(log.agentId, (log as unknown as { phase?: string | null }).phase);
    const subject = (meta.subject || meta.taskTitle || meta.title) as string | undefined;
    /* 目标对象只从元数据里取（pathId 由 path-agent 行写入、taskId 由课堂/任务行写入、
       conversationId 由目标澄清行写入）；取不到就不造链接。 */
    const pathId = String(meta.pathId || '').trim();
    const taskId = String(meta.taskId || '').trim();
    const conversationId = String(meta.conversationId || meta.sessionId || '').trim();
    const link = pathId
      ? `/learning-path/${encodeURIComponent(pathId)}`
      : taskId
        ? `/learn/${encodeURIComponent(taskId)}`
        : log.agentId === 'skill:goal-conversation' && conversationId
          ? `/goal-conversation/${encodeURIComponent(conversationId)}`
          : '';
    const turnGroupKey = log.agentId === 'skill:teaching-turn' && log.success
      ? String(meta.taskId || meta.sessionId || meta.conversationId || '').trim()
      : '';
    return {
      key: log.id || `${log.calledAt}-${log.agentId}`,
      label,
      ...(subject ? { subject } : {}),
      ...(pathId ? { pathId } : {}),
      time: timeAgo(log.calledAt),
      tone: log.success ? 'ok' : 'err',
      rawTime: new Date(log.calledAt).getTime() || 0,
      ...(link ? { link } : {}),
      ...(turnGroupKey ? { turnGroupKey } : {}),
    };
  });
  return mergeTeachingTurns(events).filter((ev) => !dismissed.has(ev.key));
}
