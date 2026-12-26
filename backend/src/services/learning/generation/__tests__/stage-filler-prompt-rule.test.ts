/**
 * R8-1 收尾刷课（同题复读）提示词规则 + filler 观测契约。
 *
 * 只锁结构：规则名必须真的编译进运行时 prompt，且规则编号连续（不跳号、不夹塞）。
 * 不再逐字锁「宁可少给 / 本阶段先覆盖主干 / 最多 1 节」等句式——规则措辞可随瘦身改写。
 * 边界一致性仍由下方 detectStageFiller 的行为用例守住。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { loadPromptFile } from '../../../../composers/prompt-files/loader';
import { detectStageFiller, titleSimilarity } from '../stage-filler';

// 本文件位于 backend/src/services/learning/generation/__tests__/ → 仓库根上溯 6 层
const REPO_ROOT = path.resolve(__dirname, '../../../../../..');
const read = (p: string) => fs.readFileSync(path.join(REPO_ROOT, p), 'utf8');
const CORE = read('prompts/core/path-task-design.yaml');
const MD = loadPromptFile('skill:path-task-design')?.systemPrompt ?? '';

const RULE_ANCHOR = '同阶段相邻两课不得「同动作换材料」';

describe('R8-1 同动作复读禁令：提示词规则已编译进产物', () => {
  it('core yaml 含规则，且编译进运行时 prompt', () => {
    expect(CORE).toContain(RULE_ANCHOR);
    expect(MD).toContain(RULE_ANCHOR);
  });

  it('规则带编号且全表连续（不锁死具体序号）', () => {
    const line = MD.split('\n').find((l) => l.includes(RULE_ANCHOR)) || '';
    expect(/^\d+\./.test(line.trimStart())).toBe(true);
    const nums = [...MD.matchAll(/^(\d+)\.\s/gm)].map((m) => Number(m[1]));
    expect(nums.length).toBeGreaterThanOrEqual(7);
    expect(nums.every((n, i) => n === i + 1)).toBe(true);
  });

  it('补课调用规则同样编译进产物且带编号', () => {
    expect(CORE).toContain('补课调用');
    expect(MD).toContain('补课调用');
    const line = MD.split('\n').find((l) => /^\d+\./.test(l.trimStart()) && l.includes('补课调用')) || '';
    expect(/^\d+\./.test(line.trimStart())).toBe(true);
  });
});

describe('R8-1 与 detectStageFiller 的边界一致', () => {
  it('逐字复读 6 次（school-31 实证形态）→ 检测器抓到', () => {
    const tasks = [
      '串联电路路径判断与电学计算',
      '串联电路路径判断与电学计算',
      '串联电路路径判断与电学计算',
      '并联电路路径判断与电学计算',
      '并联电路路径判断与电学计算',
      '串联并联电功率计算的综合自测与查漏',
      '串联并联电功率计算的综合自测与查漏',
      '串联并联电功率计算的综合自测与查漏',
      '串联并联电功率计算的综合自测与查漏',
      '串联并联电功率计算的综合自测与查漏',
      '串联并联电功率计算的综合自测与查漏',
      '串联并联电功率计算的综合自测与查漏',
    ];
    const report = detectStageFiller(tasks.map((title) => ({ title })));
    expect(report.duplicatePairs.length).toBeGreaterThan(0);
    // 逐字相同的标题相似度必须 =1
    expect(titleSimilarity(tasks[5], tasks[6])).toBe(1);
  });

  it('同对象成对课（回补→重推）不误报——与提示词「第二遍合法」一致', () => {
    const tasks = [
      '回补三角函数的定义与基本性质',
      '合上书重推三角函数典型例题',
      '回补数列的定义与通项公式推导',
      '合上书重推数列典型例题',
    ];
    const report = detectStageFiller(tasks.map((title) => ({ title })));
    expect(report.duplicatePairs).toEqual([]);
  });

  it('提示词禁令比检测器更严：检测器放行的第二遍，提示词仍要求必须有新增量', () => {
    // 「回补→重推」相似度约 0.63 < 0.7 阈值 → 检测器不报；这正是提示词要管的区间
    const sim = titleSimilarity('回补三角函数的定义与基本性质', '合上书重推三角函数典型例题');
    expect(sim).toBeLessThan(0.7);
    // 收口课规则仍要求综合实战（无提示条件下连续应用到带陷阱的新例）
    expect(CORE).toContain('综合实战');
  });
});