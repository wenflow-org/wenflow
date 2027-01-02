/**
 * 板书绘图调用（2026-10-28 接线）：把 board-probe 里跑通的 teaching-board-design 接进生产引擎。
 *
 * 与探针的差异：
 * - 走正式的 callPrompt（ACTIVE prompt / 模型路由 / 遥测 / 重试），不直连模型；
 * - 出口仍用 teaching-turn 的归一化（白名单图型 + spec 契约），保证前端渲染安全；
 * - 失败 fail-open：返回 null，由引擎保持旧板/无板，不阻断课堂。
 */
import { callPrompt } from '../../composers/prompt-composer';
import { loadPromptFile } from '../../composers/prompt-files/loader';
import { normalizeTeachingFigureForProbe, type TeachingFigure } from '../../skills/teaching-turn';
import { auditVisualCanvasGeometry } from '../../skills/teaching-turn/visual-canvas-guard';
import { FIGURE_KIND_GUIDE } from './teaching-visual.service';
import type { BoardIntent } from './board-intent';
import { BOARD_LESSON_KIND_GUIDE, isDegenerateMatrixFigure } from './board-lesson';
import { logger } from '../../utils/logger';
import { normalizeKnowledgeRefs, type KnowledgeCanvasKcRef } from '../../core/knowledge-canvas';
import type { BoardAnswerSource } from './board-answer-leak';
import { auditVisualCanvasAgainstLeaks, type BoardWithheldContext } from './answer-leak-guard';
import { createRetryBudget } from '../../core/retry-budget';

const rawBoardPrompt = loadPromptFile('skill:teaching-board-design')?.systemPrompt || '';

/**
 * 从 ACTIVE / A-B 提示词模板提取固定模板板书段（支持按 lessonPlan 拼对应图型契约）。
 * 通过 prepareSystemPrompt 运行而非 systemPromptOverride，确保 DB 的 ACTIVE 与 A/B 变体生效。
 */
export function extractStaticBoardSystemPrompt(
  rawPrompt: string,
  options: { lessonPlan?: boolean } = {},
): string {
  const base = String(rawPrompt || '')
    .replace(/<!--\s*mode:visual-canvas\s*-->[\s\S]*?<!--\s*\/mode:visual-canvas\s*-->\s*/g, '')
    .replace(/<!--\s*mode:full\s*-->[\s\S]*?<!--\s*\/mode:full\s*-->\s*/g, '')
    .replace(/<!--\s*\/?mode:load\s*-->\s*/g, '')
    .trim();
  if (!base) return '';
  return `${base}\n\n${options.lessonPlan ? BOARD_LESSON_KIND_GUIDE : FIGURE_KIND_GUIDE}`;
}

/**
 * 从 ACTIVE / A-B 提示词模板提取 visual-canvas 段，并按是否存在 knowledgeRefs 裁剪无关分支：
 * - hasKnowledgeRefs=true：剥除 legacy-only HTML/CSS 排版细则，聚焦轻量 typed knowledgeCanvas（降低输出 token 与耗时）；
 * - hasKnowledgeRefs=false：剥除 typed-only 契约，聚焦 legacy HTML/SVG 画布。
 * 未标分支注释的旧版提示词原样返回 visual-canvas 整段（完全向后兼容）。
 */
/** 声明式交互原语开关（默认开启，BOARD_INTERACTIVE_BLOCKS=0 可一键关闭）。 */
export function isInteractiveBoardEnabled(raw?: string | null): boolean {
  const value = String(raw ?? process.env.BOARD_INTERACTIVE_BLOCKS ?? '1').trim().toLowerCase();
  return !(value === '0' || value === 'false' || value === 'off' || value === 'no');
}

/**
 * 是否允许无 knowledgeRefs 时回退手写 Legacy HTML/SVG 白板（默认关闭）。
 * 当轮结构对照与微交互由导师同源 Blocks（interactiveWidget）承担；左栏白板默认只做 Typed knowledgeCanvas 整课地图。
 * 应急回滚开关：BOARD_LEGACY_HTML_ENABLED=1。
 */
export function isLegacyHtmlBoardEnabled(raw?: string | null): boolean {
  const value = String(raw ?? process.env.BOARD_LEGACY_HTML_ENABLED ?? '0').trim().toLowerCase();
  return value === '1' || value === 'true' || value === 'on' || value === 'yes';
}

