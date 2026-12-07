/**
 * 检查点判错反馈的**结构**守卫（2026-12-07 收口）。
 *
 * 只锁两件事：
 * ① 「检查点作答的代码裁决」规则存在，且真的编译进运行时 prompt（yaml 与编译输出同文）；
 * ② 规则里仍保留「第一句先给裁决」这一硬口径。
 *
 * 不再逐字锁反例台词（「你说得对 / 等一下，我帮你捋清楚」）与段落级措辞：这些是提示词素材，
 * 改写或删例不应让测试变红；真实行为由 checkpoint-feedback-guard 的确定性改写与离线评审覆盖。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { compileCoreFile } from '../../prompt-lab/core-compiler';
import { loadCoreFile } from '../../prompt-lab/core-file-loader';

// 本文件位于 backend/src/services/ai-teaching/__tests__/ → 仓库根上溯 5 层
const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const CORE = fs.readFileSync(path.join(REPO_ROOT, 'prompts/core/teaching-turn.yaml'), 'utf8');
const loadedCore = loadCoreFile('teaching-turn');
if (!loadedCore?.core) throw new Error('无法加载 prompts/core/teaching-turn.yaml');
const MD = compileCoreFile(loadedCore.core, { coreVersion: loadedCore.core.coreVersion }).prompt;

/** 取源码/编译产物里承载「检查点作答的代码裁决」的那一条 */
function verdictRule(text: string): string {
  const line = text.split('\n').find((l) => l.includes('检查点作答的**代码裁决**'));
  if (!line) throw new Error('找不到「检查点作答的代码裁决」规则');
  return line;
}

describe('检查点判错反馈：裁决口径结构守卫', () => {
  const coreRule = verdictRule(CORE);
  const mdRule = verdictRule(MD);

  it('规则真的编译进运行时 prompt（同一行、同一口径）', () => {
    expect(coreRule).toContain('第一句');
    expect(mdRule.replace(/^\s*-\s*/, '').trimEnd()).toBe(coreRule.replace(/^\s*-\s*/, '').trimEnd());
  });

  it('规则仍要求先给裁决、再解释', () => {
    expect(coreRule).toContain('裁决');
    expect(coreRule).toContain('第一句');
  });
});