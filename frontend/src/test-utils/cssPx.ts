/**
 * 把样式声明里的 px / rem / var(--token) 解析成像素值。
 *
 * 背景：设计 token 迁移后，源码里的 `gap: 8px` 会变成 `gap: var(--wf-space-2)`。
 * 断言仍应比较「实际渲染尺寸」，而不是锁住某一种写法；本工具从 tokens.css /
 * main.css 读取 token 真实值，测试只表达语义（如 8px 间距、8px 控件圆角）。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const SOURCES = ['../styles/tokens.css', '../styles/main.css'] as const

function loadTokens(): Record<string, string> {
  const map: Record<string, string> = {}
  for (const rel of SOURCES) {
    const css = readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')
    for (const match of css.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
      map[match[1]] = match[2].trim()
    }
  }
  return map
}

const TOKENS = loadTokens()

function resolveToken(name: string, depth: number): number | null {
  if (depth > 8) return null
  const raw = TOKENS[name]
  return raw ? lengthToPx(raw, depth + 1) : null
}

function lengthToPx(raw: string, depth: number): number | null {
  const value = raw.trim()
  const px = /^(-?\d+(?:\.\d+)?)px$/.exec(value)
  if (px) return Number(px[1])
  const rem = /^(-?\d+(?:\.\d+)?)rem$/.exec(value)
  if (rem) return Number(rem[1]) * 16
  const varRef = /^var\((--[\w-]+)(?:,\s*([^)]+))?\)$/.exec(value)
  if (varRef) {
    const resolved = resolveToken(varRef[1], depth)
    if (resolved !== null) return resolved
    if (varRef[2]) return lengthToPx(varRef[2], depth + 1)
  }
  return null
}

export function cssPx(value: string | null | undefined): number | null {
  if (!value) return null
  return lengthToPx(value, 0)
}
