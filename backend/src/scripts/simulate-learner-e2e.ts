/**
 * 虚拟学习者 · 端到端跑数 harness（可丢弃学习者 / 等就绪不烧日 / 断点续跑 / 自动清理）
 *
 * 为什么需要它（跑数脚本化提案）：
 * - 手工跑数会用**真实虚拟学习者**（污染画像/统计），且失败后残渣要手清；
 * - 路径生成窗口内 `advance-day runTasks` 会"未就绪"（Fix D 不烧模拟日），手工跑容易误判；
 * - 另一进程重启后端会掐断在途请求，手工跑只能从头再来。
 *
 * 做法：
 *   1. 新建**可丢弃**学习者（直接给 profile/goal，不花一次 LLM 生成人设）；
 *   2. 只开**会话级**模拟时钟（不动全局 `dateSimulation` 设置），起始日选过去以隔离真实历史；
 *   3. `step` 驱动 goal 阶段 → 逐日 `advance-day {days:1, runTasks:true}`；
 *      未就绪 → 等就绪重试同日（不消耗模拟日）；网络/租约问题 → 指数退避重试；
 *   4. 状态写 JSON（`--state=`），进程被杀后同命令续跑；
 *   5. 跑完**级联删除**可丢弃学习者；失败则保留现场并打印续跑/清理命令。
 *
 * 用法：
 *   E2E_ADMIN_NAME=admin E2E_ADMIN_PASSWORD=*** \
 *     npx ts-node --transpile-only src/scripts/simulate-learner-e2e.ts \
 *       --name="[e2e] 跑数 0918" --days=6 --base-days-ago=21 \
 *       --state=C:/tmp/e2e-run.json
 *
 * 依赖**正在运行的后端**（走 admin HTTP API）。`--keep` 保留学习者；`--session=<id>` 显式续跑。
 */
import 'dotenv/config';
import * as fs from 'fs';
import * as path from 'path';
import {
  beginRunAttempt,
  buildFunctionalEvidence,
  classifyAdvanceResponse,
  classifyPathGeneration,
  classifyRunTerminal,
  classifySessionStatus,
  classifyTeachingTurnPause,
  createRunState,
  defaultLearnerName,
  isPathReady,
  nextBackoffMs,
  normalizeStageScope,
  parseHarnessArgs,
  parseRunState,
  type HarnessArgs,
  type RunStageScopeName,
  type RunState,
} from '../modules/virtual-lab/services/run-harness';

// 拟真人设（--realistic-persona）会带真实摩擦（犹豫、追问、离场再回来），
// 14 步在 2026-11-11 的合同/盘库案例已用到 13 步；留出余量避免把「慢但正常」误判为未收敛。
const GOAL_MAX_STEPS = 20;
/** 同一天"未就绪"时的重试间隔（不消耗模拟日，Fix D） */
const NOT_READY_POLL_MS = 30_000;
/**
 * 连续"可重试"的总时长预算。不能按次数：会话租约 TTL 为 10 分钟，一次被杀掉的
 * `advance-day` 会留下未过期的租约，后续请求持续 409「会话忙」——必须能等过 TTL。
 */
const RETRY_BUDGET_MS = 90 * 60_000;
/** 被限流（429）时的等待：限流窗口通常按分钟计，用固定较长等待而非指数短退避 */
const RATE_LIMIT_WAIT_MS = 60_000;
/**
 * 路径生成**失败**后的有界自愈重试次数（触发平台既有重试入口）。
 * 与 `advance-day` 的「未就绪」不同：失败是确定态，不能无限等；重试仍失败即立即上报失败。
 */
const MAX_PATH_GENERATION_RETRIES = 2;
/** 单次 HTTP 请求上限：`advance-day runTasks` 会同步跑完当天课程；ds4.1 + 上游限流下单日实测 11–35 分钟 */
const REQUEST_TIMEOUT_MS = 60 * 60_000;
const ORIGIN = 'http://localhost:5173';

/**
 * 手写故事（省一次 LLM）：`start-session` 要求虚拟人已有故事（`STORY_REQUIRED`），
 * 而故事池读的是 `profile.profile.storyPool`。种一条故事即可自动选中（单条免 storyId）。
 * `visibleOpening` 会作为 Goal 对话的首条用户诉求（见 `virtual-lab/story-demand.ts`）。
 */
const DISPOSABLE_STORY = {
  id: 'story_e2e_disposable',
  title: '[e2e] 跑数故事',
  visibleOpening: '我在做门店排班，想学会用历史客流数据预测下周高峰时段；现在只会凭经验拍脑袋。',
  goalSeed: {
    surfaceGoal: '学会用历史客流数据预测下周高峰时段',
    realProblem: '排班靠拍脑袋，高峰期人手不够、低谷期人又闲着',
  },
  triggerEvent: '上个月排班失误，周末高峰连续两天顾客流失',
};

