// @vitest-environment node
/**
 * 2026-12-20 P1 槽位归位（frontend 共用口径，C 端左栏 + 管理台右栏）：
 *  - 用户明说动机 → 「学习动机」done；
 *  - 背景经验不再回退 current_baseline.evidence（避免把目标/动机原话当背景）；
 *  - 过往卡点只来自真实 pain_points，空则待补充；
 *  - sessionsLengthSource=default 的 25 分钟不显示为可用时间，走「待补充」。
 */
import { describe, expect, it } from 'vitest';
import {
  buildGoalUnderstandingFields,
  summarizeGoalUnderstanding,
  type GoalUnderstandingField,
} from '../goalUnderstanding';

type FieldKey = 'real_problem' | 'motivation' | 'background_experience' | 'pain_points' | 'time_horizon' | 'time_per_session' | 'success_criteria';

function field(fields: GoalUnderstandingField[], key: FieldKey): GoalUnderstandingField {
  const hit = fields.find((item) => item.key === key);
  if (!hit) throw new Error(`missing field ${key}`);
  return hit;
}

const base = {
  surface_goal: '想看懂概率报告不被误导',
  real_problem: '如何看懂概率报告里的概率与置信区间，不被数字误导',
  motivation: '想看懂概率报告不被误导',
  background_experience: '会用 Excel 看百分比',
  success_criteria: { observable_result: '能解释常见概率报告的数字口径并识别误导性表达' },
};

describe('goalUnderstanding · 学习动机 / 背景经验 / 过往卡点槽位', () => {
  it('用户明说的动机进「学习动机」并计为 done，不再落空', () => {
    const fields = buildGoalUnderstandingFields(base, { motivation: '想看懂概率报告不被误导' }, 'understanding');
    expect(field(fields, 'motivation')).toMatchObject({ label: '学习动机', value: '想看懂概率报告不被误导', status: 'done' });
  });

  it('没有 motivation 时学习动机是 todo，不会拿目标/背景猜一个', () => {
    const fields = buildGoalUnderstandingFields({ ...base, motivation: undefined }, {}, 'understanding');
    expect(field(fields, 'motivation')).toMatchObject({ value: '', status: 'todo' });
  });

  it('背景经验不回退 current_baseline.evidence：目标/动机原话不会被当成背景经验', () => {
    const u = {
      ...base,
      background_experience: '',
      current_baseline: { level: 'unknown', evidence: '平时看风险评估报告经常被数字误导，想看懂概率报告不被误导' },
    };
    const fields = buildGoalUnderstandingFields(u, {}, 'understanding');
    expect(field(fields, 'background_experience')).toMatchObject({ value: '', status: 'todo' });
    expect(field(fields, 'background_experience').value).not.toContain('概率报告');
  });

  it('背景经验有真实 baseline 经历时按已确认(done)展示，即使派生 level 仍为 unknown', () => {
    const fields = buildGoalUnderstandingFields({
      ...base,
      background_experience: '会用 Excel 看百分比',
      current_baseline: { level: 'unknown', evidence: '平时看报告' },
    }, {}, 'understanding');
    expect(field(fields, 'background_experience')).toMatchObject({ value: '会用 Excel 看百分比', status: 'done' });
  });

  it('R14：看过苏格拉底/柏拉图/尼采短视频展示为具体背景经验并计 done，不再落「由导师为你安排」', () => {
    const u = {
      ...base,
      background_experience: '看过苏格拉底、柏拉图和尼采的短视频',
      current_baseline: { level: 'unknown', evidence: '我平时看过苏格拉底、柏拉图和尼采的短视频' },
      motivation: '想系统了解西方哲学',
      available_resources: { time_per_session: '每天 20 分钟', time_budget: '每天 20 分钟' },
      time_dimensions: { sessionsLengthMin: 20, sessionsLengthSource: 'explicit' },
      success_criteria: { observable_result: '能按时代顺序说清西方哲学主要脉络' },
    };
    const summary = summarizeGoalUnderstanding(u, {}, 'understanding');
    const bg = field(summary.fields, 'background_experience');
    expect(bg).toMatchObject({ value: '看过苏格拉底、柏拉图和尼采的短视频', status: 'done' });
    expect(summary.defaultFields.map((f) => f.key)).toEqual(['success_criteria']);
    expect(summary.defaultFields.map((f) => f.key)).not.toContain('background_experience');
    expect(field(summary.fields, 'time_per_session')).toMatchObject({ value: '每天 20 分钟', status: 'done' });
  });

  it('背景经验为空/只有 unknown 水平 → 不冒充已确认，也不落默认组（todo）', () => {
    const summary = summarizeGoalUnderstanding({
      ...base,
      background_experience: '',
      current_baseline: { level: 'unknown' },
    }, {}, 'understanding');
    expect(field(summary.fields, 'background_experience')).toMatchObject({ value: '', status: 'todo' });
    expect(summary.defaultFields.map((f) => f.key)).not.toContain('background_experience');
  });

  it('过往卡点只展示真实 pain_points；为空则是 todo，不拿目标/动机顶替', () => {
    const empty = buildGoalUnderstandingFields({ ...base, pain_points: undefined }, {}, 'understanding');
    expect(field(empty, 'pain_points')).toMatchObject({ value: '', status: 'todo' });

    const withPain = buildGoalUnderstandingFields({ ...base, pain_points: ['看报告总被百分比绕晕', '分不清置信区间'] }, {}, 'understanding');
    expect(field(withPain, 'pain_points')).toMatchObject({ value: '看报告总被百分比绕晕、分不清置信区间', status: 'done' });
    expect(field(withPain, 'pain_points').value).not.toBe(base.surface_goal);
  });
});

