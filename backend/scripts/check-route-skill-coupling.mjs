#!/usr/bin/env node
/**
 * 路由层 → skills 耦合棘轮（2026-12-16，结构治理 P2）
 *
 * 规则：`src/routes/**`（排除测试）不得继续新增对 `src/skills/**` 的直接引用。
 * 路由应通过 services 消费技能能力；存量直接引用按文件冻结（runtime 与 type-only 分开计数）：
 *   - 新增文件出现引用、或在既有文件新增方向 / 计数上涨 → 直接失败；
 *   - 同文件删除/下沉导致计数下降 → 允许，可用 `--update` 收缩基线；
 *   - 只统计 `src/routes/**` 下非测试 `.ts` 文件（`__tests__` / `*.test.ts` / `*.spec.ts` / `*.d.ts` 排除）；
 *   - `import type` / `export type` 计入 typeOnly，其余静态/副作用/动态 import/require 计入 runtime。
 *   - 支持相对路径（`../skills/...`）与 `@/skills/...` 别名；目标必须解析到 `src/skills/**`。
 *
 * 用法：
 *   node scripts/check-route-skill-coupling.mjs              # 校验（npm run route-skill-coupling:check）
 *   node scripts/check-route-skill-coupling.mjs --update     # 解耦后收缩基线（只许下降）
 *   node scripts/check-route-skill-coupling.mjs --self-test  # checker 自测
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SRC = path.join(ROOT, 'src')
const ROUTES_DIR = path.join(SRC, 'routes')
const SKILLS_DIR = path.join(SRC, 'skills')
const BASELINE_PATH = path.join(ROOT, 'route-skill-coupling-baseline.json')
const SKIP_DIRS = new Set(['__tests__', 'node_modules', 'dist', 'generated'])

/** 静态 import / export ... from（允许跨行）；分组：import|export，type 前缀，模块说明符。 */
const STATIC_RE = /^[ \t]*(import|export)\s+(type\s+)?(?:[^;]*?)\bfrom\s*['"]([^'"]+)['"]/gm
/** 副作用 import 'x' */
const SIDE_EFFECT_RE = /^[ \t]*import\s*['"]([^'"]+)['"]/gm
/** 动态 import('x') / require('x') */
const DYNAMIC_RE = /\b(?:import|require)\s*\(\s*['"]([^'"]+)['"]\s*\)/g

const toPosix = (p) => p.replace(/\\/g, '/')
const rel = (p) => toPosix(path.relative(ROOT, p))

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (
      entry.name.endsWith('.ts')
      && !entry.name.endsWith('.d.ts')
      && !/\.(test|spec)\.ts$/.test(entry.name)
    ) {
      out.push(full)
    }
  }
  return out
}

/** 把注释替换为空格（保留换行与长度），避免注释里的示例 import 被误计。 */
function maskComments(source) {
  const blank = (m) => m.replace(/[^\n\r]/g, ' ')
  return source
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/^[ \t]*\/\/.*$/gm, blank)
}

function resolveModuleFile(fromFile, spec, { root = ROOT } = {}) {
  let base
  if (spec.startsWith('.')) {
    base = path.resolve(path.dirname(fromFile), spec)
  } else if (spec.startsWith('@/')) {
    base = path.resolve(root, 'src', spec.slice(2))
  } else if (spec.startsWith('src/')) {
    base = path.resolve(root, spec)
  } else {
    return null
  }
  const candidates = [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts'), path.join(base, 'index.tsx')]
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate
  }
  return null
}

function lineOf(text, index) {
  return text.slice(0, index).split(/\r?\n/).length
}

