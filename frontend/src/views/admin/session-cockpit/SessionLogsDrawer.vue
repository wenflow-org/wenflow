<template>
    <Teleport to="body">
      <div v-if="logsDrawerOpen" class="mk-drawer cp-logdrawer">
        <div ref="logsMaskRef" class="mk-drawer__mask" aria-hidden="true"></div>
        <div
          ref="logsPanelRef"
          class="mk-drawer__panel mk-drawer__panel--md cp-logdrawer__panel"
          role="dialog"
          aria-modal="true"
          aria-label="排障记录"
          tabindex="-1"
        >
          <header class="mk-drawer__head">
            <div class="mk-drawer__heading">
              <!-- 标题用上位词（2026-12-09 抽屉审计）：原先 h2 直接复读当前页签名
                   （「课堂记录」/「诊断轨迹」），而页签行就在它下面 8px，同屏两行同样的字。
                   抽屉装的是这两类排障材料，标题说这件事，具体看哪一类交给页签。 -->
              <h2 class="mk-drawer__title">排障记录</h2>
              <span class="mk-drawer__sub">
                {{ logsDrawerTab === 'logs'
                  ? `${isRealMode ? '最近' : isTerminal ? '已结束 · 最近' : '每 5 秒刷新 · 最近'} ${LOG_WINDOW} 条`
                  : `${refereeTraceCount + privateStateTraceCount} 条` }}
              </span>
            </div>
            <button type="button" class="mk-drawer__close" aria-label="关闭" @click="closeLogsDrawer"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
          </header>
          <div v-if="hasTraceFlows" class="cp-logdrawer__tabs" role="tablist" aria-label="排障视图" @keydown="onDrawerTabKeydown">
            <button
              type="button"
              role="tab"
              class="cp-logdrawer__tab"
              :class="{ 'is-active': logsDrawerTab === 'logs' }"
              :aria-selected="logsDrawerTab === 'logs'"
              :tabindex="logsDrawerTab === 'logs' ? 0 : -1"
              @click="logsDrawerTab = 'logs'"
            >课堂记录</button>
            <button
              type="button"
              role="tab"
              class="cp-logdrawer__tab"
              :class="{ 'is-active': logsDrawerTab === 'trace' }"
              :aria-selected="logsDrawerTab === 'trace'"
              :tabindex="logsDrawerTab === 'trace' ? 0 : -1"
              @click="logsDrawerTab = 'trace'"
            >诊断轨迹</button>
          </div>
          <div class="mk-drawer__body cp-logdrawer__body" :class="{ 'cp-logdrawer__body--logs': logsDrawerTab === 'logs' }">
            <template v-if="logsDrawerTab === 'logs'">
              <div v-if="session && logPhases.length > 1" class="cp-logs__filter">
                <!-- 常驻「全部」项：没有它时三个类型 chip 在未筛选态长得一模一样，
                     读者既看不出当前是「全部」还是「没选中」也找不到清空入口（2026-11-02 评审 R61） -->
                <button type="button" class="cp-logs__filter-chip" :class="{ 'is-active': !logPhaseFilter }" @click="logPhaseFilter = ''">全部</button>
                <button v-for="p in logPhases" :key="p" type="button" class="cp-logs__filter-chip" :class="{ 'is-active': logPhaseFilter === p }" @click="logPhaseFilter = logPhaseFilter === p ? '' : p">{{ p }}</button>
              </div>
              <!-- 跟随钮移出滚动容器（2026-10-06 审核 #52）：上翻日志暂停跟随后按钮仍可见 -->
              <div class="cp-logs-wrap">
                <div v-if="!logFollowsBottom" class="cp-logs-bar">
                  <button type="button" class="cp-logs__follow" title="恢复跟随最新日志" aria-label="恢复跟随最新日志" @click="scrollToBottom">⏸ 已暂停跟随 · 恢复 ⏵</button>
                </div>
                <div class="cp-logs" :ref="setLogBox" aria-label="实时日志" @scroll="onLogScroll">
                  <template v-if="!session">
                    <MkSkeleton v-for="n in 4" :key="n" :h="11" :radius="4" />
                  </template>
                  <template v-else>
                    <div v-for="(l, i) in filteredLogs" :key="i" class="cp-log" :class="{ 'cp-log--error': l.view.isError }">
                      <time class="cp-log__time" :datetime="l.at || undefined">{{ l.time }}</time>
                      <span v-if="l.view.phase" class="cp-log__phase" :class="{ 'cp-log__phase--error': l.view.isError }" :data-phase="l.view.phase">{{ l.view.phase }}</span>
                      <button
                        v-if="l.jumpTab"
                        type="button"
                        class="cp-log__jump"
                        :title="`打开「${l.jumpTab === 'goal' ? '目标对话' : '课堂'}」页签查看全文`"
                        @click="closeLogsDrawer(); selectStageTab(l.jumpTab)"
                      >{{ l.view.text }}</button>
                      <span v-else class="cp-log__text" :title="l.view.text">{{ l.view.text }}</span>
                      <span v-if="l.view.durationText" class="cp-log__dur">{{ l.view.durationText }}</span>
                      <details v-if="l.view.rawJson" class="cp-log__raw"><summary>原文</summary><pre>{{ l.view.rawJson }}</pre></details>
                    </div>
                    <p v-if="logsFailed" class="cp-degrade">日志获取失败 <button type="button" class="mk-link" @click="loadLogs">重试</button></p>
                    <p v-else-if="!filteredLogs.length" class="cp-none">{{ logPhaseFilter ? '当前筛选无匹配日志' : '暂无日志' }}</p>
                  </template>
                </div>
              </div>
            </template>
            <template v-else>
              <!-- 统一时间线 -->
              <details v-if="!isRealMode && unifiedTimeline.length" class="cp-trace-panel" open>
                <summary>时间线 · {{ unifiedTimeline.length }} 条</summary>
                <ol class="cp-trace-list">
                  <li v-for="(t, idx) in unifiedTimeline" :key="`tl-${idx}`">
                    <div class="cp-trace-list__head"><span class="cp-trace-list__seq">#{{ idx + 1 }}</span><time>{{ formatTime(t.time) }}</time><span class="cp-timeline__kind" :data-kind="t.kind">{{ t.kindLabel }}</span><span v-if="t.stage" class="cp-timeline__stage" :data-stage="String(t.stage).toLowerCase()">{{ stageLabel(t.stage) }}</span><strong class="cp-timeline__title">{{ t.title }}</strong></div>
                    <p v-if="t.detail" class="cp-timeline__detail">{{ t.detail }}</p>
                  </li>
                </ol>
              </details>
              <!-- 裁判旁路诊断 -->
              <details v-if="refereeTrace.length" class="cp-trace-panel">
                <summary>{{ REFEREE_TRACE_LABEL }} {{ refereeTraceCount }} 条</summary>
                <ol class="cp-trace-list">
                  <li v-for="(tv, idx) in refereeTraceViews" :key="(tv.item.traceId || '') + idx">
                    <div class="cp-trace-list__head"><span class="cp-trace-list__seq">#{{ idx + 1 }}</span><time>{{ formatTime(tv.item.timestamp) }}</time><code v-if="tv.item.traceId" class="cp-trace-list__id">{{ tv.item.traceId }}</code></div>
                    <div v-if="tv.rows.length" class="cp-trace-list__kv"><span v-for="row in tv.rows" :key="row.label"><code>{{ row.label }}</code><strong>{{ row.value }}</strong></span></div>
                    <details v-if="tv.rawJson" class="cp-trace-list__raw"><summary>原文 JSON</summary><pre class="cp-trace-list__body">{{ tv.rawJson }}</pre></details>
                  </li>
                </ol>
              </details>
              <!-- 角色私有状态 -->
              <details v-if="privateStateTrace.length" class="cp-trace-panel">
                <summary>{{ PRIVATE_STATE_TRACE_LABEL }} {{ privateStateTraceCount }} 条</summary>
                <ol class="cp-trace-list">
                  <li v-for="(item, idx) in privateStateTrace" :key="(item.sequence ?? idx)">
                    <div class="cp-trace-list__head"><span class="cp-trace-list__seq">#{{ item.sequence ?? (idx + 1) }}</span><span class="cp-trace-list__stage" :data-stage="item.stage">{{ stageLabel(item.stage) }}</span><code v-if="item.taskId">任务 {{ item.taskId.slice(0, 8) }}</code><time v-if="item.generatedAt">{{ formatTime(item.generatedAt) }}</time><span v-if="item.emotion" class="cp-trace-list__emotion">{{ item.emotion }}</span><span v-if="item.degraded" class="cp-trace-list__degraded">降级</span><span v-if="item.transition" class="cp-trace-list__transition">{{ item.transition }}</span></div>
                    <div v-if="item.phaseFocus" class="cp-trace-list__focus">聚焦：{{ item.phaseFocus }}</div>
                    <div v-if="item.visibleSignal" class="cp-trace-list__signal">{{ item.visibleSignal }}</div>
                    <div v-if="item.stateChangeReason" class="cp-trace-list__reason">状态变化：{{ item.stateChangeReason }}</div>
                    <div v-if="item.metrics && Object.keys(item.metrics).length" class="cp-trace-list__metrics"><span v-for="(v, k) in item.metrics" :key="k"><code>{{ k }}</code><strong>{{ v }}</strong></span></div>
                    <div v-if="item.flags && Object.keys(item.flags).length" class="cp-trace-list__flags"><span v-for="(v, k) in item.flags" :key="k" :class="{ active: !!v }">{{ k }}</span></div>
                    <div v-if="item.blockers?.length" class="cp-trace-list__blockers"><span>阻塞：</span><span v-for="(b, bIdx) in item.blockers" :key="bIdx" class="cp-trace-list__blocker">{{ b }}</span></div>
                  </li>
                </ol>
              </details>
            </template>
          </div>
        </div>
      </div>
    </Teleport>
