/* eslint-disable no-console -- 一次性离线评测 CLI */
/**
 * systemone 外部模型离线对照（单入口）：认知判分 / 分诊 v1 / 分诊 v2。
 *
 * 三者都只读真实落库状态或样本文件，不写库；端点与凭证走环境变量（`SYSTEMONE_*`）。
 * - `--eval=cognition`：语义判分对照（`--pick=sample|checkpoint|all`，样本文件默认在系统临时目录）；
 * - `--eval=triage`：分诊 v1（全 60 例）；
 * - `--eval=triage-v2`：分诊 v2（`--variant=biased|flat`，`--analyze` 重放不发请求）。
 *
 * 用 `--eval=` 而不是 `--mode=`：`cognition` 自身原本就用 `--mode` 选工况，保留这个叫法会撞名。
 *
 * 用法（backend 目录）：
 *   npx ts-node --transpile-only tools/experiments/eval-systemone.ts --eval=cognition [--pick=sample|checkpoint|all]
 *   npx ts-node --transpile-only tools/experiments/eval-systemone.ts --eval=triage [--limit=5] [--delay=1500]
 *   npx ts-node --transpile-only tools/experiments/eval-systemone.ts --eval=triage-v2 [--variant=biased] [--analyze]
 */
import 'dotenv/config';
import { main as runCognition } from './eval-systemone/cognition';
import { main as runTriage } from './eval-systemone/triage';
import { main as runTriageV2 } from './eval-systemone/triage-v2';

function arg(name: string): string | null {
  const hit = process.argv.find((item) => item.startsWith(`--${name}=`) && !item.startsWith('--eval='));
  return hit ? hit.slice(name.length + 3) : null;
}

const EVALS = ['cognition', 'triage', 'triage-v2'];

async function main(): Promise<void> {
  const target = arg('eval');
  if (!target || !EVALS.includes(target)) {
    console.error(`用法：npx ts-node --transpile-only tools/experiments/eval-systemone.ts --eval=${EVALS.join('|')}`);
    console.error('  cognition 语义判分对照（--pick=sample|checkpoint|all）');
    console.error('  triage    分诊 v1（全 60 例）');
    console.error('  triage-v2 分诊 v2（--variant / --analyze）');
    process.exitCode = 1;
    return;
  }
  if (target === 'cognition') return runCognition();
  if (target === 'triage') return runTriage();
  return runTriageV2();
}

main().catch((error) => {
  console.error('[eval-systemone] 失败', error);
  process.exitCode = 1;
});