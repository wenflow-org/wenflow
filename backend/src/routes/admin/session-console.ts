// 真实会话控制台同构映射端点（遗留项 1：SessionCockpit 适配真实教学会话）
// GET /api/admin/session-console/:sessionId
// - 只读；按真实 sessionId 解析 teaching_sessions 或 goal_conversations
// - 响应对齐虚拟会话 stageResults/runtime/stageStatus/bindings 契约，前端双模式共用渲染
// - 无 stageResults 字段（blackbox/simulationConfig/评审）给 null → 前端优雅降级隐藏
import { Router } from 'express';
import prisma from '../../config/database';
import {
  findLearningPathById,
  findMilestonesByPathId,
  findLatestGoalConversationByPathId,
  findSessionEvidence,
  findSessionLoadMetric,
  findSubtaskById,
  findTeachingSessionsByPathId,
  findPathEvidence,
  findTeachingSessionWithUser,
  findGoalConversationWithUser,
} from '../../services/admin/session-console.repo';
import { logger } from '../../utils/logger';
import { hydrateTeachingSessionMessages } from '../../services/ai-teaching/teaching-session-message-store';
import { listMaterials, readMaterial } from '../../services/materials/material-store';

const router = Router();

const TERMINAL_TEACHING_STATUSES = new Set(['completed', 'failed', 'timeout', 'superseded', 'discarded', 'finalization_failed']);

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

interface ConsoleMessage {
  role: 'user' | 'assistant';
  content: string;
  time: string | null;
  /** 课堂视觉产物（2026-11-24）：此前控制台只回传文字，运营在座舱里看不到老师当时摆的图。
   *  侧表消息原本就有 figures/diagrams；这里只在存在时透传，旧会话/纯文字消息形状不变。 */
  figures?: unknown[];
  diagrams?: unknown[];
}

function normalizeRole(role: string | null | undefined): 'user' | 'assistant' {
  const value = String(role || '').toLowerCase();
  return value === 'assistant' || value === 'ai' || value === 'teacher' ? 'assistant' : 'user';
}

/** teaching_sessions.messages → {role,content,time}（只保留最近 limit 条）
 *
 *  两种形态都要吃（2026-10-11 走查）：本文件两个 builder 都先调 hydrateTeachingSessionMessages，
 *  侧表有行时 messages 已被覆写成**解析好的数组**，旧会话仍是 JSON 字符串。
 *  只按字符串解析时 `JSON.parse(数组)` 抛错并被兜底吞成 []，于是侧表权威的会话课堂消息恒为 0 条：
 *  监控页「Learn 课堂」恒显示「该课堂暂未记录可展示消息」、回合记录只剩 Goal 半边、时间线缺课堂条目。
 *  全库 827/827 会话都有侧表行（10788 条消息），即修复前这条读法对**所有**有消息的会话都是假的。 */
function teachingMessages(raw: unknown, limit = 60): ConsoleMessage[] {
  const messages = Array.isArray(raw)
    ? (raw as any[])
    : parseJsonSafe<any[]>(raw as string | null | undefined, []);
  return messages
    .filter((m: any) => typeof m?.content === 'string' && m.content.trim())
    .slice(-limit)
    .map((m: any) => ({
      role: normalizeRole(m.role),
      content: String(m.content).trim(),
      time: typeof m.timestamp === 'string' ? m.timestamp : null,
      ...(Array.isArray(m.figures) && m.figures.length ? { figures: m.figures } : {}),
      ...(Array.isArray(m.diagrams) && m.diagrams.length ? { diagrams: m.diagrams } : {}),
    }));
}

/** goal_conversations.collectedData.messages → {role,content,time}（role 含 ai，归一为 assistant） */
function goalMessages(conversation: { messages: string | null; collectedData: string | null }): ConsoleMessage[] {
  const data = parseJsonSafe<any>(conversation.collectedData, {});
  const fromCollected = Array.isArray(data.messages) ? data.messages : [];
  const fromColumn = parseJsonSafe<any[]>(conversation.messages, []);
  const messages = fromCollected.length ? fromCollected : fromColumn;
  return messages
    .filter((m: any) => typeof m?.content === 'string' && m.content.trim())
    .map((m: any) => ({
      role: normalizeRole(m.role),
      content: String(m.content).trim(),
      time: typeof m.time === 'string' ? m.time : null,
    }));
}

function goalStageReady(stage: string | null | undefined, status: string | null | undefined): boolean {
  const s = String(stage || '').toLowerCase();
  return ['ready', 'completed'].includes(s)
    || String(status || '').toLowerCase() === 'completed';
}

