/**
 * 板书控制器（2026-10-27 白板改造）：决定「这一轮白板做什么动作」。
 *
 * 定位（用户定调）：「白板解决的是纯文字认知压力过大的问题，不是做题区」。
 * 所以动作空间对应三个**认知**动作，而不是「出题/揭晓」：
 *   show   上板减负——本轮涉及多步对比、多变量、长背景，把结构完整摆上去
 *   focus  视觉引导——老师聊到哪一行/哪条边，把焦点指过去（并可把干扰项置灰）
 *   update 随情境刷新——老师换了例子/条件，同一结构的板换成新数据（替学生记住「现在的现场」）
 * 旧口径的 reveal 保留，但只服务 conceal:'full'（检索练习）那一档。
 *
 * 为什么必须是确定性状态机：V8 之前每轮由模型决定「要不要画」，结果是刷屏 + 重复 + 泄题三件套。
 * 这里判据全部来自代码已有事实：是否首轮、任务是否换了、检查点是否通过、本轮是否出现新数值。
 *
 * 与 board-state.ts 的分工：那边算「板上长什么样」，这边决定「这一轮对板做什么」。
 */

import type { BoardStage, BoardState } from './board-state';
import { revealBoard, focusBoard, updateBoard } from './board-state';
import { createHash } from 'crypto';
import {
  validateKnowledgeCanvas,
  type KnowledgeCanvasAnchorRole,
  type KnowledgeCanvasEvidenceAnchor,
  type KnowledgeCanvasLayers,
  type KnowledgeCanvasMisconceptionStatus,
  type KnowledgeCanvasNode,
  type KnowledgeCanvasV1,
} from '../../core/knowledge-canvas';

export type BoardOp =
  /** 换任务/首轮且需要板书：新开一块完整板（show） */
  | { type: 'setup'; reason: 'first-turn' | 'task-changed' }
  /** 老师换了例子/条件：同结构换新数据（减负模式的核心动作） */
  | { type: 'update'; reason: 'new-example' | 'condition-changed' }
  /** 老师本轮纠正了学生错误理解：板面换掉与被纠正前说法一致的表述（修复批 7） */
  | { type: 'update'; reason: 'correction' }
  /** 学生补上了空槽 / 检查点通过：同一块板切到完整态（仅 conceal:'full' 用） */
  | { type: 'reveal'; summary?: string }
  /** 学生还没答到点上：只移动焦点，把注意力引回那一处，不改内容 */
  | { type: 'focus'; target: string | null; reason: 'awaiting-answer' | 'misconception' }
  /** 什么都没变：保持现状（老师纯用语言推进） */
  | { type: 'none'; reason: 'no-board' | 'revealed-already' | 'no-signal' };

export interface BoardSignals {
  /** 会话里已有的板（无板为 null） */
  board: BoardState | null;
  /** 本轮是否为该任务的第一个回合 */
  firstTurnOfTask: boolean;
  /** 当前任务是否与板上任务不同（换了知识点/任务） */
  taskChanged: boolean;
  /** 本轮是否值得为任务新建板书（由图型路由/任务结构判定，沿用 buildVisualOpportunity 的结论） */
  wantsNewBoard: boolean;
  /** 检查点作答的代码裁决（学生答对 = 板上该揭晓了；仅 conceal:'full' 有意义） */
  checkpointVerdict?: { passed: boolean; detail?: string | null } | null;
  /** 学生本轮发言是否补上了板上的空槽（由关键词/答案键比对得出；仅 conceal:'full' 有意义） */
  filledSlot?: boolean;
  /** 本轮是否识别到学生的典型误解（用于把焦点引到对应空槽） */
  misconception?: boolean;
  /** 老师本轮引入了板上没有的新数值/新条件（见 hasNewNumbers，启发式） */
  newExample?: boolean;
}

/**
 * 动作优先级（越靠前越「板上真的该变了」）：
 *   换任务 → 建板；老师换例子 → 换板；答对/补上 → 揭晓（仅挖空口径）；还没答到 → 指板；否则不动。
 *
 * 注意两点：
 *  - 减负模式下（conceal !== 'full'）板面本来就是完整的，不存在「揭晓」这个动作，
 *    答对之后板不需要变——学生要的是继续看着这块板往下走。
 *  - 已揭晓的板不会为了「再问一次」而重新挖空：重新挖空等于把已经学会的东西再藏起来。
 */
export function decideBoardOp(signals: BoardSignals): BoardOp {
  const { board } = signals;
  const stage: BoardStage | null = board?.figure?.stage ?? null;

  if (signals.taskChanged || (!board?.figure && signals.firstTurnOfTask && signals.wantsNewBoard)) {
    return { type: 'setup', reason: signals.taskChanged ? 'task-changed' : 'first-turn' };
  }
  if (!board?.figure) return { type: 'none', reason: 'no-board' };

  const conceal = board.figure.conceal;
  if (signals.newExample) {
    return { type: 'update', reason: 'new-example' };
  }

  if (conceal !== 'full') {
    // 减负模式：板面已完整，没有「揭晓」；答对后老师继续用同一块板往下推
    if (signals.misconception) {
      return { type: 'focus', target: board.figure.focusId ?? null, reason: 'misconception' };
    }
    return { type: 'none', reason: 'revealed-already' };
  }

  if (stage !== 'revealed') {
    const passed = signals.checkpointVerdict?.passed === true;
    if (passed || signals.filledSlot) {
      return {
        type: 'reveal',
        summary: signals.checkpointVerdict?.passed ? '学生答对了检查点' : '学生补上了空槽',
      };
    }
    if (signals.misconception) {
      return { type: 'focus', target: board.figure.focusId ?? null, reason: 'misconception' };
    }
    return { type: 'focus', target: board.figure.focusId ?? null, reason: 'awaiting-answer' };
  }

  // 已揭晓：只在学生有新误解时把焦点拉回板上（提示「板上已经是完整的，对照着看」）
  if (signals.misconception) {
    return { type: 'focus', target: board.figure.focusId ?? null, reason: 'misconception' };
  }
  return { type: 'none', reason: 'revealed-already' };
}

/** 把动作应用到板上（setup / update 需要外部给出新 figure） */
export function applyBoardOp(
  board: BoardState | null,
  op: BoardOp,
  nextFigure?: { kind?: string; spec?: unknown },
): BoardState | null {
  if (op.type === 'setup') return board; // setup 由 openBoard 构造，见 board-state
  if (!board) return board;
  if (op.type === 'update') {
    return nextFigure ? updateBoard(board, nextFigure, '白板已换成当前这组条件') : board;
  }
  if (op.type === 'reveal') return revealBoard(board, op.summary);
  if (op.type === 'focus') return focusBoard(board, op.target);
  return board;
}

/** 给老师的一句话：本轮白板动了什么（让 reply 可以自然承接，而不用复述图） */
export function describeBoardOp(op: BoardOp): string {
  switch (op.type) {
    case 'setup':
      return '本轮白板摆上了这一任务的完整板书（材料、步骤、结构都在板上）。';
    case 'update':
      return '本轮白板上的数据换成了当前这组条件，结构没变。';
    case 'reveal':
      return '本轮白板把刚才留空的位置补上了答案，底部结论也上板了。';
    case 'focus':
      return '本轮白板内容不变，只是把焦点指回学生还没答上的那一处。';
    case 'none':
      return '本轮白板没有变化。';
  }
}

/**
 * 本轮话里是否出现了板上没有的新数值——启发式判据，用来触发 update。
 *
 * 为什么用数字而不是「语义是否换题」：换例子在课堂里几乎总伴随新数值（800 m、4 min、0.8 倍密度、
 * 水银 13.6），而纯语言换题（「换个说法」）不需要换板。抽取双方的数字集合做差，
 * 命中即认为「现场变了」，宁可多刷一次板也不要老师讲新题而板上是旧题（报告里的实测问题）。
 */
export function hasNewNumbers(spec: unknown, text: string): boolean {
  const numbersIn = (s: string): Set<string> => {
    const out = new Set<string>();
    // 小数、整数、带千分位；「第 2 轮」这类序数也计入（板上一般没有「第 N 轮」）
    for (const m of s.matchAll(/\d+(?:[.,]\d+)?/g)) out.add(m[0].replace(/,/g, ''));
    return out;
  };
  const onBoard = numbersIn(collectSpecText(spec));
  const inText = numbersIn(text);
  for (const n of inText) {
    if (!onBoard.has(n)) return true;
  }
  return false;
}

