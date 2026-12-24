<template>
  <div class="library v2-page">
    <V2Nav />

    <main
      class="library__main"
      :class="{ 'library__main--drop': dragActive }"
      @dragenter.prevent="onDragEnter"
      @dragover.prevent
      @dragleave="onDragLeave"
      @drop.prevent="onDrop"
    >
      <header class="library__head">
        <div class="library__head-main">
          <h1>资料库</h1>
          <p v-if="!loading && !loadError" class="library__sub">{{ summaryText }}</p>
        </div>
        <!-- 「上传资料」每屏只保留一个入口（2026-11-04：空资料库时页头 PRIMARY 与空态居中 CTA
             同屏重复）——空态显示居中 CTA，有资料后本按钮是唯一入口。同 V2LearningPaths。 -->
        <button v-if="items.length" type="button" class="library__upload" :disabled="uploading" @click="openPicker">
          <Upload :size="16" :stroke-width="2" aria-hidden="true" />
          {{ uploading ? '上传中…' : '上传资料' }}
        </button>
      </header>

      <!-- 格式 / 单文件上限 / 总计容量与 accept、上传前拦截同源（utils/materialUpload）。 -->
      <details class="library__rules-details">
        <summary class="library__rules-summary">支持常见文档与电子书 · {{ uploadLimitText }} <span class="library__rules-more">查看格式</span></summary>
        <p class="library__rules">{{ uploadRulesText }}</p>
      </details>

      <p v-if="dragActive" class="library__drop-hint" role="status">松开即可上传</p>

      <input ref="fileInput" type="file" class="library__input" multiple :accept="MATERIAL_UPLOAD_ACCEPT" @change="onPick" />

      <div v-if="uploadErrors.length" class="library__error" role="alert">
        <p v-for="(message, index) in uploadErrors" :key="index">{{ message }}</p>
      </div>

      <div v-if="items.length" class="library__tools">
        <!-- 2026-12-16 设计契约：资料筛选页签统一走 MkSubTabs 下划线式（键盘 roving/方向键由原语承担）。 -->
        <MkSubTabs
          :tabs="tabs"
          :model-value="filter"
          id-base="library-filter"
          aria-label="资料筛选"
          @update:model-value="onFilterChange"
        />

        <label class="library__search">
          <Search :size="15" :stroke-width="1.75" aria-hidden="true" />
          <input v-model="search" type="search" placeholder="搜索资料名或章节" aria-label="搜索资料" />
          <button v-if="search" type="button" class="library__search-clear" aria-label="清空搜索" @click="search = ''">×</button>
        </label>

        <label class="library__usage">
          <span>使用状态</span>
          <MkSelect v-model="usageFilter" :options="USAGE_OPTIONS" aria-label="使用状态筛选" />
        </label>

        <label class="library__sort">
          <span>排序</span>
          <MkSelect v-model="sort" :options="SORT_OPTIONS" aria-label="资料排序" />
        </label>
      </div>

      <div
        :id="`library-filter-panel-${filter}`"
        class="library__panel"
        role="tabpanel"
        :aria-labelledby="`library-filter-tab-${filter}`"
      >
        <div v-if="loading" class="library__loading">
          <SkeletonLoader variant="list" :count="4" />
        </div>

        <V2ResultState
          v-else-if="loadError"
          tone="error"
          title="资料库加载失败"
          description="网络或服务暂时不可用。"
          action-text="重试"
          @action="load"
        />

        <template v-else-if="!items.length">
          <V2ResultState
            tone="empty"
            title="资料库还是空的"
            description="上传文本型资料，自动提取原文与章节，可预览并用于学习路径。"
            action-text="上传资料"
            :busy="uploading"
            @action="openPicker"
          />
        </template>

        <p v-else-if="!visible.length" class="library__no-match">
          没有匹配的资料。
          <button type="button" class="library__link" @click="resetFilters">清空筛选</button>
        </p>

        <div v-else class="library__list">
          <article v-for="item in visible" :key="item.id" class="lib-card">
            <div class="lib-card__main">
              <span class="lib-card__ext" aria-hidden="true">{{ extOf(item) }}</span>
              <div class="lib-card__body">
                <h2 class="lib-card__title" :title="item.name">{{ item.name }}</h2>
                <p class="lib-card__meta">{{ metaOf(item) }}</p>
                <p v-if="item.brief?.overview" class="lib-card__brief">{{ item.brief.overview }}</p>
                <p v-else-if="headingsOf(item).length" class="lib-card__brief lib-card__brief--muted">
                  章节：{{ headingsOf(item).join(' · ') }}
                </p>
                <!-- 正常态隐身、异常态显形（2026-11-29 用户走查）：
                     「已解析 / 有摘要」是每份资料都成立的常态，不再逐行占一条；
                     来源已写在 meta 行（「联网采集」），也不重复挂徽章。
                     这里只留真正需要用户注意的解析提示。 -->
                <div v-if="item.warnings?.length" class="lib-card__badges">
                  <span class="lib-badge lib-badge--warn">{{ item.warnings.length }} 条解析提示</span>
                </div>
                <p
                  v-if="item.usage?.pathCount"
                  class="lib-card__usage"
                  :title="usageHint(item)"
                >
                  用于
                  <router-link :to="`/learning-path/${item.usage.paths[0].pathId}`">{{ item.usage.paths[0].pathTitle }}</router-link>
                  <template v-if="item.usage.pathCount > 1">等 {{ item.usage.pathCount }} 条路径</template>
                  <span v-if="item.usage.refCount" class="lib-card__usage-ref">· 引用 {{ item.usage.refCount }} 处</span>
                </p>
              </div>
            </div>
            <div class="lib-card__actions">
              <button type="button" class="lib-action" @click="openPreview(item)">
                <Eye :size="15" :stroke-width="1.75" aria-hidden="true" />
                预览
              </button>
              <button type="button" class="lib-action lib-action--danger" @click="askDelete(item)">
                <Trash2 :size="15" :stroke-width="1.75" aria-hidden="true" />
                删除
              </button>
            </div>
          </article>
        </div>
      </div>
    </main>

    <div v-if="preview.open" class="lib-modal" @click.self="closePreview">
      <section class="lib-modal__card" role="dialog" aria-modal="true" aria-labelledby="lib-preview-title">
        <header class="lib-modal__head">
          <div class="lib-modal__head-main">
            <h2 id="lib-preview-title">{{ preview.item?.name }}</h2>
            <p v-if="preview.item" class="lib-modal__meta">{{ metaOf(preview.item) }}</p>
          </div>
          <button type="button" class="lib-modal__close" aria-label="关闭预览" @click="closePreview">
            <X :size="18" :stroke-width="2" aria-hidden="true" />
          </button>
        </header>
        <div class="lib-modal__scroll">
          <div v-if="preview.item?.brief" class="lib-preview__brief">
            <p v-if="preview.item.brief.overview">{{ preview.item.brief.overview }}</p>
            <!-- 目录去掉英文条目（2026-11-06 走查 图5）：联网资料的第一条目录常是
                 抓取页的英文标题（Regulations Regarding…），列出来像章节名错位 -->
            <p v-if="previewTocTitles.length" class="lib-preview__toc">
              目录：{{ previewTocTitles.join(' · ') }}
            </p>
          </div>
          <p v-if="preview.loading" class="lib-preview__loading">正在读取原文…</p>
          <p v-else-if="preview.error" class="library__error">{{ preview.error }}</p>
          <!-- 原文预览改渲染（2026-11-06 走查 图5/6/8）：此前是 <pre> 直出原始 markdown——
               `## 第一章` 和 `*第一条*` 原样裸露、几千字挤成一坨。现在先清洗爬虫头、
              再按 markdown 渲染，行高 1.75，条文各自成段。 -->
          <div v-else class="lib-preview__text" v-html="previewHtml"></div>
          <p v-if="preview.truncated" class="lib-preview__note">仅预览前 60000 字。</p>
        </div>
      </section>
    </div>

    <div v-if="pendingDelete" class="lib-modal" @click.self="closeDelete">
      <section class="lib-modal__card lib-modal__card--confirm" role="alertdialog" aria-modal="true" aria-labelledby="lib-delete-title">
        <h2 id="lib-delete-title">删除这份资料？</h2>
        <p>「{{ pendingDelete.name }}」删除后不可恢复。</p>
        <p v-if="deleteUsageWarn" class="lib-modal__usage-warn">{{ deleteUsageWarn }}</p>
        <div class="lib-modal__actions">
          <button type="button" class="lib-action" :disabled="deleting" @click="closeDelete">取消</button>
          <button type="button" class="lib-action lib-action--danger" :disabled="deleting" @click="confirmDelete">
            {{ deleting ? '删除中…' : '删除' }}
          </button>
        </div>
      </section>
    </div>

    <!-- 站点页脚（与 /dashboard、/learning-paths 等 C 端主路由同一组件）：加载/空态/有内容都在页尾。 -->
    <V2Footer />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { Eye, Search, Trash2, Upload, X } from 'lucide-vue-next';