/** 提取源码里的全部模块引用（spec + 是否 type-only + 起始行号）。 */
export function collectImports(source) {
  const text = maskComments(source)
  const refs = []
  for (const re of [STATIC_RE, SIDE_EFFECT_RE, DYNAMIC_RE]) {
    re.lastIndex = 0
    let match
    while ((match = re.exec(text)) !== null) {
      if (re === STATIC_RE) {
        const [, , typePrefix, spec] = match
        refs.push({ spec, typeOnly: Boolean(typePrefix), line: lineOf(text, match.index) })
      } else if (re === SIDE_EFFECT_RE) {
        refs.push({ spec: match[1], typeOnly: false, line: lineOf(text, match.index) })
      } else {
        refs.push({ spec: match[1], typeOnly: false, line: lineOf(text, match.index) })
      }
    }
  }
  return refs.sort((a, b) => a.line - b.line)
}

function isInsideSkills(target, { skillsDir = SKILLS_DIR } = {}) {
  if (!target) return false
  const resolvedTarget = path.resolve(target)
  const resolvedSkills = path.resolve(skillsDir)
  const relative = path.relative(resolvedSkills, resolvedTarget)
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}

/** 统计单文件对 skills 的 runtime / typeOnly 引用数（isSkillsSpecifier 可注入便于自测）。 */
export function countCouplingInSource(source, isSkillsSpecifier) {
  const counts = { runtime: 0, typeOnly: 0 }
  const samples = []
  for (const ref of collectImports(source)) {
    if (!isSkillsSpecifier(ref.spec)) continue
    counts[ref.typeOnly ? 'typeOnly' : 'runtime'] += 1
    samples.push({ line: ref.line, spec: ref.spec, typeOnly: ref.typeOnly })
  }
  return { counts, samples }
}

/** 扫描 src/routes/**，返回按文件的 runtime / typeOnly 计数与 example 样本。 */
export function scanRoutes({
  routesDir = ROUTES_DIR,
  skillsDir = SKILLS_DIR,
  root = ROOT,
} = {}) {
  const files = {}
  const samples = {}
  const totals = { runtime: 0, typeOnly: 0 }
  for (const file of walk(routesDir)) {
    const source = fs.readFileSync(file, 'utf8')
    const { counts, samples: fileSamples } = countCouplingInSource(source, (spec) =>
      isInsideSkills(resolveModuleFile(file, spec, { root }), { skillsDir })
    )
    if (counts.runtime === 0 && counts.typeOnly === 0) continue
    const key = rel(file)
    files[key] = counts
    totals.runtime += counts.runtime
    totals.typeOnly += counts.typeOnly
    samples[key] = fileSamples
  }
  return { files, samples, totals }
}

/** 棘轮判定：新增文件/方向或计数上涨失败；下降允许（返回 shrink 列表供 --update 提示）。 */
export function evaluateRatchet(currentFiles, baselineFiles) {
  const violations = []
  const shrunk = []
  for (const [file, current] of Object.entries(currentFiles)) {
    const allowed = baselineFiles[file]
    if (!allowed) {
      violations.push(
        `${file}: 新增路由→skills 直接引用（runtime=${current.runtime}, typeOnly=${current.typeOnly}）`
      )
      continue
    }
    for (const kind of ['runtime', 'typeOnly']) {
      const before = Number(allowed[kind] || 0)
      const now = current[kind]
      if (now > before) {
        violations.push(`${file}: ${kind} 引用从 ${before} 涨到 ${now}（棘轮只减不增）`)
      } else if (now < before) {
        shrunk.push(`${file}: ${kind} ${before} → ${now}`)
      }
    }
  }
  for (const file of Object.keys(baselineFiles)) {
    if (!Object.prototype.hasOwnProperty.call(currentFiles, file)) {
      shrunk.push(`${file}: 已清零（原 runtime=${baselineFiles[file].runtime}, typeOnly=${baselineFiles[file].typeOnly}）`)
    }
  }
  return { violations, shrunk }
}

