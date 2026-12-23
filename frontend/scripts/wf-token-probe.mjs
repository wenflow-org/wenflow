#!/usr/bin/env node
/**
 * 令牌解析快照工具（批次 A/B 零回归证明）
 *
 * 背景：把 --mk-* / --color-* 降为 var(--wf-*) 别名后，CSS 变量是动态解析的，
 * 单元测试与 design:check 都看不见「某个 token 在某个主题下解析成了什么」。
 * 本脚本静态解析全局令牌层，沿 var() 链求出每个 token 的最终字面量，
 * 分别给出亮色 / 暗色两份快照供 diff。
 *
 * 为什么必须建成「单一级联」而不是亮暗两张独立表
 * ----------------------------------------------
 * 真实 CSS 里 `:root` 的声明在**两个主题下都生效**，暗色块只是再覆盖一遍。
 * 所以暗色档的起点必须是「全部 :root 声明」+「暗色块声明」，而不是暗色块自己。
 * 2026-10-02 修的那个级联缺陷正是这一类：admin-surface.css 的 `:root` 浅色字面量
 * 在暗色下把 design-system.css 的暗色值整片盖掉——只有单一级联模型才看得见。
 *
 * 加载顺序（Vite 内联 @import 后的真实源码顺序，后声明覆盖先声明）
 * --------------------------------------------------------------
 * 2026-12-16 Phase 3：admin-surface.css 与 admin-theme.css 已吸收进 main.css（两文件已删）。
 * 2026-12-17：main.css 超 500 行棘轮后按原顺序拆为 main/part-01..03.css，入口仅保留 @import；
 * 吸收的体系 B 别名在 part-01 顶部，admin 壳层杂项在 part-03 末尾，级联顺序保持不变。
 *
 *   1. tokens.css             :root            main.css 顶部 @import
 *   2. tokens.css             [dark] / .dark
 *   3. design-system.css      :root            main.css @import
 *   4. design-system.css      [dark] / .dark
 *   5. learning-components.css                 main.css @import
 *   6. main.css               :root            吸收的体系 B 别名块 + mk 令牌 + 其余 :root
 *   7. main.css               [dark] / html[dark]  吸收的暗色别名块 + 其余暗色块
 *   8. （原 admin-theme.css）无 :root 令牌声明，不进本快照
 *
 * 特异性：:root 与 [data-theme='dark'] 同为 (0,1,0)，靠源码顺序决胜；
 * main.css 的暗色块写作 html[data-theme='dark']，(0,1,1) 高一档，故排最后。
 * 本脚本不模拟完整特异性计算，但「同权重按源码序、高权重靠后」与上表一致，
 * 足以发现别名重指向导致的解析结果漂移。
 *
 * 用法
 * ----
 *   node scripts/wf-token-probe.mjs                      # 当前工作区快照 → stdout
 *   node scripts/wf-token-probe.mjs --dir <dir>          # 从指定目录读样式（git HEAD 快照用）
 *   node scripts/wf-token-probe.mjs > after.json
 *   node scripts/wf-token-probe.mjs --diff before.json after.json
 */

import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')
/** --dir <path>：从任意目录读样式文件（用于对 git HEAD 快照取「改动前」基线） */
const dirArg = process.argv.indexOf('--dir')
const STYLES = dirArg !== -1 ? process.argv[dirArg + 1] : join(ROOT, 'src', 'styles')

/**
 * 全局令牌层的**真实源码顺序**。Vite 内联 @import 后，同一文件内 :root 与暗色块
 * 保持文件内先后，文件之间按 import 位置排开。后声明覆盖先声明。
 * 2026-12-16 起 admin-surface.css / admin-theme.css 已吸收进 main.css，不再单列。
 *
 * 吸收前后的历史顺序（2026-10-02 级联缺陷成因）：design-system.css [dark] 原先
 * 被后加载的 admin-surface.css :root 浅色字面量整片盖掉——所以别名块必须保留在
 * design-system 之后的 main.css 段（见 main.css「体系 B 兼容映射」注释）。
 */
const SOURCE_ORDER = [
  { file: 'tokens.css', scope: 'root' },
  { file: 'tokens.css', scope: 'dark' },
  { file: 'design-system.css', scope: 'root' },
  { file: 'design-system.css', scope: 'dark' },
  { file: 'learning-components.css', scope: 'root' },
  // 2026-12-17：main.css 入口拆成 main/part-01..03.css 三个连续模块；
  // 保持原模型「先全部 :root，再全部 dark」的顺序，避免拆分改变覆盖关系。
  { file: 'main/part-01.css', scope: 'root' },
  { file: 'main/part-02.css', scope: 'root' },
  { file: 'main/part-03.css', scope: 'root' },
  { file: 'main/part-01.css', scope: 'dark' },
  { file: 'main/part-02.css', scope: 'dark' },
  { file: 'main/part-03.css', scope: 'dark' },
]

