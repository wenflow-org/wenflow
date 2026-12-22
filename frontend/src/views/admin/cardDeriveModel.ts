/** 卡派生面板的纯展示辅助与选卡类型（从 CardDeriveDialog.vue 拆出）。 */
import { cardDisplayTitle, cardTier, shortCardKey, tierLabel } from './cardDisplay'
import { isInternalTag, isPlaceholderCardKey } from './cardTags'
import { plainMathText } from './plainText'

/** 选卡候选项：带上卡库同一套来源 / 档位字段，列表才能像卡墙一样筛 */
export interface PickerCard {
  profileId: string
  name: string
  goal?: string
  summary?: string
  cardKey?: string
  tags?: string[]
  tier?: string
  preset?: boolean
  sourceKind?: string | null
}

/** 选卡行标题：角色名。名字以「想…」开头时剥掉前缀（“想学 vlog 剪辑的下班族”→“学 vlog 剪辑的下班族”），
 *  这张卡的完整目标下沉到第二行副描述。
 *  2026-12-04 排版修复：此前把「想解决 X」与整句 goal 合并后塞进标题位，导致同一列表里
 *  「短角色名 + 一句目标」和「整句长目标」两种体例混排，行内节奏会断。
 *  注意这里不派生人名（personaDisplayName）：100 张卡的检索列表里全是两个字的人名反而无法辨认。 */
export function pickerTitle(c: PickerCard) {
  return cardDisplayTitle(plainMathText(c.name), plainMathText(c.goal || c.summary || ''))
}
/** 灰字副行：目标描述。与标题是同一句时不重复印第二遍 */
export function pickerSummary(c: PickerCard) {
  const title = pickerTitle(c)
  const s = plainMathText(String(c.summary || c.goal || '').trim())
  if (!s) return ''
  const norm = (v: string) => v.replace(/\s+/g, '')
  return norm(s) === norm(title) ? '' : s
}
/** 运营读得懂的来源 + 档位；不印内部枚举 */
export function pickerBadge(c: PickerCard, sourceLabel: (card: PickerCard) => string): string {
  const tier = String(c.tier || '').trim() || cardTier(c.tags || [], c.cardKey || '')
  return [sourceLabel(c), tier ? tierLabel(tier) : ''].filter(Boolean).join(' · ')
}
/** 卡号只在真有识别度时显示：builtin / preset:… / hash:… / vl-<profileId 前缀> 都是开发态 */
export function pickerKey(c: PickerCard): string {
  const key = String(c.cardKey || '').trim()
  if (!key || isPlaceholderCardKey(key) || isInternalTag(key)) return ''
  if (/^vl-[0-9a-z]{6,}$/i.test(key)) return ''
  return shortCardKey(key)
}
