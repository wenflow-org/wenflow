#!/usr/bin/env node
/**
 * 后端分层棘轮守卫（#76 / Phase 3.2.1）
 *
 * 背景：`src/services` 现 500+ 文件 / 14 万行，`modules/virtual-lab/routes/virtual-learners.ts` 曾长到 4102 行
 * （已按声明簇拆成 4 个子文件，入口 42 行）。拆分本身不防复发——本守卫用「只降不升」规则防止：
 *
 * 规则 A（方向倒置，按目录声明）：每个扫描目录可在 `SCOPES[].forbid` 声明不得反向依赖的目录。
 *   静态 import / 动态 import() / require() / export ... from 都算。services 沿用原有
 *   `services ↛ routes/middleware`；本轮为 gateway/composers/utils/middleware/events 补最小规则。
 *   历史遗留的少数跨层边（如 `utils/logger` 读取 gateway 请求上下文）登记在基线
 *   `directionExempt`，只许删除、不许新增（`--allow-grow` 也不放行）。
 *
 * 规则 B（超大文件守卫，分级 + 按目录预算）：
 *   B1 绝对硬顶：单个非测试 .ts 文件超过 HARD_CAP 行直接失败，`--allow-grow` **不放行**，必须拆。
 *   B2 冻结表：超过所在目录预算的文件登记进 `oversize`，记录当前行数。
 *      - 存量目录（services/routes/skills/agents/coordinators/modules）预算 1500 行，
 *        已登记文件保留 max(20 行, 1%) 容差（历史语义，加几行注释不逼人改基线）。
 *      - 新覆盖目录（gateway/composers/utils/middleware/events）预算 600 行，`strictGrowth: true`：
 *        新文件超过 600 行直接失败，冻结行数只许下降；两者 `--allow-grow` 均不放行。
 *   B3 登记：存量目录未登记的新文件超过预算直接失败；确需登记增长必须 `--update --allow-grow`。
 *   基线更新 `--update` 只允许收缩；`--allow-grow` 时 note 由脚本按提交与增长清单自动生成。
 *
 * 用法：
 *   node scripts/check-services-layering.mjs            # 校验（CI / npm run layering:check）
 *   node scripts/check-services-layering.mjs --update   # 代码拆小后下调基线（只许收缩）
 *   node scripts/check-services-layering.mjs --update --allow-grow   # 登记增长（note 自动生成）
 *   node scripts/check-services-layering.mjs --selftest # 纯函数自测，不读仓库
 */

