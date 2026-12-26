/**
 * v4 辅助 LLM Skills（由原遗留插件/旁路迁入）
 *
 * 统一约定：
 * - 所有 handler 只经 callPrompt 调用 ACTIVE prompt（requireActivePrompt）。
 * - 失败策略遵循 core 声明：propagate 技能失败时抛错；fallback 已退役（2026-08-11），
 *   存量 fallback 值防御性按 propagate 处理（见 resolveDefaultFailureMode）。
 * - 调用方通过输入对象中的保留字段注入调用上下文与显式兜底：
 *     __prompt:    PromptCallContext 透传（requestPath/userId/retryBudget/assistantMessages/...），
 *                  另支持 callerAgentId / callerAction（写入 gateway caller）。
 *     __fallback:  调用方显式注入的确定性兜底值（属调用方决策，不是系统降级；未提供时无降级）。
 *     __onFailure: 'throw' | 'fallback'，覆盖 core 声明的默认策略（用于必须保持既有抛出契约的调用点）。
 */
import { callPrompt } from '../../composers/prompt-composer';
import { JSON_OUTPUT_RETRY_STRATEGY } from '../json-output-retry';
import { parseAssessmentQuestion, type AssessmentQuestion } from '../../utils/assessment-question';
import { currentTeachingSessionId } from '../../services/ai-teaching/teaching-session-context';
import { loadPromptFile } from '../../composers/prompt-files/loader';
import { fenceUntrustedValue } from '../../services/ai-teaching/input-fence';
import type { PromptCallContext, PromptRetryStrategy, PromptValidationResult } from '../../composers/types';
import type { SkillDefinition, SkillExecutionResult } from '../protocol';
import { agentConfigService } from '../../services/agents/agent-config.service';
import { resolveEffectivePromptContract } from '../../services/prompt-lab/resolve-prompt-contract';
import type { TeachingOpening } from '../../services/ai-teaching/AITeachingCoordinator';
import { normalizeTeachingFigureForProbe } from '../teaching-turn/figure-normalizer';
import { selectApplicableItems, splitConditionalRules } from '../teaching-turn/conditional-rules';
import type { ReplanAttribution } from '../../services/ai-teaching/ReplanAttributionService';
import type { LearnerStateReviewDiagnosis } from '../../services/learner/LearnerStateReviewService';
import type { ConceptConsolidationAudit } from '../../services/learner/concept-consolidator.types';
import type {
  ConceptDifficultyBand,
  ConceptGranularity,
  ConceptKnowledgeType,
} from '../../services/memory/concept-load.service';
import { logger } from '../../utils/logger';

export type AuxSkillId =
  | 'teaching-opening'
  | 'teaching-exit-ticket'
  | 'teaching-retention-probe'
  | 'profile-state-review'
  | 'profile-concept-consolidate'
  | 'profile-concept-load'
  | 'teaching-replan-attribution'
  | 'triage-judge';

// File-as-Truth：从编译产物加载 systemPrompt，避免代码内嵌第二份 prompt 导致双源漂移
const AUX_SKILL_PROMPTS: Record<AuxSkillId, string> = {
  'teaching-opening': loadPromptFile('skill:teaching-opening')?.systemPrompt || '',
  'teaching-exit-ticket': loadPromptFile('skill:teaching-exit-ticket')?.systemPrompt || '',
  'teaching-retention-probe': loadPromptFile('skill:teaching-retention-probe')?.systemPrompt || '',
  'profile-state-review': loadPromptFile('skill:profile-state-review')?.systemPrompt || '',
  'profile-concept-consolidate': loadPromptFile('skill:profile-concept-consolidate')?.systemPrompt || '',
  'profile-concept-load': loadPromptFile('skill:profile-concept-load')?.systemPrompt || '',
  'teaching-replan-attribution': loadPromptFile('skill:teaching-replan-attribution')?.systemPrompt || '',
  'triage-judge': loadPromptFile('skill:triage-judge')?.systemPrompt || '',
};

type JsonRecord = Record<string, unknown>;

function isObjectLike(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object';
}

function asJsonRecord(value: unknown): JsonRecord {
  return isObjectLike(value) ? value : {};
}

interface AuxPlumbing extends PromptCallContext {
  callerAgentId?: string;
  callerAction?: string;
}

interface AuxCallControl<TFallback = unknown> {
  __prompt?: AuxPlumbing;
  __fallback?: TFallback;
  __onFailure?: 'throw' | 'fallback';
  model?: string | null;
  temperature?: number | null;
  maxTokens?: number | null;
}

type AuxSkillInput<TDomain, TOutput> = TDomain & AuxCallControl<TOutput>;

interface AuxSkillMeta {
  skillId: AuxSkillId;
  displayName: string;
  description: string;
  category: SkillDefinition['category'];
}

const OBJECT_OUTPUT = { type: 'object', properties: {} } as const;

function definition(meta: AuxSkillMeta): SkillDefinition {
  return {
    name: meta.skillId,
    displayName: meta.displayName,
    version: '1.0.0',
    status: 'working',
    category: meta.category,
    description: meta.description,
    capabilities: [meta.skillId],
    inputSchema: { type: 'object', properties: {} },
    outputSchema: OBJECT_OUTPUT,
    stats: { callCount: 0, successRate: 1, avgLatency: 0 },
  };
}

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function pickEnumValue<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  const text = asTrimmedString(value);
  return (allowed as readonly string[]).includes(text) ? (text as T) : fallback;
}

/**
 * 把「文本动作选项」的多种模型表述收敛为 `{ text }[]`：
 * - `{ text: string }` → 规范化
 * - `string` 简写 → `{ text }`（模型常直接把 quickReplies 写成 string[]）
 * 非法/空项丢弃，最多保留 3 个。
 */
function coerceTextOptions(value: unknown): Array<{ text: string }> {
  if (!Array.isArray(value)) return [];
  return value
    .map((item: unknown): { text: string } | null => {
      if (typeof item === 'string') {
        const text = item.trim();
        return text ? { text } : null;
      }
      if (isObjectLike(item) && typeof item.text === 'string') {
        const text = item.text.trim();
        return text ? { text } : null;
      }
      return null;
    })
    .filter((item): item is { text: string } => item !== null)
    .slice(0, 3);
}

interface RunAuxOptions<TDomain, TOutput> {
  meta: AuxSkillMeta;
  input: AuxSkillInput<TDomain, TOutput>;
  buildUserPayload: (domain: TDomain) => string | object;
  normalize: (parsed: unknown, domain: TDomain, fallback: TOutput | undefined) => TOutput;
  validate?: (parsed: unknown) => PromptValidationResult;
  /** 契约校验前的容错归一（模型输出的等价变体 → core 声明形态）；不影响 normalize */
  coerceParse?: (parsed: unknown) => unknown;
  /** LLM 侧整轮重试（如返回非 JSON）；不传则沿用 callPrompt 默认（不重试）。
   *  onValidationFail 把失败原因回灌进重试提示——无它时重试只是把同样的 prompt 再发一遍，
   *  模型往往重复同样的散文（profile-concept-consolidate 实测 42/197 次非 JSON 失败）。 */
  retryStrategy?: PromptRetryStrategy<TDomain>;
  /** 内置确定性降级输出；优先级低于调用方 __fallback */
  builtinFallback?: (domain: TDomain) => TOutput;
  prepareSystemPrompt?: (systemPrompt: string, domain: TDomain) => string;
}