import V2Nav from './V2Nav.vue';
import V2Footer from './V2Footer.vue';
import SkeletonLoader from '@/components/ui/SkeletonLoader.vue';
import V2ResultState from '@/components/ui/V2ResultState.vue';
import MkSelect from '@/components/mk/MkSelect.vue';
import MkSubTabs from '@/components/mk/MkSubTabs.vue';
import { useEscape } from '@/views/admin/useEscape';
import {
  getMaterialLibrary,
  readMaterial,
  removeMaterial,
  uploadMaterial,
  type MaterialLibraryStats,
  type UploadedMaterial,
} from '@/api/materials';
import { toast } from '@/utils/toast';
import { looksLikeEnglishTitle, materialHeadingListOf, materialHeadingOf, normalizeMaterialMarkdown } from '@/utils/materialText';
import { plainMessageHtml } from '@/utils/messageMarkdown';
import { formatLibrarySummary, libraryUsedBytes } from './library/libraryQuota';
import {
  MATERIAL_UPLOAD_ACCEPT,
  formatMaterialBytes as formatBytes,
  formatMaterialUploadLimit,
  formatMaterialUploadRules,
  materialUploadProblem as uploadProblem,
} from '@/utils/materialUpload';

type FilterKey = 'all' | 'upload' | 'web';
type SortKey = 'recent' | 'name';
type UsageFilterKey = 'all' | 'used' | 'unused';

