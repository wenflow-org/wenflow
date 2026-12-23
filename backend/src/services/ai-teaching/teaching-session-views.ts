/**
 * 回合分析投影（路由出参用）。软/硬困惑口径分开给（2026-11-01）：
 * `confusionPoints` 是全量软通道（遥测/复盘用）；`confusionEvidenced` 是有原话证据的硬口径，
 * 学生可见的「发现卡点」chip 只认后者。放这里而不是留在路由里，是因为 ai-teaching 路由已超过
 * 分层棘轮的行数上限（只许缩短）。
 */
export function buildTurnAnalysisView(analysis: Record<string, unknown>) {
  return {
    cognitiveLevel: analysis.cognitiveLevel ?? null,
    levelScore: analysis.levelScore ?? null,
    understanding: analysis.understanding ?? null,
    confusionPoints: analysis.confusionPoints ?? [],
    confusionEvidenced: countEvidencedConfusions(analysis) > 0,
    engagement: analysis.engagement ?? null,
    emotionalState: analysis.emotionalState ?? null,
  };
}

/**
 * 教学会话视图与证据纯函数域（架构审计 §5 行动 #2：AITeachingCoordinator 按领域拆分）
 *
 * 职责：有效时长计算（终态取 duration，活跃按流逝分钟）、开场恢复/确定性兜底、
 * 收尾 wrapup 兜底（buildEndWrapupFallback）、会话负载指标（commitSessionLoadMetric）、
 * 同伴策略选择（pickPeerStrategy）与会话证据汇总（computeSessionEvidence）。
 * 自 AITeachingCoordinator 头部迁出，行为不变；pickPeerStrategy/computeSessionEvidence
 * 自 coordinator re-export 维持既有 import 路径。
 */
import prisma from '../../config/database';
import { countEvidencedConfusions, resolveUnderstandingReading } from './checkpoint-shared';
import { now } from '../../core/clock';
import { cloneKnowledgePoints } from './teaching-knowledge-state';
import { parseSessionArtifacts } from './checkpoint-shared';
import { extractTaskMaterialExcerpt, looksLikeNumericTaskMaterial } from './teaching-material-shape';
import type { TeachingOpening } from './AITeachingCoordinator';
import type { TeachingSessionRecord } from './TeachingSessionRepository';
import type { TeachingScenarioContext } from './TeachingContextBuilder';

/**
 * 未结算暂停段的时长（pausedAt → 暂停段实际结束的时刻）。
 *
 * 判暂停只认 artifacts.pausedAt：pausedAt 非空 = 有一段暂停还没结算
 * （resumeSession / 复用开课 resume 结算时把它清零，并把时长并进 pausedDurationMs），
 * **与 session.status 无关**。原因见 computeEffectiveDurationMinutes 内 #172-4 注释。
 *
 * 终点（取「不超过当前时刻」的最早信号，全部是 artifacts，不碰 status）：
 *  1. endTime 已落库（会话闭合） → 收束时刻。收束受理时 endTime 仍为 null，此刻「当前」即收束时刻。
 *  2. pausedAt 之后还有消息 → 暂停早已结束而账没结（典型：paused 超 24h 被 timeoutIfPaused 降级，
 *     之后由教学回合直接恢复——只把 status 改回 active，不清 pausedAt）。这种悬挂段若按 now 扣，
 *     会随时钟越扣越多、把真实会话压成 1 分钟，故其结束点取首条「暂停后消息」时间戳。
 *  3. 以上都不存在 → 当前时刻（收束路径上即收束时刻）。
 * 都不存在且 endTime 也在未来等异常情形：Math.max(0, …) 兜底为 0。
 */
