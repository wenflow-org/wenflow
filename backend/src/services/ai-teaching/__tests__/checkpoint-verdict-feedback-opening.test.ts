/**
 * 检查点判错反馈：裁决口径结构守卫（2026-12-08 收口）。
 *
 * 只锁结构：`controls.checkpointVerdict` 条件规则存在，且编译产物与 core 同文。
 * 提示词正文措辞不再逐字断言。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { compileCoreFile } from '../../prompt-lab/core-compiler';
import { loadCoreFile } from '../../prompt-lab/core-file-loader';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const CORE = fs.readFileSync(path.join(REPO_ROOT, 'prompts/core/teaching-turn.yaml'), 'utf8');
const loadedCore = loadCoreFile('teaching-turn');
if (!loadedCore?.core) throw new Error('无法加载 prompts/core/teaching-turn.yaml');
const MD = compileCoreFile(loadedCore.core, { coreVersion: loadedCore.core.coreVersion }).prompt;

/** 取源码/编译产物里承载 `controls.checkpointVerdict` 的那一条 */
function verdictRule(text: string): string {
  const line = text.split('\n').find((l) => l.includes('controls.checkpointVerdict'));
  if (!line) throw new Error('找不到 controls.checkpointVerdict 规则');
  return line;
}

describe('检查点判错反馈：裁决口径结构守卫', () => {
  const coreRule = verdictRule(CORE);
  const mdRule = verdictRule(MD);

  it('规则真的编译进运行时 prompt（同一行、同一口径）', () => {
    expect(mdRule.replace(/^\s*-\s*/, '').trimEnd()).toBe(coreRule.replace(/^\s*-\s*/, '').trimEnd());
  });

  it('规则只在 controls.checkpointVerdict 提供时生效', () => {
    expect(coreRule).toContain('〔when:controls.checkpointVerdict〕');
  });
});