export function extractVisualCanvasSystemPrompt(
  rawPrompt: string,
  options: { hasKnowledgeRefs?: boolean } = {},
): string {
  const source = String(rawPrompt || '');
  const match = source.match(/<!--\s*mode:visual-canvas\s*-->([\s\S]*?)<!--\s*\/mode:visual-canvas\s*-->/);
  let block = (match ? match[1] : source).trim();
  if (!block) return '';
  if (options.hasKnowledgeRefs === true) {
    block = block
      .replace(/<!--\s*visual-canvas:legacy-only\s*-->[\s\S]*?<!--\s*\/visual-canvas:legacy-only\s*-->\s*/g, '')
      .replace(/<!--\s*\/?visual-canvas:typed-only\s*-->\s*/g, '');
  } else if (options.hasKnowledgeRefs === false) {
    block = block
      .replace(/<!--\s*visual-canvas:typed-only\s*-->[\s\S]*?<!--\s*\/visual-canvas:typed-only\s*-->\s*/g, '')
      .replace(/<!--\s*\/?visual-canvas:legacy-only\s*-->\s*/g, '');
  } else {
    block = block.replace(/<!--\s*\/?visual-canvas:(?:typed|legacy)-only\s*-->\s*/g, '');
  }
  const normalized = block.replace(/\n{3,}/g, '\n\n').trim();
  // 三权分立：整课板书（session.board）仅产出左栏只读板书；交互组件改为导师同源按轮产出（interactiveWidget）。
  return normalized;
}

const VISUAL_CANVAS_SYSTEM = extractVisualCanvasSystemPrompt(rawBoardPrompt);
const BOARD_DESIGNER_PROMPT = rawBoardPrompt
  ? rawBoardPrompt
      .replace(/<!--\s*mode:visual-canvas\s*-->[\s\S]*?<!--\s*\/mode:visual-canvas\s*-->\s*/g, '')
      .replace(/<!--\s*mode:full\s*-->[\s\S]*?<!--\s*\/mode:full\s*-->\s*/g, '')
      .replace(/<!--\s*\/?mode:load\s*-->\s*/g, '')
      .trim()
  : '';

/**
 * 生成式知识可视化白板开关（2026-12-10）：默认开启，BOARD_VISUAL_CANVAS=0 可一键回退到旧固定模板白板。
 */
export function isVisualCanvasBoardEnabled(raw?: string | null): boolean {
  const value = String(raw ?? process.env.BOARD_VISUAL_CANVAS ?? '1').trim().toLowerCase();
  return !(value === '0' || value === 'false' || value === 'off' || value === 'no');
}
const BOARD_DESIGNER_SYSTEM = extractStaticBoardSystemPrompt(rawBoardPrompt, { lessonPlan: false });
const LESSON_BOARD_DESIGNER_SYSTEM = extractStaticBoardSystemPrompt(rawBoardPrompt, { lessonPlan: true });
/**
 * teaching-board-design 是 teaching-turn 的视觉翻译器，要和它跑在同一档对话模型上。
 *
 * 2026-12-10 起改为**跟随平台默认**，不再硬钉具体模型：
 * 此前这里写死 `deepseek-v4.1-flash`，理由是「不配置时路由会落到平台默认的
 * deepseek-v4.1-flash-JUDGE（评测专用、无可用渠道）会 503」——那个理由随平台默认模型
 * 换成正式的对话模型后已不成立。硬钉的真实后果是：管理端把平台模型换成 muse-ember-1.1 后，
 * 这个技能仍静默跑 deepseek，UI 显示与实际调用不一致（换模型走查时才发现）。
 *
 * 保留 `BOARD_DESIGNER_MODEL` 环境变量作为应急出口（某个模型画板图不稳定时可单独钉回），
 * 未设置时返回 undefined → 交给路由按 skill_model_configs → 平台默认解析，与其他技能同一套。
 */
const BOARD_DESIGNER_MODEL = process.env.BOARD_DESIGNER_MODEL?.trim() || undefined;

