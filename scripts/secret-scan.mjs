import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const mode = process.argv.includes('--history') ? 'history' : 'current'
const baseline = JSON.parse(readFileSync(join(root, '.secret-scan-baseline.json'), 'utf8'))
const allowedHistoryFingerprints = new Set(baseline.allowedHistoryFingerprints || [])

const excludedDirectories = new Set([
  '.git', 'node_modules', 'dist', 'coverage', 'playwright-report', 'test-results',
  'backend/src/generated', 'frontend/dist'
])
const excludedExtensions = new Set([
  '.db', '.sqlite', '.sqlite3', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.woff',
  '.woff2', '.ttf', '.ico', '.pdf', '.zip', '.gz', '.tgz'
])

const rules = [
  { id: 'openai-compatible-key', pattern: /\bsk-[A-Za-z0-9_-]{20,}\b/g },
  { id: 'github-token', pattern: /\b(?:github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,})\b/g },
  { id: 'aws-access-key', pattern: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g },
  { id: 'private-key', pattern: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g },
  { id: 'jwt', pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g }
]

function fingerprint(secret) {
  return createHash('sha256').update(secret).digest('hex')
}

function isPlaceholder(secret) {
  const normalized = secret.toLowerCase()
  // 结构性误报排除：
  // 1. 含 '--' 是 BEM 修饰符命名（如 CSS 类名 sk-rec-badge--core-ready），API 密钥不含连续连字符
  // 2. 纯小写字母+连字符（无数字/大写/下划线）是 kebab-case 标识符特征，真实密钥必有更高熵
  if (secret.includes('--') || /^sk-[a-z]+(?:-[a-z]+)*$/.test(normalized)) return true
  // 3. BEM 元素命名（2026-11-12 CI 实证：sk-health-legend__label 误中）：
  //    小写段-连字符主干 + __ 修饰符是 CSS 类名签名，真实密钥不含 __ 结构
  //    （大小写混杂的随机串即使带 __ 也不会命中本条，仍会被标记）
  if (/^sk-[a-z0-9]+(?:-[a-z0-9]+)*(__[a-z0-9][a-z0-9-]*)+$/.test(normalized)) return true
  return /(?:your|example|replace|redacted|placeholder|dummy|sample|fake|test|ci-only)/.test(normalized)
    || /^sk-\d+$/.test(normalized)
}

function findingsInText(text, location, allowHistoricalBaseline) {
  const findings = []
  for (const rule of rules) {
    for (const match of text.matchAll(rule.pattern)) {
      const secret = match[0]
      if (isPlaceholder(secret)) continue
      const hash = fingerprint(secret)
      if (allowHistoricalBaseline && allowedHistoryFingerprints.has(hash)) continue
      const line = text.slice(0, match.index).split('\n').length
      findings.push({ rule: rule.id, location, line, fingerprint: hash.slice(0, 12) })
    }
  }
  return findings
}

function shouldSkip(path) {
  const normalized = path.replace(/\\/g, '/')
  for (const directory of excludedDirectories) {
    if (normalized === directory || normalized.startsWith(`${directory}/`)) return true
  }
  const lower = normalized.toLowerCase()
  if ([...excludedExtensions].some(extension => lower.endsWith(extension))) return true
  if (/\.(?:db|sqlite|sqlite3)\.(?:bak|backup|old|new|copy|\d|-|_)/i.test(lower)) return true
  return false
}

function scanCurrent() {
  const findings = []
  const files = execFileSync('git', [
    'ls-files', '--cached', '--others', '--exclude-standard', '-z'
  ], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean)
  for (const path of files) {
    if (shouldSkip(path)) continue
    const absolute = join(root, path)
    if (!existsSync(absolute)) continue
    if (statSync(absolute).size > 5 * 1024 * 1024) continue
    const buffer = readFileSync(absolute)
    if (buffer.includes(0)) continue
    findings.push(...findingsInText(buffer.toString('utf8'), path, false))
  }
  return findings
}

/**
 * 浅克隆（git clone --depth / CI 默认）里 git log --all 只能看到截断后的历史。
 * 此时报告 findings:0 会把「看不到」伪装成「没有泄漏」——基线里的历史凭据正好在 graft 之前。
 * 因此历史模式必须 fail-closed：要求完整历史（CI 的 quality-check.yml 已配 fetch-depth: 0）。
 */
function assertFullHistoryAvailable() {
  let shallow = '';
  try {
    shallow = execFileSync('git', ['rev-parse', '--is-shallow-repository'], { cwd: root, encoding: 'utf8' }).trim();
  } catch (error) {
    console.error(`[secret-scan] history scan refused: unable to determine whether this clone is shallow (${error instanceof Error ? error.message : String(error)}).`);
    process.exit(1);
  }
  if (shallow === 'true') {
    console.error('[secret-scan] history scan refused: this is a shallow clone, so full history cannot be verified. Run `git fetch --unshallow` (or clone without --depth) and retry.');
    process.exit(1);
  }
}

function scanHistory() {
  assertFullHistoryAvailable();
  // `--no-textconv`：Git for Windows 会按 .gitattributes 调用 astextplain/docx2txt 渲染二进制 diff，
  // 本机未装 docx2txt 时 execFileSync 直接抛错；历史扫描只看文本行，不需要 textconv。
  // 全仓历史 patch 实测已超过 256MB，maxBuffer 必须是有限但足够的上限，否则 ENOBUFS 冒充扫描失败。
  const history = execFileSync('git', [
    'log', '--all', '--full-history', '--no-ext-diff', '--no-textconv', '--format=commit:%H', '-p', '--binary'
  ], { cwd: root, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 })

  const findings = []
  let commit = 'unknown'
  let path = 'unknown'
  for (const line of history.split('\n')) {
    if (line.startsWith('commit:')) {
      commit = line.slice('commit:'.length, 'commit:'.length + 12)
      continue
    }
    if (line.startsWith('+++ b/')) {
      path = line.slice(6)
      continue
    }
    if (line.startsWith('--- a/') && path === 'unknown') {
      path = line.slice(6)
      continue
    }
    if ((!line.startsWith('+') && !line.startsWith('-')) || line.startsWith('+++') || line.startsWith('---')) continue
    findings.push(...findingsInText(line.slice(1), `${commit}:${path}`, true))
  }
  return findings
}

const findings = mode === 'history' ? scanHistory() : scanCurrent()
if (findings.length > 0) {
  console.error(`[secret-scan] ${mode} scan found ${findings.length} potential secret(s)`)
  for (const finding of findings) {
    console.error(`${finding.rule} ${finding.location}:${finding.line} sha256:${finding.fingerprint}`)
  }
  process.exitCode = 1
} else {
  console.log(JSON.stringify({ success: true, mode, findings: 0 }))
}
