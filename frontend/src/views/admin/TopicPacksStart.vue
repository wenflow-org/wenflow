<template>
  <section class="tp-start" aria-labelledby="tp-start-title">
    <div class="tp-start__inner">
      <div class="tp-start__intro">
        <p class="tp-start__eyebrow">开始使用</p>
        <h2 id="tp-start-title" class="tp-start__title">从一个方向开始</h2>
        <p class="tp-start__lead">定好范围、挂上资料、开放入口，再用虚拟学习者先验一遍。</p>
        <div class="tp-start__actions">
          <button type="button" class="mk-btn mk-btn--primary tp-start__cta" @click="emit('create')">新建方向</button>
          <button
            v-if="showImport"
            type="button"
            class="mk-btn tp-start__cta"
            :disabled="importing"
            @click="emit('import')"
          >{{ importing ? '导入中…' : '导入方向' }}</button>
        </div>
      </div>

      <div class="tp-start__steps" aria-label="一个方向包含">
        <h3 class="tp-start__steps-title">一个方向包含</h3>
        <ol class="tp-start__list">
          <li v-for="(step, index) in steps" :key="step.title" class="tp-start__step">
            <span class="tp-start__num" aria-hidden="true">{{ index + 1 }}</span>
            <span class="tp-start__step-body">
              <strong class="tp-start__step-title">{{ step.title }}</strong>
              <span class="tp-start__step-meta">{{ step.meta }}</span>
            </span>
          </li>
        </ol>
      </div>

      <div v-if="mainUnset" class="tp-start__main">
        <span class="tp-mainbar__label">主方向</span>
        <span class="tp-mainbar__none">未设置</span>
        <span class="tp-start__main-desc">学习者端暂不启用方向</span>
        <details class="tp-main-help">
          <summary>如何设置</summary>
          <p>新建方向后，把它的标识填到部署配置 <code>DEFAULT_TOPIC_PACK_SLUG</code>，它就是全平台主方向。</p>
        </details>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
withDefaults(defineProps<{ importing?: boolean; showImport?: boolean; mainUnset?: boolean }>(), {
  importing: false,
  showImport: true,
  mainUnset: false,
})
const emit = defineEmits<{ create: []; import: [] }>()
const steps = [
  { title: '范围与边界', meta: '受众 · 覆盖 · 排除' },
  { title: '资料池', meta: '最多 12 份 · 上传 / 目录 / MCP' },
  { title: '入口', meta: '专属链接，可设口令' },
  { title: '验课', meta: '两个虚拟画像试跑' },
]
</script>

<style scoped>
.tp-start {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  padding: clamp(24px, 4vw, 44px);
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-xl);
  background:
    radial-gradient(640px 280px at 100% 0%, color-mix(in srgb, var(--mk-blue) 7%, transparent), transparent 70%),
    var(--mk-surface);
}
.tp-start__inner {
  width: 100%;
  margin-block: auto;
  display: grid;
  grid-template-columns: minmax(0, 1.08fr) minmax(300px, 0.92fr);
  align-items: center;
  gap: clamp(28px, 5vw, 72px);
}
.tp-start__intro { min-width: 0; }
.tp-start__eyebrow {
  margin: 0;
  color: var(--mk-blue-text);
  font-size: var(--mk-admin-fs-aux, 12px);
  font-weight: 700;
  letter-spacing: 0.08em;
}
.tp-start__title {
  margin: 8px 0 0;
  color: var(--mk-ink);
  font-size: clamp(24px, 2.4vw, 30px);
  line-height: 1.25;
  letter-spacing: -0.01em;
}
.tp-start__lead {
  margin: 12px 0 0;
  max-width: 32em;
  color: var(--mk-muted);
  font-size: 14px;
  line-height: 1.7;
}
.tp-start__actions { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 24px; }
.tp-start__cta { min-height: 38px; padding-inline: 18px; }
.tp-start__steps {
  min-width: 0;
  padding: 18px 20px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-lg);
  background: var(--mk-surface-2);
}
.tp-start__steps-title {
  margin: 0 0 6px;
  color: var(--mk-muted);
  font-size: var(--mk-admin-fs-aux, 12px);
  font-weight: 600;
}
.tp-start__list { margin: 0; padding: 0; list-style: none; }
.tp-start__step { display: flex; align-items: flex-start; gap: 11px; padding: 10px 0; }
.tp-start__step + .tp-start__step { border-top: 1px dashed var(--mk-line); }
.tp-start__num {
  flex: none;
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  margin-top: 1px;
  border-radius: 999px;
  background: var(--mk-blue-bg);
  color: var(--mk-blue-text);
  font-size: 11px;
  font-weight: 700;
}
.tp-start__step-body { display: grid; gap: 2px; min-width: 0; }
.tp-start__step-title { color: var(--mk-ink); font-size: 13px; font-weight: 600; line-height: 1.5; }
.tp-start__step-meta { color: var(--mk-muted); font-size: var(--mk-admin-fs-aux, 12px); line-height: 1.5; }
.tp-start__main {
  grid-column: 1 / -1;
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px 10px;
  padding-top: 16px;
  border-top: 1px solid var(--mk-line);
  color: var(--mk-muted);
  font-size: var(--mk-admin-fs-aux, 12px);
}
.tp-start__main-desc { color: var(--mk-muted); }
.tp-start .tp-mainbar__label { color: var(--mk-ink); font-weight: 600; }
.tp-start .tp-mainbar__none { color: var(--mk-amber); font-weight: 600; }
.tp-main-help { font-size: var(--mk-admin-fs-aux, 12px); }
.tp-main-help > summary { width: fit-content; cursor: pointer; font-weight: 600; }
.tp-main-help > p { flex-basis: 100%; margin: 4px 0 0; }
.tp-main-help code { font-family: var(--mk-mono); }
@media (max-width: 900px) {
  .tp-start { flex: none; overflow: visible; padding: 24px 20px; }
  .tp-start__inner { grid-template-columns: minmax(0, 1fr); gap: 24px; }
}
</style>