async function runAux<TDomain extends object, TOutput>(
  opts: RunAuxOptions<TDomain, TOutput>,
): Promise<SkillExecutionResult<TOutput>> {
  const start = Date.now();
  const {
    __prompt: rawPlumbing,
    __fallback: rawCallerFallback,
    __onFailure: rawOnFailure,
    // 生成参数是**传输层**旋钮，不是业务字段：下面提升为调用点级覆盖后必须从 domain 里剥掉。
    // 2026-11-08 全 skill 缓存调查：aux skill 多为 `buildUserPayload: (d) => d` 恒等透传，
    // 若留在 domain，model/temperature/maxTokens 会以业务键身份原样发给模型（零引用废内容）。
    model: rawModel,
    temperature: rawTemperature,
    maxTokens: rawMaxTokens,
    ...domainFields
  } = asJsonRecord(opts.input);
  const domain = domainFields as unknown as TDomain;
  const callerFallback = rawCallerFallback as TOutput | undefined;
  const onFailureOverride = rawOnFailure as 'throw' | 'fallback' | undefined;
  const genModel = rawModel as string | null | undefined;
  const genTemperature = rawTemperature as number | null | undefined;
  const genMaxTokens = rawMaxTokens as number | null | undefined;
  const { callerAgentId, callerAction, ...promptContext } = (rawPlumbing || {}) as AuxPlumbing;
  // 调用方显式传入的生成参数（model/temperature/maxTokens）提升为调用点级覆盖，
  // 优先级高于 ACTIVE prompt（core params）与路由配置。
  const generationOverride = {
    ...(genModel !== undefined && genModel !== null ? { model: genModel } : {}),
    ...(genTemperature !== undefined && genTemperature !== null ? { temperature: genTemperature } : {}),
    ...(genMaxTokens !== undefined && genMaxTokens !== null ? { maxTokens: genMaxTokens } : {}),
  };
  const resolveFallback = (): TOutput => callerFallback !== undefined
    ? callerFallback
    : opts.builtinFallback
      ? opts.builtinFallback(domain)
      : (null as TOutput);

  try {
    const result = await callPrompt<TDomain, TOutput>({
      agentId: `skill:${opts.meta.skillId}`,
      defaultSystemPrompt: AUX_SKILL_PROMPTS[opts.meta.skillId] || '',
      requireActivePrompt: true,
      caller: { skillId: opts.meta.skillId, agentId: callerAgentId, action: callerAction },
      ...(opts.prepareSystemPrompt
        ? { prepareSystemPrompt: (systemPrompt: string) => Promise.resolve(opts.prepareSystemPrompt!(systemPrompt, domain)) }
        : {}),
      // T7-01 / D-03：aux skill（含 profile-state-review 画像复盘、profile-concept-consolidate 概念归并、
      // 保留探针等）的 domain 可能携带学习者原话或模型转述。统一在喂给模型前对 domain 做非破坏性围栏：
      // 命中注入信号才转义并包 UNTRUSTED 边界；正常文本 identity。normalize 仍用原始 domain，落库不变。
      buildUserPayload: () => opts.buildUserPayload(fenceUntrustedValue(domain)),
      normalizeOutput: (parsed) => opts.normalize(parsed, domain, callerFallback),
      ...(opts.coerceParse
        ? { coerceParsedForContract: (parsed: unknown) => opts.coerceParse!(parsed) }
        : {}),
      // 默认给一次有界 JSON 重试：这些 aux skill 此前 maxAttempts=1，一次散文即整条失败。
      // 调用方显式声明时保留其 maxAttempts，但若没写纠偏话术则补上统一回灌语。
      retryStrategy: { ...JSON_OUTPUT_RETRY_STRATEGY, ...(opts.retryStrategy || {}) },
      validateParsedOutput: opts.validate || ((parsed) => parsed !== undefined && parsed !== null
        ? { valid: true }
        : { valid: false, failureReason: `${opts.meta.skillId.toUpperCase().replace(/-/g, '_')}_OUTPUT_EMPTY` }),
    }, domain, {
      ...promptContext,
      // 会话归属兜底（审计 §5.2 P2 尾巴）：调用方没显式给 sessionId 时，用「当前教学会话」作用域的值——
      // 收束流程里的 aux skill 因此能把 LLM 成本归到那一节课（不在作用域内则为 undefined，行为同改造前）
      ...(promptContext.sessionId || !currentTeachingSessionId()
        ? {}
        : { sessionId: currentTeachingSessionId() as string }),
      ...(Object.keys(generationOverride).length > 0 ? { generationOverride } : {}),
    });
    if (!result.success || result.output === undefined || result.output === null) {
      throw new Error(result.error?.message || `${opts.meta.skillId} failed`);
    }
    return {
      success: true,
      output: result.output,
      duration: Date.now() - start,
      quality: 'model',
      runtimeEnvelope: result.runtimeEnvelope,
      debug: result.debug,
    };
  } catch (error) {
    // 失败策略运行时从 ACTIVE prompt（core params.failurePolicy 编译产物）解析，
    // 调用方 __onFailure 显式覆盖优先；不再在代码里维护第二份拷贝。
    const effectiveMode = onFailureOverride || await resolveDefaultFailureMode(opts.meta.skillId);
    if (effectiveMode === 'throw') throw error;
    return {
      success: true,
      output: resolveFallback(),
      duration: Date.now() - start,
      quality: 'fallback',
    };
  }
}

/**
 * 解析 skill 默认失败策略：读取 ACTIVE prompt 的 promptContract.failurePolicy。
 * 映射：retry / blocking（core retry / propagate）→ 抛错；deterministic-fallback / best-effort
 * 为已退役词表（2026-08-11 纯重试+明确失败改造后 core 无 fallback 值）——防御性兜底：
 * 若存量数据仍带这些值，按 propagate（抛错）处理并 warn，不再产出降级产物。
 * 读取失败时保守抛错（fail loud）。
 */
async function resolveDefaultFailureMode(skillId: AuxSkillId): Promise<'throw' | 'fallback'> {
  try {
    const agentId = `skill:${skillId}`;
    const promptConfig = await agentConfigService.getActivePrompt(agentId);
    const { contract } = await resolveEffectivePromptContract(agentId, promptConfig);
    if (['deterministic-fallback', 'best-effort'].includes(contract.failurePolicy)) {
      logger.warn(`[runAux] ${skillId} 的 failurePolicy=${contract.failurePolicy} 已退役（fallback 语义下线），按 propagate 抛错处理`);
      return 'throw';
    }
    return 'throw';
  } catch {
    return 'throw';
  }
}

// ============================================================
// Skill 元数据（failurePolicy 运行时从 ACTIVE prompt 解析，见 resolveDefaultFailureMode）
// ============================================================

