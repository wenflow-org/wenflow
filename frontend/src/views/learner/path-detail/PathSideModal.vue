<template>
  <Teleport to="body">
    <!-- v-show 而不是 v-if：弹层内容常驻 DOM（关闭时 display:none），打开即完整。
         2026-12-17 重设计：弹层只呈现事实内容——首段就是「学完这条路径」完整交付物，
         其后依次是你最初的问题 / 为什么这样安排 / 学习节奏 / 学习资料 / 调整记录；
         不再有「设计依据、学习资料与调整历史」这种目录式副标，不再有「还没有调整过」
         占位说明，也不在弹层里再套「设计意图」折叠卡。 -->
    <div v-show="sideOpen" class="side-modal-mask v2-portal detail-portal" @click.self="emit('close')">
      <div
        ref="modalEl"
        class="side-modal card detail-note"
        :style="{ zoom: sideZoom, '--side-zoom': String(sideZoom) }"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sideModalTitle"
        tabindex="-1"
        @keydown.esc="emit('close')"
      >
        <header class="detail-note__head">
          <div class="detail-note__head-copy">
            <h2 id="sideModalTitle" class="detail-note__title">路径说明</h2>
          </div>
          <button type="button" class="adjust-dialog__close" aria-label="关闭" @click="emit('close')">
            <svg viewBox="0 0 24 24" width="14" height="14"><path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" d="M6 6l12 12M18 6L6 18"></path></svg>
          </button>
        </header>
        <div class="detail-note__body">
          <section v-if="finalDeliverable" class="detail-note__section detail-note__section--outcome">
            <h3 class="detail-note__label">学完这条路径</h3>
            <p class="detail-note__outcome">{{ finalDeliverable }}</p>
          </section>

          <div v-if="sceneSummaryTitle || sceneProblemBackground" class="detail-note__panel">
            <section v-if="sceneSummaryTitle" class="detail-note__section detail-note__section--in-panel">
              <h3 class="detail-note__label">你最初的问题</h3>
              <p class="detail-note__text detail-note__text--lead">{{ sceneSummaryTitle }}</p>
            </section>

            <section v-if="sceneProblemBackground" class="detail-note__section detail-note__section--in-panel">
              <h3 class="detail-note__label">为什么这样安排</h3>
              <p class="detail-note__text">{{ sceneProblemBackground }}</p>
            </section>
          </div>

          <section v-if="sceneRows.length" class="detail-note__section detail-note__panel">
            <h3 class="detail-note__label">学习节奏</h3>
            <dl class="detail-note__meta">
              <div v-for="row in sceneRows" :key="row.label" class="detail-note__meta-item">
                <dt>{{ row.label }}</dt>
                <dd>{{ row.value }}</dd>
              </div>
            </dl>
          </section>

          <section v-if="pathMaterials.length" class="detail-note__section detail-note__panel">
            <h3 class="detail-note__label">学习资料</h3>
            <ul class="detail-note__materials">
              <li v-for="(material, mi) in pathMaterials" :key="mi" class="detail-note__material">
                <div class="detail-note__material-row">
                  <strong class="detail-note__material-name">{{ material.title || '未命名资料' }}</strong>
                  <small v-if="materialChapters(material).length" class="detail-note__material-count">{{ materialChapters(material).length }} 个章节</small>
                  <button
                    v-if="materialChapters(material).length"
                    type="button"
                    class="detail-note__more"
                    :aria-expanded="openMaterial === mi"
                    @click="emit('update:openMaterial', openMaterial === mi ? null : mi)"
                  >
                    {{ openMaterial === mi ? '收起目录' : '查看目录' }}
                    <span class="detail-note__more-chev" :class="{ 'detail-note__more-chev--open': openMaterial === mi }" aria-hidden="true">▾</span>
                  </button>
                </div>
                <ul v-if="openMaterial === mi" class="detail-note__chapters">
                  <li v-for="(title, si) in materialChapters(material)" :key="si">{{ title }}</li>
                </ul>
              </li>
            </ul>
            <div v-if="materialPreview.open" class="detail-note__preview">
              <p v-if="materialPreview.loading" class="materials-note">正在读取…</p>
              <template v-else>
                <span class="detail-note__preview-head">当前引用：{{ materialPreview.sectionTitle || materialPreview.title }}</span>
                <blockquote v-if="materialPreview.quote" class="material-quote">{{ materialPreview.quote }}</blockquote>
              </template>
              <div class="detail-note__preview-actions">
                <button type="button" class="materials-open" @click="emit('open-material-reader')">查看完整章节原文</button>
                <button type="button" class="materials-toggle" @click="emit('close-material-preview')">收起</button>
              </div>
            </div>
          </section>

          <section v-if="lineageHasAdjustment || latestReplanSnapshot" class="detail-note__section detail-note__panel">
            <h3 class="detail-note__label">调整记录</h3>
            <dl v-if="lineageRows.length" class="detail-note__meta detail-note__meta--block">
              <div v-for="row in lineageRows" :key="row.label" class="detail-note__meta-item">
                <dt>{{ row.label }}</dt>
                <dd>{{ row.value }}</dd>
              </div>
            </dl>
            <router-link
              v-if="lineageSourcePathId"
              :to="`/learning-path/${lineageSourcePathId}`"
              class="lineage-link"
            >查看调整前的路径</router-link>
          </section>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import type { PathMaterialSummary } from './types';

const props = defineProps<{
  sideOpen: boolean;
  sideZoom: number;
  finalDeliverable: string;
  pathMaterials: PathMaterialSummary[];
  materialChapters: (material: PathMaterialSummary) => string[];
  openMaterial: number | null;
  materialPreview: { open: boolean; loading: boolean; title: string; sectionTitle: string; quote: string };
  sceneSummaryTitle: string;
  sceneRows: Array<{ label: string; value: string }>;
  sceneProblemBackground: string;
  lineageHasAdjustment: boolean;
  latestReplanSnapshot: unknown;
  lineageRows: Array<{ label: string; value: string }>;
  lineageSourcePathId: string;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'open-material-reader'): void;
  (e: 'close-material-preview'): void;
  (e: 'update:openMaterial', value: number | null): void;
}>();

const modalEl = ref<HTMLElement | null>(null);

/** 弹层打开时把焦点移入 dialog（原来由父级的 sideModalRef 完成）。 */
watch(() => props.sideOpen, (open) => {
  if (open) nextTick(() => modalEl.value?.focus());
});
</script>
