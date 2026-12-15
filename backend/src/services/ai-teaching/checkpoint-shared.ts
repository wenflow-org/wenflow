/**
 * 检查点共享解析（AITeachingCoordinator/teaching-checkpoint 共用，避免循环依赖）
 *
 * 出题时机与频次只有 `shouldEmitCheckpoint`（teaching-checkpoint）一个权威（2026-11-11）。
 * 旧「出题节奏票」（CHECKPOINT_MIN_TURNS 等三个常量与 checkpointRhythmMinTurns）自那之后
 * 没有任何调用方，已于 2026-11-30 删除——查「N 条消息」的出题节奏会一无所获，这是有意的。
 */
import { createHash } from 'crypto';
import type { TeachingKnowledgePointState } from './TeachingSessionRepository';
import type { BranchState, DialogueSemanticEvidence, ExitTicket, LessonContract, LessonReport } from './lesson-contract';
import type { SupplementSlot } from './teaching-supplement.service';
import type { ReviewPlan } from '../memory/review-plan.service';
import type { BoardState } from './board-state';

/**
 * 「不可观测」与「低理解度」是两件事（2026-11-01 走查修复）。
 *
 * 背景（用户走查原话：「课堂当中，为什么一句话两句话就测试呢」）：模型在**没有可引用证据**时
 * 被旧规则要求「understanding 取低值」，于是「观测不到」被写成了一个低数字；下游确定性闸门
 * 只认数字——旧的节奏函数（`checkpointRhythmMinTurns(0.2)`，已删除）把出题间隔压到 2 条消息，学生刚说一两句就被测。
 * **根因是把「没有读数」与「读数是低」混为一谈**。
 *
 * 本函数把理解度读数统一解析为 `number | null`：只有一个**真正有限**的数才算读数；
 * null / undefined / 空串 / 非数值一律解析为 `null`（无读数），由消费方按「不加速、不否决」处理。
 */
