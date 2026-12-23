/**
 * C 端账户 / 认证 / 营销页控件圆角与分段器静态契约（2026-12-16 设计契约首批，task-18）。
 *
 * 锁住：
 *   · 控件（按钮 / 输入 / 分段项）8px，徽章 4px（不再 pill）；
 *   · 个人中心分段器外轨 12px / 分段项 8px / 36px 高，padding 与字号不被顺手改掉；
 *   · v2.css 的 .btn-primary / --block / --lg 三者都是 8px；
 *   · 登录页「记住我」改用 MkCheckbox 原语（不再手写原生 checkbox / .remember-cb）；
 *   · 注册 / 重置密码输入框收紧到 8px；引导页与营销页主 CTA 8px，轻量 tag 继续 pill。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cssPx } from '../../../test-utils/cssPx';
import { readCssBundle } from '../../../test-utils/cssBundle';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(resolve(here, rel), 'utf8');
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '');

const uc = read('../../../components/user/uc.css');
const shell = read('../../../components/user/CapabilityShell.vue');
const v2css = readCssBundle(resolve(here, '../v2.css'));
const login = read('../V2Login.vue');
const register = read('../V2Register.vue');
const reset = read('../V2ResetPassword.vue');
const authLayout = read('../V2AuthLayout.vue');
const onboarding = read('../V2Onboarding.vue');
const home = read('../../HomeNext.vue');
const nav = read('../../../components/MarketingNav.vue');

/** 取选择器自己的声明块（同 walkthrough-1205 的取法）：优先行首精确匹配；
 *  传 mustDeclare 时跳过共享高度块等未声明该属性的候选，继续找真正声明了它的规则。 */
function ruleOf(src: string, selector: string, mustDeclare?: string): string {
  const css = strip(src);
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns = [
    new RegExp(`(?:^|\\n)[ \\t]*${esc} \\{`, 'gm'),
    new RegExp(`(?:^|\\n)[^{}\\n]*${esc}(?![\\w-])[^{}\\n]*\\{`, 'gm'),
  ];
  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(css))) {
      const start = m.index + (css[m.index] === '\n' ? 1 : 0);
      let depth = 0;
      let block = '';
      for (let i = css.indexOf('{', start); i < css.length; i += 1) {
        if (css[i] === '{') depth += 1;
        if (css[i] === '}') {
          depth -= 1;
          if (depth === 0) { block = css.slice(start, i + 1); break; }
        }
      }
      if (!mustDeclare || declOf(block, mustDeclare) !== null) return block;
    }
  }
  throw new Error(`没找到独立的规则 ${selector}${mustDeclare ? `（含 ${mustDeclare}）` : ''}`);
}

function declOf(rule: string, prop: string): string | null {
  const body = rule.slice(rule.indexOf('{') + 1, rule.lastIndexOf('}'));
  for (const chunk of body.split(';')) {
    const at = chunk.indexOf(':');
    if (at < 0) continue;
    if (chunk.slice(0, at).trim() === prop) return chunk.slice(at + 1).trim();
  }
  return null;
}

const radiusOf = (src: string, selector: string): number | null =>
  cssPx(declOf(ruleOf(src, selector, 'border-radius'), 'border-radius'));

describe('uc.css 控件圆角：按钮 / 输入 8px，徽章 4px', () => {
  it('.uc-btn 与 .uc-btn--sm 走控件档 8px（原 16 / 12）', () => {
    expect(radiusOf(uc, '.uc-btn')).toBe(8);
    expect(radiusOf(uc, '.uc-btn--sm')).toBe(8);
    expect(ruleOf(uc, '.uc-btn')).not.toMatch(/radius-(xl|pill)/);
  });

  it('.uc-field__input 收紧到 8px（原 16px），不再是大圆角输入框', () => {
    expect(radiusOf(uc, '.uc-field__input')).toBe(8);
    expect(ruleOf(uc, '.uc-field__input')).not.toMatch(/radius-(xl|pill)/);
  });

  it('.uc-badge 用 4px 状态标签圆角，不再 pill', () => {
    expect(radiusOf(uc, '.uc-badge')).toBe(4);
    expect(ruleOf(uc, '.uc-badge')).not.toMatch(/radius-pill/);
  });
});

describe('个人中心分段器：外轨 12px / 分段项 8px / 36px 高', () => {
  it('CapabilityShell 的 .uc__seg 外轨 12px、.uc__seg__btn 8px', () => {
    const seg = ruleOf(shell, '.uc__seg');
    expect(radiusOf(shell, '.uc__seg')).toBe(12);
    expect(radiusOf(shell, '.uc__seg__btn')).toBe(8);
    expect(seg).toContain('display: inline-grid');
    expect(seg).not.toMatch(/radius-pill/);
  });

  it('分段项保持 36px 高与原有 padding / 字号（密度不跟着圆角动）', () => {
    const btn = ruleOf(shell, '.uc__seg__btn');
    expect(btn).toContain('min-height: 36px;');
    expect(btn).toContain('padding: 6px 20px;');
    expect(btn).toContain('font-size: calc(14px * var(--mk-fs-scale));');
  });

  it('页内 design-system .btn 系覆盖也统一到 8px 控件档', () => {
    const block = strip(shell).match(/\.uc__body :deep\(\.btn\),[\s\S]*?\}/)?.[0] ?? '';
    expect(block, '取不到 .uc__body :deep(.btn) 覆盖规则').toContain('border-radius: var(--wf-radius-md) !important;');
    expect(block).not.toContain('var(--wf-radius-lg)');
  });
});