function formatBaseline({ files, totals }) {
  const sortedFiles = Object.fromEntries(
    Object.entries(files)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([file, counts]) => [file, { runtime: counts.runtime, typeOnly: counts.typeOnly }])
  )
  return {
    generatedAt: new Date().toISOString().slice(0, 10),
    note: '路由层 → skills 直接 import 计数冻结表（按文件区分 runtime / typeOnly）；只许下降，新增文件/引用或计数上涨失败。--update 仅允许收缩。',
    rule: 'src/routes/**（不含测试）直接 import src/skills/**（相对路径或 @/skills）按文件计数；import type / export type 计入 typeOnly，其余静态/副作用/动态 import/require 计入 runtime。',
    totals: { runtime: totals.runtime, typeOnly: totals.typeOnly },
    files: sortedFiles,
  }
}

function readBaseline() {
  if (!fs.existsSync(BASELINE_PATH)) return null
  try {
    const parsed = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'))
    if (!parsed || typeof parsed.files !== 'object' || parsed.files === null || Array.isArray(parsed.files)) {
      throw new Error('files 字段缺失或非法')
    }
    return parsed
  } catch (error) {
    console.error(
      `[route-skill-coupling] 基线读取失败：${rel(BASELINE_PATH)} — ${error instanceof Error ? error.message : String(error)}`
    )
    process.exit(1)
  }
}

