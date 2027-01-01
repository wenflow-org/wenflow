<template>
  <div class="mat-upload" :class="{ 'mat-upload--empty': !attached.length && !error && !libraryHasUploads && !pickerOpen }">
    <!-- 空态退场只在**弹层关闭**时生效；挂载弹层 Teleport 到 body，既不会被祖先 display:none 藏掉，
         也不会被目标页 .work 子项入场动画残留的 transform 困成局部 fixed 层（2026-12-21 实测长列表）。 -->
    <input
      ref="inputRef"
      type="file"
      class="mat-upload__input"
      multiple
      :accept="ACCEPT"
      @change="onPick"
    />

    <!-- GL-07（2027-01-01）：只挂名字贴片像已上传文件，补一句「已带入 N 份资料」说明它已挂到本次目标；
         文件名仍单行省略，完整名称在 title/摘除按钮上可达。 -->
    <p v-if="attached.length" class="mat-upload__attached-note">
      已带入 <strong>{{ attached.length }}</strong> 份资料，将随本次目标一起生成学习路径
    </p>
    <!-- 已挂载资料 chips：× = 从本次目标摘掉（不动资料库文件；管理在 /library） -->
    <div v-if="attached.length" class="mat-upload__chips">
      <span
        v-for="material in shownAttached"
        :key="material.id"
        class="mat-upload__chip"
        :title="`${material.name} · ${describe(material)} · 已挂载，将随本次目标进入路径生成`"
      >
        <i class="mat-upload__chip-ext" aria-hidden="true">{{ extOf(material.name) }}</i>
        <span class="mat-upload__chip-name">{{ material.name }}</span>
        <button
          type="button"
          class="mat-upload__chip-x"
          :aria-label="`摘掉 ${material.name}`"
          @click="detach(material)"
        ><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
      </span>
      <button
        v-if="attached.length > CHIP_LIMIT"
        type="button"
        class="mat-upload__chip mat-upload__chip--more"
        @click="showAll = !showAll"
      >{{ showAll ? '收起' : `+${attached.length - CHIP_LIMIT}` }}</button>
    </div>

    <!-- 说明性文案不再占位（2026-11-21 走查）：挂载语义只在挂载弹层内一句话交代，库管理入口也在弹层 -->

    <p v-if="error" class="mat-upload__error">{{ error }}</p>

    <!-- 挂载选择弹层：从资料库勾选 + 上传新文件；确认后整包回填挂载列表。Teleport 出 transform 祖先。 -->
    <Teleport to="body">
    <div v-if="pickerOpen" class="mat-upload__picker" role="dialog" aria-modal="true" aria-label="选择要挂载的资料" @click.self="closePicker">
      <div
        ref="pickerCardEl"
        class="mat-upload__picker-card"
        tabindex="-1"
        @keydown.esc.prevent="closePicker"
      >
        <header class="mat-upload__picker-head">
          <div class="mat-upload__picker-headmain">
            <strong>选择要挂载的资料</strong>
          </div>
          <span class="mat-upload__picker-count" :class="{ 'is-full': attached.length >= PATH_LIMIT }">{{ attached.length }} / {{ PATH_LIMIT }}</span>
          <button type="button" class="mat-upload__picker-close" aria-label="关闭" @click="closePicker"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M18 6 6 18M6 6l12 12" /></svg></button>
        </header>
        <div class="mat-upload__picker-nav">
          <MkSubTabs v-model="pickerTab" :tabs="pickerTabs" id-base="mat-upload-picker" />
        </div>
        <!-- 资料多时：固定高度滚动 + 本地搜索；“管理资料库”不再塞进入口（顶栏/底部 dock 已有资料库导航）。 -->
        <div v-if="pickerTab === 'library' && libraryItems.length" class="mat-upload__picker-tools">
          <input
            v-model="libraryQuery"
            type="search"
            class="mat-upload__picker-search"
            placeholder="搜索资料名称…"
            aria-label="搜索资料库"
          />
          <span class="mat-upload__picker-result">{{ libraryQuery.trim() ? `找到 ${filteredLibrary.length} / ${libraryItems.length} 份` : `共 ${libraryItems.length} 份` }}</span>
        </div>
        <div
          :id="`mat-upload-picker-panel-${pickerTab}`"
          :aria-labelledby="`mat-upload-picker-tab-${pickerTab}`"
          role="tabpanel"
          class="mat-upload__picker-list"
        >
          <MkCheckbox
            v-for="item in pickerRows"
            :key="item.id"
            class="mat-upload__picker-row"
            :class="{ 'mat-upload__picker-row--attached': isAttached(item.id) }"
            :model-value="isAttached(item.id)"
            :disabled="!isAttached(item.id) && attached.length >= PATH_LIMIT"
            @update:model-value="toggle(item)"
          >
            <i class="mat-upload__chip-ext" aria-hidden="true">{{ extOf(item.name) }}</i>
            <span class="mat-upload__picker-main">
              <span class="mat-upload__picker-name" :title="item.name">{{ item.name }}</span>
              <span class="mat-upload__picker-desc">{{ describe(item) }}</span>
            </span>
          </MkCheckbox>
          <p v-if="!pickerRows.length" class="mat-upload__picker-empty">{{ pickerEmptyText }}</p>
        </div>
        <footer class="mat-upload__picker-foot">
          <button type="button" class="mat-upload__picker-upload" :disabled="uploading" @click="inputRef?.click()">
            {{ uploading ? '上传中…' : '上传新文件' }}
          </button>
          <button type="button" class="mat-upload__picker-done" @click="closePicker">完成</button>
        </footer>
      </div>
    </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue';
