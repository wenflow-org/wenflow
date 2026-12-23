/** 运营术语表的展示词表/分类/搜索分片纯逻辑（从 AdminGlossary.vue 拆出）。 */

export interface PromptRoleMeta { id: string; label: string; hint: string }
export interface StageMeta { id: string; label: string; hint: string }
export interface SemanticsMeta { id: string; label: string; hint: string }

/** 字段角色的 4 条固有语义（render/handoff/internal/accumulate）：
    后端 glossary 接口未下发，但属运营必查词条。并入动态 promptRoles 同一数组，
    统一走 keyword 过滤与 flow 分类计数（沿袭自抽屉版，勿拆出裸渲染）。
    标题只写中文名：卡片右侧已单独渲染英文标识，标题再带一遍就成了「render render」。 */
export const FLOW_EXTRAS: PromptRoleMeta[] = [
  { id: 'render', label: '可见性', hint: '字段是否对外可见：visible 表示出现在对外交付，hidden 表示仅内部流转' },
  { id: 'handoff', label: '移交', hint: '字段产完后交给谁：可交给下一阶段（如 path），或指定 Agent / Skill。留空则不转交' },
  { id: 'internal', label: '内部标记', hint: '仅供平台内部与界面控制使用，不进业务状态的字段标记' },
  { id: 'accumulate', label: '累积', hint: '值会累积进学习者状态（画像 / 上下文），供后续阶段持续使用' },
]

export const CATEGORY_SECTIONS = [
  { id: 'concept', label: '概念' },
  { id: 'health', label: '健康中心术语' },
] as const

export type CategoryId = 'all' | 'flow' | 'status' | 'semantics' | 'stage' | 'concept' | 'health' | 'docs'

/** 分类与正文分组同名同序：下拉选到哪个，正文就出现那个标题，
    不再出现「角色流转」筛「角色与流转」这类两套叫法。
    「状态」只覆盖完成度五档（健康区三分语义单独一类），两类条数相加才对得上「全部」。 */
export const categories: Array<{ id: CategoryId; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'flow', label: '角色与流转' },
  { id: 'status', label: '完成度五档' },
  { id: 'semantics', label: '健康区三分语义' },
  { id: 'stage', label: '五个阶段' },
  { id: 'concept', label: '概念' },
  { id: 'health', label: '健康中心术语' },
  { id: 'docs', label: '文档链接' },
]
/** 目录只列分组（「全部」是视图，不是分组） */
export const GROUPS = categories.filter((c) => c.id !== 'all')

/** 搜索命中切分：返回 [{ text, hit }]，模板里渲染成 <mark>。
    不用 v-html——词条内容来自接口，拼 HTML 等于把数据当标记执行 */
export function hlSegs(text: string, kwLower: string): Array<{ text: string; hit: boolean }> {
  const q = kwLower
  if (!q) return [{ text, hit: false }]
  const lower = text.toLowerCase()
  const segs: Array<{ text: string; hit: boolean }> = []
  let from = 0
  let at = lower.indexOf(q)
  while (at !== -1) {
    if (at > from) segs.push({ text: text.slice(from, at), hit: false })
    segs.push({ text: text.slice(at, at + q.length), hit: true })
    from = at + q.length
    at = lower.indexOf(q, from)
  }
  if (!segs.length) return [{ text, hit: false }]
  if (from < text.length) segs.push({ text: text.slice(from), hit: false })
  return segs
}
