#!/usr/bin/env node
/**
 * 后台排版四档守卫（2026-12-03 用户拍板）。
 *
 * 目标：后台表格只允许四档字号——KPI 24 / 页名 20 / 正文·表格主行 13 / 辅助 12。
 * 本脚本拦截两类会让同一行重新混跑字号的写法：
 *   1) Tailwind 式散写 class：text-sm / text-base / text-[11px] / text-xs，以及 10–12px 任意 text-[Npx]；
 *   2) 表格基类回退：.mk-table td 必须引用 --mk-admin-fs-body，.mk-table th 必须引用 --mk-admin-fs-aux。
 *
 * 用法：node scripts/check-admin-typography.mjs
 * 只读扫描，不改文件；发现违规时退出码 1。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { extname, join, relative } from 'node:path'

const ROOT = process.cwd()
const SCAN_DIRS = ['src/views/admin-redesign', 'src/components/mk']
const EXTS = new Set(['.vue', '.ts', '.js'])
const FORBIDDEN_CLASS_RE = /\btext-(?:xs|sm|base|lg|xl|2xl)\b|\btext-\[\s*(?:[0-9]|1[0-3])(?:\.[0-9]+)?px\s*\]/g

const violations = []

function walk(dir) {
  for (const name of readdirSync(dir)) {
    if (name === '__tests__' || name === 'node_modules') continue
    const full = join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) {
      walk(full)
      continue
    }
    if (!EXTS.has(extname(name))) continue
    const rel = relative(ROOT, full)
    const lines = readFileSync(full, 'utf8').split(/\r?\n/)
    lines.forEach((line, idx) => {
      const hits = line.match(FORBIDDEN_CLASS_RE)
      if (hits) violations.push(`${rel}:${idx + 1} 散写字号 class: ${[...new Set(hits)].join(', ')}`)
    })
  }
}

for (const dir of SCAN_DIRS) walk(join(ROOT, dir))

const primitives = readFileSync(join(ROOT, 'src/styles/mk-primitives.css'), 'utf8')
if (!/\.mk-table td\s*\{[^}]*font-size:\s*var\(--mk-admin-fs-body\)/.test(primitives)) {
  violations.push('src/styles/mk-primitives.css .mk-table td 未引用 --mk-admin-fs-body')
}
if (!/\.mk-table th\s*\{[^}]*font-size:\s*var\(--mk-admin-fs-aux\)/.test(primitives)) {
  violations.push('src/styles/mk-primitives.css .mk-table th 未引用 --mk-admin-fs-aux')
}

if (violations.length) {
  console.error('✗ 后台排版四档守卫失败：')
  for (const v of violations) console.error('  - ' + v)
  console.error('\n规则：表格主行 13px / 辅助 12px；禁止 text-sm、text-base、text-[10~12px] 散写。')
  process.exit(1)
}

console.log('✓ 后台排版四档守卫通过')
