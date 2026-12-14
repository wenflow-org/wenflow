<template>
  <div class="ld-tabpage" id="ld-panel-sessions" role="tabpanel" aria-labelledby="ld-tab-sessions">
    <section class="mk-card">
      <div class="mk-card__head">
        <!-- 与侧栏「教学会话」同名不同量：这里只看本账号最近 20 节（默认有效），量在全量列表 -->
        <h3 class="mk-card__title" title="本账号最近 20 节课堂（默认只看有效课堂）。平台全量课堂见侧栏「教学会话」">教学会话</h3>
        <!-- 2026-10-23 走查：卡头原来写「N 节 · 有效 N · 废弃 N」，与下一条工具栏的三枚
             pills（有效 / 已废弃 / 窗口全部）是同一组计数读了两遍——读数归 pills，
             卡头只保留加载中/失败的即时状态。 -->
        <span v-if="ldSessLoading || ldSessError" class="mk-card__meta">
          <MkLoading v-if="ldSessLoading" inline min text="加载中…" />
          <template v-else>加载失败</template>
        </span>
        <!-- 读数归 pills；卡头只留作用域（会话列表随页级路径范围收窄，必须自明）
             + 触及窗口上限时的截断披露 -->
        <span v-else class="mk-card__meta" :title="ldSessionMetaTitle">
          {{ scopeNote.label }}<template v-if="ldSessionRows.length >= LD_SESSION_WINDOW"> · 近 {{ LD_SESSION_WINDOW }} 节窗口</template>
        </span>
      </div>
      <!-- 工具栏：视角（有效/废弃重试/窗口全部）+ 阶段（>1 阶段才出）。视角默认「有效」——
           仿真驱动的 1 秒废弃重试是驱动产物，不是教学事件（与概览「最近会话」预览同一口径） -->
      <div v-if="!ldSessLoading && !ldSessError && ldSessionRows.length" class="ld-filtbar">
        <div class="ld-filtbar__grp" role="group" aria-label="课堂视角">
          <button
            v-for="v in ldSessViews" :key="v.key" type="button" class="mk-pill"
            :class="{ 'mk-pill--active': ldSessView === v.key }" :aria-pressed="ldSessView === v.key"
            :title="v.title" @click="emit('update:view', v.key)"
          >{{ v.label }} · {{ v.count }}</button>
        </div>
        <div v-if="ldStageChips.length > 1" class="ld-filtbar__grp" role="group" aria-label="按阶段筛选课堂">
          <button
            type="button" class="mk-pill" :class="{ 'mk-pill--active': ldStageFilter === 'all' }"
            :aria-pressed="ldStageFilter === 'all'" @click="emit('update:stageFilter', 'all')"
          >全部阶段 · {{ ldSessViewRows.length }}</button>
          <button
            v-for="c in ldStageChips" :key="c.key" type="button" class="mk-pill"
            :class="{ 'mk-pill--active': ldStageFilter === c.key }" :aria-pressed="ldStageFilter === c.key"
            @click="emit('update:stageFilter', c.key)"
          >{{ c.label }} · {{ c.count }}</button>
        </div>
      </div>
      <div v-if="ldSessionRowsFiltered.length" class="mk-table-scroll">
        <!-- 行整行可点（打开只读座舱）：挂 --click 才有 pointer 光标；键盘入口由主题格的原生
             button 承担（审核 #20），行本身不设 tabindex，避免与按钮重复落在 Tab 序里。 -->
        <table class="mk-table mk-table--click">
          <thead>
            <!-- 列方言对齐平台页（2026-10-06 审核 #39「三行并两行」同法），并按用户走查
                 把「阶段」拆回独立列（里程碑是被 阶段切换器 直接筛选的维度，混在身份副行里
                 既读不出可筛性、也让副行变成两件事的拼盘）：会话身份=主题+路径，阶段单列。
                 列序按「读一条会话的叙事」重排（2026-10-11）：身份 → 课程位置（阶段→进度，
                 两级位置相邻）→ 结果状态 → 过程量（互动）→ 产出（课后总结）→ 元信息（时间/ID） -->
            <tr><th scope="col">课堂</th><th scope="col">阶段</th><th scope="col">进度</th><th scope="col">状态</th><th scope="col">课堂类型</th><th scope="col">互动</th><th scope="col">课后总结</th><th scope="col">时间</th></tr>
          </thead>
          <tbody>
            <tr v-for="s in ldSessionRowsFiltered" :key="s.id" class="ld-pane-row" @click="emit('open-session', s.id)">
              <td>
                <!-- 审核 #20（2026-10-06）：整行可点（鼠标）但完全不可聚焦，键盘用户打不开任何会话。
                     主题格给出行级真按钮入口（原生 button，Enter/Space/焦点环天然可用）。 -->
                <div class="mk-cell-main">
                  <strong :title="s.topic">
                    <button type="button" class="ld-topic-btn" :title="`打开只读预览：${s.topic}`" @click.stop="emit('open-session', s.id)">{{ s.topic }}</button>
                  </strong>
                  <span class="mk-cell-sub" :title="s.skill">{{ s.skill }}</span>
                </div>
              </td>
              <td>
                <!-- 阶段列降噪（2026-12-05 教学会话走查）：这一列的值域只有「里程碑 N/总数」，
                     同一档位的课连着排十几行同色蓝标，色块本身不携带任何区分信息。 -->
                <span v-if="s.stage !== '—'" class="ld-sub" :title="`按里程碑归属：${s.stage}`">{{ s.stage }}</span>
                <span v-else class="ld-sub">—</span>
              </td>
              <td>
                <!-- 进度优先于「已完成」字样（2026-10-11 深设计）：状态列已写状态，
                     这里再写一次是同屏复读；有进度数据就出真实行程（完成态给绿条+绿字数）。 -->
                <span v-if="sessionProgressPct(s.progress) !== null" class="ld-prog" :title="ldProgTitle(s)">
                  <span class="ld-prog__num">{{ sessionProgressText(s.progress, s.status) }}</span>
                  <span class="mk-minibar ld-prog__bar">
                    <i class="mk-minibar__fill" :data-tone="sessionProgressTone(s.status) || undefined" :style="{ width: (sessionProgressPct(s.progress) ?? 0) + '%' }"></i>
                  </span>
                </span>
                <span v-else class="ld-sub">—</span>
              </td>
              <td>
                <span class="mk-badge" :class="sessPaneBadgeCls(s.status)">{{ statusText(s.status) || '—' }}</span>
                <!-- 低参与标注（平台页拍板 #1 判例）：completed 但用户消息 <2 条——状态机确属终态，
                     运营口径单独标注，避免「完成」被读成真实参与过 -->
                <span
                  v-if="s.lowPart" class="mk-badge mk-badge--sm mk-badge--muted"
                  title="低参与：完成时学习者消息不足 2 条，无真实学习参与证据"
                >低参与</span>
              </td>
              <td>
                <span class="mk-badge" :class="sessionModeBadgeCls(s.mode)" :title="sessionModeTitle(s.mode)">{{ sessionModeText(s.mode) }}</span>
              </td>
              <td>
                <div class="ld-ia" :title="ldInteractTitle(s)">
                  <b class="ld-ia__dur" :class="{ 'ld-ia__dur--long': s.durationMin >= LD_IDLE_LONG_MINUTES }">{{ s.duration }}</b>
                  <span class="mk-cell-sub">{{ s.turns }} 回合 · 知识 {{ s.kpCount }} 点</span>
                </div>
              </td>
              <td>
                <!-- 完整总结退成纯文本、异常档才挂徽章（2026-12-05 降噪，理由见 ldWrapupDone） -->
                <span v-if="ldWrapupDone(s)" class="ld-sess-out__ok" :title="ldWrapupTitle(s)">{{ ldWrapupText(s) }}</span>
                <span v-else class="mk-badge" :class="ldWrapupBadgeCls(s)" :title="ldWrapupTitle(s)">{{ ldWrapupText(s) }}</span>
                <span
                  v-if="s.advisory" class="mk-badge ld-adv" :class="advisoryOpsBadgeCls(s.advisory)"
                  :title="advisoryOpsTitle(s.advisory)"
                ><span class="ld-adv__txt">{{ advisoryOpsText(s.advisory) }}</span></span>
              </td>
              <!-- 开始时间是相对人话（「3 天前」）→ 无衬线。
                   课堂 ID 不再单独占列（2026-12-05 走查 P0）：142px 的等宽短 ID 把一个
                   纯排查用的机器串摆成第 9 列，把「课堂」主列压到 257px、任务标题
                   整列 `…` 截断。ID 移进抽屉副标题（可复制），表里只留人读的内容。 -->
              <td class="ld-sub" :title="s.startAbs || undefined">{{ s.startAgo }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <!-- ◌ 在字体缺 U+25CC 时只剩两笔短线、读作「图标没加载」（OpsContent 同判例），
           换共享 lucide Inbox（2026-11-22 审计 P3） -->
      <MkEmptyState
        v-else-if="!ldSessLoading && !ldSessError"
        :title="ldSessEmptyTitle" :description="ldSessEmptyDesc"
      >
        <template #icon><Inbox :size="22" :stroke-width="1.7" /></template>
      </MkEmptyState>
    </section>
  </div>
</template>

<script setup lang="ts">
/**
 * 学习者详情「教学会话」页签（来源：views/admin/LearnerDetail.vue，2026-12 拆分）。
 * 视角 / 阶段筛选与空态由 useLearnerSessions 派生，本组件只渲染并抛出切换事件。
 */
import { Inbox } from 'lucide-vue-next'
import MkLoading from '@/components/mk/MkLoading.vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import {
  statusText, sessionStatusBadgeCls, sessionProgressPct, sessionProgressText,
  sessionProgressTone, sessionModeText, sessionModeBadgeCls, sessionModeTitle,
  advisoryOpsText, advisoryOpsTitle, advisoryOpsBadgeCls,
} from '@/views/admin/statusText'
import {
  LD_IDLE_LONG_MINUTES, LD_SESSION_WINDOW, ldInteractTitle, ldProgTitle,
  ldWrapupBadgeCls, ldWrapupDone, ldWrapupText, ldWrapupTitle,
  type LdSessionRow,
} from '@/composables/admin/learnerDetailShared'