/* 下拉选项（2026-10-27 原生 select → MkSelect 自绘弹层），文案与原 option 逐字一致 */
const SORT_OPTIONS: ReadonlyArray<{ value: SortKey; label: string }> = [
  { value: 'recent', label: '最近上传' },
  { value: 'name', label: '名称' }
];
const USAGE_OPTIONS: ReadonlyArray<{ value: UsageFilterKey; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'used', label: '已用于路径' },
  { value: 'unused', label: '未用于路径' }
];

const PREVIEW_LIMIT = 60_000;

const fileInput = ref<HTMLInputElement | null>(null);
const items = ref<UploadedMaterial[]>([]);
const stats = ref<MaterialLibraryStats>({
  total: 0,
  uploadCount: 0,
  webCount: 0,
  uploadBytes: 0,
  totalBytes: 0,
  quotaBytes: 0,
});
const loading = ref(true);
const loadError = ref(false);
/** 上传失败/被客户端拒收的逐条原因：一条错误盖掉另一条会让人只看到最后一个文件的问题 */
const uploadErrors = ref<string[]>([]);
const uploading = ref(false);
const dragActive = ref(false);
const search = ref('');
const filter = ref<FilterKey>('all');
const sort = ref<SortKey>('recent');
const usageFilter = ref<UsageFilterKey>('all');

/* 原文预览渲染（2026-11-06 走查 图5/6/8）：清洗爬虫头 + markdown 渲染，
   不再把原始源码铺在 <pre> 里。（纯展示层兜底；入库清洗归采集链路。） */
const previewHtml = computed(() => {
  const normalized = normalizeMaterialMarkdown(preview.markdown);
  return normalized ? plainMessageHtml(normalized) : '';
});
/** 目录只列中文条目：联网资料的英文抓取标题不是章节 */
const previewTocTitles = computed(() =>
  (preview.item?.brief?.toc || [])
    .map((entry) => materialHeadingOf(String(entry?.title || '')))
    .filter((title) => !!title && !looksLikeEnglishTitle(title))
    .slice(0, 8)
);

const preview = reactive<{
  open: boolean;
  item: UploadedMaterial | null;
  loading: boolean;
  error: string;
  markdown: string;
  truncated: boolean;
}>({
  open: false,
  item: null,
  loading: false,
  error: '',
  markdown: '',
  truncated: false,
});

const pendingDelete = ref<UploadedMaterial | null>(null);
const deleting = ref(false);

/** MkSubTabs 只回传 string，这里收窄回 FilterKey（方向键 / Home / End 由原语内部承担）。 */
function onFilterChange(key: string): void {
  filter.value = key as FilterKey
}

const tabs = computed<Array<{ key: FilterKey; label: string; count: number }>>(() => [
  { key: 'all', label: '全部', count: stats.value.total },
  { key: 'upload', label: '我上传', count: stats.value.uploadCount },
  { key: 'web', label: '联网采集', count: stats.value.webCount },
]);

// 顶部「N 份 · 已用 X / 配额」：与下方资料卡同源，口径集中在 library/libraryQuota。
const summaryText = computed(() => formatLibrarySummary(stats.value, formatBytes));
// 格式 / 单文件上限（10 MB）/ 总计容量：与 accept、上传前拦截同源；loading 时不先写「不限」。
const uploadLimitText = computed(() => formatMaterialUploadLimit(stats.value.quotaBytes, loading.value));
const uploadRulesText = computed(() => formatMaterialUploadRules(stats.value.quotaBytes, loading.value));

