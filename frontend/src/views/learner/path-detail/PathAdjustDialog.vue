<template>
  <Teleport to="body">
    <!-- v2-portal：同上，「调整这条路径」弹层的按钮/焦点环靠它命中
         v2.css 里 :is(.v2-page, .v2-portal) 那组全局控件档。 -->
    <div v-if="adjustDialogOpen" class="adjust-dialog-mask v2-portal detail-portal" @click.self="emit('close')">
    <!-- role/aria-modal + 打开移焦：含破坏性 rebuild，读屏与键盘用户要能感知弹窗边界并从弹窗内开始 Tab -->
    <div ref="dialogEl" class="adjust-dialog card" role="dialog" aria-modal="true" aria-labelledby="adjustDialogTitle" tabindex="-1">
      <div class="adjust-dialog__head">
        <div>
          <h3 id="adjustDialogTitle" class="adjust-dialog__title">调整这条路径</h3>
          <p v-if="!adjustMode" class="adjust-dialog__desc">选择调整方式</p>
        </div>
        <button type="button" class="adjust-dialog__close" aria-label="关闭" @click="emit('close')">
          <svg viewBox="0 0 24 24" width="14" height="14"><path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" d="M6 6l12 12M18 6L6 18"/></svg>
        </button>
      </div>

      <!-- 挡路课堂清场视图：有未结束课堂时先处理，处理完自动重试原调整 -->
      <div v-if="blockingSessions.length" class="clear-sessions">
        <div class="clear-sessions__head">
          <span class="clear-sessions__tag">还需要一步</span>
          <p>请先结束以下未完成课堂，完成后将自动继续调整。</p>
        </div>
        <ul class="clear-sessions__list">
          <li v-for="(s, si) in blockingSessions" :key="s.sessionId || si" class="clear-sessions__item">
            <div class="clear-sessions__item-main">
              <strong>{{ s.taskTitle || s.topic || '未命名任务' }}</strong>
              <span class="uc-badge" :class="s.status === 'paused' ? 'uc-badge--muted' : 'uc-badge--warn'">{{ sessionStatusLabel(s.status) }}</span>
            </div>
            <button
              type="button"
              class="btn-primary btn-primary--sm"
              :disabled="clearingSessions || retryingAfterClear"
              @click="emit('clear-session', s)"
            >
              <span v-if="clearingSessions" class="spinner spinner--sm"></span>
              {{ retryingAfterClear ? '正在继续调整…' : '结束并继续调整' }}
            </button>
          </li>
        </ul>
        <div class="adjust-dialog__actions">
          <button type="button" class="btn-ghost" :disabled="clearingSessions || retryingAfterClear" @click="emit('dismiss-blocking'); emit('update:adjustMode', null)">
            返回修改
          </button>
          <button
            v-if="blockingSessions.length > 1"
            type="button"
            class="btn-primary"
            :disabled="clearingSessions || retryingAfterClear"
            @click="emit('clear-all-sessions')"
          >
            <span v-if="clearingSessions" class="spinner spinner--sm"></span>
            {{ retryingAfterClear ? '正在继续调整…' : `全部结束（${blockingSessions.length}）并继续` }}
          </button>
        </div>
        <p class="clear-sessions__hint">结束的未完成课堂不计入进度，对话记录保留在学习历史。</p>
      </div>

      <!-- 场景选择：按 adjustmentPolicy.allowedModes 门控（禁用 + 原因），推荐场景带引导标记 -->
      <div v-else-if="!adjustMode" class="adjust-modes">
        <button
          type="button"
          class="adjust-mode"
          :class="{ 'adjust-mode--warn': hasLearningProgress }"
          :disabled="!adjustEntryAllowed('rebuild')"
          :title="adjustEntryBlockReason('rebuild') || undefined"
          @click="emit('select-mode', 'rebuild')"
        >
          <span class="adjust-mode__icon" aria-hidden="true">↺</span>
          <span class="adjust-mode__body">
            <strong>整条路径重新规划<span v-if="isRecommendedEntry('rebuild')" class="adjust-mode__rec">推荐</span></strong>
            <small>整体重排范围、节奏与顺序，不沿用旧任务。</small>
            <small v-if="!adjustEntryAllowed('rebuild')" class="adjust-mode__blocked">{{ adjustEntryBlockReason('rebuild') }}</small>
          </span>
          <span class="adjust-mode__arrow" aria-hidden="true">›</span>
        </button>
        <button
          type="button"
          class="adjust-mode"
          :disabled="!adjustEntryAllowed('reshape')"
          :title="adjustEntryBlockReason('reshape') || undefined"
          @click="emit('select-mode', 'reshape')"
        >
          <span class="adjust-mode__icon" aria-hidden="true">⇄</span>
          <span class="adjust-mode__body">
            <strong>只调整还没学的部分<span v-if="isRecommendedEntry('reshape')" class="adjust-mode__rec">推荐</span></strong>
            <small>保留已完成部分，仅重排当前或后续未学阶段。</small>
            <small v-if="!adjustEntryAllowed('reshape')" class="adjust-mode__blocked">{{ adjustEntryBlockReason('reshape') }}</small>
          </span>
          <span class="adjust-mode__arrow" aria-hidden="true">›</span>
        </button>
        <button
          type="button"
          class="adjust-mode"
          :disabled="!adjustEntryAllowed('auto')"
          :title="adjustEntryBlockReason('auto') || undefined"
          @click="emit('select-mode', 'auto')"
        >
          <span class="adjust-mode__icon" aria-hidden="true">✦</span>
          <span class="adjust-mode__body">
            <strong>先让 AI 看看怎么调<span v-if="isRecommendedEntry('auto')" class="adjust-mode__rec">推荐</span></strong>
            <small>按学习表现先出建议，确认后才调整。</small>
            <small v-if="!adjustEntryAllowed('auto')" class="adjust-mode__blocked">{{ adjustEntryBlockReason('auto') }}</small>
          </span>
          <span class="adjust-mode__arrow" aria-hidden="true">›</span>
        </button>
        <!-- 手动微调不是「重规划」：只增删单条任务，所以单独一行，不混进三种调整场景 -->
        <button type="button" class="adjust-mode adjust-mode--manual" @click="emit('enter-structural-edit')">
          <span class="adjust-mode__icon" aria-hidden="true">✎</span>
          <span class="adjust-mode__body">
            <strong>逐条微调任务</strong>
            <small>只删除或插入单条任务，不改整体规划。</small>
          </span>
          <span class="adjust-mode__arrow" aria-hidden="true">›</span>
        </button>
      </div>

      <!-- 场景说明 + 补充输入 -->
      <template v-else>
        <div class="adjust-form__mode-hint" :class="`adjust-form__mode-hint--${adjustMode}`">
          <template v-if="adjustMode === 'rebuild'">整条重新规划</template>
          <template v-else-if="adjustMode === 'reshape'">只调未学部分</template>
          <template v-else>AI 诊断建议</template>
          <span class="adjust-form__hint-group">
            <span v-if="isRecommendedEntry(adjustMode)" class="adjust-form__rec">按你的情况推荐</span>
            <button type="button" class="adjust-form__back" @click="emit('update:adjustMode', null)">← 换一种方式</button>
          </span>
        </div>
        <p v-if="adjustMode === 'rebuild' && hasLearningProgress" class="adjust-form__warn">
          将替换当前安排，已完成记录仍保留在学习历史。
        </p>

        <!-- reshape 调整范围：分段选择范围 + 指定起点用完整阶段列表（2026-12-18 重做，替掉大卡片 + 下拉） -->
        <div v-if="adjustMode === 'reshape' && !aiAdvice && reshapeScopeUsable" class="adjust-scope">
          <!-- 只有 1 个可选范围时不出单选卡（2026-12-05 走查）：一颗孤零零亮着蓝框的
               「只改当前阶段」既不像选项、又在暗示「还有别的可选」；直接一句说明，
               并把下方输入框占位符换成「只微调这一阶段」的例子，避免教用户跨阶段改写。 -->
          <template v-if="reshapeSingleScope">
            <p class="adjust-scope__label">调整范围</p>
            <p class="adjust-scope__single">
              <template v-if="firstOpenStageNo">只调整第 {{ firstOpenStageNo }} 阶段的安排。</template>
              <template v-else>只调整当前阶段的安排。</template>
            </p>
          </template>
          <template v-else>
          <p class="adjust-scope__label">调整范围</p>
          <div class="adjust-scope__seg" role="group" aria-label="调整范围">
            <button
              type="button"
              class="adjust-scope__seg-btn"
              :class="{ 'is-on': adjustScope === 'next' }"
              :aria-pressed="adjustScope === 'next'"
              @click="emit('update:adjustScope', 'next'); emit('update:adjustFromStage', null)"
            >只改当前阶段</button>
            <button
              v-if="!restScopeEqualsRebuild"
              type="button"
              class="adjust-scope__seg-btn"
              :class="{ 'is-on': adjustScope === 'rest' }"
              :aria-pressed="adjustScope === 'rest'"
              @click="emit('update:adjustScope', 'rest'); emit('update:adjustFromStage', null)"
            >当前阶段到末尾</button>
            <button
              v-if="!restScopeEqualsRebuild"
              type="button"
              class="adjust-scope__seg-btn"
              :class="{ 'is-on': adjustScope === 'from' }"
              :aria-pressed="adjustScope === 'from'"
              @click="emit('update:adjustScope', 'from'); emit('update:adjustFromStage', adjustFromStage ?? reshapeFromOptions[0]?.stageNumber ?? null)"
            >指定阶段起</button>
          </div>
          <p class="adjust-scope__summary" aria-live="polite">{{ adjustScopeSummary }}</p>
          <div
            v-if="adjustScope === 'from' && reshapeFromOptions.length"
            class="adjust-stagepick"
            role="radiogroup"
            aria-label="起始阶段"
          >
            <p class="adjust-stagepick__label">从哪一阶段开始</p>
            <div class="adjust-stagepick__list">
              <button
                v-for="s in reshapeFromOptions"
                :key="s.stageNumber"
                type="button"
                role="radio"
                :aria-checked="adjustFromStage === s.stageNumber"
                class="adjust-stagepick__item"
                :class="{ 'is-on': adjustFromStage === s.stageNumber }"
                @click="emit('update:adjustFromStage', s.stageNumber)"
              >
                <span class="adjust-stagepick__no">第 {{ s.stageNumber }} 阶段</span>
                <span v-if="stageChoiceTitle(s)" class="adjust-stagepick__title">{{ stageChoiceTitle(s) }}</span>
                <span class="adjust-stagepick__tick" aria-hidden="true">✓</span>
              </button>
            </div>
          </div>
          <p v-if="adjustScope !== 'next' && !reshapeFromOptions.length" class="adjust-form__warn">
            当前路径没有可调整的未学阶段了。
          </p>
          </template>

        </div>

        <!-- AI 诊断结果：建议卡（auto 场景诊断完成后展示，确认后才执行） -->
        <div v-if="aiAdvice" class="ai-advice">
          <div class="ai-advice__head">
            <span class="ai-advice__tag">AI 诊断</span>
            <span class="ai-advice__verdict" :class="{ 'ai-advice__verdict--ok': aiAdviceSignal?.recommendation === 'keep' }">
              {{ aiRecommendationText }}
            </span>
          </div>
          <p class="ai-advice__rationale">{{ aiActionText }}</p>
          <div v-if="aiAdviceSignal?.rationale && aiAdviceSignal.recommendation !== 'keep'" class="ai-advice__detail">
            {{ aiAdviceSignal.rationale }}
          </div>
          <div v-if="aiStrugglingConcepts.length" class="ai-advice__chips">
            <span class="ai-advice__chip-label">关注卡点</span>
            <span v-for="(c, ci) in aiStrugglingConcepts" :key="ci" class="ai-advice__chip ai-advice__chip--warn">{{ c }}</span>
          </div>
          <div v-if="aiReasonLabels.length" class="ai-advice__chips">
            <span class="ai-advice__chip-label">诊断依据</span>
            <span v-for="(r, ri) in aiReasonLabels" :key="ri" class="ai-advice__chip">{{ r }}</span>
          </div>
          <div v-if="aiAdviceSignal?.priority && aiAdviceSignal.priority !== 'none'" class="ai-advice__meta">
            {{ aiPriorityText }} · {{ aiScopeText }}
          </div>
          <div class="adjust-dialog__actions ai-advice__actions">
            <button type="button" class="btn-ghost" :disabled="adjusting" @click="emit('dismiss-ai')">暂不调整</button>
            <button
              v-if="aiAdviceSignal?.recommendation !== 'keep'"
              type="button"
              class="btn-primary"
              :disabled="adjusting"
              @click="emit('confirm-ai')"
            >
              <span v-if="adjusting" class="spinner spinner--sm"></span>
              {{ adjusting ? '正在调整…' : '采纳建议，开始调整' }}
            </button>
          </div>
        </div>

        <!-- 输入态（无建议时） -->
        <template v-else>
          <textarea
            v-model="adjustText"
            class="adjust-dialog__textarea"
            rows="4"
            maxlength="500"
            :placeholder="adjustPlaceholder"
          ></textarea>
          <div class="adjust-dialog__actions">
            <button type="button" class="btn-ghost" :disabled="adjusting" @click="emit('update:adjustMode', null); emit('close')">取消</button>
            <button
              type="button"
              class="btn-primary"
              :class="{ 'btn-primary--off': adjusting || (!adjustText.trim() && adjustMode !== 'rebuild'), 'btn-primary--danger': adjustMode === 'rebuild' && hasLearningProgress }"
              :disabled="adjusting || (!adjustText.trim() && adjustMode !== 'rebuild')"
              @click="emit('submit')"
            >
              <span v-if="adjusting" class="spinner spinner--sm"></span>
              {{ adjusting ? (adjustMode === 'auto' ? '正在诊断…' : '正在提交…') : adjustConfirmText }}
            </button>
          </div>
          <p v-if="rollbackAvailable" class="adjust-form__rollback">
            <button type="button" class="btn-ghost" :disabled="rollingBack" @click="emit('rollback')">
              <span v-if="rollingBack" class="spinner spinner--sm"></span>
              {{ rollingBack ? '正在回退…' : '回退上次调整' }}
            </button>
          </p>
        </template>
      </template>
    </div>
  </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import type { ReplanSignalDTO } from '@/api/learning';