import MkCheckbox from '@/components/mk/MkCheckbox.vue';
import MkSubTabs from '@/components/mk/MkSubTabs.vue';
import { MATERIAL_UPLOAD_ACCEPT as ACCEPT } from '@/utils/materialUpload';
import {
  getMaterialLibrary,
  uploadMaterial,
  type MaterialLibraryStats,
  type UploadedMaterial,
} from '@/api/materials';

/**
 * 资料挂载器（目标对话页输入框的附件层，资料跟路径生成走）。
 *
 * 语义（2026-11-21 重构）：chips 展示的是**本次目标显式挂载**的资料（v-model 双向），
 * 不再等于用户资料库——资料库只在「挂载选择弹层」里出现（勾选 + 上传新文件）。
 * 摘掉 chip 只影响本次挂载，不删资料库文件；删除文件请去 /library。
 * 挂载列表由父页面随 start/reply/confirm 请求带给后端，路径生成只使用挂载的资料；
 * 空列表 = 本次不注入任何资料。
 *
 * 入口不放本组件里：父页面把回形针按钮内置在输入框左下（.composer__attach，
 * 点它调 openPicker 打开弹层），输入框本身是拖放目标（拖入调 addFiles = 上传并自动挂载）。
 * 只支持**文本型**文档：解析在服务端完成（officeparser + 文本层闸门），
 * 扫描件/图片型 PDF、legacy .doc/.ppt/.xls 会被后端拒收并回中文原因，这里原样展示。
 */
const CHIP_LIMIT = 4;
/** 挂载上限：与后端 MAX_UPLOAD_MATERIAL_PACKS / GOAL_PATH_MATERIAL_LIMIT 同一数字。 */
const PATH_LIMIT = 3;

const props = defineProps<{
  /** 当前挂载列表（v-model）：整包覆盖语义，组件内增删都 emit 全量列表 */
  modelValue?: UploadedMaterial[];
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', value: UploadedMaterial[]): void;
  (e: 'change', count: number): void;
}>();

const inputRef = ref<HTMLInputElement | null>(null);
const libraryItems = ref<UploadedMaterial[]>([]);
const library = ref<MaterialLibraryStats | null>(null);
const uploading = ref(false);
const error = ref('');
const showAll = ref(false);
const pickerOpen = ref(false);
/** 挂载弹层页签：本次已挂载 / 资料库。资料多时用资料库页的搜索 + 滚动列表收口。 */
const pickerTab = ref<'attached' | 'library'>('library');
const libraryQuery = ref('');
const pickerCardEl = ref<HTMLElement | null>(null);
const lastTrigger = ref<HTMLElement | null>(null);

const attached = computed<UploadedMaterial[]>(() => props.modelValue || []);
const libraryHasUploads = computed(() => (library.value?.uploadCount ?? 0) > 0);
/** 资料库页签的本地搜索：只按文件名过滤，不重新请求、不丢已勾选状态。 */
const filteredLibrary = computed<UploadedMaterial[]>(() => {
  const q = libraryQuery.value.trim().toLowerCase();
  if (!q) return libraryItems.value;
  return libraryItems.value.filter((item) => String(item.name || '').toLowerCase().includes(q));
});
const pickerTabs = computed(() => [
  { key: 'attached', label: '本次挂载', count: attached.value.length },
  { key: 'library', label: '资料库', count: libraryItems.value.length },
]);
/** 页签下的清单：本次挂载 = 已勾选（可在这里取消）；资料库 = 当前搜索结果（已勾选仍显示为选中）。 */
const pickerRows = computed<UploadedMaterial[]>(() => (
  pickerTab.value === 'attached' ? attached.value : filteredLibrary.value
));
const pickerEmptyText = computed(() => {
  if (pickerTab.value === 'attached') return '还没有挂载资料';
  if (!libraryItems.value.length) return '资料库暂无文件';
  return '没有找到匹配的资料';
});
const shownAttached = computed(() =>
  showAll.value ? attached.value : attached.value.slice(0, CHIP_LIMIT)
);

