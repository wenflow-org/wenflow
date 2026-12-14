<template>
      <aside class="cp-sidebar">
        <!-- Goal 阶段卡：预生成 Path（左对话 / 右提案 两列语义） -->
        <section v-if="!isRealMode && !isBlackbox && activeTab === 'goal'" class="mk-card">
          <div class="mk-card__head">
            <h4 class="mk-card__title">预生成路径 <span class="cp-aside-dot" :class="hasPath ? 'is-ok' : pathGenerationFailed ? 'is-bad' : goalConverged ? 'is-warn' : 'is-muted'"></span></h4>
            <span class="mk-card__meta">{{ hasPath ? `已生成 ${pathMilestonesView.length} 个里程碑` : goalConverged ? '目标已确认，待生成' : '未生成' }}</span>
          </div>
          <div class="cp-aside-body">
            <template v-if="hasPath">
              <div class="cp-aside-state cp-aside-state--ok">
                <strong>路径方案已生成</strong>
              </div>
            </template>
            <template v-else-if="pathGenerationInProgress">
              <div class="cp-aside-state cp-aside-state--busy">
                <span class="cp-aside-state__spin" aria-hidden="true"></span>
                <strong>正在生成路径方案…</strong>
                <p>稍后自动刷新</p>
              </div>
            </template>
            <template v-else>
              <div class="cp-aside-state" :class="goalConverged ? 'cp-aside-state--warn' : 'cp-aside-state--empty'">
                <span class="cp-aside-state__icon" aria-hidden="true">
                  <CircleDot v-if="goalConverged" :size="20" :stroke-width="1.8" />
                  <Circle v-else :size="20" :stroke-width="1.8" />
                </span>
                <strong>{{ goalConverged ? '路径尚未生成' : '目标尚未确认' }}</strong>
                <p>{{ goalConverged ? '' : '点「推进一步」或「自动推进目标」' }}</p>
              </div>
            </template>
          </div>
        </section>

        <!-- Path 阶段卡：Path 评审（左方案 / 右评审 两列语义） -->
        <section v-if="!isRealMode && !isBlackbox && activeTab === 'path'" class="mk-card">
          <div class="mk-card__head">
            <h4 class="mk-card__title">路径评审 <span class="cp-aside-dot" :class="pathReviewStatus ? 'is-ok' : 'is-muted'"></span></h4>
          </div>
          <div class="cp-aside-body">
            <!-- 已接受后动作行整行撤下（2026-10-31 五轮评审 P6）：此前「评审/接受」按钮与
                 已接受徽章同屏复读 4 遍；决策未落定时才渲染操作 -->
            <div v-if="pathReviewDecision !== 'accept'" class="cp-review-panel__actions">
              <button type="button" class="cp-btn cp-btn--sm" :disabled="reviewPathDisabled" :title="reviewPathTitle" @click="act('reviewPath')">评审</button>
              <button v-if="acceptPathVisible" type="button" class="cp-btn cp-btn--primary cp-btn--sm" :disabled="acceptPathDisabled" :title="acceptPathTitle" @click="act('acceptPath')">接受</button>
              <button v-if="replanPathVisible" type="button" class="cp-btn cp-btn--primary cp-btn--sm" :disabled="replanPathDisabled" :title="replanPathTitle" @click="act('replanPath')">按意见重规划</button>
            </div>
            <div v-if="pathReviewStatus" class="cp-review">
              <div class="cp-review__badges">
                <span class="cp-review__badge" :data-decision="pathReviewDecision">{{ pathReviewDecisionLabel }}</span>
                <span class="cp-review__meta">{{ pathReviewStatusLabel }}<template v-if="pathReviewTime"> · {{ pathReviewTime }}</template></span>
              </div>
              <p v-if="pathReviewReaction" class="cp-review__reaction">{{ pathReviewReaction }}</p>
              <p v-if="pathReviewConcern" class="cp-review__concern">最大顾虑：{{ pathReviewConcern }}</p>
              <ul v-if="pathReviewChanges.length" class="cp-review__changes"><li v-for="(c, i) in pathReviewChanges" :key="i">{{ c }}</li></ul>
              <p v-if="pathReviewReplan" class="cp-review__replan">{{ pathReviewReplan }}</p>
            </div>
            <p v-else class="cp-none">尚未评审。</p>
          </div>
        </section>

        <!-- Learn 阶段卡：运行状态（左课堂 / 右监控 两列语义） -->
        <section v-if="!isRealMode && !isBlackbox && activeTab === 'learning'" class="mk-card">
          <div class="mk-card__head">
            <h4 class="mk-card__title">运行状态 <span class="cp-aside-dot" :class="`is-${autopilotHealth}`"></span></h4>
            <span class="mk-card__meta">{{ sessionStatusLabel }}</span>
          </div>
          <div class="cp-aside-body">
            <!-- 内芯抽共享（审核 #73）：与侧栏折叠运维面板同一份 RunStatusPanel -->
            <RunStatusPanel
              v-model:friction-budget="frictionBudget"
              v-model:sim-model="simModel"
              :autopilot-result-text="autopilotResultText"
              :autopilot-running="autopilotRunning"
              :autopilot-status="autopilotStatus"
              :driver="autopilotDriver"
              :stage-done="stageDone"
              :stage-active="stageActive"
              :stage-mini-status="stageMiniStatus"
              :stage-label="stageLabel"
              :is-blackbox="isBlackbox"
              :show-path-readiness="showPathReadiness"
              :path-readiness-tone="pathReadinessTone"
              :path-readiness-text="pathReadinessText"
              :available-models="availableModels"
              :friction-saving="frictionSaving"
              :sim-model-saving="simModelSaving"
              v-model:experiment-arm="experimentArm"
              v-model:extension-probe="extensionProbe"
              v-model:advisory-response="advisoryResponse"
              :flags-saving="simFlagsSaving"
              @save-friction="saveFriction"
              @save-model="saveModel"
              @save-flags="saveSimFlags"
            />
          </div>
        </section>

        <!-- 总结阶段卡：总结状态（CP3：原「总结统计」正文复读左卡「N/M 课已完成 · 终局总结已生成」，
             改为行动/状态指向——计数与生成状态由左「学习总结」卡单源承载） -->
        <section v-if="!isRealMode && !isBlackbox && activeTab === 'wrapup'" class="mk-card">
          <div class="mk-card__head">
            <h4 class="mk-card__title">总结状态 <span class="cp-aside-dot" :class="hasWrapup ? 'is-ok' : 'is-muted'"></span></h4>
          </div>
          <div class="cp-aside-body">
            <div class="cp-aside-state" :class="hasWrapup ? 'cp-aside-state--ok' : 'cp-aside-state--empty'">
              <span class="cp-aside-state__icon" aria-hidden="true">
                <Check v-if="hasWrapup" :size="20" :stroke-width="2.2" />
                <Circle v-else :size="20" :stroke-width="1.8" />
              </span>
              <strong>{{ hasWrapup ? '总结已就绪' : '尚未生成总结' }}</strong>
              <p v-if="hasWrapup">{{ WRAPUP_READY_NOTE }}</p>
              <p v-else-if="lessonTree.length">{{ WRAPUP_FINAL_NOTE }}</p>
              <p v-else>{{ WRAPUP_NOT_STARTED_NOTE }}</p>
            </div>
          </div>
        </section>

        <!-- 运行状态（非 Learn tab 时保留为折叠运维面板） -->
        <div v-if="!isRealMode && activeTab !== 'learning'" class="cp-sidebar__section">
          <button type="button" class="cp-sidebar__toggle" :class="{ 'is-open': runOpen }" @click="runOpen = !runOpen">
            <span class="cp-sidebar__toggle-icon">{{ runOpen ? '▾' : '▸' }}</span>
            <span>运行状态</span>
            <span v-if="!isTerminal" class="cp-sidebar__toggle-hint">{{ sessionStatusLabel }}</span>
          </button>
          <div v-if="runOpen" class="cp-sidebar__body">
            <!-- 同一份内芯（审核 #73 去重）；阶段行恒渲染——本宿主外层已排除 real 模式，
                 原第二处 stages 上的 v-if="!isRealMode" 是恒真冗余，随抽取删除 -->
            <RunStatusPanel
              v-model:friction-budget="frictionBudget"
              v-model:sim-model="simModel"
              :autopilot-result-text="autopilotResultText"
              :autopilot-running="autopilotRunning"
              :autopilot-status="autopilotStatus"
              :driver="autopilotDriver"
              :stage-done="stageDone"
              :stage-active="stageActive"
              :stage-mini-status="stageMiniStatus"
              :stage-label="stageLabel"
              :is-blackbox="isBlackbox"
              :show-path-readiness="showPathReadiness"
              :path-readiness-tone="pathReadinessTone"
              :path-readiness-text="pathReadinessText"
              :available-models="availableModels"
              :friction-saving="frictionSaving"
              :sim-model-saving="simModelSaving"
              v-model:experiment-arm="experimentArm"
              v-model:extension-probe="extensionProbe"
              v-model:advisory-response="advisoryResponse"
              :flags-saving="simFlagsSaving"
              @save-friction="saveFriction"
              @save-model="saveModel"
              @save-flags="saveSimFlags"
            />
          </div>
        </div>

      </aside>
