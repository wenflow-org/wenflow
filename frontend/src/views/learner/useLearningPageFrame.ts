/**
 * 课堂页「视图骨架」域（`V2LearningPage.vue` 拆分第 1 块的前半，2026-12-15）。
 *
 * 这一层只做「容器 + 消息流 + 板书 + 材料 + 弹层」的视图接线：
 * - 消息流：`pushMsg`（补 id / 阶段与段号）与 mermaid 占位渲染的节流；
 * - 布局与滚动：`useTeachingLayout`（视口锁高、贴底判定、阶段定位、知识点浮窗几何）；
 * - 板书与材料：`useClassroomBoard`（一等 board 状态、左栏材料让位、图谱按需加载）；
 * - 教师补充材料弹层与卡点 chip 增量。
 *
 * 不读会话、不结算、不判定完课——那些在 `useLearningPageStage` 与更晚的域里。
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useIsDark } from '@/composables/useIsDark';
import { useTeachingLayout } from '@/composables/learning/useTeachingLayout';
import { useClassroomBoard } from '@/composables/learning/useClassroomBoard';
import { useLearningMessageRender } from './useLearningMessageRender';
import { readMaterialSection } from '@/api/materials';
import { plainMessageHtmlWithMermaid } from '@/utils/messageMarkdown';
import type { ChatMsg, ChatSupplement } from './learningChat';
import type { LearningPageRuntime } from './learningPageRuntime';

export function useLearningPageFrame(rt: LearningPageRuntime) {
  const { msgs, lessonPhase, pathId, knowledgePoints, visualZoom, resumedNotice } = rt;

  const isDark = useIsDark();
  const { htmlFor, onCodeCopy, scheduleMermaidRender, disposeMermaid } = useLearningMessageRender();

  /** 教学配图放大层：窄屏列宽会把图压到 ~160px，点击看原图 */
  function openVisualZoom(img: { url: string; caption?: string | null }) {
    visualZoom.value = { url: img.url, caption: img.caption ?? null };
  }

  // mermaid 占位渲染：等消息内容稳定 300ms 后再跑（见文件上方 scheduleMermaidRender）。
  // 必须放在 msgs 声明之后：watch 的 getter 会同步求值，提前注册会撞上 TDZ。
  watch(
    () => msgs.value.map((m) => `${m.id}:${String(m.text || '').length}`).join('|'),
    scheduleMermaidRender,
    { flush: 'post' }
  );
  let msgSeq = 0;
  function pushMsg(m: ChatMsg): ChatMsg {
    const withId: ChatMsg = {
      ...m,
      id: m.id ?? `lm_${Date.now().toString(36)}_${++msgSeq}`,
      phase: m.phase ?? lessonPhase.value?.phase,
      segment: m.segment ?? lessonPhase.value?.segment,
    };
    msgs.value.push(withId);
    return withId;
  }

  /* 知识点浮窗宽度随「列表 / 图谱」切换；组合式函数延迟读取，避免与棋盘组合式函数互相前置依赖 */
  let kpViewRef: { value: 'list' | 'graph' } | null = null;
  const {
    kpOpen, kpLeft, kpPanel, kpBtn, closeKp, positionKp, toggleKp, onKpDocClick,
    gapsOpen, mistakesOpen,
    vvh, syncVvh, onVisualViewportResize, viewportWidth,
    scrollEl, nearBottom, updateNearBottom, scrollDown, revealLastTeachingBlock, jumpToBottom,
    highlightedMsgId, scrollToPhase,
  } = useTeachingLayout({
    msgs,
    getKpView: () => kpViewRef?.value ?? 'list',
  });

  /* CL-02（2027-01-01 走查）：恢复条吸顶时不能压住 sticky 的课堂阶段条。阶段条高度随视口与
     换行变化（实测 390→45px、768→53px、2560→46px），CSS 里没有可靠变量可引用，这里量出
     真实高度写到滚动容器的 --resume-sticky-top，供 workspace-a.css 的 top 使用；没有阶段条
     时归 0。滚动区尺寸变化（阶段条出现/换行、视口变化）与恢复条出现时都重算一次。 */
  let scrollBoxObserver: ResizeObserver | null = null;
  function syncResumeStickyTop(): void {
    const el = scrollEl.value;
    if (!el) return;
    const bar = Array.from(el.children).find(
      (child): child is HTMLElement => child instanceof HTMLElement && child.classList.contains('lessonbar')
    );
    const h = bar ? Math.round(bar.getBoundingClientRect().height) : 0;
    el.style.setProperty('--resume-sticky-top', `${h}px`);
  }
  watch(scrollEl, (el, prev) => {
    scrollBoxObserver?.disconnect();
    scrollBoxObserver = null;
    if (prev) prev.style.removeProperty('--resume-sticky-top');
    if (!el) return;
    syncResumeStickyTop();
    if (typeof ResizeObserver !== 'undefined') {
      scrollBoxObserver = new ResizeObserver(syncResumeStickyTop);
      scrollBoxObserver.observe(el);
    }
  }, { flush: 'post' });
  watch(resumedNotice, () => { void nextTick(syncResumeStickyTop); }, { flush: 'post' });
  onBeforeUnmount(() => {
    scrollBoxObserver?.disconnect();
    scrollBoxObserver = null;
  });

  function registerKpBtn(el: unknown): void {
    kpBtn.value = el instanceof HTMLElement ? el : null;
  }
  function registerKpPanel(el: unknown): void {
    kpPanel.value = el instanceof HTMLElement ? el : null;
  }

  function onWindowResize() {
    viewportWidth.value = window.innerWidth;
    /* 锁高页高只跟 visualViewport 走。个别环境（分屏/桌面缩放/无头视口切换）只发
       window.resize、不发 visualViewport.resize，--vvh 会停在挂载时的高度：整页比视口高，
       输入区被顶到折叠线以下。window.resize 兜底重算一次，值仍取 visualViewport（有键盘时
       拿到的是键盘上方可见高度）。 */
    syncVvh();
  }

  /** 教师补充材料弹层（批次 E）：点卡片看原文窗口（章节取回，失败回退摘要）。 */
  const supplementPreview = ref<{ open: boolean; loading: boolean; title: string; text: string }>({
    open: false, loading: false, title: '', text: '',
  });
  /** 补充资料弹层：关闭键在子组件内，打开后通过暴露的 focusClose 交还焦点 */
  const supplementModal = ref<{ focusClose: () => void } | null>(null);
  /** 焦点管理：打开前记住触发元素，关闭时归还——键盘用户按 Esc 关掉弹层后不被丢在文档顶部 */
  let supplementReturnFocus: HTMLElement | null = null;
  async function openSupplement(supplement: ChatSupplement): Promise<void> {
    supplementReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    supplementPreview.value = { open: true, loading: true, title: supplement.title, text: '' };
    // 聚焦关闭键：Esc/Enter 都能立刻关掉弹层（Esc 走页面级 onPageKeydown 的弹层分支）
    await nextTick();
    supplementModal.value?.focusClose();
    try {
      const section = await readMaterialSection(supplement.materialId, {});
      supplementPreview.value.text = String(section?.excerpt || supplement.excerpt || '') || '（正文为空）';
    } catch {
      supplementPreview.value.text = String(supplement.excerpt || '') || '读取失败，请稍后重试。';
    } finally {
      supplementPreview.value.loading = false;
    }
  }
  function closeSupplement(): void {
    supplementPreview.value.open = false;
    supplementReturnFocus?.focus();
    supplementReturnFocus = null;
  }
  /**
   * 卡点条只在出现「没见过的新卡点」时展示一次，且只展示新增部分。
   * 后端的 confusionPoints 会逐轮累积/改写，旧口径只和紧邻上一条比对，
   * 内容稍有变化就再挂一条（真课实测：几乎每条老师消息都带，像坏了一样）。
   * 现在与前面**所有**消息的卡点并集比对取差集：差集为空 → 隐藏。
   */
  /** 卡点相似度：字符二元组（bigram）Jaccard。措辞级去重会漏掉同义改写
   *  （"时间长度未经校准" vs "时长未确认"零字符串交集但语义相同），
   *  bigram 重叠 ≥0.5 视为同一卡点的改写，不再重复挂 chip（基线 31 格实测连续 4 轮刷屏）。 */
  function confusionSimilar(a: string, b: string): boolean {
    const norm = (s: string) => s.replace(/[\s，。、「」『』""''？！?!,.:：;；的了吗呢吧啊地得]/g, '');
    const x = norm(a); const y = norm(b);
    if (!x || !y) return false;
    if (x.includes(y) || y.includes(x)) return true;
    const grams = (s: string) => {
      const set = new Set<string>();
      for (let k = 0; k < s.length - 1; k++) set.add(s.slice(k, k + 2));
      return set;
    };
    const gx = grams(x); const gy = grams(y);
    if (!gx.size || !gy.size) return x === y;
    let inter = 0;
    for (const g of gx) if (gy.has(g)) inter++;
    return inter / (gx.size + gy.size - inter) >= 0.5;
  }
  /** 卡点增量一次性预计算（下标与 msgs 对齐，空数组 = 无新增不挂 chip）。
   *  旧实现 showConfusionAt/confusionDeltaAt 在模板里逐条调用，每条都要与前面
   *  所有消息的卡点并集做 bigram 相似度比对（O(n²)），流式期间每次重渲染都全量重算。
   *  computed 只在 msgs 变化时算一遍，模板按 v-for 索引直接取用。 */
  const confusionDeltas = computed<string[][]>(() => {
    const seen: string[] = [];
    return msgs.value.map((m) => {
      const cur = Array.isArray(m.confusion) ? m.confusion.map(String) : [];
      // 当前条目若与历史任一卡点相似 → 视为同一卡点的改写，不计为新增
      const fresh = cur.filter((item) => !seen.some((prev) => confusionSimilar(item, prev)));
      for (const item of cur) seen.push(item);
      return fresh;
    });
  });
  /**
   * 快捷回复的显示文案（2026-11-11 实机走查，2026-11-25 再修）：
   * - 服务端旧数据可能把长标签截成「先讲「同一问题下两…」」——带省略号的残词绝不能
   *   原样作为用户消息发出去（实机事故：学生发了「先讲「同一问题下两…」」，而屏幕上
   *   从未出现过这个概念）。展示压成动作名，发送改写成「这一回合」。
   * - 完整但过长的概念名只在展示侧压缩，title 保留原文，发送仍用全文。
   */
  function replyLabel(text: string): string {
    const t = String(text || '').trim();
    if (/…|\.{3}/.test(t)) {
      if (/^先讲/.test(t)) return '先讲这一条';
      if (/^拿/.test(t)) return '拿它练一小步';
      if (/^回顾/.test(t)) return '回顾上次的内容';
    }
    const quoted = t.match(/^(先讲|拿|让我先判断)「([^」]+)」(.*)$/);
    if (quoted && quoted[2].length > 8) {
      return `${quoted[1]}「${quoted[2].slice(0, 8)}…」${quoted[3]}`;
    }
    return t;
  }

  const {
    boardOpen, boardQuizExpanded, boardFocusSegment, boardZoomWidth,
    currentBoardState, boardPayloadToFigure, currentBoard,
    openingMaterial, openingMaterialExpanded, materialRailExpanded,
    isShortOpeningMaterial, isLongOpeningMaterial, hasSideRail,
    inlineFigures,
    kpView, graphNodes, graphEdges, graphMeta, graphLoading, graphError, kpSelected,
    kpGraphTheme, kpHighlightIds, onKpViewKeydown, switchKpToGraph,
  } = useClassroomBoard({ msgs, lessonPhase, isDark, pathId, knowledgePoints });
  kpViewRef = kpView;
  /** 左栏此刻是否真的在显示「本课材料」（宽屏 ≥1200 时 .boardrail 才 display:flex）。
      用它决定开场气泡里要不要再贴一份——同屏两份同一段材料，且一份完整一份被截。 */
  const railShowsMaterial = computed(() => !!openingMaterial.value && viewportWidth.value >= 1200);
  watch([openingMaterial, currentBoard], ([mat], [prevMat]) => {
    if (mat !== prevMat) {
      openingMaterialExpanded.value = false;
      materialRailExpanded.value = isShortOpeningMaterial.value;
    }
  }, { immediate: true });
  /* 板书一出现就把材料收起（2026-12-05 走查）：两块同时展开时左栏被上下对半切，
     材料那块被挤成一条窄滚动窗——第一行对话滚没了、末行还半截被切。
     板书才是这一屏的对照物，材料让位；顶栏「材料」一点就回来。 */
  watch(currentBoard, (board, prev) => {
    if (board && !prev) materialRailExpanded.value = false;
  });
  /* 列表 ↔ 图谱切换会改变面板宽度：开着的时候重新夹一次位置，避免加宽后右缘越界 */
  watch(kpView, () => {
    if (kpOpen.value) void nextTick(positionKp)
  })

  const formatMessage = (text: string) => plainMessageHtmlWithMermaid(text);

  return {
    /* 消息流 */
    pushMsg, confusionDeltas, replyLabel, formatMessage,
    /* 滚动与视口 */
    scrollEl, nearBottom, updateNearBottom, scrollDown, revealLastTeachingBlock, jumpToBottom,
    highlightedMsgId, scrollToPhase, vvh, syncVvh, onVisualViewportResize, viewportWidth,
    onWindowResize,
    /* 知识点浮窗 */
    kpOpen, kpLeft, kpPanel, kpBtn, closeKp, positionKp, toggleKp, onKpDocClick,
    gapsOpen, mistakesOpen, kpView, graphNodes, graphEdges, graphMeta, graphLoading, graphError,
    kpSelected, kpGraphTheme, kpHighlightIds, onKpViewKeydown, switchKpToGraph,
    registerKpBtn, registerKpPanel,
    /* 板书与材料 */
    boardOpen, boardQuizExpanded, boardFocusSegment, boardZoomWidth,
    currentBoardState, boardPayloadToFigure, currentBoard,
    openingMaterial, openingMaterialExpanded, materialRailExpanded,
    isShortOpeningMaterial, isLongOpeningMaterial, hasSideRail, railShowsMaterial, inlineFigures,
    /* 补充材料弹层与图片放大 */
    supplementPreview, supplementModal, openSupplement, closeSupplement, openVisualZoom,
    /* 消息渲染 */
    htmlFor, onCodeCopy, scheduleMermaidRender, disposeMermaid,
  };
}

export type LearningPageFrame = ReturnType<typeof useLearningPageFrame>;
