/**
 * teaching-turn「文本可观测」规则的结构守卫（2026-12-07 收口）。
 *
 * 只锁两件事：
 * ① 规则确实编译进运行时 prompt（改 yaml 忘同步 = 空改）；
 * ② 已退役的演示型动作「做给我看」不得回潮（2026-10-06 实测的离线动作修复）。
 *
 * 不再逐字锁反例清单（「对着镜子念一遍 / 用手比划 / 写在纸上」）——那些是提示词素材，
 * 换一种写法或补新例子不应让测试变红；教学口径由提示词自身与离线评审负责。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import yaml from 'js-yaml';
import { loadPromptFile } from '../../../composers/prompt-files/loader';
import { coreRuleText, type CoreRuleEntry } from '../../../services/prompt-lab/core-file-loader';

// 本文件位于 backend/src/skills/teaching-turn/__tests__/ → 仓库根上溯 5 层
const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const CORE_TEXT = fs.readFileSync(path.join(REPO_ROOT, 'prompts/core/teaching-turn.yaml'), 'utf8');
const MD = loadPromptFile('skill:teaching-turn')?.systemPrompt ?? '';
const CORE = yaml.load(CORE_TEXT) as { rules: CoreRuleEntry[] };

const TEXT_PRIMARY_RULE = CORE.rules.map(coreRuleText).find((r) => r.includes('当前课堂以**文本为主**')) || '';

describe('teaching-turn 文本可观测规则（结构守卫）', () => {
  it('文本为主规则确实编译进运行时 prompt', () => {
    expect(TEXT_PRIMARY_RULE).not.toBe('');
    expect(MD).toContain(TEXT_PRIMARY_RULE);
  });

  it('已退役的演示型动作「做给我看」不得回潮', () => {
    expect(CORE_TEXT).not.toContain('做给我看');
    expect(MD).not.toContain('做给我看');
  });

  it('md 规则编号连续（编辑不跳号、不夹塞）', () => {
    const nums = [...MD.matchAll(/^(\d+)\.\s/gm)].map((m) => Number(m[1]));
    expect(nums.length).toBeGreaterThan(0);
    expect(nums.every((n, i) => n === i + 1)).toBe(true);
  });
});