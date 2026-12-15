#!/usr/bin/env node
/**
 * 后端路由「请求体校验」守卫（Phase 2.2 / per-handler 加固）
 *
 * 规则：`src/routes/**`（不含测试）逐个路由注册的 handler 分析：
 *   只要该 handler 链里出现 `req.body`，就必须在**首次 body 访问之前**出现
 *   `validateBody(` / `validate(` / `parseInput(`，或等价的 Zod `schema.parse/safeParse`。
 *
 * 旧实现「文件任意位置 import 了 core/validation 就整文件免检」会放过
 * 「import 了但没给这个 handler 接校验」以及空壳 schema，因此改为按 handler 判定：
 *   - handler 链 = `router.get/post/put/patch/delete(...)`（含 `app.*`）的完整参数列表；
 *   - 多行 / async / 箭头函数 / 中间件链都在同一注册调用内自然覆盖；
 *   - 用轻量词法扫描（注释/字符串/模板/正则先打码）做括号配对，不引入 AST 库。
 *
 * 棘轮（只降不升）：
 *   - 违规 handler 列表只许缩短；
 *   - 单个 handler 的裸 `req.body` 访问次数只许下降。
 *
 * 用法：
 *   node scripts/check-route-input-validation.mjs             # 校验（npm run route-input:check）
 *   node scripts/check-route-input-validation.mjs --self-test # checker 自测
 *   node scripts/check-route-input-validation.mjs --update    # 收敛后下调基线
 *   node scripts/check-route-input-validation.mjs --update --allow-grow  # 仅重建基线时使用
 */

import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, posix, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const ROUTE_DIRS = [
  join(ROOT, 'src', 'routes'),
  join(ROOT, 'src', 'modules', 'virtual-lab', 'routes'),
]
const BASELINE_PATH = join(ROOT, 'route-input-validation-baseline.json')

const rel = (p) => posix.join(...relative(ROOT, p).split(/[\\/]/))

