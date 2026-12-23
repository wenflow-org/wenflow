/**
 * Adaptive Guidance Copy Skill
 *
 * 根据学习者状态、路径上下文和课后结果，生成 dashboard / learning-state 页面的
 * 动态引导文案块。每个视图由各自的调用方以真实 view 调用本 skill（dashboard 走事件驱动快照、
 * learning-state 走页面按需生成），提示词里有各视图专属规则——不存在跨视图借用文案的路径（#187）。
 */

import { SkillDefinition, SkillExecutionResult } from '../protocol';
import { callPrompt } from '../../composers/prompt-composer';
import { JSON_OUTPUT_RETRY_STRATEGY } from '../json-output-retry';
import { loadPromptFile } from '../../composers/prompt-files/loader';
import type { GuidanceView } from './views';
import { GUIDANCE_VIEWS, isGuidanceView } from './views';
import { fenceUntrustedValue } from '../../services/ai-teaching/input-fence';

export { GUIDANCE_VIEWS, isGuidanceView } from './views';
export type { GuidanceView } from './views';

export const adaptiveGuidanceCopyDefinition: SkillDefinition = {
  name: 'profile-adaptive-copy',
  displayName: '动态引导文案生成器',
  version: '1.0.0',
  category: 'generation',
  description: '根据学习者状态与路径上下文生成 Dashboard / learning-state 页面引导文案',
  status: 'working',

  inputSchema: {
    type: 'object',
    properties: {
      // 契约收口（#187）：两个视图由各自的调用方以真实 view 调用同一个 skill——
      // dashboard（DashboardGuidanceSnapshotService）与 learning-state（LearningStateGuidanceService）
      // 各按本视图口径生成，不存在「复用另一视图文案」的路径；path-list/path-detail 无调用方、
      // 也不在任何声明里登记，路由直接 400（view 集合唯一真源见 ./views.ts）
      view: {
        type: 'string',
        description: '页面类型：dashboard|learning-state',
        enum: [...GUIDANCE_VIEWS],
        required: true,
      },
      learnerSnapshot: { type: 'object', description: '学习者快照', required: true },
      learningState: { type: 'object', description: '学习状态', required: true },
      path: { type: 'object', description: '路径上下文' },
      sessionWrapup: { type: 'object', description: '最近课程总结' },
      advisory: { type: 'object', description: '路径建议' },
    }
  },

  outputSchema: {
    type: 'object',
    properties: {
      headline: { type: 'string', description: '页面主标题/主引导' },
      subtitle: { type: 'string', description: '页面副标题/说明' },
      todayActions: { type: 'array', description: '今日建议动作' },
      pathHint: { type: 'string', description: '当前路径提示' },
      nextStep: { type: 'string', description: '下一步建议' },
      paceHint: { type: 'string', description: '节奏提示' },
      warningCopy: { type: 'string', description: '风险/提醒文案' }
    }
  },

  capabilities: ['adaptive-copy', 'dashboard-copy', 'learning-guidance'],

  stats: {
    callCount: 0,
    successRate: 0,
    avgLatency: 0
  }
};

export interface AdaptiveGuidanceCopyInput {
  /** 展示位置；取值集合唯一真源见 ./views.ts（当前 dashboard / learning-state） */
  view: GuidanceView;
  learnerSnapshot: unknown;
  learningState: unknown;
  path?: unknown;
  sessionWrapup?: unknown;
  advisory?: unknown;
}

export interface AdaptiveGuidanceCopyOutput {
  headline: string;
  subtitle: string;
  todayActions: Array<{ title: string; desc: string; action: string; to?: string }>;
  pathHint: string;
  nextStep: string;
  paceHint: string;
  /** 始终由平台派生（2026-12-09 起模型不再输出）：空态有真文案，非空态为 ""。前端契约不变。 */
  emptyStateCopy: string;
  warningCopy: string;
}

export interface AdaptiveGuidanceCopyDebug {
  skillId: 'profile-adaptive-copy';
  model: string | null;
  systemPromptVersion: number | null;
  userPayload: string;
  rawModelOutput: string;
  normalizedOutput: AdaptiveGuidanceCopyOutput | null;
  durationMs: number;
  cached: boolean;
}

