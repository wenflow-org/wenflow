#!/usr/bin/env node
/**
 * skills ↔ services 耦合棘轮（2026-12-16，结构治理 P1）
 *
 * 背景：`backend/src/skills` 与 `backend/src/services` 存在大量双向跨层引用
 * （skills→services 84 runtime + 19 type-only；services→skills 96 runtime + 36 type-only，
 * 审计口径仅计 skills 子目录，含 skills 根文件时 skills→services runtime 为 88）。
 * 现有 `check-services-layering.mjs` 的 `skills.forbid` 为空，不防双向依赖继续扩散。
 *
 * 本守卫冻结两个方向的跨层 import 计数（runtime 与 type-only 分开计数）：
 * - 新增方向或任一计数上涨 → 直接失败；
 * - 同方向删除/解耦导致计数下降 → 允许，可用 `--update` 收缩基线；
 * - 只统计 `src/**` 下非测试 `.ts` 文件（`__tests__` / `*.test.ts` / `*.spec.ts` 排除），
 *   `import type` / `export type` 计入 typeOnly，其余静态/动态/require 引用计入 runtime。
 *
 * 用法：
 *   node scripts/check-skills-services-coupling.mjs            # 校验
 *   node scripts/check-skills-services-coupling.mjs --update   # 解耦后收缩基线（只许下降）
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SRC = path.join(ROOT, 'src')
const BASELINE_PATH = path.join(ROOT, 'skills-services-coupling-baseline.json')
const SKIP_DIRS = new Set(['__tests__', 'node_modules', 'generated', 'dist'])
const LAYERS = ['skills', 'services']

/** 静态 import / export ... from（允许跨行）；分组：import|export，type 前缀，模块说明符。 */
const STATIC_RE = /^[ \t]*(import|export)\s+(type\s+)?(?:[^;]*?)\bfrom\s*['"]([^'"]+)['"]/gm
/** 副作用 import 'x' */
const SIDE_EFFECT_RE = /^[ \t]*import\s*['"]([^'"]+)['"]/gm
/** 动态 import('x') / require('x') */
const DYNAMIC_RE = /\b(?:import|require)\s*\(\s*['"]([^'"]+)['"]\s*\)/g

const toPosix = (p) => p.replace(/\\/g, '/')
const rel = (p) => toPosix(path.relative(ROOT, p))

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts') && !/\.(test|spec)\.ts$/.test(entry.name)) {
      out.push(full)
    }
  }
  return out
}

function resolveRelative(file, spec) {
  let target = path.resolve(path.dirname(file), spec)
  if (!fs.existsSync(target)) {
    if (fs.existsSync(`${target}.ts`)) return `${target}.ts`
    if (fs.existsSync(path.join(target, 'index.ts'))) return path.join(target, 'index.ts')
    return null
  }
  if (fs.statSync(target).isDirectory()) {
    return fs.existsSync(path.join(target, 'index.ts')) ? path.join(target, 'index.ts') : null
  }
  return target
}

function layerOf(file) {
  const top = toPosix(path.relative(SRC, file)).split('/')[0]
  return LAYERS.includes(top) ? top : null
}

function lineOf(text, index) {
  return text.slice(0, index).split(/\r?\n/).length
}

/** 统计两个方向 runtime / type-only 跨层引用数。 */
export function scanCoupling(srcDir = SRC) {
  const counts = {}
  const samples = new Map()
  for (const layer of LAYERS) counts[`${layer} -> ${LAYERS.find((l) => l !== layer)}`] = { runtime: 0, typeOnly: 0 }

  const add = (direction, kind, file, index, target) => {
    counts[direction][kind] += 1
    const sampleKey = `${direction} [${kind}]`
    if (!samples.has(sampleKey)) {
      samples.set(sampleKey, `${rel(file)}:${lineOf(fileContentCache.get(file) || '', index)} -> ${rel(target)}`)
    }
  }
  const fileContentCache = new Map()

  for (const file of walk(srcDir)) {
    const fromLayer = layerOf(file)
    if (!fromLayer) continue
    const text = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    fileContentCache.set(file, text)
    const handleMatch = (spec, index, typeOnly) => {
      if (!spec || !spec.startsWith('.')) return
      const target = resolveRelative(file, spec)
      if (!target || !target.startsWith(srcDir)) return
      const toLayer = layerOf(target)
      if (!toLayer || toLayer === fromLayer) return
      add(`${fromLayer} -> ${toLayer}`, typeOnly ? 'typeOnly' : 'runtime', file, index, target)
    }

    for (const re of [STATIC_RE, SIDE_EFFECT_RE, DYNAMIC_RE]) {
      re.lastIndex = 0
      let match
      while ((match = re.exec(text))) {
        if (re === STATIC_RE) {
          const [, , typePrefix, spec] = match
          handleMatch(spec, match.index, Boolean(typePrefix))
        } else if (re === SIDE_EFFECT_RE) {
          handleMatch(match[1], match.index, false)
        } else {
          handleMatch(match[1], match.index, false)
        }
      }
    }
  }
  return { counts, samples }
}

