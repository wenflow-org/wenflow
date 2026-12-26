/**
 * core fields 契约校验前的等价变体收敛（coerceParsedForContract）。
 *
 * 背景（2026-12-09 P0 归因，window 12-07→12-09，104 轮）：goal 的严格 schema 在
 * 2026-12-07 的提示词重构后从「宽容」静默翻成「ON」，随即把两类**等价写法**判成
 * validation_failed 并整轮重试——占全部失败尝试的 74%：
 *
 *   1) `clarification.unknowns[].discriminates` 写成一个字符串（41%）。声明是 string[]，
 *      但语义上「一个待定项只带一条分流说明」完全成立。不收敛的后果不止重试：
 *      `asStringArray`（goal-clarification-contract.ts）对字符串返回 []，这条分流依据
 *      会静默丢失，Path 侧再也拿不到「不同答案分别带到哪」。
 *   2) `quickReplies` 整键省略（少数轮）。规则原文是「用户离场/收口轮留空」，
 *      模型把「留空」理解为不出这个键。语义上等价于空数组。
 *
 * 另对齐 needsMaterial：该对象本身是 `object?`，模型在「无需资料」时写 `{}`。子字段已在
 * core 声明里放宽为可选（kind/title/why/origin），这里不再额外收敛；下游
 * `normalizeNeedsMaterial` 对缺 title 的残项返回 null，与「没这个键」等价。
 *
 * 只做「同义形态 → 契约形态」的搬运，不新增、不猜测、不填补业务内容；且**不修改入参**
 * （逐层浅拷贝被打补丁的容器），调用方持有的原始解析结果保持原样。
 *
 * 唯一的删除动作是 `state.done` / `state.confidence`（见 stripDisallowedStateKeys）：它们不是
 * 等价变体，而是模型不该再回写的键——留着会让「本轮是否结束」「阶段信心」出现第二个真源，
 * 且每轮刷一条表外键日志。
 */

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 声明为 string[] 的字段：单个字符串视作单元素数组（空串视为无值）。
 * 返回可能被替换的容器（原对象不可变）。
 */
function coerceStringArrayField(container: unknown, key: string): unknown {
  if (!isPlainObject(container)) return container;
  const value = container[key];
  if (typeof value !== 'string') return container;
  const trimmed = value.trim();
  return { ...container, [key]: trimmed ? [trimmed] : [] };
}

function coerceClarification(clarification: unknown): unknown {
  if (!isPlainObject(clarification)) return clarification;
  let next: Record<string, unknown> = clarification;

  next = coerceStringArrayField(next, 'assumptions') as Record<string, unknown>;
  // painPoints 声明为 string[]；模型偶尔写成单句字符串，语义等价于单元素数组（与 assumptions 同口径）。
  next = coerceStringArrayField(next, 'painPoints') as Record<string, unknown>;
  if (isPlainObject(next.core)) {
    next = { ...next, core: coerceStringArrayField(next.core, 'evidence') };
  }
  if (isPlainObject(next.baseline)) {
    let baseline: unknown = next.baseline;
    baseline = coerceStringArrayField(baseline, 'known');
    baseline = coerceStringArrayField(baseline, 'unknown');
    baseline = coerceStringArrayField(baseline, 'misconceptions');
    baseline = coerceStringArrayField(baseline, 'evidence');
    next = { ...next, baseline };
  }
  if (isPlainObject(next.constraints)) {
    next = { ...next, constraints: coerceStringArrayField(next.constraints, 'environment') };
  }
  if (Array.isArray(next.unknowns)) {
    next = {
      ...next,
      unknowns: next.unknowns.map((item: unknown) => coerceStringArrayField(item, 'discriminates')),
    };
  }
  return next;
}

function coerceUnderstanding(understanding: unknown): unknown {
  if (!isPlainObject(understanding)) return understanding;
  let next: Record<string, unknown> = coerceStringArrayField(understanding, 'suspected_prerequisites') as Record<string, unknown>;
  if (isPlainObject(next.needsMaterial)) {
    next = { ...next, needsMaterial: coerceStringArrayField(next.needsMaterial, 'queries') };
  }
  return next;
}

/**
 * quickReplies 声明是 `string[]`（core 侧），而解析层同时接受 `{ text }` 对象形态。
 * 契约校验只看 core 声明，因此**统一收敛为字符串数组**：
 * - 缺键 / null → `[]`（规则里的「留空」）
 * - 单字符串 → `[text]`
 * - `{ text }` 对象 → `text`（空 text 丢弃）
 */
function coerceQuickReplies(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (typeof value === 'string') {
    const text = value.trim();
    return text ? [text] : [];
  }
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === 'string') {
      const text = item.trim();
      if (text) out.push(text);
      continue;
    }
    if (isPlainObject(item) && typeof item.text === 'string') {
      const text = item.text.trim();
      if (text) out.push(text);
    }
  }
  return out;
}

