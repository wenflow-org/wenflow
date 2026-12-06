/**
 * 论证/分类课判定（2026-11-27 真课）：这类课的学生产出就是「句子归属」，
 * 板书一摆就是答案——整节课不建板，以纸面材料 + 对话进行。
 *
 * 独立成模块而不是挂在 teaching-visual.service：引擎侧的测试大量 mock 视觉服务，
 * 新导出会让这些 mock 在运行时变成 undefined；判定本身也不依赖视觉服务。
 *
 * 2026-12-06 架构治理（Phase 2）：新增 `resolveArgumentClassificationTask` 异步适配器，
 * 支持通过决策模型（SystemOne choice，特征开关 `TEACHING_ARGUMENT_TASK_DECISION=1`）
 * 判别是否为「句子归属/论证分类课」，拿不到判定/低置信/异常时 fail-open 退回确定性正则。
 */
import { decide, isDecisionConfigured, isDecisionEnabled } from '../decision';
import type { DecisionCallOptions, DecisionRequest, DecisionResponse } from '../decision/types';

export interface ArgumentTaskInput {
  title?: string | null;
  description?: string | null;
  material?: string | null;
  acceptanceCriteria?: string | null;
}

export interface ArgumentTaskVerdict {
  isArgumentTask: boolean;
  source: 'decision' | 'pattern';
  confidence?: number;
}

export interface ArgumentTaskResolveOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  decideImpl?: (
    request: DecisionRequest,
    options?: DecisionCallOptions
  ) => Promise<Pick<DecisionResponse, 'answers' | 'model' | 'provider'>>;
}

const DECISION_CONFIDENCE_MIN = 0.75;
const DEFAULT_TIMEOUT_MS = 1800;

export function isArgumentClassificationTask(input: ArgumentTaskInput): boolean {
  const text = [input.title, input.description, input.material, input.acceptanceCriteria]
    .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
    .join('\n');
  if (!text) return false;
  const hasArgumentVocab = /(前提|结论|论证|理由|支撑)/.test(text);
  const asksIdentify = /(哪一?句|指出|判断|分清|拆|辨认)/.test(text);
  return hasArgumentVocab && asksIdentify;
}

/**
 * 决策模型优先、词面兜底的论证/分类课判别（Strict Fail-Open）。
 * 仅当 `TEACHING_ARGUMENT_TASK_DECISION=1` 或显式注入 `options.decideImpl` 时调用决策模型。
 */
export async function resolveArgumentClassificationTask(
  input: ArgumentTaskInput,
  options?: ArgumentTaskResolveOptions,
): Promise<ArgumentTaskVerdict> {
  const fallback = () => ({
    isArgumentTask: isArgumentClassificationTask(input),
    source: 'pattern' as const,
  });

  const text = [input.title, input.description, input.material, input.acceptanceCriteria]
    .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
    .join('\n')
    .slice(0, 1200);
  if (!text) return fallback();

  const useDecision = Boolean(options?.decideImpl)
    || (process.env.TEACHING_ARGUMENT_TASK_DECISION === '1' && isDecisionEnabled() && isDecisionConfigured());
  if (!useDecision) return fallback();

  const decideFn = options?.decideImpl ?? decide;
  try {
    const response = await decideFn(
      {
        state: {
          title: input.title ?? '',
          description: input.description ?? '',
          acceptanceCriteria: input.acceptanceCriteria ?? '',
          materialPreview: (input.material ?? '').slice(0, 600),
        },
        questions: {
          argument_classification: {
            type: 'choice',
            question: '这节课的核心学生产出是否主要是「辨认/归类句子角色（如区分哪句是前提、哪句是结论或支撑理由）」？',
            instructions: '若学生任务本质是句子归属/论证结构辨认（画板书结构图会直接泄露答案），选 yes；否则（概念讲解、算式推导、实验对照、代码/写作等）选 no。',
            criteria: {
              yes: '核心产出是句子归类或前提/结论/论证角色辨认',
              no: '非句子归属辨认任务，可正常使用板书辅助教学',
            },
          },
        },
      },
      { timeoutMs: options?.timeoutMs ?? DEFAULT_TIMEOUT_MS, signal: options?.signal },
    );
    const ans = response?.answers?.argument_classification;
    const choice = typeof ans?.choice === 'string' ? ans.choice : '';
    const probs = ans?.probabilities && typeof ans.probabilities === 'object'
      ? Object.values(ans.probabilities).map(Number).filter(Number.isFinite)
      : [];
    const confidence = probs.length > 0
      ? Math.max(...probs)
      : (typeof ans?.confidence === 'number' && Number.isFinite(ans.confidence) ? ans.confidence : 0);

    if ((choice === 'yes' || choice === 'no') && confidence >= DECISION_CONFIDENCE_MIN) {
      return {
        isArgumentTask: choice === 'yes',
        source: 'decision',
        confidence: Number(confidence.toFixed(3)),
      };
    }
    return fallback();
  } catch {
    return fallback();
  }
}