describe('goalUnderstanding · 默认 25 分钟不冒充用户可用时间', () => {
  const defaultUnderstanding = {
    ...base,
    // 旧版本派生残留的「用户事实」文案：即使还在数据里，也不得展示
    available_resources: { time_budget: '每次25分钟', time_per_session: '25分钟' },
    time_dimensions: { sessionsLengthMin: 25, sessionsLengthSource: 'default' },
  };

  it('source=default：可用时间值为空、状态 todo，不出现在 done/default 组', () => {
    const fields = buildGoalUnderstandingFields(defaultUnderstanding, { timePerDay: '每次25分钟' }, 'understanding');
    expect(field(fields, 'time_per_session')).toMatchObject({ label: '可用时间', value: '', status: 'todo' });

    const summary = summarizeGoalUnderstanding(defaultUnderstanding, { timePerDay: '每次25分钟' }, 'understanding');
    expect(summary.doneFields.map((f) => f.key)).not.toContain('time_per_session');
    expect(summary.defaultFields.map((f) => f.key)).not.toContain('time_per_session');
    expect(summary.todoFields.map((f) => f.key)).toContain('time_per_session');
    // 整个面板/摘要不出现「25分钟」这个伪事实
    expect(JSON.stringify(summary)).not.toContain('25分钟');
  });

  it('source=explicit：显式时长正常展示为 done', () => {
    const u = {
      ...base,
      available_resources: { time_per_session: '45分钟', time_budget: '每次45分钟' },
      time_dimensions: { sessionsLengthMin: 45, sessionsLengthSource: 'explicit' },
    };
    const fields = buildGoalUnderstandingFields(u, { timePerDay: '每次45分钟' }, 'understanding');
    expect(field(fields, 'time_per_session')).toMatchObject({ value: '45分钟', status: 'done' });
  });

  it('source=explicit 时优先读主契约路径（available_resources），legacy background 仅兜底', () => {
    const u = {
      ...base,
      background: { available_time: '每天 2 小时' },
      available_resources: { time_per_session: '45分钟' },
      time_dimensions: { sessionsLengthMin: 45, sessionsLengthSource: 'explicit' },
    };
    const fields = buildGoalUnderstandingFields(u, {}, 'understanding');
    expect(field(fields, 'time_per_session').value).toBe('45分钟');
  });

  it('旧数据无 time_dimensions（旧管理员夹具）保持原有 done 展示，不被本次口径误伤', () => {
    const legacy = {
      ...base,
      available_resources: { time_per_session: '25分钟' },
    };
    const fields = buildGoalUnderstandingFields(legacy, {}, 'understanding');
    expect(field(fields, 'time_per_session')).toMatchObject({ value: '25分钟', status: 'done' });
  });

  it('source=default 且只有 background.available_time 的旧数据同样走待补充', () => {
    const u = {
      ...base,
      background: { available_time: '每次 25 分钟' },
      time_dimensions: { sessionsLengthMin: 25, sessionsLengthSource: 'default' },
    };
    const fields = buildGoalUnderstandingFields(u, {}, 'understanding');
    expect(field(fields, 'time_per_session')).toMatchObject({ value: '', status: 'todo' });
  });
});
