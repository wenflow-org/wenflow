/** 后台统一筛选下拉的选项契约（AdminFilterSelect / MkPillSelect 共用）。 */

export type FilterTone = 'ok' | 'warn' | 'bad' | 'muted'

export interface FilterOption {
  value: string
  label: string
  /** 选项释义：主标题下的一行浅灰短句；自明选项留空。 */
  hint?: string
  /** 当前筛选条件下的命中数；0 会整行退暗。 */
  count?: number
  /** 状态圆点：正常绿 / 待处理琥珀 / 异常红。 */
  tone?: FilterTone
  /** 在这一项前画一条极淡分组线（如异常项分组）。 */
  dividerBefore?: boolean
}
