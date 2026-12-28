import { getAPIGateway } from '../../../gateway/api-gateway';
import type { ChatMessage } from '../../../gateway/api-gateway';
import { recordDegradation, degradationCause } from '../../../skills/degradation-telemetry';
import { gateVerdict, recordGateTelemetry } from '../../gates';
import { decide } from '../../decision';
import type { DecisionCallOptions, DecisionRequest, DecisionResponse } from '../../decision/types';
import { parseSessionArtifacts } from '../checkpoint-shared';
// 判分上下文的板面描述复用老师看到的那一份（describeBoardForTeacher），避免两套说法。
// board-state 不 import 本模块，无循环依赖。
import { describeBoardForTeacher } from '../board-state';
import { normalizeCheckpointShape } from './lifecycle';
import {
  type CheckpointCodeArbitration,
  type CheckpointCodeJudgement,
  type JudgeContext,
  type TeachingCheckpoint,
  asCheckpointHistory,
} from './types';

/**
 * 回复改写硬门（剥肯定语 / 补裁决句 / 换确定性确认 / 剥答案指认）只认「可信裁决」。
 *
 * 2026-12-06 实录：阶段协议后 6 次简答复核缺席（上游重试额度耗尽 ×4、输出非 JSON ×2），词面负裁决
 * 被原样保留；其中一轮学生第二次作答已经把「同一把尺子、概率拉满的特例」说清，老师给的是
 * 「这块还差半步——『同一个问题』这半你说对了」，代码在前面硬加了一句「这题还没对。」。
 * 另两轮是反方向：关键词全命中的简答被判对，老师写出了具体错因，整段被换成「对，这道答对了。」。
 * 选择题的选项集合比对没有这个问题。当前仅 judgedBy='code' 的裁决会被视为可信；简答改用
 * model-rubric 后返回的 judgedBy 不是 'code'，因此这里的简答回复改写在现行链路中不会生效。
 * 这是刻意选择（2026-12-28 复核）：简答常含半对半错的细致分析，正则改写会重演 12-06 的误伤；
 * 简答的判分-反馈一致性改由观测指标覆盖（分母纳入 code + model-rubric），硬门不扩到 model-rubric。
 */
export function isCheckpointVerdictTrustedForReplyGate(
  checkpoint: Pick<TeachingCheckpoint, 'type'> | null | undefined,
  judgement: Pick<CheckpointCodeJudgement, 'judgedBy' | 'reviewedByModel'> | null | undefined,
): boolean {
  if (!checkpoint || !judgement || judgement.judgedBy !== 'code') return false;
  if (checkpoint.type !== 'short_answer') return true;
  return judgement.reviewedByModel !== false;
}

/* ────────────────────────── 掌握聚合仲裁（F1 修复轮 b，2026-10-06） ──────────────────────────
 * R1 finding A2：knowledgeState 只升不降（KnowledgeStateService merge 默认 allowDegrade=false）
 * + 失败证据无概念归属 → 同会话内 code 裁决失败（含 attempts_exhausted）不影响任何掌握聚合，
 * VL-1 两败仍 mastered@100。修复：聚合按**检查点归属概念**消费 code 负证据——
 * 本会话内有 code 失败的概念不得晋升 mastered（阻断晋升；不做普通课降级，复习课通道不动）。
 */

