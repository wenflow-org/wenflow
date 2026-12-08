/* eslint-disable no-console -- 一次性离线评测 CLI */
/**
 * goal 资料评测套件（单入口，真实检索 / 嵌入 / 模型）：gate / ingest / packing / retrieval / answerability。
 *
 * 五个视角共用同一份语料缓存（`doc/local/GOAL-MATERIAL-EVAL-2026-10-18/corpus.json`），
 * 所以**先跑 retrieval 的 fetch 阶段**再跑其它：缺缓存时各阶段会显式报错并提示先抓语料。
 * - `--mode=retrieval`：抓语料（磁盘缓存）+ 切分诊断 + 检索/重排评测（`--stage=fetch|chunk|retrieval|all`）；
 * - `--mode=ingest`：把抓到的语料走真实 ingest 链落库，看分类与产物；
 * - `--mode=packing`：资料打包（同一批探针，只取锚点，不检索）；
 * - `--mode=answerability`：召回块里到底有没有答案（相对「能不能召回金标块」的下一步）；
 * - `--mode=gate`：资料门（判据启发式，配独立模型裁判）。
 *
 * 全部不写用户数据；产物落 `doc/local/`（不进仓库）。
 *
 * 用法（backend 目录）：
 *   npx ts-node --transpile-only src/scripts/eval-goal-material.ts --mode=retrieval [--stage=fetch|chunk|retrieval|all]
 *   npx ts-node --transpile-only src/scripts/eval-goal-material.ts --mode=ingest
 *   npx ts-node --transpile-only src/scripts/eval-goal-material.ts --mode=packing
 *   npx ts-node --transpile-only src/scripts/eval-goal-material.ts --mode=answerability
 *   npx ts-node --transpile-only src/scripts/eval-goal-material.ts --mode=gate [--judge=alibaba]
 */
import 'dotenv/config';
import { main as runGate } from './eval-goal-material/gate';
import { main as runIngest } from './eval-goal-material/ingest';
import { main as runPacking } from './eval-goal-material/packing';
import { main as runRetrieval } from './eval-goal-material/retrieval';
import { main as runAnswerability } from './eval-goal-material/answerability';

function arg(name: string): string | null {
  const hit = process.argv.find((item) => item.startsWith(`--${name}=`) && !item.startsWith('--mode='));
  return hit ? hit.slice(name.length + 3) : null;
}

const MODES = ['gate', 'ingest', 'packing', 'retrieval', 'answerability'];

async function main(): Promise<void> {
  const mode = arg('mode');
  if (!mode || !MODES.includes(mode)) {
    console.error(`用法：npx ts-node --transpile-only src/scripts/eval-goal-material.ts --mode=${MODES.join('|')}`);
    console.error('  retrieval     抓语料 + 切分诊断 + 检索/重排评测（其余模式依赖它的语料缓存）');
    console.error('  ingest        语料走真实 ingest 链落库');
    console.error('  packing       资料打包（只取锚点，不检索）');
    console.error('  answerability 召回块里有没有答案');
    console.error('  gate          资料门判据 + 独立模型裁判');
    process.exitCode = 1;
    return;
  }
  if (mode === 'gate') return runGate();
  if (mode === 'ingest') return runIngest();
  if (mode === 'packing') return runPacking();
  if (mode === 'retrieval') return runRetrieval();
  return runAnswerability();
}

main().catch((error) => {
  console.error('[eval-goal-material] 失败:', error instanceof Error ? error.stack : String(error));
  process.exitCode = 1;
});