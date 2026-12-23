<template>
  <section class="mk-card">
    <div class="mk-card__head">
      <h3 class="mk-card__title">运行记录 · {{ vp.allRuns.length }}</h3>
      <!-- 截断披露（#96）：详情接口最多 200 条，本页只渲染最近 RUNS_TAB_WINDOW 条 -->
      <span
        v-if="vp.runsTruncated"
        class="mk-card__meta"
        :title="`运行记录较多，仅显示最近 ${RUNS_TAB_WINDOW} 次`"
      >显示最近 {{ RUNS_TAB_WINDOW }} 次</span>
    </div>
    <!-- 空态统一（2026-12-05 走查 P1）：此前这里是「图居中、文字贴左」的错位布局——
         MkEmptyState 默认把图标居中，但挂了 LINE_EMPTY 后文字块被改成 text-align:left。
         两个方向相反的规则叠在同一个节点上，就成了半张脸。现在空态一律走默认居中形态。 -->
    <MkEmptyState v-if="!vp.allRuns.length" title="还没有运行记录" description="用「发起实验」开始一次运行，运行过程与结果会出现在这里。" />
    <MkEmptyState v-else-if="!vp.runRows.length" title="当前筛选无运行" description="换一个筛选条件，或查看全部运行记录。">
      <button type="button" class="mk-link" @click="vp.runsFilter = ''">查看全部</button>
    </MkEmptyState>
    <div v-else class="vp-run-flow">
      <div v-for="g in vp.runDayGroups" :key="g.key" class="vp-run-day">
        <div class="vp-run-day__label" :title="g.tip">{{ g.title }}</div>
        <div v-for="(r, i) in g.runs" :key="r.sessionId || `${r.stage}-${r.time}-${i}`" class="vp-run-row">
          <span class="vp-run-row__time mono" :title="r.createdAt ? formatTime(r.createdAt) : undefined">{{ runHm(r.createdAt) }}</span>
          <div class="vp-run-row__main">
            <span class="vp-run-row__story" :title="r.storyTitle || '未关联故事'">{{ r.storyTitle || '未关联故事' }}</span>
            <span
              v-if="runReadings(r)"
              class="vp-run-row__meta mono"
              :title="runReadingsTitle(r)"
            >{{ runReadings(r) }}</span>
          </div>
          <RunStateBadge :status="vp.runDisplayState(r)" :hint="`${formatRunResult(vp.runDisplayState(r))}${r.pathId ? ' · 关联学习路径' : ''}`" :pulse="false" />
          <RunStageBar
            :stage="r.stage"
            :status="vp.runDisplayState(r)"
            :task-progress="null"
            :show-task-text="false"
          />
          <div v-if="isLive && r.sessionId" class="vp-run-row__ops">
            <button type="button" class="mk-link" title="打开这次运行的详情" @click="vp.openSessionCockpit(r.sessionId)">查看运行</button>
            <button v-if="vp.isAuditableRun(r)" type="button" class="mk-link" title="打开评审报告" @click="vp.openSessionAudit(r.sessionId)">评审报告</button>
            <!-- 危险动作收进 ⋯：删除与「进入座舱」只隔 12px 时误点成本太高；
                 运行中禁用（终态才可删），不再把红字常驻在行尾。 -->
            <details class="vp-run-more" @click.stop>
              <summary class="vp-run-more__btn" aria-label="更多运行操作" title="更多操作">⋯</summary>
              <div class="vp-run-more__pop">
                <button
                  type="button"
                  class="mk-link mk-link--danger"
                  :disabled="vp.sessionBusy || vp.runInFlight(r)"
                  :title="vp.runInFlight(r) ? '运行中的会话不可删除，请先暂停或终止' : '删除该次运行（仅终态可删，不可恢复）'"
                  @click="vp.removeSession(r.sessionId)"
                >删除</button>
              </div>
            </details>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
/**
 * 从 frontend/src/views/admin/VirtualProfile.vue 拆出（2026-12-14 结构拆分）。
 * 职责边界：「运行记录」页签 pane——会话流水按日期分组、行内状态徽章/阶段条、
 * 座舱与评审报告入口、行尾 ⋯ 的删除。
 * 流水窗口/筛选/展示态折叠由 useVirtualProfileSessions 单实例提供（vp 控制器）；
 * DOM 结构与 class 与拆分前逐字一致（样式随区块一并迁入）。
 */
