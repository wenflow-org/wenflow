/**
 * 共享白板（2026-10-27 白板改造）：把「图」从一次性消息附件，升级为任务级持久板书。
 *
 * 定位（2026-10-27 用户定调，一句话：「白板解决的是纯文字认知压力过大的问题，不是做题区」）：
 * 白板是学生的**外部工作记忆**——把多步对比、多变量结构、长背景材料一次摊开，替对话框减负。
 * 因此默认**不靠挖空提问**：材料完整上板，只有「结论句」留给对话（老师问、学生说）。
 * 挖空（conceal:'full'）降级为一种场景专用口径（检索练习），不再当默认。
 *
 * 要解决的问题（V8 报告里的三大死结）：
 *  1. 图教合一 → 老师在同一次模型调用里既写话术又凑 spec，话里的图与真实 spec 不一致
 *     （「右列有两个对象」而图上只有一个）。修法：先定板、再由老师看着**已归一化**的真实板书
 *     说话（见 board-controller 与运行时的两段式调用）。
 *  2. 静态卡片 → 「要么泄题、要么永远残缺」。修法：结论句与材料分离——材料常驻板上，
 *     结论句由对话产生；需要检索时用 reveal 补上（见 conceal 模式说明）。
 *  3. 每轮重画 → 会话配额、同骨架去重这些闸门只是为了压制刷屏。白板共享后，
 *     同骨架不再是「重复发图」，而是「同一块板上 focus / update」。
 *
 * 本模块只做纯计算（给定规范化的 figure → 各模式下的板面 + 老师可读的画面描述），不碰 IO、不调模型。
 */

import { maskFigureAnswers, stripInLessonAnnotations } from './teaching-visual.service';
import { applyBoardIntent, describeIntentForTeacher, guardTitleAgainstContent, type BoardIntent } from './board-intent';
import { describeMatrixRows, isDegenerateMatrixFigure } from './board-lesson';
import { protectBoardAgainstAnswers, type BoardAnswerSource } from './board-answer-leak';
import {
  deriveBoardFacts,
  renderKnowledgeCanvasSvg,
  validateKnowledgeCanvas,
  type KnowledgeCanvasBoardFacts,
  type KnowledgeCanvasV1,
} from '../../core/knowledge-canvas';

/** 白板阶段：搭骨架（提问态）→ 等待学生（仍提问态）→ 揭晓（完整态） */
export type BoardStage = 'setup' | 'awaiting' | 'revealed';

/**
 * 白板的「藏」到什么程度——这是 2026-10-27 用户定调后的核心开关：
 *
 * 白板的本职是**替学生的文字工作记忆减负**（外化对比、结构、背景），不是做题区。
 * 所以默认不再是「挖空考学生」，而是把材料完整摆出来：
 *   none      全部展示（材料 + 副标注 + 结论句）——纯参考板
 *   takeaway  材料与副标注全展示，只把**结论句**留给对话（老师问、学生说）——推荐默认
 *   full      旧口径：挖答案位 + 撤副标注 + 藏结论（做题区；保留给「检索练习」场景）
 *
 * 为什么还留 full：白板在教学里有两个用途，减负（讲解、推演、背景）与检索（让学生回忆），
 * 后者才需要遮蔽。两者共用一个渲染器、共用一块板，只是 `conceal` 不同。
 */
export type BoardConcealMode = 'none' | 'takeaway' | 'full';

/** D2 patch 历史条目（存在 figure.patchHistory，随 board 一起落 sessionArtifacts）。 */
export interface BoardPatchHistoryEntry {
  patchId: string;
  eventId: string;
  kind: string;
  targetId: string;
  basePatchSeq: number;
  patchSeq: number;
  baseSkeletonHash: string;
  changedNodeIds: string[];
  changedAnchorIds: string[];
  turnIndex?: number;
  at?: string;
}

export interface BoardFigureState {
  /** 图型（与 render.ts 的 kind 同一套） */
  kind: string;
  /** 完整 spec：揭晓态下发给前端的形态（含答案与结论） */
  fullSpec: Record<string, unknown>;
  /** 实际下发给学生的 spec：随 conceal 模式不同（none=同 fullSpec） */
  maskedSpec: Record<string, unknown>;
  /** 被藏起来的结论（概念图 takeaway / 对照图 delta / 注），null 表示没有结论项或没藏 */
  hiddenTakeaway: string | null;
  /** 待填槽位数（0 = 这张板没有留白，可直接完整展示） */
  slots: number;
  /** 这张板用的是哪种藏法 */
  conceal: BoardConcealMode;
  /** 本轮板书意图（先定问什么，再决定结论上不上板）；null 表示未裁决 */
  intent?: BoardIntent | null;
  stage: BoardStage;
  /** 老师本轮指向的锚点（行/帧/节点），前端据此高亮；null 表示不指 */
  focusId?: string | null;
  /**
   * typed knowledge-canvas 的确定性 facts（只读；由 spec 派生，不读模型自写 visualSummary）。
   * 仅当前板是合法 typed knowledge-canvas 时存在；不写证据、不计分。
   */
  facts?: KnowledgeCanvasBoardFacts | null;
  /** typed knowledge-canvas 的 evidence patch 历史（幂等 + 每课 ≤6 / 回合间隔频控用；见 board-controller）。 */
  patchHistory?: BoardPatchHistoryEntry[];
}

export interface BoardState {
  taskId: string;
  figure: BoardFigureState | null;
  /** 递增版本号：前端据此判断「白板有没有变」 */
  revision: number;
  /** 上一轮揭晓了什么（给老师的话术用，避免「你答对了」之后无所指） */
  lastReveal?: { revision: number; summary: string } | null;
}

interface TextRef {
  path: string;
  text: string;
}

/** 按路径收集 spec 里的字符串（数组用 [i]），用于槽位计数与两态 diff */
function collectText(value: unknown, path: string, out: TextRef[], depth = 0): void {
  if (depth > 6 || out.length > 200) return;
  if (typeof value === 'string') {
    out.push({ path, text: value });
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => collectText(item, `${path}[${i}]`, out, depth + 1));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      collectText(v, path ? `${path}.${k}` : k, out, depth + 1);
    }
  }
}

const isBlankSlot = (text: string) => /^[?？]$/.test(text.trim());

/**
 * 提问态只留骨架：副标注（sub）整片撤掉，揭晓时补回。
 *
 * 为什么连「事实侧」的 sub 也要撤：实测模型会把结论写进副标注——
 *   split-compare 左栏 sub「秒没换成分钟，还除成了每米」（正是要学生自己说的诊断）
 *   concept-map 节点 sub「深度变，F浮 不变」（正是要学生自己判断的答案）
 * 只挖 label 不挖 sub，白板照样泄题（白板盲评 v3：泄题 75%）。
 * 骨架（label/帧名/节点名）足够让学生看懂「这块板在讨论什么」，解释性文字属于答案面。
 */