export function resolveUnderstandingReading(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * 「卡点」的硬口径：有原话证据支撑的困惑点数量（2026-11-01 走查修复）。
 *
 * 课堂里有两条困惑通道，硬度完全不同：
 * - `analysis.confusionPoints`：**软通道**——模型可自由给出、无证据要求（实测 51.9% 的回合都有），
 *   直接当「学生卡住了」用，会把每轮老师都说成在挖卡点，也把阶段机频繁推进到 intervention；
 * - `analysis.misconceptions`：**硬通道**——`evidence` 必须能在学生本轮原话里逐字定位
 *   （`skills/teaching-turn` 的 `normalizeMisconceptions` 逐条核对，定位不到整条丢弃，实测 19.6%）。
 *
 * 学生可见的「发现卡点」chip 与「干预」阶段判定都改用本口径；软通道仍保留在分析里供遥测/复盘，
 * 只是不再单独驱动学生可见结论。
 */
export function countEvidencedConfusions(analysis: unknown): number {
  const list = (analysis as { misconceptions?: unknown })?.misconceptions;
  if (!Array.isArray(list)) return 0;
  return list.reduce((count, item) => {
    const evidence = (item as { evidence?: unknown })?.evidence;
    return typeof evidence === 'string' && evidence.trim() ? count + 1 : count;
  }, 0);
}
/**
 * 同一检查点重答上限（2026-10-03 完结课堂裸审计 P1 实证）：同一道题被逐轮原样重发，最极端
 * 36 次/节、50/60 节课中招，学员每次照合同答同一选项——「答错保留 pendingCheckpoint」缺上限，
 * 课堂在同一个确认点上空转直到 LEARN_AUTO_TURN_CAP=40 才停。达到该次数仍未通过即强制消费
 * pendingCheckpoint（老师可换题/推进），不再原地循环。
 */
export const CHECKPOINT_MAX_ATTEMPTS = 2;

export interface SessionArtifacts {
  endReason?: string | null;
  pausedAt?: string | null;
  pausedDurationMs?: number | null;
  allowWebSupplement?: boolean | null;
  linkReadCount?: number | null;
  resetAt?: string | null;
  initialKnowledgeState?: TeachingKnowledgePointState[];
  lessonContract?: LessonContract | null;
  lessonReport?: LessonReport | null;
  branchState?: BranchState | null;
  exitTicket?: ExitTicket | null;
  exitTicketHistory?: ExitTicket[];
  supplement?: SupplementSlot | null;
  memoryWarmup?: ReviewPlan | null;
  board?: BoardState | null;
  boardHistory?: unknown[];
  pendingCheckpoint?: unknown;
  pathBackgroundContext?: Record<string, unknown> | null;
  frozenTeachingPrefix?: unknown;
  completionTargets?: unknown[];
  [key: string]: unknown;
}

/**
 * 读取跨回合认知对话语义证据（P0-4）：写入侧在 sessionArtifacts.dialogueEvidence
 * （teaching-turn-engine.commit-state.ts），读取侧必须同层读；顶层旧键仅作兼容回退。
 * 此前 evaluation / phase 读顶层 previousTeachingState.dialogueEvidence → 恒空，
 * dialogue 课每轮丢掉上一轮全部独立证据。
 */
export function resolveDialogueEvidence(
  teachingState: Record<string, unknown> | null | undefined,
  sessionArtifacts?: Record<string, unknown> | null,
): DialogueSemanticEvidence[] {
  const artifacts = sessionArtifacts ?? parseSessionArtifacts(teachingState);
  const nested = (artifacts as { dialogueEvidence?: unknown } | null | undefined)?.dialogueEvidence;
  if (Array.isArray(nested)) return nested as DialogueSemanticEvidence[];
  const legacy = teachingState?.dialogueEvidence;
  return Array.isArray(legacy) ? legacy as DialogueSemanticEvidence[] : [];
}

export function parseSessionArtifacts(teachingState: Record<string, unknown> | null | undefined): SessionArtifacts {
  return (teachingState?.sessionArtifacts || {}) as SessionArtifacts;
}

/* ────────────────────────── 概念归属（F1 修复轮 a，2026-10-06） ──────────────────────────
 * R1 finding A2 / R2 判定#8：checkpoint 的 learner_evidence payload 不带 conceptKey/conceptId
 * （R1 H2 全库 0/5955）——失败证据不知道自己是哪个概念的，掌握聚合与跨课归位全部失锚；
 * 失败还被路由到路径骨架的 concept-N 序列占位（R2 复现 3 行 + misconception_ledger 8 行证据）。
 * 本组纯函数是「当前教学点 → 概念归属」的唯一定义点：无模型键时按点名字派生确定性键
 * （同名跨课同键），标注 source='derived'；确实无点名 → null（宁缺勿挂占位键）。
 */

/** 路径生成骨架的 concept-N 序列占位形态（唯一定义点已迁到 memory/concept-key，registry 侧同用） */
export { isPlaceholderConceptKey } from '../memory/concept-key';

/** 概念名归一（键派生口径）：剔除全部空白 + 小写，同名异写派生同键 */
export function normalizeConceptName(name: unknown): string {
  return String(name ?? '').trim().toLowerCase().replace(/\s+/g, '');
}

/**
 * 简答要点包含判定的归一口径（**唯一来源**）：小写、去空白与常见标点。
 * 判分侧（teaching-checkpoint.ts#judgeCheckpointAnswer）与答案泄漏检测
 * （teaching-turn/index.ts#filterAnswerLeakingKeywords）必须共用本函数——
 * 两边口径一旦漂移，泄漏检测就会误杀合法要点或漏掉真泄漏。
 */
export function normalizeForKeywordMatch(text: unknown): string {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[\s，。、；：！？,.;:!?（）()【】[\]"'“”‘’—-]/g, '');
}

/* ─────────────── 检查点题面完整性（2026-12-04 外部深测 P0-2） ───────────────
 * 病历单形态：模型输出 `type: single_choice`、题面「下面哪句说法有问题？指出错在哪、依据是什么。」，
 * 但没有 options；`normalizeCheckpoint` 把「声明选择题却没选项」一律降级成 short_answer，
 * 于是前端渲染出一张只有徽标 + 跳过 + 空题干 + 输入框的卡：题面问「下面哪句」却没有任何句子可读，
 * `expectedKeywords`（SUMIF/条件）与题干也对不上——学员无法作答，只能跳过，本节再无新小测。
 *
 * 这里把「题面引用了选项/材料，但两者都没给」落成确定性判定：出题出口据此丢题（课堂照常继续，
 * 下一轮按正常时机再出），而不是把不可作答的卡发给学员。
 * 口径与正文裸选择题（teaching-checkpoint.findUnfurnishedChoiceQuestion）同源，但更窄：
 * 只查**题面自身**是否引用了「下面/以下/下列 + 哪句/哪项/哪个」，不查回复正文。
 */

/** 题面引用选项/待判断材料（「下面哪句说法有问题」「下列哪一项不正确」） */
const CHECKPOINT_CHOICE_STEM_PATTERN =
  /(?:下面|以下|下列|上面|如上)[^。！？?!\n]{0,24}(?:哪|这)(?:一)?(?:句|项|条|组|行)(?:说法|话|选项|内容)?|(?:哪|这)(?:一)?(?:句|项|条|组|行)(?:说法|话)?[^。！？?!\n]{0,16}(?:有问题|不对|不正确|是错的|不合适|该被拦|应被拦|应被|不属于|属于)/;

/** 题面自带内联选项（A. … B. … / ①②③）或自带待判断材料（引号/冒号正文/换行清单）时，不依赖结构化 options */
function hasInlineCheckpointMaterial(question: string): boolean {
  if (/[A-Da-d][.、:：)]\s*[^。！？?!\n]{1,80}[B-Db-d][.、:：)]/.test(question)) return true;
  const circled = question.match(/[①②③④⑤]/g);
  if (circled && circled.length >= 2) return true;
  // 单个引号段也是材料（「下面这句话为什么错：『…』」）；太短（<4 字）的不算
  if (/[「“"][^」”"]{4,}[」”"]/.test(question)) return true;
  // 冒号后直接跟正文（「下面这句：……」「以下三项：……」）
  if (/[：:]\s*\S{4,}/.test(question)) return true;
  return /\n\s*(?:[-—•·*]|\d+[.、)）]|[①②③④⑤])/.test(question);
}

export interface CheckpointStemGap {
  /** missing-options = 声明选择题却没选项；missing-material = 题面要求判断「下面哪句/哪项」但没给材料 */
  kind: 'missing-options' | 'missing-material';
  snippet: string;
}

/**
 * 检查点题面完整性判定（纯函数）。返回 null = 可作答；否则给出缺口种类与题面片段。
 *
 * @param declaredType 模型原始声明的类型（归一前）；用于区分「声明选择题却无选项」与「简答题」
 */
export function resolveCheckpointStemGap(input: {
  question?: unknown;
  options?: unknown;
  declaredType?: unknown;
}): CheckpointStemGap | null {
  const question = String(input.question ?? '').trim();
  if (!question) return null;
  const options = Array.isArray(input.options)
    ? input.options.filter((option) => {
        const item = option as { id?: unknown; text?: unknown } | null | undefined;
        return !!item && (typeof item.id === 'string' || typeof item.text === 'string');
      })
    : [];
  const declaredChoice = input.declaredType === 'single_choice' || input.declaredType === 'multi_choice';
  const snippet = question.slice(0, 80);
  if (declaredChoice && options.length < 2 && !hasInlineCheckpointMaterial(question)) {
    return { kind: 'missing-options', snippet };
  }
  if (CHECKPOINT_CHOICE_STEM_PATTERN.test(question) && options.length < 2 && !hasInlineCheckpointMaterial(question)) {
    return { kind: 'missing-material', snippet };
  }
  return null;
}

/**
 * 确定性概念键：`cpt_` + sha256(归一名) 前 16 位。无随机会话成分，纯函数可复算——
 * 同一概念名字跨课/跨会话得到同一键，失败证据因此跨课可归位（R2 判定#8 的另一半）。
 */
export function deriveConceptKeyFromName(name: unknown): string {
  return `cpt_${createHash('sha256').update(normalizeConceptName(name)).digest('hex').slice(0, 16)}`;
}

/** 检查点概念归属（pendingCheckpoint 与两类证据写入共用形状） */
export interface CheckpointConceptAttribution {
  /** 概念名 = 当前教学点名（看板/键表用名字对齐） */
  conceptName: string;
  /** 确定性派生键（模型输出无键时由代码派生） */
  conceptKey: string;
  /** 归属来源：derived = 由当前教学点名字确定性派生 */
  conceptSource: 'derived';
}

/** 当前教学点名 → 概念归属；无点名返回 null（无键场景不得落占位键） */
export function resolveCheckpointConceptAttribution(
  currentPointName: unknown,
): CheckpointConceptAttribution | null {
  const name = typeof currentPointName === 'string' ? currentPointName.trim() : '';
  if (!name) return null;
  return {
    conceptName: name,
    conceptKey: deriveConceptKeyFromName(name),
    conceptSource: 'derived',
  };
}