</template>

<script setup lang="ts">
/**
 * 右列阶段卡（从 SessionCockpit.vue 拆出，职责边界）：
 * 按当前页签渲染「预生成路径 / 路径评审 / 运行状态 / 总结状态」四张卡，以及非 Learn 页签的
 * 折叠运维面板；仿真配置与自动驾驶读写经 v-model / 事件回传工作区（RunStatusPanel 共用内芯）。
 */
import { Check, Circle, CircleDot } from 'lucide-vue-next'
import RunStatusPanel from './RunStatusPanel.vue'
import type { PathMilestoneView } from '@/views/admin/cockpitPathViews'
import type { buildLessonTree } from '@/views/admin/cockpitLessons'
import type { StageKey } from '@/views/admin/cockpitStages'
import type { autopilotDriverLine } from '@/views/admin/cockpitAutopilot'

const WRAPUP_READY_NOTE = ''
const WRAPUP_FINAL_NOTE = '全部课程完成后，可在控制台生成终局总结（学习目标、评估、知识掌握）。'
const WRAPUP_NOT_STARTED_NOTE = '尚未开始学习。'

defineProps<{
  activeTab: StageKey
  isRealMode: boolean
  isBlackbox: boolean
  hasPath: boolean
  pathGenerationFailed: boolean
  pathGenerationInProgress: boolean
  goalConverged: boolean
  pathMilestonesView: PathMilestoneView[]
  pathReviewStatus: string
  pathReviewDecision: string
  pathReviewDecisionLabel: string
  pathReviewStatusLabel: string
  pathReviewTime: string
  pathReviewReaction: string
  pathReviewConcern: string
  pathReviewChanges: string[]
  pathReviewReplan: string
  reviewPathDisabled: boolean
  reviewPathTitle: string
  acceptPathVisible: boolean
  acceptPathDisabled: boolean
  acceptPathTitle: string
  replanPathVisible: boolean
  replanPathDisabled: boolean
  replanPathTitle: string
  autopilotHealth: string
  sessionStatusLabel: string
  autopilotResultText: string
  autopilotRunning: boolean
  autopilotStatus: string | undefined
  autopilotDriver: ReturnType<typeof autopilotDriverLine>
  stageDone: (st: StageKey) => boolean
  stageActive: (st: StageKey) => boolean
  stageMiniStatus: (st: StageKey) => string
  stageLabel: (st: string) => string
  isTerminal: boolean
  showPathReadiness: boolean
  pathReadinessTone: string
  pathReadinessText: string
  availableModels: string[]
  frictionSaving: boolean
  simModelSaving: boolean
  simFlagsSaving: boolean
  hasWrapup: boolean
  lessonTree: ReturnType<typeof buildLessonTree>
  act: (kind: string) => void
  saveFriction: () => void
  saveModel: () => void
  saveSimFlags: () => void
}>()