function stripSecondaryAnnotations<T>(value: T): T {
  if (Array.isArray(value)) return value.map((x) => stripSecondaryAnnotations(x)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === 'sub') continue;
      out[k] = stripSecondaryAnnotations(v);
    }
    return out as unknown as T;
  }
  return value;
}

/** 数提问态里有几个待填槽（学生要产出的量） */
export function countBoardSlots(spec: unknown): number {
  const refs: TextRef[] = [];
  collectText(spec, '', refs);
  return refs.filter((r) => isBlankSlot(r.text)).length;
}

/** 取该图型「被藏起来的结论」：概念图 takeaway / 对照图 delta / 注 */
export function extractHiddenConclusion(figure: { kind?: string; spec?: unknown }): string | null {
  const spec = (figure?.spec ?? {}) as Record<string, unknown>;
  const kind = String(figure?.kind ?? '');
  if (kind === 'concept-map' && typeof spec.takeaway === 'string' && spec.takeaway.trim()) {
    return spec.takeaway.trim();
  }
  if (kind === 'split-compare') {
    const delta = spec.delta as Record<string, unknown> | undefined;
    if (delta && typeof delta.label === 'string' && delta.label.trim() && !isBlankSlot(delta.label)) {
      return delta.label.trim();
    }
  }
  if (typeof spec.note === 'string' && spec.note.trim()) return spec.note.trim();
  return null;
}

/**
 * 减负模式下把模型自己留的占位行删掉（2026-10-27 实拍：none 模式下绘图员仍在
 * 左栏末尾补了一行「？」，等于白板又变成考卷）。
 *
 * 规则：数组里凡是「本身就是空槽字符串」或「label 是空槽」的元素整条去掉；
 * 并在 spec 上打 `placeholder:'none'`，渲染侧据此不再为「另一侧缺行」补虚线空框。
 */
function prunePlaceholderRows<T>(value: T): T {
  const isSlot = (v: unknown) => typeof v === 'string' && /^[?？]$/.test(v.trim());
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) {
      return v
        .filter((item) => {
          if (isSlot(item)) return false;
          if (item && typeof item === 'object' && isSlot((item as Record<string, unknown>).label)) return false;
          return true;
        })
        .map(walk);
    }
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = walk(val);
      return out;
    }
    return v;
  };
  const pruned = walk(value) as Record<string, unknown>;
  if (pruned && typeof pruned === 'object') pruned.placeholder = 'none';
  return pruned as T;
}

/**
 * 由一份**已归一化**的 figure 构造板书。
 * @param figure 归一化后的 figure（engine 已做过 stripInLessonAnnotations 也可以重复调用，幂等）
 * @param options.conceal 藏到什么程度，默认 'full'（与既有行为一致）；新默认建议 'takeaway'
 * @param options.intent 本轮板书意图：非 mapping/none 时把「本轮要学生说的那句结论」从板上撤掉
 */
export function deriveBoardFigure(
  figure: { kind?: string; spec?: unknown },
  options: { conceal?: BoardConcealMode; intent?: BoardIntent | null } = {},
): BoardFigureState {
  const conceal = options.conceal ?? 'full';
  const intent = options.intent ?? null;
  const deReviewed = stripInLessonAnnotations(figure as Record<string, unknown>) as {
    kind?: string;
    spec?: unknown;
  };
  // position-line 的归一化契约把 axis/marks/spans/guides 放在**顶层**（其余图型在 spec）。
  // 这里只读 spec 会把位置线板面压成空对象，老师仍会指着「板上那条纵轴」讲课，
  // 学生看到的却是一张空板（2026-11-25 账号 123 睡眠课实证：fullSpec={}）。
  const rawSpec: Record<string, unknown> = deReviewed.spec && typeof deReviewed.spec === 'object'
    ? { ...(deReviewed.spec as Record<string, unknown>) }
    : {};
  if (String(deReviewed.kind ?? '') === 'position-line') {
    const {
      spec: _spec,
      engine: _engine,
      kind: _kind,
      caption: _caption,
      palette: _palette,
      why: _why,
      ...topLevel
    } = figure as Record<string, unknown>;
    Object.assign(rawSpec, topLevel);
  }
  const kind = String(deReviewed.kind ?? '');
  // typed knowledge-canvas（board.md D1）：spec 里带合法 knowledge-canvas/v1（或 kind 本身即 knowledge-canvas）
  // → summary/facts 全部由 deriveBoardFacts 派生，不读模型自写的 visualSummary / interactive。
  // typed spec 无效 → 忽略它、按普通板处理（语义层坏 = fail-open，不发明 facts）。
  const typedCanvas = readTypedKnowledgeCanvas(kind, rawSpec);
  const typedFacts = typedCanvas ? deriveBoardFacts(typedCanvas) : null;
  if (typedFacts) {
    rawSpec.visualSummary = typedFacts.summary;
    rawSpec.interactive = false;
  }
  const isVisualCanvas = kind === 'visual-canvas';
  const isTypedBoard = typedFacts !== null;
  const fullSpec = isVisualCanvas || isTypedBoard ? rawSpec : guardTitleAgainstContent(rawSpec);
  const hiddenTakeaway = isVisualCanvas || isTypedBoard ? null : extractHiddenConclusion({ kind: deReviewed.kind, spec: fullSpec });

  // 减负模式（none / takeaway）：材料、步骤、副标注一律照发——它们正是替学生省力的部分
  // 旧口径（full）：挖答案位 + 撤副标注 + 藏结论，供「检索练习」用
  let maskedSpec: Record<string, unknown>;
  if (isVisualCanvas || isTypedBoard) {
    maskedSpec = { ...fullSpec };
  } else if (conceal === 'none' || conceal === 'takeaway') {
    maskedSpec = prunePlaceholderRows({ ...fullSpec });
  } else {
    const maskedFigure = maskFigureAnswers({ kind: deReviewed.kind, spec: fullSpec });
    maskedSpec = stripSecondaryAnnotations(
      maskedFigure ? ((maskedFigure.spec as Record<string, unknown>) ?? fullSpec) : fullSpec,
    );
  }

  // 结论句是唯一在减负口径里也要留在对话里的东西：
  // 板面负责「材料与结构」，结论由老师问、学生说。
  // 两档都要藏：takeaway 一律藏；none（全展示）在「本轮要学生说结论」时由意图收口再藏一次。
  let hideConclusion = conceal !== 'none';
  if (intent) {
    const beforeKeys = ['takeaway', 'delta', 'note'].filter((k) => k in maskedSpec).length;
    maskedSpec = applyBoardIntent(maskedSpec, intent) as Record<string, unknown>;
    const afterKeys = ['takeaway', 'delta', 'note'].filter((k) => k in maskedSpec).length;
    // 意图撤掉了结论句（且不是 mapping/none 档）→ describe 时按「未上板」说
    if (afterKeys < beforeKeys) hideConclusion = true;
  }
  if (hideConclusion && hiddenTakeaway) {
    delete maskedSpec.takeaway;
    delete maskedSpec.delta;
  }

  const slots = conceal === 'full' ? countBoardSlots(maskedSpec) : 0;
  return {
    kind: String(deReviewed.kind ?? ''),
    fullSpec,
    maskedSpec,
    hiddenTakeaway: hideConclusion ? hiddenTakeaway : null,
    slots,
    conceal,
    intent,
    stage: slots > 0 ? 'setup' : 'revealed',
    focusId: null,
    ...(typedFacts ? { facts: typedFacts } : {}),
  };
}

