/**
 * 身份卡的展示口径（2026-11-07 卡库走查）。
 *
 * 卡库里 200 张合成卡的 name 恒为「想解决 + goal」，而 goal 本身往往写成
 * 「领域：更具体的场景」。卡面此前把 name 原样当标题、再把 goal 印在下一行，
 * 于是每张卡都是「想解决并发编程」+「并发编程：以为加 volatile…」——
 * 同一句话上下印两遍，还把横向空间让给了一个永远写着「想」的首字头像。
 *
 * 这里集中两件事，卡墙与卡详情页共用同一口径：
 *   1. 标题取信息更全的那一条（去掉「想解决/想搞懂」前缀后如果就是 goal 的前缀，直接用 goal）；
 *   2. 档位 / 卡号这些标识的短写法与识别规则。
 */

/** 卡名里那层「想…」的叙述前缀（只这两类在卡库数据里成规模出现） */
const WANT_PREFIX_RE = /^想(?:解决|搞懂|学会|了解|改变|摆脱|提升)\s*/

/**
 * 合成卡的「昵称」其实是学习诉求句（2026-11-08 用户「虚拟学习者的名称也太逗了」）：
 * 400 张合成卡的 nickname / account.displayName / persona.nameHint 三处写的是同一句
 * `想解决2024新《公司法》认缴制`，于是虚拟学习者列表整列读作「想解决…」。
 * 预置卡（presets.yaml）用的是真人名（陈默 / 周敏 / 赵鹏），只有合成卡是这样。
 * 判定：以「想解决 / 想搞懂…」开头即视为诉求句，不是人名。
 */
export function isWantSentence(name: string): boolean {
  return WANT_PREFIX_RE.test(String(name || '').trim())
}

/**
 * 合成卡的人名池（2026-11-08）：合成卡没有真人名，展示时按人设短语稳定派生一个。
 *
 * 为什么是池子而不是从开场白抽职业：实测 400 张卡里只有 35% 的开场白带「我是 X」式身份
 * （「以前习惯配 tailwind.config.js」「公司要把数据同步到海外」这类根本没有身份），
 * 抽不出来的 65% 仍会退回诉求句，列表还是参差不齐。
 */
const SURNAMES = [
  '陈', '林', '周', '赵', '苏', '李', '孙', '吴', '沈', '韩', '徐', '王', '刘', '黄', '何',
  '郭', '罗', '高', '梁', '宋', '唐', '许', '邓', '冯', '曾', '彭', '蒋', '蔡', '潘', '田',
]
const GIVEN_NAMES = [
  '默', '敏', '鹏', '芮', '昊', '浩', '倩', '舟', '磊', '慧', '婷', '晨', '宇', '宁', '然',
  '嘉', '铭', '瑶', '岚', '澈', '衡', '睿', '澜', '瑾', '越', '望', '珩', '澄', '钧', '棠',
  '书', '言', '洲', '乔', '知', '远', '砚', '青', '朔', '昀', '弈', '安然', '之遥', '思源',
]

/** 32 位字符串哈希（FNV-1a）：同一 cardKey 恒定同值，不依赖运行环境 */
function hash32(s: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h >>> 0
}

/**
 * 合成卡展示名：按「人设短语」文本派生稳定人名。
 *
 * 种子为什么是文本而不是卡号（2026-11-08 二次修正）：同一张身份模板在「学习者卡库」
 * 与「虚拟学习者实例」里是**两行不同数据**——实测卡库 200 张卡（cardKey 形如
 * `frontier-F99`）与学习者实例（cardKey 形如 `vl-3f2a19c4`）的 profileId 零重叠。
 * 按卡号派生会让同一个人在两处拿到两个名字（同一个「想解决纯行政审批…」在卡库是人名 A、
 * 在实例列表是人名 B），而按诉求句派生与运营直觉一致：一个人一个名，诉求句即其身份。
 *
 * 稳定性：对归一后的文本取哈希取模，任意页面、任意次渲染、列表与详情都得同一个名字
 * （同一张卡在 VirtualLearners 列表、VirtualProfile 详情两处必须同字符串）。
 */
