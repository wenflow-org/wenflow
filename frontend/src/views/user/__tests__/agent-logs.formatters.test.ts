/**
 * 调用日志格式化字典单测（dayjs 移除后的原生 Date 时间格式化 + 展示映射/空值守卫）。
 */
import { describe, expect, it } from 'vitest';
import {
  AGENT_OPTIONS,
  buildFeedbackPayload,
  formatAgentId,
  formatDate,
  formatDuration,
  formatExportDate,
  formatJson,
  formatTextBlock,
  formatTokenCount,
  getCapabilityType,
  getCapabilityTypeLabel,
  getLogSourceLabel,
  getModelSourceInfo,
  parseMetadata,
  sourceBadgeClass,
  toDiagnosticLog,
} from '../agentLogFormatters';

describe('调用日志：原生 Date 时间格式化（替代 dayjs）', () => {
  it('按本地时区输出 YYYY-MM-DD HH:mm:ss', () => {
    const local = new Date(2026, 10, 11, 9, 5, 7);
    expect(formatDate(local.toISOString())).toBe('2026-11-11 09:05:07');
    expect(formatDate('2026-01-02T03:04:05')).toBe('2026-01-02 03:04:05');
  });

  it('空值与无效时间都返回 -，不显示误导性的「现在」或 Invalid Date', () => {
    expect(formatDate()).toBe('-');
    expect(formatDate(null)).toBe('-');
    expect(formatDate('')).toBe('-');
    expect(formatDate('not-a-date')).toBe('-');
  });

  it('导出文件名日期为本地 YYYYMMDD', () => {
    expect(formatExportDate(new Date(2026, 10, 11))).toBe('20261111');
    expect(formatExportDate(new Date(2026, 0, 2))).toBe('20260102');
    expect(formatExportDate()).toMatch(/^\d{8}$/);
  });
});

describe('调用日志：时长 / Token 空值口径', () => {
  it('Token 有值加千分位，0 保留；空/负数/非有限值统一 -', () => {
    expect(formatTokenCount(1234567)).toBe('1,234,567');
    expect(formatTokenCount(0)).toBe('0');
    expect(formatTokenCount(null)).toBe('-');
    expect(formatTokenCount(undefined)).toBe('-');
    expect(formatTokenCount(-1)).toBe('-');
    expect(formatTokenCount(Number.NaN)).toBe('-');
  });

  it('时长非法值统一 -', () => {
    expect(formatDuration()).toBe('-');
    expect(formatDuration(null)).toBe('-');
    expect(formatDuration(-1)).toBe('-');
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe('-');
    expect(formatDuration(42_000)).toBe('42 秒');
  });
});