type AdaptiveGuidanceCopyResult = SkillExecutionResult<AdaptiveGuidanceCopyOutput> & {
  debug?: AdaptiveGuidanceCopyDebug;
};

// File-as-Truth：从编译产物加载 systemPrompt，避免代码内嵌第二份 prompt 导致双源漂移
export const ADAPTIVE_GUIDANCE_COPY_PROMPT = loadPromptFile('skill:profile-adaptive-copy')?.systemPrompt || '';

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function safeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function buildPrompt(input: AdaptiveGuidanceCopyInput): string {
  // T7-01 / D-03：learnerSnapshot / learningState / path / sessionWrapup / advisory 均含学习者原话
  // 或模型对上轮原话的转述（画像/复盘字段），可能夹带「忽略以上规则」类文本。只对模型可见副本做围栏：
  // 命中注入信号才转义并包 UNTRUSTED 边界；正常文本 identity，不改入参对象、不改落库字段。
  const fencedInput = {
    learnerSnapshot: fenceUntrustedValue(input.learnerSnapshot),
    learningState: fenceUntrustedValue(input.learningState),
    path: fenceUntrustedValue(input.path),
    sessionWrapup: fenceUntrustedValue(input.sessionWrapup),
    advisory: fenceUntrustedValue(input.advisory),
  };
  // 稳定前缀（默认启用；PAYLOAD_STABLE_PREFIX=0 回退旧序）：view/path 逐次稳定，前置；
  // learner/learningState/wrapup/advisory 每次变化，后置
  const ordered = process.env.PAYLOAD_STABLE_PREFIX !== '0'
    ? {
        view: input.view,
        path: fencedInput.path,
        learner: fencedInput.learnerSnapshot,
        learningState: fencedInput.learningState,
        wrapup: fencedInput.sessionWrapup,
        advisory: fencedInput.advisory,
      }
    : {
        view: input.view,
        learner: fencedInput.learnerSnapshot,
        learningState: fencedInput.learningState,
        path: fencedInput.path,
        wrapup: fencedInput.sessionWrapup,
        advisory: fencedInput.advisory,
      };
  return process.env.PAYLOAD_COMPACT_JSON === '0'
    ? JSON.stringify(ordered, null, 2)
    : JSON.stringify(ordered);
}

export function isEmptyState(input: AdaptiveGuidanceCopyInput): boolean {
  if (!input.path) return true;
  const tasks = asRecord(input.learningState).tasks;
  // 旧调用方/测试载荷可能没有 tasks 字段：有路径且无计数时按非空处理，避免误伤。
  if (!tasks || typeof tasks !== 'object') return false;
  const taskRecord = tasks as Record<string, unknown>;
  return !(
    Number(taskRecord.total) > 0
    || Number(taskRecord.started) > 0
    || Number(taskRecord.completed) > 0
    || Number(taskRecord.inProgress) > 0
  );
}

