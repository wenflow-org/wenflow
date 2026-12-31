/**
 * 从 V2LearningPage.vue 拆出，职责边界：
 * - 整课板书状态（后端一等 board 状态 + 对话流回退）、板书放大层与灯箱可用宽；
 * - 左栏「本课材料」与板书的让位/开合（含宽度断点判定）；
 * - 知识点浮窗里的「列表 / 图谱」切换、图谱按需加载与高亮；
 * - 小测作答期间板书暂收。
 * 不负责消息收发、会话初始化或滚动；模板结构、类名与样式全部保持原样。
 */
import { computed, ref, type Ref } from 'vue';
import { learningAPI } from '@/api/learning';
import type { StudentBoardPayload, TeachingFigurePayload, LessonPhaseSummary } from '@/api/aiTeaching';
import type { MkGraphEdge, MkGraphNode } from '@/components/mk/MkGraph.vue';
import { onTabRowKeydown } from '@/utils/rovingTablist';
import { isInteractiveBoardV1 } from '@/utils/interactiveBoardMath';
import { resolveVisualScale } from '@/utils/zoom';
import type { ChatMsg, TeachingFigure } from '@/views/learner/learningChat';

function isInlineInteractiveFigure(fig: TeachingFigure | null | undefined): boolean {
  if (!fig || fig.kind !== 'visual-canvas') return false;
  const spec = fig.spec as Record<string, unknown> | undefined;
  return isInteractiveBoardV1(spec?.interactiveBoard);
}

export interface ClassroomBoardDeps {
  msgs: Ref<ChatMsg[]>;
  lessonPhase: Ref<LessonPhaseSummary | null>;
  isDark: Ref<boolean>;
  pathId: Ref<string>;
  knowledgePoints: { value: unknown };
}