export function syntheticPersonaName(seedText: string): string {
  const k = String(seedText || '').replace(/\s+/g, '')
  if (!k) return ''
  const h = hash32(k)
  const surname = SURNAMES[h % SURNAMES.length]
  const given = GIVEN_NAMES[Math.floor(h / SURNAMES.length) % GIVEN_NAMES.length]
  return surname + given
}

/**
 * 虚拟学习者 / 卡面的展示名（2026-11-08）：
 * - 名字是「想…」诉求句（合成卡）→ 按诉求句派生稳定人名；
 * - 其余（预置卡真人名、自建卡自定义名、人名）原样返回。
 *
 * 调用点必须成对：`VirtualLearners 列表`（live.ts）与 `VirtualProfile 详情`（同名者点进去）
 * 传的是同一句 `personaSeed.nickname`，因此必然得到同一个名字；卡库（VirtualLearnerCards /
 * CardDetailPage）面向卡池、标题读内容句，走 `cardDisplayTitle`，不参与这条链。
 */
export function personaDisplayName(name: string): string {
  const raw = String(name || '').trim()
  if (!isWantSentence(raw)) return raw
  return syntheticPersonaName(raw) || raw
}

const norm = (s: string) => String(s || '').replace(/\s+/g, '')

/**
 * 卡面标题：能合并就合并成一句。
 * - `想解决并发编程` + `并发编程：以为加 volatile 能保线程安全` → 后者（信息更全）；
 * - `想解决亏钱焦虑` + `亏钱` → 前者去掉前缀（后者更短，不拿它当标题）；
 * - 不以「想…」开头的名字原样返回（人名、自定义卡名）。
 */
export function cardDisplayTitle(name: string, goal: string): string {
  const raw = String(name || '').trim()
  const stripped = raw.replace(WANT_PREFIX_RE, '').trim()
  const g = String(goal || '').trim()
  if (!stripped || stripped === raw) return raw
  if (g && norm(g).startsWith(norm(stripped))) return g
  return stripped
}

/**
 * 卡号短写法：`frontier-F100` → `#F100`。
 * 前缀（frontier / preset / 批次名）在整面墙上恒同，印它只占宽；卡号本身才是区分度。
 * 形如 `w6-math-01` 这种非「前缀-短号」的卡号原样返回（运营认得它）。
 *
 * 2026-12-04 走查：`golden-E10-excel-oneoff` 这类「批次-档位-描述词」的长卡号此前原样上墙，
 * 在选卡列表里被连字符硬拆成两行。这类卡号取「档位 + 序号」段当短号（→ `#E10`）：
 * 同一批内的序号才是运营实际用来指认的（「E10 那张」），后缀描述词只是 slug。
 */
export function shortCardKey(key: string): string {
  const k = String(key || '').trim()
  if (!k) return ''
  const m = /^[a-z][a-z0-9]*-([A-Za-z]?\d{1,4})$/i.exec(k)
  if (m) return `#${m[1].toUpperCase()}`
  // 批次-档位-描述：golden-E10-excel-oneoff / golden-B14-c-pointer → #E10 / #B14
  const tiered = /^[a-z][a-z0-9]*-([A-Za-z]\d{1,4})(?:-[a-z0-9-]+)?$/i.exec(k)
  if (tiered) return `#${tiered[1].toUpperCase()}`
  /* 2026-12-05 走查（P0）：卡库里两种卡号格式并存——`golden-A04-lin-alg-concepts`
     能解析出 `#A04`，而 `golden-macro-econ-01` / `golden-phil-sci-03` 这类
     「批次-主题-序号」解析不出，此前原样返回 20+ 字符 slug，在卡面上被截断成
     `golden-phil-sc…`，与相邻的 `#A19` 混排成两种体例。
     处理范围**只限批次卡**（以 golden-/frontier- 这类批次前缀开头）：
     退到「最后一个数字段」→「首个非批次词」，保证同批卡面长度可比。
     其它 shape（preset-eng-05 / w6-math-01）原样返回——它们的前缀本身是区分信息，
     砍成 `#05` / `#01` 反而会让不同卡撞成同一个短号。 */
  const batch = /^(golden|frontier)-/i.exec(k)
  if (!batch) return k
  const tailNum = /-(\d{1,4})$/.exec(k)
  if (tailNum) return `#${tailNum[1]}`
  const words = k.split('-').filter((w) => w && !/^(golden|frontier)$/i.test(w))
  if (words.length) return `#${words[0].slice(0, 4).toUpperCase()}`
  return k
}

