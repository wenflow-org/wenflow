#!/usr/bin/env node
/**
 * skills ↔ services 耦合棘轮（2026-12-16 建立；2026-12-28 改为按目标模块去重计数）
 *
 * 背景：`backend/src/skills` 与 `backend/src/services` 存在大量双向跨层引用；
 * `check-services-layering.mjs` 的 `skills.forbid` 为空，不防双向依赖继续扩散。
 *
 * 计数口径（2026-12-28 修订）：按「方向 × runtime/typeOnly × **目标模块文件**」去重，
 * 同一目标模块被多个源文件引用只计 1 次。旧口径按「源文件 × import」计数，
 * 把一个大文件拆成多个模块时，同一批共享类型/工具被新模块分别 import 会导致计数上涨，
 * 守卫会把合法的模块化拆分误判为耦合增长（2026-12-28 path-material-collect 拆分实测）。
 * 现在：
 * - 新增一个此前没有的跨层目标模块/方向 → 计数上涨，直接失败；
 * - 同方向解耦导致目标模块数下降 → 允许，可用 `--update` 收缩基线；
 * - 只统计 `src/**` 下非测试 `.ts` 文件（`__tests__` / `*.test.ts` / `*.spec.ts` 排除），
 *   `import type` / `export type` 计入 typeOnly，其余静态/动态/require 引用计入 runtime。
 *
 * 用法：
 *   node scripts/check-skills-services-coupling.mjs            # 校验
 *   node scripts/check-skills-services-coupling.mjs --update   # 解耦后收缩基线（只许下降）
 *   node scripts/check-skills-services-coupling.mjs --selftest # 纯函数自测，不读仓库
 */
