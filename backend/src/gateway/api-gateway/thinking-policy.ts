/**
 * 思考字段构造策略（能力驱动 + 预算分离）。
 *
 * 设计依据：doc/architecture/MODEL_GATEWAY_DESIGN.md §4.4
 * - 只有模型能力声明 `supportsThinking` 才发 `thinking`
 * - `reasoning_effort` 按逐模型声明的挡位放行：注册表里 `reasoningEfforts` 写的是哪个词，
 *   发出去的就是哪个词（平台不翻译、不改写、不按自己的词表卡）。上游各家强度词表并不一致
 *   （有的 minimal/low/medium/high，有的只有 low/high，有的用自家词），所以「认哪些词」
 *   这件事只能在注册表里逐模型声明；没声明的那一档静默丢。
 * - 把「输出预算」与「推理预留」分离（2026-12-15 修订）：
 *   只要本次请求仍可能产生推理 token，最终 max_tokens = 声明输出 + reasoningReserveTokens
 *   （不超过模型硬上限）。「可能推理」= supportsThinking 且不满足「显式关闭且上游真的能关」：
 *     · thinkingMode === 'enabled'：思考；
 *     · thinkingMode === 'default' / 未声明：跟随上游，muse / agnes-2.5 这类默认就思考的模型
 *       在低预算下会把 reasoning 吃满、正文为空（LP-2），因此同样预留；
 *     · thinkingMode === 'disabled' 且 canDisableThinking === false：上游忽略 disabled、
 *       仍会推理（LP-5），照常预留预算，并且不再发无效的 thinking:{type:'disabled'}；
 *     · thinkingMode === 'disabled' 且模型能关思考：不预留、不发 effort。
 *
 * 纯函数，不访问 DB、不改入参，便于单测与在 admin「生效配置」中复用预览。
 */
import { getModelDefinition } from '../../config/models.config';
import { resolveModelPreset } from '../../config/model-presets';

export type ThinkingMode = 'enabled' | 'disabled' | 'default' | null | undefined;
export type ReasoningEffort = string | null | undefined;

export interface ThinkingPolicyInput {
  modelId: string;
  thinkingMode?: ThinkingMode;
  reasoningEffort?: ReasoningEffort;
  /** 调用方已声明的输出预算 */
  maxTokens?: number;
}

export interface ThinkingPolicyResult {
  thinking?: { type: 'enabled' | 'disabled' };
  reasoningEffort?: string;
  /** 预算分离后的最终 max_tokens；未变化时该字段不出现 */
  maxTokens?: number;
}

export function buildThinkingPolicy(input: ThinkingPolicyInput): ThinkingPolicyResult {
  const model = getModelDefinition(input.modelId) ?? resolveModelPreset(input.modelId);
  const result: ThinkingPolicyResult = {};

  // 模型不支持思考：thinking / reasoning_effort 一律不发
  if (!model?.supportsThinking) return result;

  // 上游是否真的执行 thinking:{type:'disabled'}（未声明 = 历史行为：能关）
  const disableHonored = model.canDisableThinking !== false;
  const explicitMode = input.thinkingMode === 'enabled' || input.thinkingMode === 'disabled'
    ? input.thinkingMode
    : null;

  if (explicitMode === 'enabled') {
    result.thinking = { type: 'enabled' };
  } else if (explicitMode === 'disabled' && disableHonored) {
    result.thinking = { type: 'disabled' };
  }
  // explicitMode === 'disabled' && !disableHonored：模型关不掉思考 → 不发 disabled
  // （上游接受该字段但仍推理；发了只会让人误以为已关闭，见 LP-5）。

  // 挡位放行：既要模型声明了支持，也要这一档确实落在它声明的集合里
  const declaredEfforts = model.reasoningEfforts ?? [];
  if (
    input.thinkingMode !== 'disabled'
    && input.reasoningEffort
    && declaredEfforts.includes(input.reasoningEffort)
  ) {
    result.reasoningEffort = input.reasoningEffort;
  }

  // 预算分离：只要本次请求仍可能产生推理 token，就为推理预留额外预算，
  // 避免推理吃光输出预算导致 content 为空。default 模式也可能思考（LP-2）；
  // 声明 canDisableThinking:false 的模型即使传 disabled 也照样思考（LP-5）。
  const mayReason = explicitMode !== 'disabled' || !disableHonored;
  if (mayReason && typeof input.maxTokens === 'number') {
    const reserve = model.reasoningReserveTokens ?? 0;
    if (reserve > 0) {
      const desired = input.maxTokens + reserve;
      result.maxTokens = model.maxOutputTokens !== undefined
        ? Math.min(desired, model.maxOutputTokens)
        : desired;
    }
  }

  return result;
}
