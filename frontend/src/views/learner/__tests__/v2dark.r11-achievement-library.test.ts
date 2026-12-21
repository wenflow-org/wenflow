/**
 * 2026-12-21 R11 暗色回归：
 *  A) /user/achievements 暗色反色——已解锁卡必须明显比未解锁亮，分享按钮对比达标；
 *  B) /library 预览遮罩暗色发白——遮罩统一走全局 --wf-overlay，对齐 .mk-modal；
 *  C) 成就详情/分享弹窗同源问题：--ink 遮罩发白、主按钮暗色 hover 用 --blue-deep 变浅蓝白字。
 *
 * 静态锁：CSS 规则本身 + 暗色 token 实算 WCAG 对比度（token 值来自 tokens.css / main part-02 暗色块）。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(resolve(here, rel), 'utf8');
const ach = read('../V2Achievements.vue');
const lib = read('../V2Library.vue');
const prim = read('../../../styles/mk-primitives/part-04.css');
const shell = read('../achievements/AchievementModalShell.vue');
const detail = read('../achievements/AchievementDetailDialog.vue');
const share = read('../achievements/AchievementShareDialog.vue');

const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
/** 取一条扁平规则（含嵌套 @media 里的也要能取：按 selector 精确找 `{` 后配平）。 */
function ruleOf(source: string, selector: string): string {
  const css = stripComments(source);
  const needle = `${selector} {`;
  const start = css.indexOf(needle);
  expect(start, `样式里没有 ${selector} 规则`).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = start + needle.length - 1; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(start, i + 1);
    }
  }
  throw new Error(`${selector} 声明块不配平`);
}