/**
 * 从检查点历史（+ 本回合裁决）聚合 code 负证据（纯函数，供单测）。
 *
 * 口径：
 * - 只认 `judgedBy==='code'`（答案键裁决）与 `judgedBy==='model-rubric'`（2026-11-08 起简答
 *   词面未全命中后的模型语义复核）的行——两者都是独立于教学回合模型自评的裁决；简答升级后
 *   model-rubric 是该通道的**唯一**裁决来源，排除它会让简答负证据整体失明；
 *   model-reference 派生判定与 skip 不构成负证据；
 * - 只认带 `conceptName` 归属的行（F1 修复轮 a 起落档；历史无归属行无法定位概念，不误伤）；
 * - **attempts_exhausted 不需单独通道**：它由同一检查点的失败作答行派生，失败行本身即负证据；
 * - 本回合裁决显式并入：merge 在判分落 checkpointHistory 之前执行（teaching-turn-engine 内
 *   mergedKnowledge 先算、checkpoint 分支后走），当轮失败必须从入参带上。
 *
 * 2026-12-04（外部深测 P0-3）：**按概念取最新一次裁决，而不是「会话内出现过失败就永久失败」**。
 * 旧口径下一次误判会把概念永久钉在 codeFailed，后续答对也无法晋升（掌握度单向锁死 + 契约
 * 永远缺证据 → 课无法完成）。判分器的可信度不能高于「最近一次作答」这条证据本身。
 */
export function buildCheckpointCodeArbitration(
  history: unknown,
  currentVerdict?: { judgedBy?: string; passed?: boolean } | null,
  currentCheckpoint?: Pick<TeachingCheckpoint, 'conceptName'> | null,
): CheckpointCodeArbitration {
  const failed = new Set<string>();
  const judged = new Set<string>();
  const rows = asCheckpointHistory(history);
  /** 概念 → 最新一次 code 裁决（checkpointHistory 按追加顺序落库，数组顺序即时间顺序） */
  const latest = new Map<string, { passed: boolean }>();
  for (const row of rows) {
    if (!row || (row.judgedBy !== 'code' && row.judgedBy !== 'model-rubric')) continue;
    const name = typeof row.conceptName === 'string' ? row.conceptName.trim().toLowerCase() : '';
    if (!name) continue;
    judged.add(name);
    latest.set(name, { passed: row.passed === true });
  }
  // 本回合裁决是最新证据：它覆盖历史（答对即翻案，答错即负证据）
  const currentName = typeof currentCheckpoint?.conceptName === 'string'
    ? currentCheckpoint.conceptName.trim().toLowerCase()
    : '';
  if (currentName && currentVerdict
    && (currentVerdict.judgedBy === 'code' || currentVerdict.judgedBy === 'model-rubric')) {
    judged.add(currentName);
    latest.set(currentName, { passed: currentVerdict.passed === true });
  }
  for (const [name, verdict] of latest) {
    if (verdict.passed === false) failed.add(name);
  }
  return {
    codeFailedConceptNames: Array.from(failed),
    codeJudgedConceptNames: Array.from(judged),
  };
}

/** 归一化选项 id 集合（大小写/空白容错） */
function normalizeIdSet(ids: unknown): Set<string> {
  if (!Array.isArray(ids)) return new Set();
  return new Set(ids
    .filter((id): id is string => typeof id === 'string')
    .map((id) => id.trim().toLowerCase())
    .filter(Boolean));
}

/**
 * **代码裁决**检查点作答（2026-09-17，审计 §7 P1-1「独立传感器」）。
 *
 * 原理：此前 `passed` 由 `completionReady || 当前点已被判 mastered` 反推——**答案是模型自己的判断**，
 * 于是"检查点通过率"与"模型认为学习者懂不懂"是同一条序列（自证回路，§5.3）。
 * 有了答案键（`control.checkpoint.correctOptionIds` / `expectedKeywords`），对错可以由代码判定，
 * 这才是可用于闭环控制的、独立于 LLM 自评的观测量。
 *
 * 边界（诚实标注，不假装独立）：
 * - 没有答案键 → 返回 `null`，调用方退回旧的模型派生判定，并在证据里标 `judgedBy='model-reference'`；
 * - 简答已停用字面要点匹配（2026-12-07）：本函数只返回 `keywordMatchDisabled=true` 的结构占位，
 *   真正裁决交给 `resolveCheckpointJudgement` 的 rubric 模型复核；复核缺席时退回 model-reference；
 * - 这仍是**弱独立**：题目与答案键都由 LLM 产出，独立的是"评判学习者"这一步。
 */
