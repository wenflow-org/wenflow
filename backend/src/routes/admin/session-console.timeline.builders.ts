import { findMilestonesByPathId } from '../../services/admin/session-console.repo';
import { parsePathGenerationStatus } from '../../services/learning/learning.helpers';
import { logger } from '../../utils/logger';
import { listMaterials } from '../../services/materials/material-store';
import { parseJsonSafe, isRecord, goalMessages, type ConsoleMessage } from './session-console.builders.shared';

/** 里程碑/子任务 → 与虚拟 path-status 对齐的里程碑视图 */
export function buildMilestonesView(milestones: unknown[]): Array<Record<string, unknown>> {
  return milestones
    .map((value) => value as Record<string, unknown>)
    .slice()
    .sort((a, b) => ((a.stageNumber as number | undefined) || 0) - ((b.stageNumber as number | undefined) || 0))
    .map((m) => {
      const tasks = (Array.isArray(m.subtasks) ? m.subtasks : [])
        .map((value) => value as Record<string, unknown>)
        .slice()
        .sort((a, b) => ((a.order as number | undefined) || 0) - ((b.order as number | undefined) || 0))
        .map((t) => ({
          id: t.id,
          title: t.title || '未命名任务',
          status: t.status || 'todo',
          completed: t.status === 'completed',
          order: t.order || 0,
          completedAt: t.completedAt || null,
        }));
      return {
        stageNumber: m.stageNumber || 0,
        title: m.title || `里程碑 ${m.stageNumber || ''}`.trim(),
        description: m.description || null,
        estimatedHours: m.estimatedHours ?? null,
        status: m.status || 'locked',
        startedAt: m.startedAt || null,
        completedAt: m.completedAt || null,
        tasks,
      };
    });
}

export async function resolvePathView(path: unknown) {
  if (!path) return null;
  const pathRecord = path as Record<string, unknown>;
  const milestones = await findMilestonesByPathId(pathRecord.id as string);
  const totalTasks = milestones.reduce((sum, m) => sum + m.subtasks.length, 0);
  const completedTasks = milestones.reduce(
    (sum, m) => sum + m.subtasks.filter((t) => t.status === 'completed').length,
    0
  );
  return {
    id: pathRecord.id,
    title: pathRecord.title || pathRecord.name || null,
    description: pathRecord.description || null,
    difficulty: pathRecord.difficulty || null,
    estimatedHours: pathRecord.estimatedHours ?? null,
    /* 截止日（2026-10-28 数据审计）：库里 17 条路径带 deadline/deadlineText，
       此前端视图不带 → 座舱路径头与「无截止」路径无法区分 */
    deadline: pathRecord.deadline || null,
    deadlineText: pathRecord.deadlineText || null,
    status: pathRecord.status || null,
    /* 与虚拟会话 path-status 的 path.generationStatus 同口径：把 _generation 里 core/stageDesign
       的分步失败态带给座舱。否则 stageDesign 失败（path.status 仍为 active）在真实会话里
       既不打失败标记、也永远读不出失败（pathGenerationFailed 只看 pathStatus，而真实模式为 null）。 */
    generationStatus: parsePathGenerationStatus((pathRecord.aiPromptTemplate as string | null) ?? null),
    totalMilestones: pathRecord.totalMilestones || milestones.length || 0,
    completedMilestones: pathRecord.completedMilestones || 0,
    totalTasks,
    completedTasks,
    milestones: buildMilestonesView(milestones),
    createdAt: pathRecord.createdAt || null,
    /* 重排留痕（2026-12-05 教学建议归位）：路径被采纳建议后真正重排过才写 replanReason。
       前端要回答「那条建议后来怎么了」，光看学习者点没点「确认」不够——
       点了确认但重排没发生，和重排真的发生了，是两件事。 */
    replanReason: pathRecord.replanReason || null,
  };
}

/** learner_evidence 质量/评估摘要：按 evidenceType 聚合 + 置信度 + 最近时刻 */
export function buildEvaluationSummary(evidence: unknown[]) {
  if (!evidence.length) return null;
  const byType = new Map<string, { count: number; confidenceSum: number }>();
  for (const rawItem of evidence) {
    const item = rawItem as Record<string, unknown>;
    const type = (item.evidenceType as string) || 'evidence';
    const entry = byType.get(type) || { count: 0, confidenceSum: 0 };
    entry.count += 1;
    entry.confidenceSum += typeof item.confidence === 'number' ? item.confidence : 1;
    byType.set(type, entry);
  }
  const types = [...byType.entries()]
    .map(([type, { count, confidenceSum }]) => ({
      type,
      count,
      avgConfidence: count ? Number((confidenceSum / count).toFixed(3)) : null,
    }))
    .sort((a, b) => b.count - a.count);
  const latest = evidence[evidence.length - 1] as Record<string, unknown> | undefined;
  return {
    total: evidence.length,
    types,
    avgConfidence: evidence.length
      ? Number((evidence.reduce<number>((s, rawItem) => {
          const e = rawItem as Record<string, unknown>;
          return s + (typeof e.confidence === 'number' ? e.confidence : 1);
        }, 0) / evidence.length).toFixed(3))
      : null,
    latestAt: latest?.occurredAt || null,
  };
}