type RGB = [number, number, number];
const hex = (h: string): RGB => {
  const s = h.replace('#', '');
  return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
};
const mix = (fg: RGB, bg: RGB, a: number): RGB => [0, 1, 2].map((i) => fg[i] * a + bg[i] * (1 - a)) as RGB;
const lum = (rgb: RGB) => {
  const c = rgb.map((v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const contrast = (a: RGB, b: RGB) => {
  const la = lum(a), lb = lum(b);
  const hi = Math.max(la, lb), lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
};

/* 暗色 token（tokens.css dark / main/part-02.css dark）： */
const D = {
  bg: hex('#0d1117'), surface: hex('#161b22'), inc: hex('#f0f4f8'), muted: hex('#b4c0d0'),
  faint: hex('#9aa8bc'), green: hex('#4ade80'), accent: hex('#a78bfa'), primaryDark: hex('#1f57cc'),
  white: hex('#ffffff'),
};
/* 已解锁暗色：--ink 5% 混 --surface；未解锁：--canvas 45% 混 --surface，再整卡 opacity .78 叠页面底。 */
const unlockedBg = mix(D.inc, D.surface, 0.05);
const lockedEffectiveBg = mix(mix(D.bg, D.surface, 0.45), D.bg, 0.78);
const lockedInk = mix(D.inc, D.bg, 0.78);

describe('R11 /library 预览遮罩暗色必须压暗', () => {
  it('.lib-modal 遮罩走全局 --wf-overlay，不再用 --ink 混透明（暗色翻白根因）', () => {
    const rule = ruleOf(lib, '.lib-modal');
    expect(rule).toContain('background: var(--wf-overlay);');
    expect(rule).not.toContain('--ink');
    expect(rule).not.toContain('animation:');
  });
  it('面板入场不动 opacity（对齐 .mk-modal 首帧修复）', () => {
    const rule = ruleOf(lib, '.lib-modal__card');
    expect(rule).toContain('animation: mk-modal-in');
    const kf = ruleOf(prim, '@keyframes mk-modal-in');
    expect(kf).not.toContain('opacity');
  });
});

describe('R11 /user/achievements 暗色已解锁必须更亮更可读', () => {
  it('未解锁卡底不再用 --ink 2%（暗色翻成提亮），改 canvas 混 surface', () => {
    const rule = ruleOf(ach, '.ach-card--locked');
    expect(rule).toContain('color-mix(in srgb, var(--canvas) 45%, var(--surface))');
    expect(rule).not.toContain('var(--ink) 2%');
  });
  it('暗色已解锁卡抬亮底色 + 加强绿描边；锁定图标降为 muted', () => {
    const unlocked = ruleOf(ach, "html[data-theme='dark'] .ach-card--unlocked");
    expect(unlocked).toContain('color-mix(in srgb, var(--ink) 5%, var(--surface))');
    expect(unlocked).toContain('color-mix(in srgb, var(--green) 55%, var(--line))');
    expect(ruleOf(ach, "html[data-theme='dark'] .ach-card__icon--locked")).toContain('color: var(--muted)');
    expect(ruleOf(ach, "html[data-theme='dark'] .ach-card__icon--milestone")).toContain('color-mix(in srgb, var(--accent) 55%, var(--ink))');
  });
  it('分享按钮：基态 --muted 字 + 8% 底；暗色 --ink 字 + 10% 底', () => {
    const base = ruleOf(ach, '.ach-share');
    expect(base).toContain('color: var(--muted);');
    expect(base).toContain('background: color-mix(in srgb, var(--ink) 8%, transparent)');
    const dark = ruleOf(ach, "html[data-theme='dark'] .ach-share");
    expect(dark).toContain('color: var(--ink)');
    expect(dark).toContain('10%');
  });
  it('暗色 token 实算：已解锁卡底比未解锁有效卡底更亮（不再反色）', () => {
    expect(lum(unlockedBg)).toBeGreaterThan(lum(lockedEffectiveBg) * 1.5);
  });
  it('暗色实算：标题/副标题/状态/分享按钮/图标均过正文 4.5:1', () => {
    expect(contrast(D.inc, unlockedBg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(D.muted, unlockedBg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(mix(D.green, D.inc, 0.75), unlockedBg)).toBeGreaterThanOrEqual(4.5);
    const shareBg = mix(D.inc, unlockedBg, 0.1);
    expect(contrast(D.inc, shareBg)).toBeGreaterThanOrEqual(4.5);
    const milestoneIcon = mix(D.accent, D.inc, 0.55);
    const milestoneTile = mix(D.accent, unlockedBg, 0.14);
    expect(contrast(milestoneIcon, milestoneTile)).toBeGreaterThanOrEqual(4.5);
    // 已解锁标题对比度必须高于未解锁有效标题（未解锁整卡 .78 opacity）
    expect(contrast(D.inc, unlockedBg)).toBeGreaterThan(contrast(lockedInk, lockedEffectiveBg));
  });
});

describe('R11 成就弹窗同源暗色问题', () => {
  it('详情/分享遮罩走 --wf-overlay，不再 --ink 45% 发白；遮罩/面板首帧不透明', () => {
    const mask = ruleOf(shell, '.ach-modal');
    expect(mask).toContain('background: var(--wf-overlay);');
    expect(mask).not.toContain('--ink');
    expect(shell).not.toContain('ach-mask-in');
    const kf = ruleOf(shell, '@keyframes ach-panel-in');
    expect(kf).not.toContain('opacity');
  });
  it('主按钮（分享成就/复制分享文案）hover 对齐全站 primary-dark，暗色白字仍 ≥4.5:1', () => {
    for (const src of [detail, share]) {
      const rule = ruleOf(src, '.ach-btn--primary:hover');
      expect(rule).toContain('background: var(--wf-color-primary-dark);');
      expect(rule).not.toContain('--blue-deep');
    }
    expect(contrast(D.white, D.primaryDark)).toBeGreaterThanOrEqual(4.5);
  });
  it('详情/分享弹窗里程碑图标暗色提亮', () => {
    expect(ruleOf(detail, "html[data-theme='dark'] .ach-detail__icon--milestone")).toContain('color-mix(in srgb, var(--accent) 55%, var(--ink))');
    expect(ruleOf(share, "html[data-theme='dark'] .ach-share__icon--milestone")).toContain('color-mix(in srgb, var(--accent) 55%, var(--ink))');
  });
});