/** 从 board spec 读取 typed knowledge-canvas（kind=knowledge-canvas 本身，或 visual-canvas.spec.knowledgeCanvas）。 */
function readTypedKnowledgeCanvas(kind: string, spec: Record<string, unknown>): KnowledgeCanvasV1 | null {
  const candidate = kind === 'knowledge-canvas' ? spec : spec.knowledgeCanvas;
  if (candidate === undefined || candidate === null) return null;
  const checked = validateKnowledgeCanvas(candidate);
  return checked.ok ? checked.canvas : null;
}

/** 从当前 BoardState 取 typed knowledge-canvas（无/非法 → null；legacy 板返回 null）。 */
export function knowledgeCanvasFromBoard(board: BoardState | null | undefined): KnowledgeCanvasV1 | null {
  const figure = board?.figure;
  if (!figure) return null;
  return readTypedKnowledgeCanvas(figure.kind, (figure.maskedSpec ?? {}) as Record<string, unknown>);
}

/**
 * D2：把 patch 后的 typed canvas 落回 BoardState（纯函数）。
 * 重新派生 facts、重渲染确定性 html（否则学生看到的还是旧板）、revision+1、追加 patchHistory。
 * canvas 非法或 board 无 figure → null（调用方 fail-open 保持旧板）。
 */
export function applyTypedCanvasPatchToBoard(
  board: BoardState,
  canvas: KnowledgeCanvasV1,
  record?: BoardPatchHistoryEntry | null,
): BoardState | null {
  const figure = board.figure;
  if (!figure) return null;
  const checked = validateKnowledgeCanvas(canvas);
  if (checked.ok === false) return null;
  const nextCanvas = checked.canvas;
  const facts = deriveBoardFacts(nextCanvas);
  const html = renderKnowledgeCanvasSvg(nextCanvas);
  const nextSpecPatch = {
    knowledgeCanvas: nextCanvas,
    visualSummary: facts.summary,
    interactive: false,
    html,
  };
  return {
    ...board,
    revision: board.revision + 1,
    figure: {
      ...figure,
      fullSpec: { ...figure.fullSpec, ...nextSpecPatch },
      maskedSpec: { ...figure.maskedSpec, ...nextSpecPatch },
      facts,
      ...(record ? { patchHistory: [...(figure.patchHistory ?? []), record] } : {}),
    },
  };
}

/** 建板：按模式上板（有留白 → awaiting；无留白 / 减负模式 → revealed） */
export function openBoard(
  taskId: string,
  figure: { kind?: string; spec?: unknown },
  options: { conceal?: BoardConcealMode; intent?: BoardIntent | null } = {},
): BoardState {
  const derived = deriveBoardFigure(figure, options);
  return {
    taskId,
    figure: { ...derived, stage: derived.slots > 0 ? 'awaiting' : 'revealed' },
    revision: 1,
    lastReveal: null,
  };
}

/** 揭晓：同一块板从提问态切到完整态（这是「答对后补上」的动作，不新建图） */
export function revealBoard(board: BoardState, summary?: string): BoardState {
  if (!board.figure) return board;
  const next: BoardState = {
    ...board,
    figure: { ...board.figure, stage: 'revealed' },
    revision: board.revision + 1,
    lastReveal: {
      revision: board.revision + 1,
      summary: summary ?? board.figure.hiddenTakeaway ?? '白板补上了刚才留空的部分',
    },
  };
  return next;
}

/** 移动焦点（老师指向某一行/帧/节点），不改内容、不增版本语义上的「新内容」 */
export function focusBoard(board: BoardState, focusId: string | null): BoardState {
  if (!board.figure) return board;
  return { ...board, figure: { ...board.figure, focusId }, revision: board.revision + 1 };
}

/**
 * 换板：老师换了例子/条件（800 m 4 min、铁块从水挪到酒精），同结构的板换成新数据。
 *
 * 这是减负模式的核心动作——白板要「永远替学生记住当前在讨论什么现场」。
 * 旧口径里没有这个动作，只能靠 reveal 或干脆不动，于是出现「老师讲新题、板上还是旧题」。
 */
export function updateBoard(
  board: BoardState,
  figure: { kind?: string; spec?: unknown },
  summary?: string,
  intent?: BoardIntent | null,
): BoardState {
  const conceal = board.figure?.conceal ?? 'takeaway';
  const derived = deriveBoardFigure(figure, { conceal, intent: intent ?? board.figure?.intent ?? null });
  return {
    ...board,
    figure: { ...derived, stage: 'revealed', focusId: board.figure?.focusId ?? null },
    revision: board.revision + 1,
    lastReveal: summary ? { revision: board.revision + 1, summary } : null,
  };
}

/** 当前应该下发给前端的 spec：随 conceal 模式与阶段而定（老师可见的同一份） */
export function boardSpecForRender(board: BoardState): Record<string, unknown> | null {
  const f = board.figure;
  if (!f) return null;
  return visibleSpec(f);
}

/** 白板可下发的最小 figure 形态（前端 TeachingFigure 直接用） */
export function boardFigureForRender(board: BoardState): { kind: string; spec: Record<string, unknown> } | null {
  const spec = boardSpecForRender(board);
  if (!spec || !board.figure) return null;
  return { kind: board.figure.kind, spec };
}

