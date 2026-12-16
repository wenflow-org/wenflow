/**
 * CSS 整表读取：展开本地 @import（2026-12-16 大 CSS 拆包配套，见 DESIGN_SYSTEM_CONTRACT.md）。
 *
 * 三份超长样式表已拆成「入口（仅 @import）+ 分片（保持原顶层规则顺序）」；
 * 构建/浏览器按 @import 顺序内联，级联等价；但测试与审计工具若只读入口文件，
 * 看不到分片里的规则。需要整表文本（做源码断言/守卫）时统一走这里。
 *
 * 只展开相对路径的 @import（单/双引号与 url() 均可）；远程/data: 导入原样保留。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const IMPORT_RE = /^[ \t]*@import\s+(?:url\(\s*)?(['"])([^'"]+)\1\s*\)?\s*;[ \t]*\r?$/gm;

export function readCssBundle(filePath: string, seen: Set<string> = new Set()): string {
  const abs = resolve(filePath);
  if (seen.has(abs)) throw new Error('CSS @import 循环引用：' + abs);
  seen.add(abs);
  const source = readFileSync(abs, 'utf8');
  return source.replace(IMPORT_RE, (whole: string, _quote: string, spec: string) => {
    if (/^(?:https?:)?\/\//.test(spec) || spec.startsWith('data:')) return whole;
    return readCssBundle(resolve(dirname(abs), spec), new Set(seen));
  });
}