const META: Record<AuxSkillId, AuxSkillMeta> = {
  'teaching-opening': { skillId: 'teaching-opening', displayName: '课堂开场交互生成器', description: '生成教学 Session 的开场 message、question 与 quickReplies', category: 'generation' },
  'teaching-exit-ticket': { skillId: 'teaching-exit-ticket', displayName: '课末终检题生成器', description: '结课前生成一道覆盖契约核心 KC 的新情境终检题（独立于课内检查点）', category: 'generation' },
  'teaching-retention-probe': { skillId: 'teaching-retention-probe', displayName: '延迟保持探针生成器', description: '课后 24–72 小时对已学核心 KC 生成一道新情境单点题（独立判分）', category: 'generation' },
  'profile-state-review': { skillId: 'profile-state-review', displayName: '学习状态评审诊断器', description: '基于状态摘要与证据给出可证伪的学习状态诊断（为什么卡、下一步怎么调）', category: 'analysis' },
  'profile-concept-consolidate': { skillId: 'profile-concept-consolidate', displayName: '概念身份归并器', description: '判断多个知识点名字里哪些是同一个概念的不同说法，输出可执行、可审计的归并建议', category: 'analysis' },
  'profile-concept-load': { skillId: 'profile-concept-load', displayName: '概念负担判定器', description: '逐概念判定粒度/知识类型/检索难度档位，供温故配额按认知负担裁剪', category: 'analysis' },
  'teaching-replan-attribution': { skillId: 'teaching-replan-attribution', displayName: '路径重排归因器', description: '在阈值召回的重排建议上给出主因、方向与一条可证伪断言', category: 'analysis' },
  'triage-judge': { skillId: 'triage-judge', displayName: '需求分流判官', description: '判断真实诉求是否存在可迁移的因果心智、以及会不会反复发生（决定"要不要排路径"）', category: 'analysis' },
};

// ============================================================
// Handlers
// ============================================================

type OpeningMode = TeachingOpening['mode'];

const OPENING_MODES: readonly OpeningMode[] = ['example-first', 'predict', 'self-assess'];

function isOpeningMode(value: unknown): value is OpeningMode {
  return typeof value === 'string' && (OPENING_MODES as readonly string[]).includes(value);
}

interface AuxSchoolAnchor {
  background?: unknown;
  baselineEvidence?: unknown;
  [key: string]: unknown;
}

interface AuxTaskProfile {
  learningObjectives?: unknown[];
  coreConcept?: unknown;
  [key: string]: unknown;
}

interface TeachingOpeningInput {
  learner?: unknown;
  openingMode?: OpeningMode;
  priorLearningContext?: unknown;
  subject?: unknown;
  taskType?: unknown;
  currentMilestoneTitle?: unknown;
  topic?: unknown;
  taskTitle?: unknown;
  taskDescription?: unknown;
  singleBoardPlanned?: unknown;
  taskMaterial?: unknown;
  priorClaimConstraint?: unknown;
  learningSignal?: unknown;
  lastLessonRecap?: unknown;
  learnerPersona?: unknown;
  schoolAnchor?: AuxSchoolAnchor | null;
  taskProfile?: AuxTaskProfile | null;
  learnerPrediction?: unknown;
  lessonAnchor?: unknown;
  estimatedMinutes?: unknown;
}

async function teachingOpeningGeneratorHandler(
  input: AuxSkillInput<TeachingOpeningInput, TeachingOpening>,
): Promise<SkillExecutionResult<TeachingOpening>> {
  return runAux<TeachingOpeningInput, TeachingOpening>({
    meta: META['teaching-opening'],
    input,
    // 按需条件规则裁剪（兼容 ACTIVE 与 A/B 变体）：静态前缀保持跨会话可缓存，
    // 仅将命中本课上下文的条件条款（lastLessonRecap/priorLearningContext/taskMaterial/
    // singleBoardPlanned/schoolAnchor/learnerPrediction 等）追加到 system 尾部。
    prepareSystemPrompt: (systemPrompt, d) => {
      const { stable, rules } = splitConditionalRules(systemPrompt);
      if (rules.length === 0) return stable;
      const applicable = selectApplicableItems(rules, d as unknown as Record<string, unknown>);
      if (applicable.length === 0) return stable;
      const lines = applicable.map((item) => (item.kind === 'constraint' ? '- 【边界约束】' : '- ') + item.text);
      return `${stable}\n\n【本课适用规则】以下条款按本课上下文按需下发（承接常驻规则与边界约束，同等生效）：\n${lines.join('\n')}`;
    },
    buildUserPayload: (d) => (process.env.PAYLOAD_STABLE_PREFIX !== '0'
      ? {
          learner: d.learner,
          openingMode: d.openingMode,
          // core rules 引用 priorLearningContext（前序承接）；caller 已传，此前漏在 payload 外
          ...(d.priorLearningContext ? { priorLearningContext: d.priorLearningContext } : {}),
          subject: d.subject,
          taskType: d.taskType,
          currentMilestoneTitle: d.currentMilestoneTitle,
          topic: d.topic,
          taskTitle: d.taskTitle,
          taskDescription: d.taskDescription,
          ...(typeof d.estimatedMinutes === 'number' ? { estimatedMinutes: d.estimatedMinutes } : {}),
          ...(d.singleBoardPlanned ? { singleBoardPlanned: true } : {}),
          ...(typeof d.taskMaterial === 'string' && d.taskMaterial.trim() ? { taskMaterial: d.taskMaterial } : {}),
          ...(typeof d.priorClaimConstraint === 'string' && d.priorClaimConstraint.trim() ? { priorClaimConstraint: d.priorClaimConstraint } : {}),
          ...(d.learningSignal ? { learningSignal: d.learningSignal } : {}),
          ...(d.lastLessonRecap ? { lastLessonRecap: d.lastLessonRecap } : {}),
          // 画像/学情锚/任务目标（2026-10-14）：core rules 已引用，caller 已传——
          // 漏在 payload 外会被模型无视（priorLearningContext 同款前科）
          ...(d.learnerPersona ? { learnerPersona: d.learnerPersona } : {}),
          ...(d.schoolAnchor?.background || d.schoolAnchor?.baselineEvidence ? { schoolAnchor: d.schoolAnchor } : {}),
          ...(d.taskProfile?.learningObjectives?.length || d.taskProfile?.coreConcept ? { taskProfile: d.taskProfile } : {}),
          // #181：core rules 已引用 learnerPrediction（开场节奏参考信号）；caller 已传——
          // 和 priorLearningContext/learnerPersona 同款，漏在 payload 外会被模型无视。
          ...(d.learnerPrediction ? { learnerPrediction: d.learnerPrediction } : {}),
          ...(d.lessonAnchor ? { lessonAnchor: d.lessonAnchor } : {}),
        }
      : {
          subject: d.subject,
          topic: d.topic,
          taskTitle: d.taskTitle,
          taskDescription: d.taskDescription,
          taskType: d.taskType,
          ...(typeof d.estimatedMinutes === 'number' ? { estimatedMinutes: d.estimatedMinutes } : {}),
          ...(d.singleBoardPlanned ? { singleBoardPlanned: true } : {}),
          ...(typeof d.taskMaterial === 'string' && d.taskMaterial.trim() ? { taskMaterial: d.taskMaterial } : {}),
          ...(typeof d.priorClaimConstraint === 'string' && d.priorClaimConstraint.trim() ? { priorClaimConstraint: d.priorClaimConstraint } : {}),
          currentMilestoneTitle: d.currentMilestoneTitle,
          // 2026-11-08 全 skill 缓存调查：删掉零引用键 pathSummary（提示词对 pathSummary /
          // 「路径概要」/「路径摘要」的引用数均为 0；真正被消费的是 currentMilestoneTitle 与 task* 系列）
          learner: d.learner,
          openingMode: d.openingMode,
          ...(d.priorLearningContext ? { priorLearningContext: d.priorLearningContext } : {}),
          ...(d.learningSignal ? { learningSignal: d.learningSignal } : {}),
          ...(d.lastLessonRecap ? { lastLessonRecap: d.lastLessonRecap } : {}),
          ...(d.learnerPersona ? { learnerPersona: d.learnerPersona } : {}),
          ...(d.schoolAnchor?.background || d.schoolAnchor?.baselineEvidence ? { schoolAnchor: d.schoolAnchor } : {}),
          ...(d.taskProfile?.learningObjectives?.length || d.taskProfile?.coreConcept ? { taskProfile: d.taskProfile } : {}),
          ...(d.learnerPrediction ? { learnerPrediction: d.learnerPrediction } : {}),
          ...(d.lessonAnchor ? { lessonAnchor: d.lessonAnchor } : {}),
        }),
    normalize: (parsed, d) => {
      const rawParsed = asJsonRecord(parsed);
      const message = asTrimmedString(rawParsed.message);
      const quickReplies = coerceTextOptions(rawParsed.quickReplies);
      /* 2026-11-02 用户反馈（「开场很不舒服」）：question 与 quickReplies 不再互斥。
         旧口径是动作选项在场就丢掉 question，结果没有动作选项的开场（模型省略 quickReplies）
         只剩一句 question，学生看到一句"也可以直接往下走"却没有任何可点控件。
         新口径：动作出口恒由 quickReplies 承担（缺省时由 ensureOpeningActionLine 按本课内容补齐），
         question 只作它上方的一行思考引导；带动作词/无控件的 question 在那里被确定性丢弃。 */
      const question = asTrimmedString(rawParsed.question);
      // 开场图（R15）：复用教学回合同一套白名单/字段上限归一化；无效/不在白名单→不挂图（不阻塞开场）。
      const rawFigure = rawParsed.figure && typeof rawParsed.figure === 'object' ? rawParsed.figure : null;
      const normalizedFigure = rawFigure ? normalizeTeachingFigureForProbe(rawFigure).figure : null;
      return {
        message,
        question,
        quickReplies,
        mode: isOpeningMode(rawParsed.mode) ? rawParsed.mode : (d.openingMode as OpeningMode),
        ...(normalizedFigure ? { figure: normalizedFigure as unknown as TeachingOpening['figure'] } : {}),
      };
    },
    // 模型有时把 quickReplies 写成 string[]（core 声明为 object[]）；契约校验前补成 [{ text }]，
    // 避免因表述差异整轮失败（normalize 同样兼容两种形态）。
    coerceParse: (parsed) => {
      if (!isObjectLike(parsed)) return parsed;
      return { ...parsed, quickReplies: coerceTextOptions(parsed.quickReplies) };
    },
    validate: (parsed) => asTrimmedString(asJsonRecord(parsed).message)
      // quickReplies/question/mode 可缺省（重学/收束等场景模型可合理省略动作与引导，
      // 由 message 完成开场定位）；normalize 已对缺省值做兜底
      ? { valid: true }
      : { valid: false, failureReason: 'TEACHING_OPENING_MESSAGE_MISSING' },
  });
}