/**
 * 历史里最后一条随消息下发的白板版本（2026-10-31 用户走查防复读）：
 * 共享白板是常驻板书，板没变化就不该随新消息重发——实测同一张板挂在相隔 10 分钟的
 * 两条导师消息下，滚动区被同图刷屏。扫描历史（不含本轮 assistantMessage），
 * 返回最后一条带白板图消息的 boardRevision；没有则 null。导出仅为测试。
 */
export function getLastSentBoardRevision(
  messages: ReadonlyArray<{ role?: unknown; figures?: ReadonlyArray<{ board?: boolean; boardRevision?: number }> | undefined }>,
): number | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as { role?: unknown; figures?: ReadonlyArray<{ board?: boolean; boardRevision?: number }> | undefined };
    if (m.role !== 'assistant') continue;
    const boardFigure = (m.figures || []).find((f) => f.board === true);
    if (boardFigure) {
      return typeof boardFigure.boardRevision === 'number' ? boardFigure.boardRevision : null;
    }
  }
  return null;
}

/**
 * 给消息里的旧白板图打 `supersededBy`（只改客户端投影，不改库里的不可变快照）。
 *
 * 事故背景（2026-12-11）：rev1/2/3 把矩阵主元列算错，rev7 才改对；旧版仍挂在历史消息里。
 * 学习者回看/评估回放必须知道「这版已被替代」，但不能删除快照——离线审计要保留现场。
 * 运行时的教师上下文本来就不读 figures（压缩只保留 role/content），这里主要服务 C 端与审计。
 */
export function markSupersededBoardFigures<T extends { figures?: Array<Record<string, unknown>> | undefined }>(
  messages: readonly T[],
): T[] {
  let latest: number | null = null;
  for (const message of messages) {
    for (const figure of message?.figures || []) {
      if (figure?.board === true && typeof figure.boardRevision === 'number') {
        latest = latest === null ? figure.boardRevision : Math.max(latest, figure.boardRevision);
      }
    }
  }
  if (latest === null) return messages as T[];
  let changed = false;
  const out = messages.map((message) => {
    if (!Array.isArray(message?.figures) || message.figures.length === 0) return message;
    let messageChanged = false;
    const figures = message.figures.map((figure) => {
      if (
        figure?.board === true
        && typeof figure.boardRevision === 'number'
        && figure.boardRevision < latest!
        && figure.supersededBy !== latest
      ) {
        messageChanged = true;
        return { ...figure, supersededBy: latest };
      }
      return figure;
    });
    if (!messageChanged) return message;
    changed = true;
    return { ...message, figures };
  });
  return (changed ? out : messages) as T[];
}

/** 随消息下发的白板附件（挂到 assistantMessage 的两个字段） */
export interface BoardFigureAttachment {
  figures: Array<{
    engine: 'svg' | 'visual-canvas';
    kind: string;
    palette: string;
    spec: Record<string, unknown>;
    caption: null;
    board: true;
    boardRevision: number;
  }>;
  figureSource: {
    trigger: 'board';
    reason: null;
    kindHint: string | null;
    ruleWhy: string;
    matched: never[];
  };
}

/**
 * 首版空壳矩阵守卫（2026-11-02 真实课堂实测）。
 *
 * 矩阵板的 tone 语义是「学生标到什么程度」：hit=已标出 / miss=漏标 / dup=重叠 / key=关键。
 * 首版板书时学生一项都还没标，全 hit 等于把「要标的东西」直接说成「已经标完」——实测
 * 6×3=18 格全 hit，配图例「✓ 已标出」，学生看到一屏勾却读不出任何内容（同一任务的材料
 * 本身也没写出来，见 subtask-material-completeness）。
 *
 * 判据（高精度，只在首版生效，避免误伤「全部识别完」的合法复盘板）：
 * 首版（revision ≤ 1）+ matrix + 铺满整格 + 全 hit。
 */
export function isDegenerateFirstBoard(board: BoardState | null | undefined): boolean {
  if (!board || board.revision > 1) return false;
  const figure = board.figure;
  if (!figure || figure.kind !== 'matrix') return false;
  // 2026-11-26 判据升级（判据本体见 board-lesson.isDegenerateMatrixFigure）：除了「全 hit」，
  // 「稀疏且无文字」「全部同 tone」「key 占比 > 40%」同样是空壳——实录里 caseA 的 key/hit/miss 混合板、
  // caseB 的 4 格稀疏板都从旧判据下漏了过去，学生读到的是一屏读不出内容的色块。
  return isDegenerateMatrixFigure({ kind: 'matrix', spec: figure.maskedSpec });
}

/**
 * 本轮消息应挂的白板附件：板存在、本轮没有其他配图、且板版本与上次下发不同
 * （板没变化 ⇒ 不重发，老师文本对「板上」的指代仍由紧邻上一条消息承接）。
 * 首轮开板（历史无白板图）与换板（revision 提升）照常下发。返回 null = 本轮不挂。
 */
export function buildBoardFigureAttachment(
  board: BoardState,
  previousMessages: ReadonlyArray<{ role?: unknown; figures?: ReadonlyArray<{ board?: boolean; boardRevision?: number }> | undefined }>,
  palette: string,
): BoardFigureAttachment | null {
  if (board.revision === getLastSentBoardRevision(previousMessages)) return null;
  const rendered = boardFigureForRender(board);
  if (!rendered) return null;
  return {
    figures: [{
      engine: rendered.kind === 'visual-canvas' ? 'visual-canvas' : 'svg',
      kind: rendered.kind,
      palette,
      spec: rendered.spec,
      caption: null,
      // 标记为白板：不计入一次性配图的会话配额/同骨架去重
      board: true,
      boardRevision: board.revision,
    }],
    figureSource: {
      trigger: 'board',
      reason: null,
      kindHint: board.figure?.kind ?? null,
      ruleWhy: '任务级共享白板（方案 A：首轮板先行，后续老师先说、同轮刷新）',
      matched: [],
    },
  };
}

/**
 * 老师可见画面的**文本描述**——这是「图教分离」的关键输入。
 *
 * 设计要点：只描述**板上真实可见**的内容（经归一化裁剪、经脱敏挖空之后的），
 * 并且明确标出空槽与未揭晓的结论。老师在提示词里看到的就是学生在白板上看到的东西，
 * 因此不可能再指着不存在的东西说话（V8 的 #15/#16/#27 病灶）。
 */
/** 老师此刻看到的那份 spec：与下发给学生的完全一致 */
function visibleSpec(f: BoardFigureState): Record<string, unknown> {
  if (f.conceal === 'full') return f.stage === 'revealed' ? f.fullSpec : f.maskedSpec;
  return f.maskedSpec;
}

