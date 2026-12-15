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
  findVirtualSessionOwner,
} from '../../services/admin/session-console.repo';
import { logger } from '../../utils/logger';
import { hydrateTeachingSessionMessages } from '../../services/ai-teaching/teaching-session-message-store';
import { lessonPhaseLabel, normalizeLessonPhaseState } from '../../services/ai-teaching/lesson-phase';
import { listMaterials, readMaterial } from '../../services/materials/material-store';


export const TERMINAL_TEACHING_STATUSES = new Set(['completed', 'failed', 'timeout', 'superseded', 'discarded', 'finalization_failed']);

export function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object';
}

export interface ConsoleMessage {
  role: 'user' | 'assistant';
  content: string;
  time: string | null;
  /** 课堂视觉产物（2026-11-24）：此前控制台只回传文字，运营在座舱里看不到老师当时摆的图。
   *  侧表消息原本就有 figures/diagrams；这里只在存在时透传，旧会话/纯文字消息形状不变。 */
  figures?: unknown[];
  diagrams?: unknown[];
  /** 检查点作答消息的归属 id（2026-12-08 外部走查 P0-2）：座舱据此把「我的答案：…」配回具体题目。
   *  不透传时座舱只能按时间邻近猜，重问后会张冠李戴。仅在消息上有时透传。 */
  checkpointId?: string;
}