defineProps<{
  ldSessLoading: boolean
  ldSessError: boolean
  ldSessionRows: LdSessionRow[]
  ldSessionMetaTitle: string
  scopeNote: { label: string; title: string }
  ldSessViews: Array<{ key: 'active' | 'discarded' | 'all'; label: string; count: number; title: string }>
  ldSessView: 'active' | 'discarded' | 'all'
  ldStageChips: Array<{ key: string; label: string; count: number }>
  ldStageFilter: string
  ldSessViewRows: LdSessionRow[]
  ldSessionRowsFiltered: LdSessionRow[]
  ldSessEmptyTitle: string
  ldSessEmptyDesc: string
}>()

const emit = defineEmits<{
  (e: 'update:view', v: 'active' | 'discarded' | 'all'): void
  (e: 'update:stageFilter', v: string): void
  (e: 'open-session', id: string): void
}>()

/** 教学会话 pane 状态徽章：已上收共享单源 statusText.sessionStatusBadgeCls（收尾批 C10）。 */
const sessPaneBadgeCls = sessionStatusBadgeCls
</script>

<style scoped>
/* 表格 pane（教学会话 / 记忆与复习）：行可点击 + 等宽列 */
.ld-pane-row { cursor: pointer; }
/* 课堂 ID 列已撤（2026-12-05 走查 P0）：142px 的等宽短 ID 把「课堂」列压到 257px、
   任务标题整列 `…`。ID 是纯排查用的机器串，改由抽屉副标题承载（可复制），
   列表只留这一行读得懂的内容。
   撤列腾出的宽度必须显式分给「课堂」——auto 布局把余量按内容摊，实测 1280 下 8 列
   刚好铺满、课堂列仍只有 248px。改 fixed + 逐列定宽（与平台「教学会话」页同一做法）：
   课堂吃掉全部余量，其余列按各自内容给够，不再互相挤压。 */
