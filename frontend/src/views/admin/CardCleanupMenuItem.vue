<template>
  <button
    type="button"
    class="mk-menu__item"
    :class="{ 'mk-menu__item--danger': actionable }"
    role="menuitem"
    :disabled="!actionable"
    :aria-disabled="actionable ? undefined : 'true'"
    :title="actionable
      ? `按范围清理历史旧卡，或清空全部无实例身份卡（当前可清理 ${candidates} 张）`
      : '当前没有可清理的无实例身份卡（全部已派生或为预置卡）'"
    @click="onClick"
  >清理 / 清空卡库…</button>
</template>

<script setup lang="ts">
/** R16：卡库维护菜单的「清理 / 清空卡库」危险项——按真实候选数决定红色可点还是禁用中性。
 *  R18：启用态统一收成 `candidates > 0` 一个判据（此前 `:disabled="candidates === 0"` 对 NaN / 负数
 *  不成立 → 出现「不红但可点」的深灰可点态，正是用户看到的「文字改回深灰、仍可点击」）；
 *  点击处理里再守一次，即使事件绕过原生 disabled（脚本 / 辅助技术）也不触发清理弹窗。 */
import { computed } from 'vue'
const props = withDefaults(defineProps<{ candidates?: number }>(), { candidates: 0 })
const emit = defineEmits<{ (e: 'open'): void }>()
const actionable = computed(() => Number.isFinite(props.candidates) && props.candidates > 0)
function onClick() {
  if (!actionable.value) return
  emit('open')
}
</script>