const ROOT_RE = /:root\s*\{/g
const DARK_RE =
  /(?:html\[data-theme=['"]dark['"]\]|\[data-theme=['"]dark['"]\]|\.dark)\s*\{/g

/** 抽取一段 css 里所有匹配块的自定义属性声明 */
function extract(css, re) {
  const out = new Map()
  const rx = new RegExp(re.source, re.flags)
  let m
  while ((m = rx.exec(css)) !== null) {
    // 花括号配平，取块体
    let depth = 1
    let k = rx.lastIndex
    while (k < css.length && depth > 0) {
      if (css[k] === '{') depth += 1
      else if (css[k] === '}') depth -= 1
      k += 1
    }
    const body = css.slice(rx.lastIndex, k - 1).replace(/\/\*[\s\S]*?\*\//g, '')
    for (const d of body.matchAll(/(--[a-zA-Z0-9-]+)\s*:\s*([^;]+);/g)) {
      out.set(d[1], d[2].trim())
    }
  }
  return out
}

const read = (f) => {
  const p = join(STYLES, f)
  return existsSync(p) ? readFileSync(p, 'utf8') : null
}

/**
 * 构建单一级联表。
 * :root 的声明在**两个主题下都生效**，暗色块只是在其上再覆盖一遍，
 * 所以暗色档 = 整条源码顺序全走一遍；亮色档 = 同一条顺序但跳过所有暗色块。
 */
function cascade(withDark) {
  const table = new Map()
  const cache = new Map()
  for (const { file, scope } of SOURCE_ORDER) {
    if (scope === 'dark' && !withDark) continue
    let css = cache.get(file)
    if (css === undefined) {
      css = read(file)
      cache.set(file, css)
    }
    if (css === null) continue
    const re = scope === 'root' ? ROOT_RE : DARK_RE
    for (const [k, v] of extract(css, re)) table.set(k, v)
  }
  return table
}

/** 沿 var() 链求最终值；无法解析时返回可读的标记，便于人工判断是不是死链 */
function resolve(name, table, seen = new Set()) {
  if (!table.has(name)) return null
  if (seen.has(name)) return `CYCLE(${name})`
  seen.add(name)
  const v = table.get(name).replace(
    /var\(\s*(--[a-zA-Z0-9-]+)\s*(?:,\s*([^)]*))?\)/g,
    (_, ref, fallback) => {
      const r = resolve(ref, table, seen)
      if (r !== null && !r.startsWith('CYCLE')) return r
      return fallback !== undefined ? fallback.trim() : `UNRESOLVED(${ref})`
    }
  )
  return v.replace(/\s+/g, ' ').trim()
}

const snapshot = {}
for (const [mode, withDark] of [['light', false], ['dark', true]]) {
  const table = cascade(withDark)
  const resolved = {}
  for (const name of [...table.keys()].sort()) {
    const r = resolve(name, table)
    if (r !== null) resolved[name] = r
  }
  snapshot[mode] = resolved
}

if (process.argv.includes('--diff')) {
  const [a, b] = process.argv.filter((x) => x.endsWith('.json'))
  if (!a || !b) {
    console.error('用法：wf-token-probe.mjs --diff <before.json> <after.json>')
    process.exit(2)
  }
  const before = JSON.parse(readFileSync(a, 'utf8'))
  const after = JSON.parse(readFileSync(b, 'utf8'))
  let changes = 0
  for (const mode of ['light', 'dark']) {
    const keys = new Set([
      ...Object.keys(before[mode] || {}),
      ...Object.keys(after[mode] || {}),
    ])
    for (const k of [...keys].sort()) {
      const x = before[mode]?.[k]
      const y = after[mode]?.[k]
      if (x === y) continue
      changes += 1
      const label = mode === 'light' ? '亮色' : '暗色'
      console.log(`${label}  ${k}: ${x ?? '(无)'}  →  ${y ?? '(无)'}`)
    }
  }
  console.log(
    changes === 0 ? '\n✓ 令牌解析结果零变化' : `\n共 ${changes} 处变化`
  )
  process.exit(0)
}

console.log(JSON.stringify(snapshot, null, 2))
