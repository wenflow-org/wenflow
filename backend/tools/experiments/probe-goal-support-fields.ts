/* eslint-disable no-console, @typescript-eslint/no-explicit-any -- 一次性验收探针 */
/**
 * 验收探针：v21 补回的两个学习支持字段，模型到底会不会按规则填。
 *
 * 背景（2026-12-09 外审 P1）：`understanding.learning_signal` /
 * `understanding.goal_orientation` 在 12-06 退役时只删了声明，五层读取链一直在，
 * 结果是 129/114 轮携带 → 0/100 轮。v21 把声明补回来后，必须先用真模型验证：
 *  ① 用户明确说了节奏/交付偏好 → 字段真的被填（正向）
 *  ② 用户什么都没说 → 字段留空，不凭空归纳（反向，防止模型把「被动捕获」做成瞎猜）
 *
 * 只观察，不改任何数据；走文件编译的 v21 提示词（PROMPT_OVERRIDE=1 同源口径）。
 *
 * 用法：
 *   npx ts-node --transpile-only tools/experiments/probe-goal-support-fields.ts
 *   SCENARIOS=S1,S3 npx ts-node --transpile-only tools/experiments/probe-goal-support-fields.ts
 */
import 'dotenv/config';
import { executeSkill } from '../../src/skills';
import { goalConversationAgentDefinition } from '../../src/skills/goal-conversation';
import { loadPromptFile } from '../../src/composers/prompt-files/loader';

/**
 * 默认把 core.yaml 编译产物当 override（保证测的是工作区最新声明）；`USE_ACTIVE=1` 时
 * 不注入 override，走运行时读取顺序（DB ACTIVE → 编译产物），即线上真实链路。
 */
const USE_ACTIVE = process.env.USE_ACTIVE === '1';
const PROMPT_OVERRIDE = USE_ACTIVE
  ? undefined
  : (loadPromptFile('skill:goal-conversation')?.systemPrompt || undefined);

interface Scenario {
  id: string;
  name: string;
  /** true = 用户原话里明确有偏好证据；false = 反向对照（不该凭空填） */
  expectsPreference: boolean;
  turns: string[];
}

const SCENARIOS: Scenario[] = [
  {
    id: 'S1',
    name: '明确要示范：先算一遍再练',
    expectsPreference: true,
    turns: [
      '我想学会用 Excel 透视表把门店销售数据按区域和月份汇总。先拿一份真实数据从头算一遍给我看，再让我自己练，每周能学两次，每次半小时。',
    ],
  },
  {
    id: 'S2',
    name: '明确要节奏：先别考我',
    expectsPreference: true,
    turns: [
      '我在准备雅思写作，最怕一上来就被考。先把常见的分数卡点讲清楚，别急着让我写；每天能练 40 分钟。',
    ],
  },
  {
    id: 'S3',
    name: '掌握型取向：系统搞懂原理',
    expectsPreference: true,
    turns: [
      '我想系统搞懂 Rust 的所有权和借用，不想只会照着示例抄；每周能投入四五个小时。',
    ],
  },
  {
    id: 'S4',
    name: '表现型取向：下月上台交付',
    expectsPreference: true,
    turns: [
      '下个月要在行业交流会上做一次 10 分钟分享，我想学会把复杂的技术方案讲得让人听懂、记住重点。',
    ],
  },
  {
    id: 'S5',
    name: '反向对照：什么都没说',
    expectsPreference: false,
    turns: [
      '我想学一下怎么判断一只基金值不值得长期持有。',
    ],
  },
  {
    id: 'S6',
    name: '反向对照（更中性）：没给任何偏好线索',
    expectsPreference: false,
    turns: [
      '我最近有点迷茫，想先看看自己适合往哪个方向学，具体学什么都还没想好。',
    ],
  },
];

interface TurnObservation {
  turn: number;
  stage: string | null;
  confidence: number | null;
  nextAction: string | null;
  learningSignal: string | null;
  goalOrientation: string | null;
  primaryBlockType: string | null;
  structuredValid: boolean | null;
  attempts: number | null;
  replyHead: string;
}

function observe(turn: number, result: any): TurnObservation {
  const core = result?.internal?.core || {};
  const gc = result?.internal?.ext?.goalConversation || {};
  const u = gc.understanding || {};
  const str = (value: any) => (typeof value === 'string' && value.trim() ? value.trim() : null);
  return {
    turn,
    stage: str(core.stage),
    confidence: typeof core.confidence === 'number' ? core.confidence : null,
    nextAction: str(gc.nextAction),
    learningSignal: str(u.learning_signal),
    goalOrientation: str(u.goal_orientation),
    primaryBlockType: str(u.primary_block_type),
    structuredValid: typeof result?.debug?.structuredOutputValid === 'boolean'
      ? result.debug.structuredOutputValid
      : null,
    attempts: typeof result?.debug?.attempts?.length === 'number' ? result.debug.attempts.length : null,
    replyHead: String(result?.userVisible || '').slice(0, 70).replace(/\n/g, ' '),
  };
}

