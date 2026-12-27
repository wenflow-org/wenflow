<!--
  目标确认方案面板（C 端确认弹窗 / 管理台只读预览共用）。

  2026-12-05 从 V2GoalConversation 的内联弹窗抽出：后台右栏此前手写了一套精简字段，
  用户确认页改了结构后台就漂移。组件只认 goalProposal.ts 归一化后的 GoalProposal，
  管理台以 embedded + readonly 挂载，保留同一套标题 / 预计产出 / 路径大纲 / 快速自测结构。
-->
<template>
  <section v-if="proposal" class="proposal" :class="{ 'proposal--embedded': embedded }" aria-label="目标确认方案">
    <div v-if="!embedded || showHead" class="proposal__head">
      <div class="proposal__head-text">
        <span class="proposal__eyebrow">{{ eyebrowText }}</span>
        <h2 class="proposal__title">{{ title }}</h2>
      </div>
      <button
        v-if="!readonly && closable"
        type="button"
        class="proposal__x"
        aria-label="关闭方案确认"
        @click="$emit('close')"
      >×</button>
    </div>

    <div class="proposal__body">
      <div class="proposal__rows">
        <div v-if="proposal.outcome" class="proposal__row">
          <span>预计产出</span>
          <p>{{ proposal.outcome }}</p>
        </div>
      </div>

      <div v-if="proposal.stages.length" class="proposal__stages">
        <span class="proposal__stages-label">路径大纲 · {{ proposal.stageCount }} 个方向</span>
        <ol>
          <li v-for="(s, i) in proposal.stages" :key="i" class="pstep">
            <i>{{ i + 1 }}</i>
            <!-- 左侧序号徽标 <i> 已标明阶段位次，模型未写冒号/分隔前缀时直接以正文呈现，
                 不再拼接冗余的「阶段 N：」（避免出现「3 阶段 3：拆解三阶段…」这类叠词）。 -->
            <div>
              <strong v-if="stageHead(s)">{{ stageHead(s) }}</strong>
              <span :class="{ 'pstep__plain': !stageHead(s) }">{{ stageTail(s) }}</span>
            </div>
          </li>
        </ol>
      </div>

      <div v-if="error && !readonly && !readonlyReview" class="errorbar">
        {{ error }}<button type="button" class="errorbar__retry" @click="$emit('retry')">重试</button>
      </div>

      <div v-if="materialCount" class="proposal__note">
        <span>已挂载 {{ materialCount }} 份资料，将参与本次路径生成。</span>
      </div>
    </div>

    <div v-if="!readonly" class="proposal__foot">
      <template v-if="readonlyReview">
        <button type="button" class="btn-primary" @click="$emit('close')">返回</button>
      </template>
      <template v-else>
        <button type="button" class="btn-ghost" :disabled="confirming" @click="$emit('supplement')">继续微调方向</button>
        <button
          type="button"
          class="btn-primary btn-primary--lg"
          :disabled="confirming"
          :aria-busy="confirming"
          @click="$emit('confirm')"
        >{{ confirming ? '正在创建路径…' : '确认，生成我的路径' }}</button>
      </template>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { stageHead, stageTail, type GoalProposal } from './goalProposal'

const props = withDefaults(defineProps<{
  proposal: GoalProposal | null
  /** 管理台只读：隐藏关闭 / 确认 / 补充 / 错误交互 */
  readonly?: boolean
  /** 管理台嵌入右栏：去掉弹窗外框与最大宽度，head 可省略 */
  embedded?: boolean
  /** 嵌入时是否保留 C 端的 eyebrow + 标题；后台有独立状态头时可关掉 */
  showHead?: boolean
  /** C 端只读回看：foot 只留「返回」 */
  readonlyReview?: boolean
  eyebrow?: string
  title?: string
  closable?: boolean
  materialCount?: number
  error?: string
  /** 确认提交中：主按钮原位变「正在创建路径…」，不再卸载弹窗 */
  confirming?: boolean
}>(), {
  readonly: false,
  embedded: false,
  showHead: true,
  readonlyReview: false,
  eyebrow: '',
  title: '为你整理的学习方向',
  closable: true,
  materialCount: 0,
  error: '',
  confirming: false,
})

defineEmits<{
  close: []
  confirm: []
  supplement: []
  retry: []
}>()

const eyebrowText = computed(() => props.eyebrow || (props.readonly || props.readonlyReview ? '路径预览 · 已确认' : '路径预览 · 请确认'))
</script>

