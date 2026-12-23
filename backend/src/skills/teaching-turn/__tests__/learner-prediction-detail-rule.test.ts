/**
 * P1-13（LP-1）：learnerPrediction 的自由描述字段必须进入 teaching-turn 提示词。
 *
 * 只锁结构：
 * ① 规则点名 toneDetail / depthDetail（字段契约，不是措辞）；
 * ② 规则真的编译进运行时 prompt（core→md 同文）；
 * ③ md 规则编号连续（不硬编码某一条的编号）。
 *
 * 不再逐字锁「即使 stallRisk < 0.7 / 反复卡壳 / 不要因为句尾带较顺畅…」这类句子——
 * 具体判据的措辞可以随提示词瘦身改写。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import yaml from 'js-yaml';
import { loadPromptFile } from '../../../composers/prompt-files/loader';
import { coreRuleText, isStructuredCoreRule, type CoreRuleEntry } from '../../../services/prompt-lab/core-file-loader';

// 本文件位于 backend/src/skills/teaching-turn/__tests__/ → 仓库根上溯 5 层
const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const read = (p: string) => fs.readFileSync(path.join(REPO_ROOT, p), 'utf8');
const CORE_TEXT = read('prompts/core/teaching-turn.yaml');
const MD = loadPromptFile('skill:teaching-turn')?.systemPrompt ?? '';
const CORE = yaml.load(CORE_TEXT) as { rules: CoreRuleEntry[] };

const MATCHED = CORE.rules.find((r) =>
  isStructuredCoreRule(r) ? r.when.includes('scenario.learnerPrediction') : r.includes('scenario.learnerPrediction')
);
const RULE = MATCHED ? coreRuleText(MATCHED) : '';

describe('P1-13：learnerPrediction 自由描述字段契约', () => {
  it('core yaml：规则点名 toneDetail/depthDetail 字段', () => {
    expect(RULE).not.toBe('');
    expect(RULE).toContain('toneDetail');
    expect(RULE).toContain('depthDetail');
  });

  it('规则真的编译进运行时 prompt（core→md 同文）', () => {
    expect(MD).toContain(RULE);
  });

  it('md 规则编号连续（编辑不跳号、不夹塞）', () => {
    const nums = [...MD.matchAll(/^(\d+)\.\s/gm)].map((m) => Number(m[1]));
    expect(nums.length).toBeGreaterThan(0);
    expect(nums.every((n, i) => n === i + 1)).toBe(true);
  });
});