/** 允许按案例覆盖故事/人设（不放进 HarnessArgs，避免影响既有跑数参数契约） */
function cliValue(name: string, fallback: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3).trim() || fallback : fallback;
}
function storyFor(args: HarnessArgs) {
  return {
    id: 'story_e2e_disposable',
    title: cliValue('story-title', DISPOSABLE_STORY.title),
    visibleOpening: cliValue('story-opening', DISPOSABLE_STORY.visibleOpening),
    goalSeed: {
      surfaceGoal: args.learningGoal,
      realProblem: cliValue('story-problem', DISPOSABLE_STORY.goalSeed.realProblem),
    },
    triggerEvent: cliValue('story-trigger', DISPOSABLE_STORY.triggerEvent),
  };
}

interface ApiResult {
  status: number;
  body: Record<string, unknown> | null;
}

let cookie: string | null = null;
let logFile: string | null = null;

function log(line: string): void {
  const stamped = `[${new Date().toISOString()}] ${line}`;
  console.log(stamped);
  if (logFile) {
    try { fs.appendFileSync(logFile, `${stamped}\n`); } catch { /* best effort */ }
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Node 内置 fetch（undici）默认 `headersTimeout = 300s`：而 `advance-day runTasks` 会
 * **同步跑完当天课程**（实测 ~5 分钟），于是请求总在 300s 处被 undici 掐断——表现为
 * `TypeError: fetch failed` / `UND_ERR_HEADERS_TIMEOUT`，且 `AbortSignal.timeout` **覆盖不了它**。
 * 这里关掉 undici 自身的 headers/body 超时，统一交给 `REQUEST_TIMEOUT_MS`。
 *
 * undici 非本包直接依赖（随环境传递安装），故防御式加载：缺失只告警、不阻断。
 */
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Agent, setGlobalDispatcher } = require('undici');
  setGlobalDispatcher(new Agent({ headersTimeout: 0, bodyTimeout: 0, connectTimeout: 30_000 }));
} catch (error) {
  log(`⚠ 未能加载 undici 关闭默认 headersTimeout(300s)：长耗时的 advance-day 可能被中断（${(error as Error).message}）`);
}

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const pick = (body: Record<string, unknown> | null, key: string): unknown => {
  const data = asRecord(body?.data);
  return data[key];
};