function resolveOpenPauseDurationMs(
  session: TeachingSessionRecord,
  sessionArtifacts: Record<string, unknown>,
): number {
  if (typeof sessionArtifacts.pausedAt !== 'string') return 0;
  const pausedAtMs = new Date(sessionArtifacts.pausedAt).getTime();
  if (!Number.isFinite(pausedAtMs)) return 0;

  const messages = Array.isArray(session.messages) ? session.messages : [];
  const resumedAfterPauseMs = messages
    .map((m) => (m?.timestamp ? new Date(m.timestamp).getTime() : NaN))
    .filter((t) => Number.isFinite(t) && t > pausedAtMs)
    .sort((a, b) => a - b)[0];
  const endedAtMs = session.endTime instanceof Date ? session.endTime.getTime() : NaN;

  const endMs = Number.isFinite(resumedAfterPauseMs)
    ? (Number.isFinite(endedAtMs) ? Math.min(resumedAfterPauseMs, endedAtMs) : resumedAfterPauseMs)
    : (Number.isFinite(endedAtMs) ? endedAtMs : now().getTime());

  return Math.max(0, endMs - pausedAtMs);
}

export function computeEffectiveDurationMinutes(session: TeachingSessionRecord) {
  const sessionArtifacts: Record<string, unknown> = parseSessionArtifacts(session.teachingState);
  let pausedDurationMs = Number(sessionArtifacts.pausedDurationMs || 0);
  if (!Number.isFinite(pausedDurationMs) || pausedDurationMs < 0) pausedDurationMs = 0;

  // 暂停中直接收束：当前暂停段（pausedAt → 暂停实际结束的时刻）一并计入暂停。
  // #172-4：判暂停只认 artifacts.pausedAt，不再依赖 session.status——收束受理（claimFinalization）
  // 在受理时就把状态置 finalizing，原 `status === 'paused'` 分支在收束路径恒不成立，导致
  // pausedAt → 收束这段时间整段没被扣，最多污染约 60 分钟（wrapup.duration / durationMinutes）。
  pausedDurationMs += resolveOpenPauseDurationMs(session, sessionArtifacts);
  // 收束终点：已落 endTime 的会话按 endTime 计，未收束的才按「现在」计。
  // 这样同一个纯函数既能算收束当刻的有效时长，也能在课后概要重生成 / 结算台账补算时
  // 重算出同一个值（旧实现恒用 now，已完结会话越晚读越虚高）。
  const endedAtMs = session.endTime instanceof Date ? session.endTime.getTime() : NaN;
  const clockMs = Number.isFinite(endedAtMs) ? endedAtMs : now().getTime();
  const rawDuration = Math.max(1, Math.round((clockMs - session.startTime.getTime() - pausedDurationMs) / 60000));

  // idle 封顶：按消息时间戳间隔估算活跃时长（间隔 > 20 分钟视为离开，与 timeout-fallback /
  // 学习台 estimateActiveMinutes 同一口径），防止合盖睡眠、挂机、进程被杀等场景把 idle 时间
  // 算入学习时长。2026-12-04（外部深测 P1-7）：原实现每段按 30 分钟计、再固定 +60 分钟首尾窗，
  // 一节 25 分钟的有效学习在浏览器里跨 3 小时后会读成 2 小时以上；首尾窗改为按实测各封顶 10 分钟。
  const messages = Array.isArray(session.messages) ? session.messages : [];
  const times = messages
    .map((m) => (m.timestamp ? new Date(m.timestamp).getTime() : NaN))
    .filter((t) => Number.isFinite(t))
    .sort((a, b) => a - b);
  if (times.length > 0) {
    let activeMinutes = 0;
    for (let i = 1; i < times.length; i++) {
      activeMinutes += Math.min((times[i] - times[i - 1]) / 60000, 20);
    }
    // 首条消息前引导段 + 最后活动后的收尾窗：按实测补，各封顶 10 分钟
    // （学习台 estimateActiveMinutes 用同一口径，两个面不再各算一套）。
    const leadInMinutes = Math.min(Math.max((times[0] - session.startTime.getTime()) / 60000, 0), 10);
    const tailMinutes = Math.min(Math.max((clockMs - times[times.length - 1]) / 60000, 0), 10);
    const capped = Math.round(activeMinutes + leadInMinutes + tailMinutes);
    return Math.max(1, Math.min(rawDuration, capped));
  }

  // 没有任何消息时间戳（存量数据 / 调用方未水合消息）：只能信任墙钟跨度。
  // 正常收束路径的消息已水合（getById → hydrateTeachingSessionMessages），走上面的封顶；
  // 这里保留旧行为，避免把 legacy 补算压成 1 分钟。
  return rawDuration;
}

