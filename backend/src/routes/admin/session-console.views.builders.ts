import { lessonPhaseLabel, normalizeLessonPhaseState } from '../../services/ai-teaching/lesson-phase';
import { parseJsonSafe, isRecord } from './session-console.builders.shared';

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
 * C 端「已了解的情况」原始输入（2026-12-17）：管理台目标页右栏要对照 C 端学情画像
 * （7 项三态、已了解 N/7 与阶段状态字），但 goalUnderstandingView 是给运营看的裁剪视图
 * （只保留 R8/R5 等几类），缺 surface_goal / pain_points / motivation 等画像字段。
 * 与 goalProposalView 同判例：后端透传 C 端同源的原始 understanding / collected 与 stage，
 * 字段读取与三态判定由前端 components/goal/goalUnderstanding.ts 单源完成，后端不复制。
 */
export function goalLearnerProfileView(conversation: { collectedData: string | null; stage?: string | null }) {
  const data = parseJsonSafe<Record<string, unknown>>(conversation.collectedData, {});
  const u = isRecord(data?.understanding) ? data.understanding : {};
  const c = isRecord(data?.collected) ? data.collected : {};
  if (!Object.keys(u).length && !Object.keys(c).length) return null;
  return { stage: conversation.stage ?? null, understanding: u, collected: c };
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
