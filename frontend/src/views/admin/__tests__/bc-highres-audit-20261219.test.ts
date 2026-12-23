/**
 * BC 端高分屏 + 已授权边界补查回归（2026-12-19）。
 * 守的是本轮实测后的修复不会被后续模板/样式重排抹掉：
 *  - HIGHRES-C-01/C-03/C-04/C-07：3400/3840 字号档下的筛选尺寸、首页 CTA、课堂列+伴学锚点
 *  - HIGHRES-B-01/B-02/B-03：TokenCost 列宽、学习者详情 ECharts 空 stops 崩溃、登录页 3px 纵溢/卡宽
 *  - DARK-BC-01 / MOBILE360-BC-01/03 / REAL-B-WRITES-01 / REAL-C-LLM-02
 * 行为断言（非源码字符串）见 learner-detail.stages / use-row-menu.position 的用例。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8').replace(/\r\n/g, '\n')

describe('BC 高分屏 / 边界补查回归（2026-12-19）', () => {
  it('HIGHRES-C-01：≥2560 日期输入用 em 随字号加宽，筛选下拉/日期跟 --mk-field-h，按钮跟 --mk-ctrl-h', () => {
    const logs = read('src/views/user/AgentLogs.vue')
    expect(logs).toMatch(/@media \(min-width: 2560px\) \{[^}]*\.filter-dates input \{ width: max\(156px, 10\.75em\); \}/)
    expect(logs).toContain('.filter-actions .uc-btn--sm { min-height: var(--mk-ctrl-h); }')
    const v2 = read('src/views/learner/styles/v2.part-01.css')
    expect(v2).toContain('.v2-page .filter-select .mk-select__trigger, .v2-page .filter-dates input.uc-field__input { height: var(--mk-field-h); }')
  })
  it('HIGHRES-C-03：≥2400 首页 hero CTA 放宽到 240 最小宽且不折行', () => {
    expect(read('src/views/HomeNext.vue')).toContain('.hn-hero__cta .hn-btn { width: auto; min-width: 240px; white-space: nowrap; }')
  })
  it('HIGHRES-C-04：课堂列 ≥2560/≥3400 拓到 1400/1560，伴学 FAB/浮窗锚到列右外缘', () => {
    const v2 = read('src/views/learner/styles/v2.part-02.css')
    expect(v2).toContain('--learn-col-w: 1400px')
    expect(v2).toContain('--learn-col-w: 1560px')
    expect(v2).toMatch(/\.v2-page\.learn \.learn__body \{ max-width: 1400px; \}/)
    expect(v2).toMatch(/\.v2-page\.learn \.learn__body \{ max-width: 1560px; \}/)
    expect(read('src/views/learner/learning/styles/V2LearningPage.part-03.css')).toContain('(100vw - var(--learn-col-w, 1120px)) / 2 - 112px')
  })
  it('HIGHRES-B-01：TokenCost 两表 3400+ 加宽 cached/share，Token 明细给到 164 并加宽占比槽', () => {
    const tc = read('src/views/admin/TokenCost.vue')
    expect(tc).toMatch(/@media \(min-width: 3400px\)[\s\S]*?minmax\(200px, 1fr\) 108px 128px 105px 164px 105px 112px 160px 260px/)
    expect(tc).toContain('.tc-st__share { grid-template-columns: minmax(0, 1fr) 64px; }')
    const rank = read('src/views/admin/TcRankTable.vue')
    expect(rank).toMatch(/@media \(min-width: 3400px\)[\s\S]*?minmax\(160px, 1fr\) 96px 118px 92px 136px 92px 146px 236px/)
    expect(rank).toContain('.tc-c--share { grid-template-columns: minmax(0, 1fr) 64px; }')
  })
  it('HIGHRES-B-02（2026-12-21 改）：压力趋势不再挂 visualMap；四线改用 loadSeriesColors 固定系列色，图例圆点同源', () => {
    const ld = read('src/views/admin/LearnerDetail.vue')
    // 空 stops 崩溃面随 visualMap 一起撤掉；单桶/多桶一律走固定系列色
    expect(ld).not.toMatch(/visualMap\s*:/)
    expect(ld).toContain('const seriesColors = loadSeriesColors(pal)')
    expect(ld).toContain('color: seriesColors.lss')
    expect(ld).toContain(':style="{ backgroundColor: loadLegendColors.lsb }"')
    const curve = read('src/composables/admin/useLearnerLoadCurve.ts')
    expect(curve).toContain('export function loadSeriesColors')
  })
  it('HIGHRES-B-03：管理登录页 main 由 flex 分配高度（不再猜 56px），2800+ 卡宽保持 1080', () => {
    const login = read('src/views/admin/Login.vue')
    expect(login).toMatch(/\.auth__main \{[^}]*min-height: 0;/)
    expect(login).toContain('@media (min-width: 2800px) { .auth.v2-page .auth__card { width: min(1080px, 100%); } }')
  })
  it('DARK-BC-01：暗色选中/悬停的难度标签用亮一档主色，不再 #1f57cc on 9% 深底', () => {
    const sf = read('src/components/learning/SessionFeedbackPanel.vue')
    expect(sf).toContain("html[data-theme='dark'] :is(.fit-option, .reason-option):is(:hover, .is-active) { color: var(--wf-color-primary-light); }")
  })
  it('MOBILE360-BC-01/03：360 生成中卡可收缩；B 详情 H1 均衡+中文分词断行', () => {
    const paths = read('src/views/learner/V2LearningPaths.vue')
    expect(paths).toMatch(/\.cards \{[^}]*min-width: 0;/)
    expect(paths).toMatch(/\.pcard \{[^}]*min-width: 0;/)
    const hero = read('src/components/mk/MkDetailHero.vue')
    expect(hero).toMatch(/\.mk-hero__title \{[^}]*text-wrap: balance;[^}]*word-break: auto-phrase;/)
  })
  it('REAL-B-WRITES-01：行菜单按 .mk-table-scroll 可视盒翻转/夹边，不再被 390 滚动盒切掉', () => {
    const menu = read('src/views/admin/useRowMenu.ts')
    expect(menu).toContain('const scroller = triggerEl.closest<HTMLElement>(\'.mk-table-scroll\')')
    expect(menu).toContain('viewportBottom: Math.min(window.innerHeight, scrollerRect.bottom)')
    expect(menu).toContain('if (top * zoom + popHeight * zoom > bottomBound)')
  })
  it('REAL-C-LLM-02：短中断清 openingScene 后补滚到底，刷新才能看到最新 AI 回复', () => {
    const session = read('src/views/learner/useLearningPageSession.ts')
    expect(session).toMatch(/openingScene\.value = null;\n\s*void scrollDown\(\); \/\* REAL-C-LLM-02/)
  })
})