import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { dirname, isAbsolute, join, posix, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const SRC = join(ROOT, 'src')
const BASELINE_PATH = join(ROOT, 'layering-budget-baseline.json')

/** 存量目录预算（与历史 `>1500 行文件` 口径一致）。 */
const LEGACY_BUDGET = 1500
/** 本轮新覆盖目录预算：新文件 600 行硬线。 */
const NEW_DIR_BUDGET = 600
/** B1 绝对硬顶：超过即失败，必须拆分。 */
const HARD_CAP = 2500
/** B2 容差带：仅存量目录的已登记文件允许增长，取 max(下限, 基线比例)。 */
const TOLERANCE_MIN = 20
const TOLERANCE_RATIO = 0.01

/**
 * 扫描与分层规则的唯一声明处。
 * - dir：相对 `src/` 的目录名
 * - budget：单文件行数预算
 * - forbid：本目录不得 import 的兄弟目录（相对 `src/`）
 * - strictGrowth：冻结表是否零容差（新覆盖目录为 true，只许下降）
 */
export const SCOPES = Object.freeze([
  {
    dir: 'services',
    budget: LEGACY_BUDGET,
    // services 不得反向依赖路由/中间件/仿真模块；12 条既有 virtual-lab 依赖已冻结在
    // layering-budget-baseline.json directionExempt，后续只许删除、不许新增。
    forbid: ['routes', 'middleware', 'modules/virtual-lab'],
    strictGrowth: false
  },
  { dir: 'routes', budget: LEGACY_BUDGET, forbid: [], strictGrowth: false },
  { dir: 'skills', budget: LEGACY_BUDGET, forbid: [], strictGrowth: false },
  { dir: 'agents', budget: LEGACY_BUDGET, forbid: [], strictGrowth: false },
  { dir: 'coordinators', budget: LEGACY_BUDGET, forbid: [], strictGrowth: false },
  // Phase 4.2：virtual-lab 已物理迁入 src/modules/virtual-lab，沿用原存量目录预算。
  // virtual-lab services 保持原 services 层的反向依赖约束（不得 import routes/middleware）。
  {
    dir: 'modules/virtual-lab/services',
    budget: LEGACY_BUDGET,
    forbid: ['routes', 'middleware'],
    strictGrowth: false
  },
  // Phase 4.2 边界收口：virtual-lab 全部源码（routes/coordinators/root）不得反向依赖主路由。
  // 共享的 lease-protocol / virtual-session-http 已下沉 core，会话历史映射已下沉 services/admin。
  { dir: 'modules/virtual-lab', budget: LEGACY_BUDGET, forbid: ['routes'], strictGrowth: false },
  { dir: 'modules', budget: LEGACY_BUDGET, forbid: ['routes'], strictGrowth: false },
  // 网关是执行基础层：不得反向依赖路由/编排/仿真/中间件/事件。
  // gateway → services/agents/skills 的历史边仍存在（secrets/超时/清单读取），本轮不强行清零。
  {
    dir: 'gateway',
    budget: NEW_DIR_BUDGET,
    forbid: ['routes', 'coordinators', 'modules/virtual-lab', 'middleware', 'events'],
    strictGrowth: true
  },
  { dir: 'composers', budget: NEW_DIR_BUDGET, forbid: ['routes'], strictGrowth: true },
  { dir: 'utils', budget: NEW_DIR_BUDGET, forbid: ['gateway', 'routes', 'services', 'skills', 'coordinators'], strictGrowth: true },
  { dir: 'middleware', budget: NEW_DIR_BUDGET, forbid: ['gateway', 'skills'], strictGrowth: true },
  { dir: 'events', budget: NEW_DIR_BUDGET, forbid: ['routes'], strictGrowth: true },
])

const toPosix = (p) => p.replace(/\\/g, '/')
const rel = (p) => posix.join(...relative(ROOT, p).split(/[\\/]/))

/** 文件所属扫描目录；不在扫描范围返回 undefined。相对路径按仓库根解析，兼容基线键与任意 cwd。 */
export function scopeFor(file, scopes = SCOPES) {
  const abs = isAbsolute(file) ? file : join(ROOT, file)
  const normalized = toPosix(relative(ROOT, abs))
  return scopes.find((scope) => normalized.startsWith(`src/${scope.dir}/`))
}

/** 文件适用的行数预算（未覆盖目录回退到存量预算）。 */
export function budgetFor(file, scopes = SCOPES) {
  return scopeFor(file, scopes)?.budget ?? LEGACY_BUDGET
}

/** 已登记文件允许增长的行数（不含基线本身）；strict 冻结表恒为 0。 */
export function growthTolerance(baselineLines, strictGrowth = false) {
  if (strictGrowth) return 0
  return Math.max(TOLERANCE_MIN, Math.ceil(baselineLines * TOLERANCE_RATIO))
}

/**
 * 单个文件的体积判定（纯函数，供自测）。
 * - > hardCap (2500)：hard 阻断（必须拆分，--allow-grow 不放行）
 * - > budget 且**未登记**：violation 阻断（新文件超预算必须拆分/登记；strict 目录不允许登记）
 * - 已登记但超出容差：violation（存量目录需要 --update --allow-grow 才能登记增长；strict 目录不允许）
 *   strictGrowth 目录容差为 0，涨 1 行即超出，`--allow-grow` 不放行。
 * - 已登记且在容差内：warn（存量目录加几行注释/小修复不逼人改基线；新目录提示冻结值）
 * @returns {{level:'hard'|'violation'|'warn'|'ok', message:string}}
 */
export function evaluateSize(file, lines, baselineLines, options = {}) {
  const {
    budget = LEGACY_BUDGET,
    hardCap = HARD_CAP,
    strictGrowth = false,
  } = options
  if (lines > hardCap) {
    return { level: 'hard', message: `${file} ${lines} 行，超过硬顶 ${hardCap} 行（必须拆分）` }
  }
  if (lines > budget) {
    if (baselineLines === undefined) {
      return {
        level: 'violation',
        message: strictGrowth
          ? `${file} ${lines} 行，超过 ${budget} 行硬顶且未登记；新文件必须拆分（--allow-grow 不放行）`
          : `${file} ${lines} 行，超过预算 ${budget} 行且未登记；请拆分，或 --update --allow-grow 登记`,
      }
    }
    const tolerance = growthTolerance(baselineLines, strictGrowth)
    if (lines > baselineLines + tolerance) {
      return {
        level: 'violation',
        message: strictGrowth
          ? `${file} 从 ${baselineLines} 涨到 ${lines} 行；冻结表只许下降，--allow-grow 不放行`
          : `${file} 从 ${baselineLines} 涨到 ${lines} 行，超出容差 ${tolerance} 行；确需增长请 --update --allow-grow`,
      }
    }
    return {
      level: 'warn',
      message: strictGrowth
        ? `${file} ${lines} 行（超过预算 ${budget} 行，冻结于基线；只许下降，硬顶 ${hardCap} 行）`
        : `${file} ${lines} 行（超过预算 ${budget} 行，在已登记的容差带内；硬顶 ${hardCap} 行）`,
    }
  }
  if (baselineLines !== undefined && lines > baselineLines + growthTolerance(baselineLines, strictGrowth)) {
    return { level: 'warn', message: `${file} 从 ${baselineLines} 涨到 ${lines} 行（提示关注体积）` }
  }
  return { level: 'ok', message: '' }
}

const ARGV = new Set(process.argv.slice(2))
const UPDATE = ARGV.has('--update')
const ALLOW_GROW = ARGV.has('--allow-grow')
const SELFTEST = ARGV.has('--selftest')

/** 递归收集源码文件（跳过测试与声明文件） */
export function walkSources(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) {
      if (name === '__tests__' || name === 'node_modules' || name === 'generated') continue
      walkSources(p, out)
    } else if (name.endsWith('.ts') && !name.endsWith('.d.ts') && !/\.(test|spec)\.ts$/.test(name)) {
      out.push(p)
    }
  }
  return out
}

