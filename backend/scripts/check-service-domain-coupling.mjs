#!/usr/bin/env node
/**
 * 服务域耦合棘轮（2026-12-16，结构治理第一批）
 *
 * 背景：`backend/src/services` 38 个领域目录中，runtime import 存在大量跨域双向依赖，
 * 其中 19 个域处于同一个强连通分量（v0.4.0 冻结基线实测，以 `doc/architecture/FREEZE_BASELINE.md` 为准）。
 * 现有 `check-services-layering.mjs` 只约束目录级反向边（services ↛ routes 等），
 * 不防领域间继续互相引用。
 *
 * 本守卫以「领域 A -> 领域 B」为粒度冻结现有跨域引用计数：
 * - 新增领域对（基线里没有）→ 直接失败；
 * - 已有领域对计数上涨 → 失败；
 * - 同文件标准库/域内引用、`import type` 不计入（类型耦合不阻止运行时循环）。
 *
 * 用法：
 *   node scripts/check-service-domain-coupling.mjs            # 校验
 *   node scripts/check-service-domain-coupling.mjs --update   # 代码解耦后收缩基线（只许下降）
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SRC = path.join(ROOT, 'src', 'services')
const BASELINE_PATH = path.join(ROOT, 'service-domain-coupling-baseline.json')
const SKIP_DIRS = new Set(['__tests__', 'node_modules', 'generated', 'dist'])
const IMPORT_RE = /(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"](\.[^'"]+)['"]/g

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

/** 逐行扫描以排除 import type / export type（它们不形成运行时循环）。 */
export function scanCoupling(srcDir = SRC) {
  const counts = {}
  const samples = new Map()
  for (const file of walk(srcDir)) {
    const fromDomain = toPosix(path.relative(srcDir, file)).split('/')[0]
    if (!fromDomain || fromDomain === '..') continue
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/)
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]
      if (/^\s*(?:import|export)\s+type\b/.test(line)) continue
      IMPORT_RE.lastIndex = 0
      let match
      while ((match = IMPORT_RE.exec(line))) {
        const target = resolveRelative(file, match[1])
        if (!target || !target.startsWith(srcDir)) continue
        const toDomain = toPosix(path.relative(srcDir, target)).split('/')[0]
        if (!toDomain || toDomain === fromDomain) continue
        const key = `${fromDomain} -> ${toDomain}`
        counts[key] = (counts[key] || 0) + 1
        if (!samples.has(key)) samples.set(key, `${rel(file)}:${i + 1} -> ${rel(target)}`)
      }
    }
  }
  return { counts, samples }
}

function readBaseline() {
  if (!fs.existsSync(BASELINE_PATH)) return null
  try {
    const parsed = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'))
    if (!parsed || typeof parsed.edges !== 'object' || Array.isArray(parsed.edges)) {
      throw new Error('edges 字段缺失或非法')
    }
    return parsed
  } catch (error) {
    console.error(`[service-domain-coupling] 基线读取失败：${BASELINE_PATH} — ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}

function writeBaseline(counts) {
  const edges = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)))
  const payload = {
    generatedAt: new Date().toISOString().slice(0, 10),
    note: 'services 域间 runtime import 计数冻结表（领域 A -> 领域 B）；只许下降，新增领域对或计数上涨失败。--update 仅允许收缩。',
    edges,
  }
  fs.writeFileSync(BASELINE_PATH, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  return payload
}

const update = process.argv.includes('--update')
const { counts, samples } = scanCoupling()
const baseline = readBaseline()

if (update && baseline === null) {
  const saved = writeBaseline(counts)
  console.log(`[service-domain-coupling] 已生成初始基线：${Object.keys(saved.edges).length} 条领域耦合边（跨域 import ${Object.values(counts).reduce((a, b) => a + b, 0)} 处）`)
  process.exit(0)
}

if (baseline === null) {
  console.error('[service-domain-coupling] 基线文件不存在；首次请运行 --update 生成')
  process.exit(1)
}

const violations = []
for (const [key, count] of Object.entries(counts)) {
  const allowed = baseline.edges[key]
  if (allowed === undefined) {
    violations.push(`新增跨域依赖：${key}（${count} 处，例：${samples.get(key)}）`)
  } else if (count > allowed) {
    violations.push(`跨域依赖上涨：${key}（${allowed} → ${count}；例：${samples.get(key)}）`)
  }
}

if (update) {
  if (violations.length > 0) {
    console.error('[service-domain-coupling] 拒绝更新基线：只允许收缩，以下领域耦合新增/上涨：')
    for (const v of violations) console.error(`  - ${v}`)
    process.exit(1)
  }
  writeBaseline(counts)
  const removed = Object.keys(baseline.edges).filter((k) => counts[k] === undefined).length
  console.log(`[service-domain-coupling] 基线已收缩：保留 ${Object.keys(counts).length} 条，移除 ${removed} 条`)
  process.exit(0)
}

if (violations.length > 0) {
  console.error(`[service-domain-coupling] 失败：${violations.length} 处服务域耦合违规（只许下降）`)
  for (const v of violations) console.error(`  - ${v}`)
  process.exit(1)
}

const removed = Object.keys(baseline.edges).filter((k) => counts[k] === undefined).length
console.log(
  `[service-domain-coupling] 通过：${Object.keys(counts).length} 条领域耦合边 / ${Object.values(counts).reduce((a, b) => a + b, 0)} 处跨域引用（基线 ${Object.keys(baseline.edges).length} 条；已解耦 ${removed} 条可 --update 收缩）`
)