function collectSpecText(value: unknown, depth = 0): string {
  if (depth > 6) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map((v) => collectSpecText(v, depth + 1)).join(' ');
  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>)
      .map((v) => collectSpecText(v, depth + 1))
      .join(' ');
  }
  return '';
}

// ─────────────────────────────────────────────────────────────────────────────
// 证据驱动 board patch（board.md §2 / TODO-REMINDING D2）
//
// 触发事件只读**已提交的 DB 行**（transfer:evidence / misconception ledger / stage / 任务切换），
// 不读 LLM 文本；patch 决策是纯函数（无关键词/语义规则），不调 LLM；语义字段（落哪条轴、哪一侧、
// 误解状态）全部来自事件本身或模型产出的 typed canvas，代码只做引用完整性/幂等/频控/字段组装。
// ─────────────────────────────────────────────────────────────────────────────

export const BOARD_PATCH_MAX_PER_TURN = 1;
export const BOARD_PATCH_MAX_PER_LESSON = 6;
/** 非 evidence patch 两次之间至少隔 1 回合（turnIndex 差 ≥2）；evidence patch 可立即。 */
export const BOARD_PATCH_MIN_TURN_GAP = 2;

export interface BoardEvidencePatchEvent {
  kind: 'evidence';
  /** 事件唯一 id（来自已提交行的 id / evidenceKey）；同 event 重放 no-op。 */
  eventId: string;
  evidenceId?: string;
  messageId?: string | number;
  quoteSha?: string;
  turn?: number;
  kcId?: string;
  /** 学习者原话（view-only 展示用）；代码不生成、不校验语义。 */
  quote?: string;
  anchorId?: string;
  role?: KnowledgeCanvasAnchorRole;
  nodeId?: string;
  /** 对应知识点名称（展示用：说明这条证据支持/对应什么）。 */
  kcName?: string;
}

export interface BoardMisconceptionPatchEvent {
  kind: 'misconception';
  eventId: string;
  misconceptionId: string;
  status: KnowledgeCanvasMisconceptionStatus;
  truthCardRef?: string;
  evidenceIds?: string[];
}

export interface BoardLayerPatchEvent {
  kind: 'layer';
  eventId: string;
  layer: keyof KnowledgeCanvasLayers;
  value: boolean;
}

export interface BoardCasePatchEvent {
  kind: 'case';
  eventId: string;
  node: KnowledgeCanvasNode;
}

export type BoardPatchEvent =
  | BoardEvidencePatchEvent
  | BoardMisconceptionPatchEvent
  | BoardLayerPatchEvent
  | BoardCasePatchEvent;

export interface BoardPatchUsage {
  /** 本课已应用的 patch 数（≤ BOARD_PATCH_MAX_PER_LESSON）。 */
  patchesThisLesson: number;
  /** 本回合已应用的内容 patch 数（≤ BOARD_PATCH_MAX_PER_TURN）。 */
  patchesThisTurn: number;
  /** 上一次 patch 的 turnIndex（用于非 evidence patch 的回合间隔）。 */
  lastPatchTurn: number | null;
  lastPatchKind?: BoardPatchEvent['kind'] | null;
}

export type BoardActionKeepReason =
  | 'no-board'
  | 'no-new-events'
  | 'turn-patch-quota'
  | 'lesson-patch-quota'
  | 'turn-gap'
  | 'event-not-applicable';

export type BoardAction =
  | { type: 'create'; reason: 'no-prev-canvas' }
  | { type: 'replace'; reason: 'task-changed' }
  | { type: 'patch'; event: BoardPatchEvent; patchId: string }
  | { type: 'keep'; reason: BoardActionKeepReason };

export interface ResolveBoardActionInput {
  sessionId: string;
  prevCanvas: KnowledgeCanvasV1 | null;
  /** 已提交的触发事件（按时间顺序，新事件在后）；重放同一批事件必须得到同一结论。 */
  events: readonly BoardPatchEvent[];
  taskChanged: boolean;
  turnIndex: number;
  usage: BoardPatchUsage;
  /** 无旧板时是否要建板（首板/显式视觉意图）；缺省 false。 */
  wantsBoard?: boolean;
}