/** 时间线合成：goal 消息 / path 里程碑与任务 / teaching 消息 / evidence / wrapup，按时间升序 */
export interface TimelineEntry {
  time: string;
  kind: 'goal' | 'path' | 'teaching' | 'evidence';
  title: string;
  detail: string;
  /** 证据事件整包 payload（JSON 串）：detail 已人读化，原文放这里供「技术原文」折叠查看 */
  raw?: string;
}

/**
 * 证据事件 → 人读摘要（2026-10-18 用户走查「会话日志偏源码开发」）。
 * 此前 detail 是 payload JSON 的前 80 字符，主视觉位露出 `path:created · {"pathId":"lp_…`：
 * 既读不出发生了什么，也会停在半句（截断处的字符串不可解析）。这里按事件类型取关键字段；
 * 整包 payload 仍随 TimelineEntry.raw 下发，折叠在「原文」里供排查。
 */
function evidenceDetail(type: string, payload: unknown): string {
  const p = isRecord(payload) ? payload : {};
  switch (type) {
    case 'path:created': {
      const title = String(p.pathTitle || p.title || '').trim();
      return title ? `路径「${title}」` : '路径已创建';
    }
    case 'path:generated': {
      const parts: string[] = [];
      if (typeof p.taskCount === 'number') parts.push(`${p.taskCount} 个任务`);
      if (typeof p.milestoneCount === 'number') parts.push(`${p.milestoneCount} 个里程碑`);
      return parts.length ? `已生成 ${parts.join(' / ')}` : '路径生成完成';
    }
    case 'path:adjusted':
      return '路径已按学习进展调整';
    case 'path:completed':
      return '路径已完成';
    case 'goal:understanding:updated': {
      const understanding = isRecord(p.understanding) ? p.understanding : null;
      const goal = String(understanding?.surface_goal || p.surfaceGoal || '').trim();
      return goal ? `目标：${goal}` : '目标理解已更新';
    }
    case 'session:outcome': {
      // 学习结果：概念 + 状态（progress 是进度百分比，读作「进行到 85%」容易与掌握度混）
      const concept = String(p.conceptKey || p.concept || '').trim();
      const status = String(p.status || '').trim();
      const statusZh = status === 'mastered' ? '已掌握' : status === 'learning' ? '学习中' : status === 'pending' ? '未开始' : '';
      if (!concept) return statusZh;
      return statusZh ? `概念「${concept}」· ${statusZh}` : `概念「${concept}」`;
    }
    case 'checkpoint:attempt': {
      const title = String(p.title || '').trim();
      if (!title) return '已作答';
      return `题目：${title.length > 40 ? `${title.slice(0, 40)}…` : title}`;
    }
    case 'task:difficulty:adjustment': {
      const base = typeof p.baseline === 'number' ? p.baseline : null;
      const adjusted = typeof p.adjusted === 'number' ? p.adjusted : null;
      if (base === null || adjusted === null) return '';
      if (base === adjusted) return `难度保持 ${base}`;
      return `难度 ${base} → ${adjusted}`;
    }
    case 'session-knowledge-distilled': {
      const n = Array.isArray(p.conceptLedger) ? p.conceptLedger.length : 0;
      return n ? `${n} 个概念入账` : '';
    }
    case 'dialogue-concepts-extracted': {
      const confusions = Array.isArray(p.recurringConfusions) ? p.recurringConfusions.length : 0;
      const transfers = Array.isArray(p.transferSignals) ? p.transferSignals.length : 0;
      const parts: string[] = [];
      if (confusions) parts.push(`困惑 ${confusions}`);
      if (transfers) parts.push(`迁移信号 ${transfers}`);
      return parts.join(' · ');
    }
    default: {
      // 其余事件（lesson/task/review 等）：payload 常带标题；没有就不给 detail，不拿 JSON 顶位
      return String(p.title || p.name || '').trim();
    }
  }
}