/**
 * 会话里是否有真实学生回合（role='user'；检查点提交也是 user）。
 *
 * 2026-12-02 连续记录修复：空会话、只发出开场白就离开、超时被系统收束的会话没有任何
 * 学生回合，不应计学习时长/学习日——否则学习台与成就按「当日时长 > 0」就能被一次误点
 * 开课续上连续记录。时长本身的数学仍由 computeEffectiveDurationMinutes 负责；
 * 调用方在写入/统计前用本函数把「无证据会话」判 0，避免把纯时长函数塞进业务口径。
 * messages 未水合（非数组）时返回 false，调用方应先水合再判定。
 */
export function hasLearnerTurn(session: { messages?: unknown }): boolean {
  const messages = Array.isArray(session.messages) ? session.messages : [];
  return messages.some((message) => (message as { role?: string })?.role === 'user');
}

export function buildRecoveredOpening(session: TeachingSessionRecord): TeachingOpening {
  return {
    message: `已为你恢复这节关于 **${session.topic}** 的课程进度，我们从你上次离开的地方继续。`,
    question: '准备好了的话，我们继续刚才的内容。',
    quickReplies: [
      { text: '回顾上次的内容' },
      { text: '继续上次的进度' },
      { text: '从上次的地方接着走' },
    ],
    mode: 'self-assess',
  };
}

/**
 * 开场 chip 里引用的内容名：只在**完整名字足够短**时使用，绝不截断。
 *
 * 2026-11-25 实机事故：`同一问题下两套回答的分歧根源` 被切成「同一问题下两…」，
 * 学生点「先讲「同一问题下两…」」后，这句带省略号的残词被当成用户消息发进课堂，
 * 而屏幕上从来没有出现过这个名字。省略号不是展示小事——它一旦进了发送内容就是串台。
 * 因此：≤6 字才带名字；更长就用「这一回合」这类指向当前开场的中性动作。
 */
import {
  buildOpeningActionChips,
  ensureOpeningActionLine,
  ensureOpeningMaterialGrounding,
  ensureOpeningTaskMaterial,
  ensureConfusionMaterialOnScreen,
  ensureOpeningSampleHonesty,
  composeWelcome,
} from './teaching-opening-guards';
export * from './teaching-opening-guards';

export function buildDeterministicOpening(context: TeachingScenarioContext): TeachingOpening {
  // 2026-11-08 p-π案例外评：任务标题（最长 29 字）嵌在句子正中读起来不像人话
  // （「我们先从 绘出含p-π与π-π判断节点的共轭类型一分钟判别流程图初稿 开始这节课…」）。
  // 标题独立成行放在目标位，正文用自然的课堂开场话术；节奏承诺（先讲要点再练）与
  // 快选项动作对齐——学生点「先讲要点」时教师必须兑现（见 teaching-turn 节奏请求规则）。
  const goalLine = context.topic || context.taskTitle || '把本节的关键点讲清楚';
  const desc = String(context.taskDescription || '').trim();
  const lead = desc && desc !== goalLine ? `\n${desc}` : '';
  return {
    message: `这节课我们聚焦一个问题：\n**${goalLine}**${lead}\n你可以点下面一个切入方式，或者直接说说你现在想先弄明白哪一块。`,
    // 动作选项必须带本课内容（2026-11-02 用户反馈「快选没什么意义」）：此前写死的
    // "准备好了，开始 / 先讲讲目标 / 换种方式讲解" 放哪节课都成立，学生看不出点下去会得到什么。
    quickReplies: buildOpeningActionChips(context, 'example-first'),
    mode: 'example-first',
  };
}

/**
 * M1 兜底：正式课后产出（executeSkill）抛错 / 返回 success:false 时构造的
 * summary-only wrapup（不调 LLM），结构对齐 applyTimeoutWrapupFallback，
 * 保证 endSession 收束流程继续，不落入 finalization_failed。
 */