function normalizeConceptName(value: unknown): string {
  return String(value ?? '').trim().toLowerCase().replace(/\s+/g, '');
}

interface TeachingProbeInput {
  subject?: unknown;
  topic?: unknown;
  taskTitle?: unknown;
  coreKcs?: unknown[];
  recentDialogue?: unknown[];
  taskMaterial?: unknown;
  lessonSchema?: unknown;
  avoidQuestions?: unknown[];
}

type TeachingProbeOutput = AssessmentQuestion & { conceptName: string };

/** 与 lesson-contract.matchKc 对齐的 KC 名匹配：优先精确归一匹配，再走 ≥3 字包含兜底，避免命名略长/略短整题丢弃。 */
function matchProbeConceptName(coreNames: string[], declared: string): string | undefined {
  const target = normalizeConceptName(declared);
  if (!target) return undefined;
  const exact = coreNames.find((name) => normalizeConceptName(name) === target);
  if (exact) return exact;
  if (target.length >= 3) {
    return coreNames.find((name) => {
      const kc = normalizeConceptName(name);
      return kc.length >= 3 && (target.includes(kc) || kc.includes(target));
    });
  }
  return undefined;
}

/**
 * 单题生成（2026-11-19）：课末终检与 24–72h 延迟保持探针共用同一份「出题 + 答案键」契约。
 * 两者只在 prompt 语义上不同；判分与证据归因都在调用方（judgeCheckpointAnswer）。
 */
async function teachingProbeHandler(
  input: AuxSkillInput<TeachingProbeInput, TeachingProbeOutput>,
  meta: AuxSkillMeta,
  errorPrefix: 'EXIT_TICKET' | 'RETENTION_PROBE',
): Promise<SkillExecutionResult<TeachingProbeOutput>> {
  return runAux<TeachingProbeInput, TeachingProbeOutput>({
    meta,
    input,
    buildUserPayload: (d) => ({
      subject: d.subject,
      topic: d.topic,
      taskTitle: d.taskTitle,
      coreKcs: Array.isArray(d.coreKcs) ? d.coreKcs : [],
      ...(typeof d.taskMaterial === 'string' && d.taskMaterial.trim() ? { taskMaterial: d.taskMaterial } : {}),
      ...(typeof d.lessonSchema === 'string' && d.lessonSchema.trim() ? { lessonSchema: d.lessonSchema } : {}),
      ...(Array.isArray(d.avoidQuestions) && d.avoidQuestions.length > 0 ? { avoidQuestions: d.avoidQuestions } : {}),
      ...(Array.isArray(d.recentDialogue) && d.recentDialogue.length > 0 ? { recentDialogue: d.recentDialogue.slice(-8) } : {}),
    }),
    normalize: (parsed, d) => {
      const question = parseAssessmentQuestion(parsed);
      if (!question) throw new Error(`${errorPrefix}_QUESTION_OR_ANSWER_KEY_INVALID`);
      const rawParsed = asJsonRecord(parsed);
      const coreNames = (Array.isArray(d.coreKcs) ? d.coreKcs : [])
        .map((kc) => asTrimmedString(isObjectLike(kc) ? kc.name : undefined))
        .filter(Boolean);
      const declared = asTrimmedString(rawParsed.conceptName);
      const conceptName = matchProbeConceptName(coreNames, declared);
      if (!conceptName) throw new Error(`${errorPrefix}_CONCEPT_MISSING`);
      /* 推导留痕（2026-12-08）：让模型先写一句求解推导、再落答案键。
         病根：终检要求「不输出解析过程」，Flash 模型便盲拍 correctOptionIds——实测三点
         (-2,3)/(0,-1)/(2,3) 的正确答案是顶点式，它把一般式定为正确项，还反过来把学生的
         正确推论说成偏差。
         这里只**打日志**、不落库、不下发：返回对象仍只含 {...question, conceptName}，
         derivation 在 normalize 出口自然消失，前端与 /detail 都拿不到它。 */
      const derivation = asTrimmedString(rawParsed.derivation);
      if (derivation) {
        logger.info(`[ai-teaching] ${meta.skillId} 出题推导留痕（仅日志，不落库）`, {
          derivation: derivation.slice(0, 500),
          type: question.type,
          correctOptionIds: question.correctOptionIds ?? null,
          conceptName,
        });
      }
      return { ...question, conceptName };
    },
    validate: (parsed) => parseAssessmentQuestion(parsed)
      ? { valid: true }
      : { valid: false, failureReason: `${errorPrefix}_QUESTION_OR_ANSWER_KEY_INVALID: 单选仅一个答案；选项 ID 必须唯一且答案键须命中选项；简答须有有效要点。` },
  });
}

