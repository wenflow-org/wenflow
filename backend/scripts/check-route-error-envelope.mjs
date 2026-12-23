#!/usr/bin/env node
/**
 * 路由错误信封棘轮（Phase 2.2）
 *
 * 目标：业务错误统一走 `AppError` + 全局 error handler，不再在路由内手写
 * `res.status(4xx/5xx).json({ success:false, ... })` 或 `throw new Error(...)`。
 *
 * 存量按文件冻结，只降不升：
 *   1. 新路由文件出现内联错误响应 / 裸 throw new Error → 失败；
 *   2. 已冻结文件的两项计数任一上涨 → 失败；
 *   3. 计数下降后可用 `--update` 收缩基线。
 *
 * 只做源码计数（不执行代码）。排除测试文件与 `__tests__`。
 *
 * 用法：
 *   node scripts/check-route-error-envelope.mjs
 *   node scripts/check-route-error-envelope.mjs --update
 *   node scripts/check-route-error-envelope.mjs --update --allow-grow
 */

import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, posix, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const ROUTE_DIRS = [
  join(ROOT, 'src/routes'),
  join(ROOT, 'src/modules/virtual-lab/routes'),
]
const BASELINE_PATH = join(ROOT, 'route-error-envelope-baseline.json')
// 429 是限流中间件/配额分支，不属于「业务错误应走 AppError」的收敛范围，排除。
const INLINE_ERROR_RE = /\bres\.status\(\s*(?!429\b)[45]\d{2}\s*\)/g
const BARE_THROW_RE = /\bthrow\s+new\s+Error\s*\(/g

const rel = (p) => posix.join(...relative(ROOT, p).split(/[\\/]/))

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) {
      if (name === '__tests__' || name === 'node_modules') continue
      walk(full, out)
    } else if (name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.endsWith('.spec.ts')) {
      out.push(full)
    }
  }
  return out
}

function collect() {
  const files = []
  for (const dir of ROUTE_DIRS) for (const file of walk(dir)) {
    const source = readFileSync(file, 'utf8')
    const inlineErrorResponses = (source.match(INLINE_ERROR_RE) || []).length
    const throwNewError = (source.match(BARE_THROW_RE) || []).length
    if (inlineErrorResponses || throwNewError) {
      files.push({ file: rel(file), inlineErrorResponses, throwNewError })
    }
  }
  return files.sort((a, b) => a.file.localeCompare(b.file))
}

function readBaseline() {
  if (!existsSync(BASELINE_PATH)) return new Map()
  const parsed = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'))
  return new Map(parsed.files.map((entry) => [entry.file, entry]))
}

function totals(files) {
  return files.reduce(
    (acc, entry) => ({
      inlineErrorResponses: acc.inlineErrorResponses + entry.inlineErrorResponses,
      throwNewError: acc.throwNewError + entry.throwNewError
    }),
    { inlineErrorResponses: 0, throwNewError: 0 }
  )
}

function main() {
  const update = process.argv.includes('--update')
  const allowGrow = process.argv.includes('--allow-grow')
  const files = collect()
  const baseline = readBaseline()
  const current = new Map(files.map((entry) => [entry.file, entry]))

  if (update) {
    for (const entry of files) {
      const previous = baseline.get(entry.file)
      if (!allowGrow && !previous) {
        console.error(`✗ ${entry.file}: 新路由文件出现内联错误响应/裸 throw，请改用 AppError。`)
        process.exit(1)
      }
      if (!allowGrow && previous) {
        if (entry.inlineErrorResponses > previous.inlineErrorResponses) {
          console.error(
            `✗ ${entry.file}: 内联错误响应 ${previous.inlineErrorResponses} → ${entry.inlineErrorResponses}（棘轮只减不增）。`
          )
          process.exit(1)
        }
        if (entry.throwNewError > previous.throwNewError) {
          console.error(
            `✗ ${entry.file}: 裸 throw new Error ${previous.throwNewError} → ${entry.throwNewError}（棘轮只减不增）。`
          )
          process.exit(1)
        }
      }
    }
    writeFileSync(
      BASELINE_PATH,
      `${JSON.stringify(
        {
          generatedAt: new Date().toISOString().slice(0, 10),
          rule: '业务错误走 AppError + 全局 handler；路由内联 4xx/5xx 与 throw new Error 只降不升',
          files
        },
        null,
        2
      )}\n`
    )
    const sum = totals(files)
    console.log(
      `✓ 路由错误信封基线已更新：${files.length} 个文件，内联 ${sum.inlineErrorResponses} 处 / 裸 throw ${sum.throwNewError} 处。`
    )
    return
  }

  let failed = false
  for (const entry of files) {
    const allowed = baseline.get(entry.file)
    if (!allowed) {
      console.error(
        `✗ ${entry.file}: 新增内联错误响应 ${entry.inlineErrorResponses} / 裸 throw ${entry.throwNewError}，请改用 AppError。`
      )
      failed = true
      continue
    }
    if (entry.inlineErrorResponses > allowed.inlineErrorResponses) {
      console.error(
        `✗ ${entry.file}: 内联错误响应 ${allowed.inlineErrorResponses} → ${entry.inlineErrorResponses}（棘轮只减不增）。`
      )
      failed = true
    }
    if (entry.throwNewError > allowed.throwNewError) {
      console.error(
        `✗ ${entry.file}: 裸 throw new Error ${allowed.throwNewError} → ${entry.throwNewError}（棘轮只减不增）。`
      )
      failed = true
    }
  }
  const fixed = [...baseline.keys()].filter((file) => !current.has(file))
  if (fixed.length > 0) {
    console.log(`提示：${fixed.length} 个文件已清零，可运行 --update 收缩基线：`)
    for (const file of fixed) console.log(`  - ${file}`)
  }
  if (failed) {
    console.error('\n路由错误信封门禁失败。')
    process.exit(1)
  }
  const sum = totals(files)
  console.log(
    `✓ 路由错误信封门禁通过（${files.length} 个文件仍在基线内：内联 ${sum.inlineErrorResponses} 处 / 裸 throw ${sum.throwNewError} 处）。`
  )
}

main()
