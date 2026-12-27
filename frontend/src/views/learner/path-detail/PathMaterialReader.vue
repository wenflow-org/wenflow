<template>
  <Teleport to="body">
    <div v-if="reader.open" class="reader v2-portal" @click.self="emit('close')">
    <section
      class="reader__card"
      role="dialog"
      aria-modal="true"
      aria-labelledby="reader-title"
      tabindex="-1"
    >
      <header class="reader__head">
        <div class="reader__head-main">
          <h2 id="reader-title" class="reader__title">{{ reader.title || '资料原文' }}</h2>
          <p v-if="reader.section" class="reader__meta">已定位到：{{ reader.section }}</p>
        </div>
        <button type="button" class="reader__close" aria-label="关闭原文" @click="emit('close')">×</button>
      </header>
      <div class="reader__body">
        <p v-if="reader.loading" class="reader__note">正在读取原文…</p>
        <p v-else-if="reader.error" class="reader__note reader__note--error">{{ reader.error }}</p>
        <div v-else class="reader__text" v-html="reader.html"></div>
      </div>
    </section>
  </div>
  </Teleport>
</template>

<script setup lang="ts">
defineProps<{
  reader: { open: boolean; loading: boolean; title: string; section: string; html: string; error: string };
}>();

const emit = defineEmits<{ (e: 'close'): void }>();
</script>
