/* eslint-disable no-console -- 一次性离线评测 CLI */
/**
 * 决策模型离线评测（单入口）：全流程决策点 / 用户 KC 升格。
 *
 * 两者都只读 `prisma/dev.db` 与平台真实落库状态，不写库、不改生产链路；通道由 `SYSTEMONE_*` 决定。
 * - `--eval=wholeflow`：拿真实落库状态逐个业务环节问「换成/扩一个决策模型，会不会改变下游动作」
 *   （signals / goal / advisory 三个环节；`--analyze` 走离线重放不发请求）；
 * - `--eval=kc-promotion`：用户 KC 升格场景（promotion / same_as_backbone / fsrs 三问 + 三条降级路径）。
 *
 * 用法（backend 目录）：
 *   npx ts-node --transpile-only tools/experiments/eval-decision.ts --eval=wholeflow --task=signals --limit=40
 *   npx ts-node --transpile-only tools/experiments/eval-decision.ts --eval=wholeflow --analyze --out=...
 *   npx ts-node --transpile-only tools/experiments/eval-decision.ts --eval=kc-promotion
 */
import 'dotenv/config';
import { main as runWholeflow } from './eval-decision/wholeflow';
import { main as runKcPromotion } from './eval-decision/kc-promotion';

function arg(name: string): string | null {
  const hit = process.argv.find((item) => item.startsWith(`--${name}=`) && !item.startsWith('--eval='));
  return hit ? hit.slice(name.length + 3) : null;
}

const EVALS = ['wholeflow', 'kc-promotion'];

async function main(): Promise<void> {
  const target = arg('eval');
  if (!target || !EVALS.includes(target)) {
    console.error(`用法：npx ts-node --transpile-only tools/experiments/eval-decision.ts --eval=${EVALS.join('|')}`);
    console.error('  wholeflow    全流程决策点（signals / goal / advisory）');
    console.error('  kc-promotion 用户 KC 升格（promotion / same_as_backbone / fsrs）');
    process.exitCode = 1;
    return;
  }
  if (target === 'wholeflow') return runWholeflow();
  return runKcPromotion();
}

main().catch((error) => {
  console.error('[eval-decision] 失败:', error instanceof Error ? error.stack : String(error));
  process.exitCode = 1;
});