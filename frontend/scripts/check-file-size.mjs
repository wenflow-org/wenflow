#!/usr/bin/env node
/**
 * 前端单文件体积棘轮（2026-12-16，结构治理第一批）
 *
 * 规则：`frontend/src` 下非测试 `.vue/.ts/.css` 文件超过 500 行即登记进
 * `filesize-baseline.json`，之后只许下降：新增超预算文件或已登记文件行数上涨直接失败。
 * `--update` 仅允许收缩基线（拆小文件后刷新冻结值）；基线文件不存在时可用 `--update` 首次生成。
 *
 * 与后端 `backend/scripts/check-services-layering.mjs` 的分级预算互补：
 * 后端已有存量目录 1500 / 新目录 600 / 硬顶 2500 的分层守卫，前端此前没有同等级约束。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SRC = path.join(ROOT, 'src')
const BASELINE_PATH = path.join(ROOT, 'filesize-baseline.json')
const BUDGET = 500
const SKIP_DIRS = new Set(['__tests__', 'node_modules', 'dist', '.zcode'])
const EXT_RE = /\.(vue|ts|css)$/
const TEST_RE = /\.(test|spec)\.ts$|\.d\.ts$/

const toPosix = (p) => p.replace(/\\/g, '/')
const rel = (p) => toPosix(path.relative(ROOT, p))

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (EXT_RE.test(entry.name) && !TEST_RE.test(entry.name)) out.push(full)
  }
  return out
}

function countLines(text) {
  return text.split(/\r?\n/).length
}

function scan() {
  const oversize = {}
  let total = 0
  for (const file of walk(SRC)) {
    total += 1
    const lines = countLines(fs.readFileSync(file, 'utf8'))
    if (lines > BUDGET) oversize[rel(file)] = lines
  }
  return { total, oversize }
}

function loadBaseline() {
  if (!fs.existsSync(BASELINE_PATH)) return null
  try {
    const parsed = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'))
    if (!parsed || typeof parsed.files !== 'object' || Array.isArray(parsed.files)) {
      throw new Error('files 字段缺失或非法')
    }
    return parsed
  } catch (error) {
    console.error(`[frontend-filesize] 基线读取失败：${BASELINE_PATH} — ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}

function writeBaseline(files) {
  const payload = {
    generatedAt: new Date().toISOString().slice(0, 10),
    budget: BUDGET,
    note: 'frontend/src 非测试 .vue/.ts/.css 超过 500 行文件冻结表；只许下降，--update 仅允许收缩。',
    files: Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b))),
  }
  fs.writeFileSync(BASELINE_PATH, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  return payload
}

const update = process.argv.includes('--update')
const current = scan()
const baseline = loadBaseline()

if (update && baseline === null) {
  const saved = writeBaseline(current.oversize)
  console.log(`[frontend-filesize] 已生成初始基线：${Object.keys(saved.files).length} 个超预算文件（扫描 ${current.total} 个文件）`)
  process.exit(0)
}

if (baseline === null) {
  console.error('[frontend-filesize] 基线文件不存在；首次请运行 --update 生成')
  process.exit(1)
}

const violations = []
for (const [file, lines] of Object.entries(current.oversize)) {
  const frozen = baseline.files[file]
  if (frozen === undefined) {
    violations.push(`新增超预算文件：${file}（${lines} 行 > ${BUDGET}；请拆分职责）`)
  } else if (lines > frozen) {
    violations.push(`已登记文件上涨：${file}（${frozen} → ${lines} 行；只许下降）`)
  }
}

if (update) {
  if (violations.length > 0) {
    console.error('[frontend-filesize] 拒绝更新基线：只允许收缩，以下文件新增/上涨：')
    for (const v of violations) console.error(`  - ${v}`)
    process.exit(1)
  }
  const saved = writeBaseline(current.oversize)
  const removed = Object.keys(baseline.files).filter((f) => saved.files[f] === undefined).length
  console.log(`[frontend-filesize] 基线已收缩：冻结 ${Object.keys(saved.files).length} 个文件，移除 ${removed} 个已拆小文件`)
  process.exit(0)
}

if (violations.length > 0) {
  console.error(`[frontend-filesize] 失败：发现 ${violations.length} 处超预算增长（阈值 ${BUDGET} 行）`)
  for (const v of violations) console.error(`  - ${v}`)
  process.exit(1)
}

const removed = Object.keys(baseline.files).filter((f) => current.oversize[f] === undefined).length
console.log(
  `[frontend-filesize] 通过：扫描 ${current.total} 个文件；超预算冻结 ${Object.keys(current.oversize).length} 个（基线 ${Object.keys(baseline.files).length} 个；已拆小 ${removed} 个，可 --update 收缩）；无新增/上涨`
)
