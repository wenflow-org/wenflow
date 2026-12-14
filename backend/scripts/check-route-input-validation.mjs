#!/usr/bin/env node
/**
 * 后端路由「请求体校验」守卫（Phase 2.2）
 *
 * 规则：`src/routes/**`（不含测试）不得直接消费 `req.body`，必须经过
 * `core/validation` 的 `validateBody()` / `validate()` / `parseInput()`。
 * 直接解构/读取 body 会让非法输入一路带进 service，400 语义与错误信封也无法统一。
 *
 * 棘轮（只降不升），两个口径同时约束：
 *   1. 违规文件清单只许缩短；
 *   2. 每个豁免文件内的裸 body 访问处数（`req.body` 出现次数）只许下降——
 *      防止「文件接了一个空 schema，其余 handler 继续裸读」。
 *
 * 用法：
 *   node scripts/check-route-input-validation.mjs            # 校验（npm run route-input:check）
 *   node scripts/check-route-input-validation.mjs --update   # 收敛后下调基线
 *   node scripts/check-route-input-validation.mjs --update --allow-grow   # 仅重建基线时使用
 */

import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, posix, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const ROUTES = join(ROOT, 'src', 'routes')
const BASELINE_PATH = join(ROOT, 'route-input-validation-baseline.json')

const rel = (p) => posix.join(...relative(ROOT, p).split(/[\\/]/))
const BODY_ACCESS_RE = /\breq\.body\b/g
const VALIDATION_IMPORT_RE = /from\s+['"][^'"]*core\/validation['"]/

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) {
      if (name === '__tests__' || name === 'node_modules') continue
      walk(full, out)
    } else if (name.endsWith('.ts')) {
      out.push(full)
    }
  }
  return out
}

/** @returns {{ file: string, count: number }[]} */
function collectViolations() {
  const violations = []
  for (const file of walk(ROUTES)) {
    const source = readFileSync(file, 'utf8')
    const matches = source.match(BODY_ACCESS_RE)
    if (!matches) continue
    if (VALIDATION_IMPORT_RE.test(source)) continue
    violations.push({ file: rel(file), count: matches.length })
  }
  return violations.sort((a, b) => a.file.localeCompare(b.file))
}

function readBaseline() {
  if (!existsSync(BASELINE_PATH)) return new Map()
  const parsed = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'))
  return new Map(parsed.files.map((entry) => [entry.file, entry.count]))
}

function main() {
  const update = process.argv.includes('--update')
  const allowGrow = process.argv.includes('--allow-grow')
  const violations = collectViolations()
  const current = new Map(violations.map((v) => [v.file, v.count]))
  const baseline = readBaseline()

  if (update) {
    const next = new Map()
    for (const entry of violations) {
      const previous = baseline.get(entry.file)
      if (!allowGrow && previous !== undefined && entry.count > previous) {
        console.error(
          `✗ ${entry.file}: 裸 body 访问从 ${previous} 涨到 ${entry.count}，棘轮只减不增。`
        )
        process.exit(1)
      }
      // 新出现的违规文件在非 allow-grow 模式下同样拒绝（基线只能收缩）
      if (!allowGrow && previous === undefined) {
        console.error(`✗ ${entry.file}: 新增未校验路由，必须先接 core/validation。`)
        process.exit(1)
      }
      next.set(entry.file, entry.count)
    }
    const payload = {
      generatedAt: new Date().toISOString().slice(0, 10),
      rule: 'src/routes/** 不得直接读取 req.body，必须经 core/validation 的 validateBody/validate',
      files: [...next.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([file, count]) => ({ file, count }))
    }
    writeFileSync(BASELINE_PATH, `${JSON.stringify(payload, null, 2)}\n`)
    console.log(
      `✓ 基线已更新：${next.size} 个文件仍待收口（删除 ${baseline.size - next.size} 个）。`
    )
    return
  }

  let failed = false
  for (const { file, count } of violations) {
    const allowed = baseline.get(file)
    if (allowed === undefined) {
      console.error(`✗ ${file}: 新增未校验路由（${count} 处裸 body），请接 core/validation。`)
      failed = true
    } else if (count > allowed) {
      console.error(`✗ ${file}: 裸 body 访问从 ${allowed} 涨到 ${count}（棘轮只减不增）。`)
      failed = true
    }
  }

  const fixed = [...baseline.keys()].filter((file) => !current.has(file))
  if (fixed.length > 0) {
    console.log(`提示：${fixed.length} 个文件已收口，可运行 --update 收缩基线：`)
    for (const file of fixed) console.log(`  - ${file}`)
  }

  if (failed) {
    console.error('\n路由请求体校验门禁失败。')
    process.exit(1)
  }
  console.log(`✓ 路由请求体校验门禁通过（${current.size} 个文件仍在基线内）。`)
}

main()
