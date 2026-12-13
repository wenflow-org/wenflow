// @vitest-environment node
/**
 * vlab.ts 纯逻辑测试：会话推进阶段映射 / 卡顿判定 / 运行历史窗口常量
 * （质量徽章提取 extractQuality 已随裁判独立面移除，2026-09-27）
 */
import { describe, expect, it } from 'vitest';
import {
  sessionStageIndex,
  stallState,
  latestRunTs,
  VLAB_STAGES,
  VLAB_STAGE_LABELS,
  VLAB_STALL_MINUTES,
  STORY_RUN_RECENT_N,
  RUNS_TAB_WINDOW,
  FRICTION_OPTIONS,
  frictionLabel,
} from '../vlab';

describe('vlab.FRICTION_OPTIONS（学生对抗度的唯一中文词表）', () => {
  /* 2026-10-26：同一个后端枚举在启动弹层（无摩擦 / 压力测试）与提示词试跑（配合 / 极端）
     是两套词，被读成两个参数。词表收在 vlab.ts，启动弹层 / 提示词试跑 / 画像页默认难度共用。 */
  it('五档中文词与后端枚举一一对应', () => {
    expect(FRICTION_OPTIONS.map((o) => o.value)).toEqual(['none', 'low', 'normal', 'high', 'stress_test']);
    expect(FRICTION_OPTIONS.map((o) => o.label)).toEqual(['配合', '犹豫', '正常', '难缠', '极端']);
  });

  it('frictionLabel：已知值给中文，未知/空回退「正常」', () => {
    expect(frictionLabel('none')).toBe('配合');
    expect(frictionLabel('stress_test')).toBe('极端');
    expect(frictionLabel('')).toBe('正常');
    expect(frictionLabel(null)).toBe('正常');
    expect(frictionLabel('unknown')).toBe('正常');
  });
});

describe('vlab.sessionStageIndex（V2 阶段映射：Goal→Path→Learn→Wrapup）', () => {
  it('后端 currentStage 原文归一为四段下标', () => {
    expect(sessionStageIndex('goal')).toBe(0);
    expect(sessionStageIndex('path')).toBe(1);
    expect(sessionStageIndex('teaching')).toBe(2);
    expect(sessionStageIndex('learn')).toBe(2);
    expect(sessionStageIndex('wrapup')).toBe(3);
    expect(sessionStageIndex('Wrapup')).toBe(3);
  });

  it('无法识别 → -1（不点亮任何段）', () => {
    expect(sessionStageIndex('')).toBe(-1);
    expect(sessionStageIndex(undefined)).toBe(-1);
    expect(sessionStageIndex(null)).toBe(-1);
    expect(sessionStageIndex('whatever')).toBe(-1);
  });

  it('VLAB_STAGES 与标签一一对应', () => {
    expect(VLAB_STAGES).toEqual(['goal', 'path', 'learn', 'wrapup']);
    expect(VLAB_STAGE_LABELS.goal).toBe('目标');
    expect(VLAB_STAGE_LABELS.learn).toBe('学习');
  });
});

describe('vlab.stallState（V2 卡顿高亮：运行中且久无事件）', () => {
  const now = new Date('2026-08-13T12:00:00').getTime();

  it('非运行中会话 → 永不标记卡顿', () => {
    expect(stallState({ status: 'completed', updatedAt: '2026-08-13T11:00:00' }, now)).toEqual({ stalled: false, idleMins: 0 });
    expect(stallState(null, now)).toEqual({ stalled: false, idleMins: 0 });
    expect(stallState({ status: 'running', updatedAt: '' }, now)).toEqual({ stalled: false, idleMins: 0 });
  });

  it('运行中且刚有事件 → 不卡顿', () => {
    const s = stallState({ status: 'running', updatedAt: '2026-08-13T11:59:00' }, now);
    expect(s).toEqual({ stalled: false, idleMins: 1 });
  });

  it('运行中且超过 VLAB_STALL_MINUTES 无事件 → 疑似卡顿', () => {
    const s = stallState({ status: 'running', updatedAt: '2026-08-13T11:30:00' }, now);
    expect(s.stalled).toBe(true);
    expect(s.idleMins).toBe(30);
  });

  it('updatedAt 缺失回退 createdAt', () => {
    const s = stallState({ status: 'running', createdAt: '2026-08-13T11:50:00' }, now);
    expect(s.idleMins).toBe(10);
  });

  it('阈值常量 ≥ 1 分钟（可配置性锚点）', () => {
    expect(VLAB_STALL_MINUTES).toBe(5);
  });
});

describe('vlab.运行历史去重窗口（D1）', () => {
  it('故事卡 = 最近 3 条摘要；运行 tab = 全量窗口 50', () => {
    expect(STORY_RUN_RECENT_N).toBe(3);
    expect(RUNS_TAB_WINDOW).toBe(50);
  });
});

describe('vlab.latestRunTs', () => {
  it('updatedAt 优先，createdAt 兜底，非法 → 0', () => {
    expect(latestRunTs({ updatedAt: '2026-08-13T10:00:00', createdAt: '2026-08-13T09:00:00' })).toBe(new Date('2026-08-13T10:00:00').getTime());
    expect(latestRunTs({ createdAt: '2026-08-13T09:00:00' })).toBe(new Date('2026-08-13T09:00:00').getTime());
    expect(latestRunTs(null)).toBe(0);
    expect(latestRunTs({ updatedAt: 'nope' })).toBe(0);
  });
});
