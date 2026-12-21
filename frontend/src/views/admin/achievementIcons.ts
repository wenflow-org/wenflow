/**
 * 成就类型 → 图标 / 色调 / 名称。
 *
 * 管理端 AchIcon.vue 与用户侧 V2Achievements.vue 共用同一份映射：两页的图标位
 * 是同一类型域（里程碑/连续/完成度/掌握/社交），此前各维护一份「首字标」字表
 * （管理端单字、用户侧两字），既容易漂移、又都不是图标——见 AchIcon.vue 顶部说明。
 */
import { Award, Brain, Flag, Flame, Gauge, SquareCheckBig, Users } from 'lucide-vue-next'

export interface AchIconMeta {
  /** lucide 图标组件（交给 <component :is> 渲染） */
  icon: unknown
  /** 色块色调，对应各页自己的 --tone 类 */
  tone: string
  /** 类型名，同时作为 title / aria-label */
  label: string
}

/**
 * 成就类型文案的唯一来源（管理端表格/筛选 + C 端筛选 + 图标 aria-label 共用）。
 * 2026-12-21：此前管理端写「掌握 / 连续」，C 端写「知识掌握 / 连续学习」，同一类型
 * 两套叫法；现统一为下表的规范名，未知类型兜底「其他」。
 */
export const ACH_TYPE_LABELS: Record<string, string> = {
  milestone: '里程碑',
  streak: '连续学习',
  completion: '完成度',
  mastery: '知识掌握',
  efficiency: '学习效率',
  social: '社交互动',
}

export function achTypeLabel(type?: string | null): string {
  return ACH_TYPE_LABELS[type || ''] || '其他'
}

export const ACH_TYPE_ICON: Record<string, AchIconMeta> = {
  milestone: { icon: Flag, tone: 'info', label: ACH_TYPE_LABELS.milestone },
  streak: { icon: Flame, tone: 'warn', label: ACH_TYPE_LABELS.streak },
  completion: { icon: SquareCheckBig, tone: 'ok', label: ACH_TYPE_LABELS.completion },
  mastery: { icon: Brain, tone: 'mastery', label: ACH_TYPE_LABELS.mastery },
  efficiency: { icon: Gauge, tone: 'efficiency', label: ACH_TYPE_LABELS.efficiency },
  social: { icon: Users, tone: 'muted', label: ACH_TYPE_LABELS.social },
}

/** 未知 type 的兜底（后端随时可能下发新成就类型）：奖章 + 中性灰。 */
export const ACH_ICON_FALLBACK: AchIconMeta = { icon: Award, tone: 'muted', label: '成就' }

export function achIconMeta(type?: string): AchIconMeta {
  return ACH_TYPE_ICON[type || ''] || ACH_ICON_FALLBACK
}
