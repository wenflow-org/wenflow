/**
 * 从 V2LearningPage.vue 拆出，职责边界：
 * - 视口高度（--vvh）与窗口尺寸兜底；
 * - 消息滚动区贴底跟随 / 回到底部 / 检查点出现时的结构图对位；
 * - 知识点浮窗的开合、锚定定位与点外收起；
 * - 阶段条上的抽屉（待自测 / 本课错题）开合状态；
 * - 「滚到某一课堂阶段」的滚动锚点与高亮。
 * 不持有会话/教学回合状态，也不改任何模板结构或样式。
 */
import { nextTick, ref, type Ref } from 'vue';
import type { LessonPhaseName } from '@/api/aiTeaching';
import { resolveVisualScale } from '@/utils/zoom';
import type { ChatMsg } from '@/views/learner/learningChat';

export interface TeachingLayoutDeps {
  /** 当前消息流：阶段滚动锚点按 `m.phase` 找目标气泡 */
  msgs: Ref<ChatMsg[]>;
  /** 知识点浮窗宽度随「列表 / 图谱」切换：延迟读取，避免与棋盘组合式函数互相前置依赖 */
  getKpView: () => 'list' | 'graph';
}

export function useTeachingLayout(deps: TeachingLayoutDeps) {
  const { msgs, getKpView } = deps;

  /* 知识点面板：原型是单列 880 无侧栏 → 头部入口打开非模态浮窗
     （列表/图谱、掌握度、进度条保留；浮窗独立滚动，不压缩消息区） */
  const kpOpen = ref(false);
  /** 浮窗左缘（相对阶段条）。入口在阶段条里的位置随阶段数/抽屉数量变化：阶段条左侧只剩
      要点时它贴左，进行中时被阶段名推到右侧；固定 left/right 都会让面板离触发点两三百像素。 */
  const kpLeft = ref<number | null>(null);
  /** 浮窗本体与入口按钮：点外收起要在「点面板/点入口」之外判定，用模板 ref 而不是 document 查询，
      组件未挂到文档树（单测）时同样成立。 */
  const kpPanel = ref<HTMLElement | null>(null);
  const kpBtn = ref<HTMLElement | null>(null);
  /** 收起知识点浮窗并把焦点还给头部入口 */
  function closeKp() {
    if (!kpOpen.value) return;
    kpOpen.value = false;
    kpBtn.value?.focus();
  }
  const KP_PANEL_WIDTH = 380;
  /** 图谱档加宽：5 个概念的长标签需要横向展开，380px 内必然压连线 */
  const KP_PANEL_GRAPH_WIDTH = 540;

  /** 面板贴着触发点展开；靠右时改为右缘对齐，并夹在阶段条内容列内，避免被滚区裁掉。 */
  function positionKp() {
    const btn = kpBtn.value;
    const bar = btn?.closest('.lessonbar') as HTMLElement | null;
    if (!btn || !bar) return;
    const btnRect = btn.getBoundingClientRect();
    const barRect = bar.getBoundingClientRect();
    const preferred = getKpView() === 'graph' ? KP_PANEL_GRAPH_WIDTH : KP_PANEL_WIDTH;
    const panelWidth = Math.min(preferred, window.innerWidth - 28);
    const pad = Number.parseFloat(getComputedStyle(bar).paddingLeft) || 14;
    let left = btnRect.left - barRect.left;
    if (left + panelWidth > barRect.width - pad) left = btnRect.right - barRect.left - panelWidth;
    kpLeft.value = Math.max(pad, Math.min(left, barRect.width - panelWidth - pad));
  }

  /** 同一条带上的两个抽屉与浮窗互斥，避免三块弹层叠在一起 */
  const gapsOpen = ref(false);
  const mistakesOpen = ref(false);

  function toggleKp() {
    if (kpOpen.value) {
      closeKp();
      return;
    }
    kpOpen.value = true;
    positionKp();
    // 同一条带上的两个抽屉与浮窗互斥，避免三块弹层叠在一起
    gapsOpen.value = false;
    mistakesOpen.value = false;
    // 打开后焦点跟进浮窗头（有列表/图谱两个 tab 与收起键）；浮窗非模态，聊天区照常可用
    void nextTick(() => {
      if (!kpOpen.value) return;
      kpPanel.value?.querySelector<HTMLElement>('.kp__head')?.focus();
    });
  }
  /* 列表 ↔ 图谱切换会改变面板宽度（watch 放在 kpView 声明之后，见图谱数据区） */
  /* 浮窗没有遮罩层了（原抽屉靠 scrim 接外部点击），点入口与浮窗之外自行收起。
     不用 focusout/blur：点聊天输入框也应收起，而输入框获得焦点时 blur 的 relatedTarget 为空。 */
  function onKpDocClick(e: MouseEvent) {
    if (!kpOpen.value) return;
    const target = e.target as Node | null;
    if (!target) return;
    if (kpPanel.value?.contains(target)) return;
    if (kpBtn.value?.contains(target)) return;
    kpOpen.value = false;
  }

  /* iOS 键盘 / 双指缩放只改 visualViewport：锁高页按可见高度收缩，输入框不被键盘盖住 */
  const vvh = ref(0);
  function syncVvh() {
    vvh.value = Math.round(window.visualViewport?.height ?? window.innerHeight);
  }
  function onVisualViewportResize() {
    syncVvh();
  }

  /** 左栏此刻是否真的在显示「本课材料」（由棋盘侧按 viewportWidth 判定），这里只提供视口宽度 */
  const viewportWidth = ref(typeof window === 'undefined' ? 0 : window.innerWidth);

  /** 检查点滚动锚点/阶段滚动高亮共用的滚动容器 */
  const scrollEl = ref<HTMLElement | null>(null);

  /* 贴底跟随：用户上翻看旧内容时暂停自动滚动（避免被持续拽回底部），
     并在滚动到底部时清除「回到底部」浮标 */
  const nearBottom = ref(true);
  function updateNearBottom() {
    const el = scrollEl.value;
    if (!el) return;
    nearBottom.value = el.scrollTop + el.clientHeight >= el.scrollHeight - 48;
  }

  async function scrollDown() {
    await nextTick();
    if (scrollEl.value) {
      scrollEl.value.scrollTop = scrollEl.value.scrollHeight;
      nearBottom.value = true;
    }
  }

  /**
   * 小测出现时不要把上一条教学结构图截成半张：
   * 滚动区高度扣掉小测卡后往往只有 400px 左右，直接钉到底会让 370px 的结构图只剩上半截。
   * 若最后一条 AI 消息带结构图，优先把结构图顶部滚到滚动区顶部（图高 < 视口时可完整显示）；
   * 没有结构图仍按原逻辑贴底。
   */
  async function revealLastTeachingBlock() {
    await nextTick();
    // Mermaid 是异步渲染的；等一帧再量高度，避免按占位空节点计算滚动位置。
    await new Promise<void>((resolve) => window.setTimeout(resolve, 320));
    const pin = () => {
      const el = scrollEl.value;
      if (!el) return;
      // 白板图（.teaching-figure，figures 通道）与 mermaid 结构图一样会撑高消息区，
      // 小测卡压短滚动区时都该完整露出（2026-10-31 用户走查：只顾了 mermaid 漏了白板）。
      const visuals = el.querySelectorAll<HTMLElement>('.msg--ai .teaching-diagram, .msg--ai .teaching-figure');
      const visual = visuals[visuals.length - 1];
      if (!visual) {
        el.scrollTop = el.scrollHeight;
        nearBottom.value = true;
        return;
      }
      const elRect = el.getBoundingClientRect();
      const visualRect = visual.getBoundingClientRect();
      /* rect 差值是视觉 px，scrollTop 是逻辑 px：≥1600 视口 .v2-page 有 zoom，
         直接相加会把目标滚过头 (zoom-1)×距离，图顶反而被裁。 */
      const pageZoom = resolveVisualScale(el) || 1;
      const visualTop = (visualRect.top - elRect.top) / pageZoom + el.scrollTop;
      el.scrollTop = Math.max(0, Math.min(visualTop - 8, el.scrollHeight - el.clientHeight));
      nearBottom.value = false;
    };
    await nextTick();
    pin();
    // Mermaid 可能在 320ms 后才把 SVG 高度撑开；高度变化会把刚算好的目标顶偏，再量一次。
    // globalThis 而非 window：900ms 定时器可能在 node 环境的挂载测试收尾后才 resolve，
    // window 直用会以游离 unhandled rejection 打红整轮 vitest（#495 实证）。
    await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 900));
    pin();
  }

  function jumpToBottom() {
    scrollDown();
  }

  /* 阶段滚动锚点：阶段条点击把对应该阶段的第一条消息带回视野，并短暂高亮 */
  const highlightedMsgId = ref<string | null>(null);
  let highlightTimer = 0;
  function scrollToPhase(phase: LessonPhaseName) {
    const targetMsg = msgs.value.find((m) => m.phase === phase);
    if (!targetMsg?.id || !scrollEl.value) return;
    const container = scrollEl.value;
    const targetEl = container.querySelector<HTMLElement>(`[data-msg-id="${targetMsg.id}"]`);
    if (!targetEl) return;
    const elRect = container.getBoundingClientRect();
    const rect = targetEl.getBoundingClientRect();
    const scale = resolveVisualScale(container) || 1;
    const top = (rect.top - elRect.top) / scale + container.scrollTop - 12;
    container.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    highlightedMsgId.value = targetMsg.id;
    window.clearTimeout(highlightTimer);
    highlightTimer = window.setTimeout(() => {
      highlightedMsgId.value = null;
    }, 1500);
  }

  const layout = {
    kpOpen, kpLeft, kpPanel, kpBtn, closeKp, positionKp, toggleKp, onKpDocClick,
    gapsOpen, mistakesOpen,
    vvh, syncVvh, onVisualViewportResize, viewportWidth,
    scrollEl, nearBottom, updateNearBottom, scrollDown, revealLastTeachingBlock, jumpToBottom,
    highlightedMsgId, scrollToPhase,
  };
  return layout;
}

export type TeachingLayout = ReturnType<typeof useTeachingLayout>;