import assert from 'node:assert/strict'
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

  const countedTargets = new Map()
  const add = (direction, kind, file, index, target) => {
    const sampleKey = `${direction} [${kind}]`
    const targetKey = rel(target)
    if (!countedTargets.has(sampleKey)) countedTargets.set(sampleKey, new Set())
    const seen = countedTargets.get(sampleKey)
    if (seen.has(targetKey)) return
    seen.add(targetKey)
    counts[direction][kind] += 1
    if (!samples.has(sampleKey)) {
      samples.set(sampleKey, `${rel(file)}:${lineOf(fileContentCache.get(file) || '', index)} -> ${targetKey}`)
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
  const targets = {}
  for (const direction of Object.keys(counts)) {
    targets[direction] = {
      runtime: [...(countedTargets.get(`${direction} [runtime]`) || [])].sort((a, b) => a.localeCompare(b)),
      typeOnly: [...(countedTargets.get(`${direction} [typeOnly]`) || [])].sort((a, b) => a.localeCompare(b)),
    }
  }
  return { counts, targets, samples }
}

/**
 * 纯函数对比：
 * - 若基线包含 `*Targets` 数组：做集合差，任何不在基线集合中的新目标模块都判违规（即使总计数不变，防“删旧加新”绕过）；
 * - 兼容旧版仅计数基线（`runtime`/`typeOnly` 数字）：若未带 `*Targets`，按 `now > before` 检查，允许 `--update` 平滑升级为集合基线。
 */
export function compareCoupling(currentTargets, currentCounts, baseline, samples = new Map()) {
  const violations = []
  let hasLegacyCountOnly = false

  for (const [direction, current] of Object.entries(currentCounts)) {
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
      const targetKey = kind === 'runtime' ? 'runtimeTargets' : 'typeOnlyTargets'
      const baselineTargets = allowed[targetKey]
      if (Array.isArray(baselineTargets)) {
        const allowedSet = new Set(baselineTargets)
        const nowTargets = currentTargets?.[direction]?.[kind] || []
        const added = nowTargets.filter((item) => !allowedSet.has(item))
        if (added.length > 0) {
          const preview = added.slice(0, 5).join(', ')
          const suffix = added.length > 5 ? ` 等 ${added.length} 个` : ''
          violations.push(
            `新增跨层目标模块（集合差）：${direction} [${kind}]（+${added.length}：${preview}${suffix}）`
          )
        }
      } else {
        hasLegacyCountOnly = true
        const before = Number(allowed[kind] || 0)
        const now = current[kind]
        if (now > before) {
          violations.push(`跨层依赖上涨：${direction} [${kind}]（${before} → ${now}；例：${samples.get(`${direction} [${kind}]`)}）`)
        }
      }
    }
  }

  return { violations, hasLegacyCountOnly }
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

function writeBaseline(counts, targets) {
  const directions = Object.fromEntries(
    Object.entries(counts)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => [
        k,
        {
          runtime: v.runtime,
          typeOnly: v.typeOnly,
          runtimeTargets: [...(targets?.[k]?.runtime || [])].sort((a, b) => a.localeCompare(b)),
          typeOnlyTargets: [...(targets?.[k]?.typeOnly || [])].sort((a, b) => a.localeCompare(b)),
        },
      ])
  )
  const payload = {
    generatedAt: new Date().toISOString().slice(0, 10),
    note: 'skills ↔ services 跨层依赖目标模块冻结表（按方向 × runtime/typeOnly 去重并保存排序目标集合：集合差校验防“删旧加新”绕过）；只许收缩，新增方向或基线外目标模块失败。--update 仅允许收缩。',
    directions,
  }
  fs.writeFileSync(BASELINE_PATH, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  return payload
}

function runSelfTest() {
  const base = {
    directions: {
      'skills -> services': {
        runtime: 2,
        typeOnly: 1,
        runtimeTargets: ['src/services/a.ts', 'src/services/b.ts'],
        typeOnlyTargets: ['src/services/t.ts'],
      },
    },
  }

  // 1) 目标集合不变 → 通过
  const same = compareCoupling(
    { 'skills -> services': { runtime: ['src/services/a.ts', 'src/services/b.ts'], typeOnly: ['src/services/t.ts'] } },
    { 'skills -> services': { runtime: 2, typeOnly: 1 } },
    base
  )
  assert.equal(same.violations.length, 0, '集合不变应通过')

  // 2) 目标集合收缩（删 1 个旧目标）→ 通过
  const shrunk = compareCoupling(
    { 'skills -> services': { runtime: ['src/services/a.ts'], typeOnly: ['src/services/t.ts'] } },
    { 'skills -> services': { runtime: 1, typeOnly: 1 } },
    base
  )
  assert.equal(shrunk.violations.length, 0, '集合收缩应通过')

  // 3) 删 1 个旧目标 + 增 1 个新目标（总计数不变）→ 必须拦截失败
  const swapped = compareCoupling(
    { 'skills -> services': { runtime: ['src/services/a.ts', 'src/services/c.ts'], typeOnly: ['src/services/t.ts'] } },
    { 'skills -> services': { runtime: 2, typeOnly: 1 } },
    base
  )
  assert.equal(swapped.violations.length, 1, '删旧加新（计数不变）必须被集合差拦截')
  assert.match(swapped.violations[0], /src\/services\/c\.ts/, '违规信息应包含新增目标模块路径')

  console.log('[skills-services-coupling] selftest 通过（3/3：不变/收缩/删旧加新拦截）')
}

if (process.argv.includes('--selftest')) {
  runSelfTest()
  process.exit(0)
}

const update = process.argv.includes('--update')
const { counts, targets, samples } = scanCoupling()
const baseline = readBaseline()

if (update && baseline === null) {
  const saved = writeBaseline(counts, targets)
  const total = Object.values(saved.directions).reduce((sum, v) => sum + v.runtime + v.typeOnly, 0)
  console.log(`[skills-services-coupling] 已生成初始基线：${Object.keys(saved.directions).length} 个方向 / ${total} 个跨层目标模块`)
  process.exit(0)
}

if (baseline === null) {
  console.error('[skills-services-coupling] 基线文件不存在；首次请运行 --update 生成')
  process.exit(1)
}

const { violations, hasLegacyCountOnly } = compareCoupling(targets, counts, baseline, samples)

if (update) {
  if (violations.length > 0) {
    console.error('[skills-services-coupling] 拒绝更新基线：只允许收缩，以下耦合新增/上涨：')
    for (const v of violations) console.error(`  - ${v}`)
    process.exit(1)
  }
  const saved = writeBaseline(counts, targets)
  const total = Object.values(saved.directions).reduce((sum, v) => sum + v.runtime + v.typeOnly, 0)
  const action = hasLegacyCountOnly ? '基线已升级为目标集合并收缩' : '基线已收缩'
  console.log(`[skills-services-coupling] ${action}：${Object.keys(saved.directions).length} 个方向 / ${total} 个跨层目标模块`)
  process.exit(0)
}

if (violations.length > 0) {
  console.error(`[skills-services-coupling] 失败：${violations.length} 处 skills↔services 耦合违规（只许收缩）`)
  for (const v of violations) console.error(`  - ${v}`)
  process.exit(1)
}

const summary = Object.entries(counts)
  .map(([direction, v]) => `${direction}: runtime=${v.runtime}, typeOnly=${v.typeOnly}`)
  .join('；')
console.log(`[skills-services-coupling] 通过：${summary}`)