/** 档位标签：A–E（难度档）与 F1–F5A/B（frontier 批次档）。卡库按它筛。 */
export const TIER_RE = /^(?:[A-E]|F\d[A-Z]?)$/

/** 档位码 → 人可读名（口径见 virtual-learners/cards/README.md「文件」与「构成」两节）：
 *  A–E 是 golden 基准批的五组，F1–F5B 是 frontier 前沿批的六组。 */
export const TIER_LABELS: Record<string, string> = {
  A: '学科体系',
  B: '工程实操',
  C: '应试',
  D: '业务诊断',
  /* E（2026-12-04 走查修正）：README 写明「E 窄目标 6」，其中只有 3 张带 negative 标记
     （E08 视听审美不可判定 / E09 摄影构图不可判定 / E10 一次性操作）。此前把整个 E 档
     标成「边界负样本」，导致 E02 CAP、E03 CATTI、E04 串并联这些窄目标正样本被读成负样本。
     负样本身份由 tags 里的 negative 表达（徽标「负样本」），不写在档位名里。 */
  E: '窄目标',
  F1: '新规时效',
  F2: '技术版本',
  F3: '私有材料',
  F4: '专业深水区',
  F5A: '诊断纠偏',
  F5B: '分诊负样本',
}

/** 档位的一行说明：`F5B · 分诊负样本`；未知码原样返回（不编造语义） */
export function tierLabel(tier: string): string {
  const t = String(tier || '').trim()
  const name = TIER_LABELS[t]
  return name ? `${t} · ${name}` : t
}

/**
 * 从卡号回推档位（tags 没带档位码时的兜底，不编造）：
 * golden 批的卡号嵌了档位码——`golden-E03-catti-ce-only` → `E`。
 * frontier 的 `F02` 是卡号不是档位（F1–F5B 只写在 tags 里），`vl-*` / 自定义卡号没有档位信息，
 * 一律不猜。优先级始终是 tags 的显式档位码 > 卡号回推。
 */
export function cardTierFromKey(key: string): string {
  const m = /^golden-([A-E])\d{1,4}(?:-|$)/i.exec(String(key || '').trim())
  return m ? m[1].toUpperCase() : ''
}

/** 卡上的档位（没有就空串）：取第一个命中 TIER_RE 的标签；没有再看卡号是否自带档位码 */
export function cardTier(tags: string[], cardKey?: string | null): string {
  const fromTags = (tags || []).find((t) => TIER_RE.test(String(t).trim()))
  return fromTags ? String(fromTags).trim() : cardTierFromKey(cardKey || '')
}

/** 卡档位单点解析（R16）：后端 tier 字段 → tags 的档位码 → golden 卡号回推。 */
export function resolveCardTier(c: { tags?: string[] | null; cardKey?: string | null; tier?: string | null }): string {
  return String(c.tier || '').trim() || cardTier(c.tags || [], c.cardKey || '')
}

/** 可清理候选数（R16）：后端 summary.cleanupCandidates 为准；旧后端按卡墙同口径推导（非预置、无账号、无派生实例）。 */
export function countCleanupCandidates(
  cards: Array<{ preset?: boolean; userId?: string | null; derivedCount?: number }>,
  reported?: number | null,
): number {
  if (typeof reported === 'number' && Number.isFinite(reported) && reported >= 0) return reported
  return cards.filter((c) => !c.preset && !c.userId && !(c.derivedCount || 0)).length
}

