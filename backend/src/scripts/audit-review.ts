/**
 * 复习审计（只读 CLI 单入口）：闭环参数回看 / 选点质量回看。
 *
 * - `--mode=loop`：每日负担上限、排队消化天数、明日预告、成功率；同时把「读计划不写账本」
 *   「预算不被突破」等不变量钉在真实数据上（有不变量失败时退出码 1）。
 * - `--mode=quality`：可提取性后悔 / 到期覆盖 / 概念覆盖熵 / 交错代理 / 复习结果分布 / 额度利用。
 *
 * 两者都不写库、不迁移、不调 LLM；质量口径是观测性结论，不能读成因果。
 *
 * 用法：
 *   npx ts-node --transpile-only src/scripts/audit-review.ts --mode=loop [--limit=5] [--user=<ID>]
 *   npx ts-node --transpile-only src/scripts/audit-review.ts --mode=quality [--days=30] [--userId=<id>] [--json]
 */
import 'dotenv/config';
import prisma from '../config/database';
import { runLoop } from './audit-review/loop';
import { runQuality } from './audit-review/quality';

function arg(name: string): string | null {
  const hit = process.argv.find((item) => item.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
}

const MODES = ['loop', 'quality'];

async function main(): Promise<void> {
  const mode = arg('mode');
  if (!mode || !MODES.includes(mode)) {
    console.error(`用法：npx ts-node --transpile-only src/scripts/audit-review.ts --mode=${MODES.join('|')}`);
    console.error('  loop    复习闭环参数回看（不变量失败时退出码 1）');
    console.error('  quality 复习选点质量回看（观测性）');
    process.exitCode = 1;
    return;
  }
  if (mode === 'loop') return runLoop();
  return runQuality();
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });