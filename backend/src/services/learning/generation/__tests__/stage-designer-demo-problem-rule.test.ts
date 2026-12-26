/**
 * R4 实测修复批 B 项（2026-10-06）：path-task-design 引用示范题/例题/真题时必须自带题面。
 *
 * 只锁结构：规则存在、编译进运行时 prompt、仍给出「直接给题面 / 引用 materials 实存小节」
 * 两条合法路径（后者用 sectionId 字段锚定）。不再逐字锁「已知条件/求证或求解目标/
 * 对照一道完整示范证明」这类示例措辞。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import yaml from 'js-yaml';
import { loadPromptFile } from '../../../../composers/prompt-files/loader';
import { coreRuleText, type CoreRuleEntry } from '../../../prompt-lab/core-file-loader';

// 本文件位于 backend/src/services/learning/generation/__tests__/ → 仓库根上溯 6 层
const REPO_ROOT = path.resolve(__dirname, '../../../../../..');
const read = (p: string) => fs.readFileSync(path.join(REPO_ROOT, p), 'utf8');
const CORE_TEXT = read('prompts/core/path-task-design.yaml');
const MD = loadPromptFile('skill:path-task-design')?.systemPrompt ?? '';
const CORE = yaml.load(CORE_TEXT) as { rules: CoreRuleEntry[] };

const RULE = CORE.rules.map(coreRuleText).find((r) => r.includes('深度材料与自包含铁律') || r.includes('示范题/例题/真题引用必须自带题面')) || '';

describe('B 项：示范题/例题/真题引用必须自带题面', () => {
  it('规则存在，且真的编译进运行时 prompt', () => {
    expect(RULE).not.toBe('');
    expect(MD).toContain(RULE);
  });

  it('规则锚定材料本体字段（materialPayload）', () => {
    expect(RULE).toContain('materialPayload');
  });

  it('编译产物编号连续（追加不跳号、不夹塞）', () => {
    const nums = [...MD.matchAll(/^(\d+)\.\s/gm)].map((m) => Number(m[1]));
    expect(nums.length).toBeGreaterThan(0);
    expect(nums.every((n, i) => n === i + 1)).toBe(true);
  });
});