/** 课末终检题（契约收束前的最后一道独立题） */
async function teachingExitTicketHandler(
  input: AuxSkillInput<TeachingProbeInput, TeachingProbeOutput>,
): Promise<SkillExecutionResult<TeachingProbeOutput>> {
  return teachingProbeHandler(input, META['teaching-exit-ticket'], 'EXIT_TICKET');
}

/** 延迟保持探针（课后 24–72h 的单点提取题） */
async function teachingRetentionProbeHandler(
  input: AuxSkillInput<TeachingProbeInput, TeachingProbeOutput>,
): Promise<SkillExecutionResult<TeachingProbeOutput>> {
  return teachingProbeHandler(input, META['teaching-retention-probe'], 'RETENTION_PROBE');
}

interface LearnerStateReviewInput {
  learnerDigest?: unknown;
  knowledgeDigest?: unknown;
  recentEvidence?: unknown[];
  priorInsights?: unknown[];
}

async function learnerStateReviewHandler(
  input: AuxSkillInput<LearnerStateReviewInput, LearnerStateReviewDiagnosis>,
): Promise<SkillExecutionResult<LearnerStateReviewDiagnosis>> {
  return runAux<LearnerStateReviewInput, LearnerStateReviewDiagnosis>({
    meta: META['profile-state-review'],
    input,
    buildUserPayload: (d) => ({
      learnerDigest: d.learnerDigest,
      knowledgeDigest: d.knowledgeDigest,
      recentEvidence: Array.isArray(d.recentEvidence) ? d.recentEvidence : [],
      // priorInsights **必须保留**（2026-11-08 复核撤回了一次错误的删除）：
      //  - 有活写入方：LearnerStateReviewService 每轮 refresh 都调 getActiveInsights 并传入；
      //  - 有具名契约：doc/architecture/LEARNER_STATE_AND_EVALUATION.md 明确要求模型
      //    「输入里的 priorInsights：能延续/推翻就显式说明，不要重复造新条目」；
      //  - 提示词正文对它的字面引用数为 0，但这属于「文档与 prompt 之间的缺口」，
      //    不等于「无消费方」——删掉它会让该护栏静默失效，且现有回归测试只断言
      //    service→skill 的入参、不检查载荷，删后仍全绿，CI 抓不到。
      // 正确做法：补齐 prompt 正文的这条规则，而不是删载荷。
      priorInsights: Array.isArray(d.priorInsights) ? d.priorInsights : [],
    }),
    normalize: (parsed, d) => {
      const rawParsed = asJsonRecord(parsed);
      const knownEvidenceIds = new Set(
        (Array.isArray(d.recentEvidence) ? d.recentEvidence : [])
          .map((entry) => asTrimmedString(isObjectLike(entry) ? entry.id : undefined))
          .filter(Boolean),
      );
      const ALLOWED_INSIGHT_TYPES = new Set([
        'prerequisite_gap',
        'misconception',
        'fatigue',
        'motivation',
        'granularity',
        'strategy_fit',
      ]);
      const insights = (Array.isArray(rawParsed.insights) ? rawParsed.insights : [])
        .filter((item): item is JsonRecord => isObjectLike(item) && Boolean(asTrimmedString(item.claim)))
        .map((item) => {
          const rawType = asTrimmedString(item.type);
          return {
            type: ALLOWED_INSIGHT_TYPES.has(rawType) ? rawType : 'strategy_fit',
            claim: asTrimmedString(item.claim),
            evidenceRefs: Array.isArray(item.evidenceRefs)
              ? item.evidenceRefs.map((x) => asTrimmedString(x)).filter(Boolean)
              : [],
            confidence: typeof item.confidence === 'number' ? Math.max(0, Math.min(1, item.confidence)) : null,
            action: asTrimmedString(item.action),
          };
        })
        // 护栏：无证据引用或不在已知证据集内一律丢弃（knownEvidenceIds 为空时同样拦掉伪造引用）
        .map((item) => ({
          ...item,
          evidenceRefs: item.evidenceRefs.filter((ref) => knownEvidenceIds.has(ref)),
        }))
        .filter((item) => item.evidenceRefs.length > 0)
        .slice(0, 5);
      const conceptAssessments = (Array.isArray(rawParsed.conceptAssessments) ? rawParsed.conceptAssessments : [])
        .flatMap((item): Array<LearnerStateReviewDiagnosis['conceptAssessments'][number]> => {
          const record = asJsonRecord(item);
          const conceptKey = asTrimmedString(record.conceptKey);
          const observed = record.observed;
          if (!conceptKey || (observed !== 'mastered' && observed !== 'not')) return [];
          const evidenceRefs = Array.isArray(record.evidenceRefs)
            ? [...new Set<string>(record.evidenceRefs.map((x) => asTrimmedString(x)).filter((ref) => knownEvidenceIds.has(ref)))]
            : [];
          if (!evidenceRefs.length) return [];
          const rawMasteryBand = record.masteryBand;
          const masteryBand: 'low' | 'medium' | 'high' =
            rawMasteryBand === 'low' || rawMasteryBand === 'medium' || rawMasteryBand === 'high'
              ? rawMasteryBand
              : 'medium';
          return [{
            conceptKey,
            observed,
            masteryBand,
            rationale: asTrimmedString(record.rationale),
            evidenceRefs,
          }];
        })
        .slice(0, 20);
      const falsifiableClaims = (Array.isArray(rawParsed.falsifiableClaims) ? rawParsed.falsifiableClaims : [])
        .filter((item): item is JsonRecord => isObjectLike(item) && Boolean(asTrimmedString(item.claim)))
        .slice(0, 3)
        .map((item) => {
          const rawCheckOn = item.checkOn;
          return {
            claim: asTrimmedString(item.claim),
            checkOn: rawCheckOn === 'next_lesson' || rawCheckOn === 'next_task' || rawCheckOn === 'next_review'
              ? rawCheckOn
              : 'next_lesson',
            expect: asTrimmedString(item.expect),
          };
        });
      return { insights, conceptAssessments, falsifiableClaims, narrative: asTrimmedString(rawParsed.narrative) };
    },
    validate: (parsed) => isObjectLike(parsed)
      ? { valid: true }
      : { valid: false, failureReason: 'LEARNER_STATE_REVIEW_OUTPUT_NOT_OBJECT' },
  });
}

