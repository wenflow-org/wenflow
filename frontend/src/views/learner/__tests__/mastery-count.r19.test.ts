import { describe, expect, it } from 'vitest';
import { applyMasteredNamesToKnowledgePoints, countMasteredKnowledgePoints } from '../learningKp';

describe('R19 掌握数统一口径（课内 / 完成弹窗 / 学习反馈页共用）', () => {
  it('平台看板 status=mastered 的点计入', () => {
    expect(countMasteredKnowledgePoints([
      { name: 'A', status: 'mastered', progress: 100 },
      { name: 'B', status: 'learning', progress: 80 },
    ])).toBe(1);
  });

  it('契约 independentKcs 按 name / id / kcId 命中（trim + 大小写不敏感），与课内旧 displayMasteredCount 一致', () => {
    const points = [
      { name: '教学方法的学习负担位置决定其适配目标', status: 'learning', progress: 80, kcId: 'kc-1c' },
      { name: '认知层级按目标动词与对象复杂度判定', status: 'learning', progress: 75, id: 'kc-1b' },
    ];
    expect(countMasteredKnowledgePoints(points, { independentKcs: [' 教学方法的学习负担位置决定其适配目标 ', 'kc-1b'] })).toBe(2);
  });

  it('结算 wrapup.progress 已确认掌握的点名（newlyMastered + unchangedMastered）也计入', () => {
    const points = [
      { name: 'A', status: 'learning', progress: 80 },
      { name: 'B', status: 'learning', progress: 80 },
      { name: 'C', status: 'learning', progress: 40 },
    ];
    expect(countMasteredKnowledgePoints(points, { masteredNames: ['A', 'B'] })).toBe(2);
  });

  it('同一课内 2/2 的 R19 本地第 2 课 fixture：两种来源都得到 2/2，不因真值表 mastered=0 变 0/2', () => {
    const points = [
      { name: '教学方法的学习负担位置决定其适配目标', status: 'mastered', progress: 100, kcId: 'kc-1c' },
      { name: '认知层级按目标动词与对象复杂度判定', status: 'mastered', progress: 100, kcId: 'kc-1b' },
    ];
    expect(countMasteredKnowledgePoints(points, { independentKcs: points.map((p) => p.name) })).toBe(2);
    expect(countMasteredKnowledgePoints(points, { masteredNames: points.map((p) => p.name) })).toBe(2);
  });

  it('不认识的证据点名不计入；结果不超过总点数', () => {
    const points = [{ name: 'A', status: 'learning', progress: 10 }];
    expect(countMasteredKnowledgePoints(points, { independentKcs: ['不存在', 'A'] })).toBe(1);
    expect(countMasteredKnowledgePoints([], { independentKcs: ['A'] })).toBe(0);
    expect(countMasteredKnowledgePoints(null as never)).toBe(0);
  });

  it('结算后同步：只升不降、不改入参、无命中保持原值', () => {
    const before = [
      { name: 'A', status: 'learning', progress: 80 },
      { name: 'B', status: 'mastered', progress: 100 },
      { name: 'C', status: 'learning', progress: 40 },
    ];
    const after = applyMasteredNamesToKnowledgePoints(before, [' a ', 'C']);
    expect(after[0]).toMatchObject({ name: 'A', status: 'mastered', progress: 100 });
    expect(after[1]).toMatchObject({ name: 'B', status: 'mastered', progress: 100 });
    expect(after[2]).toMatchObject({ name: 'C', status: 'mastered', progress: 100 });
    // 原数组/原对象不被改写（避免结算副作用污染其它读取方）
    expect(before[0]).toMatchObject({ name: 'A', status: 'learning', progress: 80 });
    const untouched = applyMasteredNamesToKnowledgePoints(before, ['D']);
    expect(untouched).toEqual(before);
  });
});