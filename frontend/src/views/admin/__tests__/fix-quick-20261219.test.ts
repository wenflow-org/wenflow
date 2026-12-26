/**
 * fix-quick 修（2026-12-19）：5 条低风险 UI/接口回归守卫。
 *  - LLM-TRIAL-02：handler-only 无 stage → 后端 200 notApplicable，前端按 data.notApplicable 呈现「不适用」
 *  - HIGHRES-B-05：.mk-backtop 4K 跟 --mk-ctrl-h（46px），基线仍 36
 *  - MOBILE360-BC-02：360 路径标题 keep-all 优先在标点处断行，不再拆「伯努利」
 *  - REAL-B-WRITES-03：admin 路由 toast 让开顶栏（窄屏贴底，不盖 H1）
 *  - REAL-C-LLM-03：.kp 浮窗宽度不超阶段条内容列，.tutor__scroll 不再横滚 3px
 * 行为证据见 audit-reports/bc-llm-fix-20261219/fix-quick/probe-{before,after}.json。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8').replace(/\r\n/g, '\n')

describe('fix-quick 2026-12-19', () => {
  it('LLM-TRIAL-02：后端无 stage 返回 200 notApplicable；前端消费 data.notApplicable 并保留旧 422 兜底', () => {
    const handler = read('../backend/src/routes/admin/field-routings.read.handlers.ts')
    expect(handler).toContain('notApplicable: true')
    expect(handler).toMatch(/if \(!entry\.stage\) \{[\s\S]*?res\.json\(\{[\s\S]*?notApplicable: true[\s\S]*?routings: \[\],[\s\S]*?fields: \[\],/)
    expect(handler).not.toMatch(/无编排阶段归属（kind=\$\{entry\.kind\}）`, \{ status: 422 \}/)
    const detail = read('src/views/admin/SkillDetail.vue')
    expect(detail).toContain('routingsNotApplicable.value = !!routings.value?.notApplicable')
    expect(detail).toContain('function isRoutingsNotApplicable(e: unknown): boolean')
    expect(detail).toContain('该 Skill 无编排阶段归属（handler-only / 外挂辅助类），字段路由不适用。')
  })
  it('HIGHRES-B-05：.mk-backtop 36 基线，≥2560 跟 --mk-ctrl-h 抬到 40/46', () => {
    const css = read('src/styles/mk-primitives/part-05.css')
    expect(css).toContain('width: max(36px, var(--mk-ctrl-h));')
    expect(css).toContain('height: max(36px, var(--mk-ctrl-h));')
    expect(css).not.toMatch(/\.mk-backtop \{[^}]*width: 36px;/)
  })
  it('MOBILE360-BC-02：路径标题极窄档 keep-all + anywhere 兜底，balance 保留', () => {
    const css = read('src/views/learner/path-detail/styles/path-detail.part-03.css')
    expect(css).toMatch(/\.detail \.hero h1 \{[^}]*text-wrap: balance; word-break: keep-all; overflow-wrap: anywhere;/)
    expect(css).not.toMatch(/\.detail \.hero h1 \{[^}]*word-break: auto-phrase;/)
  })
  it('REAL-B-WRITES-03：admin toast 让开顶栏与页头操作按钮（改贴底部）；C 端不被波及', () => {
    const toast = read('src/components/ui/ToastHost.vue')
    expect(toast).toContain('body.admin-route .toast-host {\n  top: calc(68px + env(safe-area-inset-top, 0px));\n}')
    expect(toast).toMatch(/@media \(max-width: 560px\) \{\n {2}body\.admin-route \.toast-host \{\n {4}top: auto;\n {4}bottom: calc\(20px \+ env\(safe-area-inset-bottom, 0px\)\);/);
    // C 端基线仍是 top 20；2026-12-23 追加「公告横幅高度」偏移（横幅吸顶时通知别压住标题），
    // 没有横幅时该变量为 0，落点与旧版完全一致。
    expect(toast).toContain('top: calc(20px + var(--wf-anb-h, 0px) + env(safe-area-inset-top, 0px));')
  })
  it('REAL-C-LLM-03：.kp 宽度受阶段条内容列约束（基础档 + ≤900 覆盖档）', () => {
    const base = read('src/views/learner/learning/styles/V2LearningPage.part-01.css')
    const narrow = read('src/views/learner/learning/styles/V2LearningPage.part-04.css')
    const expr = 'calc(100% - var(--tutor-pad-x, 14px) * 2)'
    expect(base).toContain(`width: min(380px, calc(100vw - 28px), ${expr});`)
    expect(narrow).toContain(`.learn .kp { width: min(380px, calc(100vw - 28px), ${expr}); max-height: min(72dvh, 620px); }`)
  })
})