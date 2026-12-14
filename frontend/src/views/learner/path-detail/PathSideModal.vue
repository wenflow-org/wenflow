<template>
  <Teleport to="body">
    <!-- v-show 而不是 v-if：弹层内容常驻 DOM（关闭时 display:none），
         既保证「路径说明」打开即完整，也不让侧栏的折叠状态在每次关闭后重置。
         v2-portal：Teleport 到 body 后已在 .v2-page 之外，全局控件档
         （v2.css 的 :is(.v2-page, .v2-portal) 那组）靠这个类继续命中。 -->
    <div v-show="sideOpen" class="side-modal-mask v2-portal detail-portal" @click.self="emit('close')">
      <div
        ref="modalEl"
        class="side-modal card"
        :style="{ zoom: sideZoom, '--side-zoom': String(sideZoom) }"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sideModalTitle"
        tabindex="-1"
        @keydown.esc="emit('close')"
      >
        <header class="side-modal__head">
          <div>
            <span id="sideModalTitle" class="kicker">路径说明</span>
            <p>设计依据、学习资料与调整历史</p>
          </div>
          <button type="button" class="adjust-dialog__close" aria-label="关闭" @click="emit('close')">
            <svg viewBox="0 0 24 24" width="14" height="14"><path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" d="M6 6l12 12M18 6L6 18"/></svg>
          </button>
        </header>
        <div class="side-modal__body">
          <aside class="side">
            <!-- 「接下来」卡片整块删除（2026-11-06 走查 图1/2/3）：左栏阶段 1 展开后
                 已经把同一批任务连标题带时长列了一遍，右栏再抄一次且序号对不上
                 （复现缺第 1 条、原第 2 条被标成 1.）。分工改为——
                 左栏只管「阶段与任务」，右栏只管「学习资料」与「设计意图」。 -->

            <section v-if="pathMaterials.length" class="card sidecard">
              <span class="kicker">学习资料</span>
              <ul class="materials-list">
                <li v-for="(material, mi) in pathMaterials" :key="mi">
                  <strong>{{ material.title || '未命名资料' }}</strong>
                  <!-- 章节数按资料库同一口径（清洗后的标题锚点），不再数 prompt 切分块：
                       zhongkao-math-paper 之前这里显示 24（块数），资料库显示 5（章节数）。 -->
                  <small v-if="materialChapters(material).length">{{ materialChapters(material).length }} 个章节</small>
                  <ul v-if="openMaterial === mi" class="materials-sections">
                    <li v-for="(title, si) in materialChapters(material)" :key="si">{{ title }}</li>
                  </ul>
                  <button
                    v-if="materialChapters(material).length"
                    type="button"
                    class="materials-toggle"
                    @click="emit('update:openMaterial', openMaterial === mi ? null : mi)"
                  >{{ openMaterial === mi ? '收起章节' : '查看章节' }}</button>
                </li>
              </ul>
              <!-- 当前引用的资料（2026-11-06 走查 图3/4）：只讲一件事——用户点的这一条引用。
                   原来这里「原文 · 公文种类」＋「对应章节：公文种类」两行复读同一件事，
                   下面还塞了一个 280px 宽的 <pre> 全文滚动框（从整篇文档第 1 行的英文爬虫头开始
                   显示 6000 字），窄侧栏里根本读不了。
                   现在：一条引用行 + 左竖线引用块（引文本身最该被看见）+ 去大弹窗读全文的入口。 -->
              <div v-if="materialPreview.open" class="sidecard__sub">
                <p v-if="materialPreview.loading" class="materials-note">正在读取…</p>
                <template v-else>
                  <span class="sidecard__sub-head">当前引用：{{ materialPreview.sectionTitle || materialPreview.title }}</span>
                  <blockquote v-if="materialPreview.quote" class="material-quote">{{ materialPreview.quote }}</blockquote>
                  <p v-else class="materials-note">这一条没有可摘录的整句。</p>
                </template>
                <!-- 2026-12-09：去掉行尾 ↗——openMaterialReader 在本页打开阅读器，
                     不是新标签页/站外。 -->
                <button type="button" class="materials-open" @click="emit('open-material-reader')">
                  查看完整章节原文
                </button>
                <button type="button" class="materials-toggle" @click="emit('close-material-preview')">收起</button>
              </div>
            </section>

            <section v-if="sceneSummary" class="card sidecard">
              <button
                type="button"
                class="sidecard__head"
                :aria-expanded="intentOpen"
                @click="emit('update:intentOpen', !intentOpen)"
              >
                <span class="kicker">设计意图</span>
                <span class="sidecard__chev" :class="{ 'sidecard__chev--open': intentOpen }">▾</span>
              </button>
              <!-- 收起态不是空卡（2026-11-11 走查 图5）：给一行实际内容摘要（设计依据字段名 /
                   目标标题），展开后不重复；长文本单行省略，完整值在 title。 -->
              <p v-if="!intentOpen && intentPreview" class="sidecard__preview" :title="intentPreview">{{ intentPreview }}</p>
              <div v-show="intentOpen" class="sidecard__body">
                <strong
                  v-if="sceneSummaryTitle"
                  ref="intentTitleRef"
                  class="sidecard__intent-title"
                  :class="{ 'sidecard__intent-title--expanded': intentClamp.expanded.value }"
                >{{ sceneSummaryTitle }}</strong>
                <button
                  v-if="intentClamp.overflow.value"
                  type="button"
                  class="sidecard__intent-toggle"
                  @click="intentClamp.toggle"
                >{{ intentClamp.expanded.value ? '收起' : '展开全文' }}</button>
                <dl v-if="sceneRows.length" class="sidecard__rows">
                  <div v-for="row in sceneRows" :key="row.label" class="sidecard__row">
                    <dt>{{ row.label }}</dt>
                    <dd>{{ row.value }}</dd>
                  </div>
                </dl>
                <!-- 问题背景（2026-12-05 走查）：只在设计意图卡还是「卡片预览态」时折叠。
                     在「路径说明」弹层里它是唯一入口、外层已经没有折叠意义，
                     再套一层折叠＝连点两次才看到 3 行字，故弹层内直接平铺。 -->
                <div v-if="sceneProblemBackground" class="sidecard__bg">
                  <button
                    v-if="!sideOpen"
                    type="button"
                    class="sidecard__bg-head"
                    :aria-expanded="bgExpanded"
                    @click="emit('update:bgExpanded', !bgExpanded)"
                  >
                    <span>问题背景</span>
                    <span class="sidecard__bg-chev" :class="{ 'sidecard__bg-chev--open': bgExpanded }">▾</span>
                  </button>
                  <p v-if="!sideOpen && !bgExpanded" class="sidecard__bg-label">问题背景</p>
                  <p v-if="bgExpanded || sideOpen" class="sidecard__bg-text">{{ sceneProblemBackground }}</p>
                </div>
              </div>
            </section>

            <!-- 调整历史（replanLineage，单跳链）：本次路径来自哪次调整。
                 2026-12-05 走查：后端 lineage 恒下发对象（全 null 也是对象），
                 原条件只看「有没有对象」，于是从没调过的新路径也出一张「调整历史」卡，
                 展开只有一行「调整时间」——初始创建被冒充成一次调整。
                 现改为只在**确有调整**时出卡；没有调整时整卡不渲染（与旧路径一致）。 -->
            <section v-if="lineageHasAdjustment || latestReplanSnapshot" class="card sidecard">
              <button
                type="button"
                class="sidecard__head"
                :aria-expanded="lineageOpen"
                @click="emit('update:lineageOpen', !lineageOpen)"
              >
                <span class="kicker">调整历史</span>
                <span class="sidecard__chev" :class="{ 'sidecard__chev--open': lineageOpen }">▾</span>
              </button>
              <!-- 收起态给一行摘要：只留标题时整卡像空卡（走查：展开才发现有内容） -->
              <p v-if="!lineageOpen && lineagePreview" class="sidecard__preview" :title="lineagePreview">{{ lineagePreview }}</p>
              <div v-show="lineageOpen" class="sidecard__body">
                <dl v-if="lineageRows.length" class="sidecard__rows">
                  <div v-for="row in lineageRows" :key="row.label" class="sidecard__row">
                    <dt>{{ row.label }}</dt>
                    <dd>{{ row.value }}</dd>
                  </div>
                </dl>
                <router-link
                  v-if="lineageSourcePathId"
                  :to="`/learning-path/${lineageSourcePathId}`"
                  class="lineage-link"
                >查看调整前的路径</router-link>
              </div>
            </section>
            <!-- 没调整过的路径：不再出「调整历史」空壳卡，改用一行事实说明「什么时候建的」，
                 放在「路径说明」弹层里，与上面两块依据信息同一栏。 -->
            <p v-else-if="sideOpen && lineageCreatedAt" class="sidecard__lineage-none">
              这条路径还没有调整过，初始创建于 {{ lineageCreatedAt }}。
            </p>
          </aside>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { useClampedText } from '@/composables/learning/useClampedText';