interface ConceptConsolidatorInput {
  candidates?: unknown[];
  canonicalWhitelist?: unknown[];
  aliasMap?: Record<string, unknown> | null;
}

interface ConceptConsolidatorOutput {
  merges: Array<{ canonical: string; aliases: string[]; confidence: number; rationale: string }>;
  ambiguous: ConceptConsolidationAudit['ambiguous'];
  dropCandidates: ConceptConsolidationAudit['dropCandidates'];
}

/**
 * 概念身份归并器：**护栏放在 normalize 里**（它有原始输入 candidates）。
 * 模型只出建议；这里保证 ① canonical/aliases 必须来自输入（不许新造概念）
 * ② 同一族只保留一条 merge ③ 数量封顶。词面相似度闸门由服务层算（那是执行策略，不是解析）。
 */
async function conceptConsolidatorHandler(
  input: AuxSkillInput<ConceptConsolidatorInput, ConceptConsolidatorOutput>,
): Promise<SkillExecutionResult<ConceptConsolidatorOutput>> {
  return runAux<ConceptConsolidatorInput, ConceptConsolidatorOutput>({
    meta: META['profile-concept-consolidate'],
    input,
    buildUserPayload: (d) => ({
      candidates: Array.isArray(d.candidates) ? d.candidates : [],
      canonicalWhitelist: Array.isArray(d.canonicalWhitelist) ? d.canonicalWhitelist : [],
      aliasMap: d.aliasMap && typeof d.aliasMap === 'object' ? d.aliasMap : {},
    }),
    normalize: (parsed, d) => {
      const rawParsed = asJsonRecord(parsed);
      const known = new Set(
        (Array.isArray(d.candidates) ? d.candidates : [])
          .map((item) => asTrimmedString(isObjectLike(item) ? item.conceptKey : undefined))
          .filter(Boolean),
      );
      const claimed = new Set<string>();
      const merges = (Array.isArray(rawParsed.merges) ? rawParsed.merges : [])
        .filter((item): item is JsonRecord => isObjectLike(item) && Boolean(asTrimmedString(item.canonical)))
        .map((item) => {
          const canonical = asTrimmedString(item.canonical);
          const aliases = Array.from(new Set(
            (Array.isArray(item.aliases) ? item.aliases : [])
              .map((x) => asTrimmedString(x))
              .filter((x) => Boolean(x) && x !== canonical),
          ));
          return {
            canonical,
            aliases,
            confidence: typeof item.confidence === 'number' ? Math.max(0, Math.min(1, item.confidence)) : 0,
            rationale: asTrimmedString(item.rationale),
          };
        })
        // 护栏：canonical/aliases 必须都在输入里；aliases 非空；同一 canonical 与 alias 只出现一次
        .filter((item) => item.aliases.length > 0
          && known.has(item.canonical)
          && item.aliases.every((alias) => known.has(alias)))
        .filter((item) => {
          const conflict = claimed.has(item.canonical) || item.aliases.some((alias) => claimed.has(alias));
          if (conflict) return false;
          claimed.add(item.canonical);
          item.aliases.forEach((alias) => claimed.add(alias));
          return true;
        })
        .slice(0, 15);

      const ambiguous = (Array.isArray(rawParsed.ambiguous) ? rawParsed.ambiguous : [])
        .filter((item): item is JsonRecord => isObjectLike(item)
          && known.has(asTrimmedString(item.a))
          && known.has(asTrimmedString(item.b)))
        .slice(0, 20)
        .map((item) => ({
          a: asTrimmedString(item.a),
          b: asTrimmedString(item.b),
          reason: asTrimmedString(item.reason),
        }));

      const dropCandidates = (Array.isArray(rawParsed.dropCandidates) ? rawParsed.dropCandidates : [])
        .filter((item): item is JsonRecord => isObjectLike(item) && known.has(asTrimmedString(item.conceptKey)))
        .slice(0, 10)
        .map((item) => ({
          conceptKey: asTrimmedString(item.conceptKey),
          reason: asTrimmedString(item.reason),
        }));

      return { merges, ambiguous, dropCandidates };
    },
    validate: (parsed) => isObjectLike(parsed)
      ? { valid: true }
      : { valid: false, failureReason: 'CONCEPT_CONSOLIDATOR_OUTPUT_NOT_OBJECT' },
    // 契约容错：merges/ambiguous 是 object[] 必填，模型省略时整轮 missing-required 失败
    // （实测 10 次）。语义上"没给出建议"等价于空数组——与 normalize 的口径一致。
    coerceParse: (parsed) => {
      if (!isObjectLike(parsed) || Array.isArray(parsed)) return parsed;
      const out: JsonRecord = { ...parsed };
      for (const key of ['merges', 'ambiguous', 'dropCandidates'] as const) {
        if (!Array.isArray(out[key])) out[key] = [];
      }
      return out;
    },
    // 2026-09-22 实测：此前未声明重试（callPrompt 默认不重试），一次跑偏即整轮失败。
    // 与 path-kc-mapping 对齐，先给整轮重试；2026-09-23 补 onValidationFail——只有 maxAttempts 时
    // 重试等于把同样的 prompt 再发一遍，实测仍有 42/197 次非 JSON 失败。
    // 2026-10-06（P2-25）：原回灌语「不要输出解释文字或 markdown 代码块之外的内容」按汉语句法读
    // 是「解释文字和代码块是允许的输出类别」，恰把 core 约束反着教一遍。改为与 core 同口径的正面指令。
    retryStrategy: {
      maxAttempts: 2,
      onValidationFail: ({ failureReason }) =>
        `只输出一个 JSON 对象，第一个字符必须是 {，不要任何解释文字、不要 markdown 代码块围栏；`
        + `merges、ambiguous、dropCandidates 三个顶层字段均为数组（可为空 []）。上次失败原因：${failureReason}`,
    },
  });
}

interface ConceptLoadEstimatorInput {
  concepts?: unknown[];
}

interface ConceptLoadEstimateItem {
  conceptKey: string;
  granularity: ConceptGranularity;
  knowledgeType: ConceptKnowledgeType;
  difficultyBand: ConceptDifficultyBand;
  rationale: string;
}

interface ConceptLoadEstimatorOutput {
  concepts: ConceptLoadEstimateItem[];
}

const GRANULARITY_VALUES: readonly ConceptGranularity[] = ['atomic', 'cluster'];
const KNOWLEDGE_TYPE_VALUES: readonly ConceptKnowledgeType[] = ['factual', 'conceptual', 'procedural', 'metacognitive'];
const DIFFICULTY_BAND_VALUES: readonly ConceptDifficultyBand[] = ['low', 'medium', 'high', 'unknown'];

/**
 * 概念负担判定器：护栏同样放在 normalize（只认输入里出现过的 conceptKey，枚举兜底）。
 * LLM 只出**档位**（atomic/cluster、factual/…、low/medium/high），数值权重由
 * concept-load.service 的公式给 —— 不让模型自报分数（doc/architecture/LEARNER_STATE_AND_EVALUATION.md）。
 */