async function login(baseUrl: string, name: string, password: string): Promise<void> {
  const response = await fetch(`${baseUrl}/api/admin-auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
    body: JSON.stringify({ name, password, remember: true }),
  });
  const setCookie = response.headers.get('set-cookie') || '';
  cookie = setCookie.split(';')[0] || null;
  if (!response.ok || !cookie) {
    const text = await response.text().catch(() => '');
    throw new Error(`管理员登录失败（http=${response.status}）：${text.slice(0, 200)}`);
  }
}

/** 单次请求；网络异常收敛为 `status:0`，由分类函数决定是否重试（不在此处隐式重试）。 */
async function api(method: string, urlPath: string, body?: unknown, requestKey?: string): Promise<ApiResult> {
  try {
    const response = await fetch(urlPath, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Origin: ORIGIN,
        ...(cookie ? { Cookie: cookie } : {}),
        ...(requestKey ? { 'Idempotency-Key': requestKey } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    let parsed: Record<string, unknown> | null = null;
    try { parsed = asRecord(await response.json()); } catch { parsed = null; }
    return { status: response.status, body: parsed };
  } catch (error) {
    // AbortSignal.timeout 的 DOMException 是 TimeoutError(code=23)，是客户端掐的，
    // 不是网络断——按「客户端超时」报，避免误导向"后端重启"。
    const label = (error as { name?: string }).name === 'TimeoutError'
      ? `客户端请求超时（${Math.round(REQUEST_TIMEOUT_MS / 60_000)} 分钟）`
      : String((error as { code?: string }).code || (error as Error).message);
    log(`  (请求异常：${label})`);
    return { status: 0, body: null };
  }
}

function makeApi(baseUrl: string, method: string, urlPath: string, body?: unknown, requestKey?: string): Promise<ApiResult> {
  return api(method, `${baseUrl}${urlPath}`, body, requestKey);
}

function persist(statePath: string | null, state: RunState): void {
  if (!statePath) return;
  state.updatedAt = new Date().toISOString();
  try {
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
  } catch (error) {
    log(`  (状态文件写入失败：${(error as Error).message})`);
  }
}

function loadState(statePath: string | null): RunState | null {
  if (!statePath || !fs.existsSync(statePath)) return null;
  try {
    return parseRunState(JSON.parse(fs.readFileSync(statePath, 'utf-8')));
  } catch {
    return null;
  }
}

function addFinding(state: RunState, code: string, detail: string): void {
  state.findings.push({ code, detail });
  log(`  ⚠ FINDING ${code}: ${detail}`);
}

function sessionFields(body: Record<string, unknown> | null): { status: string; currentStage: string; profileId: string | null; userId: string | null } {
  const data = asRecord(body?.data);
  const profile = asRecord(data.profile);
  return {
    status: typeof data.status === 'string' ? data.status : 'unknown',
    currentStage: typeof data.currentStage === 'string' ? data.currentStage : 'unknown',
    profileId: typeof data.virtualProfileId === 'string' ? data.virtualProfileId : (typeof profile.id === 'string' ? profile.id : null),
    userId: typeof data.userId === 'string' ? data.userId : null,
  };
}

type GoalDriveOutcome = 'advanced' | 'no-path' | 'learner-left' | 'failed';

function goalTerminalSignal(body: Record<string, unknown> | null): {
  learnerEnded: boolean;
  noPath: boolean;
  reason: string | null;
} {
  const data = asRecord(body?.data);
  const stageResults = asRecord(data.stageResults);
  const goal = asRecord(stageResults.goal);
  const learnerEnded = goal.learnerEnded === true || data.learnerEnded === true;
  const noPath = goal.noPath === true || data.noPath === true
    || (data.status === 'completed' && data.currentStage === 'goal');
  return {
    learnerEnded,
    noPath,
    reason: typeof goal.learnerEndReason === 'string'
      ? goal.learnerEndReason
      : typeof data.learnerEndReason === 'string' ? data.learnerEndReason : null,
  };
}

/** goal 阶段推进：`step` 直到离开 goal、明确不排课或学习者离场（有界）。 */
async function driveGoalPhase(args: HarnessArgs, state: RunState, statePath: string | null): Promise<GoalDriveOutcome> {
  let transportRetries = 0;
  while ((state.goalStepsAcknowledged ?? 0) < GOAL_MAX_STEPS) {
    const step = (state.goalStepsAcknowledged ?? 0) + 1;
    const detail = await makeApi(args.baseUrl, 'GET', `/api/admin/virtual-learners/sessions/${state.sessionId}`);
    const { status, currentStage } = sessionFields(detail.body);
    const terminal = goalTerminalSignal(detail.body);
    if (terminal.learnerEnded) {
      log(`[goal] 虚拟学习者离场（${terminal.reason || 'learner-ended'}），停止追问`);
      return 'learner-left';
    }
    if (terminal.noPath) {
      log(`[goal] 正常终局且不排课（${currentStage}/${status}）`);
      return 'no-path';
    }
    if (currentStage !== 'goal') {
      log(`[goal] 离开 goal（第 ${step - 1} 步后）→ ${currentStage}/${status}`);
      return 'advanced';
    }
    const data = asRecord(detail.body?.data);
    const stageResults = asRecord(data.stageResults);
    const blackbox = asRecord(stageResults.blackbox);
    const trace = Array.isArray(blackbox.publicTrace) ? blackbox.publicTrace : [];
    const started = Date.now();
    const response = await makeApi(
      args.baseUrl,
      'POST',
      `/api/admin/virtual-learners/sessions/${state.sessionId}/blackbox-step`,
      { expectedTraceCount: trace.length },
      `${state.runId}:goal:${step}`,
    );
    const after = await makeApi(args.baseUrl, 'GET', `/api/admin/virtual-learners/sessions/${state.sessionId}`);
    const afterFields = sessionFields(after.body);
    const afterTerminal = goalTerminalSignal(after.body);
    log(`[goal] step#${step} ${((Date.now() - started) / 1000).toFixed(0)}s http=${response.status} → ${afterFields.currentStage}/${afterFields.status}`);
    if (response.status === 0 || response.status >= 500 || response.status === 409 || response.status === 429) {
      transportRetries += 1;
      if (transportRetries >= GOAL_MAX_STEPS) {
        addFinding(state, 'retry-exhausted', `goal step#${step} http=${response.status}`);
        return 'failed';
      }
      addFinding(state, 'goal-step-transport', `step#${step} http=${response.status}`);
      await sleep(nextBackoffMs(transportRetries));
      continue;
    }
    transportRetries = 0;
    if (response.status !== 200 || response.body?.success === false) {
      addFinding(state, 'goal-step-failed', `step#${step} http=${response.status} ${JSON.stringify(response.body?.error ?? '')}`.slice(0, 240));
      return 'failed';
    }
    if (afterFields.status === 'failed' || afterFields.status === 'abandoned') {
      addFinding(state, 'session-failed-at-goal', `${afterFields.currentStage}/${afterFields.status}`);
      return 'failed';
    }
    if (afterTerminal.learnerEnded) {
      log(`[goal] 虚拟学习者离场（${afterTerminal.reason || 'learner-ended'}），停止追问`);
      return 'learner-left';
    }
    if (afterTerminal.noPath) {
      log(`[goal] 正常终局且不排课（${afterFields.currentStage}/${afterFields.status}）`);
      return 'no-path';
    }
    if (afterFields.currentStage !== 'goal') {
      log(`[goal] 已完成（${afterFields.currentStage}/${afterFields.status}）`);
      return 'advanced';
    }
    state.goalStepsAcknowledged = step;
    persist(statePath, state);
    if (step === GOAL_MAX_STEPS) {
      addFinding(state, 'goal-not-converged', `${GOAL_MAX_STEPS} 步仍未离开 goal`);
      return 'failed';
    }
  }
  return 'failed';
}