function boardPatchTargetId(event: BoardPatchEvent): string {
  switch (event.kind) {
    case 'evidence': {
      if (event.evidenceId) return `anchor:${event.evidenceId}`;
      if (event.messageId !== undefined && event.quoteSha) return `anchor:${String(event.messageId)}:${event.quoteSha}:${event.kcId ?? ''}`;
      return `anchor:${event.eventId}`;
    }
    case 'misconception':
      return `misconception:${event.misconceptionId}`;
    case 'layer':
      return `layer:${event.layer}`;
    case 'case':
      return `node:${event.node.id}`;
  }
}

/** 骨架指纹：轴/端点/骨架 id 的稳定摘要（patchId 的 baseSkeletonHash）。 */
export function boardSkeletonHash(canvas: KnowledgeCanvasV1): string {
  const axes = (canvas.axisPoints?.axes ?? [])
    .map((a) => `${a.id}:${a.leftNodeId}:${a.rightNodeId}`)
    .sort();
  return createHash('sha1')
    .update(JSON.stringify({ kind: canvas.skeleton.kind, id: canvas.skeleton.id, axes }))
    .digest('hex')
    .slice(0, 16);
}

/** patchId = sha1(sessionId + eventId + targetId + baseSkeletonHash)。同 event 重放得到同一 id。 */
export function computeBoardPatchId(args: { sessionId: string; event: BoardPatchEvent; baseCanvas: KnowledgeCanvasV1 }): string {
  return createHash('sha1')
    .update([args.sessionId, args.event.eventId, boardPatchTargetId(args.event), boardSkeletonHash(args.baseCanvas)].join('|'))
    .digest('hex');
}

function buildEvidenceAnchor(event: BoardEvidencePatchEvent): KnowledgeCanvasEvidenceAnchor {
  const anchorId = (event.anchorId ?? '').trim() || `ea:${event.eventId}`;
  const messageId = event.messageId !== undefined && event.messageId !== null && String(event.messageId).trim()
    ? String(event.messageId).trim()
    : undefined;
  return {
    anchorId,
    role: event.role ?? 'support',
    status: 'view-only',
    ...(event.evidenceId ? { evidenceId: event.evidenceId } : {}),
    ...(messageId ? { messageId } : {}),
    ...(event.quoteSha ? { quoteSha: event.quoteSha } : {}),
    ...(typeof event.turn === 'number' ? { turn: event.turn } : {}),
    ...(event.kcId ? { kcId: event.kcId } : {}),
    ...(event.kcName ? { kcName: event.kcName.slice(0, 120) } : {}),
    ...(event.quote ? { quote: event.quote.slice(0, 300) } : {}),
    ...(event.nodeId ? { nodeId: event.nodeId } : {}),
  };
}

function evidenceEventHasIdentity(event: BoardEvidencePatchEvent): boolean {
  if (event.evidenceId && event.evidenceId.trim()) return true;
  const mid = event.messageId !== undefined && event.messageId !== null ? String(event.messageId).trim() : '';
  return !!(mid && event.quoteSha && event.quoteSha.trim());
}

/** 只查引用完整性/身份/去重（不做语义判断）：事件能否落到当前 canvas 上。 */
export function isBoardPatchEventApplicable(canvas: KnowledgeCanvasV1, event: BoardPatchEvent): boolean {
  if (event.kind === 'evidence') {
    if (!evidenceEventHasIdentity(event)) return false;
    const anchor = buildEvidenceAnchor(event);
    if (canvas.evidenceAnchors.some((a) => a.anchorId === anchor.anchorId)) return false;
    if (event.evidenceId && canvas.evidenceAnchors.some((a) => a.evidenceId === event.evidenceId)) return false;
    if (!event.evidenceId && anchor.messageId && anchor.quoteSha) {
      if (canvas.evidenceAnchors.some((a) => !a.evidenceId && a.messageId === anchor.messageId && a.quoteSha === anchor.quoteSha && (a.kcId ?? '') === (event.kcId ?? ''))) return false;
    }
    return true;
  }
  if (event.kind === 'misconception') {
    const existing = canvas.misconceptions.find((m) => m.id === event.misconceptionId);
    if (event.status === 'confirmed' && !event.truthCardRef && !existing?.truthCardRef) return false;
    return true;
  }
  if (event.kind === 'layer') return true;
  if (event.kind === 'case') {
    if (!event.node || !event.node.id) return false;
    if (canvas.nodes.some((n) => n.id === event.node.id)) return false;
    if (event.node.status === 'confirmed' && !event.node.truthCardRef) return false;
    return true;
  }
  return false;
}