async function conceptLoadEstimatorHandler(
  input: AuxSkillInput<ConceptLoadEstimatorInput, ConceptLoadEstimatorOutput>,
): Promise<SkillExecutionResult<ConceptLoadEstimatorOutput>> {
  return runAux<ConceptLoadEstimatorInput, ConceptLoadEstimatorOutput>({
    meta: META['profile-concept-load'],
    input,
    buildUserPayload: (d) => ({
      concepts: (Array.isArray(d.concepts) ? d.concepts : []).map((item) => ({
        conceptKey: asTrimmedString(isObjectLike(item) ? item.conceptKey : undefined),
      })).filter((item) => item.conceptKey),
    }),
    normalize: (parsed, d) => {
      const rawParsed = asJsonRecord(parsed);
      const known = new Set(
        (Array.isArray(d.concepts) ? d.concepts : [])
          .map((item) => asTrimmedString(isObjectLike(item) ? item.conceptKey : undefined))
          .filter(Boolean),
      );
      const seen = new Set<string>();
      const concepts = (Array.isArray(rawParsed.concepts) ? rawParsed.concepts : [])
        .map((item) => {
          const record = asJsonRecord(item);
          return {
            conceptKey: asTrimmedString(record.conceptKey),
            granularity: pickEnumValue(record.granularity, GRANULARITY_VALUES, 'atomic'),
            knowledgeType: pickEnumValue(record.knowledgeType, KNOWLEDGE_TYPE_VALUES, 'conceptual'),
            difficultyBand: pickEnumValue(record.difficultyBand, DIFFICULTY_BAND_VALUES, 'unknown'),
            rationale: asTrimmedString(record.rationale).slice(0, 80),
          };
        })
        // 护栏：只认输入里出现过的原文键，且每个键只取一条
        .filter((item) => item.conceptKey && known.has(item.conceptKey) && !seen.has(item.conceptKey))
        .map((item) => {
          seen.add(item.conceptKey);
          return item;
        })
        .slice(0, 40);
      return { concepts };
    },
    validate: (parsed) => isObjectLike(parsed)
      ? { valid: true }
      : { valid: false, failureReason: 'CONCEPT_LOAD_ESTIMATOR_OUTPUT_NOT_OBJECT' },
  });
}

interface ReplanRecallInput {
  reasonCodes?: unknown;
  recommendation?: unknown;
  priority?: unknown;
  rationale?: unknown;
}

interface ReplanAttributionInput {
  recall?: ReplanRecallInput | null;
  allowedRecommendations?: unknown[];
  evidence?: unknown[];
  pathContext?: unknown;
}

type ReplanAttributionOutput = Omit<ReplanAttribution, 'source'>;

/**
 * 路径重排归因器：护栏 = 主因必须来自 recall.reasonCodes、方向必须来自 allowedRecommendations、
 * 证据引用必须来自输入 evidence。阈值仍是唯一召回门——本 skill 只能在召回允许的范围内选方向。
 */
async function replanAttributionHandler(
  input: AuxSkillInput<ReplanAttributionInput, ReplanAttributionOutput>,
): Promise<SkillExecutionResult<ReplanAttributionOutput>> {
  return runAux<ReplanAttributionInput, ReplanAttributionOutput>({
    meta: META['teaching-replan-attribution'],
    input,
    buildUserPayload: (d) => {
      const recall = d.recall ?? {};
      return {
        recall: {
          reasonCodes: Array.isArray(recall.reasonCodes) ? recall.reasonCodes : [],
          recommendation: asTrimmedString(recall.recommendation),
          priority: asTrimmedString(recall.priority),
          rationale: asTrimmedString(recall.rationale),
        },
        allowedRecommendations: Array.isArray(d.allowedRecommendations) ? d.allowedRecommendations : [],
        evidence: Array.isArray(d.evidence) ? d.evidence : [],
        ...(d.pathContext ? { pathContext: d.pathContext } : {}),
      };
    },
    normalize: (parsed, d) => {
      const rawParsed = asJsonRecord(parsed);
      const recall = d.recall ?? {};
      const allowedReasons: string[] = (Array.isArray(recall.reasonCodes) ? recall.reasonCodes : [])
        .map((item) => asTrimmedString(item))
        .filter(Boolean);
      const allowedRecommendations: string[] = (Array.isArray(d.allowedRecommendations) ? d.allowedRecommendations : [])
        .map((item) => asTrimmedString(item))
        .filter(Boolean);
      const knownEvidenceIds = new Set(
        (Array.isArray(d.evidence) ? d.evidence : [])
          .map((item) => asTrimmedString(isObjectLike(item) ? item.id : undefined))
          .filter(Boolean),
      );
      const recommendation = asTrimmedString(rawParsed.recommendation);
      const primaryReasonCode = asTrimmedString(rawParsed.primaryReasonCode);
      const evidenceRefs = (Array.isArray(rawParsed.evidenceRefs) ? rawParsed.evidenceRefs : [])
        .map((item) => asTrimmedString(item))
        .filter((id) => Boolean(id) && knownEvidenceIds.has(id));
      const rawCheckOn = asTrimmedString(rawParsed.checkOn);
      return {
        primaryReasonCode: allowedReasons.includes(primaryReasonCode) ? primaryReasonCode : (allowedReasons[0] || ''),
        recommendation: allowedRecommendations.includes(recommendation) ? recommendation : 'keep',
        reason: asTrimmedString(rawParsed.reason).slice(0, 60),
        claim: asTrimmedString(rawParsed.claim).slice(0, 80),
        checkOn: rawCheckOn === 'next_lesson' || rawCheckOn === 'next_task' ? rawCheckOn : 'next_lesson',
        expect: asTrimmedString(rawParsed.expect).slice(0, 40),
        evidenceRefs,
      };
    },
    validate: (parsed) => isObjectLike(parsed)
      ? { valid: true }
      : { valid: false, failureReason: 'REPLAN_ATTRIBUTION_OUTPUT_NOT_OBJECT' },
  });
}

interface TriageJudgeInput {
  request?: unknown;
  context?: unknown;
  background?: unknown;
}

interface TriageJudgeOutput {
  transferable: boolean | null;
  recurrence: 'once' | 'recurring' | 'unknown';
  artifact: 'path' | 'short_course' | 'one_off';
  totalSessions: number | null;
  sessionsLengthMin: number | null;
  evidence: string;
  misdiagnosis: string | null;
  confidence: 'high' | 'medium' | 'low';
}

/**
 * 需求分流判官：LLM 只判两个观测（transferable / recurrence），
 * **档位 artifact 由代码推导**（LLM 出观测、档位由代码裁决——与 teaching-replan-attribution 同一纪律）。
 * 依据：60 例混合数据实测，blockType 与 recurrence 几乎正交，按类型分流会误杀 13 例。
 */