const visible = computed(() => {
  let list = items.value.slice();
  if (filter.value === 'upload') list = list.filter((item) => item.origin !== 'web');
  if (filter.value === 'web') list = list.filter((item) => item.origin === 'web');
  if (usageFilter.value === 'used') list = list.filter((item) => (item.usage?.pathCount ?? 0) > 0);
  if (usageFilter.value === 'unused') list = list.filter((item) => (item.usage?.pathCount ?? 0) <= 0);
  const query = search.value.trim().toLowerCase();
  if (query) {
    list = list.filter((item) => searchText(item).toLowerCase().includes(query));
  }
  if (sort.value === 'name') {
    list.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  } else {
    list.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }
  return list;
});

// 删除确认弹层的使用警示：最多列 3 条路径名，超出折叠为「等 N 条」。
const deleteUsageWarn = computed<string>(() => {
  const usage = pendingDelete.value?.usage;
  if (!usage || usage.pathCount <= 0) return '';
  const titles = (usage.paths || [])
    .slice(0, 3)
    .map((path) => path.pathTitle)
    .filter(Boolean);
  const listed =
    titles.length > 0
      ? usage.pathCount > titles.length
        ? `${titles.join('、')} 等 ${usage.pathCount} 条`
        : titles.join('、')
      : '';
  return listed
    ? `这份资料已被 ${usage.pathCount} 条路径引用：${listed}，删除后相关路径不会重建。`
    : `这份资料已被 ${usage.pathCount} 条路径引用，删除后相关路径不会重建。`;
});

/* 上传前校验（旧版/不支持格式、空文件、单文件 10 MB 上限、剩余配额）在 utils/materialUpload，
   文案与 accept 同源，拖拽入口与文件选择共用（见 uploadFiles）。 */

function extOf(item: UploadedMaterial): string {
  const fromName = /\.([a-z0-9]+)$/i.exec(item.name || '')?.[1];
  const ext = (fromName || String(item.ext || '').replace(/^\./, '') || 'FILE').toUpperCase();
  return ext.length <= 5 ? ext : ext.slice(0, 4);
}

function metaOf(item: UploadedMaterial): string {
  const pages = item.structure?.pageCount ?? item.structure?.slideCount ?? item.structure?.sheetCount ?? 0;
  const parts = [formatBytes(item.size), `${item.charCount} 字`];
  if (pages > 0) parts.push(`${pages} 页/节`);
  /* 章节数按「清洗后的章节名」算（2026-11-06 走查）：联网资料的 headingCount 把英文 H1
     也算进去（实测该文档 =2），卡片却只显示中文那一章，读起来自相矛盾 */
  const headingCount = headingListOf(item).length || item.structure?.headingCount || 0;
  if (headingCount > 0) parts.push(`${headingCount} 章`);
  if (item.origin === 'web') parts.push('联网采集');
  return parts.join(' · ');
}

/* 章节名清洗（2026-11-06 走查）：联网资料的锚点有两类脏数据——
   ① #1 锚点是抓取页自带的英文 H1（Regulations Regarding…）；
   ② 后续锚点标题是「第一章 总则 + 全部条文」的整行（实测 5752 字），
      直接铺出来就是卡片上那条两行长文，还带裸露的 `*第一条*`。
   两步处理后才是可读章节名：materialHeadingOf 切到章节名/首句并截断，
   再滤掉英文。中文锚点一个都没有时保留原样——宁可显示英文，也不要显示空。 */
function headingListOf(item: UploadedMaterial): string[] {
  return materialHeadingListOf((item.anchors || []).map((anchor) => anchor?.heading));
}

function headingsOf(item: UploadedMaterial): string[] {
  return headingListOf(item).slice(0, 4);
}

function usageHint(item: UploadedMaterial): string {
  return (item.usage?.paths || [])
    .map((path) => `${path.pathTitle}${path.refCount ? `（引用 ${path.refCount} 处）` : ''}`)
    .join('\n');
}

function searchText(item: UploadedMaterial): string {
  return [
    item.name,
    item.brief?.subject || '',
    item.brief?.overview || '',
    ...(item.brief?.toc || []).map((entry) => `${entry.title} ${entry.gist}`),
    ...(item.anchors || []).map((anchor) => anchor.heading),
  ].join(' ');
}

function errMsg(value: unknown): string {
  return (value as { message?: string })?.message || '操作失败，请稍后重试';
}