function readBaseline() {
  if (!fs.existsSync(BASELINE_PATH)) return null
  try {
    const parsed = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'))
    if (!parsed || typeof parsed.directions !== 'object' || Array.isArray(parsed.directions)) {
      throw new Error('directions 字段缺失或非法')
    }
    return parsed
  } catch (error) {
    console.error(`[skills-services-coupling] 基线读取失败：${BASELINE_PATH} — ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}

function writeBaseline(counts) {
  const directions = Object.fromEntries(
    Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, { runtime: v.runtime, typeOnly: v.typeOnly }])
  )
  const payload = {
    generatedAt: new Date().toISOString().slice(0, 10),
    note: 'skills ↔ services 跨层 import 计数冻结表（按方向区分 runtime / typeOnly）；只许下降，新增方向或计数上涨失败。--update 仅允许收缩。',
    directions,
  }
  fs.writeFileSync(BASELINE_PATH, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  return payload
}

const update = process.argv.includes('--update')
const { counts, samples } = scanCoupling()
const baseline = readBaseline()

if (update && baseline === null) {
  const saved = writeBaseline(counts)
  const total = Object.values(saved.directions).reduce((sum, v) => sum + v.runtime + v.typeOnly, 0)
  console.log(`[skills-services-coupling] 已生成初始基线：${Object.keys(saved.directions).length} 个方向 / ${total} 处跨层引用`)
  process.exit(0)
}

if (baseline === null) {
  console.error('[skills-services-coupling] 基线文件不存在；首次请运行 --update 生成')
  process.exit(1)
}

const violations = []
for (const [direction, current] of Object.entries(counts)) {
  const allowed = baseline.directions[direction]
  if (!allowed) {
    for (const kind of ['runtime', 'typeOnly']) {
      if (current[kind] > 0) {
        violations.push(`新增跨层依赖方向：${direction} [${kind}]（${current[kind]} 处，例：${samples.get(`${direction} [${kind}]`)}）`)
      }
    }
    continue
  }
  for (const kind of ['runtime', 'typeOnly']) {
    const before = Number(allowed[kind] || 0)
    const now = current[kind]
    if (now > before) {
      violations.push(`跨层依赖上涨：${direction} [${kind}]（${before} → ${now}；例：${samples.get(`${direction} [${kind}]`)}）`)
    }
  }
}

if (update) {
  if (violations.length > 0) {
    console.error('[skills-services-coupling] 拒绝更新基线：只允许收缩，以下耦合新增/上涨：')
    for (const v of violations) console.error(`  - ${v}`)
    process.exit(1)
  }
  const saved = writeBaseline(counts)
  const total = Object.values(saved.directions).reduce((sum, v) => sum + v.runtime + v.typeOnly, 0)
  console.log(`[skills-services-coupling] 基线已收缩：${Object.keys(saved.directions).length} 个方向 / ${total} 处跨层引用`)
  process.exit(0)
}

if (violations.length > 0) {
  console.error(`[skills-services-coupling] 失败：${violations.length} 处 skills↔services 耦合违规（只许下降）`)
  for (const v of violations) console.error(`  - ${v}`)
  process.exit(1)
}

const summary = Object.entries(counts)
  .map(([direction, v]) => `${direction}: runtime=${v.runtime}, typeOnly=${v.typeOnly}`)
  .join('；')
console.log(`[skills-services-coupling] 通过：${summary}`)
