/* eslint-disable @typescript-eslint/no-explicit-any -- 实验适配器：上游返回体形状动态 */
/**
 * 决策适配器（2026-12-04 spike，仅用于实验，不参与生产路由）。
 *
 * 背景：本机没有配置 StartLux SystemOne 端点（isDecisionConfigured() = false），
 * 但 `teaching-precheck` 走的是 `{state, questions} -> {answers}` 契约。
 * 这个本地 HTTP 服务把该契约转成一次普通 chat completion，用平台现有 AI_API_URL 作答，
 * 便于在隔离库上测「决策模型会不会把答错顺序误判成改结构」。
 *
 * 用法：
 *   AI_API_URL=... AI_API_KEY=... AI_MODEL=... node -r ts-node/register src/scripts/decision-adapter-1204.ts
 *   然后给被测进程设置：
 *     DECISION_PROVIDER=custom
 *     DECISION_CUSTOM_URL=http://127.0.0.1:3210/decide
 *     DECISION_CUSTOM_MODEL=<AI_MODEL>
 */
import 'dotenv/config';
import http from 'http';

const PORT = Number(process.env.DECISION_ADAPTER_PORT || 3210);
/** 请求计数：spike 用它证明「假设态期间不再调用判定」。 */
let requestCount = 0;

interface Question {
  type?: string;
  question?: string;
  instructions?: string;
  criteria?: Record<string, string>;
}

function endpoint(): string {
  const base = String(process.env.AI_API_URL || '').trim().replace(/\/+$/, '');
  return `${base}/v1/chat/completions`;
}

function clamp01(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

function stripFence(text: string): string {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  return (fenced ? fenced[1] : text).trim();
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  const raw = stripFence(text);
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null;
  } catch {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try {
      const parsed = JSON.parse(raw.slice(start, end + 1));
      return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null;
    } catch {
      return null;
    }
  }
}

async function askModel(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const state = body.state ?? {};
  const questions = (body.questions ?? {}) as Record<string, Question>;
  const shape: Record<string, string> = {};
  for (const [id, question] of Object.entries(questions)) {
    if (question?.type === 'choice') {
      const labels = Object.keys(question.criteria || {});
      shape[id] = `{"choice":"${labels[0] || 'other'}","probabilities":{${labels.map((label) => `"${label}":0.0`).join(',')}}}`;
    } else {
      shape[id] = `{"noul":0.0}`;
    }
  }

  const system = '你是课堂语义判定器。只输出一个 JSON 对象，不要解释，不要 Markdown。';
  const user = [
    '课堂状态：',
    JSON.stringify(state, null, 2),
    '',
    '判定题：',
    JSON.stringify(questions, null, 2),
    '',
    '输出格式（answers 下每个题一个对象；noul 给 0~1 概率，choice 给一个标签与各标签概率）：',
    JSON.stringify({ answers: shape }, null, 2),
  ].join('\n');

  const response = await fetch(endpoint(), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${String(process.env.AI_API_KEY || '')}`,
    },
    body: JSON.stringify({
      model: String(process.env.AI_MODEL || ''),
      temperature: 0,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      response_format: { type: 'json_object' },
    }),
  });
  if (!response.ok) {
    throw new Error(`upstream ${response.status}: ${(await response.text()).slice(0, 200)}`);
  }
  const payload: any = await response.json();
  const content = String(payload?.choices?.[0]?.message?.content || '');
  const parsed = parseJsonObject(content);
  if (!parsed) throw new Error(`unparsable content: ${content.slice(0, 200)}`);
  return parsed;
}

function normalizeAnswers(
  raw: Record<string, unknown>,
  questions: Record<string, Question>,
): Record<string, unknown> {
  const source = (raw.answers && typeof raw.answers === 'object')
    ? raw.answers as Record<string, unknown>
    : raw;
  const answers: Record<string, unknown> = {};
  for (const [id, question] of Object.entries(questions)) {
    const rawValue = source[id];
    let value: Record<string, unknown> | undefined;
    if (typeof rawValue === 'number') {
      value = { noul: rawValue };
    } else if (typeof rawValue === 'string') {
      value = parseJsonObject(rawValue) || undefined;
    } else if (rawValue && typeof rawValue === 'object') {
      value = rawValue as Record<string, unknown>;
    }
    if (!value) continue;
    if (question.type === 'choice') {
      const labels = Object.keys(question.criteria || {});
      const choice = String(value.choice || '').trim();
      const chosen = labels.includes(choice) ? choice : (labels[0] || 'other');
      const confidence = clamp01((value.probabilities as Record<string, unknown> | undefined)?.[chosen] ?? 0.8) || 0.8;
      const rest = labels.length > 1 ? (1 - confidence) / (labels.length - 1) : 0;
      const probabilities: Record<string, number> = {};
      for (const label of labels) probabilities[label] = label === chosen ? confidence : rest;
      answers[id] = { choice: chosen, probabilities };
    } else {
      answers[id] = { noul: clamp01(value.noul) };
    }
  }
  return answers;
}

const server = http.createServer((req, res) => {
  if (req.method !== 'POST') {
    res.writeHead(405).end();
    return;
  }
  requestCount += 1;
  const requestId = requestCount;
  let raw = '';
  req.on('data', (chunk) => { raw += chunk; });
  req.on('end', async () => {
    try {
      const body = JSON.parse(raw || '{}');
      const questions = (body.questions ?? {}) as Record<string, Question>;
      const parsed = await askModel(body);
      const answers = normalizeAnswers(parsed, questions);
      console.log(`[decision-adapter] #${requestId} answered questions=${Object.keys(answers).length}`);
      if (!Object.keys(answers).length) {
        console.warn('[decision-adapter] empty answers; raw=', JSON.stringify(parsed).slice(0, 500));
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ answers }));
    } catch (error: any) {
      console.warn(`[decision-adapter] #${requestId} failed:`, String(error?.message || error).slice(0, 300));
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: String(error?.message || error) }));
    }
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[decision-adapter] listening on http://127.0.0.1:${PORT}/decide -> ${endpoint()}`);
});