/** 逐日上课：未就绪重试同日（不烧日）、可重试退避、限流长等、终局返回。 */
async function runDailyLoop(args: HarnessArgs, state: RunState, statePath: string | null): Promise<'completed' | 'failed' | 'exhausted'> {
  let transportRetries = 0;
  /** 同一天"未就绪"的起始时刻；推进/终局时清零 */
  let notReadySince: number | null = null;
  /** 连续"可重试"的起始时刻；出现任何非可重试结果时清零 */
  let retrySince: number | null = null;
  /** 已触发的路径生成自愈重试次数（有界，见 MAX_PATH_GENERATION_RETRIES） */
  let pathGenerationRetries = 0;
  while (state.round < args.maxDays) {
    const dayLabel = state.round + 1;
    const started = Date.now();
    const response = await makeApi(
      args.baseUrl,
      'POST',
      `/api/admin/virtual-learners/sessions/${state.sessionId}/advance-day`,
      { days: 1, runTasks: true },
      `${state.runId}:day:${state.round + 1}`,
    );
    const outcome = classifyAdvanceResponse({ httpStatus: response.status, body: response.body });
    const seconds = ((Date.now() - started) / 1000).toFixed(0);

    if (outcome.kind === 'retryable') {
      transportRetries += 1;
      if (retrySince === null) retrySince = Date.now();
      const waitedMinutes = ((Date.now() - retrySince) / 60_000).toFixed(1);
      if (Date.now() - retrySince > RETRY_BUDGET_MS) {
        addFinding(state, 'retry-exhausted', `连续可重试累计 ${waitedMinutes} 分钟：${outcome.detail}`);
        return 'failed';
      }
      // 限流（429）窗口通常按分钟计：固定长等，别用指数短退避继续撞
      const waitMs = outcome.httpStatus === 429 ? RATE_LIMIT_WAIT_MS : nextBackoffMs(transportRetries);
      log(`[day${dayLabel}] ${seconds}s 可重试（${outcome.detail}）→ 等 ${Math.round(waitMs / 1000)}s`
        + `（累计 ${waitedMinutes}/${Math.round(RETRY_BUDGET_MS / 60_000)} 分）`);
      await sleep(waitMs);
      continue;
    }
    transportRetries = 0;
    retrySince = null;

    if (outcome.kind === 'day-not-started') {
      // 路径生成窗口内：**不消耗模拟日**，退避后重试同一天（Fix D）。
      // `advance-day` 本身是权威就绪信号；path-status 只用于日志诊断、不作等待门
      // ——否则一旦它被限流/异常（返回体无 data）就会 `isPathReady=false` 死等到超时。
      if (notReadySince === null) notReadySince = Date.now();
      const waitedMinutes = ((Date.now() - notReadySince) / 60_000).toFixed(1);
      if (Date.now() - notReadySince > args.readyTimeoutMs) {
        addFinding(state, 'path-not-ready-timeout', `同日未就绪累计 ${waitedMinutes} 分钟：${outcome.detail}`);
        return 'failed';
      }
      const pathStatus = await makeApi(args.baseUrl, 'GET', `/api/admin/virtual-learners/sessions/${state.sessionId}/path-status`);
      const pathStatusData = asRecord(pathStatus.body?.data);
      const pathGeneration = classifyPathGeneration(pathStatusData.pathGeneration);
      // 路径生成**失败**（非"还没好"）：立即止损，不再空等 readyTimeoutMs。
      if (pathGeneration.state === 'failed-retryable' && pathGenerationRetries < MAX_PATH_GENERATION_RETRIES) {
        pathGenerationRetries += 1;
        log(`[day${dayLabel}] 路径生成失败（pathId=${pathGeneration.pathId ?? '?'} retryType=${pathGeneration.retryType ?? 'none'}）`
          + ` → 自愈重试 ${pathGenerationRetries}/${MAX_PATH_GENERATION_RETRIES}`);
        const retryResponse = await makeApi(
          args.baseUrl, 'POST',
          `/api/admin/virtual-learners/sessions/${state.sessionId}/retry-path-generation`, {}
        );
        if (retryResponse.status === 200 && retryResponse.body?.success !== false) {
          notReadySince = Date.now(); // 重试已受理：重新计时等待生成结果
          await sleep(NOT_READY_POLL_MS);
          continue;
        }
        addFinding(state, 'path-retry-trigger-failed',
          `pathId=${pathGeneration.pathId ?? '?'} http=${retryResponse.status} ${JSON.stringify(retryResponse.body?.error ?? '')}`.slice(0, 240));
        return 'failed';
      }
      if (pathGeneration.state === 'failed-retryable' || pathGeneration.state === 'failed-terminal') {
        addFinding(state, 'path-generation-failed',
          `pathId=${pathGeneration.pathId ?? '?'} status=${pathGeneration.status}`
          + ` retryType=${pathGeneration.retryType ?? 'none'} retryAllowed=${pathGeneration.retryAllowed}`
          + ` 已重试=${pathGenerationRetries}/${MAX_PATH_GENERATION_RETRIES}：${outcome.detail}`.slice(0, 280));
        return 'failed';
      }
      log(`[day${dayLabel}] 未就绪（${outcome.detail}；已等 ${waitedMinutes} 分｜path-status http=${pathStatus.status}`
        + ` ready=${isPathReady(pathStatusData)}）→ ${Math.round(NOT_READY_POLL_MS / 1000)}s 后重试同日`);
      await sleep(NOT_READY_POLL_MS);
      continue;
    }
    notReadySince = null;

    if (outcome.kind === 'completed') {
      log(`advance-day 报告会话已完成（${outcome.detail}）`);
      return 'completed';
    }
    if (outcome.kind === 'failed') {
      addFinding(state, 'advance-day-session-failed', outcome.detail);
      return 'failed';
    }
    if (outcome.kind === 'fatal') {
      addFinding(state, 'advance-day-fatal', outcome.detail);
      return 'failed';
    }

    // advanced（当天确实上了课）
    state.round += 1;
    log(`[day${dayLabel}] ${seconds}s 已推进 simDay=${outcome.simulatedDay} 课次=${outcome.lessons ?? '?'} round=${state.round}/${args.maxDays}`);
    persist(statePath, state);

    const detail = await makeApi(args.baseUrl, 'GET', `/api/admin/virtual-learners/sessions/${state.sessionId}`);
    const detailFields = sessionFields(detail.body);
    // 新发现问题 #3：教学回合模型抖动是**可续跑暂停**（后端保持 running + runtimeStats.lastError），
    // 不应被当成终局 session-failed。带该标记时按进行中处理，下一轮 advance-day 会重试同一回合。
    const teachingPause = classifyTeachingTurnPause(asRecord(asRecord(detail.body?.data).stageResults));
    const phase = classifySessionStatus(detailFields.status, { retryablePause: teachingPause.paused });
    if (phase === 'completed') {
      log(`本会话已完成（round ${state.round}，simDay=${outcome.simulatedDay}）`);
      return 'completed';
    }
    if (phase === 'failed') {
      addFinding(state, 'session-failed', `round ${state.round} stage=${detailFields.currentStage}`);
      return 'failed';
    }
    if (teachingPause.paused) {
      log(`[day${dayLabel}] 教学回合暂停（可续跑）：code=${teachingPause.code ?? 'unknown'}，下一轮将继续推进同一 task`);
    }
  }
  return 'exhausted';
}

