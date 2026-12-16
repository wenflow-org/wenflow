/**
 * 教学策略归一化工具。
 *
 * 原 `skills/teaching-strategy-selector` 已正式退役（code-only LLM skill 身份注销），
 * 其确定性纯函数由 teaching-turn 直接消费，随退役收拢到此处。
 */

const ALLOWED_PEDAGOGY_STRATEGIES = ['explain', 'demonstrate', 'scaffold', 'drill', 'diagnose', 'feedback', 'motivate', 'reflect'] as const
type AllowedPedagogyStrategy = typeof ALLOWED_PEDAGOGY_STRATEGIES[number]

const STRATEGY_ALIAS_CONFIG: Record<string, string> = {
  explanation: 'explain', explaination: 'explain',
  example: 'demonstrate', examples: 'demonstrate', workexample: 'demonstrate', 'worked-example': 'demonstrate',
  scaffolding: 'scaffold', scaffolded: 'scaffold', coaching: 'scaffold',
  practice: 'drill', retrieval: 'drill', 'retrieval-practice': 'drill',
  diagnosis: 'diagnose', diagnostic: 'diagnose',
  correction: 'feedback',
  encourage: 'motivate', encouragement: 'motivate',
  reflection: 'reflect', reflective: 'reflect',
}

const FALLBACK_STRATEGY_CONFIG: Record<string, string[]> = {
  factual: ['explain', 'drill'],
  conceptual: ['explain', 'scaffold'],
  procedural: ['demonstrate', 'scaffold'],
  metacognitive: ['reflect', 'diagnose'],
  default: ['explain'],
}

export function getFallbackStrategies(knowledgeType?: string): string[] {
  if (knowledgeType && FALLBACK_STRATEGY_CONFIG[knowledgeType]) {
    return FALLBACK_STRATEGY_CONFIG[knowledgeType]
  }
  return FALLBACK_STRATEGY_CONFIG.default
}

export function normalizeStrategy(value?: string): AllowedPedagogyStrategy | null {
  if (typeof value !== 'string') return null
  const normalized = value.trim().toLowerCase()
  if (STRATEGY_ALIAS_CONFIG[normalized]) return STRATEGY_ALIAS_CONFIG[normalized] as AllowedPedagogyStrategy
  return (ALLOWED_PEDAGOGY_STRATEGIES as readonly string[]).includes(normalized)
    ? normalized as AllowedPedagogyStrategy
    : null
}
