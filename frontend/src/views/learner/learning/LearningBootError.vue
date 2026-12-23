<template>
  <div class="learn__stage learn__stage--terminal">
    <div class="stage-card stage-card--terminal">
      <span class="stage-card__warn">!</span>
      <h2>本节暂时开不了课</h2>
      <p>{{ friendlyError }}</p>
      <div class="stage-card__actions">
        <template v-if="isLocked">
          <!-- 锁课分支不给「重新尝试」（2026-11-03 锁课走查实锤）：阶段没解锁时重试不可能成功，
               点了页面毫无变化，等于给了一个会骗人的按钮。解锁状态变了再从路径页进来即可。 -->
          <button type="button" class="btn-primary" @click="emit('back')">返回路径详情</button>
          <router-link to="/learning-paths" class="btn-ghost">查看路径列表</router-link>
        </template>
        <template v-else>
          <button type="button" class="btn-primary" @click="emit('retry')">重新尝试</button>
          <button type="button" class="btn-ghost" @click="emit('back')">返回路径详情</button>
          <router-link to="/learning-paths" class="btn-ghost">查看路径列表</router-link>
        </template>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
defineProps<{
  friendlyError: string;
  isLocked: boolean;
}>();

const emit = defineEmits<{
  (e: 'retry'): void;
  (e: 'back'): void;
}>();
</script>