async function load() {
  loading.value = true;
  loadError.value = false;
  try {
    const data = await getMaterialLibrary({ includeUsage: true });
    items.value = data.items;
    stats.value = data.library;
  } catch {
    loadError.value = true;
  } finally {
    loading.value = false;
  }
}

function openPicker() {
  uploadErrors.value = [];
  fileInput.value?.click();
}

async function onPick(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files || []);
  input.value = '';
  await uploadFiles(files);
}

function onDragEnter(event: DragEvent) {
  if (uploading.value) return;
  if (!event.dataTransfer?.types.includes('Files')) return;
  dragActive.value = true;
}

function onDragLeave(event: DragEvent) {
  // 指针从 main 移到内部子元素时也会冒泡 dragleave：落在本元素内就不算离开，
  // 否则高亮会一闪一闪
  const next = event.relatedTarget as Node | null;
  if (next && (event.currentTarget as HTMLElement).contains(next)) return;
  dragActive.value = false;
}

function onDrop(event: DragEvent) {
  dragActive.value = false;
  if (uploading.value) return;
  const files = Array.from(event.dataTransfer?.files || []);
  if (files.length) void uploadFiles(files);
}

async function uploadFiles(files: File[]) {
  if (!files.length || uploading.value) return;
  uploading.value = true;
  uploadErrors.value = [];
  const failed: string[] = [];
  let usedBytes = libraryUsedBytes(stats.value); // 与后端/顶部同口径：总占用（含联网采集）
  let uploadedAny = false;
  for (const file of files) {
    const problem = uploadProblem(file, usedBytes, stats.value.quotaBytes);
    if (problem) {
      failed.push(problem);
      continue;
    }
    try {
      const record = await uploadMaterial(file);
      items.value = [record, ...items.value.filter((item) => item.id !== record.id)];
      usedBytes += Number(file.size) || 0;
      uploadedAny = true;
      toast.success(`已上传 ${file.name}`);
    } catch (err) {
      failed.push(`${file.name}：${errMsg(err)}`);
    }
  }
  uploadErrors.value = failed;
  uploading.value = false;
  if (uploadedAny) await load();
}

async function openPreview(item: UploadedMaterial) {
  preview.open = true;
  preview.item = item;
  preview.loading = true;
  preview.error = '';
  preview.markdown = '';
  preview.truncated = false;
  try {
    const found = await readMaterial(item.id);
    const markdown = found.markdown || '';
    preview.markdown = markdown.length > PREVIEW_LIMIT ? markdown.slice(0, PREVIEW_LIMIT) : markdown;
    preview.truncated = markdown.length > PREVIEW_LIMIT;
  } catch (err) {
    preview.error = errMsg(err);
  } finally {
    preview.loading = false;
  }
}

function closePreview() {
  preview.open = false;
  preview.item = null;
  preview.markdown = '';
  preview.error = '';
  preview.truncated = false;
}

function askDelete(item: UploadedMaterial) {
  pendingDelete.value = item;
}

function closeDelete() {
  if (deleting.value) return;
  pendingDelete.value = null;
}

async function confirmDelete() {
  const item = pendingDelete.value;
  if (!item) return;
  deleting.value = true;
  try {
    await removeMaterial(item.id);
    pendingDelete.value = null;
    toast.success(`已删除「${item.name}」`);
    await load();
  } catch (err) {
    toast.error(errMsg(err));
  } finally {
    deleting.value = false;
  }
}

function resetFilters() {
  search.value = '';
  filter.value = 'all';
  usageFilter.value = 'all';
  sort.value = 'recent';
}

useEscape(() => preview.open, closePreview);
useEscape(() => !!pendingDelete.value, closeDelete);

onMounted(load);
</script>

<style scoped>
.library__main {
  max-width: 1080px;
  margin: 0 auto;
  padding: 24px 28px 48px;
  display: grid;
  gap: var(--wf-space-4);
}

.library__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--wf-space-4);
}

.library__head h1 {
  margin: 0;
  font-size: calc(22px * var(--mk-fs-scale));
  font-weight: 800;
  letter-spacing: -0.01em;
}

.library__sub {
  margin: 6px 0 0;
  color: var(--muted);
  font-size: calc(13px * var(--mk-fs-scale));
  line-height: 1.5;
}

.library__rules-details {
  margin: -6px 0 0;
  color: var(--muted);
  font-size: calc(12.5px * var(--mk-fs-scale));
  line-height: 1.55;
}

.library__rules-summary {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  list-style: none;
  cursor: pointer;
}

.library__rules-summary::-webkit-details-marker {
  display: none;
}