/**
 * 可选的拟真人设（--realistic-persona）：
 * 空壳 profile（role/scenario/storyPool）没有 emotionalTriggers / failurePatterns /
 * availableTime，friction 预算即使触发也无处落地，学习者会退化成"每轮都配合的答题机"。
 * 这里用平台既有 persona-designer 生成完整人设，再合并回 profile（storyPool 保留）。
 */
async function applyRealisticPersona(
  args: HarnessArgs,
  profileId: string,
  story: ReturnType<typeof storyFor>
): Promise<void> {
  const generated = await makeApi(args.baseUrl, 'POST', '/api/admin/virtual-learners/generate-persona', {
    preferredLevels: ['beginner'],
    existingPersonaSeed: {
      nameHint: args.learnerName,
      learningGoal: args.learningGoal,
      role: cliValue('profile-role', '可丢弃跑数学习者'),
      scenario: cliValue('profile-scenario', '端到端验证日期模拟与多日上课'),
      background: story.triggerEvent,
    },
  });
  const seed = asRecord(asRecord(generated.body?.data)?.personaSeed);
  if (generated.status !== 200 || Object.keys(seed).length === 0) {
    log(`  ⚠ 拟真人设生成失败（http=${generated.status}），继续使用空壳人设`);
    return;
  }
  // 身份锚定（2026-11-13 批量跑数实证）：persona-designer 在 temperature 0.8 + 「避免与最近样本
  // 重复职业」的牵引下，经常无视 existingPersonaSeed，给「签劳动合同的产品经理」生成
  // 「烘焙工作室主理人」这类无关身份。行为字段（情绪触发/失败模式/可用时间）仍有价值，
  // 但 name/occupation/background 必须锚回本 case，否则模拟器会带着错误生活史进课堂。
  // 平台侧的提示词/确定性锚定问题另记修复；跑数器先保证 case 身份不被污染。
  const generatedIdentity = String(seed.nameHint || seed.name || '(unnamed)');
  const caseRole = cliValue('profile-role', '可丢弃跑数学习者');
  const caseBackground = [story.goalSeed.realProblem, story.triggerEvent].filter(Boolean).join('；');
  const drift = generatedIdentity !== args.learnerName;
  const anchoredSeed = {
    ...seed,
    nameHint: args.learnerName,
    occupation: caseRole,
    background: caseBackground || seed.background,
    learningGoal: args.learningGoal,
  };
  if (drift) {
    log(`  ⚠ 人设身份漂移：模型生成「${generatedIdentity}」，已按 case 锚回「${args.learnerName}」`
      + `（保留行为字段：triggers/failures/time）`);
  }
  const applied = await makeApi(args.baseUrl, 'PUT', `/api/admin/virtual-learners/${profileId}`, {
    profile: anchoredSeed,
  });
  if (applied.status !== 200) {
    log(`  ⚠ 拟真人设写回失败（http=${applied.status}），继续使用空壳人设`);
    return;
  }
  log(`[persona] 已应用拟真人设：${anchoredSeed.nameHint}｜`
    + `triggers=${Array.isArray(seed.emotionalTriggers) ? seed.emotionalTriggers.length : 0}｜`
    + `failures=${Array.isArray(seed.failurePatterns) ? seed.failurePatterns.length : 0}｜`
    + `time=${seed.availableTime || '—'}`);
}

