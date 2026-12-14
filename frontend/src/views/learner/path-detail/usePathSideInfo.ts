/**
 * 路径详情页「路径说明」弹层：学习资料、引用阅读器、设计意图、调整历史入口。
 *
 * 从 V2LearningPathDetail.vue 拆出；资料章节口径、引用去重、全文阅读定位
 * 与 focus/缩放补偿均保持原实现。
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { readMaterial } from '@/api/materials';
import { dedupeMaterialRefs, materialHeadingListOf, normalizeMaterialMarkdown } from '@/utils/materialText';
import { plainMessageHtml } from '@/utils/messageMarkdown';
import { resolveVisualScale } from '@/utils/zoom';
import { TASK_REF_LIMIT } from '@/views/learner/path-detail/pathDetailView';
import type { PathDetailRecord, PathMaterialRef, PathMaterialSummary, PathSceneSummary } from '@/views/learner/path-detail/types';

interface SideInfoDeps {
  path: Readonly<{ value: PathDetailRecord | null }>;
  lineageHasAdjustment: Readonly<{ value: boolean }>;
}

export function usePathSideInfo(deps: SideInfoDeps) {
  const { path, lineageHasAdjustment } = deps;

  /* ---------- 学习资料 ---------- */
  const pathMaterials = computed<PathMaterialSummary[]>(() => {
    const list = path.value?.materials;
    return Array.isArray(list) ? list : [];
  });
  /** 章节名列表：与「资料库」卡片同一口径。
   *  路径生成时快照的是 prompt sections（按块），不能直接拿长度当章节数；
   *  后端按 materialId 回填 chapterHeadings 后，这里统一清洗、去重、滤掉英文抓取标题。 */
  function materialChapters(material: PathMaterialSummary): string[] {
    const fromAnchors = materialHeadingListOf(material?.chapterHeadings);
    if (fromAnchors.length) return fromAnchors;
    // 资料库记录已删除时，用资料理解摘要的 toc 兜底；再不行才退回 prompt sections。
    const fromToc = materialHeadingListOf((material?.brief?.toc || []).map((entry) => entry?.title));
    if (fromToc.length) return fromToc;
    const fromSections = materialHeadingListOf((material?.sections || []).map((section) => section?.title));
    return fromSections;
  }
  const refLabel = (ref: PathMaterialRef): string => {
    // 联网引用（materialId=null）：亮出处域名，而不是哑禁用
    if (!ref?.materialId) {
      const domain = webRefDomain(String(ref?.sourceUrl || ''));
      return domain ? `网络资料：${domain}` : '网络资料';
    }
    const label = String(ref?.sectionTitle || ref?.quote || '').trim();
    return label.length > 18 ? `${label.slice(0, 18)}…` : (label || '资料');
  };

  /** 联网引用按钮是否可点：本地附件点开看章节原文；联网资料跳原文链接；都没有才禁用。 */
  const refClickable = (ref: PathMaterialRef): boolean => !!(ref?.materialId || ref?.sourceUrl);

  const refTitle = (ref: PathMaterialRef): string => {
    if (ref?.materialId) return '查看原文';
    if (ref?.sourceUrl) return String(ref.sourceUrl);
    return String(ref?.quote || '网络资料');
  };

  function webRefDomain(url: string): string {
    if (!url) return '';
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch {
      return '';
    }
  }

  const materialPreview = ref<{
    open: boolean; loading: boolean; title: string; sectionTitle: string; quote: string;
  }>({ open: false, loading: false, title: '', sectionTitle: '', quote: '' });

  /**
   * 同一章节会被后端切成多个文本切片（实测「公文种类」在同一条任务下挂 3 个），
   * 直接遍历 materialRefs 会连排三颗同名引用。去重规则见 dedupeMaterialRefs
   * （按章节身份，不按引文）——2026-11-06 走查 图1/2/3 的实测根因。
   */
  const materialRefsOf = (node: { materialRefs?: PathMaterialRef[] | null }): PathMaterialRef[] => dedupeMaterialRefs(node?.materialRefs);

  /** 任务行只常驻前两条引用，其余收进 +N（悬浮显示章节名）：一张卡挂四五条引用会挤成两行 */
  const visibleRefs = (node: { materialRefs?: PathMaterialRef[] | null }): PathMaterialRef[] => materialRefsOf(node).slice(0, TASK_REF_LIMIT);
  const hiddenRefs = (node: { materialRefs?: PathMaterialRef[] | null }): PathMaterialRef[] => materialRefsOf(node).slice(TASK_REF_LIMIT);

  /* ---------- 全文阅读弹窗（2026-11-06 走查 图6） ---------- */
  const activeMaterialRef = ref<PathMaterialRef | null>(null);
  const reader = ref<{ open: boolean; loading: boolean; title: string; section: string; html: string; error: string }>({
    open: false, loading: false, title: '', section: '', html: '', error: '',
  });

  /**
   * 「点开查看引用」：只把用户点的那一条摆出来（章节名 + 精引文），不再在侧栏里
   * 拉全文——全文由 openMaterialReader 打开阅读弹窗（2026-11-06 走查 图3/4）。
   * 联网资料（materialId=null）没有可读原文，直接开外链。
   */
  const openMaterialRef = (ref: PathMaterialRef) => {
    if (!ref?.materialId) {
      const url = String(ref?.sourceUrl || '');
      if (url) window.open(url, '_blank', 'noopener');
      return;
    }
    activeMaterialRef.value = ref;
    materialPreview.value = {
      open: true,
      loading: false,
      title: String(ref.sectionTitle || '资料原文'),
      sectionTitle: String(ref.sectionTitle || ''),
      quote: String(ref.quote || ''),
    };
    sideOpen.value = true;
  };

  function closeMaterialReader() {
    reader.value = { open: false, loading: false, title: '', section: '', html: '', error: '' };
  }

  /** 打开全文并滚到当前引用那一章：先按章节标题找标题节点，找不到再退回按引文首句定位 */
  async function openMaterialReader() {
    const ref = activeMaterialRef.value;
    const materialId = ref?.materialId ? String(ref.materialId) : '';
    reader.value = {
      open: true,
      loading: !!materialId,
      title: String(ref?.sectionTitle || '资料原文'),
      section: String(ref?.sectionTitle || ''),
      html: '',
      error: materialId ? '' : '这份资料没有可读取的原文，请点引用直接打开来源页。',
    };
    await nextTick();
    document.querySelector<HTMLElement>('.reader__card')?.focus();
    if (!materialId) return;
    try {
      const material = await readMaterial(materialId);
      const normalized = normalizeMaterialMarkdown(material?.markdown || '');
      reader.value.html = normalized ? plainMessageHtml(normalized) : '';
      if (!reader.value.html) reader.value.error = '正文为空';
    } catch (error) {
      const message = typeof error === 'object' && error !== null && 'message' in error
        ? String((error as { message?: unknown }).message || error)
        : String(error);
      reader.value.error = `读取失败：${message}`;
    } finally {
      reader.value.loading = false;
    }
    await nextTick();
    scrollReaderToSection();
  }

  function scrollReaderToSection() {
    const body = document.querySelector<HTMLElement>('.reader__body');
    if (!body) return;
    const wanted = String(reader.value.section || '').replace(/\s+/g, '');
    if (!wanted) return;
    const nodes = Array.from(body.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,p,li'));
    const hit = nodes.find((el) => (el.textContent || '').replace(/\s+/g, '').includes(wanted));
    if (hit) hit.scrollIntoView({ block: 'start', behavior: 'auto' });
  }

  function onReaderKey(e: KeyboardEvent) {
    if (e.key === 'Escape') closeMaterialReader();
  }
  watch(() => reader.value.open, (open) => {
    if (open) window.addEventListener('keydown', onReaderKey);
    else window.removeEventListener('keydown', onReaderKey);
  });
  onBeforeUnmount(() => window.removeEventListener('keydown', onReaderKey));

  const openMaterial = ref<number | null>(null);

  /* ---------- 设计意图 ---------- */
  const sceneSummary = computed<PathSceneSummary | string | null>(() => {
    const s = path.value?.sceneSummary;
    if (!s) return null;
    if (typeof s === 'string') return s;
    if (typeof s !== 'object') return null;
    return s;
  });

  const sceneSummaryTitle = computed(() => {
    const s = sceneSummary.value;
    if (!s) return '';
    return typeof s === 'string' ? s : (s.title || s.summary || s.intent || '');
  });

  const sceneRows = computed(() => {
    const s = sceneSummary.value;
    if (!s || typeof s === 'string') return [];
    const rows: Array<{ label: string; value: string }> = [];
    // 2026-11-25 走查：删掉「预计产出」（与 hero「完成本路径后」同源）和「目标状态」
    // （同一件事的第三种说法）——首屏不再复读三遍；设计意图只保留原始问题与背景约束。
    // 规划焦点（confirmedProposal.keyStages）与阶段列表重复，也不再展示。
    if (s.timeBudget) rows.push({ label: '时间预算', value: String(s.timeBudget) });
    if (s.timeHorizon) rows.push({ label: '时间跨度', value: String(s.timeHorizon) });
    return rows;
  });

  /** 问题背景（问题原文 realProblem）：默认折叠；标题已是同一段时不再重复展示 */
  const bgExpanded = ref(false);
  /** 设计意图卡：默认仍收起（列表页预览态可读）；打开「路径说明」弹层时自动展开。 */
  const intentOpen = ref(false);
  /** 「路径说明」弹层（2026-11-25 单栏化）：默认关闭，主列不再常驻右栏。 */
  const sideOpen = ref(false);
  /** 记录打开弹层前的焦点元素：关闭时归还，键盘用户不会落回 body。 */
  let lastFocused: HTMLElement | null = null;
  /** 弹层被 Teleport 到 body，脱离了 .v2-page 的 zoom 上下文；
      不补缩放的话 4K 档位下弹层字号/间距会比页面小一圈（实测 1.3 档差 30%）。 */
  const sideZoom = ref(1);
  function syncSideZoom() {
    const page = typeof document !== 'undefined'
      ? document.querySelector('.v2-page') as HTMLElement | null
      : null;
    const scale = (page && resolveVisualScale(page)) || 1;
    sideZoom.value = Math.round(scale * 100) / 100;
  }
  const hasSideInfo = computed(() => !!sceneSummary.value
    || pathMaterials.value.length > 0
    || lineageHasAdjustment.value);
  function openSideModal() {
    syncSideZoom();
    lastFocused = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
    sideOpen.value = true;
  }
  function closeSideModal() {
    sideOpen.value = false;
    nextTick(() => lastFocused?.focus());
  }
  const sceneProblemBackground = computed(() => {
    const s = sceneSummary.value;
    if (!s || typeof s === 'string') return '';
    const bg = typeof s.problemBackground === 'string' ? s.problemBackground.trim() : '';
    return bg && bg !== sceneSummaryTitle.value ? bg : '';
  });

  watch(sceneProblemBackground, () => { bgExpanded.value = false; });
  /** 弹层是「路径说明」的次级入口：打开时直接展示设计意图正文，不让用户再点一次。 */
  watch(sideOpen, (open) => {
    if (open) {
      intentOpen.value = true;
      bgExpanded.value = false;
    }
  });

  /* 收起态摘要（2026-11-11 走查）：只复述已有内容，不写「点击展开」这类操作说明。
     有结构化字段时报字段名；只有标题/背景时退回标题本身。 */
  const intentPreview = computed(() => {
    const labels = sceneRows.value.map((row) => row.label);
    if (labels.length) return `设计依据：${labels.join('、')}`;
    return sceneSummaryTitle.value || '';
  });

  return {
    pathMaterials,
    materialChapters,
    refLabel,
    refClickable,
    refTitle,
    materialPreview,
    materialRefsOf,
    visibleRefs,
    hiddenRefs,
    openMaterial,
    activeMaterialRef,
    reader,
    openMaterialRef,
    closeMaterialReader,
    openMaterialReader,
    scrollReaderToSection,
    sceneSummary,
    sceneSummaryTitle,
    sceneRows,
    bgExpanded,
    intentOpen,
    sideOpen,
    sideZoom,
    syncSideZoom,
    hasSideInfo,
    openSideModal,
    closeSideModal,
    sceneProblemBackground,
    intentPreview,
  };
}

export type PathSideInfo = ReturnType<typeof usePathSideInfo>;