function goalConfidence(conversation: { collectedData: string | null }): number | null {
  const data = parseJsonSafe<any>(conversation.collectedData, {});
  const value = typeof data.confidence === 'number' ? data.confidence : null;
  return value !== null && Number.isFinite(value) ? value : null;
}

/**
 * goal_conversations.collectedData.understanding → 运营可读摘要（2026-10-28 数据审计）。
 * R8 时间模型（time_dimensions）、R5 材料需求（needsMaterial）、成功标准与约束此前
 * 只存在于「查看原始数据」的整包 JSON 里，管理端没有结构化落点。此处只做视图裁剪
 * （不猜测、不补默认值）；understanding 缺失或全部字段为空时返回 null，前端不渲染。
 */
function goalUnderstandingView(conversation: { collectedData: string | null }) {
  const data = parseJsonSafe<any>(conversation.collectedData, {});
  const u = data?.understanding;
  if (!u || typeof u !== 'object') return null;

  const td = u.time_dimensions && typeof u.time_dimensions === 'object' ? u.time_dimensions : null;
  const timeDimensions = td
    ? {
        timeModelVersion: typeof td.timeModelVersion === 'number' ? td.timeModelVersion : null,
        objectiveScopeHours: typeof td.objectiveScopeHours === 'number' ? td.objectiveScopeHours : null,
        sessionsLengthMin: typeof td.sessionsLengthMin === 'number' ? td.sessionsLengthMin : null,
        deadlineDate: typeof td.deadlineDate === 'string' ? td.deadlineDate : null,
        scopeAnchor: typeof td.scopeAnchor === 'string' ? td.scopeAnchor : null,
      }
    : null;

  const nm = u.needsMaterial && typeof u.needsMaterial === 'object' ? u.needsMaterial : null;
  const needsMaterial = nm
    ? {
        kind: typeof nm.kind === 'string' ? nm.kind : null,
        title: typeof nm.title === 'string' ? nm.title : null,
        why: typeof nm.why === 'string' ? nm.why : null,
        queries: Array.isArray(nm.queries) ? nm.queries.map(String).filter(Boolean) : [],
        origin: typeof nm.origin === 'string' ? nm.origin : null,
      }
    : null;

  const sc = u.success_criteria && typeof u.success_criteria === 'object' ? u.success_criteria : null;
  const successCriteria = sc
    ? {
        observableResult:
          typeof sc.observable_result === 'string' ? sc.observable_result
            : (typeof sc.observableResult === 'string' ? sc.observableResult : null),
        acceptanceCheck:
          typeof sc.acceptance_check === 'string' ? sc.acceptance_check
            : (typeof sc.acceptanceCheck === 'string' ? sc.acceptanceCheck : null),
      }
    : null;

  const constraints = Array.isArray(u.constraints_and_boundaries)
    ? u.constraints_and_boundaries.map(String).filter(Boolean)
    : [];

  const ar = u.available_resources && typeof u.available_resources === 'object' ? u.available_resources : null;
  const availableResources = ar
    ? {
        timeBudget: typeof ar.time_budget === 'string' ? ar.time_budget : null,
        timeHorizon: typeof ar.time_horizon === 'string' ? ar.time_horizon : null,
      }
    : null;

  const hasAny = timeDimensions
    || needsMaterial
    || successCriteria
    || constraints.length > 0
    || availableResources?.timeBudget
    || availableResources?.timeHorizon;
  if (!hasAny) return null;
  return { timeDimensions, needsMaterial, successCriteria, constraints, availableResources };
}

function knowledgePointStates(raw: string | null | undefined): Array<Record<string, unknown>> {
  const list = parseJsonSafe<any[]>(raw, []);
  return list.map((item: any) => ({
    name: item?.name || null,
    status: item?.status || 'unknown',
    progress: typeof item?.progress === 'number' ? item.progress : null,
  }));
}

/** 会话评估 → 控制台视图（2026-11-24）：运营需要看到 LLM 档位、证据与置信度，而不只是最终负荷行。 */
function evaluationView(raw: any) {
  if (!raw || typeof raw !== 'object') return null;
  const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
  return {
    sessionLss: num(raw.sessionLss),
    sessionKtl: num(raw.sessionKtl),
    sessionLf: num(raw.sessionLf),
    confidence: num(raw.confidence),
    reasoning: typeof raw.reasoning === 'string' ? raw.reasoning : null,
    tiers: raw.metricTiers && typeof raw.metricTiers === 'object' ? raw.metricTiers : null,
    evidence: raw.metricEvidence && typeof raw.metricEvidence === 'object' ? raw.metricEvidence : null,
    metricMetadata: raw.metricMetadata && typeof raw.metricMetadata === 'object' ? raw.metricMetadata : null,
  };
}