export interface BoardDesignRequest {
  task: { title: string; description: string; taskType: string; material?: string | null; verifiedFacts?: string[] | null };
  scenario: { subject: string; topic: string; learnerLevel: string };
  studentSays: string;
  kindHint?: string | null;
  questionIntent: BoardIntent;
  lastTeacherReply?: string | null;
  lessonAnchor?: { mainQuestion: string; criteria: string[] } | null;
  instruction: string;
}

/**
 * 载荷投影（2026-11-08 全 skill 缓存调查）：提示词的「输入说明」只声明了
 * task / scenario / studentSays / kindHint / questionIntent / lastTeacherReply
 * （另加退板契约用的顶层 instruction），而 questionIntent 里还挂着 reason——
 * 那是给日志与老师侧看的**确定性解释串**（见 board-intent.ts 的 reasonParts），
 * 提示词零引用，属审计元数据泄漏进载荷，逐轮剥掉。
 */
function toBoardDesignPayload(request: BoardDesignRequest): Record<string, unknown> {
  const { reason: _reason, ...intent } = (request.questionIntent || {}) as BoardIntent & { reason?: string };
  // 2026-12-13 前缀缓存优化：整课恒定的 task/scenario/lessonAnchor 前置，逐回合变化的交互与指令后置。
  return {
    task: request.task,
    scenario: request.scenario,
    ...(request.lessonAnchor !== undefined ? { lessonAnchor: request.lessonAnchor } : {}),
    studentSays: request.studentSays,
    ...(request.kindHint !== undefined ? { kindHint: request.kindHint } : {}),
    questionIntent: intent,
    ...(request.lastTeacherReply !== undefined ? { lastTeacherReply: request.lastTeacherReply } : {}),
    instruction: request.instruction,
  };
}

/**
 * teaching-board-design 的输出规格统一是 `{kind, spec}`，但 position-line 的契约（以及 teaching-turn
 * 的归一化器）要求 axis/marks/spans 在**顶层**。模型按统一规格把它们塞进 spec，归一化会
 * 整块拒绝（f10 实测：消费金额排队那张板因此没上墙）。这里只对 position-line 做拆包。
 */
function flattenPositionLineSpec(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  const figure = raw as Record<string, unknown>;
  if (String(figure.kind ?? '') !== 'position-line') return raw;
  const spec = figure.spec;
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return raw;
  if (figure.axis || figure.marks || figure.spans || figure.guides) return raw;
  const merged: Record<string, unknown> = { ...figure };
  delete merged.spec;
  return { ...merged, ...(spec as Record<string, unknown>) };
}

/**
 * 解析 teaching-board-design 的输出。
 *
 * `{"figure": null, "reason": "…"}` 是**合法且被鼓励**的一种回答（2026-11-02 实测驱动）：
 * 当任务的学习对象本身就是一组待读/待标注的句子、段落、题目时，板书只能退化成
 * 「把材料概括成结论短语 + 截断原文」——实测一节「在 6 个句子上标时间标志词」的课，
 * 板上 6 格写成「1 报告已完成 / 2 工作未决定…」，英文原句被截成「I have already finish…」，
 * 学生既读不到句子、又白拿了结论，板子对这节课是负价值。
 *
 * 必须**先判 null 再取 `?? output`**：`figure: null` 会被 `??` 当成 nullish 而回退到整个对象，
 * 归一化器收到 `{figure:null, reason}` 只会判 rejected-by-normalizer，然后白白重试一次。
 */
export function resolveBoardDesignerOutput(output: unknown):
  | { outcome: 'declined'; reason: string }
  | { outcome: 'figure'; figure: unknown } {
  const record = output && typeof output === 'object' ? (output as Record<string, unknown>) : null;
  if (record && 'figure' in record && record.figure === null) {
    return { outcome: 'declined', reason: typeof record.reason === 'string' && record.reason.trim() ? record.reason.trim() : 'teaching-board-design declined' };
  }
  return { outcome: 'figure', figure: record?.figure ?? output };
}

/** 材料条目：任务描述里「1. …」「2. …」这类编号原文（≥3 条才算成组材料） */
function numberedMaterialItems(taskDescription: string): string[] {
  const text = String(taskDescription || '');
  const items = text
    .split(/(?=(?:^|\s)\d{1,2}\s*[.、)]\s)/)
    .map((chunk) => chunk.replace(/^\s*\d{1,2}\s*[.、)]\s*/, '').trim())
    .filter((item) => item.length >= 20);
  return items.length >= 3 ? items : [];
}

