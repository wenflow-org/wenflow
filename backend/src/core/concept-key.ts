/**
 * 概念键机械归一化与占位键识别（跨域共享纯函数）。
 *
 * 2026-12-29 结构治理：从 `services/memory/concept-key.ts` 下沉到 `core/concept-key.ts`，
 * 消除 `learner / learning / ai-teaching -> memory` 的共享原语跨域耦合。
 * `services/memory/concept-key.ts` 与 `services/memory/memory-trace.service.ts` 保留 re-export 兼容。
 *
 * 规则（幂等）：压缩空白 → 去引号 → 去冒号后的解释性从句 → 去尾部标点。
 * 边界：这是**文本清洗，不是身份解析**——语义近义（"回来后第一眼交给书" vs
 * "回来后第一眼第一手交给已翻开的书"）只有 LLM 能做，留给 ConceptConsolidatorService 的建议。
 */
export function normalizeConceptKey(raw: unknown): string {
  const original = String(raw ?? '').trim();
  if (!original) return '';
  let s = original.replace(/\s+/g, ' ');
  // 引号只是强调：去掉才能合并「靠「动作先发生」取胜」与「靠动作先发生取胜」
  s = s.replace(/[「」『』"'“”‘’]/g, '');
  // 冒号后多为模型的解释性从句（主体至少 4 字才截），只保留冒号前的主体
  const colon = s.search(/[：:]/);
  if (colon >= 4) s = s.slice(0, colon);
  // 去尾部标点/破折号
  s = s.replace(/[。．.，,、；;！!？?~～\-—…\s]+$/g, '');
  return s.trim() || original;
}

/**
 * 路径生成骨架的 `concept-N` 序号占位（path-generation.core.ts 的 `concept-${index+1}`）。
 *
 * #109：这是**路径内局部序号**，不是概念身份。模型把骨架原文回填进
 * ktEstimate.conceptKey 时，写入侧会按文本名新建 concepts / memory_traces 行——
 * 历史 36 条 concept-N 痕迹全部 source=kt-estimate 可证。
 * 定义点统一收口到 `core/concept-key.ts`；`ai-teaching/checkpoint-shared.ts` 与
 * `services/memory/concept-key.ts` 保留 re-export 兼容既有 import。
 */
const PLACEHOLDER_CONCEPT_KEY_PATTERN = /^concept-\d+$/i;

export function isPlaceholderConceptKey(key: unknown): boolean {
  return typeof key === 'string' && PLACEHOLDER_CONCEPT_KEY_PATTERN.test(key.trim());
}