export function judgeCheckpointAnswer(
  checkpoint: Pick<TeachingCheckpoint, 'type' | 'options' | 'correctOptionIds' | 'expectedKeywords'>,
  submission: { selectedOptionIds?: string[]; answerText?: string },
): CheckpointCodeJudgement | null {
  // 防御性归一：即使调用方拿到的是未归一的存量/原始对象，也按实际形状判分。
  const normalized = normalizeCheckpointShape(checkpoint);
  if (normalized.type === 'single_choice' || normalized.type === 'multi_choice') {
    const key = normalizeIdSet(normalized.correctOptionIds);
    if (key.size === 0) return null;
    const chosen = normalizeIdSet(submission?.selectedOptionIds);
    const passed = chosen.size === key.size && Array.from(chosen).every((id) => key.has(id));
    // detail 用**原始写法**（便于事后人工复核），比对用归一化集合
    const original = (ids: unknown) => Array.from(new Set((Array.isArray(ids) ? ids : [])
      .filter((id): id is string => typeof id === 'string')
      .map((id) => id.trim())
      .filter(Boolean)));
    const keyText = original(normalized.correctOptionIds).join('/');
    const chosenText = original(submission?.selectedOptionIds).join('/') || '空';
    return {
      judgedBy: 'code',
      passed,
      detail: passed
        ? `选项集合与答案键一致（${keyText}）`
        : `选项集合不一致（正确 ${keyText}，作答 ${chosenText}）`,
    };
  }

  // 2026-12-07：简答**不再做字面要点匹配**——`expectedKeywords` 收窄为「考察焦点」提示，
  // 只喂给主模型 rubric 复核，不做「组内任一写法出现即通过」的包含判定。
  //
  // 为什么退掉字面匹配（真人测试两轮复盘的共同病根）：
  // ① 要点全泄漏（老师讲的答案就在 reply 里）时，照抄即可命中，判分等于白送；此前只能把题作废；
  // ② 要点覆盖了题干没问的延伸结论时，答全了所问也要判负（「缺少要点：只剩 a」）；
  // ③ 学生换了个说法（同义改写）时字面不命中，必须靠 model-rubric 才捞得回来——那不如直接让它裁。
  // 保留本函数作为**结构入口**：返回一条「未经词面判定」的占位裁决，让调用方照常进入
  // resolveCheckpointJudgement 的模型复核，而不是落成 null（null 会退化成 model-reference
  // 弱证据，不计独立证据，契约永远 met 不了）。
  return {
    judgedBy: 'code',
    passed: false,
    detail: '简答按语义复核判定（已停用字面要点匹配）',
    keywordMatchDisabled: true,
  };
}

/* ───────────── 简答分级判分（2026-11-08）───────────── */

const SHORT_ANSWER_RUBRIC_JUDGE_SYSTEM_PROMPT = [
  '你是检查点简答的语义与事实判分器。给一道简答题、本课口径（lessonContext，可能为空：本课材料/板书/已确认的判断焦点）、它的考察焦点（focus，可能为空）和学生的作答，判断学生作答是否**同时满足**：',
  '1. 准确回答了题干直接问的那个问题（不是只堆砌相关名词，也不跑题）；',
  '2. 没有明显事实错误、因果倒置、条件反转或核心机制否定。',
  '判定口径：',
  '- **本课口径优先**：lessonContext 给出时，先按本课教材/板书里已经教定并确认过的判断来判；即使它与通用教科书的常见表述不同，也以本课口径为准（学生学的就是这一套）。lessonContext 为空时，按题干与学科常识判。',
  '- lessonContext.acceptanceCriteria 是本课的验收判据清单：作**判分参照**用，用来确认学生是否答到本课要求的那一层，不要要求学生逐字复述判据里的措辞。',
  '- focus 只是提示「这道题在考什么」，**不是必须逐字命中的词表**：学生用自己的话、换种说法表达了同一个判断即算答对；',
  '- focus 为空或与题干含糊时，以题干本身问的那一件事为准；',
  '- 事实与反证一票否决：即使学生作答字面上提到了关键概念，只要给出了相反结论或错误前提（例如「边界条件写反也没有影响」「不需要终止条件」「因果颠倒」），必须判 passed=false，并在 reason 中点明错误结论；',
  '- 答全所问且无明显事实/逻辑错误 → passed=true；答错、跑题、空泛套话或只复述题目 → passed=false；',
  '- 判的是「题干直接问的那一件事」：学生把所问的因果/机制讲全了，只是没顺带说出延伸结论（还剩几个未知数、哪种设法更省事之类），按已覆盖处理，不因没讲延伸判负；',
  '- 你只做语义与事实判定，不评价文笔、不补充额外要求。',
  '只输出一个 JSON 对象：{"passed": true或false, "reason": "一句话依据（≤60字，点出覆盖/缺失或错误结论）"}',
].join('\n');