/**
 * 材料被「概括成结论」的板（确定性拒绝，2026-11-02）：
 * 板面 ≥3 格用「编号 + 短语」的形态摆着（如「1 报告已完成」），但每格都没带上对应编号的材料原文——
 * 这正是把待读材料当成「图」的失败形态：学生读不到材料，结论反倒先给了。
 * 与提示词里的既有口径一致（teaching-board-design 规则 4「只是把句子装进框的，不要画」；
 * 图型指南「表格、清单、分栏、步骤这类内容写在正文里」），这里把它变成不会漏的判据。
 * 只在「任务描述里确有 ≥3 条成组编号材料」时生效——普通讲解板不受影响。
 */
export function declinesParaphrasedMaterialBoard(taskDescription: string, figure: TeachingFigure | null): boolean {
  if (!figure) return false;
  const items = numberedMaterialItems(taskDescription);
  if (items.length < 3) return false;
  const labels: string[] = [];
  const collect = (value: unknown, depth = 0): void => {
    if (depth > 6 || !value) return;
    if (Array.isArray(value)) { value.forEach((v) => collect(v, depth + 1)); return; }
    if (typeof value !== 'object') return;
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      // 只看 label（实体的名字），不看 sub——sub 正是被截断的那一层，不构成材料本体
      if (key === 'label' && typeof v === 'string') labels.push(v.trim());
      else collect(v, depth + 1);
    }
  };
  collect((figure as { spec?: unknown }).spec);
  const indexed = labels
    .map((label) => ({ label, index: Number(label.match(/^\s*(\d{1,2})\s*[.、)]?\s/)?.[1] ?? NaN) }))
    .filter((entry) => Number.isInteger(entry.index));
  if (indexed.length < 3) return false;
  const verbatim = indexed.some(({ label }) => items.some((item) => label.includes(item.slice(0, 12)) || item.includes(label)));
  return !verbatim;
}