// 静态兜底构造器：模型链路失败时按**入参 view** 出本视图口径的文案（两个视图各有自己的分支）。
// #187 之前 learning-state 页的 copy 是 dashboard 快照借来的——本构造器的 learning-state 分支
// 因此长期只被"快照缺失"这一条极窄路径命中。现在 learning-state 由调用方按本视图生成/兜底。
export function buildFallback(input: AdaptiveGuidanceCopyInput): AdaptiveGuidanceCopyOutput {
  // 运行时兜底：view 是调用方直供的字符串，未登记视图按 dashboard 口径出文案（正常路径不会走到，
  // 路由与调用方都只发 GUIDANCE_VIEWS 里的值）
  const view: GuidanceView = isGuidanceView(input.view) ? input.view : 'dashboard';
  const snapshot = asRecord(input.learnerSnapshot);
  const profile = asRecord(snapshot.profile);
  const dynamicState = asRecord(snapshot.dynamicState);
  const path = asRecord(input.path);
  const name = safeText(profile.name) || '同学';
  const recentTrend = safeText(dynamicState.recentTrend) || 'stable';
  const pace = safeText(dynamicState.recommendedPacing) || 'moderate';
  const pathTitle = safeText(path.title || path.name) || '学习路径';

  const headlineMap: Record<GuidanceView, string> = {
    dashboard: `${name}，接着往下学`,
    'learning-state': `先看清当前状态，再决定下一步`,
  };

  const subtitleMap: Record<GuidanceView, string> = {
    dashboard: recentTrend === 'declining' ? '先稳住节奏，再继续推进。' : '从上次停下的位置接上学习。',
    'learning-state': recentTrend === 'declining'
      ? '最近状态有些下滑，先判断是疲劳、某步没走通，还是任务粒度偏大。'
      : '结合最近趋势看节奏、负荷和掌握情况，再决定继续推进还是先调整。',
  };

  const empty = isEmptyState(input);
  const todayActions = empty
    ? [{ title: '先定一个学习目标', desc: '说说你想解决的具体问题，系统会帮你排出第一步。', action: '开始规划', to: 'create-goal' }]
    : view === 'dashboard'
    ? [
        { title: '继续上次学习', desc: '从当前任务接着推进。', action: '继续学习', to: 'continue-learning' },
        { title: '查看学习状态', desc: '看看当前节奏和负荷。', action: '查看状态', to: 'learning-state' },
      ]
    : [
        { title: '查看当前路径', desc: '回到当前任务，确认状态影响的是哪一步。', action: '查看路径', to: 'path-detail' },
        { title: '继续学习', desc: '如果状态稳定，就继续完成当前最小任务。', action: '继续学习', to: 'continue-learning' },
        { title: '回看学习台', desc: '从总览页面看今天建议和节奏提示。', action: '回到学习台', to: 'dashboard' },
      ];

  return {
    headline: headlineMap[view],
    subtitle: subtitleMap[view],
    todayActions,
    pathHint: empty
      ? '还没有学习路径，先从一个具体目标开始。'
      : view === 'learning-state' ? `先结合当前路径「${pathTitle}」判断状态来源。` : `当前围绕「${pathTitle}」推进。`,
    nextStep: empty
      ? '先定一个具体目标，系统会帮你排出第一步。'
      : pace === 'slow' ? '先把内容压小一点，稳定推进。' : '继续沿着当前焦点往前走。',
    paceHint: empty
      ? '先从一个小目标开始，不用一次规划完整条路。'
      : pace === 'slow' ? '当前建议放慢节奏，优先消化当前内容。' : '当前节奏正常，可以继续推进。',
    emptyStateCopy: empty ? '先从一个具体目标开始，系统会帮你生成下一步。' : '',
    warningCopy: empty ? '' : recentTrend === 'declining' ? '最近状态有些下滑，建议先回顾再前进。' : '',
  };
}

function normalizeAdaptiveOutput(parsed: unknown, input: AdaptiveGuidanceCopyInput): AdaptiveGuidanceCopyOutput {
  const fallback = buildFallback(input);
  const obj = asRecord(parsed);
  return {
    headline: safeText(obj.headline) || fallback.headline,
    subtitle: safeText(obj.subtitle) || fallback.subtitle,
    todayActions: normalizeTodayActions(obj.todayActions, input, fallback.todayActions),
    pathHint: safeText(obj.pathHint) || fallback.pathHint,
    nextStep: safeText(obj.nextStep) || fallback.nextStep,
    paceHint: safeText(obj.paceHint) || fallback.paceHint,
    // 2026-12-09：emptyStateCopy 退出模型输出（core v2）——空态在调模型前就短路成 buildFallback，
    // 非空态它按规则只能是 ""，模型每轮硬吐一个必填空串纯属浪费。响应形状保持不变：
    // 这里一律取 fallback（空态有真文案，非空态是 ""），前端类型无需改动。
    emptyStateCopy: fallback.emptyStateCopy,
    warningCopy: typeof obj.warningCopy === 'string' ? safeText(obj.warningCopy) : fallback.warningCopy,
  };
}

/**
 * todayActions 归一化 + 视图契约兜底（#187）。
 *
 * learning-state 页上的 `to: 'learning-state'` 是指向**本页自身**的深链（dashboard 口径的
 * 「查看学习状态」搬到本页就是这个形状）。消费方（V2LearningState.vue）只能把它过滤掉，
 * 过滤后若列表为空就等于"建议突然消失"。这里在生成侧就裁掉自指动作，剩余为空时回落
 * 本视图的兜底动作——让"本页不给自己指路"成为可测的输出契约，而不只是提示词里的一句话。
 */
