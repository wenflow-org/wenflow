/**
 * 2027-01-01 B 端学习业务域修复回归（L-01 ~ L-12，b-end-experience-audit-20270101）。
 * 以源码/静态契约为准（渲染断言由各页既有用例覆盖）；这里锁住本轮新增的可访问性契约与口径。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), 'utf8')
const ADMIN = 'src/views/admin/'

describe('L-01/L-02 移动端卡片表（≤760px）', () => {
  const css = read(ADMIN + 'learning-mobile.css')
  const main = read('src/styles/main.css')
  it('移动端样式经 main.css 只 import 一次（共享样式最小增量）', () => {
    expect(main.match(/learning-mobile\.css/g)).toHaveLength(1)
  })
  it('三张列表首列不再塌缩：gc/oc/ts 表挂 data-label 回显列名，操作列整行垫底', () => {
    for (const [file, labels] of [
      ['GoalConversations.vue', ['data-label="学习者"', 'data-label="状态"', 'data-label="澄清轮次"', 'data-label="最近活动"', 'data-label="操作"']],
      ['OpsContent.vue', ['data-label="学习者"', 'data-label="状态"', 'data-label="预计时长"', 'data-label="进度"', 'data-label="最近活动"', 'data-label="操作"']],
      ['TeachingSessions.vue', ['data-label="学习者"', 'data-label="状态"', 'data-label="课型"', 'data-label="完成方式"', 'data-label="时长"', 'data-label="学习者发言"', 'data-label="知识点"', 'data-label="总结 · 建议"', 'data-label="关注"', 'data-label="开始时间"', 'data-label="操作"']],
      ['learner-detail/LearnerEvidenceTab.vue', ['data-label="最近证据"', 'data-label="状态"', 'data-label="掌握度"', 'data-label="证据"']],
    ] as const) {
      const src = read(ADMIN + file)
      for (const label of labels) expect(src, `${file} 应有 ${label}`).toContain(label)
    }
    expect(css).toContain('content: attr(data-label);')
    expect(css).toContain('.gc-host .gc-table.mk-table thead')
    expect(css).toContain('.ld-ce .ld-ce__table.mk-table tbody tr')
    expect(css).toContain('mask-image: none;')
  })
  it('五个列表页根类具备移动端 KPI/工具栏作用域（oc-host/ts-host/lc-host/gc-host/mr）', () => {
    expect(read(ADMIN + 'GoalConversations.vue')).toContain('gc-host')
    expect(read(ADMIN + 'OpsContent.vue')).toContain('oc-host')
    expect(read(ADMIN + 'TeachingSessions.vue')).toContain('ts-host')
    expect(read(ADMIN + 'LearnerCenter.vue')).toContain('lc-host')
    expect(read(ADMIN + 'MemoryReviewOverview.vue')).toContain('class="mr mk-page mk-page--fill"')
  })
})

describe('L-03/L-04 移动端 KPI 单行滚动 + 工具栏统一', () => {
  const css = read(ADMIN + 'learning-mobile.css')
  it('KPI 带单行横向滚动（不换行）且搜索框整行、右组左对齐', () => {
    expect(css).toContain('flex-wrap: nowrap;')
    expect(css).toContain('overflow-x: auto;')
    expect(css).toContain('.mr .mk-card__head > .mk-card__head-right')
    expect(css).toContain('justify-content: flex-start;')
  })
})

describe('L-05/L-06/L-07/L-11 会话座舱', () => {
  const src = read(ADMIN + 'SessionCockpit.vue')
  it('L-05 移动端一级 tab 允许换行、不再裁切', () => {
    expect(src).toContain('.cp-steptabs { flex-wrap: wrap; overflow-x: visible; row-gap: 0; padding: 0; }')
    expect(src).not.toContain('.cp-steptabs { overflow-x: auto; scrollbar-width: none; }')
  })
  it('L-06 对话流按「条」编号，tab 保留轮次口径；确认徽章同口径', () => {
    expect(src).toContain('<span>第 {{ index + 1 }} 条</span>')
    expect(src).not.toContain('<span>第 {{ index + 1 }} 轮</span>')
    expect(src).toContain("goalPanelStateText.replace('轮确认', '条确认')")
  })
  it('L-07 课次大纲列 240→280，标题可换行不截断', () => {
    expect(src).toContain('grid-template-columns: 280px minmax(0, 1fr);')
    expect(src).not.toContain('grid-template-columns: 240px minmax(0, 1fr);')
    const tree = read(ADMIN + 'CockpitLessonTree.vue')
    expect(tree).toContain('-webkit-line-clamp: 3;')
    expect(tree).not.toContain('.cp-learn-tree__title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }')
  })
  it('L-11 暗色消息块与知识胶囊对比度增强', () => {
    expect(src).toContain('background: #24272c;')
    expect(src).toContain('background: color-mix(in srgb, var(--wf-color-primary) 20%, #1c2027);')
    expect(src).toContain('.cp-know-pill { border-color: #4c525c; background: #262a30; }')
  })
})

describe('L-08 路径引用资料', () => {
  const src = read(ADMIN + 'PathJourneyPanel.vue')
  it('无资料包引用用 sectionTitle/quote 作名称、badge 保留外部资料、带短 id', () => {
    expect(src).toContain("const name = ref.sourceTitle || [ref.sectionTitle, ref.quote].filter(Boolean).join('：') || '外部资料'")
    expect(src).toContain("format: ext === 'MARKDOWN' ? 'MD' : ext || '外部资料'")
    expect(src).toContain('`外部资料 ${ref.materialId.slice(0, 8)}`')
  })
  it('同时统计课/阶段引用，仅阶段引用也显示非 0 计数', () => {
    expect(src).toContain('const stageRefCount = computed(() => refOwnerCounts(materialRefs.value.byStage))')
    expect(src).toContain('if (lessonCount && stageCount) return `被 ${lessonCount} 课 + ${stageCount} 阶段引用`')
    expect(src).toContain('if (stageCount) return `被 ${stageCount} 阶段引用`')
  })
})

describe('L-09 时长 0 的两种成因', () => {
  const src = read(ADMIN + 'TeachingSessions.vue')
  it('未开始/未记录可见文案 + title 说明，interactTitle 不再对 0 时长返回 undefined', () => {
    expect(src).toContain("const durationEmptyText = (r: Row) => (r.messageCount ? '未记录' : '未开始')")
    expect(src).toContain("const durationEmptyTitle = (r: Row) => (r.messageCount ? '时长未记录：学习者已有发言，但本次课堂没有记录到有效时长' : '未开始：学习者还没有发言，时长尚未产生')")
    expect(src).toContain('if (!r.duration) return durationEmptyTitle(r)')
    expect(src).toContain('{{ durationEmptyText(r) }}')
  })
})

describe('L-10 学习者列宽', () => {
  it('默认学习者列 160→200px，其余列微收以保 1280 无横滚', () => {
    const src = read(ADMIN + 'LearnerCenter.vue')
    expect(src).toContain('.lc-c-learner { width: 200px; }')
    expect(src).not.toContain('.lc-c-learner { width: 160px; }')
  })
})

describe('L-12 复习积压来源上下文', () => {
  it('学习者详情挂在 memory-review 场景下（面包屑/侧栏/返回保留复习积压）', () => {
    const src = read(ADMIN + 'MemoryReviewOverview.vue')
    expect(src).toContain("detailPathOf('memory-review', 'learner', userId)")
    expect(src).not.toContain("detailPathOf('learner-state', 'learner', userId)")
    // 详情路由由 detailRoutesOf 为每个场景全量生成：memory-review 也有 learners/:id
    const scenes = read(ADMIN + 'admin-shell/scenes.ts')
    expect(scenes).toContain('export function detailRoutesOf(sceneId: string)')
    expect(scenes).toContain("'memory-review': ['learner', 'path']")
  })
})