/**
 * 判分器的输出预算（2026-12-09 实测校准，别再按「一句话 JSON 用不了多少」估）。
 *
 * 判分要的正文确实只有几十字，但**思考预算和正文共用一个 max_tokens**：
 * - 换到 muse-ember-1.1 后实测：mt=400 时 completion_tokens 打满 400、其中 reasoning 398，
 *   正文为空（finish_reason=length）→ 网关判 TRUNCATED_EMPTY_OUTPUT，四次重试全空，
 *   该回合判分缺席、退化成 model-reference 弱证据；
 * - 同一请求 mt=800 时 reasoning 609 + 正文 79，判分正常。
 *
 * 这与早期离线实验里「300 token 被 reasoning 吃光」（后来把预算抬到 1200）是同一个坑；
 * 这里对齐。预算是上限不是开销：不思考的模型仍只花几十 token。
 */
const RUBRIC_JUDGE_MAX_TOKENS = 1200;

function defaultRubricJudgeCall(messages: ChatMessage[]): Promise<string> {
  // 业务代码直连 APIGateway 的第二个登记点（scripts/check-llm-call-boundary.ts ALLOWED_DIRECT_CALLERS）。
  // userId/traceId/sessionId 由 APIGateway.execute 从 getRequestContext() 继承，不丢追溯。
  return getAPIGateway().execute(
    { messages, temperature: 0, max_tokens: RUBRIC_JUDGE_MAX_TOKENS },
    { skillId: 'teaching-turn', agentId: 'skill:teaching-turn' },
    { requestPath: 'ai-teaching/checkpoint-answer-judge' },
  ).then((response) => response?.choices?.[0]?.message?.content || '');
}

/**
 * 简答 rubric 语义复核（temperature 0）。
 *
 * 2026-12-07 起这是简答的**唯一裁决通道**（字面匹配已停用，见 judgeCheckpointAnswer 的说明）：
 * `expectedKeywords` 的语义收窄为「考察焦点」，只作为提示喂给裁判，不再做逐字命中判定。
 * 因此 **没有要点也要判**——此前 `keywords.length === 0 → return null` 会让无键简答退回
 * model-reference 弱证据，契约永远 met 不了。
 * 返回 null 仅表示复核缺席（调用失败/输出非法/无作答）。
 */