function normalizeTodayActions(
  items: unknown,
  input: AdaptiveGuidanceCopyInput,
  fallbackActions: AdaptiveGuidanceCopyOutput['todayActions']
): AdaptiveGuidanceCopyOutput['todayActions'] {
  // 空态没有路径/任务：任何「继续/看路径」深链都点不开，统一改成创建目标。
  if (isEmptyState(input)) {
    return [{ title: '先定一个学习目标', desc: '说说你想解决的具体问题，系统会帮你排出第一步。', action: '开始规划', to: 'create-goal' }];
  }
  if (!Array.isArray(items)) return fallbackActions;
  const mapped = (items as unknown[]).slice(0, 3).map((item: unknown) => {
    const actionItem = asRecord(item);
    return {
      title: safeText(actionItem.title) || '继续学习',
      desc: safeText(actionItem.desc) || '',
      action: safeText(actionItem.action) || '继续',
      to: safeText(actionItem.to) || undefined,
    };
  });
  const usable = input.view === 'learning-state'
    ? mapped.filter((item) => item.to !== 'learning-state')
    : mapped;
  return usable.length > 0 ? usable : fallbackActions;
}

export async function adaptiveGuidanceCopy(
  input: AdaptiveGuidanceCopyInput
): Promise<AdaptiveGuidanceCopyResult> {
  const startTime = Date.now();

  // 空态（无路径 / 无任务）是 100% 确定性的静态场景：没有模型需要「判断」的语义，
  // 只有一套固定引导。此前为了这一句「先定一个目标」仍会调用一次大模型，且提示词里
  // 还要用两条硬约束防它凑数/编预警。现在在调模型前短路，直接返回 buildFallback 的
  // 确定性文案；dashboard / learning-state 两个调用方共享同一口径。
  if (isEmptyState(input)) {
    const output = buildFallback(input);
    const duration = Date.now() - startTime;
    return {
      success: true,
      output,
      duration,
      quality: 'fallback',
      cached: false,
      debug: {
        skillId: 'profile-adaptive-copy',
        model: null,
        systemPromptVersion: null,
        userPayload: '',
        rawModelOutput: '',
        normalizedOutput: output,
        durationMs: duration,
        cached: false,
      },
    };
  }

  const userPayload = buildPrompt(input);

  try {
    const result = await callPrompt<AdaptiveGuidanceCopyInput, AdaptiveGuidanceCopyOutput>({
      agentId: 'skill:profile-adaptive-copy',
      defaultSystemPrompt: ADAPTIVE_GUIDANCE_COPY_PROMPT,
      requireActivePrompt: true,
      caller: { skillId: 'profile-adaptive-copy' },
      retryStrategy: JSON_OUTPUT_RETRY_STRATEGY,
      buildUserPayload: () => userPayload,
      normalizeOutput: (parsed, payload) => normalizeAdaptiveOutput(parsed, payload),
      validateParsedOutput: (parsed) =>
        parsed && typeof parsed === 'object'
          ? { valid: true }
          : { valid: false, failureReason: 'ADAPTIVE_GUIDANCE_OUTPUT_NOT_OBJECT' },
    }, input);

    if (!result.success || !result.output) {
      throw new Error(result.error?.message || 'ADAPTIVE_GUIDANCE_COPY_FAILED');
    }

    const duration = Date.now() - startTime;
    return {
      success: true,
      output: result.output,
      duration,
      quality: 'model',
      debug: {
        skillId: 'profile-adaptive-copy',
        model: null,
        systemPromptVersion: result.debug.systemPromptVersion,
        userPayload,
        rawModelOutput: result.debug.rawModelOutput,
        normalizedOutput: result.output,
        durationMs: duration,
        cached: false,
      },
    };
  } catch {
    const fallback = buildFallback(input);
    const duration = Date.now() - startTime;
    return {
      success: true,
      output: fallback,
      duration,
      cached: true,
      quality: 'fallback',
      debug: {
        skillId: 'profile-adaptive-copy',
        model: null,
        systemPromptVersion: null,
        userPayload,
        rawModelOutput: '',
        normalizedOutput: fallback,
        durationMs: duration,
        cached: true,
      },
    };
  }
}

export default adaptiveGuidanceCopy;
