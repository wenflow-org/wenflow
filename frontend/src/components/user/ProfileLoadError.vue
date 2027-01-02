<template>
  <!-- ACC-12：账户资料加载失败态。不再只剩一条内部式错误 + 重试：
       文案走用户口径兜底（见 Profile.vue），并在下方保留学习台 / 资料库两个出口，
       用户不必卡在错误条上。 -->
  <div class="uc-card profile-error">
    <div class="uc-errorbar" role="alert">
      {{ message }}
      <button type="button" class="uc-errorbar__retry" @click="emit('retry')">重新加载</button>
    </div>
    <p class="profile-error__exits">
      <router-link to="/dashboard" class="profile-error__link">返回学习台</router-link>
      <router-link to="/library" class="profile-error__link">去资料库</router-link>
    </p>
  </div>
</template>

<script setup lang="ts">
defineProps<{ message: string }>()
const emit = defineEmits<{ (e: 'retry'): void }>()
</script>

<style scoped>
.profile-error {
  display: grid;
  gap: var(--wf-space-3);
}
.profile-error__exits {
  margin: 0;
  display: flex;
  flex-wrap: wrap;
  gap: var(--wf-space-4);
  padding: 0 4px;
}
.profile-error__link {
  display: inline-flex;
  align-items: center;
  min-height: 36px;
  padding: 0 2px;
  color: var(--blue-deep);
  font-size: calc(13px * var(--mk-fs-scale));
  font-weight: 700;
  text-decoration: none;
}
.profile-error__link:hover { text-decoration: underline; }
@media (max-width: 1100px) {
  .profile-error__link { min-height: 40px; }
}
</style>