</template>

<script setup lang="ts">
/**
 * 排障记录抽屉（从 SessionCockpit.vue 拆出，职责边界）：
 * 课堂记录 / 诊断轨迹两个视图（日志筛选 + 跟随 + 原文展开；统一时间线 / 裁判旁路 / 角色私有状态）。
 * 抽屉壳与开合四件套在本组件内接入；数据与「最近 N 条 / 刷新」口径由工作区传入。
 */
import { computed, ref, type ComponentPublicInstance } from 'vue'
import MkSkeleton from '@/components/mk/MkSkeleton.vue'
import { LOG_WINDOW, type CockpitLogEntry } from '@/views/admin/useCockpitLogs'
import type { PrivateStateTraceItem, RefereeTraceItem, RefereeTraceView, TimelineEntry } from '@/views/admin/cockpitTraces'
import { formatTime, stageLabel } from '@/views/admin/cockpitFormat'
import type { StageKey } from '@/views/admin/cockpitStages'
import { useOverlay, useMaskClose } from '@/views/admin/useOverlay'
import { useEscape } from '@/views/admin/useEscape'

const REFEREE_TRACE_LABEL = '裁判诊断 ·'
const PRIVATE_STATE_TRACE_LABEL = '角色内部状态 ·'

const props = defineProps<{
  logsDrawerOpen: boolean
  isRealMode: boolean
  isTerminal: boolean
  session: Record<string, unknown> | null
  hasTraceFlows: boolean
  logsFailed: boolean
  logPhases: string[]
  filteredLogs: CockpitLogEntry[]
  logFollowsBottom: boolean
  unifiedTimeline: TimelineEntry[]
  refereeTrace: RefereeTraceItem[]
  refereeTraceViews: RefereeTraceView[]
  refereeTraceCount: number
  privateStateTrace: PrivateStateTraceItem[]
  privateStateTraceCount: number
  closeLogsDrawer: () => void
  loadLogs: () => void
  onLogScroll: () => void
  scrollToBottom: () => void
  onDrawerTabKeydown: (e: KeyboardEvent) => void
  selectStageTab: (st: StageKey) => void
}>()

