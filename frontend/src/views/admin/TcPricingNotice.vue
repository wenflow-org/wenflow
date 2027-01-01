<template>
  <!-- OPS-03（2027-01-01 B 端审查）：未配置模型单价时页级统一提示，位于 KPI 之上。
       此前同一句「未配置单价」在 4 张 KPI / 趋势卡 / 两张排行 / 模型排行各说一次，页头没有统一状态条。 -->
  <div class="mk-alert mk-alert--row tc-pricing-notice" role="status">
    <span class="mk-alert__msg">
      尚未配置模型单价，成本类指标暂不可用<template v-if="switched">，已切换为按 Token 排序 / 展示</template>。
    </span>
    <span class="mk-alert__act">
      <button type="button" class="mk-alert__btn" @click="$emit('config')">去配置单价</button>
    </span>
  </div>
</template>

<script setup lang="ts">
defineProps<{
  /** 当前展示口径已回落到「按 Token」（用户手动切回按成本时为 false） */
  switched?: boolean
}>()
defineEmits<{ (e: 'config'): void }>()
</script>

<style scoped>
.tc-pricing-notice { margin: 0; }
/* OPS-03 二次复核：这是「配置缺失」的警示，不是错误/失败；与模型排行里「未定价·去配置」的
   amber 同色系，避免整页红条读成数据坏了。 */
.tc-pricing-notice.mk-alert {
  background: var(--mk-amber-bg);
  color: var(--mk-amber);
}
/* 窄屏 CTA 是这一屏的唯一出口：文字链裸高约 23px 低于 44 触控下限，补足点击区。 */
@media (max-width: 767px) {
  .tc-pricing-notice .mk-alert__btn {
    min-height: 44px;
    padding: 10px 2px;
    display: inline-flex;
    align-items: center;
  }
}
</style>