function describe(material: UploadedMaterial): string {
  const pages = material.structure?.pageCount
    ?? material.structure?.slideCount
    ?? material.structure?.sheetCount
    ?? 0;
  const parts = [`${material.charCount} 字`];
  if (pages > 0) parts.push(`${pages} 页/节`);
  if ((material.structure?.headingCount ?? 0) > 0) parts.push(`${material.structure.headingCount} 个小标题`);
  if ((material.structure?.tableCount ?? 0) > 0) parts.push(`${material.structure.tableCount} 个表格`);
  return parts.join(' · ');
}

/** 扩展名徽标：PDF / DOCX / PPTX / XLSX / TXT / MD / CSV，取不到给 FILE */
function extOf(name: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(name || '');
  if (!m) return 'FILE';
  const ext = m[1].toUpperCase();
  return ext.length <= 5 ? ext : ext.slice(0, 4);
}

function emitUpdate(next: UploadedMaterial[]) {
  emit('update:modelValue', next);
  emit('change', next.length);
}

function isAttached(id: string): boolean {
  return attached.value.some((item) => item.id === id);
}

/** 资料库清单：只喂挂载弹层，不再冒充“已挂载”chips。 */
async function refresh() {
  try {
    const data = await getMaterialLibrary();
    // 弹层只列用户上传；联网入库资料由资料链/后台消费，不冒充“已上传”。
    libraryItems.value = data.items.filter((item) => item.origin !== 'web');
    library.value = data.library;
  } catch {
    // 首屏拉取失败不打扰用户（未登录/网络问题由上层页面处理）
  }
}

onMounted(refresh);

/** 父页面回形针按钮调用：打开挂载选择弹层（顺带刷新资料库清单） */
async function openPicker() {
  error.value = '';
  libraryQuery.value = '';
  await refresh();
  // 已挂载时默认先看本次挂载；空手打开直接进资料库，少点一次「从资料库选择」。
  pickerTab.value = attached.value.length ? 'attached' : 'library';
  pickerOpen.value = true;
  // 焦点管理（2026-11-21 走查）：回形针按钮在 composer__box 内，点它开弹层后焦点若仍留在
  // 盒内，composer 的 :focus-within 蓝色焦点环会一直亮在弹层背后（暗色下像一整块蓝边大黑框）。
  // 打开即把焦点移进弹层卡片；关闭时还给原触发元素。
  lastTrigger.value = document.activeElement as HTMLElement | null;
  await nextTick();
  pickerCardEl.value?.focus();
}

function closePicker() {
  pickerOpen.value = false;
  lastTrigger.value?.focus?.();
  lastTrigger.value = null;
}

/** 弹层勾选/取消：满了再勾被 checkbox disabled 挡住；这里只处理取消与未满勾选 */
function toggle(material: UploadedMaterial) {
  if (isAttached(material.id)) {
    emitUpdate(attached.value.filter((item) => item.id !== material.id));
    return;
  }
  if (attached.value.length >= PATH_LIMIT) {
    error.value = `最多挂载 ${PATH_LIMIT} 份资料，先摘掉一份再选。`;
    return;
  }
  emitUpdate([...attached.value, material]);
}

/** chip × = 摘掉本次挂载（不动资料库文件） */
function detach(material: UploadedMaterial) {
  emitUpdate(attached.value.filter((item) => item.id !== material.id));
}

/** 单份上传 + 串行处理多选：逐份上传并**自动挂载**，一份失败不影响其余。 */
async function addFiles(files: File[]) {
  if (!files.length) return;
  uploading.value = true;
  error.value = '';
  const uploaded: UploadedMaterial[] = [];
  for (const file of files) {
    try {
      const material = await uploadMaterial(file);
      uploaded.push(material);
    } catch (err) {
      const message = (err as { message?: string })?.message || '上传失败，请重试';
      error.value = `${file.name}：${message}`;
    }
  }
  uploading.value = false;
  showAll.value = false;
  await refresh();
  // 上传成功的新文件要立即可见：清掉旧搜索词，避免新资料被上一轮关键词藏起来。
  libraryQuery.value = '';
  // 上传成功 → 自动挂载（受上限约束：满了不再追加并提示）
  const room = Math.max(0, PATH_LIMIT - attached.value.length);
  if (uploaded.length > room) {
    error.value = `最多挂载 ${PATH_LIMIT} 份，其余已存入资料库。`;
  }
  const toAttach = uploaded.slice(0, room);
  if (toAttach.length > 0) {
    emitUpdate([...attached.value, ...toAttach]);
  }
}

async function onPick(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files || []);
  // 清空 value，保证同一文件可以再次选择
  input.value = '';
  await addFiles(files);
}

/** 供父组件调用：打开弹层 / 拖入上传并自动挂载 */
defineExpose({ refresh, openPicker, addFiles });
</script>

<style scoped src="./MaterialUploadArea.css"></style>