import type { BlockingSession } from './usePathAdjust';

type AdjustMode = 'rebuild' | 'reshape' | 'auto' | null;

const adjustText = defineModel<string>('adjustText', { default: '' });

const props = defineProps<{
  adjustDialogOpen: boolean;
  adjustMode: AdjustMode;
  hasLearningProgress: boolean;
  adjustEntryAllowed: (entry: 'rebuild' | 'reshape' | 'auto') => boolean;
  adjustEntryBlockReason: (entry: 'rebuild' | 'reshape' | 'auto') => string;
  isRecommendedEntry: (entry: AdjustMode) => boolean;
  blockingSessions: BlockingSession[];
  clearingSessions: boolean;
  retryingAfterClear: boolean;
  sessionStatusLabel: (status?: string) => string;
  reshapeScopeUsable: boolean;
  reshapeSingleScope: boolean;
  firstOpenStageNo: number | null;
  adjustScope: 'next' | 'rest' | 'from';
  adjustFromStage: number | null;
  restScopeEqualsRebuild: boolean;
  reshapeFromOptions: Array<{ stageNumber: number; title: string }>;
  reshapeFromStageOptions: ReadonlyArray<{ value: number | null; label: string }>;
  adjustPlaceholder: string;
  adjustConfirmText: string;
  adjusting: boolean;
  aiAdvice: unknown;
  aiAdviceSignal: ReplanSignalDTO | null;
  aiRecommendationText: string;
  aiActionText: string;
  aiPriorityText: string;
  aiScopeText: string;
  aiReasonLabels: string[];
  aiStrugglingConcepts: string[];
  rollbackAvailable: boolean;
  rollingBack: boolean;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'select-mode', mode: 'rebuild' | 'reshape' | 'auto'): void;
  (e: 'enter-structural-edit'): void;
  (e: 'submit'): void;
  (e: 'confirm-ai'): void;
  (e: 'dismiss-ai'): void;
  (e: 'rollback'): void;
  (e: 'clear-session', session: BlockingSession): void;
  (e: 'clear-all-sessions'): void;
  (e: 'dismiss-blocking'): void;
  (e: 'update:adjustMode', mode: AdjustMode): void;
  (e: 'update:adjustScope', scope: 'next' | 'rest' | 'from'): void;
  (e: 'update:adjustFromStage', value: number | null): void;
}>();

