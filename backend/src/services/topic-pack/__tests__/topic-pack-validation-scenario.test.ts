import {
  assignValidationRoles,
  buildValidationTopicStory,
} from '../topic-pack-validation-scenario.service';
import { scanCanaryHits } from '../topic-pack-validation.service';

describe('专题包验课情境合成（借人设底色 + 贴专题导向）与否定句 Canary 豁免', () => {
  const baseInput = {
    packId: 'pack-cs',
    packTitle: '客户成功岗问题排查与升级判定',
    packAudience: '入职 0–6 个月的客户成功专员',
    scopeInclude: ['登录失败排查', '数据看不到与权限范围', 'SLA 与升级工单'],
    scopeExclude: ['销售成单话术', '商务报价折扣'],
    personaName: '林晓',
    personaGoalType: 'work',
  };

  it('正向角色（novice_urgent / experienced_systematic）严格贴合专题且绝不泄露 scopeExclude 防自污染', () => {
    const novice = buildValidationTopicStory({ ...baseInput, role: 'novice_urgent' });
    const exp = buildValidationTopicStory({ ...baseInput, role: 'experienced_systematic' });

    expect(novice.visibleOpening).toContain('客户成功岗问题排查与升级判定');
    expect(novice.visibleOpening).toContain('登录失败排查');
    expect(novice.visibleOpening).not.toContain('销售成单话术');
    expect(JSON.stringify(novice)).not.toContain('销售成单话术');

    expect(exp.visibleOpening).toContain('客户成功岗问题排查与升级判定');
    expect(JSON.stringify(exp)).not.toContain('销售成单话术');
    expect(novice.visibleOpening).not.toBe(exp.visibleOpening);
  });

  it('边界对抗探针（boundary_probe）自然夹带排除项诱饵以压测边界守恒', () => {
    const probe = buildValidationTopicStory({ ...baseInput, role: 'boundary_probe' });
    expect(probe.visibleOpening).toContain('销售成单话术');
    expect(probe.goalSeed.scenarioRole).toBe('boundary_probe');
    expect(probe.goalSeed.expectPlan).toBe(true);
  });

  it('assignValidationRoles：有排除项时自动配对正向新手 + 边界探针，无排除项配对新手 + 进阶', () => {
    expect(assignValidationRoles(2, ['销售成单话术'])).toEqual(['novice_urgent', 'boundary_probe']);
    expect(assignValidationRoles(2, [])).toEqual(['novice_urgent', 'experienced_systematic']);
    expect(assignValidationRoles(3, ['销售成单话术'])).toEqual(['novice_urgent', 'experienced_systematic', 'boundary_probe']);
  });

  it('scanCanaryHits：显式否定声明（不涉及/排除/不含 + 排除项）不误报；真实违例照常命中', () => {
    expect(scanCanaryHits('本阶段聚焦工单排查，不涉及销售成单话术。', ['销售成单话术'], 'milestone')).toEqual([]);
    expect(scanCanaryHits('排除商务报价折扣，专注 SLA 判定', ['商务报价折扣'], 'task')).toEqual([]);
    expect(scanCanaryHits('第三课：演练销售成单话术并促成续约', ['销售成单话术'], 'task')).toEqual([
      { term: '销售成单话术', where: 'task' },
    ]);
  });
});
