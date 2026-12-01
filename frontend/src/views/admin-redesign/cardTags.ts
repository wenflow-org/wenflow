/**
 * 卡面标识过滤（卡库卡墙与卡详情共用一份判断）。
 *
 * 为什么单列成文件：卡墙 2026-10-24 起就不再展示 `preset:` / `hash:` / `builtin` / `vN`
 * 这类内部标记，卡详情却仍在徽标行原样摊开，同一张卡在两处读出两套身份
 * （2026-11-02 评审 R18/R17/R11）。判断只写一份，两页才不会再分叉。
 */

/** 内部标记：预置卡 tags 里的来源/版本/内容指纹，运营读不出信息 */
const INTERNAL_TAG_RE = /^(?:preset:|hash:|builtin$|in_scope$|out_of_scope$|v\d+(?:\.\d+)*$|w\d+$)/i

export function isInternalTag(tag: string): boolean {
  return INTERNAL_TAG_RE.test(tag)
}

/** `builtin` 是预置卡的系统占位卡号：既不区分两张卡，也不是运营能读的卡号 */
const PLACEHOLDER_CARD_KEYS = new Set(['builtin'])

export function isPlaceholderCardKey(key: string | null | undefined): boolean {
  return !!key && PLACEHOLDER_CARD_KEYS.has(key.trim())
}

/**
 * 卡面标签的运营词表（卡墙与卡详情共用一份）：
 * 预置卡 tags 里的 sourceType / goalType / 样本意图是英文枚举，明细页此前只译了
 * repair/negative/mastery，`study`、`exam_prep` 会裸出英文（2026-12-01 走查）。
 * 词表同源放在这里，两个页面不再各写一份。
 */
const TAG_LABELS: Record<string, string> = {
  study: '学习',
  work: '工作',
  life: '生活',
  self_management: '自我管理',
  exam_prep: '考试备战',
  foundation_building: '打基础',
  project_based: '项目实战',
  problem_driven: '问题驱动',
  interest_exploration: '兴趣探索',
  repair: '修复型',
  negative: '负样本',
  mastery: '掌握型',
}

export function tagDisplayText(tag: string): string {
  const t = String(tag || '').trim()
  return TAG_LABELS[t] || t
}