/** 匹配静态 import / export ... from / 动态 import() / require() */
const IMPORT_RE = /(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"]([^'"]+)['"]/g

/**
 * 按 `SCOPES[].forbid` 检查反向依赖（相对路径解析后判定）。
 * 返回每条违规的 `{file, spec, from, to}`；同一文件同一 spec 可能多次出现。
 */
export function findDirectionViolations(files, readFile = (p) => readFileSync(p, 'utf8'), scopes = SCOPES) {
  const violations = []
  const srcPosix = toPosix(SRC)
  for (const file of files) {
    const scope = scopeFor(file, scopes)
    if (!scope || scope.forbid.length === 0) continue
    const abs = resolve(file)
    const text = readFile(abs)
    IMPORT_RE.lastIndex = 0
    let m
    while ((m = IMPORT_RE.exec(text))) {
      const spec = m[1]
      if (!spec.startsWith('.')) continue
      const target = toPosix(resolve(dirname(abs), spec))
        .replace(/\.(ts|js|tsx|jsx)$/, '')
        .replace(/\/index$/, '')
      for (const forbidden of scope.forbid) {
        const forbiddenRoot = `${srcPosix}/${forbidden}`
        if (target === forbiddenRoot || target.startsWith(`${forbiddenRoot}/`)) {
          violations.push({ file: rel(abs), spec, from: scope.dir, to: forbidden })
        }
      }
    }
  }
  return violations
}

/** 基线中记录反向依赖的稳定键。 */
export function directionKey(violation) {
  return `${violation.file} -> ${violation.spec}`
}

/** 统计源码行数（文件末尾无换行时 split 会少一行，统一按换行符数+1 计算） */
export function countLines(text) {
  return text.split('\n').length
}

/**
 * 找出所有超过预算的文件（用于基线重建与校验）。
 * @param {string} budgetOrFn 固定预算或 `(file) => number`
 */
export function findOversize(files, budgetOrFn = LEGACY_BUDGET, readFile = (p) => readFileSync(p, 'utf8')) {
  const resolveBudget = typeof budgetOrFn === 'function' ? budgetOrFn : () => budgetOrFn
  const result = {}
  for (const file of files) {
    const lines = countLines(readFile(file))
    if (lines > resolveBudget(file)) result[rel(file)] = lines
  }
  return result
}

function loadBaseline() {
  if (!existsSync(BASELINE_PATH)) {
    return { budgets: {}, oversize: {}, directionExempt: [], note: '' }
  }
  return JSON.parse(readFileSync(BASELINE_PATH, 'utf8'))
}

function configuredBudgets() {
  return Object.fromEntries(SCOPES.map((scope) => [scope.dir, scope.budget]))
}

function writeBaseline(next) {
  const sorted = {}
  for (const key of Object.keys(next.oversize).sort()) sorted[key] = next.oversize[key]
  const payload = {
    note: next.note || defaultNote(),
    budgets: next.budgets,
    oversize: sorted,
    directionExempt: [...new Set(next.directionExempt || [])].sort(),
  }
  writeFileSync(BASELINE_PATH, JSON.stringify(payload, null, 2) + '\n', 'utf8')
}

function defaultNote() {
  return `单个非测试 .ts 文件超过所在目录预算必须登记，冻结行数只许下降。services/routes/skills/agents/coordinators/modules 预算 ${LEGACY_BUDGET} 行（已登记文件保留 max(${TOLERANCE_MIN} 行, ${TOLERANCE_RATIO * 100}%) 容差）；gateway/composers/utils/middleware/events 预算 ${NEW_DIR_BUDGET} 行且零容差。超过硬顶 ${HARD_CAP} 行必须拆分（--allow-grow 不放行）。directionExempt 记录历史遗留反向依赖，只许删除、不许新增。`
}

function selftest() {
  const cases = []
  const serviceFile = join(SRC, 'services', 'a.ts')
  const serviceViolations = findDirectionViolations([serviceFile], () => `import x from '../routes/learning';\nimport y from '../middleware/auth';\nimport z from './ok';`)
  cases.push(['services→routes 导入被识别', serviceViolations.length === 2])
  cases.push(['services→middleware 导入被识别', serviceViolations.some((x) => x.to === 'middleware')])
  const virtualLabServiceViolations = findDirectionViolations(
    [join(SRC, 'modules', 'virtual-lab', 'services', 'x.ts')],
    () => `import a from '../../../routes/x';\nimport z from '../../learner-memory';`
  )
  cases.push(['virtual-lab services→routes 导入被识别', virtualLabServiceViolations.length === 1])
  const clean = findDirectionViolations([join(SRC, 'services', 'b.ts')], () => `import z from '../utils/logger';`)
  cases.push(['services 同层/工具导入不误报', clean.length === 0])

  const utilsViolations = findDirectionViolations([join(SRC, 'utils', 'x.ts')], () =>
    `import a from '../gateway/api-gateway/context';\nimport b from '../services/x.service';\nimport c from '../routes/y';\nimport d from '../skills/z';\nimport e from '../coordinators/w';\nimport ok from '../config/database';`)
  cases.push(['utils→gateway/services/routes/skills/coordinators 均被识别', utilsViolations.length === 5])
  cases.push(['utils→config 不误报', !utilsViolations.some((x) => x.spec.includes('config'))])
  const middlewareViolations = findDirectionViolations([join(SRC, 'middleware', 'x.ts')], () =>
    `import a from '../gateway/api-gateway/context';\nimport b from '../skills/protocol';\nimport c from '../services/auth/user-session.service';`)
  cases.push(['middleware→gateway/skills 被识别', middlewareViolations.length === 2])
  cases.push(['middleware→services 允许', !middlewareViolations.some((x) => x.to === 'services')])
  cases.push(['events→routes 被识别', findDirectionViolations([join(SRC, 'events', 'x.ts')], () => `import a from '../routes/x';`).length === 1])
  cases.push(['composers→routes 被识别', findDirectionViolations([join(SRC, 'composers', 'x.ts')], () => `import a from '../routes/x';`).length === 1])
  cases.push(['gateway 未声明 forbid，不误报', findDirectionViolations([join(SRC, 'gateway', 'x.ts')], () => `import a from '../services/x';`).length === 0])
  cases.push(['反向依赖键稳定', directionKey({ file: 'src/utils/x.ts', spec: '../gateway/y' }) === 'src/utils/x.ts -> ../gateway/y'])

  cases.push(['行数统计', countLines('a\nb\nc') === 3])
  const over = findOversize([join(SRC, 'services', 'c.ts')], 2, () => '1\n2\n3')
  cases.push(['超预算被识别', over['src/services/c.ts'] === 3])
  const under = findOversize([join(SRC, 'services', 'd.ts')], 3, () => '1\n2\n3')
  cases.push(['等于预算不告警', Object.keys(under).length === 0])
  const perDir = findOversize([join(SRC, 'utils', 'e.ts')], () => 2, () => '1\n2\n3')
  cases.push(['按目录预算函数生效', perDir['src/utils/e.ts'] === 3])

  // 存量目录 B2 容差带（>1500 只告警不阻断；≤1500 通过）
  cases.push(['容差下限恒为 20 行', growthTolerance(500) === 20])
  cases.push(['容差：1800 行基线仍取下限 20', growthTolerance(1800) === 20])
  cases.push(['容差按 1% 放大（5000 → 50）', growthTolerance(5000) === 50])
  cases.push(['已登记且在容差内只告警', evaluateSize('x.ts', 1815, 1800, { budget: 1500 }).level === 'warn'])
  cases.push(['超过预算且未登记 → 阻断（B3）', evaluateSize('x.ts', 1550, undefined, { budget: 1500 }).level === 'violation'])
  cases.push(['已登记但超出容差 → 阻断', evaluateSize('x.ts', 1830, 1800, { budget: 1500 }).level === 'violation'])
  cases.push(['1500 以内通过', evaluateSize('x.ts', 1200, undefined, { budget: 1500 }).level === 'ok'])

  // 新覆盖目录：600 行预算 + 冻结表零容差
  cases.push(['新目录 600 行以内通过', evaluateSize('x.ts', 600, undefined, { budget: 600, strictGrowth: true }).level === 'ok'])
  cases.push(['新目录 601 行未登记 → 阻断', evaluateSize('x.ts', 601, undefined, { budget: 600, strictGrowth: true }).level === 'violation'])
  cases.push(['新目录冻结值持平只告警', evaluateSize('x.ts', 637, 637, { budget: 600, strictGrowth: true }).level === 'warn'])
  cases.push(['新目录冻结值涨 1 行 → 阻断', evaluateSize('x.ts', 638, 637, { budget: 600, strictGrowth: true }).level === 'violation'])
  cases.push(['新目录冻结值下降 → 告警（可 --update 收缩）', evaluateSize('x.ts', 636, 637, { budget: 600, strictGrowth: true }).level === 'warn'])
  cases.push(['strict 目录容差恒为 0', growthTolerance(637, true) === 0])

  // B1 绝对硬顶
  cases.push(['超过硬顶即使已登记也失败', evaluateSize('x.ts', 2501, 2501, { budget: 600, strictGrowth: true }).level === 'hard'])
  cases.push(['恰好等于硬顶不失败', evaluateSize('x.ts', 2500, 2500, { budget: 600, strictGrowth: true }).level === 'warn'])
  cases.push(['硬顶判定不因基线而放行', evaluateSize('x.ts', 2501, 1000, { budget: 1500 }).level === 'hard'])

  // 声明式范围
  cases.push(['utils 预算为 600', budgetFor(join(SRC, 'utils', 'x.ts')) === 600])
  cases.push(['services 预算为 1500', budgetFor(join(SRC, 'services', 'x.ts')) === 1500])
  cases.push(['gateway 属于 strict 目录', scopeFor(join(SRC, 'gateway', 'x.ts'))?.strictGrowth === true])
  cases.push(['相对基线键按仓库根解析', scopeFor('src/gateway/api-gateway/router.ts')?.dir === 'gateway'])

  let failed = 0
  for (const [name, ok] of cases) {
    console.log(`${ok ? '✓' : '✗'} ${name}`)
    if (!ok) failed += 1
  }
  if (failed) {
    console.error(`[layering] 自测失败 ${failed} 例`)
    process.exit(1)
  }
  console.log('[layering] 自测通过')
}

/** 当前 HEAD 短 sha（仅用于 note 溯源；取不到就写 unknown，不让它影响判定）。 */
function headShort() {
  try {
    return execSync('git rev-parse --short HEAD', { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
  } catch {
    return 'unknown'
  }
}

/** --allow-grow 时按增长清单自动生成 note 段落，避免手写长篇说明。 */
export function appendGrowNote(note, previous, next, head = headShort(), now = new Date().toISOString().slice(0, 10)) {
  const added = Object.keys(next).filter((f) => previous[f] === undefined).map((f) => `${f} ${next[f]}（新登记）`)
  const grown = Object.keys(next).filter((f) => previous[f] !== undefined && next[f] > previous[f]).map((f) => `${f} ${previous[f]}→${next[f]}`)
  if (added.length === 0 && grown.length === 0) return note || ''
  return `${String(note || '').replace(/\s*$/, '')} ${now} --allow-grow 自动登记（HEAD ${head}）：${[...added, ...grown].join('、')}。`
}

function main() {
  if (SELFTEST) return selftest()

  const filesByScope = new Map(
    SCOPES.map((scope) => {
      const files = walkSources(join(SRC, scope.dir)).filter((file) => scopeFor(file) === scope)
      return [scope.dir, files]
    })
  )
  const allFiles = SCOPES.flatMap((scope) => filesByScope.get(scope.dir))
  const baseline = loadBaseline()
  const previous = baseline.oversize || {}
  const frozenDirections = new Set(baseline.directionExempt || [])

  const currentOversize = findOversize(allFiles, (file) => budgetFor(file))
  const directionViolations = findDirectionViolations(allFiles)
  const observedDirectionKeys = [...new Set(directionViolations.map(directionKey))].sort()
  const newDirections = observedDirectionKeys.filter((key) => !frozenDirections.has(key))
  const staleDirections = [...frozenDirections].filter((key) => !observedDirectionKeys.includes(key))

  const sizeViolations = []
  const sizeWarnings = []
  for (const [file, lines] of Object.entries(currentOversize)) {
    const scope = scopeFor(file)
    const verdict = evaluateSize(file, lines, previous[file], {
      budget: scope?.budget ?? LEGACY_BUDGET,
      strictGrowth: scope?.strictGrowth ?? false,
    })
    if (verdict.level === 'violation' || verdict.level === 'hard') sizeViolations.push(verdict.message)
    else if (verdict.level === 'warn') sizeWarnings.push(verdict.message)
  }

  // 基线里的预算若与声明式配置不一致，说明阈值被静默放宽/收紧，必须先改代码并重刷基线。
  const baselineBudgets = baseline.budgets || {}
  const budgetDrift = Object.entries(configuredBudgets()).filter(
    ([dir, budget]) => baselineBudgets[dir] !== undefined && baselineBudgets[dir] !== budget
  )

  if (UPDATE) {
    const nextOversize = { ...currentOversize }
    const problems = []
    // B1 绝对硬顶：--allow-grow 也不放行
    for (const [file, lines] of Object.entries(nextOversize)) {
      if (lines > HARD_CAP) problems.push(`${file} ${lines} 行超过硬顶 ${HARD_CAP} 行；必须拆分，--allow-grow 不放行`)
      const scope = scopeFor(file)
      if (!scope?.strictGrowth) continue
      const allowed = previous[file]
      if (allowed === undefined) {
        problems.push(`${file}（${lines} 行）超过 ${scope.budget} 行硬顶且未登记；新文件必须拆分，--allow-grow 不放行`)
      } else if (lines > allowed) {
        problems.push(`${file} 由 ${allowed} 涨到 ${lines} 行；冻结表只许下降，--allow-grow 不放行`)
      }
    }
    if (budgetDrift.length) {
      for (const [dir, budget] of budgetDrift) {
        problems.push(`${dir} 预算基线为 ${baselineBudgets[dir]}，脚本配置为 ${budget}；阈值调整需先确认并重刷基线`)
      }
    }
    // 反向依赖零新增：历史边只能删除，--allow-grow 同样不放行
    for (const key of newDirections) {
      problems.push(`新增反向依赖 ${key}；只许删除，--allow-grow 不放行`)
    }
    if (!ALLOW_GROW) {
      for (const [file, lines] of Object.entries(nextOversize)) {
        if (scopeFor(file)?.strictGrowth) continue // 上面已按零容差判定
        const allowed = previous[file]
        if (allowed === undefined) {
          problems.push(`${file}（${lines} 行）不在旧基线上；确需登记请加 --allow-grow`)
          continue
        }
        const tolerance = growthTolerance(allowed, false)
        if (lines > allowed + tolerance) {
          problems.push(`${file} 由 ${allowed} 涨到 ${lines} 行；超出容差 ${tolerance} 行，确需增长请加 --allow-grow`)
        }
      }
    }
    if (problems.length) {
      console.error('[layering] 拒绝更新基线：')
      for (const p of problems) console.error(`  - ${p}`)
      process.exit(1)
    }
    writeBaseline({
      note: ALLOW_GROW ? appendGrowNote(baseline.note, previous, nextOversize) : baseline.note,
      budgets: configuredBudgets(),
      oversize: nextOversize,
      directionExempt: observedDirectionKeys,
    })
    const shrunk = Object.keys(previous).filter((f) => nextOversize[f] === undefined || nextOversize[f] < previous[f])
    const prunedDirections = staleDirections.length
    console.log(
      `[layering] 基线已更新：${Object.keys(previous).length} → ${Object.keys(nextOversize).length} 项` +
        (shrunk.length ? `（收缩：${shrunk.join(', ')}）` : '') +
        (prunedDirections ? `；清理 ${prunedDirections} 条已消失的反向依赖豁免` : '')
    )
    return
  }

  const totalLines = allFiles.reduce((sum, file) => sum + countLines(readFileSync(file, 'utf8')), 0)
  const scopeSummary = SCOPES.map((scope) => `${scope.dir} ${filesByScope.get(scope.dir).length}`).join(' / ')
  const budgetSummary = SCOPES.map((scope) => `${scope.dir}=${scope.budget}`).join('，')
  console.log(
    `[layering] ${scopeSummary} 文件；合计 ${totalLines} 行；超过预算文件 ${Object.keys(currentOversize).length} 个` +
      `（基线 ${Object.keys(previous).length} 个）；预算 ${budgetSummary}；硬顶 ${HARD_CAP} 行`
  )

  if (sizeWarnings.length) {
    console.log('[layering] 容差内增长（不失败）：')
    for (const w of sizeWarnings) console.log(`  · ${w}`)
  }
  if (staleDirections.length) {
    console.log(`[layering] 基线中 ${staleDirections.length} 条反向依赖豁免已消失；可 --update 收缩：`)
    for (const key of staleDirections) console.log(`  · ${key}`)
  }
  if (observedDirectionKeys.length) {
    console.log(`[layering] 历史反向依赖（冻结 ${observedDirectionKeys.length} 条，只许减少）：`)
    for (const key of observedDirectionKeys) console.log(`  · ${key}${frozenDirections.has(key) ? '' : '（未登记）'}`)
  }

  if (newDirections.length === 0 && sizeViolations.length === 0 && budgetDrift.length === 0) {
    console.log(
      `[layering] ✓ 分层守卫通过（无新增反向依赖；${observedDirectionKeys.length} 条历史边已冻结；超大文件未越界）`
    )
    return
  }
  if (budgetDrift.length) {
    console.error('[layering] 基线预算与脚本配置不一致：')
    for (const [dir, budget] of budgetDrift) {
      console.error(`  - ${dir} 基线 ${baselineBudgets[dir]} / 配置 ${budget}`)
    }
  }
  if (newDirections.length) {
    console.error('[layering] 新增反向依赖（未在基线中登记）：')
    for (const key of newDirections) console.error(`  - ${key}`)
  }
  if (sizeViolations.length) {
    console.error('[layering] 超大文件守卫失败：')
    for (const v of sizeViolations) console.error(`  - ${v}`)
  }
  process.exit(1)
}

main()