/**
 * 板书设计请求的基础指令（2026-11-03 从 teaching-turn-engine 搬来，便于该文件缩短：
 * 超大文件棘轮只许缩短）。首轮不再是「必须出图」：材料本身就是要读/要标的文字对象时，
 * 绘图员应当声明不画（2026-11-02 实测：一条「6 个句子标时间标志词」的课被硬画成 6 格结论短语）。
 */
export const BOARD_DESIGN_BASE_INSTRUCTION =
  '先判断这块任务要不要板书：图必须承载关系（位置/数值/区间/指向/包含/并排/分帧）；'
  + '若学习对象只是一组待读、待标注的句子/段落/题目，或画出来只是把句子装进框，'
  + '直接输出 {"figure":null,"reason":"材料是要读的文字，没有几何"}。'
  + '确实要画时，画完整形态：骨架、步骤、数值、单位、副标注都写全，一个 ? 都不要留。'
  + '标题只点题，不写结论。';

/** 本轮该不该把板挂到消息上：判据全在这里，调用方只按 kind 分派日志/赋值。 */
export type BoardAttachmentDecision =
  | { kind: 'degenerate' }
  | { kind: 'unchanged' }
  | { kind: 'attached'; figures: BoardFigureAttachment['figures']; figureSource?: BoardFigureAttachment['figureSource'] };

/**
 * 决定本轮的板挂载（2026-11-03 从 teaching-turn-engine 搬来）。
 *
 * - `degenerate`：首版空壳矩阵不摆（2026-11-02 实测）——首版矩阵全格 hit = 宣称"全部已标出"，
 *   学生看到一屏 ✓ 却读不出内容。宁可不摆板，也不摆一张假状态板。
 * - `unchanged`：板版本与上次下发一致 ⇒ 板没变，不随本轮消息重发（2026-10-31 用户走查）。
 * - `attached`：正常挂载，附件构造在 buildBoardFigureAttachment。
 */
export function decideBoardAttachment(
  board: BoardState,
  previousMessages: ReadonlyArray<{ role?: unknown; figures?: ReadonlyArray<{ board?: boolean; boardRevision?: number }> | undefined }>,
  palette: string,
): BoardAttachmentDecision {
  if (isDegenerateFirstBoard(board)) return { kind: 'degenerate' };
  const attachment = buildBoardFigureAttachment(board, previousMessages, palette);
  if (!attachment) return { kind: 'unchanged' };
  return { kind: 'attached', figures: attachment.figures, figureSource: attachment.figureSource };
}

/**
 * 学生屏幕上是否真的有一块板（提示词侧与校验器侧**共用**的判据，#244）。
 *
 * 为什么不是 `!!board`：首版空壳矩阵（全格 hit、无留白）由 `decideBoardAttachment`
 * 判为 `degenerate` 而**永不下发**（见 isDegenerateFirstBoard 与 decideBoardAttachment），
 * 但 `board.figure` 仍非空、`describeBoardForTeacher` 也照常描述它。若把这种板算作「有板」，
 * 守卫就会放行「左边那栏」——学生屏幕上一片空白，正是 #244 要修的现象。
 */
export function boardReachesStudent(board: BoardState | null | undefined): boolean {
  return !!board?.figure && !isDegenerateFirstBoard(board);
}

/**
 * 本轮送给老师的白板输入（#244）：提示词里的 `boardContext` 文案与校验器用的 `boardPresent`
 * **同源产出**，避免「文案说有板 / 信号说没板」再次对不上。
 * 返回值直接 Object.assign 进 turnInput（见 teaching-turn-engine 的注入点）。
 */
export function boardPromptInputForTeacher(
  board: BoardState | null | undefined,
): { boardContext: string; boardPresent: boolean; boardFacts?: KnowledgeCanvasBoardFacts; boardRevision?: number } {
  const onScreen = boardReachesStudent(board) ? board : null;
  const facts = onScreen?.figure?.facts ?? null;
  return {
    boardContext: describeBoardForTeacher(onScreen),
    boardPresent: !!onScreen,
    // typed 板：把同一份 facts 一并注入 turnInput（Object.assign），供 teaching-turn 指板 guard 做
    // 「回复里的结构指代是否在 facts 里存在」的引用校验；不进 prompt 载荷（buildPromptInput 白名单）。
    ...(onScreen && facts ? { boardFacts: facts, boardRevision: onScreen.revision } : {}),
  };
}

/**
 * 课末题的结构口径（2026-12-04 提示词实测）：终检题只拿到 taskMaterial 与最近对话，
 * 看不到板书，课堂里改过顺序时它会另推一套结构。这里把板面的行列名/步骤序压成一段
 * 「逐字口径」注入出题提示词——模型只需要抄，不需要回忆（抄写稳于回忆）。
 *
 * 只取标签与顺序，不取格子内容：终检题要换新数据，但结构不能变。
 */