#ld-panel-sessions table { table-layout: fixed; min-width: 900px; }
#ld-panel-sessions thead th:nth-child(2) { width: 96px; }
#ld-panel-sessions thead th:nth-child(3) { width: 140px; }
#ld-panel-sessions thead th:nth-child(4) { width: 80px; }
#ld-panel-sessions thead th:nth-child(5) { width: 76px; }
/* 互动列 104 → 140：主行 `1 小时 42 分` 约 86px；副行 `13 回合 · 知识 3 点` 实测
   102px，加两侧内衬 32px 至少要 134px——132px 仍会把它截成「13 回合 · 知识…」。 */
#ld-panel-sessions thead th:nth-child(6) { width: 140px; }
#ld-panel-sessions thead th:nth-child(7) { width: 148px; }
/* 时间列 64 → 76（2026-12-05 走查）：`12 天前` 在 64px 里差一个字的宽度，
   Chromium 把「5 天」与「前」折成两行、整列被拉到两行高。 */
#ld-panel-sessions thead th:nth-child(8) { width: 76px; }
/* 主行宽度上限（--mk-cell-main-max 300/340px）是给自动布局的通用表设的保险丝；
   本表已改 fixed、课堂列拿到 295–904px，再套 300px 上限等于撤列白撤。 */
