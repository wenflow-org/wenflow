/**
 * 学员可见文案归一（2026-12-22 R19）。
 *
 * 背景：prompt 曾要求模型把 draft/disputed 的课堂材料称作「待审校材料/试教内容」，
 * 并把 truthCard 的审校状态原样讲给学员；旧会话里已经落库了「待审校的试教材料」
 * 「示例材料」等内部审校用语。这里在「学员出口」做一次确定性的展示层替换：
 * 不写库、不改证据 quote、不改评分/判定（covered/independent/mastered 阈值与延迟确认规则不变）。
 *
 * 只替换明确的内部短语（不做裸「试教」「示意」替换：教育学课堂可能正当地讨论这些词）。
 */
const LEARNER_WORDING_RULES: Array<[RegExp, string]> = [
  [/待审校[的]?试教示意对话/g, '给本课准备的练习对话'],
  [/待审校[的]?试教示意/g, '给本课准备的练习'],
  [/待审校[的]?试教材料/g, '给本课准备的练习材料'],
  [/待审校[的]?试教内容/g, '给本课准备的练习内容'],
  [/待审校[的]?试教/g, '给本课准备的练习'],
  [/待审校[的]?示例材料/g, '本课材料'],
  [/待审校[的]?示例/g, '给本课准备的练习材料'],
  [/待审校材料/g, '本课练习材料'],
  [/待审校内容/g, '本课练习内容'],
  [/待审校/g, '待确认'],
  [/待证据/g, '待补充'],
  [/truthCard(?:\s*Status)?/gi, '本课要点'],
  [/示例材料/g, '本课材料'],
  [/待延迟确认/g, '待隔天确认'],
  [/延迟探针/g, '课后复习'],
  [/保持探针/g, '课后复习'],
  [/迁移证据/g, '作答记录'],
  [/learner_evidence|transfer:evidence|retention:probe:result/gi, '作答记录'],
];

export function sanitizeLearnerWording(text: string): string {
  let out = String(text ?? '');
  if (!out) return out;
  for (const [pattern, replacement] of LEARNER_WORDING_RULES) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

/**
 * 深拷贝式清洗：只替换字符串叶子，不改结构/不改原对象。
 * 用于学员出口的消息投影（content / peerMessage / analysis.openingMaterial / quickReplies …）。
 */
export function sanitizeLearnerWordingDeep<T>(value: T): T {
  if (typeof value === 'string') return sanitizeLearnerWording(value) as unknown as T;
  if (Array.isArray(value)) return value.map((item) => sanitizeLearnerWordingDeep(item)) as unknown as T;
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(source)) out[key] = sanitizeLearnerWordingDeep(item);
    return out as T;
  }
  return value;
}