import type { PathMaterialSummary, PathSceneSummary } from './types';

const props = defineProps<{
  sideOpen: boolean;
  sideZoom: number;
  pathMaterials: PathMaterialSummary[];
  materialChapters: (material: PathMaterialSummary) => string[];
  openMaterial: number | null;
  materialPreview: { open: boolean; loading: boolean; title: string; sectionTitle: string; quote: string };
  sceneSummary: PathSceneSummary | string | null;
  sceneSummaryTitle: string;
  sceneRows: Array<{ label: string; value: string }>;
  intentOpen: boolean;
  bgExpanded: boolean;
  intentPreview: string;
  sceneProblemBackground: string;
  lineageHasAdjustment: boolean;
  latestReplanSnapshot: unknown;
  lineageOpen: boolean;
  lineageRows: Array<{ label: string; value: string }>;
  lineagePreview: string;
  lineageSourcePathId: string;
  lineageCreatedAt: string;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'open-material-reader'): void;
  (e: 'close-material-preview'): void;
  (e: 'update:openMaterial', value: number | null): void;
  (e: 'update:intentOpen', value: boolean): void;
  (e: 'update:bgExpanded', value: boolean): void;
  (e: 'update:lineageOpen', value: boolean): void;
}>();

const modalEl = ref<HTMLElement | null>(null);
const intentClamp = useClampedText(() => props.sceneSummaryTitle);
const intentTitleRef = intentClamp.el;

/** 弹层打开时把焦点移入 dialog（原来由父级的 sideModalRef 完成）。 */
watch(() => props.sideOpen, (open) => {
  if (open) nextTick(() => modalEl.value?.focus());
});
</script>
