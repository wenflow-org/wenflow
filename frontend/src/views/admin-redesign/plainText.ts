/**
 * 展示层纯文本归一化（2026-12-01 卡库走查）。
 *
 * 卡文档（frontier / golden 批）里成规模出现数学写法：`$hat{R} > 1.05$`、
 * `$lg p-h$`、`$phi$`、`$K_p, K_i, K_d$`。存储时反斜杠已丢失，直接渲染就是
 * 在卡墙标题 / 简介 / 故事池里裸露公式源码。卡面是纯文本（没有 KaTeX 渲染器，
 * 也不该为几行物理/统计符号引一个数学排版依赖），所以在这里做确定性的
 * 「读得懂」替换：去定界符、希腊字母转 Unicode、常见命令词转符号。
 *
 * 只处理 `$...$` 片段，且片段里必须出现数学线索才动——普通正文里的美元金额
 * （`$100 和 $200`）不会被误伤。
 */

const GREEK: Record<string, string> = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', zeta: 'ζ',
  eta: 'η', theta: 'θ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν',
  xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', upsilon: 'υ', phi: 'φ',
  chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
  Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
}

const SYMBOLS: Record<string, string> = {
  ge: '≥', geq: '≥', le: '≤', leq: '≤', ne: '≠', neq: '≠', approx: '≈',
  times: '×', cdot: '·', pm: '±', to: '→', rightarrow: '→', infty: '∞',
  sum: '∑', sqrt: '√', partial: '∂', int: '∫', propto: '∝',
}

/** `$...$` 里的数学线索：命令、花括号、上下标、符号命令、比较/赋值式、单字母变量 */
const MATH_HINT_RE = /\\[A-Za-z]|[{}_^]|[=<>]|\b(?:ge|geq|le|leq|ne|neq|approx|times|cdot|pm|to|rightarrow|infty|sum|sqrt|partial|int|propto|hat|lg|ln|log|alpha|beta|gamma|delta|epsilon|theta|lambda|mu|pi|rho|sigma|phi|psi|omega)\b/
/** `$p$` / `$x$` 这类单变量片段也是公式（但不吞 `$100` 这种金额） */
const SINGLE_VAR_RE = /^[A-Za-z][A-Za-z0-9_^+\-*/ ]{0,8}$/

const TEXT_CMD_RE = /(?:text|mathrm|mathbf|mathit|operatorname)\{([^{}]*)\}/g
const HAT_RE = /hat\{?([A-Za-z])\}?/g
const SYMBOL_RE = new RegExp(`\\b(${Object.keys(SYMBOLS).join('|')})\\b`, 'g')
// 后面不能紧跟小写字母（避免把 "mutable" 之类单词里的 mu 换掉）；
// 大写紧跟是单位写法（`muL` / `muF`），仍应替换成 μL / μF
const GREEK_RE = new RegExp(`(${Object.keys(GREEK).join('|')})(?![a-z])`, 'g')

/** 单个 `$...$` 片段 → 纯文本 */
function mathSegmentToPlain(segment: string): string {
  let s = segment
  // `\mu\text{L}` 这类反斜杠若还在，先去反斜杠，让命令词连成 `mutext{L}` 再拆
  s = s.replace(/\\([A-Za-z]+)/g, '$1')
  // 先剥「排版壳」：text{…} / mathrm{…} 取内容（可能嵌套一层）
  for (let i = 0; i < 2; i++) s = s.replace(TEXT_CMD_RE, '$1')
  // `hat{R}` → `R̂`（组合抑扬符），先于去花括号
  s = s.replace(HAT_RE, (_, ch: string) => `${ch}\u0302`)
  s = s.replace(SYMBOL_RE, (m) => SYMBOLS[m] || m)
  s = s.replace(GREEK_RE, (m) => GREEK[m] || m)
  s = s.replace(/[{}]/g, '')
  // 上下标：`K_p` / `x^2` → `Kp` / `x2`（纯文本里比裸露的 _ ^ 更接近人话）
  s = s.replace(/[_^]/g, '')
  return s.replace(/\s+/g, ' ').trim()
}

/**
 * 卡面 / 详情页文本的纯文本化：
 * - `$hat{R} > 1.05$` → `R̂ > 1.05`
 * - `$lg p-h$` → `lg p-h`
 * - `$phi$` → `φ`
 * - `$K_p, K_i, K_d$` → `Kp, Ki, Kd`
 * 没有数学线索的 `$...$`（金额等）原样保留。
 */
export function plainMathText(text: string): string {
  const src = String(text || '')
  if (!src) return ''
  if (!src.includes('$') && !/\\[A-Za-z]/.test(src)) return src
  const paired = src.replace(/\$([^$]+)\$/g, (whole, segment: string) => {
    if (!MATH_HINT_RE.test(segment) && !SINGLE_VAR_RE.test(segment.trim())) return whole
    return mathSegmentToPlain(segment)
  })
  // 残破片段：卡库里有被截断的 `$phi…`（单个 $ + 命令词），没有闭合定界符。
  // 已知命令词仍翻成符号，未知的保留原样（不猜）。
  return paired.replace(/\$([A-Za-z]+)/g, (whole, cmd: string) => {
    const sym = SYMBOLS[cmd] || GREEK[cmd]
    return sym || whole
  })
}