function pushTimeline(list: TimelineEntry[], entry: TimelineEntry | null) {
  if (!entry) return;
  // 统一归一为 ISO 字符串：prisma Date 对象 String() 是本地时间文本，会破坏字典序
  const parsed = new Date(String(entry.time));
  if (Number.isNaN(parsed.getTime())) return;
  list.push({ ...entry, time: parsed.toISOString() });
}

export function buildTimeline(params: {
  goalConversation?: unknown;
  pathView?: unknown;
  teachingMessages?: ConsoleMessage[];
  evidence?: unknown[];
  wrapup?: unknown;
}): TimelineEntry[] {
  const timeline: TimelineEntry[] = [];
  const { goalConversation, pathView, evidence, wrapup } = params;
  const teachingMessagesList = params.teachingMessages;

  if (goalConversation) {
    for (const message of goalMessages(goalConversation as { messages: string | null; collectedData: string | null })) {
      pushTimeline(timeline, {
        time: message.time as string,
        kind: 'goal',
        title: message.role === 'assistant' ? 'Goal 顾问回复' : '学习者目标对话',
        detail: message.content.slice(0, 80),
      });
    }
  }

  if (pathView) {
    const pv = pathView as Record<string, unknown>;
    const milestones = pv.milestones as Array<Record<string, unknown>>;
    pushTimeline(timeline, {
      time: pv.createdAt as string,
      kind: 'path',
      title: '学习路径已生成',
      detail: String(pv.title || pv.id || ''),
    });
    for (const milestone of milestones) {
      pushTimeline(timeline, {
        time: milestone.startedAt as string,
        kind: 'path',
        title: `M${milestone.stageNumber} 里程碑开始`,
        detail: String(milestone.title || ''),
      });
      pushTimeline(timeline, {
        time: milestone.completedAt as string,
        kind: 'path',
        title: `M${milestone.stageNumber} 里程碑完成`,
        detail: String(milestone.title || ''),
      });
      for (const task of milestone.tasks as Array<Record<string, unknown>>) {
        if (task.completedAt) {
          pushTimeline(timeline, {
            time: task.completedAt as string,
            kind: 'path',
            title: '任务完成',
            detail: String(task.title || ''),
          });
        }
      }
    }
  }

  for (const message of teachingMessagesList || []) {
    pushTimeline(timeline, {
      time: message.time as string,
      kind: 'teaching',
      title: message.role === 'assistant' ? '教师回复' : '学习者消息',
      detail: message.content.slice(0, 80),
    });
  }

  for (const rawItem of evidence || []) {
    const item = rawItem as Record<string, unknown>;
    const type = String(item.evidenceType || 'evidence');
    const payload = parseJsonSafe<unknown>(item.payload as string | null | undefined, {});
    /* path:generated 的 payload 记录「生成那一刻」的首批规模（渐进式生成常见
       taskCount=3 / milestoneCount=1），路径随后会补齐到 3 个里程碑。
       证据主行直接读历史 payload 会与同屏「路径」卡片的当前规模打架（2026-11-30 用户走查）；
       这里改用当前 pathView 的规模，原始 payload 仍保留在「原文」里可追溯。 */
    let detail = evidenceDetail(type, payload);
    if (type === 'path:generated' && pathView) {
      const pv = pathView as Record<string, unknown>;
      const pathMilestones = (pv.milestones || []) as Array<Record<string, unknown>>;
      const totalTasks = pathMilestones.reduce(
        (n: number, m) => n + (Array.isArray(m.tasks) ? m.tasks.length : 0),
        0,
      );
      const totalMilestones = typeof pv.totalMilestones === 'number'
        ? pv.totalMilestones
        : pathMilestones.length;
      const parts: string[] = [];
      if (totalTasks) parts.push(`${totalTasks} 个任务`);
      if (totalMilestones) parts.push(`${totalMilestones} 个里程碑`);
      detail = parts.length ? `当前 ${parts.join(' / ')}` : detail;
    }
    const occurredAt = item.occurredAt as Date | null | undefined;
    pushTimeline(timeline, {
      time: occurredAt ? occurredAt.toISOString() : null,
      kind: 'evidence',
      title: type,
      detail,
      raw: JSON.stringify(payload),
    });
  }

  const wrapupRecord = wrapup as { generatedAt?: unknown } | null | undefined;
  if (wrapupRecord?.generatedAt) {
    pushTimeline(timeline, {
      time: wrapupRecord.generatedAt as string,
      kind: 'teaching',
      title: '会话总结已生成',
      detail: '',
    });
  }

  return timeline
    .filter((entry) => !!entry.time)
    .sort((a, b) => String(a.time).localeCompare(String(b.time)))
    .slice(-200);
}