export function normalizeRole(role: string | null | undefined): 'user' | 'assistant' {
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
export function teachingMessages(raw: unknown, limit = 60): ConsoleMessage[] {
  const messages: unknown[] = Array.isArray(raw)
    ? raw
    : parseJsonSafe<unknown[]>(raw as string | null | undefined, []);
  return messages
    .filter((m) => isRecord(m) && typeof m.content === 'string' && !!m.content.trim())
    .slice(-limit)
    .map((m) => {
      const item = m as Record<string, unknown>;
      const figures = item.figures;
      const diagrams = item.diagrams;
      return {
        role: normalizeRole(typeof item.role === 'string' ? item.role : null),
        content: String(item.content).trim(),
        time: typeof item.timestamp === 'string' ? item.timestamp : null,
        ...(Array.isArray(figures) && figures.length ? { figures } : {}),
        ...(Array.isArray(diagrams) && diagrams.length ? { diagrams } : {}),
        ...(typeof item.checkpointId === 'string' && item.checkpointId.trim() ? { checkpointId: item.checkpointId } : {}),
      };
    });
}

/** goal_conversations.collectedData.messages → {role,content,time}（role 含 ai，归一为 assistant） */
export function goalMessages(conversation: { messages: string | null; collectedData: string | null }): ConsoleMessage[] {
  const data = parseJsonSafe<Record<string, unknown>>(conversation.collectedData, {});
  const fromCollected = Array.isArray(data.messages) ? data.messages : [];
  const fromColumn = parseJsonSafe<unknown[]>(conversation.messages, []);
  const messages: unknown[] = fromCollected.length ? fromCollected : fromColumn;
  return messages
    .filter((m) => isRecord(m) && typeof m.content === 'string' && !!m.content.trim())
    .map((m) => {
      const item = m as Record<string, unknown>;
      return {
        role: normalizeRole(typeof item.role === 'string' ? item.role : null),
        content: String(item.content).trim(),
        time: typeof item.time === 'string' ? item.time : null,
      };
    });
}

export function goalStageReady(stage: string | null | undefined, status: string | null | undefined): boolean {
  const s = String(stage || '').toLowerCase();
  return ['ready', 'completed'].includes(s)
    || String(status || '').toLowerCase() === 'completed';
}

export function goalConfidence(conversation: { collectedData: string | null }): number | null {
  const data = parseJsonSafe<Record<string, unknown>>(conversation.collectedData, {});
  const value = typeof data.confidence === 'number' ? data.confidence : null;
  return value !== null && Number.isFinite(value) ? value : null;
}

/**
 * goal_conversations.collectedData.understanding → 运营可读摘要（2026-10-28 数据审计）。
 * R8 时间模型（time_dimensions）、R5 材料需求（needsMaterial）、成功标准与约束此前
 * 只存在于「查看原始数据」的整包 JSON 里，管理端没有结构化落点。此处只做视图裁剪
 * （不猜测、不补默认值）；understanding 缺失或全部字段为空时返回 null，前端不渲染。
 */
export function goalUnderstandingView(conversation: { collectedData: string | null }) {
  const data = parseJsonSafe<Record<string, unknown>>(conversation.collectedData, {});
  const u = data?.understanding;
  if (!isRecord(u)) return null;

  const td = isRecord(u.time_dimensions) ? u.time_dimensions : null;
  const timeDimensions = td
    ? {
        timeModelVersion: typeof td.timeModelVersion === 'number' ? td.timeModelVersion : null,
        objectiveScopeHours: typeof td.objectiveScopeHours === 'number' ? td.objectiveScopeHours : null,
        sessionsLengthMin: typeof td.sessionsLengthMin === 'number' ? td.sessionsLengthMin : null,
        deadlineDate: typeof td.deadlineDate === 'string' ? td.deadlineDate : null,
        scopeAnchor: typeof td.scopeAnchor === 'string' ? td.scopeAnchor : null,
      }
    : null;

  const nm = isRecord(u.needsMaterial) ? u.needsMaterial : null;
  const needsMaterial = nm
    ? {
        kind: typeof nm.kind === 'string' ? nm.kind : null,
        title: typeof nm.title === 'string' ? nm.title : null,
        why: typeof nm.why === 'string' ? nm.why : null,
        queries: Array.isArray(nm.queries) ? (nm.queries as unknown[]).map(String).filter(Boolean) : [],
        origin: typeof nm.origin === 'string' ? nm.origin : null,
      }
    : null;

  const sc = isRecord(u.success_criteria) ? u.success_criteria : null;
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
    ? (u.constraints_and_boundaries as unknown[]).map(String).filter(Boolean)
    : [];

  const ar = isRecord(u.available_resources) ? u.available_resources : null;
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

/**
 * 目标确认面板：把 C 端确认弹窗同源的原始提案（collectedData.confirmedProposal）与
 * 确认计量（lastConfirmation）透给管理台。归一化在前端 goalProposal.ts 单源完成，
 * 后端不另做一套字段裁剪，避免两端结构漂移。
 */
export function goalProposalView(conversation: { collectedData: string | null }) {
  const data = parseJsonSafe<Record<string, unknown>>(conversation.collectedData, {});
  const proposal = data?.confirmedProposal;
  if (!proposal || typeof proposal !== 'object') return null;
  const c = isRecord(data.lastConfirmation) ? data.lastConfirmation : null;
  const confirmation = c
    ? {
        at: typeof c.at === 'string' ? c.at : null,
        channel: typeof c.channel === 'string' ? c.channel : null,
        replyPreview: typeof c.replyPreview === 'string' ? c.replyPreview : null,
      }
    : null;
  return { proposal, confirmation };
}

export function knowledgePointStates(raw: string | null | undefined): Array<Record<string, unknown>> {
  const list = parseJsonSafe<unknown[]>(raw, []);
  return list.map((value) => {
    const item = isRecord(value) ? value : {};
    return {
      name: item.name || null,
      status: item.status || 'unknown',
      progress: typeof item.progress === 'number' ? item.progress : null,
    };
  });
}

/** 会话评估 → 控制台视图（2026-11-24）：运营需要看到 LLM 档位、证据与置信度，而不只是最终负荷行。 */
export function evaluationView(raw: unknown) {
  if (!isRecord(raw)) return null;
  const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
  const tiers = raw.metricTiers;
  const evidence = raw.metricEvidence;
  const metricMetadata = raw.metricMetadata;
  return {
    sessionLss: num(raw.sessionLss),
    sessionKtl: num(raw.sessionKtl),
    sessionLf: num(raw.sessionLf),
    confidence: num(raw.confidence),
    reasoning: typeof raw.reasoning === 'string' ? raw.reasoning : null,
    tiers: tiers && typeof tiers === 'object' ? tiers : null,
    evidence: evidence && typeof evidence === 'object' ? evidence : null,
    metricMetadata: metricMetadata && typeof metricMetadata === 'object' ? metricMetadata : null,
  };
}

/** 结课时生效的控制态快照（2026-11-24）：paceMode 等此前只在 learner 当前页可见，历史会话看不到。 */
export function controlStateView(raw: unknown) {
  if (!isRecord(raw)) return null;
  const controlFlags = raw.controlFlags;
  return {
    paceMode: raw.paceMode ?? null,
    challengeLevelCap: raw.challengeLevelCap ?? null,
    conceptLoad: raw.conceptLoad ?? null,
    reviewPriority: raw.reviewPriority ?? null,
    checkpointNeed: raw.checkpointNeed ?? null,
    shouldAvoidNewConcepts: raw.shouldAvoidNewConcepts === true,
    shouldPreferConsolidation: raw.shouldPreferConsolidation === true,
    controlFlags: controlFlags && typeof controlFlags === 'object' ? controlFlags : null,
  };
}

/** 影子评估（LLM vs 确定性聚合）→ 控制台视图；含硬事件腿，便于运营观察 |Δ|。 */
export function shadowEvaluationView(raw: unknown) {
  if (!isRecord(raw)) return null;
  const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
  const det = isRecord(raw.deterministic) ? raw.deterministic : null;
  const llm = isRecord(raw.llm) ? raw.llm : null;
  const delta = raw.delta;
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
    delta: delta && typeof delta === 'object' ? delta : null,
  };
}

export function wrapupView(raw: string | null | undefined) {
  const wrapup = parseJsonSafe<unknown>(raw, null);
  if (!isRecord(wrapup)) return null;
  const stateUpdate = wrapup.stateUpdate;
  return {
    status: wrapup.status || null,
    summary: wrapup.summary || null,
    sources: wrapup.sources || null,
    generatedAt: wrapup.generatedAt || null,
    /* 2026-11-24：分数管线与控制态对运营可见——此前 wrapupView 只留 summary/sources，
       evaluation / stateUpdate / shadowDeterministic / controlStateSnapshot 全被裁掉，
       运营只能看到负荷行，看不到"这节课判了什么档、池化后落了什么状态、控制面切到了哪"。 */
    evaluation: evaluationView(wrapup.evaluation),
    stateUpdate: isRecord(stateUpdate)
      ? {
          lss: typeof stateUpdate.lss === 'number' ? stateUpdate.lss : null,
          ktl: typeof stateUpdate.ktl === 'number' ? stateUpdate.ktl : null,
          lf: typeof stateUpdate.lf === 'number' ? stateUpdate.lf : null,
          lsb: typeof stateUpdate.lsb === 'number' ? stateUpdate.lsb : null,
          timestamp: stateUpdate.timestamp ?? null,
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
export function checkpointHistoryView(raw: string | null | undefined) {
  const state = parseJsonSafe<unknown>(raw, null);
  const hist: unknown[] = isRecord(state) && Array.isArray(state.checkpointHistory) ? state.checkpointHistory : [];
  return hist
    .filter((cp) => isRecord(cp))
    .map((cpValue) => {
      const cp = cpValue as Record<string, unknown>;
      const options = (Array.isArray(cp.options) ? cp.options : [])
        .filter((option) => isRecord(option))
        .map((optionValue) => {
          const option = optionValue as Record<string, unknown>;
          return {
            id: option.id != null ? String(option.id) : null,
            text: option.text != null ? String(option.text) : null,
          };
        });
      // 新行写 selectedOptionIds；存量行可能只有 submittedOptionIds
      const selectedRaw: unknown[] = Array.isArray(cp.selectedOptionIds)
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
export function extensionRuntimeView(raw: string | null | undefined) {
  const state = parseJsonSafe<unknown>(raw, null);
  const runtime = isRecord(state) ? state.extensionRuntime : null;
  if (!isRecord(runtime) || runtime.active !== true) return null;
  return {
    active: true,
    turns: Number(runtime.turns || 0),
    maxTurns: Number(runtime.maxTurns || 0),
  };
}

/** teachingState.lessonPhase → 控制台只读阶段与支架弹性视图 */
export function lessonPhaseView(raw: string | null | undefined) {
  const state = parseJsonSafe<Record<string, unknown> | null>(raw, null);
  const normalized = normalizeLessonPhaseState(state?.lessonPhase);
  if (!normalized) return null;
  return {
    phase: normalized.phase,
    label: lessonPhaseLabel(normalized.phase),
    profile: normalized.profile,
    segment: normalized.segment,
    segmentCount: normalized.segments.length,
    totalTurns: normalized.totalTurns,
    overloadDowngraded: normalized.overloadDowngraded === true,
    scaffoldFaded: normalized.scaffoldFaded === true,
    scaffoldReclaimed: normalized.scaffoldReclaimed === true,
    challengesUpheld: normalized.challengesUpheld,
    passedPhases: normalized.passedPhases,
    advanceCounts: normalized.advanceCounts,
    lastAdvance: normalized.lastAdvance,
    advances: normalized.advances,
  };
}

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

