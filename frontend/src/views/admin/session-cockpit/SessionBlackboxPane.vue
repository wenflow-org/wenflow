<template>
        <section
          v-if="isBlackbox"
          aria-label="黑盒运行"
          class="mk-card cp-bbstate"
          :class="`cp-bbstate--${blackboxRunTone}`"
        >
          <div class="mk-card__head">
            <h3 class="mk-card__title">黑盒运行</h3>
            <span v-if="!isTerminal" class="mk-card__meta">{{ blackboxRunStageText }}</span>
          </div>
          <div class="cp-bbstate__body">
            <p v-if="blackboxFailureText" class="cp-bbstate__alert" role="alert">
              <span class="mk-badge mk-badge--bad">已中断</span>
              <span class="cp-bbstate__alert-text">{{ blackboxFailureText }}</span>
            </p>
            <div v-if="!isTerminal" class="cp-bbstate__row">
              <span class="cp-bbstate__label">当前步骤</span>
              <span class="cp-bbstate__value">{{ blackboxStepText }}</span>
            </div>
            <div class="cp-bbstate__row">
              <span class="cp-bbstate__label">已运行</span>
              <span class="cp-bbstate__value mono">{{ blackboxElapsedText }}</span>
            </div>
            <div class="cp-bbstate__row">
              <span class="cp-bbstate__label">{{ isTerminal ? '结束于' : blackboxRunPhase === 'paused' ? '最后活动' : '心跳' }}</span>
              <span class="cp-bbstate__value">{{ isTerminal ? blackboxEndedText : blackboxHeartbeatText }}</span>
            </div>
            <!-- 终态摘要（2026-12-10 终态分叉）：结束后只剩「跑出了什么」这个问题，
                 心跳/当前步骤都是运行中的语言。这里给一句阶段结论 + 两条内容计数。 -->
            <div v-if="isTerminal" class="cp-bbstate__summary">
              <p class="cp-bbstate__outcome">{{ blackboxOutcomeText }}</p>
              <p class="cp-bbstate__facts">
                <span>{{ goalRoundText || '目标对话暂无记录' }}</span>
                <!-- 计数读的是 blackbox.publicTrace，不是抽屉里的日志条数（两者实测 1 vs 2）：
                     标签必须写「公开轨迹」，否则与「课堂记录 2 条」当场打架。 -->
                <span>公开轨迹 {{ blackboxTraceCount }} 条</span>
              </p>
            </div>
            <p v-if="blackboxStalled" class="cp-bbstate__stalled" role="status">
              长时间无响应，可能队列阻塞或上游模型超时。
              <button type="button" class="mk-link" @click="goExecLogs">查看执行日志 →</button>
            </p>
            <p v-else-if="blackboxIdleHint" class="cp-bbstate__idle">{{ blackboxIdleHint }}</p>
            <div class="cp-bbstate__actions">
              <button
                type="button"
                class="mk-btn"
                title="本页抽屉：逐轮课堂事件 + 白板快照 + 路径/证据事件"
                @click="openLogsDrawer('logs')"
              >课堂记录</button>
              <button
                type="button"
                class="mk-btn"
                title="离开本页：跳到执行日志页并按这条会话筛选（模型调用、错误、耗时）"
                @click="goExecLogs"
              >执行日志</button>
            </div>
          </div>
        </section>
</template>

<script setup lang="ts">
/**
 * 黑盒运行态卡（从 SessionCockpit.vue 拆出，职责边界）：
 * 「在不在跑 / 跑到哪 / 卡没卡」四行读数 + 终态摘要，以及课堂记录 / 执行日志两个只读出口。
 * 2026-12-18 生命周期统一：开始/暂停/继续只由顶部控制台（blackboxRunPhase 相位机）承载，
 * 侧栏卡不再重复长一颗生命周期按钮；纯展示 + 只读出口，不持有会话状态。
 */
defineProps<{
  isBlackbox: boolean
  blackboxRunTone: string
  isTerminal: boolean
  blackboxRunStageText: string
  blackboxRunPhase: string
  blackboxFailureText: string
  blackboxStepText: string
  blackboxElapsedText: string
  blackboxHeartbeatText: string
  blackboxEndedText: string
  blackboxOutcomeText: string
  goalRoundText: string
  blackboxTraceCount: number
  blackboxStalled: boolean
  blackboxIdleHint: string
  openLogsDrawer: (tab?: 'logs' | 'trace') => void
  goExecLogs: () => void
}>()
</script>

<style scoped>
/* 黑盒运行态卡：2026-12-18 用户走查后从左侧主区归位右栏——状态/控制台信息属于右列；
   左栏恢复真实阶段内容。四行读数仍回答「在不在跑 / 跑到哪 / 卡没卡」。 */
.cp-bbstate { border-left: 3px solid var(--mk-line); }
.cp-bbstate--ok { border-left-color: var(--mk-green, #2f9e63); }
.cp-bbstate--warn { border-left-color: var(--mk-amber, #b87612); }
.cp-bbstate--bad { border-left-color: var(--mk-red, #cf3b3b); }
.cp-bbstate__body { display: grid; gap: var(--wf-space-2); padding: 14px 16px 16px; }
.cp-bbstate__alert {
  display: flex;
  align-items: flex-start;
  gap: var(--wf-space-2);
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--wf-radius-sm);
  background: var(--mk-red-bg, rgba(207, 59, 59, .08));
  font-size: var(--mk-fs-micro);
  line-height: 1.55;
  color: var(--mk-ink);
}
.cp-bbstate__alert-text { min-width: 0; overflow-wrap: anywhere; }
.cp-bbstate__row { display: grid; grid-template-columns: 76px minmax(0, 1fr); gap: var(--wf-space-2); font-size: var(--mk-fs-micro); line-height: 1.6; }
.cp-bbstate__label { color: var(--mk-faint); }
.cp-bbstate__value { color: var(--mk-ink); }
.cp-bbstate__stalled { margin: 0; font-size: var(--mk-fs-micro); line-height: 1.6; color: var(--mk-amber, #b87612); }
.cp-bbstate__idle { margin: 0; font-size: var(--mk-fs-micro); line-height: 1.6; color: var(--mk-muted); }
/* 终态摘要：一行阶段结论 + 两条内容计数，替代运行中的「当前步骤/心跳」 */
.cp-bbstate__summary {
  display: grid;
  gap: var(--wf-space-1);
  padding-top: var(--wf-space-3);
  border-top: 1px solid var(--mk-line);
}
.cp-bbstate__outcome { margin: 0; font-size: var(--mk-fs-micro); line-height: 1.6; color: var(--mk-ink); }
.cp-bbstate__facts {
  margin: 0;
  display: flex;
  flex-wrap: wrap;
  gap: var(--wf-space-3);
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
}
.cp-bbstate__actions { display: flex; flex-wrap: wrap; gap: var(--wf-space-2); margin-top: 2px; }
</style>