export function useClassroomBoard(deps: ClassroomBoardDeps) {
  const { msgs, lessonPhase, isDark, pathId, knowledgePoints } = deps;

  /* 板书放大层（常驻入口在顶部阶段条） */
  const boardOpen = ref(false);
  /* 小测作答期间板书暂收（用户在左栏点「展开对照」才展开） */
  const boardQuizExpanded = ref(false);

  /** 板书高亮：建构阶段当前段号（1 基）；其它阶段为 null（不亮） */
  const boardFocusSegment = computed<number | null>(() => {
    const summary = lessonPhase.value;
    const segment = Number(summary?.segment);
    return summary?.phase === 'build' && Number.isInteger(segment) && segment > 0 ? segment : null;
  });

  /** 灯箱里对照表的可用宽（px）：让「卡内竖排」的板在放大后回到完整横表。
      96vw 扣掉面板内衬（两侧各 8px）与弹窗边距（16px × 2），再折回 zoom 前逻辑 px。 */
  const boardZoomWidth = computed(() => {
    if (typeof window === 'undefined') return 0;
    const zoom = resolveVisualScale(document.querySelector('.v2-page') as HTMLElement | null) || 1;
    return Math.max(320, Math.round((window.innerWidth * 0.96 - 48) / zoom));
  });

  /**
   * 整课板书：优先使用后端随回合/详情下发的一等 `board` 状态（保证师生同板）；
   * 若历史会话未下发 `board`，再回退扫描对话流里最后一块 `board: true` 的图。
   */
  const currentBoardState = ref<TeachingFigure | null>(null);
  function boardPayloadToFigure(board: StudentBoardPayload | null | undefined): TeachingFigure | null {
    if (!board || !board.spec || typeof board.spec !== 'object') return null;
    return {
      engine: 'svg',
      kind: board.kind,
      ...(board.title ? { caption: board.title } : {}),
      spec: board.spec,
      board: true,
      /* 板版本必须随图透传：顶栏「板书」角的蓝点靠它判「这块板我读过没有」。
         此前这里只搬 kind/spec，一到页面就只剩对象引用——每轮 r.board 重赋值都
         被读成「有新内容」，蓝点一路虚报（2026-12-23 用户走查实测 Turn 2–7 全亮）。 */
      ...(Number.isFinite(Number(board.revision)) ? { boardRevision: Number(board.revision) } : {}),
    };
  }
  const currentBoardIndex = computed(() => {
    for (let i = msgs.value.length - 1; i >= 0; i -= 1) {
      const figures = msgs.value[i].figures;
      if (Array.isArray(figures) && figures.some((f) => f.board === true)) return i;
    }
    return -1;
  });
  const rawBoard = computed(() => {
    if (currentBoardState.value) return currentBoardState.value;
    const index = currentBoardIndex.value;
    if (index < 0) return null;
    return msgs.value[index].figures?.find((f) => f.board === true) ?? null;
  });
  const currentBoard = computed(() =>
    isInlineInteractiveFigure(rawBoard.value) ? null : rawBoard.value
  );
  const lastAiIndex = computed(() => {
    for (let i = msgs.value.length - 1; i >= 0; i -= 1) {
      if (msgs.value[i].role === 'ai') return i;
    }
    return -1;
  });

  /** 开场材料卡（2026-11-27）：材料从老师气泡里拆出来，作为独立引用卡渲染。 */
  const openingMaterial = ref<{ title?: string; text: string } | null>(null);
  const openingMaterialExpanded = ref(false);
  const materialRailExpanded = ref(true);
  const isShortOpeningMaterial = computed(() => (openingMaterial.value?.text.length ?? 0) <= 320);
  /* 旧资料正文（开场材料）可能是整章教材：>320 字时给限高滚动容器 + 可聚焦区域，
     不再在气泡/左栏里无限铺成一面文字墙。 */
  const isLongOpeningMaterial = computed(() => !isShortOpeningMaterial.value);
  const hasSideRail = computed(() => !!(currentBoard.value || openingMaterial.value));

  /** 内联到消息下的图：板书只留最新一块；interactive-board/v1 归入对话流（挂在最后一条 AI 消息下） */
  function inlineFigures(m: ChatMsg, mi: number): TeachingFigurePayload[] {
    const figures = Array.isArray(m.figures) ? m.figures : [];
    const base = (
      currentBoardIndex.value < 0 || mi === currentBoardIndex.value
        ? figures
        : figures.filter((f) => f.board !== true)
    ).filter((f) => !(f.board === true && isInlineInteractiveFigure(f as TeachingFigure)));
    if (!isInlineInteractiveFigure(rawBoard.value) || mi !== lastAiIndex.value || !rawBoard.value) {
      return base;
    }
    const board = rawBoard.value;
    const boardSpec = board.spec as Record<string, unknown> | undefined;
    const boardInteractive = boardSpec?.interactiveBoard as Record<string, unknown> | undefined;
    const targetKind = String(boardInteractive?.kind || '');
    const targetTitle = String(boardInteractive?.title || board.caption || '');
    const alreadyPresent = base.some((f) => {
      if (!isInlineInteractiveFigure(f as TeachingFigure)) return false;
      const spec = f.spec as Record<string, unknown> | undefined;
      const interactive = spec?.interactiveBoard as Record<string, unknown> | undefined;
      return (
        String(interactive?.kind || '') === targetKind &&
        String(interactive?.title || f.caption || '') === targetTitle
      );
    });
    if (alreadyPresent) return base;
    return [...base, { ...board, board: false }];
  }

  /** 左栏此刻是否真的在显示「本课材料」（宽屏 ≥1200 时 .boardrail 才 display:flex）。
      用它决定开场气泡里要不要再贴一份——同屏两份同一段材料，且一份完整一份被截。
      判定放在主 SFC（与 viewportWidth/开场材料同处），本组合式函数只提供 openingMaterial。 */

  /* ---------- 知识点图谱（列表/图谱切换；图谱按需加载，只取当前路径） ---------- */
  const kpView = ref<'list' | 'graph'>('list');
  const graphNodes = ref<MkGraphNode[]>([]);
  const graphEdges = ref<MkGraphEdge[]>([]);
  const graphMeta = ref<{ nodeCount: number; edgeCount: number; totalConcepts: number; truncated: boolean } | null>(null);
  const graphLoading = ref(false);
  const graphError = ref('');
  /** 画布点选的概念（图谱视图底部补一行掌握度读数） */
  const kpSelected = ref<MkGraphNode | null>(null);
  const kpGraphTheme = computed<'light' | 'dark'>(() => (isDark.value ? 'dark' : 'light'));
  /** 高亮的本节知识点：按概念名匹配图节点（后端 KP 只有 name/status/progress）。 */
  const kpHighlightIds = computed(() => {
    // 知识点的写入方（会话/回合载荷）仍是宽形状，这里按数组收窄后再读 name
    const points = Array.isArray(knowledgePoints.value)
      ? (knowledgePoints.value as Array<Record<string, unknown>>)
      : [];
    const names = new Set(
      points
        .map((kp) => String(kp.name || '').replace(/\s+/g, ' ').trim())
        .filter(Boolean)
    );
    if (!names.size) return [];
    return graphNodes.value
      .filter((node) => names.has(String(node.label || '').replace(/\s+/g, ' ').trim()))
      .map((node) => node.id);
  });
  /**
   * 知识点视图两枚页签：方向键在行内切换（图谱按需加载仍走 switchKpToGraph） */
  function onKpViewKeydown(e: KeyboardEvent): void {
    onTabRowKeydown(e, (i) => {
      if (i === 0) kpView.value = 'list';
      else void switchKpToGraph();
    });
  }

  async function switchKpToGraph() {
    kpView.value = 'graph';
    if (graphNodes.value.length || graphLoading.value) return;
    graphLoading.value = true;
    graphError.value = '';
    try {
      const data = (await learningAPI.getConceptGraph(pathId.value ? { pathId: pathId.value } : undefined)) as {
        nodes?: MkGraphNode[]; edges?: MkGraphEdge[]; meta?: typeof graphMeta.value
      } | null;
      graphNodes.value = Array.isArray(data?.nodes) ? data!.nodes! : [];
      graphEdges.value = Array.isArray(data?.edges) ? data!.edges! : [];
      graphMeta.value = data?.meta ?? null;
    } catch {
      graphError.value = '图谱加载失败，请稍后重试。';
    } finally {
      graphLoading.value = false;
    }
  }

  return {
    boardOpen, boardQuizExpanded, boardFocusSegment, boardZoomWidth,
    currentBoardState, boardPayloadToFigure, currentBoardIndex, currentBoard,
    openingMaterial, openingMaterialExpanded, materialRailExpanded,
    isShortOpeningMaterial, isLongOpeningMaterial, hasSideRail,
    inlineFigures,
    kpView, graphNodes, graphEdges, graphMeta, graphLoading, graphError, kpSelected,
    kpGraphTheme, kpHighlightIds, onKpViewKeydown, switchKpToGraph,
  };
}

export type ClassroomBoard = ReturnType<typeof useClassroomBoard>;