/** 逐层重建带 clarification / understanding 的容器（顶层 / state / goalConversation）。 */
function rebuildContainer(container: unknown): unknown {
  if (!isPlainObject(container)) return container;
  let next: Record<string, unknown> = container;
  if (next.clarification !== undefined) next = { ...next, clarification: coerceClarification(next.clarification) };
  if (next.understanding !== undefined) next = { ...next, understanding: coerceUnderstanding(next.understanding) };
  return next;
}

/**
 * 模型不应再回写、但历史习惯仍在回写的 state 键。
 *
 * - `done`：旧版「本轮是否收口」输出字段，现由 `state.stage` 派生 `internal.core.isCompleted`。
 *   实测 v11+ 的 137 轮里 69 轮带它（2026-12-09 v21 探针连续 6/6 轮），每轮刷一条表外键日志。
 * - `confidence`：2026-12-09（v22）起改由平台按 stage 档位派生（deriveStageConfidence），
 *   模型每轮编的两位小数不再被采用——留着会让「阶段信心」出现第二个真源。
 *
 * **只删这两个已知键**：同层的 `motivation_signal` / `mi_frames` 同样不在 fields 表里，
 * 但它们是解析器真实消费的透传键（38 轮在用），必须原样保留。
 */
const DISALLOWED_MODEL_STATE_KEYS = ['done', 'confidence'] as const;

function stripDisallowedStateKeys(state: unknown): unknown {
  if (!isPlainObject(state)) return state;
  if (!DISALLOWED_MODEL_STATE_KEYS.some((key) => key in state)) return state;
  const next = { ...state };
  for (const key of DISALLOWED_MODEL_STATE_KEYS) delete next[key];
  return next;
}

/** 顶层同名键同样要清：解析归一有 `...topLevel` 展开，会把它带进 collectedData。 */
function stripDisallowedTopLevelKeys(parsed: Record<string, unknown>): Record<string, unknown> {
  if (!DISALLOWED_MODEL_STATE_KEYS.some((key) => key in parsed)) return parsed;
  const next = { ...parsed };
  for (const key of DISALLOWED_MODEL_STATE_KEYS) delete next[key];
  return next;
}

/** 解析层的取值优先级：topLevel > goalConversation > state（与 normalizeGoalConversationModelPayload 一致）。 */
const NESTED_SOURCES: ReadonlyArray<{ key: string; path: readonly string[] }> = [
  { key: 'clarification', path: ['goalConversation', 'clarification'] },
  { key: 'clarification', path: ['state', 'clarification'] },
  { key: 'understanding', path: ['goalConversation', 'understanding'] },
  { key: 'understanding', path: ['state', 'understanding'] },
  { key: 'nextAction', path: ['goalConversation', 'nextAction'] },
  { key: 'nextAction', path: ['state', 'nextAction'] },
  { key: 'quickReplies', path: ['goalConversation', 'quickReplies'] },
  { key: 'quickReplies', path: ['state', 'quickReplies'] },
];

function readPath(parsed: Record<string, unknown>, path: readonly string[]): unknown {
  let cursor: unknown = parsed;
  for (const key of path) {
    if (!isPlainObject(cursor)) return undefined;
    cursor = cursor[key];
  }
  return cursor;
}

/**
 * 把只写在包装层（state / goalConversation）里的顶层字段**上提**到顶层。
 *
 * 必要性：core fields 契约只校验顶层键，而解析层三处都读。模型偶尔会把 `understanding` /
 * `clarification` / `quickReplies` 塞进 `state` 里（历史形状回写），解析层读得到、契约判
 * missing-required → 整轮重试。上提不改变下游读到的值（解析层本来取的就是这一个），
 * 只是让契约看到同一份数据。
 */
function hoistTopLevelFields(parsed: Record<string, unknown>): Record<string, unknown> {
  let next = parsed;
  for (const { key, path } of NESTED_SOURCES) {
    if (next[key] !== undefined && next[key] !== null) continue;
    const nested = readPath(parsed, path);
    if (nested === undefined || nested === null) continue;
    next = { ...next, [key]: nested };
  }
  return next;
}

/**
 * 把模型输出的等价变体收敛为 core fields 声明的规范形态。
 *
 * 未命中的字段原样透传（表外键、time_dimensions、motivation_signal 等都不能动）；
 * `callPrompt` 会用收敛后的形态做契约校验**并落库**，所以这里修掉的形态问题不会在下游重现。
 */
export function coerceGoalContractParsed<T = unknown>(parsed: T): T {
  if (!isPlainObject(parsed)) return parsed;
  let next: Record<string, unknown> = { ...parsed };

  // 顺序敏感：先上提（否则会先用空数组覆盖掉 state 里的 quickReplies），再逐层收敛。
  next = hoistTopLevelFields(next);
  next = stripDisallowedTopLevelKeys(next);
  next.quickReplies = coerceQuickReplies(next.quickReplies);
  if (next.state !== undefined) next = { ...next, state: stripDisallowedStateKeys(next.state) };

  next = rebuildContainer(next) as Record<string, unknown>;
  if (next.state !== undefined) next = { ...next, state: rebuildContainer(next.state) };
  if (next.goalConversation !== undefined) {
    next = { ...next, goalConversation: rebuildContainer(next.goalConversation) };
  }

  return next as unknown as T;
}