/** 结课时生效的控制态快照（2026-11-24）：paceMode 等此前只在 learner 当前页可见，历史会话看不到。 */
function controlStateView(raw: any) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    paceMode: raw.paceMode ?? null,
    challengeLevelCap: raw.challengeLevelCap ?? null,
    conceptLoad: raw.conceptLoad ?? null,
    reviewPriority: raw.reviewPriority ?? null,
    checkpointNeed: raw.checkpointNeed ?? null,
    shouldAvoidNewConcepts: raw.shouldAvoidNewConcepts === true,
    shouldPreferConsolidation: raw.shouldPreferConsolidation === true,
    controlFlags: raw.controlFlags && typeof raw.controlFlags === 'object' ? raw.controlFlags : null,
  };
}

/** 影子评估（LLM vs 确定性聚合）→ 控制台视图；含硬事件腿，便于运营观察 |Δ|。 */
function shadowEvaluationView(raw: any) {
  if (!raw || typeof raw !== 'object') return null;
  const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
  const det = raw.deterministic && typeof raw.deterministic === 'object' ? raw.deterministic : null;
  const llm = raw.llm && typeof raw.llm === 'object' ? raw.llm : null;
  if (!det) return null;
  return {
    formulaVersion: raw.formulaVersion ?? null,
    recordedAt: raw.recordedAt ?? null,
    deterministic: {
      lss: num(det.lss),
      ktl: num(det.ktl),
      lf: num(det.lf),
      confidence: num(det.confidence),
      basis: det.basis ?? null,
      turnCount: num(det.turnCount),
      coverage: det.coverage ?? null,
      hardSignals: det.hardSignals ?? null,
    },
    llm: llm ? {
      lss: num(llm.lss),
      ktl: num(llm.ktl),
      lf: num(llm.lf),
      confidence: num(llm.confidence),
      tiers: llm.tiers ?? null,
    } : null,
    delta: raw.delta && typeof raw.delta === 'object' ? raw.delta : null,
  };
}

function wrapupView(raw: string | null | undefined) {
  const wrapup = parseJsonSafe<any>(raw, null);
  if (!wrapup || typeof wrapup !== 'object') return null;
  return {
    status: wrapup.status || null,
    summary: wrapup.summary || null,
    sources: wrapup.sources || null,
    generatedAt: wrapup.generatedAt || null,
    /* 2026-11-24：分数管线与控制态对运营可见——此前 wrapupView 只留 summary/sources，
       evaluation / stateUpdate / shadowDeterministic / controlStateSnapshot 全被裁掉，
       运营只能看到负荷行，看不到"这节课判了什么档、池化后落了什么状态、控制面切到了哪"。 */
    evaluation: evaluationView(wrapup.evaluation),
    stateUpdate: wrapup.stateUpdate && typeof wrapup.stateUpdate === 'object'
      ? {
          lss: typeof wrapup.stateUpdate.lss === 'number' ? wrapup.stateUpdate.lss : null,
          ktl: typeof wrapup.stateUpdate.ktl === 'number' ? wrapup.stateUpdate.ktl : null,
          lf: typeof wrapup.stateUpdate.lf === 'number' ? wrapup.stateUpdate.lf : null,
          lsb: typeof wrapup.stateUpdate.lsb === 'number' ? wrapup.stateUpdate.lsb : null,
          timestamp: wrapup.stateUpdate.timestamp ?? null,
        }
      : null,
    controlState: controlStateView(wrapup.controlStateSnapshot),
    shadowDeterministic: shadowEvaluationView(wrapup.shadowDeterministic),
    /* 延伸课观测（#124）：延伸段轮数/负荷/学到的概念只存在 wrapup 里，
       此前被视图裁剪掉，座舱「延伸学观测」条对真实会话永远不可达。 */
    extensionObservability: wrapup.extensionObservability || null,
  };
}

/** teachingState.checkpointHistory → 控制台视图。检查点是结构化通道（pendingCheckpoint →
 *  checkpointAnswer），题目**不进聊天逐字稿**——不单独带出来，运营就只能看到老师喊「接下来出检查题」
 *  却永远看不到那道题（2026-10-13 走查 lesson 13）。同一题多次作答各留一条，按提交时间序。
 *  2026-11-11：题干之外补 options 与学员选择——复核时只看到「我的答案：A」却看不到 A/B/C/D
 *  分别写什么，判分是否合理无从对照。答案键（correctOptionIds / expectedKeywords）仍不下发：
 *  这里只透出选项文本与学员所选，与 stripCheckpointAnswerKeys 的既有口径一致。 */
