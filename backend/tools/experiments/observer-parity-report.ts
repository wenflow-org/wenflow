/* eslint-disable no-console -- 一次性离线对账 CLI：面向人读的输出，不需要 logger */
/* eslint-disable @typescript-eslint/no-explicit-any -- sqlite 行与历史 JSON 载荷形状动态（对齐 eval-decision.ts --eval=wholeflow 先例） */
/* eslint-disable @typescript-eslint/no-require-imports -- node:sqlite 目前只有 CommonJS require 形态的类型入口 */
/**
 * teaching-observer 影子对账（2026-11-30）。
 *
 * 问的问题：observer（只看对话、回合提交后异步跑）给出的观测信号，与 speaker
 * （teaching-turn 在同一回合顺带产出）的值有多一致？一致率是 Phase 1b
 * （切读侧、删 speaker 侧规格）的放行门槛：自评信号精确一致 ≥90%。
 *
 * 银标 = 生产 LLM 当时写进 teaching_session_messages.analysis 的值（银标，非人工标注，
 * 与 eval-decision.ts --eval=wholeflow 同口径）。输入只读 prisma/dev.db，不改任何库表；
 * 每个抽样回合调用一次真实模型（走 skill:teaching-observer 的 ACTIVE prompt）。
 *
 * 抽样：按会话顺序回放，每个 assistant 回合取其紧邻的前一条 user 消息为本轮学生原话；
 * 跳过判据与线上 observer 同一套（resolveObservationSkip）。分层：speaker 给了自评信号的
 * 回合 / 没给的回合各抽 --limit 条（--seed 可复现）。开场消息（前面没有 user 消息）天然不入样。
 *
 * 已知局限：本地库里没有任何 rsmAttempts（没上过有效失败模式的课），解法台账的召回
 * 无法用历史数据对账——本脚本如实报样本数，而不是给一个好看的数。
 *
 * 用法（cwd=backend）：
 *   npx ts-node --transpile-only tools/experiments/observer-parity-report.ts --limit=60
 *   npx ts-node --transpile-only tools/experiments/observer-parity-report.ts --dry-run --limit=20
 *   npx ts-node --transpile-only tools/experiments/observer-parity-report.ts --model=agnes-3.0-flash
 *   npx ts-node --transpile-only tools/experiments/observer-parity-report.ts --prompt-override-file=<替换后的 system prompt>   # 措辞实验
 *   输出：doc/local/observer-parity/parity-<时间戳>.json（逐回合明细 + 汇总）
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { runWithContext } from '../../src/gateway/api-gateway/context';
import { observeTurn, type TurnObservation, type TurnObservationInput } from '../../src/skills/teaching-observer';
import { resolveObservationSkip, type ObservationSkipReason } from '../../src/services/ai-teaching/teaching-observer.service';

const { DatabaseSync } = require('node:sqlite') as { DatabaseSync: any };

const DB_PATH = path.resolve(__dirname, '..', '..', 'prisma', 'dev.db');
const OUT_ROOT = path.resolve(__dirname, '..', '..', '..', 'doc', 'local', 'observer-parity');
const SIGNALS = ['high', 'medium', 'low'] as const;
type Signal = typeof SIGNALS[number];

interface Args { limit: number; seed: number; model: string; out: string; dryRun: boolean; session: string; promptOverrideFile: string }
const arg = (name: string, fallback: string): string => {
  const hit = process.argv.find((item) => item.startsWith(`--${name}=`));
  return hit === undefined ? fallback : hit.slice(name.length + 3);
};
const args: Args = {
  limit: Math.max(1, Number(arg('limit', '60')) || 60),
  seed: Number(arg('seed', '20261130')) || 20261130,
  model: arg('model', ''),
  out: arg('out', ''),
  dryRun: process.argv.includes('--dry-run'),
  session: arg('session', ''),
  promptOverrideFile: arg('prompt-override-file', ''),
};
// 措辞实验：用一份替换后的 system prompt 跑同一批样本（不动仓库里的 core/md）
const PROMPT_OVERRIDE = args.promptOverrideFile
  ? fs.readFileSync(path.resolve(args.promptOverrideFile), 'utf8')
  : '';

interface StoredMessage {
  role?: string;
  content?: string;
  checkpoint?: boolean;
  analysis?: Record<string, any>;
}

interface TurnCandidate {
  sessionId: string;
  messageId: number;
  learnerMessage: string;
  teacherReply: string;
  priorMessages: StoredMessage[];
  taskMode: 'normal' | 'productiveFailure';
  speakerSignal: Signal | null;
  speakerAttempts: number;
}

function speakerSignalOf(analysis: Record<string, any> | undefined): Signal | null {
  const value = analysis?.selfAssessmentSignal;
  return (SIGNALS as readonly string[]).includes(value) ? value as Signal : null;
}

/** 读全库消息，按会话切成 (学生消息 → 老师回复) 的回合候选 */
function loadTurnCandidates(): { candidates: TurnCandidate[]; skipCounts: Record<ObservationSkipReason, number> } {
  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  const rows: Array<{ id: number; sessionId: string; payload: string }> = db
    .prepare('SELECT id, sessionId, payload FROM teaching_session_messages ORDER BY sessionId, id').all();
  db.close();

  const candidates: TurnCandidate[] = [];
  const skipCounts = {} as Record<ObservationSkipReason, number>;
  let currentSession = '';
  let history: Array<StoredMessage & { id: number }> = [];

  const flushTurn = (assistant: StoredMessage & { id: number }) => {
    const learner = history[history.length - 1];
    if (!learner || learner.role !== 'user') return;
    const priorMessages = history.slice(0, -1).map(({ role: r, content: c }) => ({ role: r, content: c }));
    const speakerAttempts = Array.isArray(assistant.analysis?.rsmAttempts) ? assistant.analysis.rsmAttempts.length : 0;
    const candidate: TurnCandidate = {
      sessionId: currentSession,
      messageId: assistant.id,
      learnerMessage: learner.content ?? '',
      teacherReply: assistant.content ?? '',
      priorMessages,
      // 历史里没存任务模式；speaker 记了解法尝试就说明当时是 PF 课
      taskMode: speakerAttempts > 0 ? 'productiveFailure' : 'normal',
      speakerSignal: speakerSignalOf(assistant.analysis),
      speakerAttempts,
    };
    const skip = resolveObservationSkip({
      sessionId: candidate.sessionId,
      revision: assistant.id,
      learnerMessage: candidate.learnerMessage,
      teacherReply: candidate.teacherReply,
      priorMessages: candidate.priorMessages,
      taskMode: candidate.taskMode,
      isCheckpointSubmit: learner.checkpoint === true,
    }, 'shadow', { failureCount: 0, inFlight: false });
    if (skip) {
      skipCounts[skip] = (skipCounts[skip] ?? 0) + 1;
      return;
    }
    candidates.push(candidate);
  };

  for (const row of rows) {
    if (row.sessionId !== currentSession) {
      currentSession = row.sessionId;
      history = [];
    }
    let payload: StoredMessage;
    try {
      payload = JSON.parse(row.payload);
    } catch {
      continue;
    }
    if (payload.role === 'assistant') flushTurn({ ...payload, id: row.id });
    history.push({ ...payload, id: row.id });
  }
  return { candidates, skipCounts };
}

