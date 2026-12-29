/**
 * Chat-Structured Judge Provider：
 * 把一次 SystemOne 形状的判定请求（state + 带类型的 questions）翻译成
 * 「单次对话模型调用 + JSON 输出约束」，让统一判定层可以直接复用平台已配置的对话模型
 * （会话模型 / flash / mini 等），不再要求额外部署 StartLux / SystemOne 端点。
 *
 * 约束：
 * - temperature=0；
 * - 只输出一个 JSON 对象 `{"answers": {"<id>": {...}}}`，解析容忍 markdown 代码围栏；
 * - 不发送 response_format 字段（部分 OpenAI 兼容网关不支持，靠提示词 + 解析兜底）；
 * - 业务代码直连 APIGateway，已在 scripts/check-llm-call-boundary.ts 的
 *   ALLOWED_DIRECT_CALLERS 登记（瞬态判定，不为它新增 skill/agent prompt manifest）。
 */

import { getAPIGateway } from '../../../gateway/api-gateway';
import type { ChatMessage } from '../../../gateway/api-gateway/types';
import apiConfigService from '../../platform/api-config.service';
import { DecisionError } from '../types';
import type { DecisionAnswer, DecisionCallOptions, DecisionQuestion, DecisionRequest } from '../types';
import type { JudgeResponseLike } from '../judge.types';

const DEFAULT_MAX_TOKENS = 1200;

function describeCriteria(question: DecisionQuestion): string {
  const criteria = question.criteria;
  if (!criteria) return '';
  if (Array.isArray(criteria)) {
    return `可选值（按顺序为 0..${Math.max(0, criteria.length - 1)}）：\n${criteria.map((item, i) => `- ${i}: ${String(item)}`).join('\n')}`;
  }
  return `可选键（choice 必须选其中一个）：\n${Object.entries(criteria)
    .map(([key, value]) => `- ${key}: ${typeof value === 'string' ? value : String((value as { description?: unknown })?.description ?? '')}`)
    .join('\n')}`;
}

function stateText(state: DecisionRequest['state']): string {
  if (typeof state === 'string') return state;
  try {
    return JSON.stringify(state);
  } catch {
    return String(state);
  }
}

/** 构造 chat 判定消息（导出供单测断言提示词形状）。 */
export function buildChatJudgeMessages(request: DecisionRequest): ChatMessage[] {
  const questionEntries = Object.entries(request.questions ?? {});
  const guide = questionEntries.map(([id, question]) => {
    const typeLine = question.type === 'choice'
      ? '输出 choice（字符串，必须是 criteria 中的键）与 probabilities（各键 0~1 概率，和为 1）'
      : question.type === 'noul'
        ? '输出 noul（0~1 之间的概率）'
        : '输出 score（数字，对应 criteria 有序档位）';
    return [
      `### 问题 id: ${id}（type=${question.type}）`,
      question.question ? `问题：${question.question}` : '',
      question.instructions ? `判定口径：${question.instructions}` : '',
      describeCriteria(question),
      `输出要求：${typeLine}`,
    ].filter(Boolean).join('\n');
  }).join('\n\n');

  const system = [
    '你是结构化判定器。只根据给定材料与判定口径作答，不生成解释性正文。',
    '严格只输出一个 JSON 对象，格式为：',
    '{"answers":{"<问题id>":{"type":"choice|noul|score","choice":"<键>","noul":0.0,"score":0,"confidence":0.0,"probabilities":{"<键>":0.0}}}}',
    '每个问题都必须有对应 answers 项；choice 的 choice 必须是给定 criteria 里的键；noul 必须是 0~1 的数字；',
    'probabilities 可选但 choice 强烈建议给出；不要输出 markdown 围栏或任何额外文字。',
  ].join('\n');

  const user = [
    '## 待判定材料',
    stateText(request.state),
    '## 判定问题',
    guide,
  ].join('\n\n');

  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

function readNumber(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function normalizeAnswer(raw: unknown, type: DecisionQuestion['type']): DecisionAnswer | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    return type === 'noul' ? { type, noul: raw } : { type, score: raw };
  }
  if (typeof raw === 'string') {
    if (type === 'choice') return { type, choice: raw };
    const n = readNumber(raw);
    return n === undefined ? null : normalizeAnswer(n, type);
  }
  if (typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const answerType = typeof obj.type === 'string' ? obj.type : type;
  if (answerType === 'choice') {
    const choice = typeof obj.choice === 'string'
      ? obj.choice
      : Array.isArray(obj.choices) && typeof obj.choices[0] === 'string'
        ? obj.choices[0]
        : undefined;
    const probabilitiesRaw = obj.probabilities;
    const probabilities = probabilitiesRaw && typeof probabilitiesRaw === 'object'
      ? Object.fromEntries(
          Object.entries(probabilitiesRaw as Record<string, unknown>)
            .map(([key, value]) => [key, readNumber(value)])
            .filter((entry): entry is [string, number] => entry[1] !== undefined)
        )
      : undefined;
    let resolvedChoice = choice;
    if (!resolvedChoice && probabilities) {
      const best = Object.entries(probabilities).sort((a, b) => b[1] - a[1])[0];
      if (best) resolvedChoice = best[0];
    }
    if (!resolvedChoice) return null;
    const confidence = readNumber(obj.confidence);
    return {
      type: 'choice',
      choice: resolvedChoice,
      ...(probabilities && Object.keys(probabilities).length ? { probabilities } : {}),
      ...(confidence !== undefined ? { confidence } : {}),
    };
  }
  if (answerType === 'noul') {
    const noul = readNumber(obj.noul ?? obj.probability ?? obj.value);
    return noul === undefined ? null : { type: 'noul', noul };
  }
  if (answerType === 'score') {
    const score = readNumber(obj.score ?? obj.value);
    const confidence = readNumber(obj.confidence);
    return score === undefined
      ? null
      : { type: 'score', score, ...(confidence !== undefined ? { confidence } : {}) };
  }
  return null;
}

/** 从模型返回文本解析 answers；无答案/非法 JSON 时抛 DecisionError。 */
export function parseChatJudgeOutput(
  rawText: string,
  request: DecisionRequest
): Record<string, DecisionAnswer> {
  const text = String(rawText || '').trim();
  if (!text) throw new DecisionError('DECISION_ALL_PROVIDERS_FAILED', 'chat 判定返回空内容');
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = (fenced ? fenced[1] : text).trim();
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) {
    throw new DecisionError('DECISION_ALL_PROVIDERS_FAILED', 'chat 判定输出不是 JSON 对象');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.slice(start, end + 1));
  } catch (error) {
    throw new DecisionError('DECISION_ALL_PROVIDERS_FAILED', 'chat 判定输出 JSON 解析失败', error);
  }
  const obj = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {};
  const rawAnswers = obj.answers && typeof obj.answers === 'object'
    ? obj.answers as Record<string, unknown>
    : obj;
  const answers: Record<string, DecisionAnswer> = {};
  for (const [id, question] of Object.entries(request.questions ?? {})) {
    const normalized = normalizeAnswer(rawAnswers[id], question.type);
    if (normalized) answers[id] = normalized;
  }
  if (Object.keys(answers).length === 0) {
    throw new DecisionError('DECISION_ALL_PROVIDERS_FAILED', 'chat 判定输出未包含任何可解析答案');
  }
  return answers;
}

