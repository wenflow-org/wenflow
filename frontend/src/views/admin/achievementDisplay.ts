/**
 * 成就定义页的纯展示口径（2026-12-21 从 OpsAchievements.vue 抽出，压 filesize 棘轮）：
 * 类型排序/筛选选项、触发条件与解锁记录快照文案归一、术语深链。
 * 不依赖 Vue / DOM，管理端单测与组件共用；类型文案仍以 achievementIcons.ts 为唯一来源。
 */
import { achTypeLabel } from './achievementIcons'

type Requirement = { type: string; value: number | string }

/** 类型文案与 C 端 / 图标 aria-label 共用同一份映射，未知类型兜底「其他」。 */
export const typeText = (t: string) => achTypeLabel(t)

/** 类型归组顺序：与成就图标语义一致，未知类型排在末尾（按名称兜底）。 */
export const DEF_TYPE_ORDER = ['milestone', 'streak', 'completion', 'mastery', 'efficiency', 'social']

/** 无门槛的 custom 规则排在本类末尾；数值门槛按升序（定义页默认排序用）。 */
export const reqThreshold = (r: Requirement) => {
  if (r.type === 'custom') return Number.POSITIVE_INFINITY
  const n = Number(r.value)
  return Number.isFinite(n) ? n : Number.POSITIVE_INFINITY
}

/**
 * 记录副标题与定义页统一数字口径：去掉「第一个 / 第一条」中文序数，统一空格与词序。
 * 解锁记录的 description 是解锁当时的快照：旧版有「完成第一个任务 / 完成第一条学习路径 /
 * 连续 3 天学习」，更早还有无空格的「完成10个任务」；这里全部归一到当前定义文案。
 */
export function formatRecordDescription(text: string | null | undefined) {
  const src = (text || '').trim()
  if (!src) return ''
  /* 旧解锁记录的 description 是解锁当时抄下的快照：2026-10-23 前「掌握知识点」
     叫 KTL（学习负荷，高＝坏），所以会看到与现有定义矛盾的 KTL达到5.0/7.0。
     ktl_5/7/9 的阈值对应 3/5/10 个知识点（见 achievement-system.ts），只归一这组旧快照。 */
  const normalized = src
    .replace(/完成第[一1]个任务/g, '完成 1 个任务')
    .replace(/完成\s*(\d+)\s*个任务/g, '完成 $1 个任务')
    .replace(/完成第[一1]条(?:学习)?路径/g, '完成 1 条路径')
    .replace(/完成\s*(\d+)\s*条(?:学习)?路径/g, '完成 $1 条路径')
    .replace(/连续\s*(\d+)\s*天学习/g, '连续学习 $1 天')
    .replace(/连续学习\s*(\d+)\s*天/g, '连续学习 $1 天')
    .replace(/已掌握知识点\s*(\d+)\s*个/g, '掌握 $1 个知识点')
    .replace(/掌握\s*(\d+)\s*个知识点/g, '掌握 $1 个知识点')
    .replace(/提前\s*(\d+)\s*%/g, '提前 $1%')
  if (!/KTL\s*达到/.test(normalized)) return normalized
  const mastered: Record<number, number> = { 5: 3, 7: 5, 9: 10 }
  const toMastered = (v: string) => {
    const n = mastered[Math.round(Number(v))]
    return n ? `掌握 ${n} 个知识点` : `KTL达到${v}`
  }
  return normalized.replace(
    /KTL\s*达到\s*(\d+(?:\.\d+)?)(?:\s*\/\s*(\d+(?:\.\d+)?))?/g,
    (_m, a: string, b?: string) => (b ? `${toMastered(a)} / ${toMastered(b)}` : toMastered(a)),
  )
}

/** 定义页「触发条件」列：与管理端口径、C 端 definition.description 同一句式。 */
export const reqText = (r: Requirement) => {
  const t = r.type
  if (t === 'task_count') return `完成 ${r.value} 个任务`
  if (t === 'streak_days') return `连续学习 ${r.value} 天`
  if (t === 'path_completion') return `完成 ${r.value} 条路径`
  if (t === 'mastered_concepts') return `掌握 ${r.value} 个知识点`
  return `按后台规则判定`
}

/** 术语 → 术语表深链：?q= 由 AdminGlossary 读取并预填搜索，让成就卡里的裸缩写可点可查。 */
export function glossaryTermLink(term: string) {
  return { path: '/admin/glossary', query: { q: term } }
}

/** 条件列的补充说明：展开本行未显示的判定口径（掌握度阈值等）。 */
export const reqTitle = (r: Requirement) => {
  if (r.type === 'mastered_concepts') return `记忆痕迹中掌握度 ≥ 80% 且真实提取过的知识点达到 ${r.value} 个`
  if (r.type === 'task_count') return `累计完成 ${r.value} 个学习任务`
  if (r.type === 'streak_days') return `连续学习天数达到 ${r.value} 天`
  if (r.type === 'path_completion') return `完成 ${r.value} 条学习路径`
  return '由后台规则判定（未在本页展开具体阈值）'
}