function checkpointHistoryView(raw: string | null | undefined) {
  const state = parseJsonSafe<any>(raw, null);
  const hist = state && Array.isArray(state.checkpointHistory) ? state.checkpointHistory : [];
  return hist
    .filter((cp: any) => cp && typeof cp === 'object')
    .map((cp: any) => {
      const options = (Array.isArray(cp.options) ? cp.options : [])
        .filter((option: any) => option && typeof option === 'object')
        .map((option: any) => ({
          id: option.id != null ? String(option.id) : null,
          text: option.text != null ? String(option.text) : null,
        }));
      // 新行写 selectedOptionIds；存量行可能只有 submittedOptionIds
      const selectedRaw = Array.isArray(cp.selectedOptionIds)
        ? cp.selectedOptionIds
        : (Array.isArray(cp.submittedOptionIds) ? cp.submittedOptionIds : []);
      const selectedOptionIds = selectedRaw.map(String);
      return {
        checkpointId: cp.checkpointId ?? null,
        title: cp.title ?? null,
        type: cp.type ?? null,
        question: cp.question ?? null,
        // 选项与学员选择：给运营复核用；没有选项的简答题不带空数组
        ...(options.length ? { options } : {}),
        ...(selectedOptionIds.length ? { selectedOptionIds } : {}),
        passed: typeof cp.passed === 'boolean' ? cp.passed : null,
        judgedBy: cp.judgedBy ?? null,
        understanding: typeof cp.understanding === 'number' ? cp.understanding : null,
        conceptName: cp.conceptName ?? null,
        submittedAt: cp.submittedAt ?? null,
      };
    });
}

/** teachingState.extensionRuntime → 控制台视图（只在编排态 active 时给值）。
 *  延伸进行中的回合进度此前只活在虚拟会话 stageResults，真实会话只透出终态观测；
 *  真人延伸课若上线，座舱「延伸中」条需要这一跳。 */
function extensionRuntimeView(raw: string | null | undefined) {
  const state = parseJsonSafe<any>(raw, null);
  const runtime = state && typeof state === 'object' ? (state as any).extensionRuntime : null;
  if (!runtime || runtime.active !== true) return null;
  return {
    active: true,
    turns: Number(runtime.turns || 0),
    maxTurns: Number(runtime.maxTurns || 0),
  };
}

