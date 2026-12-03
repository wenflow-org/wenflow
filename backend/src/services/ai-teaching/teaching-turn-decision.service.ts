/**
 * 教学回合辅助决策裁判（System One，可选能力）。
 *
 * 1) judgeWarmupRecallByDecisionModel：当主教学模型在学生作答旧概念温故后
 *    忘记填 `control.warmupOutcomes` 时，用一次轻量 choice 判定补回 recall（unaided|with-hint|failed），
 *    避免 FSRS 丢样本。
 * 2) judgeTurnAffectAndLoadByDecisionModel：对本轮学习者情绪（emotionalState）与
 *    负荷档位（loadBand）做异构独立判定，供需要消除主模型自判偏差的路径复用。
 *
 * 未启用、未配置、低置信度或异常一律返回 null，绝不阻塞主教学链路。
 */
import { decide, isDecisionConfigured, isDecisionEnabled } from '../decision';
import type { DecisionCallOptions, DecisionRequest, DecisionResponse } from '../decision/types';
import { fallbackOf, gateVerdict, recordGateTelemetry } from '../gates';

export type WarmupRecallChoice = 'unaided' | 'with-hint' | 'failed';
export type TurnEmotionalChoice = 'positive' | 'neutral' | 'frustrated' | 'confused' | 'bored';
export type TurnLoadBandChoice = 'under' | 'flow' | 'hint' | 'overload' | 'unknown';

const WARMUP_RECALL_CHOICES = new Set<string>(['unaided', 'with-hint', 'failed']);
const EMOTIONAL_CHOICES = new Set<string>(['positive', 'neutral', 'frustrated', 'confused', 'bored']);
const LOAD_BAND_CHOICES = new Set<string>(['under', 'flow', 'hint', 'overload', 'unknown']);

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

export async function judgeTurnAffectAndLoadByDecisionModel(
  input: {
    learnerMessage: string;
    recentMessages?: Array<{ role: string; content: string }>;
  },
  options: {
    timeoutMs?: number;
    decideImpl?: (
      request: DecisionRequest,
      callOptions?: DecisionCallOptions,
    ) => Promise<Pick<DecisionResponse, 'answers' | 'model' | 'provider'>>;
  } = {},
): Promise<{
  emotionalState: TurnEmotionalChoice;
  loadBand: TurnLoadBandChoice;
  confidence: number;
} | null> {
  if (!String(input.learnerMessage || '').trim()) return null;
  if (!options.decideImpl && (!isDecisionEnabled() || !isDecisionConfigured())) {
    const fb = !isDecisionEnabled() ? 'disabled' : 'not-configured';
    recordGateTelemetry(
      gateVerdict({ gate: 'teaching-turn-affect-load-decision', action: 'pass', confidence: 0, reason: fb, fallback: fb }),
    );
    return null;
  }

  const startedAt = Date.now();
  const callDecide = options.decideImpl
    ?? ((req: DecisionRequest, callOpts?: DecisionCallOptions) => decide(req, callOpts));
  const recent = (input.recentMessages || [])
    .slice(-4)
    .map((m) => `${m.role === 'user' ? '学生' : '教师'}: ${String(m.content || '').slice(0, 160)}`)
    .join('\n');
  const state = [recent ? `最近上下文：\n${recent}` : '', `学生本轮消息：${String(input.learnerMessage).slice(0, 350)}`]
    .filter(Boolean)
    .join('\n');

  try {
    const response = await callDecide(
      {
        state,
        questions: {
          emotionalState: {
            type: 'choice',
            question: '学生本轮的情绪状态最接近哪一项？',
            criteria: {
              positive: '积极投入、有成就感或主动探索',
              neutral: '平稳正常，无明显情绪波动',
              frustrated: '明显受挫、烦躁或想放弃',
              confused: '困惑卡住、没听懂但仍在尝试',
              bored: '敷衍、走神或觉得太简单无聊',
            },
          },
          loadBand: {
            type: 'choice',
            question: '学生当前的认知负荷档位属于哪一档？',
            criteria: {
              under: '负荷偏低，明显游刃有余或觉得太慢',
              flow: '处于心流区，难度与支架匹配良好',
              hint: '有一定吃力，需要适当提示或拆小步',
              overload: '明显过载，多处卡顿或信息量超出承受',
              unknown: '消息过短或缺乏可观测认知信号',
            },
          },
        },
      },
      options.timeoutMs ? { timeoutMs: options.timeoutMs } : undefined,
    );

    const emo = response?.answers?.emotionalState;
    const load = response?.answers?.loadBand;
    if (
      typeof emo?.choice !== 'string' || !EMOTIONAL_CHOICES.has(emo.choice)
      || typeof load?.choice !== 'string' || !LOAD_BAND_CHOICES.has(load.choice)
    ) {
      recordGateTelemetry({
        ...gateVerdict({ gate: 'teaching-turn-affect-load-decision', action: 'pass', confidence: 0, fallback: 'error', reason: 'invalid-choice' }),
        latencyMs: Date.now() - startedAt,
      });
      return null;
    }

    const confs = [emo.confidence, load.confidence].filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const confidence = confs.length > 0 ? confs.reduce((s, v) => s + v, 0) / confs.length : 0.75;
    recordGateTelemetry({
      ...gateVerdict({
        gate: 'teaching-turn-affect-load-decision',
        action: 'pass',
        confidence,
        reason: `${emo.choice}|${load.choice}`,
      }),
      latencyMs: Date.now() - startedAt,
    });
    return {
      emotionalState: emo.choice as TurnEmotionalChoice,
      loadBand: load.choice as TurnLoadBandChoice,
      confidence,
    };
  } catch (error) {
    recordGateTelemetry({
      ...gateVerdict({
        gate: 'teaching-turn-affect-load-decision',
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