export async function judgeShortAnswerByRubricModel(
  checkpoint: Pick<TeachingCheckpoint, 'question' | 'expectedKeywords'>,
  submission: { answerText?: string },
  codeJudgement: CheckpointCodeJudgement,
  judgeCall: (messages: ChatMessage[]) => Promise<string> = defaultRubricJudgeCall,
  context?: JudgeContext | null,
): Promise<CheckpointCodeJudgement | null> {
  const answerText = String(submission?.answerText || '').trim();
  if (!answerText) return null;
  // 焦点可为空：题干本身就是判据。只有「既没焦点也没题干」才无从判起。
  const focus = (checkpoint.expectedKeywords || []).map((raw) => String(raw ?? '')).filter(Boolean);
  const question = String(checkpoint.question ?? '').trim();
  if (focus.length === 0 && !question) return null;
  const material = String(context?.material ?? '').trim();
  const board = String(context?.board ?? '').trim();
  const lessonFocus = String(context?.lessonFocus ?? '').trim();
  const criteria = (Array.isArray(context?.criteria) ? context!.criteria : [])
    .map((item) => String(item ?? '').trim())
    .filter(Boolean)
    .slice(0, 8);
  const messages: ChatMessage[] = [
    { role: 'system', content: SHORT_ANSWER_RUBRIC_JUDGE_SYSTEM_PROMPT },
    {
      role: 'user',
      content: JSON.stringify({
        // 判定顺序：题干所问 → 本课口径（材料/板书）→ 学生作答。
        // 本课口径优先于通用常识：课堂上已经教定的判断，即使与教科书表述不同，也按本课口径判。
        lessonContext: (material || board || lessonFocus || criteria.length)
          ? {
              ...(lessonFocus ? { confirmedFocus: lessonFocus } : {}),
              ...(material ? { taskMaterial: material } : {}),
              ...(board ? { board: board } : {}),
              ...(criteria.length ? { acceptanceCriteria: criteria } : {}),
            }
          : null,
        question,
        focus,
        studentAnswer: answerText,
      }),
    },
  ];
  try {
    const raw = await judgeCall(messages);
    const jsonText = String(raw || '').trim()
      .replace(/^```(?:json)?/i, '')
      .replace(/```\s*$/, '')
      .trim();
    const start = jsonText.indexOf('{');
    const end = jsonText.lastIndexOf('}');
    if (start < 0 || end <= start) throw new Error('RUBRIC_JUDGE_OUTPUT_NOT_JSON');
    const parsed = JSON.parse(jsonText.slice(start, end + 1)) as { passed?: unknown; reason?: unknown };
    if (typeof parsed.passed !== 'boolean') throw new Error('RUBRIC_JUDGE_OUTPUT_INVALID');
    const reason = typeof parsed.reason === 'string' ? parsed.reason.slice(0, 120) : '';
    // 2026-12-08：detail 只放裁判自己写的那句缺口诊断，不再包「语义与事实复核未通过（…）」前缀。
    // 为什么：detail 会被原样塞进 controls.checkpointVerdict 给老师看（teaching-turn 的输入），
    // 老师读到系统腔前缀后有两种坏结局——① 把「要点词面未全命中」这类系统语汇复读进正文；
    // ② 把它当成给学生看的文案整句转述。裁判要说的只有一件事：学生差在哪半步。
    // 判定结果由 passed 承载，不必在 detail 里再声明一遍「通过/未通过」。
    const detail = reason || (parsed.passed ? '答到了题干所问' : '没答到题干所问');
    // 2026-12-09：补遥测（门控目录登记了 checkpoint-short-answer-decision，此前 0 个发射点，
    // 健康面永远 idle）。这条是简答的**唯一裁决通道**，它的失败率/延迟是最该被看见的一组数。
    recordGateTelemetry(gateVerdict({
      gate: 'checkpoint-short-answer-decision',
      action: parsed.passed ? 'pass' : 'drop',
      confidence: 1,
      reason: parsed.passed ? 'rubric-pass' : 'rubric-drop',
    }), { log: 'anomaly' });
    return {
      judgedBy: 'model-rubric',
      passed: parsed.passed,
      detail,
    };
  } catch (error) {
    recordDegradation({
      source: 'ai-teaching/checkpoint-answer-judge',
      faultCategory: /JSON|INVALID|OUTPUT/i.test(degradationCause(error)) ? 'PARSE_FAILED' : 'UNKNOWN',
      severity: 'P3_NOTICE',
      impactedDimensions: ['checkpoint-judgement'],
      mitigationApplied: 'no-verdict-this-turn',
      rootCauseMessage: degradationCause(error),
    });
    return null;
  }
}

