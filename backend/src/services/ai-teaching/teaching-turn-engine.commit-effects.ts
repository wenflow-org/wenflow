import { logger } from '../../utils/logger';
import { enqueueSchemaHypothesisDetection, shouldDetectSchemaHypothesis } from './teaching-schema-hypothesis';
import { } from './KnowledgeStateService';
import { memoryTraceService } from '../memory/memory-trace.service';
import { recordMisconceptions, rerouteMisconceptionConceptKey } from '../learner/misconception-ledger.service';
import { resolveCheckpointConceptAttribution, type CheckpointConceptAttribution } from './checkpoint-shared';
import type { TeachingSessionRecord } from './TeachingSessionRepository';
import type { TeachingTurnOutput } from '../../skills/teaching-turn';
import type { TeachingPrecheck } from './teaching-precheck.service';

import { enqueueTurnObservation } from './teaching-observer.service';

interface CommitSideEffectsContext {
  sessionId: string;
  session: TeachingSessionRecord;
  message: string;
  options: { checkpointId?: string | null };
  context: { taskMode?: string | null };
  isResumeContinue: boolean;
  submittedCheckpoint: {
    conceptKey?: string | null;
    conceptName?: string | null;
    conceptSource?: 'derived' | null;
  } | null;
  effectiveLearnerMessage: string;
  assistantMessage: { content?: string | null } | null | undefined;
  boardForTurn: { figure?: unknown } | null | undefined;
  teachingOutput: TeachingTurnOutput;
  effectiveTeachingOutput: TeachingTurnOutput;
  schemaHypothesis?: unknown;
  checkpointCandidate?: unknown;
  exitTicketGradedThisTurn?: boolean;
  exitTicketState?: { status?: string; conceptName?: string; judgedBy?: string } | null;
  /** 本回合 precheck（visuals/context 阶段已得到）；schema-hypothesis 命中时直接复用。 */
  precheck?: TeachingPrecheck | null;
}