const dialogEl = ref<HTMLElement | null>(null);

/** 起始阶段列表标题：没有独立标题（与「第 N 阶段」重名）时只显示序号，避免「第 1 阶段 第 1 阶段」。 */
function stageChoiceTitle(stage: { stageNumber: number; title: string }): string {
  const fallback = `第 ${stage.stageNumber} 阶段`;
  return stage.title && stage.title !== fallback ? stage.title : '';
}

/** 范围说明：一段人话讲清「从哪改到哪」，替代原先「从第 [select] 阶段起」的截断句子。 */
const adjustScopeSummary = computed(() => {
  const no = props.firstOpenStageNo;
  if (props.adjustScope === 'next') return no ? `只调整第 ${no} 阶段，后续阶段保持原样。` : '只调整当前阶段，后续阶段保持原样。';
  if (props.adjustScope === 'rest') return '从当前阶段到路径末尾，全部重新安排。';
  const picked = props.reshapeFromOptions.find((s) => s.stageNumber === props.adjustFromStage);
  if (!picked) return '先选一个起始阶段：从那里到路径末尾重新安排，之前的不变。';
  return `从第 ${picked.stageNumber} 阶段「${picked.title}」起，到路径末尾重新安排；之前的阶段保持原样。`;
});

/** 打开即移焦到弹窗（原来由父级的 adjustDialogRef 完成）。 */
watch(() => props.adjustDialogOpen, (open) => {
  if (open) nextTick(() => dialogEl.value?.focus());
});
</script>