/**
 * 决策模型简答复核（异构裁判）：使用 SystemOne 决策模型同时判断语义覆盖与事实反证。
 * 返回 null = 决策模型未启用/未配置/调用异常，由调用方自动回退到聊天模型 rubric 复核。
 */
export async function judgeShortAnswerByDecisionModel(
  checkpoint: Pick<TeachingCheckpoint, 'question' | 'expectedKeywords'>,
  submission: { answerText?: string },
  codeJudgement: CheckpointCodeJudgement,
  decideImpl: (
    request: DecisionRequest,
    options?: DecisionCallOptions,
  ) => Promise<Pick<DecisionResponse, 'answers' | 'model' | 'provider'>> = decide,
): Promise<CheckpointCodeJudgement | null> {
  const answerText = String(submission?.answerText || '').trim();
  if (!answerText) return null;
  const keywords = (checkpoint.expectedKeywords || []).map((raw) => String(raw ?? '')).filter(Boolean);
  if (keywords.length === 0) return null;
  try {
    const res = await decideImpl({
      state: {
        题目: String(checkpoint.question ?? ''),
        评分要点: keywords,
        学生作答: answerText,
      },
      questions: {
        verdict: {
          type: 'choice',
          question: '综合语义覆盖与事实正确性，这道简答题的学生作答应该如何判定？',
          instructions: '只有当学生作答在语义上覆盖题干所问的全部评分要点且不存在明显事实错误、因果倒置或否定必要条件时，才选 pass；若包含错误前提或相反结论（即使提到了关键词），选 factual_error；若只是遗漏题干所问的必要要点，选 missing_points。学生答全了所问、只是没顺带说出延伸结论（还剩几个未知数、哪种设法更省事之类），按 pass 处理。',
          criteria: {
            pass: '语义覆盖题干所问的要点，且无明显事实错误或因果倒置',
            factual_error: '包含明显事实错误、因果颠倒、条件反转或否定核心机制（即使命中关键词）',
            missing_points: '没有明显事实错误，但缺少题干所问的必要评分要点，或过于空泛',
          },
        },
      },
    });
    const ans = res?.answers?.verdict;
    const choice = ans?.choice;
    if (choice !== 'pass' && choice !== 'factual_error' && choice !== 'missing_points') {
      throw new Error(`DECISION_JUDGE_INVALID_CHOICE:${String(choice ?? '')}`);
    }
    const prob = ans?.probabilities?.[choice];
    const pct = typeof prob === 'number' && Number.isFinite(prob) ? `（p=${(prob * 100).toFixed(1)}%）` : '';
    const modelTag = res.model || res.provider || 'decision';
    if (choice === 'pass') {
      return {
        judgedBy: 'model-rubric',
        passed: true,
        detail: `决策模型（${modelTag}）语义与事实复核通过${pct}`,
      };
    }
    if (choice === 'factual_error') {
      return {
        judgedBy: 'model-rubric',
        passed: false,
        detail: codeJudgement.passed
          ? `要点词面虽命中，但决策模型（${modelTag}）事实复核未通过：存在事实错误或结论反转${pct}`
          : `决策模型（${modelTag}）复核未通过：存在事实错误或结论反转${pct}`,
      };
    }
    return {
      judgedBy: 'model-rubric',
      passed: false,
      detail: `决策模型（${modelTag}）语义复核未通过：缺少关键要点${pct}`,
    };
  } catch (error) {
    recordDegradation({
      source: 'ai-teaching/checkpoint-decision-judge',
      faultCategory: 'UNKNOWN',
      severity: 'P3_NOTICE',
      impactedDimensions: ['checkpoint-judgement'],
      mitigationApplied: 'fallback-to-rubric-model',
      rootCauseMessage: degradationCause(error),
    });
    return null;
  }
}