async function cleanupLearner(args: HarnessArgs, state: RunState): Promise<void> {
  if (!state.profileId) {
    log('[cleanup] 无 profileId，跳过删除（可用 --session 续跑或手工清理）');
    return;
  }
  if (args.keep) {
    log(`[cleanup] --keep：保留可丢弃学习者 profileId=${state.profileId}`);
    return;
  }
  const response = await makeApi(args.baseUrl, 'DELETE', `/api/admin/virtual-learners/${state.profileId}`);
  if (response.status === 200) {
    log(`[cleanup] 已级联删除可丢弃学习者 profileId=${state.profileId}`);
  } else {
    log(`[cleanup] 删除失败（http=${response.status}）：可稍后执行 `
      + `DELETE ${args.baseUrl}/api/admin/virtual-learners/${state.profileId}`);
  }
}

/**
 * 实际到达阶段（功能证据用）。
 * 只用运行器已观测到的事实：goal 必然发生；path/teaching 以轮次或最终 stage 为准；
 * completion 只在声明要求路径且会话 completed 时才算，避免把 no-path 终局冒充完成。
 */
function deriveStagesReached(input: {
  goalOutcome: GoalDriveOutcome;
  result: 'completed' | 'failed' | 'exhausted';
  round: number;
  finalStage: string;
  expectNoPath: boolean;
}): RunStageScopeName[] {
  const stages = new Set<RunStageScopeName>(['goal']);
  const advanced = input.goalOutcome === 'advanced';
  if (advanced || input.round > 0 || ['path', 'teaching', 'completed'].includes(input.finalStage)) {
    stages.add('path');
  }
  if (input.round > 0 || ['teaching', 'completed'].includes(input.finalStage)) {
    stages.add('teaching');
  }
  if (!input.expectNoPath && input.result === 'completed') stages.add('completion');
  return [...stages];
}