#ld-panel-sessions .mk-cell-main strong { max-width: 100%; }
/* 表头筛选工具栏（会话页签的视角/阶段、记忆页签的复习状态共用一套形态）：
   两组 chips 同排、以竖分隔线分域；默认档（有效 / 全部）把噪声挡在默认视野外。 */
.ld-filtbar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--wf-space-1) 14px; padding: 12px 16px; }
/* 表格不做全出血：末行底边此前贴死卡底（实测仅剩 1px 边框），补 12px 收尾（同卡头下节奏） */
#ld-panel-sessions .mk-table-scroll,
#ld-panel-memory .mk-table-scroll { padding-bottom: 12px; }
.ld-filtbar__grp { display: flex; flex-wrap: wrap; gap: var(--wf-space-1); }
.ld-filtbar__grp + .ld-filtbar__grp { padding-left: 14px; border-left: 1px solid var(--mk-line); }
/* 会话身份真按钮（审核 #20 键盘可达）：mk-cell-main strong 的截断对 inline-block 按钮不生效，
   故按钮自带 block + 省略号，hover 用链接蓝（同 mk-link 语义，但不吃全局下划线） */
.ld-topic-btn {
  display: block;
  max-width: 100%;
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  font-weight: 600;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}
.ld-topic-btn:hover { color: var(--mk-blue-text); }
/* 互动列：时长主值 + 副行（回合 · 知识点）——档位与平台页同阈值（<60s 秒退弱化 / ≥1500s 长时琥珀） */
.ld-ia { display: grid; gap: 1px; min-width: 0; }
.ld-ia__dur { font-size: var(--mk-fs-micro); font-weight: 600; font-variant-numeric: tabular-nums; }
.ld-ia__dur--long { color: var(--mk-amber); }
/* 进度列：任务 x/y + minibar（口径与平台页共享 statusText.sessionProgress*） */
.ld-prog { display: inline-flex; align-items: center; gap: var(--wf-space-1); }
.ld-prog__num { font-size: var(--mk-fs-micro); white-space: nowrap; }
.ld-prog__bar { width: 56px; }
/* 产物列的建议徽章：截断必须落在**内层 span**（平台页 .ts-adv-badge__txt 同法）——
   加在徽章本体上时 overflow 会先吃掉圆角内边距，长标题还会把末字竖切。 */
#ld-panel-sessions .ld-adv { margin-left: 4px; max-width: 168px; padding-inline: 10px; }
.ld-adv__txt { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* 完整总结退成纯文本（2026-12-05 教学会话列降噪）：一屏 15 行里 12 行同值，
   绿徽章连排就把常态画成了成就。字号/颜色取 .ld-sub 一档，只剩一个词在那里占位。 */
.ld-sess-out__ok { color: var(--mk-muted); font-size: var(--mk-fs-micro); white-space: nowrap; }
.ld-sub { color: var(--mk-muted); font-size: var(--mk-fs-micro); }
</style>