/**
 * 分级判分入口（2026-11-08；2026-12-03 补齐简答事实反证复核；2026-12-07 撤出决策模型）：
 * - 选择题：correctOption 确定性比对（不变，仍是独立传感器）；
 * - 简答：统一走**主对话模型单任务调用**（`judgeShortAnswerByRubricModel`，temperature 0，
 *   喂「本课材料/板书 + 题干 + 考察焦点 + 学生作答」，没有 teaching-turn 的多任务注意力稀释）：
 *   - 简答字面要点匹配已停用（2026-12-07）：code 裁决只是 `keywordMatchDisabled` 占位，
 *     模型复核成功即采用 model-rubric；复核缺席则退回 model-reference（不拿占位 passed=false 当答错）。
 *
 * 2026-12-07 撤出决策模型的原因（真人测试定案）：27B 级决策模型适合轻量路由/分档/意图分流，
 * 不适合扛学科事实与逻辑推理的终局判分。实测它把「答全了因果、只是没顺带说延伸结论」判成
 * missing_points（p=68.6%），与老师当场给的肯定直接打架；而且它本来是可选的基建（未配置时
 * 自动回退），把它放在核心判分链上会让判分口径随环境漂移。撤出后判分链不再依赖 DECISION_* 配置。
 *
 * 需要异构事实复核时仍保留 `judgeShortAnswerByDecisionModel` 导出（评测脚本/实验可直接调），
 * 只是不再作为生产判分入口。
 */
export async function resolveCheckpointJudgement(
  checkpoint: Pick<TeachingCheckpoint, 'type' | 'question' | 'options' | 'correctOptionIds' | 'expectedKeywords'>,
  submission: { selectedOptionIds?: string[]; answerText?: string },
  base: CheckpointCodeJudgement | null,
  judgeCall?: (messages: ChatMessage[]) => Promise<string>,
  /** 本课材料/板书口径（可选）：让裁判带着课堂上下文判，不盲判 */
  judgeContext?: JudgeContext | null,
): Promise<CheckpointCodeJudgement | null> {
  if (!base || base.judgedBy !== 'code') return base;
  if (checkpoint.type !== 'short_answer') return base;
  const modelVerdict = await judgeShortAnswerByRubricModel(checkpoint, submission, base, judgeCall, judgeContext);
  // 字面匹配已停用（2026-12-07）：base 只是结构占位，passed 不代表判定。裁决权完全交给模型复核。
  if (base.keywordMatchDisabled === true) {
    if (modelVerdict) return modelVerdict;
    // 复核缺席（超时/输出非法/无作答）时不能拿占位的 passed=false 当答错——那会让一条
    // 从未被判定过的作答变成负证据。标成 model-reference（弱证据、不计独立证据、不拦收束），
    // 与「无答案键」同一条退化路径，诚实反映「这次没判成」。
    return {
      judgedBy: 'model-reference',
      passed: false,
      detail: '语义复核缺席，本次作答未判定',
      reviewedByModel: false,
    };
  }
  if (base.passed === true) {
    if (modelVerdict && modelVerdict.passed === false) return modelVerdict;
    // 复核通过 → 原裁决经模型确认；复核缺席 → 词面全命中的正裁决同样未经语义复核（反证、因果倒置
    // 靠复核兜），如实标注，交给回复硬门决定要不要信（isCheckpointVerdictTrustedForReplyGate）。
    return modelVerdict ? base : { ...base, reviewedByModel: false };
  }
  // 复核缺席（失败/输出非法/无作答）→ 保守保留 code 负裁决（与升级前行为一致），不退回 model-reference；
  // 但标注「未经语义复核」——词面未命中也可能是学生换了个说法，老师回复不该被它改写。
  return modelVerdict ?? { ...base, reviewedByModel: false };
}

