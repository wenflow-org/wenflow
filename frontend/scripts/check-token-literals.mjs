#!/usr/bin/env node
/**
 * 视觉 token 字面量迁移工具（2026-12-10）—— **不是 CI 门禁**。
 *
 * `ADMIN_VISUAL_LAYER_SPEC` §5 已明确：2026-12-09 起不再有源码文本扫描型设计守卫
 * （check-design-system / admin-ui-contract / admin-typography / ui-copy 均已移除），
 * 因为这类扫描只拦改动本身、不验证渲染结果。本脚本因此只用于**批量盘点与收缩基线**，
 * 作为迁移辅助；执行口径由渲染层测试与评审负责。
 *
 * 统计范围：border-radius / gap / row-gap / column-gap / font-size 里的 px 字面量。
 * 例外：font-size 的 `calc(Npx * var(--mk-fs-scale))` 已按断点缩放（基准 1，1440+ 逐档放大），
 * 与管理台 `--mk-fs-*` 角色 token 同义，**不计入迁移债务**。
 * `--update` 只许收缩基线（只降不升），用于每批迁移后同步进度。
 *
 * 用法：
 *   node scripts/check-token-literals.mjs            # 报告当前是否超过基线
 *   node scripts/check-token-literals.mjs --update   # 收缩基线（只许降，不许升）
 *   node scripts/check-token-literals.mjs --force    # 显式放宽（需在 commit message 说明原因）
 *
 * 确属必要的单行例外：在声明所在行写 `/* token-literal-ok *\/`。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FRONTEND = path.resolve(HERE, '..')
const SRC = path.join(FRONTEND, 'src')
const BASELINE = path.join(HERE, 'token-literal-baseline.json')
const PROPS = ['border-radius', 'gap', 'row-gap', 'column-gap', 'font-size']
const DECL_RE = new RegExp(`\\b(${PROPS.join('|')})\\s*:\\s*([^;{}]+);`, 'g')

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', 'coverage', '__tests__', 'styles'].includes(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (entry.name.endsWith('.vue')) out.push(full)
  }
  return out
}

function rel(file) {
  return path.relative(FRONTEND, file).replace(/\\/g, '/')
}

/** 只保留换行、抹掉注释，保证行号不漂 */
function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, (m) => '\n'.repeat((m.match(/\n/g) || []).length))
}

function countFile(file) {
  const src = fs.readFileSync(file, 'utf8')
  const lines = src.split('\n')
  let count = 0
  for (const block of src.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) {
    const body = stripComments(block[1])
    const baseLine = (src.slice(0, block.index).match(/\n/g) || []).length
    for (const match of body.matchAll(DECL_RE)) {
      const property = match[1]
      const value = match[2].trim()
      const line = lines[baseLine + (body.slice(0, match.index).match(/\n/g) || []).length] || ''
      if (/token-literal-ok/.test(line)) continue
      // font-size 的 calc(Npx * var(--mk-fs-scale)) 已按断点缩放（基准 1，1440+ 逐档放大），
      // 与管理台 --mk-fs-* 角色 token 同义，不是迁移债务。
      if (property === 'font-size' && /var\(--mk-fs-scale\)/.test(value)) continue
      if (/(^|\s)0(px)?(\s|$)/.test(value)) continue
      if (/\d+(?:\.\d+)?px/.test(value)) count += 1
    }
  }
  return count
}

function scan() {
  const out = {}
  for (const file of walk(SRC)) {
    const count = countFile(file)
    if (count > 0) out[rel(file)] = count
  }
  return out
}

function total(map) {
  return Object.values(map).reduce((sum, n) => sum + n, 0)
}

const args = process.argv.slice(2)
const update = args.includes('--update')
const force = args.includes('--force')
// PR 阶段视觉体系可能还在调整：只警告不阻断；合并到主线必须严格
const warnOnly = args.includes('--warn') || process.env.TOKEN_GATE_MODE === 'warn'
const current = scan()
const baseline = fs.existsSync(BASELINE) ? JSON.parse(fs.readFileSync(BASELINE, 'utf8')) : {}

if (update) {
  const grown = Object.keys(current).filter((file) => (current[file] || 0) > (baseline[file] || 0))
  if (grown.length && !force) {
    console.error('[token-literals] 以下文件字面量增加了，基线只许降不许升：')
    for (const file of grown) console.error(`  ${file}: ${baseline[file] || 0} → ${current[file]}`)
    console.error('[token-literals] 先把新增改成 token，或显式 --force 并在 commit message 说明原因。')
    process.exit(1)
  }
  fs.writeFileSync(BASELINE, JSON.stringify(current, null, 2) + '\n')
  console.log(`[token-literals] 基线已更新：${Object.keys(current).length} 个文件 / ${total(current)} 处`)
  process.exit(0)
}

const grown = []
const shrunk = []
for (const file of new Set([...Object.keys(current), ...Object.keys(baseline)])) {
  const now = current[file] || 0
  const was = baseline[file] || 0
  if (now > was) grown.push(`${file}: ${was} → ${now}`)
  else if (now < was) shrunk.push(`${file}: ${was} → ${now}`)
}

if (shrunk.length) {
  console.warn(`[token-literals] 有 ${shrunk.length} 个文件已低于基线，可运行 --update 收缩：`)
  for (const line of shrunk.slice(0, 8)) console.warn(`  ${line}`)
}
if (grown.length) {
  if (warnOnly) {
    console.warn('[token-literals] PR 模式：检测到新增 token 字面量，但不阻断合并（主线会严格校验）：')
    for (const line of grown) console.warn(`  ${line}`)
    if (process.env.GITHUB_ACTIONS === 'true') {
      console.log(`::warning title=token-literals::新增 ${grown.length} 个文件的 token 字面量，合并前建议改用 var(--mk-*)`)
    }
    process.exit(0)
  }
  console.error('[token-literals] 检测到新增的 token 字面量（border-radius/gap/font-size 等）：')
  for (const line of grown) console.error(`  ${line}`)
  console.error('[token-literals] 请改用 var(--mk-*) token；确属必要单行，在声明行写 /* token-literal-ok */。')
  process.exit(1)
}
console.log(`[token-literals] OK：${Object.keys(current).length} 个文件 / ${total(current)} 处，未超过基线。`)