import { reactive } from 'vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import RunStateBadge from '../RunStateBadge.vue'
import RunStageBar from '../RunStageBar.vue'
import { isLive } from '../store'
import { formatTime } from '../cockpitFormat'
import { RUNS_TAB_WINDOW } from '../vlab'
import { formatRunResult, runHm, runReadings, runReadingsTitle } from './format'
import type { useVirtualProfileSessions } from '@/composables/admin/useVirtualProfileSessions'

export type RunsPaneController = ReturnType<typeof useVirtualProfileSessions>

const props = defineProps<{ vp: RunsPaneController }>()
/** 控制器里的 ref 在模板中按值使用（reactive 顶层解包），state 仍只有主 SFC 一份 */
const vp = reactive(props.vp)
</script>

<style scoped>
/* 运行 tab：会话流水（按时间倒序 + 日期分组；轴与故事池互补） */
.vp-run-flow { display: grid; gap: var(--wf-space-4); padding: 12px; }
.vp-run-day { display: grid; gap: 0; }
.vp-run-day__label {
  font-size: var(--mk-fs-micro);
  font-weight: 800;
  letter-spacing: 0.06em;
  color: var(--mk-faint);
  padding: 2px 2px 6px;
}
/* 行内五列（时间 / 故事 / 状态 / 阶段 / 操作）只让「故事」吃余量。
   2026-12-10 对齐修复：原状态列与阶段列都写 auto、两条弹性列按行分摊，
   而行尾按钮数各不同（有/无「评审报告」），于是每行重新分配余量——
   状态徽章与阶段条逐行左右漂移。现在右侧三列宽度与单行内容脱钩：
   状态/操作按 micro 字级给下限，阶段条内容恒定，三个锚点每行同 x。 */
.vp-run-row {
  display: grid;
  grid-template-columns:
    52px minmax(0, 1fr)
    minmax(calc(5 * var(--mk-fs-micro) + 24px), max-content)
    max-content
    minmax(calc(8 * var(--mk-fs-micro) + 84px), max-content);
  align-items: center;
  gap: var(--wf-space-2);
  padding: 8px 10px;
  transition: background 0.12s ease;
}
/* 状态徽章是行网格的直接子项：列从 auto 改为定宽后，默认 stretch 会把色底拉满整格，
   这里显式贴左，徽章仍按内容收边。 */
.vp-run-row > .rs-badge { justify-self: start; }
.vp-run-row + .vp-run-row { border-top: 1px solid var(--mk-line); }
.vp-run-row:hover { background: var(--mk-hover-surface); }
.vp-run-row__time { font-size: var(--mk-fs-micro); color: var(--mk-faint); white-space: nowrap; }
/* 运行行主列：标题 + 结果读数两行（任务 / 回合 / 时长），窄屏由 ellipsis 兜住 */
.vp-run-row__main { display: grid; gap: 2px; min-width: 0; }
.vp-run-row__meta {
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.vp-run-row__story {
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-ink);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 操作组跟设计系统的操作列同口径右对齐（`.mk-actions`）：⋯ 恒在列尾，
   「评审报告」缺失时只让首按钮右移，不在两个按钮之间留空槽。 */
.vp-run-row__ops { display: flex; align-items: center; justify-content: flex-end; gap: var(--wf-space-3); }
.vp-run-row__ops .mk-link { font-size: var(--mk-fs-micro); }
/* 行尾 ⋯：删除不再裸露 */
.vp-run-more { position: relative; }
.vp-run-more__btn {
  list-style: none;
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--wf-radius-sm);
  color: var(--mk-muted);
  cursor: pointer;
  font-size: var(--mk-fs-emphasis);
  line-height: 1;
}
.vp-run-more__btn::-webkit-details-marker { display: none; }
.vp-run-more__btn:hover { background: var(--mk-hover-surface); color: var(--mk-ink); }
.vp-run-more__pop {
  position: absolute;
  right: 0;
  top: calc(100% + 4px);
  z-index: 5;
  min-width: 88px;
  padding: 4px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-sm);
  background: var(--mk-surface);
  box-shadow: var(--wf-shadow-overlay);
}
.vp-run-more__pop .mk-link { display: block; padding: 4px 6px; text-align: left; }

/* ========== 大屏/4K 适配（全站 mk 体系档位：≥2000px 字号放大；zoom 档 ≥2800px→1.15、≥3600px→1.3） ========== */
@media (min-width: 2000px) {
  .vp-run-row { padding: 11px 14px; }
  .vp-run-flow { padding: 14px; }
}
@media (min-width: 2800px) {
  .vp-run-row { padding: 13px 16px; }
}
@media (min-width: 3600px) {
  .vp-run-row { padding: 15px 19px; }
}
</style>
