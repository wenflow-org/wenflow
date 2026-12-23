import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GOAL_STARTERS } from '../goal-conversation/useGoalScenes';

/** 学习台空态与目标规划入口共用同一份 starter：只收持续学习 / 认知升级主题。 */
const here = dirname(fileURLToPath(import.meta.url));
const sceneSource = readFileSync(resolve(here, '../goal-conversation/useGoalScenes.ts'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');
const dashboard = readFileSync(resolve(here, '../V2Dashboard.vue'), 'utf8');

describe('目标规划 starter case 口径', () => {
  it('三条 starter 是持续学习 / 认知升级主题，不是一次性任务', () => {
    expect(GOAL_STARTERS.map((s) => s.text)).toEqual([
      '系统训练逻辑与论证分析',
      '认识行为经济学与认知偏差',
      '建立概率与贝叶斯思维',
    ]);
    for (const s of GOAL_STARTERS) {
      expect(s.seed).toMatch(/长期|持续|几个月|系统/);
      expect(`${s.text}${s.seed}`).not.toMatch(/Excel|表格|开车|驾照|驾考|美术|绘画|摄影/);
    }
  });

  it('候选池同样不收录一次性任务 / 物理技能', () => {
    expect(sceneSource).not.toMatch(/Excel|表格|开车|驾照|驾考|美术|绘画|摄影/);
  });

  it('学习台与目标规划入口共用同一份 starter，避免两处文案漂移', () => {
    expect(dashboard).toContain("import { GOAL_STARTERS } from './goal-conversation/useGoalScenes';");
    expect(dashboard).toContain('const examples = GOAL_STARTERS;');
  });
});