.library__rules-more {
  color: var(--blue-deep);
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 2px;
}

.library__rules {
  margin: 6px 0 0;
  padding: 8px 12px;
  border-radius: var(--wf-radius-md);
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--muted);
  font-size: calc(12px * var(--mk-fs-scale));
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.library__upload {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
  min-height: 38px;
  padding: 0 14px;
  border: 0;
  border-radius: var(--wf-radius-md);
  background: var(--blue);
  color: var(--mk-on-fill);
  font-family: inherit;
  font-size: calc(13px * var(--mk-fs-scale));
  font-weight: 700;
  cursor: pointer;
}

.library__upload:disabled {
  opacity: 0.6;
  cursor: default;
}

.library__input {
  display: none;
}

.library__tools {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.library__search {
  flex: 1 1 220px;
  max-width: 420px;
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  min-height: 36px;
  padding: 0 12px;
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-md);
  background: var(--surface);
  color: var(--faint);
}

.library__search:focus-within {
  border-color: var(--blue);
  box-shadow: var(--mk-focus-ring);
}

.library__search input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--ink);
  font: inherit;
  font-size: calc(13px * var(--mk-fs-scale));
}

.library__search-clear {
  border: 0;
  background: transparent;
  color: var(--muted);
  font-size: calc(15px * var(--mk-fs-scale));
  cursor: pointer;
}

.library__sort,
.library__usage {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--muted);
  font-size: var(--mk-fs-micro);
}

.library__loading {
  padding: 8px 0;
}

/* 结果区（tabpanel）：沿用页面原来的纵向节奏（原为 .library__main 的直系 grid 子项）。 */
.library__panel {
  display: grid;
  gap: var(--wf-space-4);
  min-width: 0;
}

.library__list {
  display: grid;
  gap: 10px;
}

.library__no-match {
  margin: 4px 0;
  color: var(--muted);
  font-size: calc(13px * var(--mk-fs-scale));
}

.library__link {
  border: 0;
  background: transparent;
  color: var(--blue-deep);
  font: inherit;
  font-weight: 700;
  cursor: pointer;
  text-decoration: underline;
}

.library__error {
  margin: 0;
  display: grid;
  gap: var(--wf-space-1);
  color: var(--red);
  font-size: calc(12.5px * var(--mk-fs-scale));
  line-height: 1.5;
}

.library__error p {
  margin: 0;
}

/* 拖拽进入时整页给一层浅蓝底 + 顶部提示条：可放置区域是整块内容区，
   不额外画一个只在拖拽时才出现的虚线大框 */
.library__main--drop {
  background: color-mix(in srgb, var(--blue) 4%, transparent);
  border-radius: var(--wf-radius-xl);
  outline: 2px dashed color-mix(in srgb, var(--blue) 45%, transparent);
  outline-offset: -4px;
}

.library__drop-hint {
  margin: 0;
  padding: 8px 12px;
  border-radius: var(--wf-radius-sm);
  background: color-mix(in srgb, var(--blue) 10%, var(--surface));
  color: var(--blue-deep);
  font-size: calc(12.5px * var(--mk-fs-scale));
  font-weight: 700;
  text-align: center;
}

.lib-card {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--wf-space-4);
  padding: 14px 16px;
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-xl);
  background: var(--surface);
}

.lib-card__main {
  display: flex;
  /* flex-start 不能省（2026-11-06 走查）：默认 stretch 会把左边那枚格式签拉成
     与卡片等高的「长 pill」——一列 200px 高的窄条只顶上写着 MD，读作破版 */
  align-items: flex-start;
  gap: var(--wf-space-3);
  flex: 1;
  min-width: 0;
}

/* 格式签：30×30 小方砖（不是拉长的色条），失败/上传/联网同一形态 */
.lib-card__ext {
  flex: 0 0 auto;
  display: inline-grid;
  place-items: center;
  /* 方块起步、按内容放宽：DOCX/PPTX 这类 4 字格式在 34px 里会顶到边 */
  min-width: 34px;
  height: 34px;
  padding: 0 7px;
  border-radius: var(--wf-radius-sm);
  background: color-mix(in srgb, var(--blue) 10%, transparent);
  color: var(--blue-deep);
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 800;
  letter-spacing: 0.02em;
  line-height: 1;
}

.lib-card__body {
  min-width: 0;
}

