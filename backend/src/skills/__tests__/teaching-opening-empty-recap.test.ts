/**
 * teaching-opening 空数据承接出路（P1-9）结构守卫（2026-12-07 收口）。
 *
 * 只锁：开场规则存在、编译进运行时 prompt，且仍保留「不得断言上次已完成」这条硬口径。
 * 不再逐字锁「迁移开场优先 / 明显与本课无关 / 中性带过 / 不得从任务标题外推出成就」——
 * 这些是提示词的表达方式，改写不应让测试变红。
 */
const fs = require('node:fs')
const path = require('node:path')
const yaml = require('js-yaml')
const { loadPromptFile } = require('../../composers/prompt-files/loader')

const ROOT = path.resolve(__dirname, '../../../../')
const YAML_PATH = path.join(ROOT, 'prompts/core/teaching-opening.yaml')

describe('teaching-opening 空数据承接出路（P1-9）', () => {
  const yamlText = fs.readFileSync(YAML_PATH, 'utf8')
  const mdText = loadPromptFile('skill:teaching-opening')?.systemPrompt ?? ''
  const doc = yaml.load(yamlText) as { rules: string[] }
  const rules = doc.rules.join('\n')

  it('yaml 规则保留「无证据不得声称上节已完成」的硬口径', () => {
    expect(rules).toContain('不得断言上次已完成')
  })

  it('规则真的编译进运行时 prompt', () => {
    expect(mdText).toContain('不得断言上次已完成')
  })
})

// 本文件无 import/export：声明为模块，避免 ts-jest --runInBand 单进程下与同目录
// 其他全局脚本测试的顶层 const 声明互相重声明（TS2451）
export {}