/**
 * LearningEvaluationPage 源码聚合读取器（拆分后保持历史源码断言兼容）。
 *
 * 页面样式已拆到 `views/learningEvaluation/*.css`（SFC 通过 `<style scoped src>` 引入），
 * 脚本已按职责拆到 `views/learningEvaluation/*.ts`。这里把主文件、拆分脚本与样式
 * 拼成一份等价源码文本，供源码断言测试使用。
 */
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const viewsDir = resolve(here, '../views')
const mainPath = resolve(viewsDir, 'LearningEvaluationPage.vue')
const splitDir = resolve(viewsDir, 'learningEvaluation')

export function readEvaluationPageSource(): string {
  let source = readFileSync(mainPath, 'utf8')
  source = source.replace(/<style([^>]*?)\ssrc="([^"]+)"([^>]*)><\/style>/g, (_m, pre, src, post) => {
    const css = readFileSync(resolve(dirname(mainPath), src), 'utf8')
    return `<style${pre}${post}>${css}</style>`
  })
  const scripts = readdirSync(splitDir)
    .filter((name) => name.endsWith('.ts'))
    .sort()
    .map((name) => readFileSync(resolve(splitDir, name), 'utf8'))
    .join('\n')
  return `${source}\n${scripts}`
}
