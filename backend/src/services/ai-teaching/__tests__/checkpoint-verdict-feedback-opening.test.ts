/**
 * 检查点判错反馈：裁决口径结构守卫（2026-12-08 收口，2026-12-15 适配结构化规则）。
 *
 * 只锁结构：`controls.checkpointVerdict` 条件规则存在，且编译产物带条件标记、正文与 core 同文。
 * 提示词正文措辞不再逐字断言。
 */
import { compileCoreFile } from '../../prompt-lab/core-compiler';
import { loadCoreFile, type CoreStructuredRule } from '../../prompt-lab/core-file-loader';

const core = loadCoreFile('teaching-turn')?.core;
if (!core) throw new Error('无法加载 prompts/core/teaching-turn.yaml');
const MD = compileCoreFile(core, { coreVersion: core.coreVersion }).prompt;

/** 取编译产物里承载 `controls.checkpointVerdict` 的那一条 */
function compiledVerdictRule(text: string): string {
  const line = text.split('\n').find((l) => l.includes('controls.checkpointVerdict'));
  if (!line) throw new Error('找不到 controls.checkpointVerdict 规则');
  return line;
}

function isStructuredRule(entry: unknown): entry is CoreStructuredRule {
  return typeof entry === 'object' && entry !== null && typeof (entry as CoreStructuredRule).when === 'string';
}

describe('检查点判错反馈：裁决口径结构守卫', () => {
  const coreRule = [...core.rules, ...core.constraints].find(
    (entry) => isStructuredRule(entry) && entry.when === 'controls.checkpointVerdict'
  ) as CoreStructuredRule | undefined;
  const mdRule = compiledVerdictRule(MD);

  it('core 里声明了 controls.checkpointVerdict 结构化条件规则', () => {
    expect(coreRule).toBeDefined();
    expect(coreRule?.text).toBeTruthy();
  });

  it('规则真的编译进运行时 prompt（条件标记 + 正文同文）', () => {
    expect(mdRule).toContain('〔when:controls.checkpointVerdict');
    if (coreRule?.scope) {
      expect(mdRule).toContain(`scope:${coreRule.scope}`);
    }
    expect(mdRule).toContain(coreRule!.text);
  });
});