.lib-card__title {
  margin: 0;
  color: var(--ink);
  font-size: calc(14px * var(--mk-fs-scale));
  font-weight: 800;
  line-height: 1.45;
  overflow-wrap: anywhere;
  /* 长文件名（带日期/版本号的导出名常见 60+ 字）最多两行，超出省略；
     完整名字留在 title 与预览弹层里，列表不被一份资料撑成三行高 */
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.lib-card__meta {
  margin: 4px 0 0;
  color: var(--muted);
  font-size: calc(12px * var(--mk-fs-scale));
  line-height: 1.5;
}

/* 摘要统一 1 行（2026-11-29 用户走查）：宽屏两行摘要把卡片拉到 173px，
   且「有摘要/无摘要」两种卡高度差 70px；列表先给「是什么」，完整摘要去预览里看。 */
.lib-card__brief {
  margin: 6px 0 0;
  color: var(--muted);
  font-size: calc(13px * var(--mk-fs-scale));
  line-height: 1.55;
  display: -webkit-box;
  -webkit-line-clamp: 1;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.lib-card__brief--muted {
  color: var(--faint);
}

.lib-card__badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}

/* 徽章 = 非点击类状态标签，走 §1 的紧凑小方签（22px / 1px 6px / --wf-radius-sm / 12px），
   与 v2.css 全局 .v2-page .badge 同一组；原 2px 7px + 999px 药丸已退役。
   字号固定 12px，不用 --mk-fs-micro（宽屏会涨到 12.5px，顶破 §1 的 11~12px 上限）。 */
.lib-badge {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 1px 6px;
  border-radius: var(--wf-radius-sm);
  background: var(--mk-surface-2);
  color: var(--muted);
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 700;
}

.lib-badge--warn {
  background: color-mix(in srgb, var(--amber) 12%, var(--surface));
  color: var(--amber-ink);
}

.lib-card__usage {
  display: flex;
  flex-wrap: wrap;
  gap: 0 var(--wf-space-1);
  margin: 6px 0 0;
  color: var(--muted);
  font-size: var(--mk-fs-micro);
  line-height: 1.5;
}

.lib-card__usage a {
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  color: var(--blue-deep);
  font-weight: 700;
  text-decoration: none;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.lib-card__usage a:hover {
  text-decoration: underline;
}

.lib-card__actions {
  display: flex;
  align-items: center;
  gap: var(--wf-space-1);
  flex: 0 0 auto;
}

.lib-action {
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-1);
  min-height: 32px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: var(--wf-radius-sm);
  background: transparent;
  color: var(--muted);
  font-family: inherit;
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 700;
  cursor: pointer;
}

.lib-action:hover {
  background: var(--mk-surface-2);
  color: var(--ink);
}

/* 删除默认随辅助动作一起灰（2026-11-29 用户走查）：17 行常驻高饱和红既制造噪音
   又容易误触；hover / focus 才转红，危险色只在真正准备点它时出现。 */
.lib-action--danger {
  color: var(--muted);
}

.lib-action--danger:hover {
  background: color-mix(in srgb, var(--red) 8%, var(--surface));
  color: var(--red);
}

.lib-modal {
  position: fixed;
  inset: 0;
  z-index: 90;
  display: grid;
  place-items: center;
  padding: 20px;
  /* R11：暗色 --ink 变浅导致 35% 混透明翻白；对齐 .mk-modal，统一 --wf-overlay。 */
  background: var(--wf-overlay);
}

.lib-modal__card {
  width: min(860px, 100%);
  max-height: min(calc(82vh / var(--vp-zoom, 1)), 82dvh, 760px);
  display: flex;
  flex-direction: column;
  border-radius: var(--wf-radius-overlay);
  background: var(--surface);
  box-shadow: var(--wf-shadow-modal);
  overflow: hidden;
  animation: mk-modal-in var(--wf-duration-normal) var(--wf-ease-out);
}

.lib-modal__card--confirm {
  width: min(420px, 100%);
  padding: 20px;
  gap: 10px;
}

.lib-modal__card--confirm h2 {
  margin: 0;
  font-size: calc(16px * var(--mk-fs-scale));
  font-weight: 800;
}

.lib-modal__card--confirm p {
  margin: 0;
  color: var(--muted);
  font-size: calc(13px * var(--mk-fs-scale));
  line-height: 1.6;
}

/* 使用警示：比确认文案低一档（micro），配色对齐 lib-badge--warn 的琥珀警示。 */
.lib-modal__card--confirm .lib-modal__usage-warn {
  padding: 8px 10px;
  border-radius: var(--wf-radius-sm);
  background: color-mix(in srgb, var(--amber) 12%, var(--surface));
  color: var(--amber-ink);
  font-size: var(--mk-fs-micro);
  overflow-wrap: anywhere;
}

.lib-modal__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--wf-space-3);
  padding: 14px 18px;
  border-bottom: 1px solid var(--line);
}

