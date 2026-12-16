/**
 * DataFlowGraph 源码聚合读取器（拆分后保持历史源码断言兼容）。
 *
 * 主 SFC 只保留模板、组合式接线与外部样式引用；类型/纯函数/子组件/样式均在
 * `views/admin/dataFlowGraph/` 下。这里把所有文件拼成一份等价源码文本。
 */
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const adminDir = resolve(here, '../views/admin')
const mainPath = resolve(adminDir, 'DataFlowGraph.vue')
const splitDir = resolve(adminDir, 'dataFlowGraph')

export function readDataFlowGraphSource(): string {
  const main = readFileSync(mainPath, 'utf8').replace(
    /<style([^>]*?)\ssrc="([^"]+)"([^>]*)><\/style>/g,
    (_m, pre, src, post) => {
      const css = readFileSync(resolve(dirname(mainPath), src), 'utf8')
      return `<style${pre}${post}>${css}</style>`
    }
  )
  const parts = readdirSync(splitDir)
    .filter((name) => /\.(ts|vue|css)$/.test(name))
    .sort()
    .map((name) => readFileSync(resolve(splitDir, name), 'utf8'))
    .join('\n')
  return `${main}\n${parts}`
}