/** 里程碑/子任务 → 与虚拟 path-status 对齐的里程碑视图 */
function buildMilestonesView(milestones: any[]): Array<Record<string, unknown>> {
  return milestones
    .slice()
    .sort((a, b) => (a.stageNumber || 0) - (b.stageNumber || 0))
    .map((m) => {
      const tasks = (Array.isArray(m.subtasks) ? m.subtasks : [])
        .slice()
        .sort((a, b) => (a.order || 0) - (b.order || 0))
        .map((t: any) => ({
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

async function resolvePathView(path: any) {
  if (!path) return null;
  const milestones = await findMilestonesByPathId(path.id);
  const totalTasks = milestones.reduce((sum, m) => sum + m.subtasks.length, 0);
  const completedTasks = milestones.reduce(
    (sum, m) => sum + m.subtasks.filter((t) => t.status === 'completed').length,
    0
  );
  return {
    id: path.id,
    title: path.title || path.name || null,
    description: path.description || null,
    difficulty: path.difficulty || null,
    estimatedHours: path.estimatedHours ?? null,
    /* 截止日（2026-10-28 数据审计）：库里 17 条路径带 deadline/deadlineText，
       此前端视图不带 → 座舱路径头与「无截止」路径无法区分 */
    deadline: path.deadline || null,
    deadlineText: path.deadlineText || null,
    status: path.status || null,
    totalMilestones: path.totalMilestones || milestones.length || 0,
    completedMilestones: path.completedMilestones || 0,
    totalTasks,
    completedTasks,
    milestones: buildMilestonesView(milestones),
    createdAt: path.createdAt || null,
  };
}

/** learner_evidence 质量/评估摘要：按 evidenceType 聚合 + 置信度 + 最近时刻 */
function buildEvaluationSummary(evidence: any[]) {
  if (!evidence.length) return null;
  const byType = new Map<string, { count: number; confidenceSum: number }>();
  for (const item of evidence) {
    const type = item.evidenceType || 'evidence';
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
  const latest = evidence[evidence.length - 1];
  return {
    total: evidence.length,
    types,
    avgConfidence: evidence.length
      ? Number((evidence.reduce((s, e) => s + (typeof e.confidence === 'number' ? e.confidence : 1), 0) / evidence.length).toFixed(3))
      : null,
    latestAt: latest?.occurredAt || null,
  };
}

/** 时间线合成：goal 消息 / path 里程碑与任务 / teaching 消息 / evidence / wrapup，按时间升序 */
interface TimelineEntry {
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
function evidenceDetail(type: string, payload: any): string {
  const p = payload && typeof payload === 'object' ? payload : {};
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
      const goal = String(p.understanding?.surface_goal || p.surfaceGoal || '').trim();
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

function buildTimeline(params: {
  goalConversation?: any;
  pathView?: any;
  teachingMessages?: ConsoleMessage[];
  evidence?: any[];
  wrapup?: any;
}): TimelineEntry[] {
  const timeline: TimelineEntry[] = [];
  const { goalConversation, pathView, teachingMessages, evidence, wrapup } = params;

  if (goalConversation) {
    for (const message of goalMessages(goalConversation)) {
      pushTimeline(timeline, {
        time: message.time as string,
        kind: 'goal',
        title: message.role === 'assistant' ? 'Goal 顾问回复' : '学习者目标对话',
        detail: message.content.slice(0, 80),
      });
    }
  }

  if (pathView) {
    pushTimeline(timeline, {
      time: pathView.createdAt,
      kind: 'path',
      title: '学习路径已生成',
      detail: pathView.title || pathView.id,
    });
    for (const milestone of pathView.milestones) {
      pushTimeline(timeline, {
        time: milestone.startedAt,
        kind: 'path',
        title: `M${milestone.stageNumber} 里程碑开始`,
        detail: String(milestone.title || ''),
      });
      pushTimeline(timeline, {
        time: milestone.completedAt,
        kind: 'path',
        title: `M${milestone.stageNumber} 里程碑完成`,
        detail: String(milestone.title || ''),
      });
      for (const task of milestone.tasks as any[]) {
        if (task.completedAt) {
          pushTimeline(timeline, {
            time: task.completedAt,
            kind: 'path',
            title: '任务完成',
            detail: String(task.title || ''),
          });
        }
      }
    }
  }

  for (const message of teachingMessages || []) {
    pushTimeline(timeline, {
      time: message.time as string,
      kind: 'teaching',
      title: message.role === 'assistant' ? '教师回复' : '学习者消息',
      detail: message.content.slice(0, 80),
    });
  }

  for (const item of evidence || []) {
    const type = String(item.evidenceType || 'evidence');
    const payload = parseJsonSafe<any>(item.payload, {});
    /* path:generated 的 payload 记录「生成那一刻」的首批规模（渐进式生成常见
       taskCount=3 / milestoneCount=1），路径随后会补齐到 3 个里程碑。
       证据主行直接读历史 payload 会与同屏「路径」卡片的当前规模打架（2026-11-30 用户走查）；
       这里改用当前 pathView 的规模，原始 payload 仍保留在「原文」里可追溯。 */
    let detail = evidenceDetail(type, payload);
    if (type === 'path:generated' && pathView) {
      const totalTasks = (pathView.milestones || []).reduce(
        (n: number, m: any) => n + (Array.isArray(m.tasks) ? m.tasks.length : 0),
        0,
      );
      const totalMilestones = typeof pathView.totalMilestones === 'number'
        ? pathView.totalMilestones
        : (pathView.milestones || []).length;
      const parts: string[] = [];
      if (totalTasks) parts.push(`${totalTasks} 个任务`);
      if (totalMilestones) parts.push(`${totalMilestones} 个里程碑`);
      detail = parts.length ? `当前 ${parts.join(' / ')}` : detail;
    }
    pushTimeline(timeline, {
      time: item.occurredAt ? item.occurredAt.toISOString() : null,
      kind: 'evidence',
      title: type,
      detail,
      raw: JSON.stringify(payload),
    });
  }

  if (wrapup?.generatedAt) {
    pushTimeline(timeline, {
      time: wrapup.generatedAt,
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

/** 学习者资料投影（上传附件 + 联网采集）：列表级字段 + brief 摘要节点，正文不进载荷。
 *  brief 是资料理解的一次性结构化产物（Document Summary Index），goal 与 path 生成复用同一份。 */
function materialSummaries(userId: string | null | undefined) {
  if (!userId) return [];
  try {
    return listMaterials(userId).map((m) => {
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
function learnerBlock(row: any) {
  const user = row?.users || null;
  const id = String(row?.userId || user?.id || '');
  if (!id) return null;
  return {
    id,
    name: user?.name || null,
    email: user?.email || null,
  };
}

/** teaching_sessions → 控制台同构载荷 */
async function buildTeachingConsole(session: any) {
  // 消息子表水合：侧表权威的会话覆写内存 messages 字段（旧会话原样读列）
  await hydrateTeachingSessionMessages(session);
  const [goalConversation, path, evidence, task, sessionLoadMetric] = await Promise.all([
    session.learningPathId
      ? findLatestGoalConversationByPathId(session.learningPathId)
      : Promise.resolve(null),
    session.learningPathId
      ? findLearningPathById(session.learningPathId)
      : Promise.resolve(null),
    findSessionEvidence(session.id, session.taskId),
    session.taskId
      ? findSubtaskById(session.taskId)
      : Promise.resolve(null),
    findSessionLoadMetric(session.id),
  ]);

  const pathView = path ? await resolvePathView(path) : null;
  const messages = teachingMessages(session.messages);
  const wrapup = wrapupView(session.wrapup);
  const knowledgeState = knowledgePointStates(session.knowledgeState);
  const currentTaskTitle = task?.title || null;
  const currentMilestoneTitle = pathView?.milestones.find(
    (m: any) => m.stageNumber === session.milestoneId
  )?.title
    || null;
  const totalMilestones = pathView?.totalMilestones ?? null;

  // 本节课负荷聚合（analysis.loadIndex 聚合）。null = 本节无负荷证据（旧会话 / 弃跑课不写）。
  const sessionLoadMeta = parseJsonSafe<Record<string, any>>(sessionLoadMetric?.metadata, {});
  const sessionLoad = sessionLoadMetric
    ? {
        mean: sessionLoadMetric.value,
        max: typeof sessionLoadMeta.max === 'number' ? sessionLoadMeta.max : null,
        basisDist: (sessionLoadMeta.basisDist && typeof sessionLoadMeta.basisDist === 'object')
          ? sessionLoadMeta.basisDist as Record<string, number>
          : {},
        bandDist: (sessionLoadMeta.bandDist && typeof sessionLoadMeta.bandDist === 'object')
          ? sessionLoadMeta.bandDist as Record<string, number>
          : {},
        perTurnCount: typeof sessionLoadMeta.perTurnCount === 'number' ? sessionLoadMeta.perTurnCount : null,
      }
    : null;

  const stage = goalConversation?.stage || null;
  const ready = goalStageReady(stage, goalConversation?.status);
  const terminal = TERMINAL_TEACHING_STATUSES.has(String(session.status || ''));
  const currentStage = terminal && wrapup ? 'wrapup' : 'teaching';

  const evaluation = buildEvaluationSummary(evidence);
  const timeline = buildTimeline({ goalConversation, pathView, teachingMessages: messages, evidence, wrapup });

  const goalBlock = goalConversation
    ? {
        conversationId: goalConversation.id,
        stage,
        status: goalConversation.status,
        ready,
        confidence: goalConfidence(goalConversation),
        understanding: goalUnderstandingView(goalConversation),
        messageCount: goalMessages(goalConversation).length,
      }
    : null;

  return {
    kind: 'teaching' as const,
    sessionId: session.id,
    learner: learnerBlock(session),
    goal: goalBlock,
    path: pathView,
    teaching: {
      teachingSessionId: session.id,
      taskId: session.taskId,
      taskTitle: currentTaskTitle,
      milestoneId: session.milestoneId,
      milestoneTitle: currentMilestoneTitle,
      subject: session.subject,
      topic: session.topic,
      taskType: session.taskType,
      mode: session.mode,
      status: session.status,
      startTime: session.startTime,
      endTime: session.endTime,
      duration: session.duration,
      messageCount: messages.filter((m) => m.role === 'user').length,
      knowledgeState,
      checkpoints: checkpointHistoryView(session.teachingState),
      sessionLoad,
      extensionRuntime: extensionRuntimeView(session.teachingState),
      wrapup,
      advisory: parseJsonSafe<any>(session.advisory, null),
      messages,
    },
    evaluation,
    timeline,
    runtime: {
      status: session.status,
      currentStage,
      stageStatus: {
        goal: goalBlock,
        path: pathView
          ? {
              learningPathId: pathView.id,
              generated: true,
              totalMilestones: pathView.totalMilestones,
              completedMilestones: pathView.completedMilestones,
            }
          : { learningPathId: null, generated: false, totalMilestones: null, completedMilestones: null },
        learning: {
          teachingSessionId: session.id,
          currentTaskId: session.taskId,
          currentTaskTitle,
          currentMilestone: session.milestoneId,
          currentMilestoneTitle,
          totalMilestones,
          wrapup,
          status: session.status,
          manualStop: false,
        },
      },
      bindings: {
        goalConversationId: goalConversation?.id || null,
        learningPathId: pathView?.id || null,
        teachingSessionId: session.id,
        currentTaskId: session.taskId,
      },
    },
    conversations: {
      goal: { messages: goalConversation ? goalMessages(goalConversation) : [] },
      learning: { messages },
    },
    stageResults: {
      goal: goalBlock,
      path: pathView,
      teaching: {
        teachingSessionId: session.id,
        currentTaskId: session.taskId,
        wrapup,
        extensionRuntime: extensionRuntimeView(session.teachingState),
        taskRuntime: { status: session.status },
        /* 同路径课堂清单（2026-10-12 走查：Learn 页签要能就地切换课堂看）：
           前端课程树凭它把每节课映射到课堂会话 id（teachingSessionHistory 契约，
           与虚拟会话 stageResults.teaching 同形）。 */
        teachingSessionHistory: teachingSessionHistoryOf(
          session.learningPathId ? await findTeachingSessionsByPathId(session.learningPathId) : []
        ),
      },
      blackbox: null,
    },
  };
}

/** goal_conversations → 控制台同构载荷 */

/** 同路径课堂清单 → 前端 teachingSessionHistory 契约（课程树把每节课映射到课堂会话 id）。
 *  只取定位所需字段：单课正文不进清单（点开时由 /:sessionId 按需取）。
 *  导出给虚拟会话详情复用（virtual-learners.ts）：两个控制台必须下发同一形状，否则
 *  「真实会话点得开已上完的课、虚拟会话点不开」又是一处两套说法。 */
export function teachingSessionHistoryOf(sessions: any[]) {
  return (sessions || []).map((s: any) => ({
    teachingSessionId: s.id,
    taskId: s.taskId,
    taskTitle: null,
    status: s.status,
  }));
}

async function buildGoalConsole(conversation: any) {
  const [path, teachingSessions, evidence] = await Promise.all([
    conversation.learningPathId
      ? findLearningPathById(conversation.learningPathId)
      : Promise.resolve(null),
    conversation.learningPathId
      ? findTeachingSessionsByPathId(conversation.learningPathId)
      : Promise.resolve([]),
    findPathEvidence(conversation.learningPathId),
  ]);

  const pathView = path ? await resolvePathView(path) : null;
  const latestTeaching = teachingSessions[0] || null;
  if (latestTeaching) await hydrateTeachingSessionMessages(latestTeaching);
  const messages = latestTeaching ? teachingMessages(latestTeaching.messages) : [];
  const wrapup = latestTeaching ? wrapupView(latestTeaching.wrapup) : null;
  const stage = conversation.stage || null;
  const ready = goalStageReady(stage, conversation.status);
  const hasTeaching = teachingSessions.length > 0;
  const currentStage = !pathView
    ? 'goal'
    : !hasTeaching
      ? 'path'
      : latestTeaching && TERMINAL_TEACHING_STATUSES.has(String(latestTeaching.status || '')) && wrapup
        ? 'wrapup'
        : 'teaching';

  const evaluation = buildEvaluationSummary(evidence);
  const timeline = buildTimeline({
    goalConversation: conversation,
    pathView,
    teachingMessages: messages,
    evidence,
    wrapup,
  });

  const goalBlock = {
    conversationId: conversation.id,
    description: conversation.description || null,
    stage,
    status: conversation.status,
    ready,
    confidence: goalConfidence(conversation),
    understanding: goalUnderstandingView(conversation),
    messageCount: goalMessages(conversation).length,
  };

  return {
    kind: 'goal' as const,
    sessionId: conversation.id,
    learner: learnerBlock(conversation),
    goal: goalBlock,
    path: pathView,
    /* 学习者资料（2026-10-11 走查）：goal 阶段会把学习者**携带的资料**（上传附件）与**系统联网采集**
       的资料一起纳入上下文，path 生成也复用它们。这些结果此前在任何管理页都看不到 —— 落盘在
       data/uploads/materials/<userId>/，只在管线内部被读。此处按用户投影一份列表级摘要（不含正文：
       单份正文可达 100k 字符）。取数失败不阻断控制台（fail-open 空列表）。 */
    materials: materialSummaries(conversation.userId),
    teaching: latestTeaching
      ? {
          teachingSessionId: latestTeaching.id,
          taskId: latestTeaching.taskId,
          taskTitle: null,
          milestoneId: latestTeaching.milestoneId,
          milestoneTitle: null,
          subject: latestTeaching.subject,
          topic: latestTeaching.topic,
          taskType: latestTeaching.taskType,
          mode: latestTeaching.mode,
          status: latestTeaching.status,
          startTime: latestTeaching.startTime,
          endTime: latestTeaching.endTime,
          duration: latestTeaching.duration,
          messageCount: messages.filter((m) => m.role === 'user').length,
          knowledgeState: knowledgePointStates(latestTeaching.knowledgeState),
          extensionRuntime: extensionRuntimeView(latestTeaching.teachingState),
          wrapup,
          advisory: parseJsonSafe<any>(latestTeaching.advisory, null),
          messages,
          sessionCount: teachingSessions.length,
        }
      : null,
    evaluation,
    timeline,
    runtime: {
      status: conversation.status,
      currentStage,
      stageStatus: {
        goal: goalBlock,
        path: pathView
          ? {
              learningPathId: pathView.id,
              generated: true,
              totalMilestones: pathView.totalMilestones,
              completedMilestones: pathView.completedMilestones,
            }
          : { learningPathId: null, generated: false, totalMilestones: null, completedMilestones: null },
        learning: latestTeaching
          ? {
              teachingSessionId: latestTeaching.id,
              currentTaskId: latestTeaching.taskId,
              currentTaskTitle: null,
              currentMilestone: latestTeaching.milestoneId,
              currentMilestoneTitle: null,
              totalMilestones: pathView?.totalMilestones ?? null,
              wrapup,
              status: latestTeaching.status,
              manualStop: false,
            }
          : { teachingSessionId: null, currentTaskId: null, wrapup: null, status: null, manualStop: false },
      },
      bindings: {
        goalConversationId: conversation.id,
        learningPathId: pathView?.id || null,
        teachingSessionId: latestTeaching?.id || null,
        currentTaskId: latestTeaching?.taskId || null,
      },
    },
    conversations: {
      goal: { messages: goalMessages(conversation) },
      learning: { messages },
    },
    stageResults: {
      goal: goalBlock,
      path: pathView,
      teaching: latestTeaching
        ? {
            teachingSessionId: latestTeaching.id,
            currentTaskId: latestTeaching.taskId,
            wrapup,
            extensionRuntime: extensionRuntimeView(latestTeaching.teachingState),
            taskRuntime: { status: latestTeaching.status },
            /* 同路径课堂清单：前端课程树据此映射每节课的课堂会话 id（Learn 就地切换 / 单课总结） */
            teachingSessionHistory: teachingSessionHistoryOf(teachingSessions),
          }
        : { teachingSessionId: null, currentTaskId: null, wrapup: null },
      blackbox: null,
    },
  };
}

// GET /api/admin/session-console/material/:sessionId/:materialId —— 单份学习者资料全文。
// 列表载荷刻意不含正文（单份可达 10 万字），全文点开才读：按会话反查归属用户后再读盘，
// 不接受任意 userId 入参（资料读权限收在会话边界内）；store 内已有 userId 清洗与资料 id
// UUID 校验（防目录穿越）。超长截断并标记，前端提示。
router.get('/material/:sessionId/:materialId', async (req: any, res) => {
  try {
    const { sessionId, materialId } = req.params;
    const [teachingSession, goalConversation, virtualSession] = await Promise.all([
      findTeachingSessionWithUser(sessionId),
      findGoalConversationWithUser(sessionId),
      prisma.virtual_sessions?.findUnique({ where: { id: sessionId }, select: { userId: true } }),
    ]);
    const owner = teachingSession || goalConversation || virtualSession;
    if (!owner) {
      return res.status(404).json({
        success: false,
        error: { message: '会话不存在（非教学会话、目标对话或虚拟会话）', status: 404 },
      });
    }
    const found = readMaterial(String(owner.userId || ''), String(materialId || ''));
    if (!found) {
      return res.status(404).json({
        success: false,
        error: { message: '资料不存在或不属于该会话的学习者', status: 404 },
      });
    }
    const MAX_MATERIAL_CHARS = 200_000;
    const full = found.markdown;
    const truncated = full.length > MAX_MATERIAL_CHARS;
    return res.json({
      success: true,
      data: {
        id: found.record.id,
        name: found.record.name,
        origin: found.record.origin === 'web' ? 'web' : 'upload',
        charCount: found.record.charCount || full.length,
        markdown: truncated ? full.slice(0, MAX_MATERIAL_CHARS) : full,
        truncated,
      },
    });
  } catch (error: any) {
    logger.error('[admin-session-console] 读取学习者资料全文失败', { error });
    return res.status(500).json({
      success: false,
      error: { message: error.message || '读取学习者资料全文失败', status: 500 },
    });
  }
});

router.get('/:sessionId', async (req: any, res) => {
  try {
    const { sessionId } = req.params;

    const [teachingSession, goalConversation] = await Promise.all([
      findTeachingSessionWithUser(sessionId),
      findGoalConversationWithUser(sessionId),
    ]);

    let data: Record<string, unknown>;
    if (teachingSession) {
      data = await buildTeachingConsole(teachingSession);
    } else if (goalConversation) {
      data = await buildGoalConsole(goalConversation);
    } else {
      return res.status(404).json({
        success: false,
        error: { message: '会话不存在（非教学会话或目标对话）', status: 404 },
      });
    }

    res.json({ success: true, data });
  } catch (error: any) {
    logger.error('[admin-session-console] 获取真实会话控制台数据失败', { error });
    res.status(500).json({
      success: false,
      error: { message: error.message || '获取真实会话控制台数据失败', status: 500 },
    });
  }
});

export { buildTeachingConsole, buildGoalConsole, buildTimeline };
export default router;