const ROUTE_CALL_RE = /\b(?:router|app)\s*\.\s*(get|post|put|patch|delete|all|options|head)\s*\(/g
const BODY_ACCESS_RE = /\breq\s*\.\s*body\b/g
/**
 * 认可的校验入口：
 *   - 强标记（中间件/显式调用，只要在首次 body 访问前即可）：
 *     validateBody( / validate( / parseInput(
 *   - Zod 等值写法：`xxxSchema.parse(` / `xxxSchema.pick(...).parse(` / 任意 `.safeParse(`
 *     必须与首次 body 访问处于同一条语句（中间没有 `;`），避免「先解析别的值、再裸读 body」漏检。
 * 不使用裸 `.parse(`，避免把 `JSON.parse(req.body)` 误判成校验。
 */
const STRONG_VALIDATION_CALL_RE = /\b(?:validateBody|validate|parseInput)\s*\(/g
const SCHEMA_VALIDATION_CALL_RE = new RegExp(
  [
    String.raw`\b[A-Za-z_$][\w$]*[Ss]chema\b[\s\S]{0,200}?\.\s*(?:safeParse|parse)\s*\(`,
    String.raw`\.\s*safeParse\s*\(`
  ].join('|'),
  'g'
)

const REGEX_ALLOWED_AFTER = new Set(['(', '[', '{', ',', ';', ':', '=', '!', '&', '|', '?', '+', '-', '*', '%', '^', '~', '<', '>'])
const REGEX_ALLOWED_WORDS = new Set([
  'return', 'typeof', 'case', 'in', 'of', 'new', 'delete', 'void', 'instanceof', 'do', 'else', 'yield', 'await'
])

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

/** @param {string} source */
function scanString(source, start) {
  const quote = source[start]
  let i = start + 1
  while (i < source.length) {
    if (source[i] === '\\') {
      i += 2
      continue
    }
    if (source[i] === quote) return i + 1
    if (source[i] === '\n') return i
    i++
  }
  return i
}

/** 模板字符串整体打码；${} 内代码不单独解析（路由路径很少写在模板插值里）。 */
function scanTemplate(source, start) {
  let i = start + 1
  while (i < source.length) {
    if (source[i] === '\\') {
      i += 2
      continue
    }
    if (source[i] === '`') return i + 1
    i++
  }
  return i
}

/** @returns {number} 正则字面量结束位置；-1 表示更像除号，不做打码。 */
function scanRegex(source, start) {
  let i = start + 1
  let inClass = false
  while (i < source.length) {
    const c = source[i]
    if (c === '\\') {
      i += 2
      continue
    }
    if (c === '\n') return -1
    if (c === '[') inClass = true
    else if (c === ']') inClass = false
    else if (c === '/' && !inClass) {
      i++
      while (i < source.length && /[a-z]/i.test(source[i])) i++
      return i
    }
    i++
  }
  return -1
}

/**
 * 把注释 / 字符串 / 模板 / 正则内容替换为空格（保留换行与长度），
 * 这样后续括号配对与关键字扫描不会被字面量里的 `(` / `req.body` 干扰。
 * @param {string} source
 */
function maskSource(source) {
  const out = source.split('')
  const n = source.length
  const blank = (start, end) => {
    for (let k = start; k < end; k++) {
      if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' '
    }
  }

  let i = 0
  /** @type {string} */
  let lastToken = ''
  while (i < n) {
    const c = source[i]
    const next = source[i + 1]

    if (c === '/' && next === '/') {
      let end = source.indexOf('\n', i + 2)
      if (end === -1) end = n
      blank(i, end)
      i = end
      continue
    }
    if (c === '/' && next === '*') {
      let end = source.indexOf('*/', i + 2)
      end = end === -1 ? n : end + 2
      blank(i, end)
      i = end
      lastToken = 'comment'
      continue
    }
    if (c === "'" || c === '"') {
      const end = scanString(source, i)
      blank(i, end)
      i = end
      lastToken = 'string'
      continue
    }
    if (c === '`') {
      const end = scanTemplate(source, i)
      blank(i, end)
      i = end
      lastToken = 'string'
      continue
    }
    if (c === '/') {
      const regexAllowed = !lastToken || REGEX_ALLOWED_AFTER.has(lastToken) || REGEX_ALLOWED_WORDS.has(lastToken)
      if (regexAllowed) {
        const end = scanRegex(source, i)
        if (end !== -1) {
          blank(i, end)
          i = end
          lastToken = 'regex'
          continue
        }
      }
      lastToken = '/'
      i++
      continue
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i + 1
      while (j < n && /[A-Za-z0-9_$]/.test(source[j])) j++
      lastToken = source.slice(i, j)
      i = j
      continue
    }
    if (/[0-9]/.test(c)) {
      let j = i + 1
      while (j < n && /[0-9._]/.test(source[j])) j++
      lastToken = 'number'
      i = j
      continue
    }
    if (!/\s/.test(c)) lastToken = c
    i++
  }
  return out.join('')
}

/** @returns {number} 与 openIndex 处左括号配对的右括号下标；-1 未闭合。 */
function findMatchingParen(text, openIndex) {
  let depth = 0
  for (let i = openIndex; i < text.length; i++) {
    const c = text[i]
    if (c === '(') depth++
    else if (c === ')') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

/** 在 [start, end) 内找顶层逗号下标；-1 表示没有。 */
function findTopLevelComma(text, start, end) {
  let depth = 0
  for (let i = start; i < end; i++) {
    const c = text[i]
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') depth--
    else if (c === ',' && depth === 0) return i
  }
  return -1
}

function parseRoutePath(source, start, end) {
  const raw = source.slice(start, end).trim()
  if (!raw) return '<empty>'
  const quote = raw[0]
  if (quote === "'" || quote === '"' || quote === '`') {
    let out = ''
    for (let i = 1; i < raw.length - 1; i++) {
      if (raw[i] === '\\' && i + 1 < raw.length - 1) {
        out += raw[i + 1]
        i++
      } else {
        out += raw[i]
      }
    }
    return out
  }
  return `<expr:${raw.replace(/\s+/g, ' ').slice(0, 80)}>`
}

function lineAt(source, index) {
  let line = 1
  for (let i = 0; i < index && i < source.length; i++) {
    if (source[i] === '\n') line++
  }
  return line
}

function collectMatches(re, text) {
  const positions = []
  re.lastIndex = 0
  let match
  while ((match = re.exec(text)) !== null) {
    positions.push(match.index)
    if (match[0].length === 0) re.lastIndex++
  }
  return positions
}

/** 首次 body 访问前是否有可信校验；schema.parse/safeParse 需与 body 同一条语句。 */
function isValidatedBeforeBody(callText, firstBody) {
  if (collectMatches(STRONG_VALIDATION_CALL_RE, callText).some((position) => position < firstBody)) {
    return true
  }
  return collectMatches(SCHEMA_VALIDATION_CALL_RE, callText).some((position) => {
    if (position >= firstBody) return false
    return !callText.slice(position, firstBody).includes(';')
  })
}

/**
 * 分析单个源码文本，返回 handler 级违规。
 * @param {string} source
 * @param {string} [fileLabel]
 * @returns {{ method: string, path: string, line: number, bodyAccesses: number, id: string }[]}
 */
export function analyzeSource(source, fileLabel = '<memory>') {
  const masked = maskSource(source)
  const violations = []
  const seenIds = new Map()

  ROUTE_CALL_RE.lastIndex = 0
  let match
  while ((match = ROUTE_CALL_RE.exec(masked)) !== null) {
    const method = match[1].toLowerCase()
    const openIndex = match.index + match[0].length - 1
    const closeIndex = findMatchingParen(masked, openIndex)
    if (closeIndex === -1) continue

    const callText = masked.slice(openIndex, closeIndex + 1)
    const bodyPositions = collectMatches(BODY_ACCESS_RE, callText)
    if (bodyPositions.length === 0) continue

    const firstBody = bodyPositions[0]
    if (isValidatedBeforeBody(callText, firstBody)) continue

    const commaIndex = findTopLevelComma(masked, openIndex + 1, closeIndex)
    const pathEnd = commaIndex === -1 ? closeIndex : commaIndex
    const routePath = parseRoutePath(source, openIndex + 1, pathEnd)

    const baseId = `${fileLabel}::${method.toUpperCase()} ${routePath}`
    const ordinal = (seenIds.get(baseId) ?? 0) + 1
    seenIds.set(baseId, ordinal)
    const id = ordinal === 1 ? baseId : `${baseId}#${ordinal}`

    violations.push({
      method,
      path: routePath,
      line: lineAt(source, openIndex),
      bodyAccesses: bodyPositions.length,
      id
    })
  }

  return violations
}

/** @returns {{ file: string, violations: ReturnType<typeof analyzeSource> }[]} */
function collectViolations() {
  const result = []
  for (const dir of ROUTE_DIRS) for (const file of walk(dir)) {
    const source = readFileSync(file, 'utf8')
    const violations = analyzeSource(source, rel(file))
    if (violations.length > 0) result.push({ file: rel(file), violations })
  }
  return result.sort((a, b) => a.file.localeCompare(b.file))
}

function readBaseline() {
  if (!existsSync(BASELINE_PATH)) return new Map()
  const parsed = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'))
  if (!Array.isArray(parsed.handlers)) return new Map()
  return new Map(parsed.handlers.map((entry) => [entry.id, entry]))
}

function flatten(result) {
  return result.flatMap((entry) => entry.violations)
}

function formatBaseline(entries) {
  return {
    generatedAt: new Date().toISOString().slice(0, 10),
    rule:
      'src/routes/** 与 src/modules/virtual-lab/routes/** 的每个 handler 在首次读取 req.body 前必须调用 validateBody/validate/parseInput 或等价的 schema.parse/safeParse；按 handler 只降不升',
    handlers: [...entries]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map(({ id, file, method, path, line, bodyAccesses }) => ({
        id,
        file,
        method,
        path,
        line,
        bodyAccesses
      }))
  }
}

function runSelfTest() {
  const cases = [
    {
      name: 'import 了 validation 但 handler 未使用 → 必须违规',
      source: `import { validateBody } from '../core/validation';
const schema = z.object({ name: z.string() });
router.post('/x', async (req, res) => {
  const { name } = req.body;
  res.json({ name });
});`,
      expected: 1
    },
    {
      name: 'handler 通过 validateBody 中间件使用 body → 不得误报',
      source: `router.post('/x', validateBody(schema), async (req, res) => {
  const { name } = req.body;
  res.json({ name });
});`,
      expected: 0
    },
    {
      name: 'handler 内 parseInput(schema, req.body) → 不得误报',
      source: `router.put('/y', async (req, res) => {
  const data = parseInput(schema, req.body ?? {});
  res.json(data);
});`,
      expected: 0
    },
    {
      name: 'handler 内 safeParse 后使用 data → 不得误报',
      source: `router.patch('/z', async (req, res) => {
  const parsed = someSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({});
  const data = parsed.data;
  res.json(data);
});`,
      expected: 0
    },
    {
      name: '注释/字符串里的 req.body 不算访问',
      source: `// 这里讨论 req.body，但 handler 没有读取
const note = 'req.body in a string';
router.get('/plain', async (req, res) => {
  res.json({ ok: true });
});`,
      expected: 0
    },
    {
      name: '多行 async 箭头 + 先裸读后校验 → 必须违规',
      source: `router.post('/later', async (req, res) => {
  const first = req.body.first;
  const parsed = laterSchema.parse(req.body);
  res.json({ first, parsed });
});`,
      expected: 1
    },
    {
      name: '同一文件一个 handler 合规、一个不合规 → 只报不合规那个',
      source: `router.get('/ok', validateBody(schema), async (req, res) => {
  res.json(req.body);
});
router.post('/bad', async (req, res) => {
  res.json(req.body);
});`,
      expected: 1
    },
    {
      name: 'schema.parse 解析的是别的值、随后裸读 body → 必须违规',
      source: `router.post('/unrelated', async (req, res) => {
  const config = configSchema.parse(process.env.CONFIG);
  const raw = req.body;
  res.json({ config, raw });
});`,
      expected: 1
    },
    {
      name: '正则字面量里的括号不会破坏 handler 边界',
      source: `router.post('/regex', async (req, res) => {
  const re = /(req\\.body)/;
  if (re.test('x')) return res.json(req.body);
  res.json(req.body);
});`,
      expected: 1
    }
  ]

  let failed = 0
  for (const testCase of cases) {
    const violations = analyzeSource(testCase.source, '<self-test>')
    if (violations.length !== testCase.expected) {
      failed++
      console.error(
        `✗ self-test: ${testCase.name}（期望 ${testCase.expected} 个违规，实际 ${violations.length} 个）`
      )
    } else {
      console.log(`✓ self-test: ${testCase.name}`)
    }
  }

  if (failed > 0) {
    console.error(`\n自测失败：${failed}/${cases.length}`)
    process.exit(1)
  }
  console.log(`\n✓ 自测通过（${cases.length} 个用例）`)
}

function main() {
  if (process.argv.includes('--self-test')) {
    runSelfTest()
    return
  }

  const update = process.argv.includes('--update')
  const allowGrow = process.argv.includes('--allow-grow')
  const result = collectViolations()
  const violations = flatten(result)
  const current = new Map(violations.map((entry) => [entry.id, entry]))
  const baseline = readBaseline()

  if (update) {
    if (!allowGrow) {
      if (baseline.size === 0 && violations.length > 0) {
        console.error(
          '✗ 基线为空或仍是旧的文件级格式；首次迁移到 handler 级基线请使用 --update --allow-grow。'
        )
        process.exit(1)
      }
      for (const entry of violations) {
        const previous = baseline.get(entry.id)
        if (!previous) {
          console.error(`✗ ${entry.id}: 新增未校验 handler（${entry.bodyAccesses} 处裸 body）。`)
          process.exit(1)
        }
        if (entry.bodyAccesses > previous.bodyAccesses) {
          console.error(
            `✗ ${entry.id}: 裸 body 访问从 ${previous.bodyAccesses} 涨到 ${entry.bodyAccesses}（棘轮只减不增）。`
          )
          process.exit(1)
        }
      }
    }
    writeFileSync(BASELINE_PATH, `${JSON.stringify(formatBaseline(violations), null, 2)}\n`)
    console.log(
      `✓ 基线已更新：${current.size} 个 handler 仍待收口（原基线 ${baseline.size} 个）。`
    )
    return
  }

  let failed = false
  for (const entry of violations) {
    const allowed = baseline.get(entry.id)
    if (!allowed) {
      console.error(
        `✗ ${entry.id}（第 ${entry.line} 行）：新增未校验 handler（${entry.bodyAccesses} 处裸 body），请在首次 req.body 访问前接校验。`
      )
      failed = true
    } else if (entry.bodyAccesses > allowed.bodyAccesses) {
      console.error(
        `✗ ${entry.id}（第 ${entry.line} 行）：裸 body 访问从 ${allowed.bodyAccesses} 涨到 ${entry.bodyAccesses}（棘轮只减不增）。`
      )
      failed = true
    }
  }

  const fixed = [...baseline.keys()].filter((id) => !current.has(id))
  if (fixed.length > 0) {
    console.log(`提示：${fixed.length} 个 handler 已收口，可运行 --update 收缩基线：`)
    for (const id of fixed) console.log(`  - ${id}`)
  }

  if (failed) {
    console.error('\n路由请求体校验门禁失败。')
    process.exit(1)
  }
  console.log(`✓ 路由请求体校验门禁通过（${current.size} 个 handler 仍在基线内）。`)
}

main()