/**
 * 纯函数：读已提交事件 → 决定本轮对 typed board 的动作（create / patch / keep / replace）。
 * - 换任务 → replace（只换板，不混旧骨架）；无旧板 → create（要建板或有事件）；
 * - 已应用的 patchId 重放 → no-op（keep/no-new-events）；
 * - 每回合 ≤1 个内容 patch、每课 ≤6；非 evidence patch 两次之间至少隔 1 回合；
 * - 无新证据/纯追问 → keep。不读 LLM 文本、不调 LLM、不做语义推断。
 */
export function resolveBoardAction(input: ResolveBoardActionInput): BoardAction {
  const { prevCanvas, events, taskChanged, turnIndex, usage, sessionId } = input;
  if (taskChanged) return { type: 'replace', reason: 'task-changed' };
  if (!prevCanvas) {
    return input.wantsBoard || events.length > 0
      ? { type: 'create', reason: 'no-prev-canvas' }
      : { type: 'keep', reason: 'no-board' };
  }
  const applied = new Set(prevCanvas.appliedPatchIds ?? []);
  const pending = events.filter((event) => !applied.has(computeBoardPatchId({ sessionId, event, baseCanvas: prevCanvas })));
  if (pending.length === 0) return { type: 'keep', reason: 'no-new-events' };
  if (usage.patchesThisTurn >= BOARD_PATCH_MAX_PER_TURN) return { type: 'keep', reason: 'turn-patch-quota' };
  if (usage.patchesThisLesson >= BOARD_PATCH_MAX_PER_LESSON) return { type: 'keep', reason: 'lesson-patch-quota' };
  let gapBlocked = false;
  for (const event of pending) {
    if (
      event.kind !== 'evidence'
      && usage.lastPatchTurn !== null
      && turnIndex - usage.lastPatchTurn < BOARD_PATCH_MIN_TURN_GAP
    ) {
      gapBlocked = true;
      continue;
    }
    if (isBoardPatchEventApplicable(prevCanvas, event)) {
      return { type: 'patch', event, patchId: computeBoardPatchId({ sessionId, event, baseCanvas: prevCanvas }) };
    }
  }
  return { type: 'keep', reason: gapBlocked ? 'turn-gap' : 'event-not-applicable' };
}

export interface BoardPatchRecord {
  patchId: string;
  eventId: string;
  kind: BoardPatchEvent['kind'];
  targetId: string;
  basePatchSeq: number;
  patchSeq: number;
  baseSkeletonHash: string;
  changedNodeIds: string[];
  changedAnchorIds: string[];
  at?: string;
  /** 触发在本课第几回合（供 summarizeBoardPatchUsage 算每回合/每课频控）。 */
  turnIndex?: number;
}

export type BoardPatchOutcome = 'applied' | 'already-applied' | 'not-applicable' | 'invalid-result';

/**
 * 纯函数：把单个事件应用到 typed canvas（同骨架只增不改；patchSeq 单调 +1；幂等）。
 * - evidence：追加 view-only 锚点（按 evidenceId / messageId+quoteSha+kcId 去重）并点亮 evidence 层；
 * - misconception：改状态/补证据（confirmed 需 truthCardRef，否则 not-applicable）；
 * - layer：只切 layers；
 * - case：只允许新增节点（同 id 已存在 → not-applicable，不改旧节点）；
 * - 结果再走 validateKnowledgeCanvas（字段/引用/必填全由 schema 校验）；不合法 → 返回原 canvas。
 */