/* 折叠态仍只有一份（工作区的 reactive.runOpen），用 model 双向绑定而不是改写 prop */
const runOpen = defineModel<boolean>('runOpen', { required: true })
const frictionBudget = defineModel<'none' | 'low' | 'normal' | 'high' | 'stress_test'>('frictionBudget', { required: true })
const simModel = defineModel<string>('simModel', { required: true })
const experimentArm = defineModel<'' | 'A' | 'B'>('experimentArm', { required: true })
const extensionProbe = defineModel<boolean>('extensionProbe', { required: true })
const advisoryResponse = defineModel<'' | 'keep' | 'later' | 'preview'>('advisoryResponse', { required: true })

</script>

<style scoped>
/* ===== 右列阶段卡（goal→预生成 Path / path→评审 / learning→运行 / wrapup→统计） ===== */
.cp-aside-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--mk-faint); flex-shrink: 0; }
.cp-aside-dot.is-ok { background: var(--mk-green); }
.cp-aside-dot.is-warn { background: var(--mk-amber); }
.cp-aside-dot.is-bad { background: var(--mk-red); }
.cp-aside-dot.is-muted { background: var(--mk-faint); }
.cp-aside-body { padding: 12px 14px; }

/* 阶段卡内的状态块（空态/就绪/进行中） */
.cp-aside-state {
  display: grid;
  gap: 7px;
  justify-items: start;
}
.cp-aside-state__icon {
  display: inline-flex;
  color: var(--mk-faint);
}
.cp-aside-state strong { font-size: var(--mk-fs-body); font-weight: 800; }
.cp-aside-state p { margin: 0; font-size: var(--mk-fs-micro); line-height: 1.6; color: var(--mk-muted); }
.cp-aside-state--ok strong { color: var(--mk-green); }
.cp-aside-state--ok .cp-aside-state__icon { color: var(--mk-green); }
.cp-aside-state--warn strong { color: var(--mk-amber); }
.cp-aside-state--warn .cp-aside-state__icon { color: var(--mk-amber); }
.cp-aside-state--empty strong { color: var(--mk-ink); }
.cp-aside-state--busy strong { color: var(--mk-blue-text); }
.cp-aside-state__spin {
  width: 14px;
  height: 14px;
  border: 2px solid var(--mk-line);
  border-top-color: var(--mk-blue);
  border-radius: 50%;
  animation: cp-spin 0.8s linear infinite;
}
@keyframes cp-spin { to { transform: rotate(360deg); } }

