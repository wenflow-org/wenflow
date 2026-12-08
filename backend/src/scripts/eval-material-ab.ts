/* eslint-disable no-console -- 一次性离线评测 CLI */
/**
 * 资料语义层 A/B 对照（单入口，真实语料）：semantic / path-pack。
 *
 * 两组都是**对照测量**而非门禁（退出码恒 0，结论看打印表），跑在真实长文档/网络资料的临时沙箱副本上，
 * 对真实资料库只读：
 * - `--mode=semantic`：语义层 A/B（有 embed+rerank vs 没有）。
 *     AB-1 brief 输入质量（语义代表采样 vs 头部截断覆盖了多少小节，尤其后半）；
 *     AB-2 课堂章节取回（语义兜底 vs 退回全文开头窗口，谁把课堂要的那一节交给模型）。
 * - `--mode=path-pack`：path 阶段资料包的语义化 A/B（A 现状头部截断 / B 语义 tldr /
 *     C 语义 tldr + 语义要点 / D/E 分层 24·48 点 / G 新链路入库半边 / F 新链路完整版＝生产实现）。
 *
 * 用法（backend 目录）：
 *   npm run material:semantic:ab -- [--docs=12] [--queries=2] [--only=1]
 *   npm run material:ab:path-pack -- [--docs=10]
 */
import 'dotenv/config';
import { main as runSemantic } from './eval-material-ab/semantic';
import { main as runPathPack } from './eval-material-ab/path-pack';

function arg(name: string): string | null {
  const hit = process.argv.find((item) => item.startsWith(`--${name}=`) && !item.startsWith('--mode='));
  return hit ? hit.slice(name.length + 3) : null;
}

const MODES = ['semantic', 'path-pack'];

async function main(): Promise<void> {
  const mode = arg('mode');
  if (!mode || !MODES.includes(mode)) {
    console.error(`用法：npx ts-node --transpile-only src/scripts/eval-material-ab.ts --mode=${MODES.join('|')}`);
    console.error('  semantic  语义层 A/B（brief 输入质量 / 课堂章节取回）');
    console.error('  path-pack path 阶段资料包语义化 A/B（含生产实现对照臂）');
    process.exitCode = 1;
    return;
  }
  if (mode === 'semantic') return runSemantic();
  return runPathPack();
}

main().catch((error) => {
  console.error('[eval-material-ab] 失败:', error);
  process.exitCode = 1;
});