export function describeBoardSchemaForTicket(
  figure: { kind?: string; spec?: Record<string, unknown>; title?: string } | null | undefined,
): string | null {
  const spec = (figure?.spec || {}) as Record<string, unknown>;
  const title = String(spec.title ?? figure?.title ?? '').trim();
  const head = title ? `「${title}」` : '';
  const labels = (value: unknown) =>
    Array.isArray(value) ? value.map((item) => String(item ?? '').trim()).filter(Boolean) : [];

  const typed = readTypedKnowledgeCanvas(String(figure?.kind ?? ''), spec);
  if (typed) {
    const facts = deriveBoardFacts(typed);
    const parts = [`本课白板是知识画布「${facts.title}」（骨架 ${facts.skeleton.kind}）`];
    const nodeLabels = facts.nodes.map((n) => n.label).filter(Boolean);
    if (nodeLabels.length) parts.push(`节点（逐字）= ${nodeLabels.join(' / ')}`);
    if (facts.axisPoints?.axes.length) {
      parts.push(`轴（逐字）= ${facts.axisPoints.axes.map((a, i) => `第${i + 1}条：${a.left.label}↔${a.right.label}`).join(' / ')}`);
    }
    return parts.join('；');
  }

  if (figure?.kind === 'matrix') {
    const cols = labels(spec.colLabels);
    const rows = labels(spec.rowLabels);
    if (!cols.length && !rows.length) return null;
    const parts = [`本课板书是表格${head}`];
    if (cols.length) parts.push(`列（从左到右，逐字）= ${cols.join(' / ')}`);
    if (rows.length) parts.push(`行（从上到下，逐字）= ${rows.join(' / ')}`);
    return parts.join('；');
  }
  if (figure?.kind === 'state-strip') {
    const frames = Array.isArray(spec.frames)
      ? (spec.frames as Array<Record<string, unknown>>).map((frame) => String(frame?.label ?? '').trim()).filter(Boolean)
      : [];
    if (!frames.length) return null;
    return `本课板书是步骤条${head}：顺序（逐字）= ${frames.join(' → ')}`;
  }
  if (figure?.kind === 'concept-map') {
    const nodes = Array.isArray(spec.nodes)
      ? (spec.nodes as Array<Record<string, unknown>>).map((node) => String(node?.label ?? '').trim()).filter(Boolean)
      : [];
    if (!nodes.length) return null;
    return `本课板书是概念图${head}：节点（逐字）= ${nodes.join(' / ')}`;
  }
  if (figure?.kind === 'tree') {
    const root = spec.root as Record<string, unknown> | undefined;
    const branches = Array.isArray(spec.branches)
      ? (spec.branches as Array<Record<string, unknown>>).map((branch) => String(branch?.label ?? '').trim()).filter(Boolean)
      : [];
    if (!root && !branches.length) return null;
    return `本课板书是分类树${head}：根 = ${String(root?.label ?? '').trim() || '（未标）'}；分支（逐字）= ${branches.join(' / ')}`;
  }
  if (figure?.kind === 'position-line') {
    const axis = spec.axis as Record<string, unknown> | undefined;
    const ticks = Array.isArray(axis?.ticks)
      ? (axis!.ticks as Array<Record<string, unknown>>).map((tick) => String(tick?.label ?? '').trim()).filter(Boolean)
      : [];
    if (!ticks.length) return null;
    return `本课板书是时间轴${head}：刻度（逐字）= ${ticks.join(' / ')}`;
  }
  if (figure?.kind === 'visual-canvas') {
    const summary = String(spec.visualSummary ?? '').trim();
    if (!summary && !title) return null;
    return `本课白板是知识可视化图示${head}${summary ? `：${summary}` : ''}`;
  }
  return null;
}

/**
 * 教师可见 boardContext 的权威边界声明（2026-12-11 SSOT 事故）。
 *
 * 导出为常量供测试引用：测试只断言「这一行确实随描述下发」，不逐字锁中文文案——
 * 措辞调整（离线 Judge 评审）不应让单测变红；文案被整行删掉才应该变红。
 */
export const BOARD_CONTEXT_AUTHORITY_BOUNDARY =
  '【权威边界】本段只描述板面视觉与编号口径（画了什么、行列名/帧名、露出状态、焦点），不是学科事实源。'
  + '学科事实、数值、公式与推导结论以 taskMaterial / verifiedFacts / 本轮独立分步推导为准；'
  + '板面与推导冲突时以推导为准，先把板面标成「待修订」再继续教学，不得用板面否定学生的正确推理。';

/** visual-canvas 的画面描述标签：与事实源声明分开，避免教师把视图描述当结论 */
export const BOARD_VISUAL_SUMMARY_LABEL = '画面结构（视图描述，不是事实源）';
/** typed knowledge-canvas 的板面事实标签：与 legacy visualSummary 区分（facts 才是派生源）。 */
export const BOARD_TYPED_FACTS_LABEL = '板面事实（由 knowledge-canvas/v1 确定性派生，不是事实源）';

/**
 * 给老师的白板描述。`board` 为 null（本任务从未生成过板书）时返回那句正向的
 * 「本任务暂无板书」——这句原先就写好了，却因调用点的 `if (board)` 守卫成了不可达分支
 * （2026-11-03 心理学走查 S3-3：无板回合模型自己假设有一块板并描述它的排布，
 * 一手「两栏」一手「两个圈」。改口径见 teaching-turn-engine 的注入点注释）。
 */
export function describeBoardForTeacher(board: BoardState | null | undefined): string {
  const f = board?.figure;
  if (!f) return '【白板】本任务暂无板书。请纯用语言推进，不要提及或假设任何图。';

  const spec = visibleSpec(f);
  // typed 板：facts 以 BoardFigureState 上存的那份为准；旧会话没存 facts 时从 spec 现派生（同源）。
  const facts = f.facts
    ?? (() => {
      const typed = readTypedKnowledgeCanvas(f.kind, spec);
      return typed ? deriveBoardFacts(typed) : null;
    })();
  const title = facts?.title || (typeof spec.title === 'string' && spec.title.trim() ? spec.title.trim() : '');
  const stageCN =
    f.conceal !== 'full'
      ? '完整板书'
      : f.stage === 'revealed'
        ? '已揭晓'
        : f.slots > 0
          ? '提问态（有留白）'
          : '提问态';
  const lines: string[] = [
    `【白板｜${stageCN}】图型 ${f.kind}${title ? `，标题「${title}」` : ''}`,
    BOARD_CONTEXT_AUTHORITY_BOUNDARY,
  ];

  if (facts) {
    lines.push(...describeTypedBoardFacts(facts));
  } else {
    const perKind = describeByKind(f.kind, spec);
    if (perKind.length) lines.push(...perKind);
    else {
    const refs: TextRef[] = [];
    collectText(spec, '', refs);
    const texts = refs.map((r) => (isBlankSlot(r.text) ? '（空槽）' : r.text)).filter(Boolean).slice(0, 14);
    if (texts.length) lines.push(`板上文字（按顺序）：${texts.join(' / ')}`);
    }
  }

  // 结论到底在不在板上，以「实际下发的那份 spec」为准——意图收口后可能被撤掉
  const conclusionOnBoard = 'takeaway' in spec || 'delta' in spec || 'note' in spec;
  if (f.hiddenTakeaway && !conclusionOnBoard) {
    const why = f.conceal === 'full' && f.stage !== 'revealed' ? '未揭晓（学生答对后再补上）' : '**未上板**（这条要留给学生说，不要替他说出来）';
    lines.push(`底部结论：${why}`);
  } else if (f.hiddenTakeaway) {
    lines.push(`底部结论（已上板）：${f.hiddenTakeaway}`);
  }
  if (f.focusId) lines.push(`本轮焦点：${f.focusId}`);

  if (f.conceal === 'full') {
    lines.push(
      f.slots > 0 && f.stage !== 'revealed'
        ? `共 ${f.slots} 个空槽待学生补。规则：只谈板上已有的内容与空槽，不要替学生补空槽，不要描述图的画法。`
        : '规则：只谈板上已有的内容，不要描述图的画法。',
    );
  } else if (facts) {
    lines.push(
      '规则（typed knowledge-canvas）：板面由 knowledge-canvas/v1 确定性 SVG 渲染（轴/端点/点/关系/锚点），'
        + '以上「板面事实」是唯一可指称清单。只允许指称上面列出的：第 N 条轴、轴名/端点名、点标签与 chips、关系、层、锚点；'
        + '上面没有列出的元素（如不存在的行/轴号/端点/连线/拖动控件/左右侧）一律不要说；'
        + '讲解讲的是「为什么、怎么判」，不要用文字复述整板，也不要描述图的画法。',
    );
  } else {
    lines.push(
      '规则（减负模式）：板面已经把背景、数据与结构完整摆出来了，它就是学生的外部工作记忆。' +
        '严禁用文字复述板上已有的内容（不要念列表、念步骤、念数值），也不要描述图的画法；' +
        '讲解讲的是「为什么、怎么判」，每句话只指一个格子或一个元素，用板上写着的行列名原文指称（板上标签含「第N行/第N列」就照抄，不要换算成材料行号）。' +
        // 2026-12-05 课堂走查：左栏窄时对照表会自动折成「每行一张卡」的竖排，
        // 屏幕上并不存在「最右边那栏」；老师按方位指代，学生对着左栏找半天。
        // 方位词一律换成字段名——「原句依据」这一项在横表和竖排里都能对上。
        '指代板面元素时一律用**字段名/行名列名**，不要用「最右边那栏 / 左边第二行 / 下面那块」这类方位词：'
        + '板面在窄栏里会自动从横表折成竖排，方位会变、字段名不会变。',
    );
  }
  if (f.intent) lines.push(describeIntentForTeacher(f.intent));
  return lines.join('\n');
}