async function main(): Promise<void> {
  // 故事/人设覆盖参数由本脚本消费（cliValue），不进 run-harness 的参数契约
  const EXTRA_ARG = /^--(story-(title|opening|problem|trigger)|profile-(role|scenario))=/;
  const args = parseHarnessArgs(
    process.argv.slice(2).filter((a) => !EXTRA_ARG.test(a)),
    process.env,
  );
  const sharedCookie = (process.env.E2E_ADMIN_COOKIE || '').trim();
  if (!args.adminPassword && !sharedCookie) {
    throw new Error('缺少管理员密码：请设置 E2E_ADMIN_PASSWORD（或让 .env 里有 INIT_ADMIN_PASSWORD）');
  }
  if (!args.learnerName) args.learnerName = defaultLearnerName(new Date());
  if (args.statePath) logFile = `${args.statePath}.log`;

  // 批量跑数（campaign runner）会预登录一次并把 Cookie 传进来：
  // 管理员登录会吊销「同 ip + 同 User-Agent」的兄弟会话，20 个并行 harness 各自登录
  // 会互相踢下线（实测 3/4 个 case 在创建学习者时 403「会话已吊销或过期」）。
  // 复用同一 Cookie 后，所有 case 共享一个有效会话，且不触发同设备清理。
  if (sharedCookie) {
    cookie = sharedCookie;
    log(`已复用预登录管理员会话（E2E_ADMIN_COOKIE，${args.baseUrl}）`);
  } else {
    await login(args.baseUrl, args.adminName, args.adminPassword);
    log(`已登录 ${args.baseUrl}（admin=${args.adminName}）`);
  }

  let state = loadState(args.statePath);
  if (state) {
    // 续跑：清空上一轮 findings（只反映本次运行；历史见 <state>.log），否则汇总会混入已失效的问题
    const staleFindings = state.findings.length;
    state = beginRunAttempt(state);
    if (staleFindings > 0) {
      log(`（已清空上一轮的 ${staleFindings} 条 findings；历史见 ${args.statePath}.log）`);
    }
  }
  const resumeSessionId = args.resumeSessionId || state?.sessionId || null;

  if (resumeSessionId) {
    const detail = await makeApi(args.baseUrl, 'GET', `/api/admin/virtual-learners/sessions/${resumeSessionId}`);
    if (detail.status !== 200) {
      throw new Error(`续跑失败：会话 ${resumeSessionId} 不存在（http=${detail.status}）`);
    }
    const fields = sessionFields(detail.body);
    state = state ?? createRunState({ runId: `resume-${resumeSessionId.slice(0, 8)}`, learnerName: args.learnerName });
    state.sessionId = resumeSessionId;
    if (!state.profileId) state.profileId = fields.profileId;
    if (!state.userId) state.userId = fields.userId;
    log(`===== 续跑：session=${resumeSessionId} status=${fields.status} stage=${fields.currentStage} round=${state.round}/${args.maxDays} =====`);
  } else {
    const created = await makeApi(args.baseUrl, 'POST', '/api/admin/virtual-learners', {
      name: args.learnerName,
      learningGoal: args.learningGoal,
      knowledgeLevel: 'beginner',
      profile: {
        role: cliValue('profile-role', '可丢弃跑数学习者'),
        scenario: cliValue('profile-scenario', '端到端验证日期模拟与多日上课'),
        note: '由 simulate-learner-e2e 自动创建，跑完自删',
        // 手写故事：避免为"故事生成"多花一次 LLM，并满足 start-session 的 STORY_REQUIRED
        storyPool: [storyFor(args)],
      },
      tags: ['e2e', 'disposable'],
      notes: 'auto-created by simulate-learner-e2e; safe to delete',
    });
    if (created.status !== 200) {
      throw new Error(`创建可丢弃学习者失败（http=${created.status}）：${JSON.stringify(created.body?.error ?? created.body).slice(0, 240)}`);
    }
    const profileId = String(pick(created.body, 'id') ?? '');
    const userId = String(pick(created.body, 'userId') ?? '');
    if (!profileId) throw new Error('创建成功但响应缺少 profileId');
    state = createRunState({ runId: `e2e${Date.now().toString(36)}`, learnerName: args.learnerName });
    state.profileId = profileId;
    state.userId = userId;
    if (args.realisticPersona) {
      await applyRealisticPersona(args, profileId, storyFor(args));
    }

    // 本 harness 自己逐步驱动 Goal/advance-day；start-session 默认会立刻拉起后台
    // autopilot（2026-10-21 产品口径），两者并发会让同一会话被双驱动——真机表现为
    // 同一回合被重复推进、告别后仍有几十次 step。这里显式关掉，保持单驱动。
    const started = await makeApi(args.baseUrl, 'POST', `/api/admin/virtual-learners/${profileId}/start-session`, {
      autopilot: 'off',
    });
    const sessionId = String(pick(started.body, 'id') ?? '');
    if (started.status !== 200 || !sessionId) {
      throw new Error(`start-session 失败（http=${started.status}）：${JSON.stringify(started.body?.error ?? started.body).slice(0, 240)}`);
    }
    state.sessionId = sessionId;

    const baseDate = new Date(Date.now() - args.baseDaysAgo * 86_400_000).toISOString().slice(0, 10);
    const clock = await makeApi(args.baseUrl, 'PUT', `/api/admin/virtual-learners/sessions/${sessionId}/simulation-config`, {
      simulationClock: { enabled: true, baseDate, autoAdvance: false },
      ...(args.advisoryResponse ? { advisoryResponse: args.advisoryResponse } : {}),
    });
    if (clock.status !== 200) {
      addFinding(state, 'clock-config-failed', `http=${clock.status} ${JSON.stringify(clock.body?.error ?? '')}`.slice(0, 200));
    }
    state.baseDate = baseDate;
    log(`===== 新建：name="${args.learnerName}" profileId=${profileId} session=${sessionId} baseDate=${baseDate} =====`);
  }

  persist(args.statePath, state);

  // 显式阶段范围：显式参数优先；续跑沿用 state 里已声明的范围，避免中途改口径。
  const declaredScope = normalizeStageScope({
    expectNoPath: args.expectNoPath,
    expectedTerminal: args.expectedTerminal,
    stages: args.stages.length ? args.stages : null,
    observationDays: args.maxDays,
  });
  state.stageScope = (args.stages.length || args.expectedTerminal)
    ? declaredScope
    : (state.stageScope || declaredScope);

  const goalOutcome = await driveGoalPhase(args, state, args.statePath);
  let result: 'completed' | 'failed' | 'exhausted' = 'failed';
  if (goalOutcome === 'advanced') {
    result = await runDailyLoop(args, state, args.statePath);
    if (result === 'exhausted') {
      // 观察天数用尽：是有效观测（不是平台失败），终态由 classifyRunTerminal 单列。
      addFinding(state, 'max-days-reached', `已达 ${args.maxDays} 天仍未 completed`);
    }
  } else if (goalOutcome === 'no-path' || goalOutcome === 'learner-left') {
    if (args.expectNoPath) {
      // answer-only / oneoff 直答 / referral 物理边界：不生成路径就是正确终局。
      log(`===== 预期不排课（${goalOutcome}）：goal 正常收尾，不进入 path/teaching =====`);
      result = 'completed';
    } else {
      addFinding(state, 'goal-ended-without-path',
        `${goalOutcome}：本 case 预期生成路径，但 goal 在未生成路径的情况下结束`);
      result = 'failed';
    }
  }

  // 终态 / 功能证据：与效果分完全解耦；低分不会导致证据被丢弃。
  let finalFields = { status: 'unknown', currentStage: 'unknown' };
  let finalLearningPathId: string | null = null;
  if (state.sessionId) {
    const finalDetail = await makeApi(args.baseUrl, 'GET', `/api/admin/virtual-learners/sessions/${state.sessionId}`);
    finalFields = sessionFields(finalDetail.body);
    const data = asRecord(finalDetail.body?.data);
    finalLearningPathId = typeof data.learningPathId === 'string' ? data.learningPathId : null;
  }
  const terminal = classifyRunTerminal({
    result,
    goalOutcome,
    expectNoPath: args.expectNoPath,
    findings: state.findings,
    round: state.round,
    maxDays: args.maxDays,
  });
  const stagesReached = deriveStagesReached({
    goalOutcome,
    result,
    round: state.round,
    finalStage: finalFields.currentStage,
    expectNoPath: args.expectNoPath,
  });
  state.outcome = terminal;
  state.stagesReached = [...new Set([...(state.stagesReached || []), ...stagesReached])] as RunStageScopeName[];
  state.functional = buildFunctionalEvidence({
    scope: state.stageScope || declaredScope,
    terminal,
    stagesReached: state.stagesReached,
    rounds: state.round,
    maxDays: args.maxDays,
    sessionStatus: finalFields.status,
    currentStage: finalFields.currentStage,
    findings: state.findings,
    stateVersion: state.version,
    dataComplete: !!state.sessionId && !!state.runId,
    stageData: {
      goal: !!state.sessionId,
      path: !!(finalLearningPathId || state.profileId) && (goalOutcome === 'advanced' || state.round > 0),
      teaching: state.round > 0 && !!state.sessionId,
      completion: result === 'completed' && !args.expectNoPath && finalFields.status === 'completed',
      review: false,
    },
  });

  persist(args.statePath, state);
  log(`===== 终态：${terminal}；尝试#${state.attempt}；阶段=${state.stagesReached.join(',') || '—'}`
    + `；检查=${state.functional.checks.filter((item) => !item.ok).map((item) => item.code).join(',') || '全部通过'} =====`);

  if (result === 'completed') {
    log(`===== 成功：${args.learnerName} session=${state.sessionId} findings=${state.findings.length} =====`);
    await cleanupLearner(args, state);
  } else if (terminal === 'observation-exhausted') {
    // 观察窗口跑满：不是平台失败，保留现场（可续跑/可采样），退出码 0。
    log(`===== 观察天数用尽（${state.round}/${args.maxDays}）：保留现场以采样或续跑 =====`);
  } else {
    log(`===== 未完成（${terminal}）：保留现场以续跑 =====`);
    log(`  续跑：E2E_ADMIN_PASSWORD=*** npx ts-node --transpile-only src/scripts/simulate-learner-e2e.ts `
      + `${args.statePath ? `--state=${args.statePath} ` : `--session=${state.sessionId} `}--keep`);
    log(`  清理：DELETE ${args.baseUrl}/api/admin/virtual-learners/${state.profileId ?? '<profileId>'}`);
    process.exitCode = 1;
  }
  if (state.findings.length > 0) {
    log('-- findings');
    for (const finding of state.findings) log(`   ${finding.code}: ${finding.detail}`);
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