describe('调用日志：字典与来源/能力映射', () => {
  it('Agent 展示名支持历史别名与未知 id 回退', () => {
    expect(formatAgentId('skill:teaching-turn')).toBe('AI 授课');
    expect(formatAgentId('ai-teaching-agent')).toBe('AI 授课');
    expect(formatAgentId('custom-agent')).toBe('custom-agent');
    expect(formatAgentId('unknown')).toBe('平台底层调用');
    expect(formatAgentId({ id: 'x', agentId: 'unknown', metadata: { action: 'vector_search' } }))
      .toBe('平台底层调用(vector_search)');
  });

  it('能力类型与文案映射覆盖业务/辅导/未知', () => {
    expect(getCapabilityType('skill:teaching-turn')).toBe('teaching');
    expect(getCapabilityTypeLabel('skill:teaching-turn')).toBe('授课内容');
    expect(getCapabilityType('ai-tutor')).toBe('tutoring');
    expect(getCapabilityTypeLabel('ai-tutor')).toBe('辅导答疑');
    expect(getCapabilityType('whatever')).toBe('system');
    expect(getCapabilityTypeLabel('whatever')).toBe('平台底层调用');
  });

  it('来源标签与徽章：logSource 优先，其次 acl_ 前缀与 system-call', () => {
    expect(getLogSourceLabel({ id: 'acl_1', logSource: 'business' })).toBe('业务层');
    expect(getLogSourceLabel({ id: 'x', logSource: 'runtime' })).toBe('运行时');
    expect(getLogSourceLabel({ id: 'x', logSource: 'infrastructure' })).toBe('平台底层');
    expect(getLogSourceLabel({ id: 'acl_2' })).toBe('业务层');
    expect(getLogSourceLabel({ id: 'x', agentId: 'system-call' })).toBe('平台底层');
    expect(sourceBadgeClass({ id: 'acl_1' })).toBe('uc-badge--info');
    expect(sourceBadgeClass({ id: 'x', agentId: 'system-call' })).toBe('uc-badge--muted');
  });

  it('模型来源：用户 Provider 与内置模型两档，优先实际模型名', () => {
    expect(getModelSourceInfo({
      id: 'x',
      model: ' deepseek-v4.1-flash ',
      metadata: { usesUserProvider: true, providerName: 'MyProvider' },
    })).toMatchObject({
      usesUserProvider: true,
      label: '用户 AI API',
      display: 'deepseek-v4.1-flash',
      providerName: 'MyProvider',
    });
    expect(getModelSourceInfo({ id: 'x', metadata: '{"providerBaseUrl":"https://x"}' })).toMatchObject({
      usesUserProvider: false,
      label: '内置模型',
      display: '内置模型',
      providerBaseUrl: 'https://x',
    });
    expect(getModelSourceInfo(null).label).toBe('内置模型');
  });

  it('筛选选项保留全部档，Agent 选项使用 manifest 真实 id', () => {
    expect(AGENT_OPTIONS[0]).toEqual({ value: '', label: '全部' });
    expect(AGENT_OPTIONS.map((o) => o.value)).toContain('skill:teaching-turn');
    expect(AGENT_OPTIONS.map((o) => o.value)).not.toContain('ai-teaching-agent');
  });
});

describe('调用日志：JSON/文本块/诊断载荷', () => {
  it('formatJson 空值返回空串，字符串会反序列化后重排，非法 JSON 原样返回', () => {
    expect(formatJson(null)).toBe('');
    expect(formatJson('{"b":1,"a":2}')).toBe('{\n  "b": 1,\n  "a": 2\n}');
    expect(formatJson('not-json')).toBe('not-json');
  });

  it('formatTextBlock 空值显示暂无，字符串去空后能解析则美化', () => {
    expect(formatTextBlock('')).toBe('暂无');
    expect(formatTextBlock('   ')).toBe('暂无');
    expect(formatTextBlock('{"a":1}')).toBe('{\n  "a": 1\n}');
    expect(formatTextBlock(' plain ')).toBe('plain');
  });

  it('parseMetadata 兼容字符串/对象/非法值', () => {
    expect(parseMetadata(null)).toEqual({});
    expect(parseMetadata('{"a":1}')).toEqual({ a: 1 });
    expect(parseMetadata('bad')).toEqual({});
    expect(parseMetadata({ a: 1 })).toEqual({ a: 1 });
  });

  it('诊断摘要与复制载荷沿用同一套展示标签与截断预览', () => {
    const log = {
      id: 'acl_1', agentId: 'skill:teaching-turn', success: true, durationMs: 1000,
      tokensUsed: 12, calledAt: '2026-11-11T09:11:26.000Z',
      input: '{"prompt":"' + 'x'.repeat(1500) + '"}',
      metadata: { traceId: 't-1', model: 'm-1' },
    };
    expect(toDiagnosticLog(log)).toMatchObject({
      id: 'acl_1', agentLabel: 'AI 授课', capabilityType: '授课内容',
      modelSource: expect.objectContaining({ display: 'm-1' }),
    });
    const payload = buildFeedbackPayload(log);
    expect(payload.version).toBe('v1');
    expect(payload.log.agentLabel).toBe('AI 授课');
    expect(payload.log.traceId).toBe('t-1');
    expect(payload.log.inputPreview.length).toBe(1200);
  });
});
