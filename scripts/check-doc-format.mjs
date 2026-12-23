// doc 格式门禁（进 CI）：统一文档头、开头摘要、章节编号、结尾相关文档与总索引登记
// 规范与样板见 CONTRIBUTING.md 附录 A「文档治理（doc/）」
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const TYPES = ['活规范', '设计方案', '参考资料', '结果台账', '生成物', '索引导航'];
const STATUS_RE = new RegExp('^> 类型：(' + TYPES.join('|') + ')（(.+)）');
const GENERATED_RE = /^> 类型：生成物｜/;
const SUMMARY_RE = /^> 摘要：\S/;
const NUMERIC_TYPES = new Set(['活规范', '设计方案', '参考资料']);
const INDEX = 'doc/README.md';
const FENCE_RE = /^\s*(```|~~~)/;
const HEADING_RE = /^(#{1,6})\s+(.*\S)\s*$/;

const files = execSync('git ls-files doc', { encoding: 'utf8' })
  .split('\n')
  .map((s) => s.trim())
  .filter((f) => f.startsWith('doc/') && f.endsWith('.md'))
  .sort();

const errors = [];
const fail = (file, msg) => errors.push(file + ' :: ' + msg);
const stripBom = (s) => (s.charCodeAt(0) === 0xfeff ? s.slice(1) : s);

function parse(file) {
  const lines = stripBom(fs.readFileSync(file, 'utf8')).split(/\r?\n/);
  let fence = false;
  const headings = [];
  for (let i = 0; i < lines.length; i++) {
    if (FENCE_RE.test(lines[i])) { fence = !fence; continue; }
    if (fence) continue;
    const m = HEADING_RE.exec(lines[i]);
    if (m) headings.push({ level: m[1].length, text: m[2], lineNo: i + 1 });
  }
  return { lines, headings };
}

const readme = stripBom(fs.readFileSync(INDEX, 'utf8'));
const linked = new Map();
for (const m of readme.matchAll(/\]\(([^)\s]+)\)/g)) {
  const target = m[1].split('#')[0];
  if (!target.endsWith('.md')) continue;
  const resolved = path.posix.normalize(path.posix.join('doc', target));
  linked.set(resolved, (linked.get(resolved) || 0) + 1);
}

for (const file of files) {
  const { lines, headings } = parse(file);
  const isIndex = file === INDEX;
  const h1s = headings.filter((h) => h.level === 1);
  if (!h1s.length) fail(file, '缺少一级标题（# 标题）');
  if (h1s.length > 1) fail(file, '一级标题必须且只能有一个，实际 ' + h1s.length);

  const head = lines.slice(0, 24);
  const statusIdx = head.findIndex((l) => /^> 类型：(?:生成物｜|[\u4e00-\u9fff]+（)/.test(l));
  const statusLine = statusIdx >= 0 ? head[statusIdx] : '';
  const generated = GENERATED_RE.test(statusLine);
  const sm = STATUS_RE.exec(statusLine);
  if (!sm && !generated) {
    fail(file, '缺少规范状态行：> 类型：<活规范|设计方案|参考资料|结果台账|生成物|索引导航>（一句话）｜索引见 [doc/README.md](../README.md)');
  }
  if (sm && sm[2].trim().length < 4) fail(file, '状态行括号内需要一句有效说明');
  if (!isIndex && !generated && !statusLine.includes('doc/README.md')) {
    fail(file, '状态行末尾需带 ｜索引见 [doc/README.md](../README.md)');
  }
  const linkCount = linked.get(path.posix.normalize(file)) || 0;
  if (!isIndex && linkCount !== 1) {
    fail(file, linkCount === 0 ? '未登记到 doc/README.md 总索引' : '在 doc/README.md 总索引中重复登记 ' + linkCount + ' 次（分类表只登记一次）');
  }

  if (generated || isIndex) {
    // 生成物由 pipeline:map 生成；索引页是导航，不套正文结构规则。
    continue;
  }

  for (let li = 0; li < lines.length; li++) {
    if (/\p{Extended_Pictographic}/u.test(lines[li])) {
      fail(file, '第 ' + (li + 1) + ' 行含 emoji 字符，请改为纯文字（如 已完成 / 未实现 / 部分 / 待核）');
    }
  }

  if (!head.some((l) => SUMMARY_RE.test(l))) {
    fail(file, '缺少开头摘要：状态行后补一行 > 摘要：……');
  }

  const type = sm ? sm[1] : null;
  const numeric = NUMERIC_TYPES.has(type);
  const h2 = headings.filter((h) => h.level === 2);
  const lastH2 = h2[h2.length - 1];
  if (!lastH2 || lastH2.text !== '相关文档') {
    fail(file, '文末缺少 "## 相关文档" 区块');
  }

  if (numeric) {
    for (const h of h2) {
      if (h.text === '相关文档' || h.text === '目录') continue;
      if (/^附录 [A-Z]：/.test(h.text)) continue;
      if (!/^\d+\.\s+\S/.test(h.text)) {
        fail(file, '第 ' + h.lineNo + ' 行二级标题需为 "## N. 标题"：' + h.text);
      }
    }
    const seq = h2.filter((h) => /^\d+\.\s/.test(h.text)).map((h) => parseInt(h.text, 10));
    const startAt = seq.length && seq[0] === 0 ? 0 : 1;
    for (let i = 0; i < seq.length; i++) {
      const want = startAt + i;
      if (seq[i] !== want) { fail(file, '二级编号不连续：期望 ' + want + '，实际 ' + seq[i]); break; }
    }
    for (const h of headings.filter((x) => x.level === 3)) {
      if (!/^\d+\.\d+\s+\S/.test(h.text)) {
        fail(file, '第 ' + h.lineNo + ' 行三级标题需为 "### N.M 标题"：' + h.text);
      }
    }
  }

  const seen = new Map();
  for (const h of h2) {
    const k = h.text.trim();
    seen.set(k, (seen.get(k) || 0) + 1);
    if (seen.get(k) > 1) fail(file, '重复二级标题：' + k);
  }
}

if (errors.length) {
  console.error('[check-doc-format] 违规 ' + errors.length + ' 条：');
  for (const e of errors) console.error('  ' + e);
  process.exit(1);
}
console.log('[check-doc-format] 通过：' + files.length + ' 篇文档符合统一格式');
