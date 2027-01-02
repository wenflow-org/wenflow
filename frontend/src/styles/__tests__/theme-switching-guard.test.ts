/**
 * 明暗主题切换「瞬时统一」护栏（2027-01-02 admin 反馈：部分组件延时不一致）。
 *
 * 根因：admin 只有一部分组件带 background/color 过渡（导航 120ms、顶栏钮/搜索框 140ms、
 * body 200ms），卡片/表格/壳层/侧栏是 0ms；切主题时于是「有的先变、有的后变」。
 * 契约：用户主动切换时给 <html> 挂 .theme-switching 两帧，全局 transition:none；
 * 首屏应用主题仍走 applyDocumentTheme（此时没有可动的过渡）。
 * 本测试锁：全局规则、admin 主动切换、C 端各入口也走同一瞬时版。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(resolve(here, rel), 'utf8');
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '');

const css = strip(read('../theme-switch.css'));
const mainCss = strip(read('../main.css'));
const shell = read('../../views/admin/Shell.vue');
const v2nav = read('../../views/learner/V2Nav.vue');
const auth = read('../../views/learner/V2AuthLayout.vue');
const settings = read('../../views/user/SettingsPreferences.vue');
const marketing = read('../../components/useMarketingNav.ts');

describe('主题切换瞬时化护栏', () => {
  it('全局 .theme-switching 在两帧窗口内对所有元素（含伪元素）关过渡', () => {
    expect(css).toMatch(/html\.theme-switching,\s*html\.theme-switching \*,\s*html\.theme-switching \*::before,\s*html\.theme-switching \*::after\s*\{[^}]*transition:\s*none !important/);
    expect(mainCss, 'main.css 必须引入瞬时化规则').toContain("@import './theme-switch.css'");
  });

  it('admin 主动切换走瞬时版；首屏仍走常规 applyDocumentTheme', () => {
    expect(shell).toContain('applyDocumentThemeInstant(theme.value)');
    expect(shell).toMatch(/function applyTheme\(\) \{[\s\S]*?applyDocumentTheme\(theme\.value\)/);
    expect(shell).toMatch(/function toggleTheme\(\) \{[\s\S]*?applyDocumentThemeInstant\(theme\.value\)/);
  });

  it('C 端各主题入口与 admin 同口径（否则用户侧仍会有的先变、有的后变）', () => {
    expect(v2nav).toContain('applyDocumentThemeInstant');
    expect(v2nav).toContain('applyTheme(!isDark.value, true)');
    expect(auth).toContain("applyDocumentThemeInstant(next ? 'dark' : 'light')");
    expect(settings).toContain('applyDocumentThemeInstant(mode)');
    expect(marketing).toContain("applyDocumentThemeInstant(next ? 'dark' : 'light')");
  });
});
