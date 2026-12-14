<template>
  <!-- 结算进度浮层：finalize 含自动关课 + wrapup LLM（实测数十秒），旧实现全程静默，
       用户只能猜点击有没有生效（#115 复测）。阶段文案来自服务端轮询，不是假进度条。 -->
  <Transition name="finish-pop">
    <div v-if="finalizing" class="settle" role="dialog" aria-modal="true" aria-labelledby="settle-title" aria-busy="true">
      <div class="settle__card">
        <span class="settle__ring"><i class="settle__spin"></i></span>
        <h2 id="settle-title">正在完成课堂结算</h2>
        <!-- 副标题「正在关闭课堂并生成本次学习总结。」2026-11-06 撤除：它与步骤列表第 1 项
             （同名的「关闭课堂并生成本次总结」）只差两个字，标题下方再抄一遍；
             结算阶段 1→2 的推进本来就由步骤行的 done/active 状态表达。 -->
        <ol class="settle__steps">
          <li
            v-for="s in settleSteps"
            :key="s.key"
            class="settle__step"
            :class="`settle__step--${s.state}`"
          >
            <span class="settle__mark" aria-hidden="true">
              <svg v-if="s.state === 'done'" viewBox="0 0 24 24" width="12" height="12"><path fill="currentColor" d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>
              <i v-else-if="s.state === 'active'" class="settle__spin settle__spin--sm"></i>
              <i v-else class="settle__dot"></i>
            </span>
            <span class="settle__label">{{ s.label }}</span>
            <span v-if="s.state === 'active'" class="settle__state">进行中</span>
          </li>
        </ol>
        <p class="settle__meta" role="status">已等待 {{ settleElapsedText }}<template v-if="settleSlowHint"> · {{ settleSlowHint }}</template></p>
      </div>
    </div>
  </Transition>
</template>

<script setup lang="ts">
defineProps<{
  finalizing: boolean;
  settleSteps: Array<{ key: string; label: string; state: 'done' | 'active' | 'pending' }>;
  settleElapsedText: string;
  settleSlowHint: string;
}>();
</script>