/** 卡面档位徽标兜底（R16）：tags 没档位码但 tier / golden 卡号能识别时补一枚，卡片与表格不再分叉。 */
export function tierWallTag(
  c: { tags?: string[] | null; cardKey?: string | null; tier?: string | null },
): { text: string; title: string } | null {
  const t = resolveCardTier(c)
  if (!t || (c.tags || []).some((tag) => TIER_RE.test(String(tag).trim()))) return null
  return { text: tierLabel(t), title: `卡库档位：${tierLabel(t)}` }
}

/** 档位排序：A–E 在前，F1…F5A/B 在后（同批 A 在 B 前） */
export function compareTier(a: string, b: string): number {
  const rank = (t: string) => {
    const s = String(t).trim()
    if (/^[A-E]$/.test(s)) return s.charCodeAt(0)
    const m = /^F(\d)([A-Z])?$/.exec(s)
    if (!m) return 9999
    return 1000 + Number(m[1]) * 26 + (m[2] ? m[2].charCodeAt(0) - 64 : 0)
  }
  return rank(a) - rank(b)
}

/* ===== 知识水平四级枚举（卡库与虚拟画像共用同一个 knowledgeLevel 字段）=====
   2026-11-22 审计 P3：卡库侧三档译名（入门/进阶/高阶）与画像/创建侧四级译名
   （零基础/入门/中级/进阶）此前各写一份、elementary 档还会裸出英文——抽单源。
   词表与 VirtualProfile 的 aiProfile 映射逐字对齐（同一字段同一名字）。 */
const KNOWLEDGE_LEVEL_WORDS: Record<string, string> = {
  beginner: '零基础', elementary: '入门', intermediate: '中级', advanced: '进阶'
}
export function knowledgeLevelText(level?: string | null): string {
  if (!level) return '—'
  return KNOWLEDGE_LEVEL_WORDS[String(level).trim().toLowerCase()] || String(level)
}

/**
 * 成规模出现的「批次 / 样本设计」标签（不区分任何两张卡的都按内部标记处理）：
 * - `frontier-100` / `golden-100`：整批卡共用，卡号 `frontier-F100` 已带同一信息；
 * - `repair` / `negative` / `mastery`：样本意图，属于故事池的 `intentType`，详情页有专属位置；
 * - `private-material`：F3 档位的同一件事，档位徽章已写「F3 · 私有材料」。
 * 卡面只留来源、档位与卡号（2026-11-07 用户「三级台阶占高太大」）。
 */
const WALL_HIDDEN_TAG_RE = /^(?:frontier-\d+|golden-\d+|repair|negative|mastery|private-material)$/i

export function isWallHiddenTag(tag: string): boolean {
  return WALL_HIDDEN_TAG_RE.test(String(tag || '').trim())
}

/* ===== 合成卡背景的模板前缀剥离（2026-12-05 卡库 / 虚拟画像走查）=====
   卡导入器生成的背景是机械拼接句：
     「「<学习目标>」诉求的虚拟学习者（<掌握类型>型）。起点与卡点：<原文>」
   前半句把学习目标又抄一遍（页头、概览、故事池标题都已有），读起来明显是代码拼的。
   卡详情页与虚拟画像页共用这一条清洗规则，避免两处各写一份前缀正则。 */
const TEMPLATE_BG_LEAD_RE = /^[「“"][^」”"]{2,120}[」”"]\s*诉求的虚拟学习者\s*[（(][^）)]{1,20}[）)]\s*[。．.]?\s*起点与卡点[：:]\s*/

/** 剥掉合成卡背景的模板前缀，只留角色背景；整段都是模板时回退原文（不给空背景）。 */
export function stripTemplateBackground(text: string): string {
  const s = String(text || '').trim()
  if (!s) return s
  const stripped = s.replace(TEMPLATE_BG_LEAD_RE, '').trim()
  return stripped || s
}
