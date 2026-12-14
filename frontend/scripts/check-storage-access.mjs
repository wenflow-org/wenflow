#!/usr/bin/env node
/**
 * 前端存储访问守卫（Phase 3.1.4）
 *
 * 规则：`src/**`（不含测试与 `src/utils/storage.ts` 自身）不得直接访问
 * `localStorage` / `sessionStorage`，必须经 `utils/storage.ts` 的
 * `localStorageSafe` / `sessionStorageSafe`。
 *
 * 棘轮（只降不升）：
 *   1. 违规文件清单只许缩短；
 *   2. 每个豁免文件内的裸访问处数只许下降。
 *
 * 用法：
 *   node scripts/check-storage-access.mjs            # 校验
 *   node scripts/check-storage-access.mjs --update   # 收敛后下调基线
 *   node scripts/check-storage-access.mjs --update --allow-grow  # 仅重建基线
 */

import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, posix, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const SRC = join(ROOT, 'src')
const BASELINE_PATH = join(ROOT, 'storage-access-baseline.json')
const SKIP_FILES = new Set(['src/utils/storage.ts'])
const ACCESS_RE = /\b(?:localStorage|sessionStorage)\s*\./g

const rel = (p) => posix.join(...relative(ROOT, p).split(/[\\/]/))

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) {
      if (name === '__tests__' || name === 'node_modules') continue
      walk(full, out)
    } else if (name.endsWith('.ts') || name.endsWith('.vue')) {
      out.push(full)
    }
  }
  return out
}

function collectViolations() {
  const violations = []
  for (const file of walk(SRC)) {
    const relativePath = rel(file)
    if (SKIP_FILES.has(relativePath)) continue
    const source = readFileSync(file, 'utf8')
    const matches = source.match(ACCESS_RE)
    if (!matches) continue
    violations.push({ file: relativePath, count: matches.length })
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
    for (const entry of violations) {
      const previous = baseline.get(entry.file)
      if (!allowGrow && previous === undefined) {
        console.error(`✗ ${entry.file}: 新增裸存储访问，请改走 utils/storage.ts。`)
        process.exit(1)
      }
      if (!allowGrow && previous !== undefined && entry.count > previous) {
        console.error(`✗ ${entry.file}: 裸访问从 ${previous} 涨到 ${entry.count}（棘轮只减不增）。`)
        process.exit(1)
      }
    }
    writeFileSync(
      BASELINE_PATH,
      `${JSON.stringify(
        {
          generatedAt: new Date().toISOString().slice(0, 10),
          rule: 'src/** 不得直接访问 localStorage/sessionStorage，必须经 utils/storage.ts',
          files: violations
        },
        null,
        2
      )}\n`
    )
    console.log(`✓ 存储访问基线已更新：${violations.length} 个文件仍待收口。`)
    return
  }

  let failed = false
  for (const entry of violations) {
    const allowed = baseline.get(entry.file)
    if (allowed === undefined) {
      console.error(`✗ ${entry.file}: 新增裸存储访问（${entry.count} 处），请改走 utils/storage.ts。`)
      failed = true
    } else if (entry.count > allowed) {
      console.error(`✗ ${entry.file}: 裸访问从 ${allowed} 涨到 ${entry.count}（棘轮只减不增）。`)
      failed = true
    }
  }
  const fixed = [...baseline.keys()].filter((file) => !current.has(file))
  if (fixed.length > 0) {
    console.log(`提示：${fixed.length} 个文件已收口，可运行 --update 收缩基线：`)
    for (const file of fixed) console.log(`  - ${file}`)
  }
  if (failed) {
    console.error('\n前端存储访问门禁失败。')
    process.exit(1)
  }
  console.log(`✓ 前端存储访问门禁通过（${current.size} 个文件仍在基线内）。`)
}

main()
