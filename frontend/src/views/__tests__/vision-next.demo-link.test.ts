/**
 * VisionNext Demo 入口收口（2026-12-29）：
 * 原两处 Demo 外链 https://wenflow.org/ 就是本站根，点击等于重载回首页；
 * 仓库无独立 Demo 路由/域名，改为路由到首页 Hero 交互演示锚点 /#demo（HomeNext 有 <aside id="demo">）。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(resolve(here, '../VisionNext.vue'), 'utf8');
const homeSource = readFileSync(resolve(here, '../HomeNext.vue'), 'utf8');

describe('VisionNext Demo 链接：不再自指站点根，落到首页 #demo', () => {
  it('不再包含自指 https://wenflow.org/ 的 Demo 外链', () => {
    expect(source, 'VisionNext 还在链 wenflow.org（本站根，自指）').not.toContain('https://wenflow.org/');
    expect(source).not.toMatch(/href="https?:\/\/(?:www\.)?wenflow\.org\/?"/);
  });

  it('两处 Demo 都改为 router-link 到 { path: \'/\', hash: \'#demo\' }', () => {
    const demoLinks = source.match(/<router-link\b[^>]*>\s*Demo\s*<\/router-link>/g) ?? [];
    expect(demoLinks, 'VisionNext 应保留两处 Demo 入口（开源初心 + 页脚）').toHaveLength(2);
    for (const link of demoLinks) {
      expect(link).toContain(`:to="{ path: '/', hash: '#demo' }"`);
    }
    expect(source, 'Demo 不能退回 <a> 外链').not.toMatch(/<a\b[^>]*>\s*Demo\s*<\/a>/);
  });

  it('目标 #demo 在首页真实存在', () => {
    expect(homeSource).toMatch(/<aside\s+id="demo"\s+class="hn-stage"/);
  });
});