<style scoped>
/* 颜色统一走全局 --mk-* token（C 端 :root 别名与后台同源），两套主题自动翻转。 */
.proposal {
  width: min(620px, 100%);
  max-height: 100%;
  overflow: hidden;
  background: var(--mk-surface);
  border: 1px solid color-mix(in srgb, var(--mk-blue) 22%, transparent);
  border-radius: var(--wf-radius-xl);
  box-shadow: var(--wf-shadow-overlay);
  display: flex;
  flex-direction: column;
  animation: v2-modal-in var(--wf-duration-normal) var(--wf-ease-out);
}
.proposal--embedded {
  width: 100%;
  max-height: none;
  overflow: visible;
  border: 0;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  animation: none;
}
.proposal__head {
  flex: none;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--wf-space-3);
  padding: 24px 28px 0;
}
.proposal--embedded .proposal__head { padding: 0 0 10px; }
.proposal__head-text { display: grid; gap: 6px; min-width: 0; }
.proposal__x {
  flex: none;
  width: 36px;
  height: 36px;
  border: 0;
  border-radius: var(--wf-radius-md);
  background: color-mix(in srgb, var(--mk-ink) 8%, var(--mk-surface));
  color: var(--mk-muted);
  font: inherit;
  font-size: calc(17px * var(--mk-fs-scale));
  line-height: 1;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease, transform var(--wf-duration-fast) var(--wf-ease-out);
}
.proposal__x:hover { color: var(--mk-ink); background: color-mix(in srgb, var(--mk-ink) 12%, var(--mk-surface)); }
.proposal__x:active:not(:disabled) { transform: scale(0.98); }
.proposal__body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 18px 28px 4px;
  display: grid;
  gap: var(--wf-space-4);
  align-content: start;
}
.proposal--embedded .proposal__body { padding: 0; gap: 14px; overflow: visible; }
.proposal__foot {
  flex: none;
  position: sticky;
  bottom: 0;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  padding: 14px 28px 20px;
  background: var(--mk-surface);
  border-top: 1px solid var(--mk-line);
}
/* C 端确认双钮收形（自 V2GoalConversation 随面板迁入）：40px 定高 + 8px 同心圆角，
   退路 : 终局 = 1 : 2。scoped 属性让本规则压过全局 `.v2-page .btn-*`。 */
.proposal__foot .btn-ghost,
.proposal__foot .btn-primary {
  flex: 1 1 0;
  min-height: 40px;
  padding: 0 12px;
  justify-content: center;
  border-radius: var(--wf-radius-md);
  font-size: calc(14px * var(--mk-fs-scale));
}
.proposal__foot .btn-primary { flex: 2 1 0; }
.proposal__eyebrow {
  display: block;
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 800;
  letter-spacing: 0.07em;
  color: var(--mk-accent-deep);
}
.proposal__title { margin: 0; font-size: calc(18px * var(--mk-fs-scale)); letter-spacing: -0.01em; color: var(--mk-ink); }
.proposal__rows { display: grid; gap: 10px; width: 100%; }
.proposal__row {
  display: grid;
  gap: var(--wf-space-1);
  padding: 12px 14px;
  border-radius: var(--wf-radius-lg);
  background: color-mix(in srgb, var(--mk-surface) 92%, var(--mk-ink));
  text-align: left;
}
.proposal__row span { font-size: calc(12px * var(--mk-fs-scale)); color: var(--mk-faint); }
.proposal__row p { margin: 0; font-size: calc(13.5px * var(--mk-fs-scale)); line-height: 1.6; color: var(--mk-ink); }
.proposal__stages { display: grid; gap: 10px; width: 100%; text-align: left; }
.proposal__stages-label { font-size: calc(12px * var(--mk-fs-scale)); font-weight: 800; color: var(--mk-muted); }
.proposal__stages ol { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--wf-space-2); }
.pstep {
  display: grid;
  grid-template-columns: 24px 1fr;
  gap: 10px;
  align-items: start;
  padding: 11px 13px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-lg);
  background: var(--mk-surface);
}
.proposal--embedded .pstep { padding: 9px 10px; }
.pstep i {
  width: 24px;
  height: 24px;
  border-radius: var(--wf-radius-md);
  background: color-mix(in srgb, var(--mk-blue) 10%, transparent);
  color: var(--mk-accent-deep);
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 800;
  font-style: normal;
  display: grid;
  place-items: center;
}
.pstep > div { font-size: calc(13.5px * var(--mk-fs-scale)); line-height: 1.5; color: color-mix(in srgb, var(--mk-ink) 84%, transparent); }
.pstep strong { font-weight: 700; color: var(--mk-ink); }
.pstep__plain { font-weight: 500; color: var(--mk-ink); }
.proposal__note { margin: 0; font-size: calc(12.5px * var(--mk-fs-scale)); color: var(--mk-muted); }
.errorbar {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  padding: 10px 12px;
  border: 1px solid var(--mk-red-bg);
  border-radius: var(--wf-radius-sm);
  background: var(--mk-red-bg);
  color: var(--mk-red);
  font-size: calc(12.5px * var(--mk-fs-scale));
}
.errorbar__retry {
  flex: 0 0 auto;
  white-space: nowrap;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  font-weight: 700;
  text-decoration: underline;
  cursor: pointer;
}

/* 窄屏动作区：两个按钮并排时「继续微调方向」被挤成「继续微调方 / 向」
   （2026-12-11 C 端移动走查）。改成上下两行、主操作在上，两个都满宽 44 高。 */
@media (max-width: 640px) {
  .proposal__foot {
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
  }
  .proposal__foot .btn-primary { order: -1; }
  .proposal__foot .btn-ghost,
  .proposal__foot .btn-primary {
    flex: none;
    width: 100%;
    min-height: 44px;
    white-space: nowrap;
  }
  .proposal__x { width: 44px; height: 44px; }
}
</style>