.lib-modal__head-main {
  min-width: 0;
}

.lib-modal__head h2 {
  margin: 0;
  font-size: calc(15px * var(--mk-fs-scale));
  font-weight: 800;
  overflow-wrap: anywhere;
}

.lib-modal__meta {
  margin: 4px 0 0;
  color: var(--muted);
  font-size: calc(12px * var(--mk-fs-scale));
}

.lib-modal__close {
  display: grid;
  place-items: center;
  flex: 0 0 auto;
  width: 36px;
  height: 36px;
  border: 0;
  border-radius: var(--wf-radius-sm);
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}

.lib-modal__close:hover {
  background: var(--mk-surface-2);
}

.lib-modal__scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  scroll-padding-bottom: 28px;
  padding: 16px 18px 28px;
}

.lib-preview__brief {
  margin-bottom: 12px;
  padding: 10px 12px;
  border-radius: var(--wf-radius-sm);
  background: var(--mk-surface-2);
  color: var(--muted);
  font-size: calc(12.5px * var(--mk-fs-scale));
  line-height: 1.6;
}

.lib-preview__brief p {
  margin: 0;
}

.lib-preview__toc {
  margin-top: 6px !important;
  color: var(--faint);
}

.lib-preview__text {
  margin: 0;
  width: 100%; max-width: none;
  color: var(--ink);
  /* 资料正文预览是阅读文本，跟全站无衬线；等宽只留给代码/ID（2026-10-23 全站字体检查） */
  font-family: var(--mk-sans);
  font-size: calc(12.5px * var(--mk-fs-scale));
  line-height: 1.75;
  overflow-wrap: anywhere;
}
/* 渲染后的正文排版（2026-11-06 走查 图5/6/8）：markdown 已经把条文断成段，
   这里只管段距与标题档。原先的 white-space: pre-wrap 已随 <pre> 一起撤除——
   保留它会让每个 markdown 段落之间再叠一行空白。 */
.lib-preview__text :deep(p) { margin: 0 0 10px; }
.lib-preview__text :deep(h1),
.lib-preview__text :deep(h2) { margin: 18px 0 9px; font-size: calc(14px * var(--mk-fs-scale)); font-weight: 800; line-height: 1.45; }
.lib-preview__text :deep(h3),
.lib-preview__text :deep(h4) { margin: 14px 0 7px; font-size: calc(13px * var(--mk-fs-scale)); font-weight: 800; line-height: 1.45; }
.lib-preview__text :deep(h1:first-child),
.lib-preview__text :deep(h2:first-child),
.lib-preview__text :deep(h3:first-child) { margin-top: 0; }
.lib-preview__text :deep(strong) { font-weight: 800; }
.lib-preview__text :deep(ul),
.lib-preview__text :deep(ol) { margin: 0 0 10px; padding-left: 20px; }
.lib-preview__text :deep(blockquote) {
  margin: 0 0 10px; padding: 4px 0 4px 10px;
  border-left: 2px solid color-mix(in srgb, var(--blue) 45%, transparent);
  color: var(--muted);
}

.lib-preview__loading,
.lib-preview__note {
  margin: 0;
  color: var(--muted);
  font-size: calc(12.5px * var(--mk-fs-scale));
}

.lib-preview__note {
  margin-top: 12px;
}

.lib-modal__actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--wf-space-2);
  margin-top: 8px;
}

/* 2026-11-25 全站对齐：901~1100 档其余页面（学习台/路径/状态/图谱）都把内衬收到 14px，
   本页只在 ≤720 才收，1024 实测内容轨 69..955（邻页 55..969）——切换页面时卡边横跳 14px。
   这里只补横向内衬，纵向留白仍由 ≤720 档接管。 */
@media (max-width: 1100px) {
  .library__main {
    padding-left: 14px;
    padding-right: 14px;
  }
  .lib-action {
    min-height: 36px;
  }
}

@media (max-width: 720px) {
  .library__main {
    padding: 16px 14px 32px;
    gap: var(--wf-space-3);
  }

  .library__head {
    align-items: center;
  }

  .library__head h1 {
    font-size: calc(18px * var(--mk-fs-scale));
  }

  .library__upload {
    min-height: 36px;
    padding: 0 12px;
  }

  .lib-card {
    flex-direction: column;
    gap: var(--wf-space-2);
    padding: 12px;
  }

  .lib-card__actions {
    align-self: flex-end;
  }

  .lib-modal {
    padding: 10px;
  }

  .lib-modal__card {
    max-height: calc(88vh / var(--vp-zoom, 1));
  }
}
</style>