/* ===== Sidebar ===== */
.cp-sidebar {
  display: grid;
  gap: var(--wf-space-2);
  align-content: start;
  position: sticky;
  top: 84px;
  /* sticky 侧栏在 .ac 的 zoom 子树里：100vh 会被放大，4K 下高于视口 */
  max-height: calc((100vh - 100px) / var(--admin-zoom, 1));
  overflow-y: auto;
}
.cp-sidebar__section {
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-xl);
  background: var(--mk-surface);
  overflow: hidden;
}
.cp-sidebar__toggle {
  display: flex;
  align-items: center;
  gap: var(--wf-space-1);
  width: 100%;
  padding: 10px 14px;
  border: none;
  background: transparent;
  font: inherit;
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-ink);
  cursor: pointer;
  transition: background 0.1s ease;
  text-align: left;
}
.cp-sidebar__toggle:hover { background: rgba(0,0,0,0.02); }
.cp-sidebar__toggle.is-open { border-bottom: 1px solid var(--mk-line); }
.cp-sidebar__toggle-icon { font-size: var(--mk-fs-micro); color: var(--mk-faint); width: 14px; flex-shrink: 0; }
.cp-sidebar__toggle-hint { font-size: var(--mk-fs-micro); color: var(--mk-faint); font-weight: 400; margin-left: auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 140px; }
.cp-sidebar__body { padding: 10px 14px 14px; display: grid; gap: var(--wf-space-2); }

/* ----- Review in sidebar ----- */
.cp-review-panel__actions { display: flex; flex-wrap: wrap; gap: 5px; }

