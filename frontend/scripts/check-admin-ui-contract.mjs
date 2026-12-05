#!/usr/bin/env node
/**
 * 后台 UI 契约护栏（2026-12-01）。
 *
 * 目标不是逐页截图提单，而是把「审计日志行内展开 / 表格里塞代码块 /
 * 实心徽章表达正常态 / 页头与 KPI 各写一套」这些会反复长回来的退化挡在提交前。
 *
 * 运行：npm run admin:ui:check
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const viewsDir = join(root, 'src/views/admin-redesign')
const read = (file) => readFileSync(file, 'utf8')
const rel = (file) => relative(root, file).replace(/\\/g, '/')

const problems = []
const fail = (file, message) => problems.push(`${rel(file)}: ${message}`)

function vueFiles(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) {
      if (name === '__tests__') continue
      out.push(...vueFiles(full))
    } else if (name.endsWith('.vue')) {
      out.push(full)
    }
  }
  return out
}

const allViews = vueFiles(viewsDir)
const has = (file, needle) => read(file).includes(needle)
const fileOf = (name) => join(viewsDir, name)

/* 1) 详情统一抽屉：审计日志不再行内展开原始 JSON。 */
const audit = fileOf('AuditLogs.vue')
if (!has(audit, 'AdminDetailDrawer')) fail(audit, '详情必须走 AdminDetailDrawer（右侧抽屉）')
if (has(audit, 'log-payload-row')) fail(audit, '行内 payload 展开已退役，原始 JSON 应进抽屉')
if (has(audit, ':colspan="visibleAlCols"')) fail(audit, '详情不再占表格行，禁止 colspan 展开行')

/* 2) 表格主干禁止代码块：<pre>/<code class="code-block"> 只允许出现在抽屉/试跑台。 */
for (const file of allViews) {
  const src = read(file)
  for (const match of src.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/g)) {
    if (/<\/?pre\b/.test(match[1])) {
      fail(file, '表格主干出现 <pre>：原始文本请收进详情抽屉')
      break
    }
  }
}

/* 3) 状态徽标：正常态不得用实心高饱和色，实心只留给错误与主按钮。 */
const primitives = read(join(root, 'src/styles/mk-primitives.css'))
for (const match of primitives.matchAll(/([^{}]*\.mk-badge[^{}]*)\{([^}]*)\}/g)) {
  const [, selector, body] = match
  if (/background:\s*var\(--mk-(green|red|amber)\)\s*;/.test(body)) {
    fail(join(root, 'src/styles/mk-primitives.css'), `徽章使用实心语义色：${selector.trim()}`)
  }
}
for (const file of allViews) {
  const src = read(file)
  for (const match of src.matchAll(/([^{}]*\.mk-badge[^{}]*)\{([^}]*)\}/g)) {
    const [, selector, body] = match
    if (/background:\s*var\(--mk-(green|red|amber)\)\s*;/.test(body)) {
      fail(file, `页面私写实心徽章：${selector.trim()}`)
    }
  }
}

/* 4) 页头 / KPI 走统一基元，不再各页手写 grid。
   2026-12-05：AdminPageHeader 是 MkPageHead 的零差异透传壳（无额外 props/样式/逻辑），
   却自称「页头唯一入口」——实测 17 页直引 MkPageHead、只有 4 页走包装，
   等于同一个位置有两套写法，样式调整必然漏改。包装层已删，统一只看 MkPageHead。 */
const headerPages = ['AuditLogs.vue', 'ExecLogs.vue', 'TokenCost.vue', 'HealthCenter.vue']
for (const name of headerPages) {
  const file = fileOf(name)
  if (!has(file, 'MkPageHead')) fail(file, '页头必须使用 MkPageHead')
  if (!has(file, 'AdminKpiStrip')) fail(file, 'KPI 读数带必须使用 AdminKpiStrip')
}
/* 4b) 页头动作区的控件高度由 MkPageHead 一处锁死（28px）。
   页面不得再私写 :deep(.mk-pagehead__actions …) 高度补丁——那是逐页打补丁掩盖档位不统一
   （成本页曾有此补丁，另 5 个带下拉的页头没有，页头高度照样各说一套）。 */
for (const file of allViews) {
  const src = read(file)
  if (/\.mk-pagehead__actions[^{]*\{[^}]*height\s*:/.test(src)) {
    fail(file, '页头控件高度由 MkPageHead 统一声明，页面不再私写 height 补丁')
  }
}
const health = fileOf('HealthCenter.vue')
if (!has(health, 'v-if="outboxDeadCount > 0"')) {
  fail(health, '事件投递处置卡只在有死信时渲染，健康态不再重复底卡')
}
if (!has(health, 'hc-raw-detail-drawer')) {
  fail(health, '运行时降级事件的原始来源必须收进明细抽屉，列表只留可读摘要')
}

/* 5) 技术标识与数字口径。 */
const cost = fileOf('TokenCost.vue')
if (!has(cost, 'class="mono-id"')) fail(cost, 'Skill 名称列必须挂 .mono-id（与执行日志/字段路由同字体）')
if (has(cost, 'goOverview')) fail(cost, '趋势卡只留一个执行日志入口，不再并列平台总览跳转')

/* 6) 对账页口径：登记册含插件必须可见，避免 41 vs 32 被读成同一集合。 */
const recon = fileOf('SkillReconciliation.vue')
if (!has(recon, 'registryScope')) fail(recon, '对账页必须拆出登记册构成（主线/插件/纯函数），解释与 Skill 目录的计数差')
if (!has(recon, 'sk-rec__scope')) fail(recon, '对账页必须把插件口径写在可见位置')

/* 7) 焦点圈只留一圈：用 --mk-focus-ring 的控件必须在同一选择器族声明 outline: none，
   否则全局 `:root :focus-visible` 的 2px outline 会叠成「描边 + 光圈」双环
   （2026-12-03 搜索框走查：蓝边外再多一道 2px 蓝圈，中间留缝）。 */
const focusFiles = [
  ...allViews,
  ...vueFiles(join(root, 'src/components/mk')),
  join(root, 'src/styles/mk-primitives.css'),
  join(root, 'src/styles/mk-select.css'),
]
const cssOf = (file) => {
  const src = read(file)
  if (!file.endsWith('.vue')) return src
  return [...src.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n')
}
const baseSelectors = (sel) =>
  sel.split(',').map((s) => s.trim().replace(/:focus(-visible)?/g, '')).filter(Boolean)
for (const file of focusFiles) {
  const css = cssOf(file).replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }))
  for (const rule of rules) {
    if (!/var\(--mk-focus-ring\)/.test(rule.body)) continue
    for (const sel of rule.sel.split(',')) {
      if (!/:focus/.test(sel) || sel.includes(':focus-within')) continue
      const base = sel.trim().replace(/:focus(-visible)?/g, '')
      const guarded = rules.some(
        (r) => /:focus/.test(r.sel) && /outline\s*:\s*none/.test(r.body) && baseSelectors(r.sel).includes(base),
      )
      if (!guarded) fail(file, `焦点双环：${sel.trim()} 使用 --mk-focus-ring 但未关掉全局 outline`)
    }
  }
}

if (problems.length) {
  console.error(`✖ 后台 UI 契约检查失败（${problems.length} 处）\n`)
  for (const problem of problems) console.error(`  ${problem}`)
  console.error('\n规则：详情走右侧抽屉；表格主干不出现代码块；正常态徽章用浅底；页头/KPI 走统一基元；焦点环不得与全局 outline 叠成双环。')
  process.exit(1)
}

console.log(`✓ 后台 UI 契约检查通过（${allViews.length} 个页面）`)