export async function runCommitSideEffects(
  ctx: Record<string, unknown>,
  baseResult: Record<string, unknown>,
): Promise<void> {
  const typedCtx = ctx as unknown as CommitSideEffectsContext;
  const baseRevision = baseResult.revision as number;
  const baseAiResponse = baseResult.aiResponse as string;
  const { sessionId, session, message, options, context, isResumeContinue, submittedCheckpoint, effectiveLearnerMessage, assistantMessage, teachingOutput, effectiveTeachingOutput, boardForTurn } = typedCtx;
  const schemaHypothesis = typedCtx.schemaHypothesis as { active: boolean; sinceMessages?: number } | undefined;
  const checkpointCandidate = typedCtx.checkpointCandidate;
    // 回合提交后异步判定「学员是否在要求改结构」（2026-12-04 路线 A）：不 await、不阻塞回复；
    // 命中结果由下一回合取走。判定时机（假设态已生效 / 本轮有检查点 → 跳过）见 shouldDetectSchemaHypothesis。
    if (shouldDetectSchemaHypothesis(schemaHypothesis, !!checkpointCandidate)) {
      enqueueSchemaHypothesisDetection({
        sessionId,
        revision: session.revision + 1,
        learnerMessage: String(effectiveLearnerMessage || message || ''),
        teacherReply: String(assistantMessage?.content || ''),
        boardPresent: !!boardForTurn?.figure,
        preTurnPrecheck: typedCtx.precheck ?? null,
      });
    }

    // 误解台账（G-R-R Phase 2）：异步记录本轮结构化误解，best-effort 不阻断回合。
    // 失败路由占位键治理（F1 修复轮 c，R2 复现 concept-1/concept-2 占位入账）：模型给的
    // conceptKey 是路径骨架 concept-N 占位时改挂检查点归属键（发出时带上的当前教学点概念；
    // 无检查点回合退到当前教学点），真键原样，无归属可挂 → 丢弃（宁缺勿错挂）。
    // 本回合的概念归属（检查点归属优先，无检查点回落到当前教学点）：误解与 ktEstimate
    // 两条写入通道共用——占位键的改挂目标必须同源，否则同一回合两处落到不同概念。
    const checkpointConceptAttribution: CheckpointConceptAttribution | null = (submittedCheckpoint?.conceptKey
      ? {
          conceptName: submittedCheckpoint.conceptName ?? '',
          conceptKey: submittedCheckpoint.conceptKey,
          conceptSource: submittedCheckpoint.conceptSource ?? ('derived' as const),
        }
      : resolveCheckpointConceptAttribution(effectiveTeachingOutput.knowledge.currentPoint));
    const justPassedExitTicketKey = typedCtx.exitTicketGradedThisTurn
      && typedCtx.exitTicketState?.status === 'passed'
      && typedCtx.exitTicketState?.judgedBy !== 'model-reference'
      && typeof typedCtx.exitTicketState?.conceptName === 'string'
      ? typedCtx.exitTicketState.conceptName.trim().toLowerCase()
      : null;
    const misconceptions = teachingOutput.analysis?.misconceptions;
    if (Array.isArray(misconceptions) && misconceptions.length > 0) {
      const filteredMisconceptions = misconceptions.map((m) => ({
        conceptKey: rerouteMisconceptionConceptKey(m.conceptKey, checkpointConceptAttribution) || '',
        hypothesis: m.hypothesis,
        canonicalLabel: m.canonicalLabel ?? null,
        confidence: m.confidence,
        evidence: m.evidence,
        status: m.status,
      })).filter((m) => m.conceptKey && m.hypothesis && (
        !justPassedExitTicketKey || m.conceptKey.trim().toLowerCase() !== justPassedExitTicketKey
      ));
      if (filteredMisconceptions.length > 0) {
        void recordMisconceptions(session.userId, sessionId, filteredMisconceptions);
      }
    }

    // θ−d EMA：ktEstimate 跨会话滑动平均（α=0.2），best-effort 不阻断回合
    // #94：kcId（模型从 scenario.taskKcs 回填的稳定键）随行透传——写入侧优先按它锚定概念身份，
    // 未命中/缺失回落自由文本名（见 memory-trace.service resolveConceptIdSafe）。
    const ktConceptMastery = teachingOutput.analysis?.ktEstimate?.conceptMastery;
    if (Array.isArray(ktConceptMastery) && ktConceptMastery.length > 0) {
      // #109：模型把路径骨架 concept-N 回填进 conceptKey 时，与误解台账同口径改挂本回合
      // 概念归属；无归属可挂 → 丢弃（宁缺勿错挂）。此前原样透传 → 写入侧按文本名
      // 新建 concepts/memory_traces（历史 36 条 kt-estimate 痕迹的生成侧根因）。
      const ktItems = ktConceptMastery.flatMap((c) => {
        const conceptKey = rerouteMisconceptionConceptKey(c.conceptKey, checkpointConceptAttribution);
        if (!conceptKey) return [];
        return [{
          conceptKey,
          ...(typeof c.kcId === 'string' && c.kcId.trim() ? { kcId: c.kcId.trim() } : {}),
          mastery: c.mastery,
          // #133（2026-10-22）：模型自报证据窗（skill 侧已截 200 字）随行透传落
          // memory_traces.ktEvidence——此前在此被丢弃，事后检查器只能拿二手转述核对。
          ...(typeof c.evidence === 'string' && c.evidence.trim() ? { evidence: c.evidence.trim() } : {}),
        }];
      });
      if (ktItems.length > 0) {
        void memoryTraceService.applyKtEstimate(session.userId, ktItems, session.learningPathId ?? null).catch((error) => {
          logger.warn('[AITeachingCoordinator] ktEstimate EMA 回写失败', { error: error instanceof Error ? error.message : String(error) });
        });
      }
    }

    // 课堂回合旁路观测（2026-11-30 teaching-observer shadow）：提交成功后才入队且不 await——
    // 跳过判据/超时/幂等/落库全在服务内，失败只 warn；回合时延与教学行为不受影响，
    // 结果另表落库、不写 teachingState（那是整包 JSON + operationId 门禁）。
    enqueueTurnObservation({
      sessionId,
      revision: baseRevision,
      learnerMessage: message,
      teacherReply: baseAiResponse,
      priorMessages: session.messages,
      taskMode: context.taskMode ?? null,
      isResumeContinue,
      isCheckpointSubmit: Boolean(options.checkpointId),
    });
}