function describeTypedBoardFacts(facts: KnowledgeCanvasBoardFacts): string[] {
  const out: string[] = [];
  out.push(`${BOARD_TYPED_FACTS_LABEL}：${facts.summary}`);
  out.push(`- 骨架：${facts.skeleton.kind}${facts.skeleton.frozen ? '（已冻结，只增不改）' : ''}`);
  const nodeLabel = new Map(facts.nodes.map((n) => [n.id, n.label]));
  out.push(`- 节点（${facts.nodes.length}）：${facts.nodes.map((n) => `${n.label}（${n.role}/${n.status}${n.truthCardRef ? `，依据 ${n.truthCardRef}` : ''}）`).join('、') || '无'}`);
  out.push(`- 关系（${facts.edges.length}）：${facts.edges.map((e) => `${nodeLabel.get(e.from) ?? e.from} —${e.relation}→ ${nodeLabel.get(e.to) ?? e.to}`).join('；') || '无'}`);
  if (facts.axisPoints) {
    facts.axisPoints.axes.forEach((axis, i) => {
      const pts = axis.points.map((p) => `${p.label}（${p.side === 'left' ? '左' : '右'}侧，x=${Math.round(p.x * 100)}%，chip=「${p.chip}」）`).join('、');
      out.push(`- 第 ${i + 1} 条轴：「${axis.left.label}」（左端）↔「${axis.right.label}」（右端）${pts ? `；轴上的点：${pts}` : '；轴上暂无点'}`);
    });
    out.push(`- 点侧：左侧点 x=10–15%，右侧点 x=85–90%（由 side 派生，点侧与 chip 一致：${facts.axisPoints.points.map((p) => `${p.label}[${p.chips.join('/')}]`).join('、') || '暂无'}）`);
  }
  const layerKeys = (Object.keys(facts.layers) as Array<keyof typeof facts.layers>).filter((k) => facts.layers[k]);
  out.push(`- 层：${layerKeys.join('、') || '无'}`);
  out.push(facts.evidenceAnchors.length
    ? `- 证据锚点（view-only，不计分）：${facts.evidenceAnchors.map((a, i) => `${i + 1}. ${a.quote ? `「${a.quote}」` : a.anchorId}${typeof a.turn === 'number' ? `（T${a.turn}）` : ''}`).join('；')}`
    : '- 证据锚点：无');
  if (facts.misconceptions.length) {
    out.push(`- 误解层：${facts.misconceptions.map((m) => `${m.id}（${m.status}${m.truthCardRef ? `，${m.truthCardRef}` : ''}）`).join('、')}`);
  }
  out.push(`- patchSeq：${facts.patchSeq}；交互：interactive=false（无真实控件，不得描述拖动/滑块/点击交互）。`);
  return out;
}