export async function designBoard(
  request: BoardDesignRequest,
  context: { userId?: string; sessionId?: string; taskId?: string },
  options: { lessonPlan?: boolean } = {},
): Promise<{ figure: TeachingFigure | null; reason: string }> {
  const systemPrompt = options.lessonPlan ? LESSON_BOARD_DESIGNER_SYSTEM : BOARD_DESIGNER_SYSTEM;
  if (!systemPrompt) return { figure: null, reason: 'teaching-board-design prompt missing' };
  let lastReason = 'teaching-board-design call failed';
  // 归一化拒绝（图型契约不成立/两栏逐行相同）是模型选错了形状，不是调用失败：
  // 换一条纠偏指令重画一次，仍不行才 fail-open。温度随重试抬高，避免 0 温稳定复现同一种错。
  // 2026-11-26 新增一类纠偏：空壳矩阵（只有 ✓/— 状态符号、没有可读内容）——挂载层的退化判定发生在
  // 绘图之后、下游，此前从不回传给绘图员，空壳板一路存活到第 8 版。现在带纠偏指令重画一次。
  let retryKind: 'normalizer' | 'degenerate' = 'normalizer';
  const retryRequest = (): BoardDesignRequest => (retryKind === 'degenerate'
    ? {
      ...request,
      instruction: `${request.instruction}\n上一次板面被系统退回（${lastReason}）：格子里只有 ✓/—/≡ 这类状态符号，学生读不出任何内容。请重画——把材料里的表格内容直接写进格子（matrix 的 cells[].t：一行一格一个短语，例如「线粒体基质」「2 丙酮酸 + 6 H₂O」），并用 rowSegments 给每行标上教学段；材料里没有可写进表格的内容时，改画能承载关系的其它图型，或声明不画。`,
      questionIntent: {
        ...request.questionIntent,
        instruction: `${request.questionIntent.instruction}\n上一次板面被系统退回（${lastReason}），请把内容写进格子后重画。`,
      },
    }
    : {
      ...request,
      instruction: `${request.instruction}\n上一次板面被系统校验拒绝（${lastReason}）：两栏每行文字完全相同、或结构契约不成立。请重画——左右两栏必须逐行能看出差异；若两栏只是同一批数据的两种排版，改用 position-line / range-bar / matrix 这类能承载真实关系的图型。`,
      questionIntent: {
        ...request.questionIntent,
        instruction: `${request.questionIntent.instruction}\n上一次板面被系统校验拒绝（${lastReason}），请换一种能真正承载当前关系的图型重画。`,
      },
    });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const requestForAttempt = attempt === 0 ? request : retryRequest();
    try {
      const result = await callPrompt<BoardDesignRequest, { figure?: unknown }>({
        agentId: 'skill:teaching-board-design',
        defaultSystemPrompt: rawBoardPrompt,
        requireActivePrompt: true,
        caller: { skillId: 'teaching-board-design' },
        prepareSystemPrompt: (activePrompt) => extractStaticBoardSystemPrompt(activePrompt, options) || systemPrompt,
        buildUserPayload: (payload) => toBoardDesignPayload(payload),
        normalizeOutput: (parsed) => parsed,
      }, requestForAttempt, {
        ...context,
        ...(context.sessionId ? { conversationId: context.sessionId } : {}),
        // 外层已有 attempt=0/1 纠偏重画循环，收紧单次调用 retryBudget 避免内层放大到 4 次上游尝试。
        retryBudget: createRetryBudget({ maxUpstreamAttempts: 1, maxTransportRetries: 0, maxLogicalRetries: 0 }),
        // 默认由 skill-reliability-profiles 关闭思考模式；保留 32k 输出余量，避免未命中公开注册表别名的上游
        // 模型（无法下发 thinking:disabled）在推理后触发 TRUNCATED_OUTPUT 重试。
        generationOverride: {
          model: BOARD_DESIGNER_MODEL,
          temperature: attempt === 0 ? 0.2 : 0.45,
          maxTokens: 32_768,
        },
      });
      if (!result.success || !result.output) {
        return { figure: null, reason: result.error?.message || 'teaching-board-design call failed' };
      }
      const resolved = resolveBoardDesignerOutput(result.output);
      if (resolved.outcome === 'declined') {
        // 明确声明「这块不该画板」：不重试（重试只会逼它硬画一张）。
        return { figure: null, reason: `teaching-board-design declined: ${resolved.reason}` };
      }
      const normalized = normalizeTeachingFigureForProbe(flattenPositionLineSpec(resolved.figure));
      if (normalized.figure && declinesParaphrasedMaterialBoard(request.task.description, normalized.figure)) {
        // 材料被概括成结论短语的板对这节课是负价值：撤板，让材料回到对话正文里（老师侧有
        // 「无 boardContext → reply 必须纯文本自足」的既有闸兜住）。
        return { figure: null, reason: 'material-paraphrase-board（板面把编号材料概括成短语，学生读不到材料本体）' };
      }
      if (normalized.figure && attempt === 0 && isDegenerateMatrixFigure(normalized.figure)) {
        retryKind = 'degenerate';
        lastReason = 'degenerate-matrix：板上只有状态符号、没有可读内容';
        logger.info('[AITeaching] 首版板书是空壳矩阵，带纠偏指令重画一次', {
          sessionId: context.sessionId,
          taskId: context.taskId,
          rows: ((normalized.figure.spec as { rowLabels?: unknown[] } | undefined)?.rowLabels ?? []).length,
        });
        continue;
      }
      if (normalized.figure || normalized.reason !== 'rejected-by-normalizer' || attempt === 1) {
        return normalized;
      }
      retryKind = 'normalizer';
      lastReason = normalized.reason;
    } catch (error) {
      return { figure: null, reason: error instanceof Error ? error.message : String(error) };
    }
  }
  return { figure: null, reason: lastReason };
}