describe('v2.css 主按钮：默认 / --block / --lg 统一 8px', () => {
  const base = ':is(.v2-page, .v2-portal) ';

  it('.btn-primary 基座维持 8px', () => {
    expect(radiusOf(v2css, `${base}.btn-primary`)).toBe(8);
  });

  it('.btn-primary--block 由 16px 收紧到 8px，高度 auto 保持', () => {
    const block = ruleOf(v2css, `${base}.btn-primary--block`);
    expect(cssPx(declOf(block, 'border-radius'))).toBe(8);
    expect(block).not.toMatch(/radius-(xl|pill)/);
  });

  it('.btn-primary--lg 由 pill 收紧到 8px（尺寸角色只保留高度/字号/内边距）', () => {
    const lg = ruleOf(v2css, `${base}.btn-primary--lg`, 'border-radius');
    expect(cssPx(declOf(lg, 'border-radius'))).toBe(8);
    expect(lg).not.toMatch(/radius-pill/);
  });
});

describe('认证页：输入 8px，登录页记住我改用 MkCheckbox', () => {
  it('V2Login / V2Register / V2ResetPassword 的 .field__input 都是 8px', () => {
    for (const [name, src] of [['V2Login', login], ['V2Register', register], ['V2ResetPassword', reset]] as const) {
      expect(radiusOf(src, '.field__input'), `${name} 的输入框圆角`).toBe(8);
      expect(ruleOf(src, '.field__input')).not.toMatch(/radius-(xl|pill)/);
    }
  });

  it('V2AuthLayout 无待收控件：卡片保持 16px、返回链接 8px、全文件无 pill', () => {
    expect(radiusOf(authLayout, '.auth__card')).toBe(16);
    expect(radiusOf(authLayout, '.auth__back')).toBe(8);
    expect(strip(authLayout)).not.toMatch(/radius-pill/);
  });

  it('登录页「记住我」用 MkCheckbox（根 label 保留 44px 整行热区），不再手写原生 checkbox', () => {
    expect(login).toMatch(/<MkCheckbox[^>]*v-model="remember"[^>]*class="remember-row"/);
    expect(login).toContain("import MkCheckbox from '@/components/mk/MkCheckbox.vue';");
    expect(strip(login)).not.toContain('remember-cb');
    expect(login).not.toMatch(/type="checkbox"/);
    const row = ruleOf(login, '.remember-row');
    expect(row).toContain('min-height: 44px;');
    expect(row).not.toContain('remember-cb');
  });

  it('v2login.test.ts 通过 MkCheckbox 内部真实 input 切换「记住我」', () => {
    const loginTest = read('./v2login.test.ts');
    expect(loginTest).toContain('.remember-row input[type="checkbox"]');
    expect(loginTest).not.toContain(".find('.remember-cb')");
  });
});

describe('引导页 / 营销页：主 CTA 8px，轻量标签与进度继续 pill', () => {
  it('V2Onboarding 主 CTA 由 16px 收到 8px（返回/跳过按钮同档）', () => {
    expect(radiusOf(onboarding, '.ob__cta')).toBe(8);
    expect(radiusOf(onboarding, '.ob__back')).toBe(8);
    expect(radiusOf(onboarding, '.ob__later')).toBe(8);
    expect(ruleOf(onboarding, '.ob__cta')).not.toMatch(/radius-(xl|pill)/);
  });

  it('HomeNext 的 .hn-btn 主 CTA 与 .hn-stage__go 演示按钮都是 8px', () => {
    expect(radiusOf(home, '.hn-btn')).toBe(8);
    expect(radiusOf(home, '.hn-stage__go')).toBe(8);
    expect(ruleOf(home, '.hn-btn')).not.toMatch(/radius-pill/);
    expect(ruleOf(home, '.hn-stage__go')).not.toMatch(/radius-pill/);
  });

  it('HomeNext 轻量 .hn-pill / .hn-chip / .hn-tag 保持 pill（≤28px 高度例外）', () => {
    expect(radiusOf(home, '.hn-pill')).toBe(999);
    expect(radiusOf(home, '.hn-chip')).toBe(999);
    expect(radiusOf(home, '.hn-tag')).toBe(999);
  });

  it('MarketingNav：CTA 8px；导航变紧凑分段器（外轨 12 / 项 8 / 约 36 高），移动端抽屉仍可用', () => {
    expect(radiusOf(nav, '.mknav__btn')).toBe(8);
    expect(radiusOf(nav, '.mknav__links')).toBe(12);
    expect(radiusOf(nav, '.mknav__link')).toBe(8);
    const links = ruleOf(nav, '.mknav__links');
    expect(links).toContain('display: flex;');
    expect(links).toContain('padding: 2px;');
    expect(links).toContain('justify-self: center;');
    expect(links).not.toMatch(/radius-pill/);
    const link = ruleOf(nav, '.mknav__link');
    expect(link).toContain('min-height: 30px;');
    expect(link).toContain('padding: 0 14px;');
    expect(link).not.toMatch(/radius-pill/);
    expect(ruleOf(nav, '.mknav__btn')).not.toMatch(/radius-pill/);
    expect(strip(nav)).toMatch(/@media \(max-width: 1023px\)[\s\S]*?\.mknav__links \{\s*display: none;/);
    expect(strip(nav)).toContain('.mknav__drawer a:not(.mknav__btn)');
  });
});
