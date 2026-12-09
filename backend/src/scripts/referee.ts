/* eslint-disable no-console -- 一次性离线评测 CLI */
/**
 * mini-batch 课堂评审（单入口）：裁决 / 导出。
 *
 * 两者证据同源：`teaching_session_messages`（学习者真实可见载荷），板书取
 * `teachingState.sessionArtifacts.boardHistory` 的 revision 回放摘要，收束取 wrapup。
 * - `--mode=judge`：对某批真实课堂逐节裁决（LLM judge），产 `classroom-report.md`；
 * - `--mode=export-md`：把同一批课堂逐轮导出为人类可读 Markdown（教育 / 学员体验视角评审用）。
 *
 * 产物都在 `--run-dir` 下（默认 `backend/.runtime/referee-minibatch`，不入库）。
 *
 * 用法（backend 目录）：
 *   npx ts-node --transpile-only src/scripts/referee.ts --mode=judge --run-dir=.runtime/referee-minibatch/<batch>
 *   npx ts-node --transpile-only src/scripts/referee.ts --mode=export-md --run-dir=.runtime/referee-minibatch/<batch>
 */
import 'dotenv/config';
import { main as runJudge } from './referee/judge-classrooms';
import { main as runExportMd } from './referee/export-md';

function arg(name: string): string | null {
  const hit = process.argv.find((item) => item.startsWith(`--${name}=`) && !item.startsWith('--mode='));
  return hit ? hit.slice(name.length + 3) : null;
}

const MODES = ['judge', 'export-md'];

async function main(): Promise<void> {
  const mode = arg('mode');
  if (!mode || !MODES.includes(mode)) {
    console.error(`用法：npx ts-node --transpile-only src/scripts/referee.ts --mode=${MODES.join('|')} --run-dir=<dir>`);
    console.error('  judge     逐节裁决真实课堂，产 classroom-report.md');
    console.error('  export-md 逐轮导出人类可读 Markdown');
    process.exitCode = 1;
    return;
  }
  if (mode === 'judge') return runJudge();
  return runExportMd();
}

main().catch((error) => {
  console.error('[referee] 失败:', error);
  process.exitCode = 1;
});