const logsDrawerTab = defineModel<'logs' | 'trace'>('logsDrawerTab', { required: true })
/* 滚动容器是 DOM 引用：用 model 双向绑定回工作区的同一个 ref，避免「改写 prop」与本地副本 */
const logBox = defineModel<HTMLElement | null>('logBox', { required: true })
const logPhaseFilter = defineModel<string>('logPhaseFilter', { required: true })

const logsMaskRef = ref<HTMLElement | null>(null)
const logsPanelRef = ref<HTMLElement | null>(null)
function setLogBox(el: Element | ComponentPublicInstance | null) {
  logBox.value = el instanceof HTMLElement ? el : null
}
useOverlay(computed(() => props.logsDrawerOpen), logsPanelRef)
useMaskClose(logsMaskRef, () => props.closeLogsDrawer())
useEscape(() => props.logsDrawerOpen, () => props.closeLogsDrawer())
</script>

<style scoped>
/* ----- 排障抽屉（2026-11-30）：右侧滑出，默认收起 ----- */
/* 骨架走共享 .mk-drawer（2026-12-09 抽屉审计）：原先借 .mk-modal 的类名当抽屉用
   （遮罩 z=300、内容靠 flex 贴右），语义错位——Esc/焦点/锁滚要靠调用方另接一遍，
   宽度也只能自己写 min(640px,100vw)。换成抽屉原语后开合四件套有统一入口，宽度取
   --mk-drawer-w-md 档，4K 抬升自动跟上。本块只留「页签行」这一处私有布局。 */
.cp-logdrawer__panel {
  /* 面板是三段：页头 / 页签 / 正文。原语默认 `auto 1fr` 两行栅格，第三条会被
     塞进同一行；而页签在无轨迹时整行不渲染，写死 `auto auto 1fr` 又会让正文落进
     第二行、第三行空着。用 flex 让正文自己吃掉剩余高度，与页签有无无关。 */
  display: flex;
  flex-direction: column;
}
.cp-logdrawer__tabs {
  flex: none;
  display: flex;
  gap: var(--wf-space-1);
  padding: 10px 20px 0;
  border-bottom: 1px solid var(--mk-line);
}
.cp-logdrawer__tab {
  border: 0;
  background: transparent;
  padding: 7px 10px;
  font: inherit;
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-muted);
  cursor: pointer;
  border-bottom: 2px solid transparent;
}
.cp-logdrawer__tab:hover { color: var(--mk-ink); }
.cp-logdrawer__tab.is-active { color: var(--mk-blue-text); border-bottom-color: var(--mk-blue); }
/* 正文一边一行不用原语的内边距：日志/轨迹是逐行表，左右 20px 与原栏一致即可 */
.cp-logdrawer__body { flex: 1 1 auto; min-height: 0; padding: 12px 20px 20px; }
.cp-logdrawer__body--logs { display: flex; flex-direction: column; overflow: hidden; }
.cp-logdrawer__body--logs .cp-logs-wrap { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.cp-logdrawer__body--logs .cp-logs { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; align-content: start; }
.cp-logdrawer__body--logs .cp-logs__filter { flex: none; }
/* 抽屉里日志行放宽：正文与原文 JSON 不再被 300px 窄栏挤成细条。 */
.cp-logdrawer .cp-log { gap: var(--wf-space-2); }
/* 原文 JSON 展开后不再自己限高（2026-12-09 抽屉审计）：原先 max-height:42vh + 内滚，
   而 .cp-logs 已是滚动容器、.cp-logdrawer__body 又是一层——三层套娃，滚轮到底滚哪个
   全靠运气。纵向交给 .cp-logs 单一滚动；限高只留在不需要它的窄栏档（下面那条）。 */
.cp-logdrawer .cp-log__raw pre { max-height: none; }

/* ----- Logs in sidebar ----- */
/* 跟随钮的定位容器（滚动容器之外）：按钮 absolute 常驻右上，上翻日志也始终可见（#52） */
.cp-logs-wrap { position: relative; }
.cp-logs {
  /* 定高滚动窗口的上下边缘永远在硬切文字（2026-10-31 五轮评审 P4：上沿无头残文、
     下沿半行）——解除定高让日志自然生长（同目标对话 R10 判例）；
     「最近 60 条」窗口口径与跟随逻辑保持不变（无内滚后恒为跟随态） */
  display: grid;
  gap: var(--wf-space-1);
  padding: 2px 0 8px;
}
.cp-logs-bar { display: flex; justify-content: flex-end; padding-bottom: 4px; }
.cp-logs__follow {
  border: none;
  font: inherit;
  font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-amber); cursor: pointer;
  padding: 2px 9px; border-radius: var(--wf-radius-xs); background: rgba(217, 119, 6, 0.08);
}
.cp-logs__follow:hover { background: rgba(217, 119, 6, 0.15); }
.cp-logs__filter { display: flex; gap: var(--wf-space-1); flex-wrap: wrap; padding-bottom: 6px; border-bottom: 1px solid var(--mk-line); margin-bottom: 4px; }
.cp-logs__filter-chip {
  padding: 2px 8px; border-radius: var(--wf-radius-sm); border: 1px solid var(--mk-line);
  background: var(--mk-surface); font: inherit; font-size: var(--mk-fs-micro); font-weight: 600;
  color: var(--mk-muted); cursor: pointer; transition: all 0.12s ease;
}
.cp-logs__filter-chip:hover { border-color: var(--mk-blue); color: var(--mk-blue-text); }
/* 选中态（原型 .chip[aria-pressed="true"] 词汇：brand-bg 底 + brand 字，非实心填充） */
.cp-logs__filter-chip.is-active { background: var(--mk-blue-bg); border-color: var(--mk-blue); color: var(--mk-blue-text); }

/* Log line */
.cp-log { display: flex; align-items: baseline; gap: var(--wf-space-1); font-size: var(--mk-fs-micro); flex-wrap: wrap; }
/* 条目分割（2026-10-31 四轮评审 R6）：自动跟随滚到中部时，上一条的尾巴（39.9s / ▸ 原文）
   紧贴下一条的头部（18:31:20 学习者回复），人眼会把耗时读成时间戳——给一条分隔线 */