/* Review（2026-12-09 框套框审计）：原先正文整体铺 --mk-surface-2 灰底，
   是「白卡内大面积灰底铺块」。改为无底色、只留上下细线分段。 */
.cp-review { display: grid; gap: var(--wf-space-2); padding: 8px 0; border-top: 1px solid var(--mk-line); }
.cp-review__badges { display: flex; align-items: baseline; gap: var(--wf-space-2); flex-wrap: wrap; }
.cp-review__badge { padding: 2px 9px; border-radius: var(--mk-radius-xs); font-size: var(--mk-fs-micro); font-weight: 800; background: var(--mk-surface-2); color: var(--mk-muted); }
.cp-review__badge[data-decision='accept'] { background: var(--mk-green-bg); color: var(--mk-green); }
.cp-review__badge[data-decision='modify'] { background: var(--mk-amber-bg); color: var(--mk-amber); }
.cp-review__badge[data-decision='reject'] { background: var(--mk-red-bg); color: var(--mk-red); }
.cp-review__meta { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.cp-review__reaction { margin: 0; font-size: var(--mk-fs-micro); line-height: 1.6; white-space: pre-wrap; }
.cp-review__concern { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-amber-fill); }
.cp-review__changes { margin: 0; padding-left: 18px; display: grid; gap: 3px; font-size: var(--mk-fs-micro); color: var(--mk-muted); }
.cp-review__replan { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-blue-text); }

.cp-btn {
  padding: 7px 14px;
  border-radius: var(--mk-radius-sm);
  border: 1px solid var(--mk-line);
  background: var(--mk-surface);
  color: var(--mk-ink);
  font: inherit;
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  cursor: pointer;
  transition: all 0.12s ease;
}
.cp-btn--sm { padding: 5px 10px; font-size: var(--mk-fs-micro); border-radius: var(--mk-radius-sm); }
.cp-btn:hover:not(:disabled) { border-color: rgba(47, 106, 224, 0.4); color: var(--mk-blue-text); }
.cp-btn:disabled { opacity: 0.45; cursor: not-allowed; }
/* 禁用主钮灰化（2026-10-31 四轮评审 R2）：半透明蓝仍读作「可点的主操作」，
   与 mk-btn 的禁用语义对齐——教学已在进行中时「启动教学」不再像引导态 */
.cp-btn--primary:disabled { background: var(--mk-surface-3); border-color: var(--mk-line); color: var(--mk-faint); opacity: 1; }
.cp-btn--primary { background: var(--mk-blue); border-color: var(--mk-blue); color: var(--mk-on-fill); }
.cp-btn--primary:hover:not(:disabled) { color: var(--mk-on-fill); opacity: 0.9; }
/* 危险动作按钮改用 mk 原语 .mk-btn--danger（hero 动作区）；原 .cp-danger-btn 已删 */

.cp-none { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-faint); }
/* 跨切面规则（原在主文件共享区 / 响应式 / 暗色 / fill 壳；随组件搬迁保持同序） */
@media (max-width: 1100px) {
  .cp-sidebar { position: static; max-height: none; }
  .cp.mk-page--fill .cp-sidebar { position: static; max-height: none; }
}
@media (min-width: 2000px) {
  .cp-btn { font-size: var(--mk-fs-body); padding: 9px 16px; }
  .cp-btn--sm { font-size: var(--mk-fs-micro); padding: 6px 12px; }
  .cp-none { font-size: var(--mk-fs-body); }
  .cp-sidebar__toggle { font-size: var(--mk-fs-body); }
}
@media (min-width: 2800px) {
  .cp-btn { font-size: var(--mk-fs-body); padding: 11px 20px; }
  .cp-btn--sm { font-size: var(--mk-fs-micro); padding: 7px 14px; }
  .cp-none { font-size: var(--mk-fs-body); }
  .cp-sidebar__toggle { font-size: var(--mk-fs-body); }
}
html[data-theme='dark'] {
  .cp-sidebar__toggle:hover { background: #252627; }
  .cp-review { background: #19191a; }
  .cp-review__badge { background: var(--mk-close-bg); }
}
.cp.mk-page--fill .cp-sidebar { position: sticky; top: 84px; }

</style>
