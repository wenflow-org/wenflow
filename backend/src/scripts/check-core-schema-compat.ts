/**
 * core 字段契约兼容性门禁（prompts:core-schema:check）
 *
 * 解决的问题：日志与评估数据是**按发布版快照**留下的（`prompt_call_logs.systemPromptVersion`
 * 就是 coreVersion），而字段声明会随开发版本演进。声明面一旦静默变动，会同时坏两头：
 * 老日志按新 schema 重放被判失败、老消费者对着新声明静默读空（2026-12-09 learning_signal 实证）。
 *
 * 判据：把每个 skill 的字段树（路径/基础类型/是否可选/枚举集合）拍成快照，
 * 任何变动必须 `--update-baseline` 显式认领并进 PR；同类变动只允许三档结论：
 *   [安全] 双向兼容 / [需认领] 语义面变了 / [破坏历史] 历史数据会开始判失败
 *
 * 用法：
 *   npm run prompts:core-schema:check                     # 校验（非 safe 漂移即退出码 1）
 *   npm run prompts:core-schema:check -- --update-baseline  # 显式认领（diff 进 PR）
 */
import * as fs from 'fs';
import * as path from 'path';
import { scanCoreFiles } from '../services/prompt-lab/core-file-loader';
import {
  buildSkillSchemaInventory,
  diffFieldSchema,
  formatSchemaDrift,
  summarizeDrift,
  type FieldSchemaInventory,
} from '../services/prompt-lab/core-schema-compat';

const TAG = '[core-schema]';
// __dirname 锚定：backend/src/scripts → 仓库根（与 check-strict-activation 同口径）
const REPO_ROOT = path.resolve(__dirname, '../../..');
const BASELINE_PATH = path.join(REPO_ROOT, 'prompts/core/_field-schema-baseline.json');

function buildInventory(): FieldSchemaInventory {
  const { files } = scanCoreFiles();
  const entries = files
    .map((core) => [core.skillId, buildSkillSchemaInventory(core.fields)] as const)
    // 按 skillId 排序：目录读取顺序在不同平台不稳定，基线文件必须可逐字节复现
    .sort((a, b) => a[0].localeCompare(b[0]));
  return Object.fromEntries(entries) as FieldSchemaInventory;
}

function readBaseline(): FieldSchemaInventory | null {
  try {
    return JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8')) as FieldSchemaInventory;
  } catch {
    return null;
  }
}

function fieldCount(inventory: FieldSchemaInventory): number {
  return Object.values(inventory).reduce((sum, skill) => sum + Object.keys(skill).length, 0);
}

function main(): void {
  const current = buildInventory();

  if (process.argv.includes('--update-baseline')) {
    fs.writeFileSync(BASELINE_PATH, `${JSON.stringify(current, null, 2)}\n`, 'utf8');
    console.log(
      `${TAG} 已更新字段契约基线：${BASELINE_PATH}（${Object.keys(current).length} 个 skill / ${fieldCount(current)} 个字段）`
    );
    console.log(`${TAG}   破坏历史/需认领类变更请在 PR 说明「老日志与老消费者为何不受影响」。`);
    return;
  }

  const baseline = readBaseline();
  if (!baseline) {
    console.error(`${TAG} FAIL：基线缺失或不可解析 → ${BASELINE_PATH}`);
    console.error(`${TAG}   跑 npm run prompts:core-schema:check -- --update-baseline 生成（显式认领，diff 会进 PR）`);
    process.exitCode = 1;
    return;
  }

  const drift = diffFieldSchema(baseline, current);
  if (drift.length === 0) {
    console.log(
      `${TAG} OK：${Object.keys(current).length} 个 skill / ${fieldCount(current)} 个字段，声明面与基线一致`
    );
    return;
  }

  for (const line of formatSchemaDrift(drift)) console.error(`${TAG} ${line}`);
  const summary = summarizeDrift(drift);
  console.error(
    `${TAG} FAIL：字段声明面漂移 ${drift.length} 处（破坏历史 ${summary.breaking} / 需认领 ${summary.review} / 安全 ${summary.safe}）。`
  );
  console.error(
    `${TAG}   若为有意变更：npm run prompts:core-schema:check -- --update-baseline，并在 PR 说明老日志与老消费者如何兼容。`
  );
  process.exitCode = 1;
}

if (require.main === module) {
  main();
}