export interface VisualCanvasBoardRequest {
  task: { title: string; description: string; taskType: string; material?: string | null; verifiedFacts?: string[] | null };
  scenario: { subject: string; topic: string; learnerLevel: string };
  studentSays: string;
  teacherReply: string;
  previousBoard?: { title: string; visualSummary: string; html?: string } | null;
  lessonAnchor?: { mainQuestion: string; criteria: string[] } | null;
  turnIndex?: number;
  /**
   * D1 typed 生成：本课可引用的 truthCard 标识（kcId + truthCardVersion，来自 context.taskKcs 的 truthCard）。
   * 仅在非空时进 payload 的 `knowledgeRefs`；缺省 → prompt 走 legacy html（不编造 kcRefs）。
   */
  knowledgeRefs?: KnowledgeCanvasKcRef[] | null;
  /**
   * 防泄题 Phase 1：本轮未揭晓问题域（进 LLM 动态尾部，不含任何答案键原文）。
   */
  withheldContext?: BoardWithheldContext | null;
  /**
   * 防泄题 Phase 1：仅用于落板前确定性防泄硬闸（绝不序列化进 LLM payload！）。
   */
  answerSource?: BoardAnswerSource | null;
}

export type VisualCanvasDesignResult =
  | { outcome: 'figure'; action: 'grow' | 'replace'; figure: TeachingFigure; summary: string; reason: 'ok' }
  | { outcome: 'keep'; reason: string }
  | { outcome: 'failed'; reason: string };

/**
 * D1 出处校验：模型 typed `knowledgeCanvas.kcRefs` 必须逐条原样来自输入 `knowledgeRefs`。
 * 输入没有 refs 却自造 kcRefs、或改写/增补了 kcId/truthCardVersion → 判为不可信 typed：
 * 调用方丢弃该 knowledgeCanvas 并 fail-open 回退 legacy html（不阻断，不把伪造依据带上板）。
 * 只做引用完整性校验，不判断学科语义（语义/图型结构仍由 core validateKnowledgeCanvas 判）。
 */
export function knowledgeCanvasRefsTrusted(rawCanvas: unknown, knowledgeRefs: readonly KnowledgeCanvasKcRef[]): boolean {
  if (knowledgeRefs.length === 0) return false;
  if (!rawCanvas || typeof rawCanvas !== 'object' || Array.isArray(rawCanvas)) return false;
  const rawRefs = (rawCanvas as { kcRefs?: unknown }).kcRefs;
  if (!Array.isArray(rawRefs) || rawRefs.length === 0) return false;
  const allowed = new Set(knowledgeRefs.map((ref) => `${ref.kcId}::${ref.truthCardVersion}`));
  for (const raw of rawRefs) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
    const kcId = typeof (raw as { kcId?: unknown }).kcId === 'string' ? (raw as { kcId: string }).kcId.trim() : '';
    const version = typeof (raw as { truthCardVersion?: unknown }).truthCardVersion === 'string'
      ? (raw as { truthCardVersion: string }).truthCardVersion.trim()
      : '';
    if (!kcId || !version || !allowed.has(`${kcId}::${version}`)) return false;
  }
  return true;
}

/**
 * 生成式知识可视化白板（2026-12-10）：
 * 在老师本轮正文定稿并早发（emitEarlyReplyDelta）之后运行，把抽象讲解直接翻译为
 * 语义化 SVG 或带克制微交互的沙箱画布（kind: 'visual-canvas'）。
 * D1（2026-12-21）：带 knowledgeRefs 时 prompt 优先生成 typed knowledgeCanvas（确定性 SVG + facts）；
 * 无 refs/坏 typed → fail-open 回退 legacy html（旧行为不变）。
 */
