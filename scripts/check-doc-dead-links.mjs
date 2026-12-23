// 死链 + 锚点扫描（进 CI）：扫描全部 tracked Markdown 的仓库内相对链接与 #锚点；目标不存在 → 非零退出
// 只校验 [text](相对路径.md#anchor) 形态；http(s) 与 mailto 跳过
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const files = execSync('git ls-files doc "*.md"', { encoding: 'utf8' })
  .split('\n')
  .filter((f) => f.endsWith('.md') && (!f.includes('/') || f.startsWith('doc/')) && fs.existsSync(f));

const HEADING_RE = /^(#{1,6})\s+(.*\S)\s*$/;
const FENCE_RE = /^\s*(```|~~~)/;

function slug(text) {
  // 近似 GitHub 标题锚点：去行内标记/标点，保留字母数字、中文、空格、下划线与连字符，再小写化。
  return text
    .replace(/<[^>]*>/g, '')
    .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '')
    .trim()
    .replace(/\s/g, '-')
    .toLowerCase();
}

const anchorCache = new Map();
function anchorsOf(file) {
  if (anchorCache.has(file)) return anchorCache.get(file);
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  let fence = false;
  const seen = new Map();
  const anchors = new Set();
  for (const line of lines) {
    if (FENCE_RE.test(line)) { fence = !fence; continue; }
    if (fence) continue;
    const m = HEADING_RE.exec(line);
    if (!m) continue;
    const base = slug(m[2]);
    const n = seen.get(base) || 0;
    seen.set(base, n + 1);
    anchors.add(n ? base + '-' + n : base);
  }
  anchorCache.set(file, anchors);
  return anchors;
}

const broken = [];
let checked = 0;
let anchorsChecked = 0;
for (const file of files) {
  const src = fs.readFileSync(file, 'utf8');
  const re = /\[[^\]]*\]\(([^)\s]+)\)/g;
  let m;
  while ((m = re.exec(src))) {
    const target = m[1];
    if (/^(https?:|mailto:)/.test(target)) continue;
    const hashAt = target.indexOf('#');
    const clean = hashAt >= 0 ? target.slice(0, hashAt) : target;
    const anchor = hashAt >= 0 ? target.slice(hashAt + 1) : '';
    if (!clean) {
      if (anchor) {
        anchorsChecked += 1;
        let decoded = anchor;
        try { decoded = decodeURIComponent(anchor); } catch { broken.push({ file, link: target, reason: '锚点编码非法' }); continue; }
        if (!anchorsOf(file).has(decoded)) broken.push({ file, link: target, reason: '本文件无此标题锚点' });
      }
      continue;
    }
    if (!clean.endsWith('.md') && !clean.endsWith('.yaml') && !clean.endsWith('.json')) continue;
    checked += 1;
    const resolved = path.resolve(path.dirname(file), clean);
    if (!fs.existsSync(resolved)) { broken.push({ file, link: target, reason: '文件不存在' }); continue; }
    if (!anchor || !resolved.toLowerCase().endsWith('.md')) continue;
    anchorsChecked += 1;
    let decoded = anchor;
    try { decoded = decodeURIComponent(anchor); } catch { broken.push({ file, link: target, reason: '锚点编码非法' }); continue; }
    if (!anchorsOf(resolved).has(decoded)) broken.push({ file, link: target, reason: '目标文档无此标题锚点' });
  }
}
console.log(`[check-doc-dead-links] 扫描 ${files.length} 篇 / 校验仓库内链接 ${checked} 条（含 #锚点 ${anchorsChecked} 条）`);
if (broken.length) {
  console.error(`[check-doc-dead-links] 死链 ${broken.length} 条：`);
  for (const b of broken) console.error(`  ${b.file} → ${b.link}（${b.reason}）`);
  process.exit(1);
}
console.log('[check-doc-dead-links] 全部有效（文件与锚点）');