/**
 * 严格校验激活基线门禁（prompts:strict-activation:check）
 *
 * 目的：把「哪些 skill 在严格 schema 路径上、哪些在宽容路径上、为什么」固化成显式基线。
 * 任何 skill 的激活态变化都必须 `--update-baseline` 认领并进 PR review，不允许再出现
 * 「一次提示词重构静默打开严格校验、重试率次日翻倍」这种无人察觉的漂移（2026-12-07 实证）。
 *
 * 判据来源与运行时完全同一份：`resolveStrictSchemaActivation()`（skill-output-validator）。
 *
 * 用法：
 *   npm run prompts:strict-activation:check            # 报告/校验（漂移即退出码 1）
 *   npm run prompts:strict-activation:check -- --update-baseline   # 显式认领（diff 进 PR）
 */
import * as fs from 'fs';
import * as path from 'path';
import { scanCoreFiles } from '../services/prompt-lab/core-file-loader';
import { resolveStrictSchemaActivation } from '../services/skill-registry/skill-output-validator';
import {
  diffStrictActivation,
  formatStrictActivationDrift,
  type StrictActivationInventory,
} from '../services/prompt-lab/strict-activation';

const TAG = '[strict-activation]';
// __dirname 锚定：backend/src/scripts → 仓库根（与 check-retired-skill-lists 同口径）
const REPO_ROOT = path.resolve(__dirname, '../../..');
const BASELINE_PATH = path.join(REPO_ROOT, 'prompts/core/_strict-activation-baseline.json');

function buildInventory(): StrictActivationInventory {
  const { files } = scanCoreFiles();
  const entries = files.map((core) => {
    const activation = resolveStrictSchemaActivation(core.fields);
    return [core.skillId, { active: activation.active, blocking: activation.blocking }] as const;
  });
  // 按 skillId 排序：目录读取顺序在不同平台不稳定，基线文件必须可逐字节复现
  return Object.fromEntries([...entries].sort((a, b) => a[0].localeCompare(b[0]))) as StrictActivationInventory;
}

function readBaseline(): StrictActivationInventory | null {
  try {
    return JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8')) as StrictActivationInventory;
  } catch {
    return null;
  }
}

function main(): void {
  const current = buildInventory();

  if (process.argv.includes('--update-baseline')) {
    fs.writeFileSync(BASELINE_PATH, `${JSON.stringify(current, null, 2)}\n`, 'utf8');
    const activeCount = Object.values(current).filter((entry) => entry.active).length;
    console.log(`${TAG} 已更新激活基线：${BASELINE_PATH}（${Object.keys(current).length} 个 skill，严格路径 ${activeCount} 个）`);
    return;
  }

  const baseline = readBaseline();
  if (!baseline) {
    console.error(`${TAG} FAIL：基线缺失或不可解析 → ${BASELINE_PATH}`);
    console.error(`${TAG}   跑 npm run prompts:strict-activation:check -- --update-baseline 生成（显式认领，diff 会进 PR）`);
    process.exitCode = 1;
    return;
  }

  const drift = diffStrictActivation(baseline, current);
  if (drift.length > 0) {
    for (const line of formatStrictActivationDrift(drift)) console.error(`${TAG} ${line}`);
    console.error(`${TAG} FAIL：严格校验激活态较基线漂移（${drift.length} 个 skill）。`);
    console.error(`${TAG}   若为有意变更：npm run prompts:strict-activation:check -- --update-baseline，并在 PR 说明字段声明为何与提示词正文对齐。`);
    process.exitCode = 1;
    return;
  }

  const activeCount = Object.values(current).filter((entry) => entry.active).length;
  console.log(
    `${TAG} OK：${Object.keys(current).length} 个 skill / 严格路径 ${activeCount} 个，与基线一致`,
  );
}

if (require.main === module) {
  main();
}