/** 同步配置探针：只认 env 兜底（供热路径/同步启用判断使用，不读库）。 */
export function isChatJudgeConfiguredSync(): boolean {
  if (process.env.JUDGE_CHAT_DISABLED === '1') return false;
  const apiUrl = String(process.env.AI_API_URL || '').trim();
  const model = String(process.env.AI_MODEL || '').trim();
  return Boolean(apiUrl && model);
}

/** 运行时配置探针：平台 DB 配置或 env 兜底任一可用即可。 */
export async function isChatJudgeConfigured(): Promise<boolean> {
  if (process.env.JUDGE_CHAT_DISABLED === '1') return false;
  try {
    const config = await apiConfigService.getConfig();
    const apiUrl = String(config.apiUrl || '').trim();
    const model = String(config.defaultModel || '').trim()
      || (Array.isArray(config.availableModels) ? String(config.availableModels[0] || '').trim() : '');
    return Boolean(apiUrl && model);
  } catch {
    return isChatJudgeConfiguredSync();
  }
}

export async function decideByChatModel(
  request: DecisionRequest,
  options: DecisionCallOptions = {}
): Promise<JudgeResponseLike> {
  if (process.env.JUDGE_CHAT_DISABLED === '1') {
    throw new DecisionError('DECISION_DISABLED', 'chat 判定通道已停用（JUDGE_CHAT_DISABLED=1）');
  }
  const messages = buildChatJudgeMessages(request);
  const overrideModel = String(process.env.JUDGE_CHAT_MODEL || '').trim();
  const maxTokensRaw = Number(process.env.JUDGE_CHAT_MAX_TOKENS);
  const maxTokens = Number.isFinite(maxTokensRaw) && maxTokensRaw > 0 ? Math.floor(maxTokensRaw) : DEFAULT_MAX_TOKENS;
  let response;
  try {
    response = await getAPIGateway().execute(
      {
        messages,
        temperature: 0,
        max_tokens: maxTokens,
        ...(overrideModel ? { model: overrideModel } : {}),
      },
      { skillId: 'decision-gate', agentId: 'skill:decision-gate' },
      {
        requestPath: 'services/decision/chat-structured-judge',
        routeScope: 'platform',
        abortSignal: options.signal,
      }
    );
  } catch (error) {
    throw new DecisionError(
      /timeout|timed out|超时|abort/i.test(error instanceof Error ? error.message : String(error))
        ? 'DECISION_ALL_PROVIDERS_FAILED'
        : 'DECISION_ALL_PROVIDERS_FAILED',
      `chat 判定调用失败：${error instanceof Error ? error.message : String(error)}`,
      error
    );
  }
  const content = response?.choices?.[0]?.message?.content || '';
  const answers = parseChatJudgeOutput(content, request);
  const routeModel = response?.model
    || response?._gatewayMetadata?.resolvedModel
    || overrideModel
    || '';
  return {
    answers,
    model: routeModel,
    provider: 'chat',
  };
}
