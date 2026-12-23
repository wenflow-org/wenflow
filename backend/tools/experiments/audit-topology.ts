/**
 * 拓扑审计（只读 CLI 单入口）：编排交接边用量 / 字段运行时命中率。
 *
 * 两者都读 `agent_call_logs` 观测窗口 + 编排 YAML 声明面，用来回答「声明的边到底有没有跑」：
 * - `--mode=handoff`：运行交接边 Top、声明 vs 运行（默认无向配对）、死边候选 / 幽灵边候选，末尾给 GO / NO-GO。
 * - `--mode=field-hit`：字段级运行时命中率（死字段候选）、按 skill / stage 分解。
 *
 * 纯计算在 `services/topology/*`，本目录只做 DB / YAML 读取。只读：不写库、不调 LLM。
 *
 * 用法：
 *   npx ts-node --transpile-only tools/experiments/audit-topology.ts --mode=handoff [--days=30] [--top=15] [--limit=200000] [--json] [--directed]
 *   npx ts-node --transpile-only tools/experiments/audit-topology.ts --mode=field-hit [--days=30] [--skill=<id>] [--stage=<name>] [--limit=200000] [--json]
 */
import 'dotenv/config';
import telemetryPrisma from '../../src/config/telemetry-database';
import { runHandoffEdges } from './audit-topology/handoff-edges';
import { runFieldHitRates } from './audit-topology/field-hit-rates';

function arg(name: string): string | null {
  const hit = process.argv.find((item) => item.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
}

const MODES = ['handoff', 'field-hit'];

async function main(): Promise<void> {
  const mode = arg('mode');
  if (!mode || !MODES.includes(mode)) {
    console.error(`用法：npx ts-node --transpile-only tools/experiments/audit-topology.ts --mode=${MODES.join('|')}`);
    console.error('  handoff   编排交接边用量 + 声明 vs 运行 + GO/NO-GO');
    console.error('  field-hit 字段运行时命中率 / 死字段候选');
    process.exitCode = 1;
    return;
  }
  if (mode === 'handoff') return runHandoffEdges();
  return runFieldHitRates();
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await telemetryPrisma.$disconnect();
  });