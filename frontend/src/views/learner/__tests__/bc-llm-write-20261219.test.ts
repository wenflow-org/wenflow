/**
 * 真实 LLM 读写补查回归（2026-12-19）。
 * 守 LLM-CLASS-01：真实 6 回合发现 resume 提示条在直接输入后一直不消失（阶段名还实时变化）。
 * 修法：collapseOpeningScene（所有发送/折叠路径共同出口）对 resume 场景一并置 openingSceneDone。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8').replace(/\r\n/g, '\n')

describe('LLM 真实读写补查回归（2026-12-19）', () => {
  it('LLM-CLASS-01：发送用 collapseOpeningScene 包装器同时把 resume 的 openingSceneDone 置位（初始挂载/检查点折叠不受影响）', () => {
    const session = read('src/views/learner/useLearningPageSession.ts')
    expect(session).toContain("collapseOpeningScene: () => { collapseOpeningScene(); if (openingScene.value?.kind === 'resume') openingSceneDone.value = true; }")
    const stage = read('src/views/learner/useLearningPageStage.ts')
    expect(stage).toContain('function collapseOpeningScene() {')
    expect(stage).not.toMatch(/if \(openingScene\.value\?\.kind === 'resume'\) openingSceneDone\.value = true;/)
    const scene = read('src/views/learner/learning/LearningOpeningScene.vue')
    expect(scene).toContain("openingScene && !openingSceneDone && openingScene.kind === 'resume'")
  })
  it('LLM-CLASS-01：直接输入发送路径确实经过 collapseOpeningScene（不是只在点「从这继续」时才收起）', () => {
    const ts = read('src/composables/learning/useTeachingSession.ts')
    expect(ts).toContain('collapseOpeningScene();\n    await doSend(t, true, false, undefined, imgs);')
  })
})