export async function designVisualCanvasBoard(
  request: VisualCanvasBoardRequest,
  context: { userId?: string; sessionId?: string; taskId?: string },
): Promise<VisualCanvasDesignResult> {
  if (!VISUAL_CANVAS_SYSTEM) {
    return { outcome: 'failed', reason: 'visual-canvas prompt missing' };
  }
  // 只把「kcId + truthCardVersion 都非空」的引用交给模型（不补默认值、不编造）；空 → payload 不带该字段。
  const knowledgeRefs = normalizeKnowledgeRefs(request.knowledgeRefs);
  const legacyHtmlEnabled = isLegacyHtmlBoardEnabled();
  if (knowledgeRefs.length === 0 && !legacyHtmlEnabled) {
    return { outcome: 'keep', reason: 'legacy-html-board-disabled' };
  }
  const previousHtmlClip = request.previousBoard?.html
    ? request.previousBoard.html.slice(0, 8000)
    : undefined;
  // 2026-12-13 前缀缓存优化：整课恒定的 task/scenario/lessonAnchor 前置，
  // 逐回合变化的 studentSays/teacherReply/previousBoard(最高8KB)/turnIndex 后置。
  const wantsInteractiveUpgrade = isInteractiveBoardEnabled()
    && Boolean(request.previousBoard)
    && /滑块|交互|互动|拖动|调参|切换|按钮|控制变量|模拟|动手/.test(String(request.studentSays || ''));
  const payload = {
    task: request.task,
    scenario: request.scenario,
    lessonAnchor: request.lessonAnchor ?? null,
    // 整课恒定 → 放前缀段；缺省时不出现（旧 payload 逐字节不变）。
    ...(knowledgeRefs.length ? { knowledgeRefs } : {}),
    studentSays: request.studentSays,
    teacherReply: request.teacherReply,
    previousBoard: request.previousBoard
      ? {
          title: request.previousBoard.title,
          visualSummary: request.previousBoard.visualSummary,
          ...(previousHtmlClip ? { html: previousHtmlClip } : {}),
        }
      : null,
    turnIndex: request.turnIndex ?? 1,
    // 放动态尾部，不打断 task/scenario/lessonAnchor/knowledgeRefs 的前缀缓存；绝不含答案键原文
    ...(request.withheldContext ? { withheldContext: request.withheldContext } : {}),
    ...(wantsInteractiveUpgrade
      ? {
          interactiveUpgradeHint: '学生明确希望进行互动探索（滑块/切换/推演/开关），请不要返回 keep，请直接用 action:"replace" 输出 figure.spec.interactiveBoard（四选一：param-explorer / case-switcher / step-stepper / hypothesis-toggle）。',
        }
      : {}),
  };

  let lastReason = 'visual-canvas call failed';
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const result = await callPrompt<typeof payload, { action?: unknown; reason?: unknown; figure?: unknown }>({
        agentId: 'skill:teaching-board-design',
        defaultSystemPrompt: rawBoardPrompt,
        requireActivePrompt: false,
        caller: { skillId: 'teaching-board-design' },
        prepareSystemPrompt: (activePrompt) =>
          extractVisualCanvasSystemPrompt(activePrompt, { hasKnowledgeRefs: knowledgeRefs.length > 0 })
          || extractVisualCanvasSystemPrompt(rawBoardPrompt, { hasKnowledgeRefs: knowledgeRefs.length > 0 }),
        buildUserPayload: (p) => (attempt === 0
          ? p
          : {
              ...p,
              retryCorrection: `上一次输出未通过校验（${lastReason}）。请严格输出 JSON：输入带 knowledgeRefs 时优先输出合法 knowledgeCanvas（schema=knowledge-canvas/v1，kcRefs 原样照抄输入 knowledgeRefs，字段与引用完整）；否则（或给不出合法 typed 时）html 必须包含有效 <svg> 或可视化 <div>。严禁外链 URL、fetch、parent/top 访问、文本输入框或空壳大纲。`,
            }),
        normalizeOutput: (parsed) => parsed,
        // 外层已有 attempt=0/1 纠偏重画循环，关闭内层 prompt/transport 嵌套重试，避免 2×4 放大延迟。
        retryStrategy: { maxAttempts: 1, transportMaxRetries: 0 },
      }, payload, {
        ...context,
        ...(context.sessionId ? { conversationId: context.sessionId } : {}),
        // 外层已有 attempt=0/1 纠偏重画循环，收紧单次调用 retryBudget 避免内层放大到 4 次上游尝试。
        retryBudget: createRetryBudget({ maxUpstreamAttempts: 1, maxTransportRetries: 0, maxLogicalRetries: 0 }),
        generationOverride: {
          model: BOARD_DESIGNER_MODEL,
          temperature: attempt === 0 ? 0.35 : 0.5,
          // 保留 32k 余量，避免未命中公开注册表别名的上游模型仍推理时在正文前截断。
          maxTokens: 32_768,
        },
      });
      if (!result.success || !result.output) {
        lastReason = result.error?.message || 'visual-canvas call failed';
        continue;
      }
      const out = result.output as Record<string, unknown>;
      const actionRaw = String(out.action ?? '').trim().toLowerCase();
      if (actionRaw === 'keep' || out.figure === null) {
        return {
          outcome: 'keep',
          reason: typeof out.reason === 'string' && out.reason.trim() ? out.reason.trim() : 'visual-canvas keep',
        };
      }
      const rawFigure = (out.figure && typeof out.figure === 'object' ? out.figure : out) as Record<string, unknown>;
      const specRaw = (rawFigure.spec && typeof rawFigure.spec === 'object' ? rawFigure.spec : rawFigure) as Record<string, unknown>;
      const action: 'grow' | 'replace' = actionRaw === 'grow' ? 'grow' : 'replace';
      const specForNormalize: Record<string, unknown> = { ...specRaw, mode: action };
      // D1 出处校验：typed 的 kcRefs 必须原样来自输入 knowledgeRefs（含「输入无 refs 却自造」→ 不可信）。
      // 不可信 typed 视为坏 typed：丢掉 knowledgeCanvas，交给 normalize 的 legacy fail-open 路径
      // （同轮有合法 html 就回落 legacy；没有则判无效重试一次，最终仍失败才 fail-open）。
      if ('knowledgeCanvas' in specForNormalize && !knowledgeCanvasRefsTrusted(specForNormalize.knowledgeCanvas, knowledgeRefs)) {
        delete specForNormalize.knowledgeCanvas;
        logger.warn('[AITeaching] visual-canvas typed knowledgeCanvas 未原样引用输入 knowledgeRefs，已忽略并回退 legacy', {
          sessionId: context.sessionId,
          taskId: context.taskId,
          providedRefCount: knowledgeRefs.length,
        });
      }
      if (knowledgeRefs.length > 0 && !legacyHtmlEnabled && !('knowledgeCanvas' in specForNormalize)) {
        delete specForNormalize.html;
      }
      const normalized = normalizeTeachingFigureForProbe({
        kind: 'visual-canvas',
        spec: specForNormalize,
      });
      if (normalized.figure) {
        const spec = (normalized.figure.spec ?? {}) as Record<string, unknown>;
        const leakIssues = auditVisualCanvasAgainstLeaks({
          figure: normalized.figure,
          withheldContext: request.withheldContext,
          answerSource: request.answerSource,
        });
        if (leakIssues.length > 0) {
          const detail = leakIssues
            .slice(0, 4)
            .map((i) => `${i.location}「${i.text}」(${i.code})`)
            .join('；');
          if (attempt === 0) {
            lastReason = `白板泄题/剧透拦截（${detail}）：请移除或中性化上述含答案/结论的标题或节点，只保留题目现象与对比骨架`;
            logger.warn('[AITeaching] visual-canvas 命中防泄题硬闸，触发一次定向中性化重画', {
              sessionId: context.sessionId,
              taskId: context.taskId,
              issues: leakIssues.slice(0, 4),
            });
            continue;
          }
          logger.warn('[AITeaching] visual-canvas 重画后仍命中防泄题硬闸，fail-safe 退回 keep（不展示泄题白板）', {
            sessionId: context.sessionId,
            taskId: context.taskId,
            faultCategory: 'MODEL_ANSWER_LEAK',
            mitigationApplied: 'block-spoiler-board-fallback-keep',
            issues: leakIssues.slice(0, 4),
          });
          return { outcome: 'keep', reason: `board-answer-leak-blocked: ${detail}` };
        }
        const htmlStr = typeof spec.html === 'string' ? spec.html : '';
        const geoIssues = auditVisualCanvasGeometry(htmlStr);
        if (geoIssues.length > 0 && attempt === 0) {
          lastReason = `几何排版缺陷：${geoIssues.map((i) => i.message).join('；')}`;
          logger.info('[AITeaching] visual-canvas 检测到 SVG 溢出，触发一次定向修复', {
            sessionId: context.sessionId,
            taskId: context.taskId,
            issues: geoIssues.map((i) => i.code),
          });
          continue;
        }
        return {
          outcome: 'figure',
          action,
          figure: normalized.figure,
          summary: String(spec.visualSummary ?? spec.title ?? '白板已更新'),
          reason: 'ok',
        };
      }
      lastReason = normalized.reason || 'visual-canvas-rejected';
    } catch (error) {
      lastReason = error instanceof Error ? error.message : String(error);
    }
  }
  return { outcome: 'failed', reason: lastReason };
}