export function applyBoardPatch(
  canvas: KnowledgeCanvasV1,
  event: BoardPatchEvent,
  context: { sessionId: string; at?: string; turnIndex?: number },
): { canvas: KnowledgeCanvasV1; record: BoardPatchRecord | null; outcome: BoardPatchOutcome } {
  const baseSkeletonHash = boardSkeletonHash(canvas);
  const targetId = boardPatchTargetId(event);
  const patchId = createHash('sha1')
    .update([context.sessionId, event.eventId, targetId, baseSkeletonHash].join('|'))
    .digest('hex');
  if ((canvas.appliedPatchIds ?? []).includes(patchId)) {
    return { canvas, record: null, outcome: 'already-applied' };
  }
  if (!isBoardPatchEventApplicable(canvas, event)) {
    return { canvas, record: null, outcome: 'not-applicable' };
  }
  const next: KnowledgeCanvasV1 = {
    ...canvas,
    skeleton: { ...canvas.skeleton },
    nodes: canvas.nodes.map((n) => ({ ...n })),
    edges: canvas.edges.map((e) => ({ ...e })),
    layers: { ...canvas.layers },
    evidenceAnchors: canvas.evidenceAnchors.map((a) => ({ ...a })),
    misconceptions: canvas.misconceptions.map((m) => ({ ...m, evidenceIds: [...m.evidenceIds] })),
    ...(canvas.axisPoints
      ? { axisPoints: { axes: canvas.axisPoints.axes.map((a) => ({ ...a })), points: canvas.axisPoints.points.map((p) => ({ ...p })) } }
      : {}),
    appliedPatchIds: [...(canvas.appliedPatchIds ?? [])],
  };
  let changedNodeIds: string[] = [];
  let changedAnchorIds: string[] = [];
  if (event.kind === 'evidence') {
    const anchor = buildEvidenceAnchor(event);
    next.evidenceAnchors.push(anchor);
    next.layers.evidence = true;
    changedAnchorIds = [anchor.anchorId];
  } else if (event.kind === 'misconception') {
    const existing = next.misconceptions.find((m) => m.id === event.misconceptionId);
    if (existing) {
      existing.status = event.status;
      if (event.truthCardRef && !existing.truthCardRef) existing.truthCardRef = event.truthCardRef;
      for (const id of event.evidenceIds ?? []) if (!existing.evidenceIds.includes(id)) existing.evidenceIds.push(id);
    } else {
      next.misconceptions.push({
        id: event.misconceptionId,
        status: event.status,
        ...(event.truthCardRef ? { truthCardRef: event.truthCardRef } : {}),
        evidenceIds: [...new Set(event.evidenceIds ?? [])],
      });
    }
    if (event.status !== 'suspected') next.layers.misconception = true;
  } else if (event.kind === 'layer') {
    next.layers[event.layer] = event.value;
  } else if (event.kind === 'case') {
    next.nodes.push({ ...event.node });
    changedNodeIds = [event.node.id];
  }
  // rev1 后骨架冻结：patch 只增不改（不改既有节点/轴/端点）。
  next.skeleton.frozen = true;
  next.patchSeq = canvas.patchSeq + 1;
  next.appliedPatchIds = [...(canvas.appliedPatchIds ?? []), patchId];
  const checked = validateKnowledgeCanvas(next);
  if (checked.ok === false) return { canvas, record: null, outcome: 'invalid-result' };
  return {
    canvas: checked.canvas,
    record: {
      patchId,
      eventId: event.eventId,
      kind: event.kind,
      targetId,
      basePatchSeq: canvas.patchSeq,
      patchSeq: checked.canvas.patchSeq,
      baseSkeletonHash,
      changedNodeIds,
      changedAnchorIds,
      ...(context.at ? { at: context.at } : {}),
      ...(typeof context.turnIndex === 'number' ? { turnIndex: context.turnIndex } : {}),
    },
    outcome: 'applied',
  };
}

export interface BoardPatchUsageHistoryEntry {
  kind: string;
  turnIndex?: number;
}

/** 纯函数：从 patch 历史（本课/本板 lineage；BoardPatchRecord 或 BoardPatchHistoryEntry 皆可）汇总 usage。 */
export function summarizeBoardPatchUsage(
  history: readonly BoardPatchUsageHistoryEntry[],
  turnIndex: number,
): BoardPatchUsage {
  const last = history.length > 0 ? history[history.length - 1] : null;
  return {
    patchesThisLesson: history.length,
    patchesThisTurn: history.filter((record) => record.turnIndex === turnIndex).length,
    lastPatchTurn: typeof last?.turnIndex === 'number' ? last.turnIndex : null,
    lastPatchKind: (last?.kind ?? null) as BoardPatchEvent['kind'] | null,
  };
}