/**
 * 路径生成快照里「这条路径真正引用过」的资料标识（materialId / 来源 URL / 标题）。
 *
 * 2026-12-06 数据复查（用户「学习者资料里混着跨路径的 MZ/T 218 与 wf-physics8.md」）：
 * 控制台原先把账号资料库整体投影出来，goal 阶段看到的份数与这条路径实际用到的资料无关。
 * 引用全集在 materialRefs.byStage / byTask（生成期逐字核对过），这里取出来做收窄。
 * 返回 null = 没有快照 / 旧快照不带 materialRefs（无从判断），调用方退回全量；
 * 返回空集合 = 路径生成过且明确没用任何资料，此时不该再列出账号里的其它文档。
 */
export function referencedMaterialKeys(path: unknown): Set<string> | null {
  const pathRecord = path as { aiPromptTemplate?: unknown } | null | undefined;
  const raw = pathRecord?.aiPromptTemplate;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const refs = isRecord(parsed) ? parsed.materialRefs : null;
  if (!isRecord(refs)) return null;
  const keys = new Set<string>();
  const collect = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const ref of list) {
      if (!isRecord(ref)) continue;
      if (ref.materialId) keys.add(`id:${ref.materialId as string}`);
      if (ref.sourceUrl) keys.add(`url:${ref.sourceUrl as string}`);
      if (ref.sourceTitle) keys.add(`title:${ref.sourceTitle as string}`);
    }
  };
  for (const list of Object.values((refs.byStage || {}) as Record<string, unknown>)) collect(list);
  for (const list of Object.values((refs.byTask || {}) as Record<string, unknown>)) collect(list);
  return keys;
}

/** 学习者资料投影（上传附件 + 联网采集）：列表级字段 + brief 摘要节点，正文不进载荷。
 *  brief 是资料理解的一次性结构化产物（Document Summary Index），goal 与 path 生成复用同一份。
 *  referenced：路径引用过的资料标识（见 referencedMaterialKeys）；null/缺省 = 不过滤。 */
export function materialSummaries(userId: string | null | undefined, referenced: Set<string> | null = null) {
  if (!userId) return [];
  try {
    const rows = listMaterials(userId).map((m) => {
      const brief = m.brief || null;
      return {
        id: m.id,
        name: m.name,
        origin: m.origin === 'web' ? ('web' as const) : ('upload' as const),
        charCount: m.charCount || 0,
        headingCount: m.structure?.headingCount || 0,
        anchorCount: Array.isArray(m.anchors) ? m.anchors.length : 0,
        warningCount: Array.isArray(m.warnings) ? m.warnings.length : 0,
        createdAt: m.createdAt || null,
        fetchedAt: m.fetchedAt || null,
        sourceUrl: m.sourceUrl || null,
        brief: brief
          ? {
              docType: brief.docType || null,
              subject: brief.subject || null,
              audience: brief.audience || null,
              overview: brief.overview || null,
              coreConcepts: Array.isArray(brief.coreConcepts) ? brief.coreConcepts : [],
              naturalDivisions: Array.isArray(brief.naturalDivisions) ? brief.naturalDivisions : [],
              tocCount: Array.isArray(brief.toc) ? brief.toc.length : 0,
            }
          : null,
      };
    });
    if (!referenced) return rows;
    return rows.filter((m) => {
      if (referenced.has(`id:${m.id}`)) return true;
      if (m.sourceUrl && referenced.has(`url:${m.sourceUrl}`)) return true;
      return referenced.has(`title:${m.name}`);
    });
  } catch (error) {
    logger.warn('[admin-session-console] 学习者资料读取失败，控制台按无资料渲染', { userId, error });
    return [];
  }
}

/**
 * 会话所属学习者（2026-10-18 用户走查「三处都没有跳学习者详情的按钮」）。
 * 路由层查询已 include users(id/name/email)，这里只做投影；缺用户时给 null，
 * 绝不拿会话 id 冒充学习者 id（前端据此决定是否渲染入口）。
 */
export function learnerBlock(row: unknown) {
  const rowRecord = (row && typeof row === 'object' ? row : {}) as Record<string, unknown>;
  const rawUser = rowRecord.users;
  const user = (rawUser && typeof rawUser === 'object' ? rawUser : null) as {
    id?: unknown;
    name?: unknown;
    email?: unknown;
  } | null;
  const id = String(rowRecord.userId || user?.id || '');
  if (!id) return null;
  return {
    id,
    name: user?.name || null,
    email: user?.email || null,
  };
}