/** 可复现抽样（mulberry32）：每层内先洗牌再截断 */
function shuffle<T>(items: T[], seed: number): T[] {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const pick = Math.floor(next() * (index + 1));
    [copy[index], copy[pick]] = [copy[pick], copy[index]];
  }
  return copy;
}

function toInput(turn: TurnCandidate): TurnObservationInput {
  return {
    learnerMessage: turn.learnerMessage,
    teacherReply: turn.teacherReply,
    transcript: turn.priorMessages.flatMap((message) => (
      message.role === 'assistant' || message.role === 'user'
        ? [{ role: message.role as 'teacher' | 'learner', content: message.content ?? '' }]
        : []
    )),
    taskMode: turn.taskMode,
  };
}

interface TurnResult {
  sessionId: string;
  messageId: number;
  taskMode: string;
  learnerExcerpt: string;
  speakerSignal: Signal | null;
  observerSignal: Signal | null;
  speakerAttempts: number;
  observerAttempts: number;
  observerAttemptsRaw?: TurnObservation['rsmAttempts'];
  ms: number;
  error?: string;
}

async function main(): Promise<void> {
  const started = Date.now();
  const { candidates, skipCounts } = loadTurnCandidates();
  if (args.session) {
    const before = candidates.length;
    for (let index = candidates.length - 1; index >= 0; index -= 1) {
      if (candidates[index].sessionId !== args.session) candidates.splice(index, 1);
    }
    console.log(`[parity] 只看会话 ${args.session}：候选 ${before} → ${candidates.length}`);
  }
  const speakerPositive = candidates.filter((turn) => turn.speakerSignal !== null);
  const speakerNegative = candidates.filter((turn) => turn.speakerSignal === null);
  const attemptPositive = candidates.filter((turn) => turn.speakerAttempts > 0);
  const sample = [
    ...shuffle(speakerPositive, args.seed).slice(0, args.limit),
    ...shuffle(speakerNegative, args.seed + 1).slice(0, args.limit),
  ];

  console.log(`[parity] 候选回合 ${candidates.length}（speaker 给了自评 ${speakerPositive.length} / 没给 ${speakerNegative.length}；记了解法尝试 ${attemptPositive.length}）`);
  console.log(`[parity] 跳过判据命中：${JSON.stringify(skipCounts)}`);
  console.log(`[parity] 抽样 ${sample.length}（每层上限 ${args.limit}，seed=${args.seed}）${args.model ? `，模型覆盖 ${args.model}` : '，模型走默认路由'}`);

  if (args.dryRun) {
    for (const turn of sample.slice(0, 20)) {
      console.log(`- [${turn.speakerSignal ?? '—'}] ${turn.learnerMessage.replace(/\s+/g, ' ').slice(0, 60)}`);
    }
    return;
  }

  const results: TurnResult[] = [];
  let index = 0;
  for (const turn of sample) {
    index += 1;
    const turnStarted = Date.now();
    const result = await runWithContext({
      userId: 'observer-parity',
      sourceEntry: 'platform',
      callerAgent: 'teaching-observer-parity',
      ...(args.model || PROMPT_OVERRIDE
        ? { promptRuntimeOverride: { ...(args.model ? { modelOverride: args.model } : {}), ...(PROMPT_OVERRIDE ? { systemPromptOverride: PROMPT_OVERRIDE } : {}) } }
        : {}),
    }, () => observeTurn(toInput(turn)));
    const output: TurnObservation = result.success ? result.output ?? {} : {};
    results.push({
      sessionId: turn.sessionId,
      messageId: turn.messageId,
      taskMode: turn.taskMode,
      learnerExcerpt: turn.learnerMessage.replace(/\s+/g, ' ').slice(0, 120),
      speakerSignal: turn.speakerSignal,
      observerSignal: output.selfAssessmentSignal ?? null,
      speakerAttempts: turn.speakerAttempts,
      observerAttempts: output.rsmAttempts?.length ?? 0,
      ...(output.rsmAttempts?.length ? { observerAttemptsRaw: output.rsmAttempts } : {}),
      ms: Date.now() - turnStarted,
      ...(result.success ? {} : { error: result.error?.message ?? 'OBSERVER_FAILED' }),
    });
    if (index % 10 === 0 || index === sample.length) {
      console.log(`[parity] ${index}/${sample.length}（${Math.round((Date.now() - started) / 1000)}s）`);
    }
  }

  const pct = (numerator: number, denominator: number) => (denominator === 0 ? null : Math.round((numerator / denominator) * 1000) / 10);
  const valid = results.filter((item) => !item.error);
  const onSignal = valid.filter((item) => item.speakerSignal !== null);
  const onNone = valid.filter((item) => item.speakerSignal === null);
  const confusion: Record<string, Record<string, number>> = {};
  for (const speaker of [...SIGNALS, 'none']) confusion[speaker] = { high: 0, medium: 0, low: 0, none: 0 };
  for (const item of valid) {
    confusion[item.speakerSignal ?? 'none'][item.observerSignal ?? 'none'] += 1;
  }
  const onAttempts = valid.filter((item) => item.speakerAttempts > 0);

  const summary = {
    sampledAt: new Date().toISOString(),
    model: args.model || '(default route)',
    promptOverride: args.promptOverrideFile || null,
    seed: args.seed,
    limitPerStratum: args.limit,
    candidates: { total: candidates.length, speakerSignal: speakerPositive.length, speakerNone: speakerNegative.length, speakerAttempts: attemptPositive.length },
    skipCounts,
    calls: { total: results.length, failed: results.length - valid.length, avgMs: valid.length ? Math.round(valid.reduce((sum, item) => sum + item.ms, 0) / valid.length) : 0, maxMs: valid.reduce((max, item) => Math.max(max, item.ms), 0) },
    selfAssessment: {
      onSpeakerSignal: {
        n: onSignal.length,
        exactAgreement: pct(onSignal.filter((item) => item.observerSignal === item.speakerSignal).length, onSignal.length),
        anySignal: pct(onSignal.filter((item) => item.observerSignal !== null).length, onSignal.length),
      },
      onSpeakerNone: {
        n: onNone.length,
        observerSignalRate: pct(onNone.filter((item) => item.observerSignal !== null).length, onNone.length),
      },
      exactAgreementOverall: pct(valid.filter((item) => item.observerSignal === item.speakerSignal).length, valid.length),
      confusionSpeakerToObserver: confusion,
    },
    rsmAttempts: {
      onSpeakerAttempts: { n: onAttempts.length, observerFound: onAttempts.filter((item) => item.observerAttempts > 0).length },
      note: attemptPositive.length === 0 ? '本地库没有任何带 rsmAttempts 的回合（没上过有效失败模式的课），召回无法对账' : undefined,
    },
    gate: {
      selfAssessmentExact: { threshold: 90, pass: (pct(onSignal.filter((item) => item.observerSignal === item.speakerSignal).length, onSignal.length) ?? 0) >= 90 },
      rsmAttemptsRecall: { threshold: 80, pass: null as boolean | null, reason: attemptPositive.length === 0 ? '无样本' : '见 onSpeakerAttempts' },
    },
  };

  fs.mkdirSync(OUT_ROOT, { recursive: true });
  const outFile = args.out || path.join(OUT_ROOT, `parity-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(outFile, JSON.stringify({ summary, results }, null, 2), 'utf8');

  console.log('');
  console.log('== selfAssessmentSignal ==');
  console.log(`speaker 有信号 ${summary.selfAssessment.onSpeakerSignal.n} 条：精确一致 ${summary.selfAssessment.onSpeakerSignal.exactAgreement}%，observer 给了任意信号 ${summary.selfAssessment.onSpeakerSignal.anySignal}%`);
  console.log(`speaker 无信号 ${summary.selfAssessment.onSpeakerNone.n} 条：observer 仍给信号 ${summary.selfAssessment.onSpeakerNone.observerSignalRate}%（越低越好）`);
  console.log(`整体精确一致（含 none 类）${summary.selfAssessment.exactAgreementOverall}%`);
  console.log('混淆表 speaker → observer：');
  for (const [speaker, row] of Object.entries(confusion)) {
    console.log(`  ${speaker.padEnd(7)} high=${row.high} medium=${row.medium} low=${row.low} none=${row.none}`);
  }
  console.log('== rsmAttempts ==');
  console.log(`speaker 记了尝试的回合 ${onAttempts.length} 条，observer 也找到 ${summary.rsmAttempts.onSpeakerAttempts.observerFound} 条${summary.rsmAttempts.note ? `（${summary.rsmAttempts.note}）` : ''}`);
  console.log(`== 门槛 ==`);
  console.log(`自评精确一致 ≥90%：${summary.gate.selfAssessmentExact.pass ? '通过' : '未通过'}；解法台账召回 ≥80%：${summary.gate.rsmAttemptsRecall.pass === null ? '无样本，无法判定' : summary.gate.rsmAttemptsRecall.pass ? '通过' : '未通过'}`);
  console.log(`调用：${results.length} 次，失败 ${summary.calls.failed}，平均 ${summary.calls.avgMs}ms，最慢 ${summary.calls.maxMs}ms，总耗时 ${Math.round((Date.now() - started) / 1000)}s`);
  console.log(`明细：${outFile}`);
}

void main().catch((error) => {
  console.error('[parity] 失败', error);
  process.exitCode = 1;
});
