import { markSupersededBoardFigures } from '../board-state';
import { sanitizeLearnerWordingDeep } from '../learner-wording';
import { refreshKnowledgeCanvasSpecHtml } from '../../../core/knowledge-canvas';
import { getPendingCheckpoint } from './lifecycle';
import type { TeachingCheckpoint } from './types';

const CHECKPOINT_ANSWER_KEY_NAMES = ['correctOptionIds', 'expectedKeywords'] as const;

/**
 * 递归剥离答案键（结构无关）。返回**新对象**，但只在真的删了键的分支上重建节点，
 * 未命中的子树原样复用——既不修改入参（纯函数），也不为整棵树付出深拷贝代价。
 */
function stripAnswerKeysDeep(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    let changed = false;
    const items = value as unknown[];
    const next = items.map((item) => {
      const stripped = stripAnswerKeysDeep(item);
      if (stripped !== item) changed = true;
      return stripped;
    });
    return changed ? next : value;
  }
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    if ((CHECKPOINT_ANSWER_KEY_NAMES as readonly string[]).includes(key)) {
      changed = true;
      continue;
    }
    const item = (value as Record<string, unknown>)[key];
    const stripped = stripAnswerKeysDeep(item);
    if (stripped !== item) changed = true;
    next[key] = stripped;
  }
  return changed ? next : value;
}

/**
 * 消息行 → 客户端投影：剔除已停写的调试信封 + 剥离答案键。
 *
 * 为什么必须剔除而不是只剥键（#240）：存量行的 `promptDebug.rawModelOutput` /
 * `extractedJson` / `attempts[].rawOutput` 是**模型原始输出的字符串**，里面同样嵌着
 * `control.checkpoint.correctOptionIds`——按键名递归删只能删结构里的键，删不掉字符串里的副本。
 * 该信封自 2026-10-08 起停写、前端只有类型声明无任何 UI 读取
 * （见 routes/ai-teaching.routes.ts `promptDebugEnabled` 注释），故学习者侧出口直接不下发。
 *
 * 读侧出口不止一个：`/detail`（teaching-session-ops.getSessionDetail）与
 * `/users/me/sessions`（routes/users.ts）都必须过这里——#240 的教训就是"只补一处"。
 */
export function projectMessagesForClient<T extends object>(messages: T[]): T[] {
  if (!Array.isArray(messages)) return messages;
  const withoutDebug = messages.map((message) => {
    if (!message || typeof message !== 'object') return message;
    const { promptDebug, peerDebug, ...rest } = message as unknown as Record<string, unknown>;
    void promptDebug;
    void peerDebug;
    // 2026-12-22 R19：学员出口去掉模型复述的内部审校用语（「待审校的试教材料」「示例材料」
    // 「truthCard」…）；存量会话也生效。只改展示文案，不改原消息/证据/评分。
    const cleaned = sanitizeLearnerWordingDeep(rest) as unknown as Record<string, unknown>;
    // 2026-12-24：消息里的 typed 知识画布快照按当前确定性渲染器重算 html（存量板书也不再露内部标识；不改库）。
    const figures = cleaned.figures;
    if (Array.isArray(figures) && figures.length > 0) {
      let changed = false;
      const nextFigures = figures.map((figure) => {
        if (!figure || typeof figure !== 'object') return figure;
        const fig = figure as Record<string, unknown>;
        const spec = fig.spec;
        if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return figure;
        const refreshed = refreshKnowledgeCanvasSpecHtml(spec as Record<string, unknown>);
        if (refreshed === spec) return figure;
        changed = true;
        return { ...fig, spec: refreshed };
      });
      if (changed) return { ...cleaned, figures: nextFigures } as unknown as T;
    }
    return cleaned as unknown as T;
  });
  // 旧板版本只加 supersededBy 标记，不删 spec：前端据此折叠，离线审计仍拿到当时的真实快照。
  const marked = markSupersededBoardFigures(
    withoutDebug as unknown as Array<{ figures?: Array<Record<string, unknown>> }>,
  ) as unknown as T[];
  return stripCheckpointAnswerKeys({ messages: marked }).messages;
}

/**
 * 消息响应里下发的 `checkpoint`：**必须先剥离答案键**。
 *
 * 为什么单独抽出来（18 号报告 N1）：`/messages`（含 SSE final）此前直接下发
 * `getPendingCheckpoint(teachingState)`，而 `pendingCheckpoint` 里带着 `correctOptionIds` /
 * `expectedKeywords`——答案键一旦下发，"代码裁决独立传感器"的反作弊前提就失效了。
 * `/detail` 早已剥离，这里补齐唯一遗漏的出口。
 */
export function checkpointForMessageResult(
  teachingState: Record<string, unknown> | null | undefined,
): TeachingCheckpoint | null {
  const stripped = stripCheckpointAnswerKeys({ pendingCheckpoint: getPendingCheckpoint(teachingState) });
  return stripped.pendingCheckpoint ?? null;
}

/**
 * 组装本回合 `teachingState`：**先继承上一回合顶层状态，再覆盖本回合字段**。
 *
 * 为什么必须继承（18 号报告 N2）：本函数此前用 `{ ...currentState(运行时指标), ... }` 重建，
 * 而运行时指标里**没有** `pendingCheckpoint` / `lastCheckpointTurn` / `checkpointHistory`——
 * 它们只存在于上一回合的顶层。于是每次重建都把它们丢掉：
 * 答错后 `getPendingCheckpoint` 返回 null → `submitCheckpoint` 报"理解检查不存在或已处理"，
 * `checkpointHistory` 永远为空（DB 实测 220 会话仅 2 条）。
 */
export function inheritTeachingState<T extends object>(
  previousTeachingState: Record<string, unknown> | null | undefined,
  turnState: T,
): T & Record<string, unknown> {
  return { ...(previousTeachingState || {}), ...turnState } as T & Record<string, unknown>;
}

/**
 * 剥离检查点答案键（客户端投影前调用）：答案键只用于服务端代码裁决，**绝不下发**。
 *
 * 覆盖面是**结构无关**的：任意深度的 `correctOptionIds` / `expectedKeywords` 都会被删除——
 * `pendingCheckpoint`、`checkpointHistory`、`sessionArtifacts`、
 * `lastRuntimeEnvelope.artifact.control.checkpoint`（写侧保存的模型原始输出）等，白名单漏一处就是泄漏。
 * 只删**结构里的键**：嵌在字符串（如存量 `promptDebug.rawModelOutput`）里的副本删不掉，
 * 那种行必须在消息出口整份剔除调试信封（`projectMessagesForClient`）。
 * 学员自己的作答（`submittedOptionIds` / `selectedOptionIds`）、`passed`、`options` 全部保留
 * ——评估页回放小测要用这些。
 */
export function stripCheckpointAnswerKeys<T extends object | null | undefined>(teachingState: T): T {
  if (!teachingState || typeof teachingState !== 'object') return teachingState;
  return stripAnswerKeysDeep(teachingState) as T;
}