/** 按图型把可见内容分行描述（尽量保留「哪一栏/哪一帧/哪个节点」的结构） */
function describeByKind(kind: string, spec: Record<string, unknown>): string[] {
  const out: string[] = [];
  const show = (v: unknown) => (isBlankSlot(String(v ?? '')) ? '（空槽）' : String(v ?? ''));
  if (kind === 'visual-canvas') {
    const summary = String(spec.visualSummary ?? '').trim();
    if (summary) out.push(`${BOARD_VISUAL_SUMMARY_LABEL}：${summary}`);
    if (spec.interactive === true) out.push('交互说明：白板包含轻量探索交互控件（滑块/视角切换/点击显隐），仅供学生直观感受关系，不是答题区。');
    return out;
  }
  const joinItems = (items: unknown) =>
    Array.isArray(items) ? items.map((x) => show(x)).join(' / ') : '';

  if (kind === 'split-compare') {
    for (const side of ['left', 'right'] as const) {
      const panel = spec[side] as Record<string, unknown> | undefined;
      if (!panel) continue;
      const rows = Array.isArray(panel.rows) ? (panel.rows as Array<Record<string, unknown>>) : [];
      const cells = rows.map((r, i) => `${i + 1}.${show(r.label)}${r.sub ? `（${String(r.sub)}）` : ''}`).join(' ');
      out.push(`- ${side === 'left' ? '左栏' : '右栏'}「${String(panel.head ?? '')}」：${cells || '（空）'}`);
    }
    const delta = spec.delta as Record<string, unknown> | undefined;
    if (delta) out.push(`- 底部结论：${isBlankSlot(String(delta.label ?? '')) ? '未揭晓' : show(delta.label)}`);
    return out;
  }

  if (kind === 'matrix') {
    // 2026-11-26：对照表逐行描述（文字直接可读），未露出的行明确说「还没讲到、板上为空」——
    // 老师看到的板面描述与学生屏幕上的一致，才不会指着还不存在的格子讲。
    return describeMatrixRows(spec);
  }

  if (kind === 'state-strip') {
    const frames = Array.isArray(spec.frames) ? (spec.frames as Array<Record<string, unknown>>) : [];
    const revealed = Array.isArray(spec.frameRevealed) ? spec.frameRevealed as boolean[] : null;
    frames.forEach((f, i) => {
      if (revealed && revealed[i] === false) {
        out.push(`- 第 ${i + 1} 帧「${String(f.label ?? '')}」：还没讲到，这一帧只有名字`);
        return;
      }
      out.push(`- 第 ${i + 1} 帧「${String(f.label ?? '')}」：${joinItems(f.items) || '（空）'}`);
    });
    // 丢帧可见性（2026-11-12）：归一化超上限截断时在 spec 上记 truncatedFrames。
    // 必须向模型显式声明「这是系统截断」——实测模型会把自己的截断脑补成
    // 「学生误以为板书只有几轮」并写进卡点（归因与事实相反）。
    const truncatedFrames = Number(spec.truncatedFrames);
    if (Number.isFinite(truncatedFrames) && truncatedFrames > 0) {
      out.push(
        `- 注意：板书因版面只显示了上面这 ${frames.length} 帧，另有 ${truncatedFrames} 帧被系统截掉，学生同样看不到被截掉的帧——这是系统行为，不是学生的误解，不要据此推断「学生以为板书只有几帧」。`,
      );
    }
    return out;
  }

  if (kind === 'concept-map') {
    const nodes = Array.isArray(spec.nodes) ? (spec.nodes as Array<Record<string, unknown>>) : [];
    const edges = Array.isArray(spec.edges) ? (spec.edges as Array<Record<string, unknown>>) : [];
    out.push(`- 节点：${nodes.map((n) => String(n.label ?? '')).filter(Boolean).join(' / ')}`);
    if (edges.length) {
      out.push(
        `- 边：${edges
          .map((e) => `${String(e.from)}→${String(e.to)}${isBlankSlot(String(e.label ?? '')) ? '（关系名空槽）' : `「${String(e.label)}」`}`)
          .join(' ')}`,
      );
    }
    if (typeof spec.takeaway === 'string' && spec.takeaway.trim()) out.push(`- 结论：${spec.takeaway.trim()}`);
    return out;
  }

  if (kind === 'cartesian-plot') {
    const axis = (a: unknown, name: string) => {
      const o = (a ?? {}) as Record<string, unknown>;
      return `${name}∈[${o.min ?? '?'},${o.max ?? '?'}]${o.label ? `（${String(o.label)}）` : ''}`;
    };
    out.push(`- 坐标：${axis(spec.x, 'x')} ${axis(spec.y, 'y')}${spec.y2 ? `，右轴∈[${(spec.y2 as Record<string, unknown>).min},${(spec.y2 as Record<string, unknown>).max}]` : ''}`);
    const series = Array.isArray(spec.series) ? (spec.series as Array<Record<string, unknown>>) : [];
    if (series.length) out.push(`- 曲线：${series.map((s) => String(s.name ?? '')).join(' / ')}`);
    const marks = Array.isArray(spec.marks) ? (spec.marks as Array<Record<string, unknown>>) : [];
    if (marks.length) out.push(`- 标注点：${marks.map((m) => show(m.label)).join(' ')}`);
    const guides = Array.isArray(spec.guides) ? (spec.guides as Array<Record<string, unknown>>) : [];
    if (guides.length) out.push(`- 辅助线：${guides.map((g) => show(g.label) || `${String(g.axis)}=${String(g.at)}`).join(' ')}`);
    return out;
  }

  return out;
}

/**
 * 两态差异：揭晓时白板上会「补上什么」。
 * 用于 reveal 轮的老师话术（「你答对了，板上现在补上了…」），也让评审能量化「藏了多少」。
 */
export function diffBoardStages(figure: BoardFigureState): Array<{ path: string; before: string; after: string }> {
  const before: TextRef[] = [];
  const after: TextRef[] = [];
  collectText(figure.maskedSpec, '', before);
  collectText(figure.fullSpec, '', after);
  const byPath = new Map(after.map((r) => [r.path, r.text]));
  const out: Array<{ path: string; before: string; after: string }> = [];
  for (const b of before) {
    const a = byPath.get(b.path);
    if (a !== undefined && a !== b.text) out.push({ path: b.path, before: b.text, after: a });
  }
  if (figure.hiddenTakeaway) out.push({ path: 'takeaway', before: '（未揭晓）', after: figure.hiddenTakeaway });
  return out;
}

/**
 * 学生屏幕上当前那块板（2026-11-30 全流程 VL）。
 *
 * 与 `describeBoardForTeacher` 的区别：后者面向教师，带「不要替学生补空槽」等教学规则；
 * 这里只返回**学生实际看到的板面**（maskedSpec），供 API 用户/虚拟学习者还原画面。
 * 未生成板书或首版空壳板（永不下发）返回 null。
 */
export function studentVisibleBoard(
  board: BoardState | null | undefined,
  options: { answerSource?: BoardAnswerSource | null; revealAnswers?: boolean; kcNameById?: Record<string, string> } = {},
): {
  revision: number;
  kind: string;
  stage: BoardStage;
  conceal: BoardConcealMode;
  focusId: string | null;
  spec: Record<string, unknown>;
  /** typed knowledge-canvas 的确定性 facts（若有）；与教师侧同源。 */
  facts?: KnowledgeCanvasBoardFacts | null;
} | null {
  if (!board?.figure || isDegenerateFirstBoard(board)) return null;
  // 下发前的最后一道确定性硬闸：答案键/未揭晓结论不得出现在学生可见面。
  // 引擎已经持有 pending/新发检查点，传入 answerSource；其他调用方不传则行为不变。
  const guardedBoard = options.answerSource
    ? protectBoardAgainstAnswers(board, options.answerSource, { beforeReveal: !options.revealAnswers }).board
    : board;
  const figure = guardedBoard.figure;
  if (!figure) return null;
  /* 2026-12-21：旧会话存下来的 typed canvas HTML 可能是旧的窄宽 SVG；读时按当前
     确定性渲染器重算一次（不改库、不改 facts），让已生成的板书也吃到新版式。 */
  const typedCanvas = readTypedKnowledgeCanvas(figure.kind, figure.maskedSpec as Record<string, unknown>);
  const visibleSpec = typedCanvas
    ? { ...figure.maskedSpec, html: renderKnowledgeCanvasSvg(typedCanvas, options.kcNameById ? { kcNameById: options.kcNameById } : undefined) }
    : figure.maskedSpec;
  return {
    revision: guardedBoard.revision,
    kind: figure.kind,
    stage: figure.stage,
    conceal: figure.conceal,
    focusId: figure.focusId ?? null,
    spec: visibleSpec,
    ...(figure.facts ? { facts: figure.facts } : {}),
  };
}
