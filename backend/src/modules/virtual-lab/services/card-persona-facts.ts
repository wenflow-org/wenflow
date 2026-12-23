/**
 * 卡详情「人设键值面」（2026-12-01 从 card-import.service 抽出）。
 *
 * 根字段优先、personaSeed 兜底——画像页（VirtualProfile.vue 读 profile 根级
 * background/corePersonality/…）与本页必须给同一事实。存量卡两族形状：批量导入卡整套人设
 * 写在 profile 根（personaSeed 仅 {nickname}）；卡库导入卡（cardToProfile 经 normalizeProfileShape）
 * 落在 personaSeed。两族都读才不丢人设；兜底只补根级缺失的键。
 */
export interface PersonaFact {
  label: string;
  value: string;
}

const PERSONA_FACT_LABELS: Record<string, string> = {
  background: '背景',
  availableTime: '可用时间',
  cognitiveLoadTolerance: '认知负荷容忍',
  learningStylePreference: '学习风格偏好',
  learningStyle: '学习风格',
  motivation: '动机',
  motivationType: '动机类型',
  motivationOrientation: '动机取向',
  familyEnvironment: '家庭环境',
  techComfort: '技术熟练度',
  digitalLiteracy: '数字素养',
  profession: '职业',
  occupation: '职业',
  education: '教育背景',
  age: '年龄',
  gender: '性别',
  location: '所在地',
  corePersona: '核心人设',
  corePersonality: '核心性格',
  emotionalBaseline: '情绪基线',
  helpSeekingPattern: '求助模式',
  adversarialPattern: '抗辩模式',
  selfAwarenessPattern: '自我认知模式',
  planningFollowThrough: '计划执行力',
  overloadReaction: '过载反应',
  memoryRepairPattern: '记忆修复模式',
  behavioralProfileSummary: '行为档案',
  metacognitiveProfile: '元认知档案',
  selfRegulationStyle: '自我调节风格',
  priorAttempts: '既往尝试',
  communicationStyle: '沟通风格',
  resiliencePattern: '复原力模式',
};

/**
 * 人设键值面不入的键：展示位单列（scenarioCard/nickname/nameHint）、故事池，以及卡库元数据。
 * 元数据含 scenarioCard 的根级扁平镜像（domain/intentType/schoolAnchor/sourceRef/scenarioOrigin
 * ——批量导入族把故事卡字段平铺在根级）与导入时间戳：这些在「概览」「故事池」已有专属展示位，
 * 混进人设面只会重复且淹没真正的人设字段。learningGoal 同样剔除：卡详情的「学习目标」行
 * （goal=profile 列）已是更完整版本（列带期限后缀，如「…（自定义期限）」），seed 内嵌版本更短。
 */
const PERSONA_FACT_SKIP_KEYS = new Set([
  'scenarioCard', 'nickname', 'nameHint', 'storyPool',
  'cardKey', 'cardVersion', 'importedAt', 'isSyntheticSource', 'personaSeed',
  'domain', 'intentType', 'schoolAnchor', 'sourceRef', 'scenarioOrigin', 'learningGoal',
]);

export function buildPersonaFacts(
  profile: Record<string, unknown>,
  seed: Record<string, unknown>,
): PersonaFact[] {
  const merged: Array<[string, unknown]> = [];
  const seen = new Set<string>();
  for (const [k, v] of Object.entries(profile)) {
    if (PERSONA_FACT_SKIP_KEYS.has(k)) continue;
    seen.add(k);
    merged.push([k, v]);
  }
  for (const [k, v] of Object.entries(seed)) {
    if (seen.has(k) || PERSONA_FACT_SKIP_KEYS.has(k)) continue;
    merged.push([k, v]);
  }
  /* 派生别名去重（2026-12-01 走查）：persona-designer 会用默认值把
     metacognitiveProfile 补成 selfAwarenessPattern、selfRegulationStyle 补成
     planningFollowThrough，两对字段值一字不差却各占一行。只压「值相同的派生别名」，
     模型真的写出不同内容时仍保留。 */
  const DERIVED_ALIAS: Record<string, string> = {
    metacognitiveProfile: 'selfAwarenessPattern',
    selfRegulationStyle: 'planningFollowThrough',
  };
  const valueByKey = new Map<string, string>();
  for (const [k, v] of merged) {
    if (v == null || typeof v === 'object') continue;
    const value = String(v).trim();
    if (value) valueByKey.set(k, value);
  }
  const facts: PersonaFact[] = [];
  const rawByKey = new Map<string, unknown>();
  for (const [k, v] of merged) {
    rawByKey.set(k, v);
    if (v == null || typeof v === 'object') continue;
    const value = String(v).trim();
    if (!value) continue;
    const aliasOf = DERIVED_ALIAS[k];
    if (aliasOf && value === valueByKey.get(aliasOf)) continue;
    facts.push({ label: PERSONA_FACT_LABELS[k] || k, value: value.length > 200 ? `${value.slice(0, 200)}…` : value });
  }

  const TRAIT_DIM_LABELS: Record<string, string> = {
    verbosity: '话量',
    enthusiasm: '热情',
    confusionStyle: '困惑表达',
    patience: '耐心',
    questionStyle: '提问方式',
    emotionalRange: '情绪幅度',
  };
  const TRAIT_VAL_LABELS: Record<string, string> = {
    terse: '简短', normal: '适中', verbose: '详细',
    low: '低', high: '高',
    direct: '直说', hinting: '含蓄暗示',
    none: '几乎不问', clarifying: '澄清追问', challenging: '质疑挑刺',
    flat: '平静', moderate: '适度', expressive: '外露',
  };
  const traits = rawByKey.get('personalityTraits');
  if (traits && typeof traits === 'object' && !Array.isArray(traits)) {
    const parts = Object.entries(traits as Record<string, unknown>)
      .map(([k, v]) => {
        const dk = TRAIT_DIM_LABELS[k];
        const dv = TRAIT_VAL_LABELS[String(v || '')] || String(v || '');
        return dk && dv ? `${dk}·${dv}` : '';
      })
      .filter(Boolean);
    if (parts.length) {
      facts.push({ label: '表达与性格六维', value: parts.join(' / ') });
    }
  }

  const ARRAY_FACT_LABELS: Array<[string, string]> = [
    ['knownConcepts', '已有基础'],
    ['struggleConcepts', '卡点概念'],
    ['failurePatterns', '典型踩坑模式'],
    ['voiceSamples', '口语原话样本'],
  ];
  for (const [key, label] of ARRAY_FACT_LABELS) {
    const val = rawByKey.get(key);
    if (!Array.isArray(val) || !val.length) continue;
    const items = val.map((x) => String(x || '').trim()).filter(Boolean);
    if (!items.length) continue;
    const joined = key === 'voiceSamples'
      ? items.map((s) => `「${s}」`).join('  ')
      : items.join(' · ');
    facts.push({ label, value: joined.length > 260 ? `${joined.slice(0, 260)}…` : joined });
  }
  return facts;
}