export function buildEndWrapupFallback(session: TeachingSessionRecord, durationMinutes: number) {
  const knowledgePoints = cloneKnowledgePoints(session.knowledgeState);
  const mastered = knowledgePoints.filter((p) => p.status === 'mastered').map((p) => p.name);
  const learning = knowledgePoints.filter((p) => p.status === 'learning').map((p) => p.name);
  const summary = {
    topicSummary: '本次学习记录生成遇到问题，为你保留了基础总结。',
    knowledgeSummary: mastered.length > 0 ? `已掌握：${mastered.join('、')}。` : '暂未确认掌握的知识点。',
    practiceAdvice: '重新完成一次完整的学习后，这里会给出完整建议。',
    learningEvaluation: '未生成学习评价。',
    knowledgeItems: knowledgePoints.map((p) => ({
      name: p.name,
      status: p.status,
      progress: p.progress,
      evidence: p.status === 'mastered' ? '会话中确认掌握' : '会话中未完成确认',
    })),
    keyTakeaways: [] as string[],
    actionPlan: [] as string[],
    evaluationHighlights: { strengths: [] as string[], improvements: [] as string[] },
    metricInterpretation: {
      session: '未生成本节课堂表现。',
      longTerm: '未生成长期状态评估。',
    },
    summaryVersion: 'v2',
  };
  const progress = {
    newlyMastered: mastered,
    movedToReview: [] as string[],
    stillLearning: learning,
    unchangedMastered: [] as string[],
  };
  const evidence = {
    turnCount: Array.isArray(session.messages) ? session.messages.length : 0,
    avgUnderstanding: null,
    avgEngagement: null,
    dominantCognitiveLevel: null,
    lastCognitiveLevel: null,
    topConfusionPoints: [] as string[],
    emotionalSignals: { positive: 0, neutral: 0, frustrated: 0, confused: 0 },
    completionCandidateSeen: false,
  };
  return {
    result: {
      summary,
      evaluation: null,
      summarySource: 'fallback' as const,
      evaluationSource: 'failed' as const,
      runtimeEnvelope: null,
    },
    artifact: {
      status: 'summary-only' as const,
      sources: { summary: 'end-fallback' as const, evaluation: 'failed' as const },
      summary,
      evaluation: null,
      progress,
      evidence,
      duration: durationMinutes,
    },
  };
}

/**
 * 开场交互块生成的超时（C7 修复，2026-09-15）。
 * 实测 148 次**成功**调用的时延：p50=3.9s / p90=8.2s / **p95=11.2s / max=14.1s**；
 * 而原 15s 恰好切在 p95~max 之间 → 慢的合法调用被 abort（59 次失败全部停在 **15.0–15.8s**，`CALLER_ABORTED`）。
 * 抬到 30s（>2× 实测 max）并支持 env 覆盖。开场每节课只生成一次，最坏只多等一次；
 * 真失败仍有确定性开场兜底（`buildDeterministicOpening`）。
 */
export const OPENING_GENERATION_TIMEOUT_MS = Math.max(
  5_000,
  Number(process.env.OPENING_GENERATION_TIMEOUT_MS) || 60_000,
);
/** 收束兜底：回合数达到该值且目标集均分达标、无 pending 时放行，保证课堂不会「永不收敛」 */
export const COMPLETION_TURNS_BACKSTOP = 8;

/**
 * session_load 聚合（loadIndex 聚合消费）：从会话消息的 analysis.loadIndex 聚合
 * 均值/峰值/loadBasis 分布，以 metricType='session_load' 幂等写入 learning_metrics
 * （sourceKey=session-load:{sessionId}）。无 loadIndex 证据时跳过。
 */