.cp-log + .cp-log { border-top: 1px solid var(--mk-line); padding-top: 6px; }
.cp-log--error { padding: 4px 8px; border-radius: var(--wf-radius-sm); background: var(--mk-red-bg); }
.cp-log__time { color: var(--mk-faint); font-family: var(--mk-mono); font-size: var(--mk-fs-micro); white-space: nowrap; padding-top: 1px; font-variant-numeric: tabular-nums; }
.cp-log__phase {
  padding: 0 5px; border-radius: var(--wf-radius-pill); font-size: var(--mk-fs-micro); font-weight: 700;
  background: var(--mk-blue-bg); color: var(--mk-accent-deep); white-space: nowrap;
}
/* 阶段标签色语义（2026-11-11）：目标对话=信息蓝，路径=推进绿，课堂=中性墨（正在上课不报警），
   证据=审计琥珀。此前四类全是同一种蓝底，扫一眼无法按类型过滤视线；错误仍由行级红底单源承担。 */
.cp-log__phase[data-phase^='路径'] { background: var(--mk-green-bg); color: var(--mk-green); }
.cp-log__phase[data-phase^='课堂'] { background: var(--mk-surface-2); color: var(--mk-ink); }
.cp-log__phase[data-phase='证据'] { background: var(--mk-amber-bg); color: var(--mk-amber); }
.cp-log__phase--error { background: var(--mk-red-fill, var(--mk-red)); color: var(--mk-on-fill); }
/* 长回复窄栏折叠（2026-10-31 三轮评审 P2）：会话日志栏只有 ~320px，数百字的回复
   全文平铺会把整屏占满——行内截到 3 行省略，全文走同条目的 ▸ 原文（parseLogEntry
   恒把整条 entry JSON 挂进 rawJson，展开即可读全文），不新增点击通道 */
.cp-log__text {
  color: var(--mk-muted); word-break: break-all; min-width: 0; flex: 1 1 auto;
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden;
}
.cp-log--error .cp-log__text { color: var(--mk-red); font-weight: 600; }
/* 折叠行：同一行文字位置的可点读数（跳左侧页签），与正文同字号，下划线表明可点 */
.cp-log__jump {
  min-width: 0; flex: 1 1 auto; padding: 0; border: 0; background: none;
  font: inherit; color: var(--mk-accent-deep); text-align: left; cursor: pointer;
  text-decoration: underline; text-underline-offset: 2px;
}
.cp-log__jump:hover { color: var(--mk-blue-text); }
.cp-log__jump:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: 2px; border-radius: var(--wf-radius-xs); }
.cp-log__dur { color: var(--mk-faint); font-family: var(--mk-mono); font-size: var(--mk-fs-micro); white-space: nowrap; font-variant-numeric: tabular-nums; }
.cp-log__raw { font-size: var(--mk-fs-micro); flex-basis: 100%; }
.cp-log__raw summary { cursor: pointer; color: var(--mk-faint); font-weight: 600; user-select: none; list-style: none; }
/* 系统三角退役：与全站 details 同用自绘 ▸（2026-10-27 收口） */
.cp-log__raw summary::-webkit-details-marker { display: none; }
.cp-log__raw summary::before { content: '▸'; display: inline-block; margin-right: 5px; transition: transform 0.12s ease; }
.cp-log__raw[open] summary::before { transform: rotate(90deg); }
.cp-log__raw pre {
  margin: 4px 0 0; padding: 6px 8px; border-radius: var(--wf-radius-sm); background: var(--mk-code-bg);
  color: var(--mk-code-fg); font: var(--mk-fs-micro)/1.5 var(--mk-mono); white-space: pre-wrap;
  word-break: break-all; max-height: 120px; overflow: auto;
}
/* 骨架形状走 MkSkeleton（shimmer/暗色/reduced-motion 均由 .mk-skeleton 统一提供） */

