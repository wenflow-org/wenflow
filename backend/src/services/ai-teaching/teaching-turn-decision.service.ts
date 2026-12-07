/**
 * 教学回合辅助决策裁判（System One，可选能力）。
 *
 * judgeWarmupRecallByDecisionModel：当主教学模型在学生作答旧概念温故后
 * 忘记填 `control.warmupOutcomes` 时，用一次轻量 choice 判定补回 recall（unaided|with-hint|failed），
 * 避免 FSRS 丢样本。
 *
 * 未启用、未配置、低置信度或异常一律返回 null，绝不阻塞主教学链路。
 *
 * 2026-12-07：删除零调用的 `judgeTurnAffectAndLoadByDecisionModel`（情绪与负荷独立判）。
 * 线上情绪/负荷实际由 teaching-turn 本轮 `analysis` + `teaching-classroom-flow` 的阶段机消费；
 * 该独立判定门从未接入任何调用方，保留只会让门禁面板显示一道永远 idle 的假门。
 */
import { decide, isDecisionConfigured, isDecisionEnabled } from '../decision';
import type { DecisionCallOptions, DecisionRequest, DecisionResponse } from '../decision/types';
import { fallbackOf, gateVerdict, recordGateTelemetry } from '../gates';

export type WarmupRecallChoice = 'unaided' | 'with-hint' | 'failed';

const WARMUP_RECALL_CHOICES = new Set<string>(['unaided', 'with-hint', 'failed']);

export async function judgeWarmupRecallByDecisionModel(
  input: {
    conceptName: string;
    teacherPrompt: string;
    learnerReply: string;
  },
  options: {
    timeoutMs?: number;
    decideImpl?: (
      request: DecisionRequest,
      callOptions?: DecisionCallOptions,
    ) => Promise<Pick<DecisionResponse, 'answers' | 'model' | 'provider'>>;
  } = {},
): Promise<WarmupRecallChoice | null> {
  if (!String(input.learnerReply || '').trim()) return null;
  if (!options.decideImpl && (!isDecisionEnabled() || !isDecisionConfigured())) {
    const fb = !isDecisionEnabled() ? 'disabled' : 'not-configured';
    recordGateTelemetry(
      gateVerdict({ gate: 'teaching-warmup-recall-decision', action: 'pass', confidence: 0, reason: fb, fallback: fb }),
    );
    return null;
  }

  const startedAt = Date.now();
  const callDecide = options.decideImpl
    ?? ((req: DecisionRequest, callOpts?: DecisionCallOptions) => decide(req, callOpts));
  const state = [
    `待回捞旧概念：${input.conceptName}`,
    `教师提问/提示：${String(input.teacherPrompt || '').slice(0, 300)}`,
    `学生最新回复：${String(input.learnerReply || '').slice(0, 350)}`,
  ].join('\n');

  try {
    const response = await callDecide(
      {
        state,
        questions: {
          recall: {
            type: 'choice',
            question: `针对旧概念「${input.conceptName}」，学生这次回忆提取的表现属于哪一档？`,
            criteria: {
              unaided: '学生不靠提示独立准确回忆并说清了该旧概念',
              'with-hint': '学生在教师提示或半引导下才想起或答出该概念',
              failed: '学生未能回忆起或答错了该旧概念',
            },
          },
        },
      },
      options.timeoutMs ? { timeoutMs: options.timeoutMs } : undefined,
    );
    const ans = response?.answers?.recall;
    const choice = ans?.choice;
    const confidence = typeof ans?.confidence === 'number' && Number.isFinite(ans.confidence) ? ans.confidence : 0;
    if (typeof choice !== 'string' || !WARMUP_RECALL_CHOICES.has(choice) || confidence < 0.70) {
      recordGateTelemetry({
        ...gateVerdict({
          gate: 'teaching-warmup-recall-decision',
          action: 'pass',
          confidence,
          reason: typeof choice === 'string' && WARMUP_RECALL_CHOICES.has(choice) ? 'low-confidence' : 'invalid-choice',
        }),
        latencyMs: Date.now() - startedAt,
      });
      return null;
    }

    recordGateTelemetry({
      ...gateVerdict({
        gate: 'teaching-warmup-recall-decision',
        action: 'pass',
        confidence,
        reason: `recall:${choice}`,
      }),
      latencyMs: Date.now() - startedAt,
    });
    return choice as WarmupRecallChoice;
  } catch (error) {
    recordGateTelemetry({
      ...gateVerdict({
        gate: 'teaching-warmup-recall-decision',
        action: 'pass',
        confidence: 0,
        fallback: fallbackOf(error),
        reason: error instanceof Error ? error.message.slice(0, 120) : String(error),
      }),
      latencyMs: Date.now() - startedAt,
    });
    return null;
  }
}