<template>
  <button
    type="button"
    class="mk-menu__item"
    :class="{ 'mk-menu__item--danger': candidates > 0 }"
    role="menuitem"
    :disabled="candidates === 0"
    :title="candidates > 0
      ? `按范围清理历史旧卡，或清空全部无实例身份卡（当前可清理 ${candidates} 张）`
      : '当前没有可清理的无实例身份卡（全部已派生或为预置卡）'"
    @click="$emit('open')"
  >清理 / 清空卡库…</button>
</template>

<script setup lang="ts">
/** R16：卡库维护菜单的「清理 / 清空卡库」危险项——按真实候选数决定红色可点还是禁用中性。 */
withDefaults(defineProps<{ candidates?: number }>(), { candidates: 0 })
defineEmits<{ (e: 'open'): void }>()
</script>