export async function commitSessionLoadMetric(session: TeachingSessionRecord): Promise<void> {
  const loadIndexes: number[] = [];
  const basisCounter = new Map<string, number>();
  const bandCounter = new Map<string, number>();
  for (const message of session.messages) {
    const load = Number(message.analysis?.loadIndex);
    if (Number.isFinite(load)) loadIndexes.push(load);
    const basis = message.analysis?.loadBasis;
    if (typeof basis === 'string' && basis) {
      basisCounter.set(basis, (basisCounter.get(basis) || 0) + 1);
    }
    const band = message.analysis?.loadBand;
    if (typeof band === 'string' && band) {
      bandCounter.set(band, (bandCounter.get(band) || 0) + 1);
    }
  }
  if (loadIndexes.length === 0) return;
  const avg = loadIndexes.reduce((sum, value) => sum + value, 0) / loadIndexes.length;
  const max = Math.max(...loadIndexes);
  const basisDist: Record<string, number> = {};
  for (const [key, count] of basisCounter) basisDist[key] = count;
  const bandDist: Record<string, number> = {};
  for (const [key, count] of bandCounter) bandDist[key] = count;

  await prisma.learning_metrics.upsert({
    where: {
      sourceKey: `session-load:${session.id}`,
    },
    update: {},
    create: {
      id: `sl_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
      sourceKey: `session-load:${session.id}`,
      userId: session.userId,
      pathId: session.learningPathId || null,
      taskId: session.taskId,
      metricType: 'session_load',
      value: Number(avg.toFixed(3)),
      metadata: JSON.stringify({
        max: Number(max.toFixed(3)),
        basisDist,
        ...(Object.keys(bandDist).length > 0 ? { bandDist } : {}),
        perTurnCount: loadIndexes.length,
        scale: '0-1',
      }),
    },
  });
}

/**
 * 伴学策略枚举（P1-14 修复③新增 'encourage'：老师本轮在等学生作答时的鼓励式降级，不给解题线索）。
 */
export type PeerStrategy = 'analogy' | 'counterexample' | 'debate' | 'encourage';

/**
 * 伴学历史收集（P2-11 修复，2026-10-07，纯函数供单测）。
 *
 * 审计实证：引擎主路径 peerInput 无 peerHistory —— 4879 条伴学调用中 userPayload 含
 * 【此前伴学对话】0 条，规则 11「连续 3 问无进展即收手」的 3 问预算在主路径永不可达。
 * 取法对齐聊天路径（teaching-session-ops 的 processPeerMessage 从 peer 标记消息恢复 peerHistory），
 * 并补上引擎专有形态：
 * 引擎触发的伴学插话内嵌在老师消息的 peerMessage 旁挂字段里（见 engine 的 assistantMessage 构造）——
 * 按"伴学伙伴"单边恢复（老师原文不进伴学历史，否则会被当成伴学说过的话）。
 */
export function collectPeerHistory(
  messages: Array<{ role?: unknown; content?: unknown; peer?: unknown; peerMessage?: unknown }>
): Array<{ role: string; content: string }> {
  const history: Array<{ role: string; content: string }> = [];
  for (const item of messages || []) {
    if (!item) continue;
    if (item.peer === true) {
      history.push({ role: String(item.role), content: String(item.content || '') });
      continue;
    }
    if (item.role === 'assistant' && typeof item.peerMessage === 'string' && item.peerMessage.trim()) {
      history.push({ role: 'assistant', content: item.peerMessage });
    }
  }
  return history;
}

/**
 * 伴学策略（teaching-peer-reinforcement 规则的"手法"）由**代码**按认知层级选定。
 *
 * 断链修复（审计 §3.19 P0②）：此前两处调用都硬编码 `strategy: 'feynman'`，
 * 使 skill 规则 38「understand→类比 / apply→反例边界 / analyze+→辩论费曼」永不触发。
 * 分工与全仓一致：代码给档位/枚举，prompt 负责"怎么说"。
 *
 * P1-14 修复③（2026-10-07）：加「独立作业进行中不得给解题钥匙」代码门——
 * 老师本轮在布置独立作业/等学生作答时（判据只认 teaching-turn 的
 * control.awaitingLearnerResponse），策略一律降级为 'encourage'（纯鼓励式），
 * 不再按 cognitiveLevel 派 counterexample/debate（那正是生产实证里被递出去的解题钥匙：
 * 学生独立证明题上伴学输出「AD⊥BC→直角→与全等判定的关系」+去条件追问）。
 */
export function pickPeerStrategy(
  cognitiveLevel: unknown,
  options?: { awaitingLearnerResponse?: boolean },
): PeerStrategy {
  // 独立作业进行中：不给解题钥匙——类比是"搭桥"、反例是"边界提示"、辩论是"高阶追问"，
  // 三者都在替学生思考；只有鼓励式不触碰解法。
  if (options?.awaitingLearnerResponse === true) return 'encourage';
  const level = String(cognitiveLevel || '').trim().toLowerCase();
  if (level === 'analyze' || level === 'evaluate' || level === 'create') return 'debate';
  if (level === 'apply') return 'counterexample';
  return 'analogy'; // remember / understand / 未知：先用类比搭桥
}

/** 导出以便回归测试（§3.19 P0③：wrapup 声明了 loadIndex 均值/峰值，必须真的给） */
export function computeSessionEvidence(session: TeachingSessionRecord) {  // 排除检查点合成消息（非真实学生话语），避免污染理解/参与度统计
  const analyzedMessages = session.messages.filter((message) => !!message.analysis && !message.checkpoint);
  const avg = (values: number[]) => values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
  const understandingScores = analyzedMessages
    .map((message) => resolveUnderstandingReading(message.analysis?.understanding))
    .filter((value): value is number => value !== null);
  const engagementScores = analyzedMessages
    .map((message) => Number(message.analysis?.engagement))
    .filter((value) => Number.isFinite(value));
  // 认知负荷：teaching-wrapup 的规则声明了"loadIndex 均值与峰值"，同时补齐离散负荷档位分布（peakLoadBand / loadBandDistribution）
  const loadIndexScores = analyzedMessages
    .map((message) => Number(message.analysis?.loadIndex))
    .filter((value) => Number.isFinite(value));
  const loadBandCounts = { under: 0, flow: 0, hint: 0, overload: 0, unknown: 0 };
  let loadBandTotal = 0;
  for (const message of analyzedMessages) {
    const band: unknown = message.analysis?.loadBand;
    if (band === 'under' || band === 'flow' || band === 'hint' || band === 'overload' || band === 'unknown') {
      loadBandCounts[band] += 1;
      loadBandTotal += 1;
    }
  }
  const peakLoadBand: 'overload' | 'hint' | 'flow' | 'under' | 'unknown' | null = loadBandCounts.overload > 0
    ? 'overload'
    : loadBandCounts.hint > 0
      ? 'hint'
      : loadBandCounts.flow > 0
        ? 'flow'
        : loadBandCounts.under > 0
          ? 'under'
          : loadBandCounts.unknown > 0
            ? 'unknown'
            : null;

  const confusionCounter = new Map<string, number>();
  const cognitiveCounter = new Map<string, number>();
  const emotionalSignals = {
    positive: 0,
    neutral: 0,
    frustrated: 0,
    confused: 0,
  };

  for (const message of analyzedMessages) {
    const confusionPoints = Array.isArray(message.analysis?.confusionPoints)
      ? message.analysis?.confusionPoints
      : [];
    for (const point of confusionPoints) {
      if (!point || typeof point !== 'string') continue;
      confusionCounter.set(point, (confusionCounter.get(point) || 0) + 1);
    }

    const level = typeof message.analysis?.cognitiveLevel === 'string'
      ? message.analysis.cognitiveLevel
      : null;
    if (level) {
      cognitiveCounter.set(level, (cognitiveCounter.get(level) || 0) + 1);
    }

    const emotion = typeof message.analysis?.emotionalState === 'string'
      ? message.analysis.emotionalState
      : null;
    if (emotion === 'positive' || emotion === 'neutral' || emotion === 'frustrated' || emotion === 'confused') {
      emotionalSignals[emotion] += 1;
    }
  }

  const dominantCognitiveLevel = Array.from(cognitiveCounter.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  const lastCognitiveLevel = [...analyzedMessages].reverse().find((message) => !!message.analysis?.cognitiveLevel)?.analysis?.cognitiveLevel || null;
  const topConfusionPoints = Array.from(confusionCounter.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([label]) => label);
  const completionCandidateSeen = !!session.messages.find((message) => message.analysis?.completionCandidate === true)
    || !!(session.teachingState as Record<string, unknown> | null)?.completionCandidate;

  // 解法尝试台账（2026-09-17 起被消费；此前 teaching-turn 每轮产出 rsmAttempts 却没人读，审计 §5.2 P2 尾巴）。
  // 只取最近 5 条，交给 wrapup 做"方法层面"的整合（哪种方法有效、为什么）。
  const rsmAttempts = analyzedMessages
    .flatMap<unknown>((message) => Array.isArray(message.analysis?.rsmAttempts)
      ? message.analysis!.rsmAttempts as unknown[]
      : [])
    .filter((attempt): attempt is { method: string; outcome?: unknown; evidence?: unknown } => {
      if (!attempt || typeof attempt !== 'object') return false;
      const method = (attempt as { method?: unknown }).method;
      return typeof method === 'string' && !!method.trim();
    })
    .slice(-5)
    .map((attempt) => ({
      method: attempt.method.trim().slice(0, 200),
      outcome: typeof attempt.outcome === 'string' ? attempt.outcome.trim().slice(0, 200) : '',
      evidence: typeof attempt.evidence === 'string' ? attempt.evidence.trim().slice(0, 200) : '',
    }));

  return {
    turnCount: session.messages.filter((message) => message.role === 'user').length,
    avgUnderstanding: avg(understandingScores),
    avgEngagement: avg(engagementScores),
    dominantCognitiveLevel,
    lastCognitiveLevel,
    topConfusionPoints,
    emotionalSignals,
    completionCandidateSeen,
    avgLoadIndex: avg(loadIndexScores) === null ? null : Math.round((avg(loadIndexScores) as number) * 1000) / 1000,
    maxLoadIndex: loadIndexScores.length > 0 ? Math.round(Math.max(...loadIndexScores) * 1000) / 1000 : null,
    ...(loadBandTotal > 0 ? { peakLoadBand, loadBandDistribution: loadBandCounts } : {}),
    ...(rsmAttempts.length > 0 ? { rsmAttempts } : {}),
  };
}

/**
 * 检查点历史摘要（2026-09-17 起**被消费**；此前 `checkpointHistory` 只写不读，审计 §5.2 P2）。
 *
 * 只给模型"最近发生了什么、哪些没通过"，用于**换表征再确认**——不铺原始 20 条（噪声）。
 * 返回 null = 本节课还没有检查点记录（模型据此不改变默认行为）。
 */

/**
 * 学生侧 wrapup 投影（2026-11-24 脱敏复核）。
 *
 * 背景：`teaching_sessions.wrapup` 现在同时承载运营观测字段（影子双写、收束控制态、
 * 收束审计、运行时信封）。这些是**内部排障数据**，不应随学生端 `/sessions/:id/detail`
 * 与 `/tasks/:taskId/evaluation/latest` 一起下发；学生页面实际只消费 summary / evaluation
 * 的分数 / stateUpdate / progress。
 *
 * 保留：summary、progress、evidence、stateUpdate（完课卡长期指标）、duration、
 *       sources、evaluation 中的 sessionLss/sessionKtl/sessionLf/duration/messageCount。
 * 移除：shadowDeterministic（影子公式对比）、controlStateSnapshot（控制面）、
 *       runtimeEnvelope / finalizationAction / closureAudit（内部审计）、learner（内部节奏建议）、
 *       evaluation.metricTiers / metricEvidence / metricMetadata / reasoning / confidence（判定依据）。
 */
const STUDENT_WRAPUP_INTERNAL_KEYS = [
  'shadowDeterministic',
  'controlStateSnapshot',
  'runtimeEnvelope',
  'finalizationAction',
  'closureAudit',
  'learner',
] as const;

const STUDENT_EVALUATION_INTERNAL_KEYS = [
  'metricTiers',
  'metricEvidence',
  'metricMetadata',
  'reasoning',
  'confidence',
] as const;

export function projectWrapupForStudent<T>(wrapup: T): T {
  if (!wrapup || typeof wrapup !== 'object' || Array.isArray(wrapup)) return wrapup;
  const projected: Record<string, unknown> = { ...(wrapup as Record<string, unknown>) };
  for (const key of STUDENT_WRAPUP_INTERNAL_KEYS) delete projected[key];
  if (projected.evaluation && typeof projected.evaluation === 'object' && !Array.isArray(projected.evaluation)) {
    const evaluation = { ...(projected.evaluation as Record<string, unknown>) };
    for (const key of STUDENT_EVALUATION_INTERNAL_KEYS) delete evaluation[key];
    projected.evaluation = evaluation;
  }
  return projected as T;
}