/* ===== Trace panels ===== */
.cp-trace-panel {
  border: 1px solid var(--mk-line); border-radius: var(--wf-radius-sm); background: var(--mk-surface-2);
}
.cp-trace-panel > summary {
  list-style: none; cursor: pointer; padding: 8px 12px; display: flex; align-items: center;
  justify-content: space-between; gap: var(--wf-space-2); font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-ink); user-select: none;
}
.cp-trace-panel > summary::-webkit-details-marker { display: none; }
.cp-trace-panel > summary::before { content: '▸'; font-size: var(--mk-fs-micro); color: var(--mk-faint); margin-right: 4px; }
.cp-trace-panel[open] > summary::before { content: '▾'; }
.cp-trace-panel > summary code { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.cp-trace-list { list-style: none; margin: 0; padding: 0 12px 12px; max-height: 360px; overflow-y: auto; overscroll-behavior: contain; display: grid; gap: var(--wf-space-2); }
.cp-trace-list > li { padding: 7px 10px; border: 1px solid var(--mk-line); border-radius: var(--wf-radius-sm); background: var(--mk-surface); display: grid; gap: var(--wf-space-1); }
.cp-trace-list__head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--wf-space-1); font-size: var(--mk-fs-micro); }
.cp-trace-list__seq { font-variant-numeric: tabular-nums; color: var(--mk-faint); font-weight: 700; }
.cp-trace-list__head time { color: var(--mk-faint); font-variant-numeric: tabular-nums; }
.cp-trace-list__id { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.cp-trace-list__stage { padding: 1px 6px; border-radius: var(--wf-radius-sm); font-size: var(--mk-fs-micro); font-weight: 700; background: var(--mk-blue-bg); color: var(--mk-accent-deep); }
.cp-trace-list__stage[data-stage='learning'] { background: var(--mk-green-bg); color: var(--mk-green); }
.cp-trace-list__emotion, .cp-trace-list__transition { padding: 1px 7px; border-radius: var(--wf-radius-sm); font-size: var(--mk-fs-micro); background: var(--mk-surface-2); color: var(--mk-muted); }
.cp-trace-list__degraded { padding: 1px 7px; border-radius: var(--wf-radius-sm); font-size: var(--mk-fs-micro); background: var(--mk-red-bg); color: var(--mk-red); }
.cp-trace-list__focus, .cp-trace-list__reason { font-size: var(--mk-fs-micro); color: var(--mk-muted); }
/* 2026-12-13 字体复核：信号原文是中文短句，italic 在中文里只能靠合成倾斜，
   笔画会发虚；弱化交给 faint 颜色，不再用假斜体。 */
.cp-trace-list__signal { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.cp-trace-list__metrics { display: flex; flex-wrap: wrap; gap: var(--wf-space-1); }
.cp-trace-list__metrics > span { display: inline-flex; align-items: baseline; gap: 3px; padding: 1px 7px; background: var(--mk-surface-2); border-radius: var(--wf-radius-sm); font-size: var(--mk-fs-micro); }
.cp-trace-list__metrics code { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.cp-trace-list__metrics strong { font-variant-numeric: tabular-nums; color: var(--mk-ink); }
.cp-trace-list__kv { display: flex; flex-wrap: wrap; gap: var(--wf-space-1); }
.cp-trace-list__kv > span { display: inline-flex; align-items: baseline; gap: var(--wf-space-1); padding: 1px 8px; border-radius: var(--wf-radius-sm); background: var(--mk-surface-2); font-size: var(--mk-fs-micro); max-width: 100%; }
.cp-trace-list__kv code { flex: 0 0 auto; color: var(--mk-faint); }
.cp-trace-list__kv strong { color: var(--mk-ink); font-weight: 600; word-break: break-all; }
.cp-trace-list__raw { font-size: var(--mk-fs-micro); }
.cp-trace-list__raw summary { cursor: pointer; color: var(--mk-faint); font-weight: 600; user-select: none; }
.cp-trace-list__raw .cp-trace-list__body { margin-top: 4px; }
.cp-trace-list__flags { display: flex; flex-wrap: wrap; gap: var(--wf-space-1); }
.cp-trace-list__flags > span { padding: 1px 7px; border-radius: var(--wf-radius-sm); font-size: var(--mk-fs-micro); background: var(--mk-surface-2); color: var(--mk-faint); border: 1px solid transparent; }
.cp-trace-list__flags > span.active { background: var(--mk-blue-bg); color: #0958d9; border-color: #91caff; }
.cp-trace-list__blockers { display: flex; flex-wrap: wrap; align-items: center; gap: var(--wf-space-1); font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.cp-trace-list__blocker { padding: 1px 7px; background: var(--mk-amber-bg); color: var(--mk-amber); border-radius: var(--wf-radius-sm); }
.cp-trace-list__body { margin: 4px 0 0; padding: 6px 8px; background: var(--mk-surface-2); border-radius: var(--wf-radius-xs); font-size: var(--mk-fs-micro); line-height: 1.5; color: var(--mk-muted); white-space: pre-wrap; word-break: break-word; max-height: 160px; overflow-y: auto; }
/* 抽屉内的诊断轨迹（2026-12-09 抽屉审计）：外层 .cp-logdrawer__body 已经是滚动容器，
   每条轨迹再限高 160px + 内滚就是第二层套娃。抽屉里取消内滚，限高只留给右栏窄档。 */
.cp-logdrawer .cp-trace-list__body { max-height: none; overflow-y: visible; }

/* Timeline */
.cp-timeline__kind {
  padding: 1px 6px; border-radius: var(--wf-radius-sm); font-size: var(--mk-fs-micro); font-weight: 700; background: var(--mk-surface-2); color: var(--mk-muted); white-space: nowrap;
}
.cp-timeline__kind[data-kind='referee'] { background: var(--mk-red-bg); color: var(--mk-red-strong); }
.cp-timeline__kind[data-kind='private'] { background: #f5f3ff; color: #6d28d9; }
.cp-timeline__kind[data-kind='log'] { background: var(--mk-blue-bg); color: var(--mk-accent-deep); }
.cp-timeline__kind[data-kind='goal'] { background: #faf5ff; color: #7c3aed; }
.cp-timeline__kind[data-kind='path'] { background: var(--mk-amber-bg); color: #c2410c; }
.cp-timeline__kind[data-kind='teaching'] { background: var(--mk-green-bg); color: var(--mk-green); }
.cp-timeline__kind[data-kind='evidence'] { background: #ecfeff; color: #0e7490; }
.cp-timeline__stage { padding: 1px 6px; border-radius: var(--wf-radius-sm); font-size: var(--mk-fs-micro); font-weight: 700; background: var(--mk-blue-bg); color: var(--mk-accent-deep); white-space: nowrap; }
.cp-timeline__stage[data-stage='learning'], .cp-timeline__stage[data-stage='teaching'] { background: var(--mk-green-bg); color: var(--mk-green); }
.cp-timeline__stage[data-stage='goal'] { background: #faf5ff; color: #7c3aed; }
.cp-timeline__stage[data-stage='path'] { background: var(--mk-amber-bg); color: #c2410c; }
.cp-timeline__title { color: var(--mk-ink); font-weight: 600; word-break: break-word; }
.cp-timeline__detail { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-muted); line-height: 1.6; word-break: break-word; }
/* 跨切面规则（原在主文件共享区 / 响应式 / 暗色块；随组件搬迁保持同序，避免作用域变化丢样式） */
.cp-none { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.cp-degrade {
  margin: 0; display: flex; align-items: center; gap: var(--wf-space-2); font-size: var(--mk-fs-micro);
  font-weight: 600; color: var(--mk-red); padding: 7px 10px; border-radius: var(--wf-radius-sm); background: var(--mk-red-bg);
}
.cp-degrade .mk-link { font-size: var(--mk-fs-micro); }
@media (min-width: 2000px) {
  .cp-timeline__kind { font-size: var(--mk-fs-micro); }
  .cp-timeline__stage { font-size: var(--mk-fs-micro); }
  .cp-timeline__title { font-size: var(--mk-fs-micro); }
  .cp-timeline__detail { font-size: var(--mk-fs-micro); }
  .cp-log { font-size: var(--mk-fs-micro); }
  .cp-log__time { font-size: var(--mk-fs-micro); }
  .cp-log__phase { font-size: var(--mk-fs-micro); }
  .cp-log__dur { font-size: var(--mk-fs-micro); }
  .cp-trace-panel > summary { font-size: var(--mk-fs-micro); }
  .cp-trace-panel > summary code { font-size: var(--mk-fs-micro); }
  .cp-trace-list__head { font-size: var(--mk-fs-micro); }
  .cp-trace-list__id { font-size: var(--mk-fs-micro); }
  .cp-trace-list__stage { font-size: var(--mk-fs-micro); }
  .cp-trace-list__emotion, .cp-trace-list__transition { font-size: var(--mk-fs-micro); }
  .cp-trace-list__degraded { font-size: var(--mk-fs-micro); }
  .cp-trace-list__focus, .cp-trace-list__reason { font-size: var(--mk-fs-micro); }
  .cp-trace-list__signal { font-size: var(--mk-fs-micro); }
  .cp-trace-list__metrics > span { font-size: var(--mk-fs-micro); }
  .cp-trace-list__metrics code { font-size: var(--mk-fs-micro); }
  .cp-trace-list__flags > span { font-size: var(--mk-fs-micro); }
  .cp-trace-list__blockers { font-size: var(--mk-fs-micro); }
  .cp-trace-list__body { font-size: var(--mk-fs-micro); }
}
@media (min-width: 2800px) {
  .cp-timeline__kind { font-size: var(--mk-fs-micro); }
  .cp-timeline__stage { font-size: var(--mk-fs-micro); }
  .cp-timeline__title { font-size: var(--mk-fs-micro); }
  .cp-timeline__detail { font-size: var(--mk-fs-micro); }
  .cp-log { font-size: var(--mk-fs-micro); }
  .cp-log__time { font-size: var(--mk-fs-micro); }
  .cp-log__phase { font-size: var(--mk-fs-micro); }
  .cp-log__dur { font-size: var(--mk-fs-micro); }
  .cp-trace-panel > summary { font-size: var(--mk-fs-micro); }
  .cp-trace-panel > summary code { font-size: var(--mk-fs-micro); }
  .cp-trace-list__head { font-size: var(--mk-fs-micro); }
  .cp-trace-list__id { font-size: var(--mk-fs-micro); }
  .cp-trace-list__stage { font-size: var(--mk-fs-micro); }
  .cp-trace-list__emotion, .cp-trace-list__transition { font-size: var(--mk-fs-micro); }
  .cp-trace-list__degraded { font-size: var(--mk-fs-micro); }
  .cp-trace-list__focus, .cp-trace-list__reason { font-size: var(--mk-fs-micro); }
  .cp-trace-list__signal { font-size: var(--mk-fs-micro); }
  .cp-trace-list__metrics > span { font-size: var(--mk-fs-micro); }
  .cp-trace-list__metrics code { font-size: var(--mk-fs-micro); }
  .cp-trace-list__flags > span { font-size: var(--mk-fs-micro); }
  .cp-trace-list__blockers { font-size: var(--mk-fs-micro); }
  .cp-trace-list__body { font-size: var(--mk-fs-micro); }
}
html[data-theme='dark'] {
  .cp-log__phase { background: color-mix(in srgb, var(--wf-color-primary) 16%, transparent); color: var(--wf-color-primary-light); }
  .cp-trace-panel { background: #19191a; border-color: var(--wf-border-light); }
  .cp-trace-list__body { background: #202122; }
  .cp-timeline__kind[data-kind='referee'] { background: color-mix(in srgb, var(--wf-color-danger) 14%, transparent); color: var(--wf-color-danger); }
  .cp-timeline__kind[data-kind='private'] { background: color-mix(in srgb, var(--mk-purple) 16%, transparent); color: var(--wf-color-accent-light); }
  .cp-timeline__kind[data-kind='log'] { background: rgba(129, 140, 248, 0.14); color: #a5b4fc; }
  .cp-timeline__kind[data-kind='goal'] { background: color-mix(in srgb, var(--mk-purple) 16%, transparent); color: var(--wf-color-accent-light); }
  .cp-timeline__kind[data-kind='path'] { background: rgba(251, 191, 36, 0.14); color: #fcd34d; }
  .cp-timeline__kind[data-kind='teaching'] { background: rgba(74, 222, 128, 0.14); color: var(--mk-btn-ok-fg); }
  .cp-timeline__kind[data-kind='evidence'] { background: color-mix(in srgb, var(--mk-teal) 14%, transparent); color: var(--mk-teal); }
  .cp-timeline__stage[data-stage='goal'] { background: color-mix(in srgb, var(--mk-purple) 16%, transparent); color: var(--wf-color-accent-light); }
  .cp-timeline__stage[data-stage='path'] { background: rgba(251, 191, 36, 0.14); color: #fcd34d; }
  .cp-trace-list > li { background: #19191a; }
  .cp-timeline__kind { background: var(--mk-close-bg); }
  .cp-timeline__stage { background: color-mix(in srgb, var(--wf-color-primary) 16%, transparent); color: var(--mk-ghost-fg); }
  .cp-timeline__stage[data-stage='learning'],
  .cp-timeline__stage[data-stage='teaching'] { background: rgba(74, 222, 128, 0.14); color: var(--mk-btn-ok-fg); }
  .cp-trace-list__stage { background: color-mix(in srgb, var(--wf-color-primary) 16%, transparent); color: var(--mk-ghost-fg); }
  .cp-trace-list__stage[data-stage='learning'] { background: rgba(74, 222, 128, 0.14); color: var(--mk-btn-ok-fg); }
  .cp-trace-list__emotion,
  .cp-trace-list__transition { background: var(--mk-close-bg); color: var(--mk-ghost-fg); }
  .cp-trace-list__metrics > span,
  .cp-trace-list__kv > span { background: #232325; }
  .cp-trace-list__flags > span { background: var(--mk-close-bg); }
  .cp-trace-list__flags > span.active { background: color-mix(in srgb, var(--wf-color-primary) 16%, transparent); color: var(--mk-ghost-fg); border-color: color-mix(in srgb, var(--wf-color-primary) 45%, transparent); }
}

</style>