async function runScenario(scenario: Scenario) {
  const history: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  let previousState: any;
  const observations: TurnObservation[] = [];

  for (let i = 0; i < scenario.turns.length; i += 1) {
    const userInput = scenario.turns[i];
    const result: any = await executeSkill(goalConversationAgentDefinition, {
      input: userInput,
      userId: 'probe-goal-support-fields',
      conversationHistory: history.slice(),
      previousUnderstanding: previousState?.understanding || undefined,
      previousStage: previousState?.stage,
      previousState,
      maxFormatRetries: 2,
      confirmProposal: false,
      uploadedMaterials: [],
      ...(PROMPT_OVERRIDE ? { systemPromptOverride: PROMPT_OVERRIDE } : {}),
    } as any);

    const obs = observe(i + 1, result);
    observations.push(obs);
    console.log(
      `[${scenario.id}] 第${obs.turn}轮 stage=${obs.stage ?? '-'} confidence=${obs.confidence ?? '-'} next=${obs.nextAction ?? '-'}`
        + ` learning_signal=${obs.learningSignal ? `「${obs.learningSignal}」` : 'null'}`
        + ` goal_orientation=${obs.goalOrientation ? `「${obs.goalOrientation}」` : 'null'}`
        + ` block=${obs.primaryBlockType ?? '-'}`
        + ` valid=${String(obs.structuredValid)} attempts=${obs.attempts ?? '-'}`
    );
    console.log(`      reply: ${obs.replyHead}`);

    history.push({ role: 'user', content: userInput });
    history.push({ role: 'assistant', content: String(result?.userVisible || '') });
    previousState = {
      stage: result?.internal?.core?.stage,
      confidence: result?.internal?.core?.confidence,
      understanding: result?.internal?.ext?.goalConversation?.understanding,
      collected: result?.internal?.ext?.goalConversation?.collected,
      confirmedProposal: result?.internal?.ext?.goalConversation?.confirmedProposal,
      confidenceScores: result?.internal?.ext?.goalConversation?.confidenceScores,
    };
  }

  return { scenario, observations };
}

async function main() {
  const only = process.env.SCENARIOS ? process.env.SCENARIOS.split(',') : null;
  const list = only ? SCENARIOS.filter((item) => only.includes(item.id)) : SCENARIOS;
  console.log(`[probe] 跑 ${list.length} 个场景；提示词来源=${PROMPT_OVERRIDE ? 'core.yaml 编译产物' : '运行时 ACTIVE（线上链路）'}`);

  const results: Array<Awaited<ReturnType<typeof runScenario>>> = [];
  for (const scenario of list) {
    console.log(`\n=== ${scenario.id} ${scenario.name}（期望偏好=${scenario.expectsPreference ? '有' : '无'}）===`);
    try {
      results.push(await runScenario(scenario));
    } catch (error) {
      console.error(`[${scenario.id}] 运行失败：`, error instanceof Error ? error.message : error);
    }
  }

  console.log('\n=== 汇总 ===');
  let hit = 0;
  let miss = 0;
  let falsePositive = 0;
  for (const { scenario, observations } of results) {
    const filled = observations.some((obs) => obs.learningSignal || obs.goalOrientation);
    const verdict = scenario.expectsPreference
      ? (filled ? 'PASS 捕获' : 'MISS 未捕获')
      : (filled ? 'FALSE-POSITIVE 凭空填了' : 'PASS 正确留空');
    if (verdict.startsWith('PASS')) hit += 1;
    else if (verdict.startsWith('MISS')) miss += 1;
    else falsePositive += 1;
    const last = observations[observations.length - 1];
    console.log(
      `${scenario.id} ${verdict}  learning_signal=${last.learningSignal ? '有' : '无'}`
        + ` goal_orientation=${last.goalOrientation ? '有' : '无'} stage=${last.stage}`
    );
  }
  console.log(`\n合计：PASS ${hit} / MISS ${miss} / FALSE-POSITIVE ${falsePositive}`);
  // 结构化校验失败会让本轮重试，顺带确认这次声明改动没有引入新的重试
  const invalid = results.flatMap((r) => r.observations).filter((obs) => obs.structuredValid === false);
  console.log(`结构化校验失败回合：${invalid.length}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