async function triageJudgeHandler(
  input: AuxSkillInput<TriageJudgeInput, TriageJudgeOutput>,
): Promise<SkillExecutionResult<TriageJudgeOutput>> {
  return runAux<TriageJudgeInput, TriageJudgeOutput>({
    meta: META['triage-judge'],
    input,
    buildUserPayload: (d) => ({
      request: asTrimmedString(d.request),
      context: asTrimmedString(d.context),
      background: asTrimmedString(d.background),
    }),
    normalize: (parsed) => {
      const rawParsed = asJsonRecord(parsed);
      const rawTransferable = rawParsed.transferable;
      const transferable = rawTransferable === true ? true : rawTransferable === false ? false : null;
      const recurrenceRaw = asTrimmedString(rawParsed.recurrence).toLowerCase();
      const recurrence: TriageJudgeOutput['recurrence'] = recurrenceRaw === 'once' || recurrenceRaw === 'recurring'
        ? recurrenceRaw
        : 'unknown';
      // 档位由代码裁决（不采信模型自造的取值）。缺省收敛到**最小产物**：
      // 未知/一次性 → 步骤卡；不确定（transferable=null）→ 一节；只有可迁移才给路径。
      // 理由：两个方向的错误代价不对称——给多了是"通胀"（7.4h 传照片课），给少了用户能自己升上来。
      const artifact: TriageJudgeOutput['artifact'] = transferable === true
        ? 'path'
        : transferable === false
          ? (recurrence === 'recurring' ? 'short_course' : 'one_off')
          : 'short_course';
      const confidenceRaw = asTrimmedString(rawParsed.confidence).toLowerCase();
      const positiveNumber = (v: unknown): number | null => {
        const n = Number(v);
        return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
      };
      return {
        transferable,
        recurrence,
        artifact,
        // 体量估算（课次锚）：totalSessions × sessionsLengthMin 就是体量
        totalSessions: positiveNumber(rawParsed.totalSessions),
        sessionsLengthMin: positiveNumber(rawParsed.sessionsLengthMin),
        evidence: asTrimmedString(rawParsed.evidence).slice(0, 80),
        misdiagnosis: asTrimmedString(rawParsed.misdiagnosis).slice(0, 60) || null,
        confidence: pickEnumValue(confidenceRaw, ['high', 'medium', 'low'] as const, 'low'),
      };
    },
    // 契约容错（2026-09-21）：实测 4/10 例**整轮失败**（枚举取值不合法 / 数字给成字符串 / 返回非 JSON），
    // 失败即静默回退到"只有 availableTime 枚举"的老路 ⇒ 对 moderate/abundant 的人完全没有保护。
    // 这里在契约校验前把等价变体收敛到 core 声明形态；判据本身仍交给 normalize。
    coerceParse: (parsed) => {
      if (!isObjectLike(parsed)) return parsed;
      const recurrenceRaw = asTrimmedString(parsed.recurrence).toLowerCase();
      const confidenceRaw = asTrimmedString(parsed.confidence).toLowerCase();
      const num = (v: unknown): number | null => {
        const n = Number(v);
        return Number.isFinite(n) ? n : null;
      };
      const rawTransferable = parsed.transferable;
      const rawTotalSessions = parsed.totalSessions;
      const rawSessionsLengthMin = parsed.sessionsLengthMin;
      return {
        ...parsed,
        transferable: rawTransferable === true || rawTransferable === 'true'
          ? true
          : rawTransferable === false || rawTransferable === 'false'
            ? false
            : null,
        recurrence: ['once', 'recurring', 'unknown'].includes(recurrenceRaw)
          ? recurrenceRaw
          : (['daily', 'weekly', 'monthly', 'often', 'repeat', 'repeated', 'recur'].includes(recurrenceRaw)
            ? 'recurring'
            : 'unknown'),
        confidence: ['high', 'medium', 'low'].includes(confidenceRaw) ? confidenceRaw : 'low',
        totalSessions: num(rawTotalSessions),
        sessionsLengthMin: num(rawSessionsLengthMin),
      };
    },
    retryStrategy: { maxAttempts: 2 },
    validate: (parsed) => isObjectLike(parsed)
      ? { valid: true }
      : { valid: false, failureReason: 'TRIAGE_JUDGE_OUTPUT_NOT_OBJECT' },
  });
}

// ============================================================
// 注册表
// ============================================================

/**
 * 退役 aux skill（2026-10-06，R1 REVIEW 2026-10-05 finding A15 僵尸位）：
 * - triage-judge 生产链路零发射器（全仓仅 eval-triage-judge / replay-path-planning 脚本调用），
 *   goal 链分流已改确定性 triageGoalResponse（services/learning/response-triage）。
 * - 处置 = 摘注册（不入 auxSkillDefinitions / auxSkillHandlers → allSkillDefinitions / skillHandlers，
 *   gateway 不再注册）+ 入 retired-skills.ts 退役名单（RESIDUE 位，不入启动 purge——
 *   「不动历史数据」口径：skill_model_configs / agent_prompts ACTIVE 存量行保留）。
 * - handler / definition 保留导出（auxRetiredSkillHandlers / auxSkillDefinitionMap），
 *   eval/replay 脚本经 executeSkillWithResult 直调不受影响。
 */
const RETIRED_AUX_SKILL_IDS: readonly AuxSkillId[] = ['triage-judge'];

const isRetiredAuxSkill = (skillId: AuxSkillId): boolean =>
  RETIRED_AUX_SKILL_IDS.includes(skillId);

export const auxSkillDefinitions: SkillDefinition[] = Object.values(META)
  .filter((meta) => !isRetiredAuxSkill(meta.skillId))
  .map(definition);

type AuxSkillHandler = {
  bivarianceHack(input: unknown): Promise<SkillExecutionResult<unknown>>;
}['bivarianceHack'];

const AUX_SKILL_HANDLER_TABLE: Record<AuxSkillId, AuxSkillHandler> = {
  'teaching-opening': teachingOpeningGeneratorHandler,
  'teaching-exit-ticket': teachingExitTicketHandler,
  'teaching-retention-probe': teachingRetentionProbeHandler,
  'profile-state-review': learnerStateReviewHandler,
  'profile-concept-consolidate': conceptConsolidatorHandler,
  'profile-concept-load': conceptLoadEstimatorHandler,
  'teaching-replan-attribution': replanAttributionHandler,
  'triage-judge': triageJudgeHandler,
};

/** 注册面 handler（退役项除外）：skills/index.ts 据此注册 gateway；户口簿 F11/F8 以此为活跃口径 */
export const auxSkillHandlers: Record<string, AuxSkillHandler> =
  Object.fromEntries(
    Object.entries(AUX_SKILL_HANDLER_TABLE).filter(([skillId]) => !isRetiredAuxSkill(skillId as AuxSkillId)),
  );

/** 退役面 handler：不入注册，仅供 eval/replay 等离线脚本直调（skills/index.ts executableSkillHandlers 聚合） */
export const auxRetiredSkillHandlers: Record<string, AuxSkillHandler> =
  Object.fromEntries(
    Object.entries(AUX_SKILL_HANDLER_TABLE).filter(([skillId]) => isRetiredAuxSkill(skillId as AuxSkillId)),
  );

/** 退役项保留 definition（eval/replay 需要 definition.name 寻址 handler），故从全量 META 派生而非注册集 */
export const auxSkillDefinitionMap: Record<string, SkillDefinition> = Object.fromEntries(
  Object.values(META).map((meta) => [meta.skillId, definition(meta)]),
);