function writeBaseline(scan) {
  const payload = formatBaseline(scan)
  fs.writeFileSync(BASELINE_PATH, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  return payload
}

function runSelfTest() {
  const isSkills = (spec) => /^\.\.\/(?:\.\.\/)?skills\//.test(spec) || spec.startsWith('@/skills/')
  const cases = [
    {
      name: 'runtime 静态 import 被计数',
      source: `import { x } from '../skills/foo/bar';\nconst y = 1;`,
      expected: { runtime: 1, typeOnly: 0 },
    },
    {
      name: 'import type 与 export type 计入 typeOnly',
      source: `import type { A } from '../skills/a';\nexport type { B } from '../skills/b';`,
      expected: { runtime: 0, typeOnly: 2 },
    },
    {
      name: '动态 import / require / 副作用 import 计入 runtime',
      source: `const a = await import('../../skills/a');\nconst b = require('../skills/b');\nimport '../skills/c';`,
      expected: { runtime: 3, typeOnly: 0 },
    },
    {
      name: '非 skills 引用与注释里的示例不计入',
      source: `// import { x } from '../skills/comment-only';\nimport { y } from '../services/foo';\n/* export * from '../skills/block-comment' */`,
      expected: { runtime: 0, typeOnly: 0 },
    },
    {
      name: '@/skills 别名计入',
      source: `import { z } from '@/skills/foo';`,
      expected: { runtime: 1, typeOnly: 0 },
    },
  ]
  let failed = 0
  for (const testCase of cases) {
    const { counts } = countCouplingInSource(testCase.source, isSkills)
    if (counts.runtime !== testCase.expected.runtime || counts.typeOnly !== testCase.expected.typeOnly) {
      failed++
      console.error(
        `✗ self-test: ${testCase.name}（期望 runtime=${testCase.expected.runtime}, typeOnly=${testCase.expected.typeOnly}；实际 runtime=${counts.runtime}, typeOnly=${counts.typeOnly}）`
      )
    } else {
      console.log(`✓ self-test: ${testCase.name}`)
    }
  }

  const ratchetCases = [
    {
      name: '计数下降允许并提示可收缩',
      current: { 'src/routes/a.ts': { runtime: 1, typeOnly: 0 } },
      baseline: { 'src/routes/a.ts': { runtime: 2, typeOnly: 0 } },
      expectViolation: false,
    },
    {
      name: '计数上涨拒绝',
      current: { 'src/routes/a.ts': { runtime: 2, typeOnly: 0 } },
      baseline: { 'src/routes/a.ts': { runtime: 1, typeOnly: 0 } },
      expectViolation: true,
    },
    {
      name: '新文件引用拒绝',
      current: { 'src/routes/b.ts': { runtime: 1, typeOnly: 0 } },
      baseline: { 'src/routes/a.ts': { runtime: 1, typeOnly: 0 } },
      expectViolation: true,
    },
    {
      name: 'typeOnly 单独上涨拒绝',
      current: { 'src/routes/a.ts': { runtime: 1, typeOnly: 2 } },
      baseline: { 'src/routes/a.ts': { runtime: 1, typeOnly: 1 } },
      expectViolation: true,
    },
  ]
  for (const testCase of ratchetCases) {
    const { violations } = evaluateRatchet(testCase.current, testCase.baseline)
    const hasViolation = violations.length > 0
    if (hasViolation !== testCase.expectViolation) {
      failed++
      console.error(
        `✗ self-test(ratchet): ${testCase.name}（期望${testCase.expectViolation ? '拒绝' : '允许'}，实际 violations=${JSON.stringify(violations)}）`
      )
    } else {
      console.log(`✓ self-test(ratchet): ${testCase.name}`)
    }
  }

  if (failed > 0) {
    console.error(`\n自测失败：${failed} 个用例`)
    process.exit(1)
  }
  console.log(`\n✓ 自测通过（${cases.length + ratchetCases.length} 个用例）`)
}

function printSamples(file, kind, samples) {
  const matching = (samples[file] || []).filter((sample) => (kind === 'typeOnly') === sample.typeOnly)
  const sample = matching[0]
  if (!sample) return ''
  return `（例：第 ${sample.line} 行 -> ${sample.spec}）`
}

function main() {
  if (process.argv.includes('--self-test')) {
    runSelfTest()
    return
  }

  const update = process.argv.includes('--update')
  const scan = scanRoutes()
  const baseline = readBaseline()

  if (baseline === null) {
    if (update) {
      const saved = writeBaseline(scan)
      console.log(
        `[route-skill-coupling] 已生成初始基线：${Object.keys(saved.files).length} 个路由文件（runtime=${saved.totals.runtime}, typeOnly=${saved.totals.typeOnly}）`
      )
      return
    }
    console.error('[route-skill-coupling] 基线文件不存在；首次请运行 --update 生成')
    process.exit(1)
  }

  const baselineFiles = baseline.files || {}
  const { violations, shrunk } = evaluateRatchet(scan.files, baselineFiles)

  if (update) {
    if (violations.length > 0) {
      console.error('[route-skill-coupling] 拒绝更新基线：只允许收缩，以下耦合新增/上涨：')
      for (const violation of violations) console.error(`  - ${violation}`)
      process.exit(1)
    }
    const saved = writeBaseline(scan)
    console.log(
      `[route-skill-coupling] 基线已收缩：${Object.keys(saved.files).length} 个路由文件（runtime=${saved.totals.runtime}, typeOnly=${saved.totals.typeOnly}）`
    )
    return
  }

  if (violations.length > 0) {
    console.error(`[route-skill-coupling] 失败：${violations.length} 处路由→skills 耦合违规（只许下降）`)
    for (const violation of violations) {
      const fileMatch = violation.match(/^(src\/routes\/[^:]+):\s*(runtime|typeOnly)/)
      const sample = fileMatch ? printSamples(fileMatch[1], fileMatch[2], scan.samples) : ''
      console.error(`  - ${violation}${sample}`)
    }
    process.exit(1)
  }

  if (shrunk.length > 0) {
    console.log(`提示：${shrunk.length} 项耦合已下降，可运行 --update 收缩基线：`)
    for (const item of shrunk) console.log(`  - ${item}`)
  }
  const baselineTotals = baseline.totals || { runtime: 0, typeOnly: 0 }
  console.log(
    `[route-skill-coupling] 通过：${Object.keys(scan.files).length} 个路由文件直接引用 skills（runtime=${scan.totals.runtime}, typeOnly=${scan.totals.typeOnly}；基线 runtime=${baselineTotals.runtime}, typeOnly=${baselineTotals.typeOnly}）`
  )
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
