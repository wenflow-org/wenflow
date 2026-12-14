/**
 * 复习积压「重新观察」的请求预算（2026-12-12 走查）。
 *
 * 真实账号（18 条记忆痕迹）点「重新观察」，服务端 observe 实测约 35s 才落审计记录，
 * 而全站默认 30s 超时——前端先弹「请求超时，请稍后重试」，服务端仍在后台跑完：
 * 运营以为失败，行内数据随后自己变了。这里锁住两条：
 * 1. 该端点显式放宽到 3 分钟（低频人工动作，量级与普通列表请求不同）；
 * 2. 第二个参数必须是空对象——传 null 会被序列化成 JSON 字面量 `null`，
 *    后端 body-parser 严格模式只收对象/数组，直接 400（实测）。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('adminMemoryReviewApi.recompute 请求预算', () => {
  const src = readFileSync(resolve(process.cwd(), 'src/api/admin/platform.ts'), 'utf8');

  it('放宽到 3 分钟，避免服务端 35s 完成但前端先报超时', () => {
    expect(src).toMatch(/\/admin\/memory-review\/\$\{userId\}\/recompute/);
    const at = src.indexOf('/admin/memory-review/${userId}/recompute');
    expect(src.slice(at, at + 160)).toContain('timeout: 180_000');
  });

  it('请求体用空对象而不是 null（null 会被 body-parser 严格模式拒绝）', () => {
    expect(src).toMatch(/recompute`, \{\}, \{ timeout: 180_000 \}/);
  });
});