/** 回放一批已提交事件（按序逐个 apply；幂等；用于离线回放/补丁测试）。 */
export function applyBoardPatchEvents(
  canvas: KnowledgeCanvasV1,
  events: readonly BoardPatchEvent[],
  context: { sessionId: string; at?: string; turnIndex?: number },
): { canvas: KnowledgeCanvasV1; records: BoardPatchRecord[] } {
  let current = canvas;
  const records: BoardPatchRecord[] = [];
  for (const event of events) {
    const result = applyBoardPatch(current, event, context);
    if (result.record) {
      records.push(result.record);
      current = result.canvas;
    }
  }
  return { canvas: current, records };
}

/**
 * 纯函数：把本轮已计算的 lesson evidence（lessonEvidence 的 dialogue 行 + dialogueEvidence 原话）
 * 组装为 BoardPatchEvent[]，供 teaching-turn-engine.visuals 在 typed 板上调用 resolveBoardAction。
 *
 * 约束（红线）：只认 `lessonEvidence[].kind === 'dialogue'` 且 `correct === true` 的行
 * （lesson-contract 稳定 evidenceId 形如 `dialogue:<kc>:<turn>:<index>`）；不读 LLM 文本、不做关键词/语义判断。
 * 展示文本 quote 只从 `dialogueEvidence[index].evidence` 取（view-only，不写证据/不计分）。
 * 注意：该字段是 LLM 的第三人称语义摘要（prompt 约定「只写学生言行」），不是学员逐字原话——
 * 2026-12-24 起确定性渲染只把 messageId+quoteSha 锚定的引文当「原话」呈现；此类 evidenceId 锚点的摘要
 * 仅留给教师侧 facts / describeBoardForTeacher，不上学员板书的引文位（见 knowledge-canvas.ts 证据区规则）。
 * 锚点 role 用中性 `'quote'`（不拿 'support' 等语义值兜底）；同 evidenceId → 同 eventId（幂等）。
 * 注意：此 evidenceId 是 lesson-contract 证据 id（非 learner_evidence DB 行）——回合内没有已提交的
 * transfer:evidence 行可读（writer 在收束时跑），见报告「未完成/风险」。
 */
export function buildBoardEvidenceEventsFromLesson(input: {
  lessonEvidence?: unknown;
  dialogueEvidence?: unknown;
}): BoardEvidencePatchEvent[] {
  const lessonRows = Array.isArray(input.lessonEvidence) ? (input.lessonEvidence as Array<Record<string, unknown>>) : [];
  const dialogueRows = Array.isArray(input.dialogueEvidence) ? (input.dialogueEvidence as Array<Record<string, unknown>>) : [];
  const events: BoardEvidencePatchEvent[] = [];
  const seen = new Set<string>();
  for (const row of lessonRows) {
    if (!row || typeof row !== 'object') continue;
    if (row.kind !== 'dialogue') continue;
    if (row.correct !== true) continue;
    const evidenceId = String(row.evidenceId ?? '').trim();
    if (!evidenceId || seen.has(evidenceId)) continue;
    seen.add(evidenceId);
    const parts = evidenceId.split(':');
    const index = Number(parts[parts.length - 1]);
    const quote = Number.isInteger(index) && dialogueRows[index]
      ? String(dialogueRows[index].evidence ?? '').trim()
      : '';
    const turn = typeof row.turn === 'number' && Number.isFinite(row.turn) ? row.turn : undefined;
    const kcId = typeof row.kcId === 'string' && row.kcId.trim() ? row.kcId.trim() : undefined;
    const kcName = typeof row.kcName === 'string' && row.kcName.trim() ? row.kcName.trim() : undefined;
    events.push({
      kind: 'evidence',
      eventId: `lesson-evidence:${evidenceId}`,
      evidenceId,
      ...(kcId ? { kcId } : {}),
      ...(kcName ? { kcName: kcName.slice(0, 120) } : {}),
      ...(turn !== undefined ? { turn } : {}),
      ...(quote ? { quote: quote.slice(0, 300) } : {}),
      role: 'quote',
    });
  }
  return events;
}