/**
 * 从会话状态取出判分用的课堂上下文（2026-12-08）。
 *
 * 为什么要有：裁判只拿题干+作答等于**盲判**。简答题常以本课既定口径为前提（「按刚锁的那套判断」
 * 「对着板上两栏说」），盲判只能退回通用教材口径，于是同一道题老师认为对、裁判判错。
 *
 * 上下文构成（均做了长度上限）：
 * - `board`：describeBoardForTeacher 的产物（学员可见板书），复用老师看到的同一份描述；
 * - `material`：本课材料（taskMaterial / taskDescription / acceptanceCriteria / 教学指引，来自会话上下文）；
 * - `lessonFocus`：契约里的核心 KC 名（本课到底在教哪几点）；
 * - `criteria`：truthCard 验收判据（来自 taskIntent.kcCriteria），**只给裁判、不给学员**。
 * 不取系统指标、答案键、其它学员数据。
 */
export function buildJudgeContext(teachingState: Record<string, unknown> | null | undefined): JudgeContext | null {
  if (!teachingState || typeof teachingState !== 'object') return null;
  const artifacts = parseSessionArtifacts(teachingState) as Record<string, unknown>;
  const ctx: JudgeContext = {};
  try {
    const board = artifacts.board as Parameters<typeof describeBoardForTeacher>[0] | undefined;
    if (board?.figure) {
      const described = describeBoardForTeacher(board);
      // 「暂无板书」那句是给老师的指令，不是口径，别喂给裁判
      if (described && !described.includes('本任务暂无板书')) ctx.board = described;
    }
  } catch {
    // 板面描述失败不影响判分：少一份上下文也比整轮判不了强
  }
  const background = artifacts.pathBackgroundContext as Record<string, unknown> | undefined;
  // 材料来源按优先级：会话级 taskMaterial > 任务描述/验收标准 > 教学指引。
  // 2026-12-08 实测：pathBackgroundContext 里没有 taskMaterial 字段，真正的材料在
  // taskIntent.taskDescription / acceptanceCriteria 里；只认 taskMaterial 会永远取到空。
  // 2026-12-23：验收判据（truthCard.criteria）已从学员可见的 acceptanceCriteria 移出，
  // 改由 taskIntent.kcCriteria 下发；它只到裁判，不到学员。
  const intent = background?.taskIntent as {
    taskMaterial?: unknown;
    taskDescription?: unknown;
    acceptanceCriteria?: unknown;
    kcCriteria?: unknown;
  } | undefined;
  const teachingGuidance = background?.teachingGuidance as { taskMaterial?: unknown } | undefined;
  const materialParts = [
    teachingState.taskMaterial,
    intent?.taskMaterial,
    intent?.taskDescription,
    intent?.acceptanceCriteria,
    teachingGuidance?.taskMaterial,
  ]
    .map((part) => (typeof part === 'string' ? part.trim() : ''))
    .filter(Boolean);
  if (materialParts.length > 0) {
    ctx.material = materialParts.join('\n').slice(0, 4000);
  }
  const rawCriteria = Array.isArray(intent?.kcCriteria) ? intent!.kcCriteria : [];
  const criteria = rawCriteria
    .map((item) => {
      const record = item && typeof item === 'object' ? item as Record<string, unknown> : {};
      return String(record.text ?? item ?? '').trim();
    })
    .filter(Boolean)
    .slice(0, 8);
  if (criteria.length > 0) ctx.criteria = criteria;
  const contract = artifacts.lessonContract as { coreKcs?: Array<{ name?: string }> } | undefined;
  const coreNames = (Array.isArray(contract?.coreKcs) ? contract!.coreKcs : [])
    .map((kc) => String(kc?.name ?? '').trim())
    .filter(Boolean);
  if (coreNames.length > 0) ctx.lessonFocus = coreNames.slice(0, 4).join('、').slice(0, 400);
  return ctx.board || ctx.material || ctx.lessonFocus || ctx.criteria ? ctx : null;
}
