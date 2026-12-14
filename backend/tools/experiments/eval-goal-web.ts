/* eslint-disable no-console -- 一次性离线评测 CLI */
/**
 * goal 阶段「联网 vs 不联网」评测（单入口，真实模型 + 真实检索）。
 *
 * - `--mode=finalturn`：只跑**最终提议轮**。goal LLM 往往在最后一轮才产出 needsMaterial，
 *   逐轮回放时联网结果没有「下一轮」可用；这里固定同一段真实对话上下文，让两臂只差联网一件事。
 * - `--mode=multiturn`：用 `goal_conversations` 里**真实用户发言**逐轮驱动；联网臂 B 只在模型
 *   自己产出 `understanding.needsMaterial.queries` 后才检索，结果注入**下一轮** payload
 *   （模拟生产：goal LLM 出查询 → 平台检索 → 下一轮可用）。
 *
 * 两臂最终都比较 understanding / needsMaterial / 提议质量，由独立模型匿名裁判。
 * 报告落到 `doc/local/GOAL-WEB-*`（不进仓库）。
 *
 * 跑法（backend 目录）：
 *   DEMO_LLM_KEY=... npx ts-node --transpile-only tools/experiments/eval-goal-web.ts --mode=finalturn --limit=10
 *   DEMO_LLM_KEY=... npx ts-node --transpile-only tools/experiments/eval-goal-web.ts --mode=multiturn --limit=8 --max-turns=6
 */
import 'dotenv/config';
import { main as runFinalturn } from './eval-goal-web/finalturn';
import { main as runMultiturn } from './eval-goal-web/multiturn';

function arg(name: string): string | null {
  const hit = process.argv.find((item) => item.startsWith(`--${name}=`) && !item.startsWith('--mode='));
  return hit ? hit.slice(name.length + 3) : null;
}

const MODES = ['finalturn', 'multiturn'];

async function main(): Promise<void> {
  const mode = arg('mode');
  if (!mode || !MODES.includes(mode)) {
    console.error(`用法：npx ts-node --transpile-only tools/experiments/eval-goal-web.ts --mode=${MODES.join('|')}`);
    console.error('  finalturn 只跑最终提议轮（固定同一段真实上下文）');
    console.error('  multiturn 逐轮真实回放（联网结果注入下一轮）');
    process.exitCode = 1;
    return;
  }
  if (mode === 'finalturn') return runFinalturn();
  return runMultiturn();
}

main().catch((error) => {
  console.error('[eval-goal-web] failed:', error);
  process.exitCode = 1;
});