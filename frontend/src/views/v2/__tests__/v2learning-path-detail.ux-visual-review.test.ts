/**
 * 路径详情页走查回归（2026-10-08 用户侧验收，发现 #64 / #65 / #77）
 *
 * #64 面包屑「‹ 路径列表」：电脑档实测 61×30，低于仓库 36px 触控硬线；同批页脚链接
 *     （V2Footer.vue）已单独修过，这条只锁本页 .crumbs__back 的电脑档基础规则。
 * #65 锁定任务行：原 `.task--locked { opacity: .62 }` 把整行连文字一起压暗，
 *     --faint(#5f6f8c 亮 / #90949b 暗) 对卡面只剩 2.45:1 / 2.91:1，任务名与「待解锁」读不清。
 *     现在弱化只做在图标上，正文保持 token 原色（亮 5.07:1 / 暗 5.29:1）。
 * #77 侧栏「设计意图」折叠箭头展开时原 rotate(90deg) 指向左侧，看不出是展开态；
 *     同页阶段卡 / 问题背景都用 rotate(180deg) 朝上，这里锁住统一后的方向。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(resolve(here, '../V2LearningPathDetail.vue'), 'utf8');
const css = source.replace(/\/\*[\s\S]*?\*\//g, '');

/** 取选择器后的完整声明块（花括号配平），与仓库既有「源码锁」写法一致。 */
function ruleAfter(selector: string): string {
  const start = css.indexOf(selector);
  expect(start, `样式里没有 ${selector}`).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = css.indexOf('{', start); i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(start, i + 1);
    }
  }
  throw new Error(`${selector} 声明块不配平`);
}

function decl(rule: string, prop: string): string | null {
  return new RegExp(`(?:^|[;{\\s])${prop}\\s*:\\s*([^;]+);`).exec(rule)?.[1]?.trim() ?? null;
}

function px(rule: string, prop: string): number {
  return Number((decl(rule, prop) ?? '0px').replace('px', ''));
}

describe('路径详情 · 触控热区（#64）', () => {
  it('面包屑「‹ 路径列表」电脑档基础规则 ≥36px 高', () => {
    const rule = ruleAfter('.crumbs__back {');
    expect(decl(rule, 'display'), '得是 inline-flex 才能把 min-height 撑成热区').toContain('inline-flex');
    expect(decl(rule, 'align-items')).toContain('center');
    expect(px(rule, 'min-height'), '电脑档又只剩 padding 撑出的 30px').toBeGreaterThanOrEqual(36);
  });

  it('窄屏档仍更宽松（44px），没被基础规则反压', () => {
    expect(css, '窄屏的 44px 档被删了').toMatch(/\.crumbs__back\s*\{[^}]*min-height:\s*44px/);
  });
});

describe('路径详情 · 锁定任务可读性（#65）', () => {
  it('锁定行不再整行 opacity：正文要保住 4.5:1', () => {
    expect(css, '锁定行又整行压暗了（--faint 会掉到 2.45:1）').not.toContain('.task--locked {');
    expect(css, '锁定行不该再出现整行 opacity').not.toMatch(/\.task--locked\s*\{[^}]*opacity/);
  });

  it('弱化改做在图标上，且不碰正文/「待解锁」标签', () => {
    const icon = ruleAfter('.task--locked .task__icon');
    const op = Number(decl(icon, 'opacity') ?? '1');
    expect(op, '锁定图标又没有弱化了').toBeLessThan(1);
    expect(op, '图标弱化过头').toBeGreaterThanOrEqual(0.5);
    expect(decl(ruleAfter('.task__lock-label, .task__todo-label'), 'opacity'), '「待解锁」标签被单独压暗了').toBeNull();
  });
});

describe('路径详情 · 折叠箭头方向（#77）', () => {
  it('「设计意图」展开时箭头朝上（rotate 180deg），与阶段卡一致', () => {
    expect(decl(ruleAfter('.sidecard__chev--open {'), 'transform'), '箭头又转成朝左了').toBe('rotate(180deg)');
    expect(decl(ruleAfter('.stage__chev--open {'), 'transform'), '阶段卡方向变了？').toBe('rotate(180deg)');
  });
});

describe('路径详情 · 2026-11-30 走查层级收口', () => {
  it('默认「进行中」不再挂彩色胶囊，异常态与「应试提分」仍保留', () => {
    expect(source).toContain(`v-if="badgeText !== '进行中'"`);
    expect(source).toContain('badge--topology');
  });

  it('「走完会拿到」放宽到两行，不再停在半句话上', () => {
    const line = ruleAfter('.hero__deliverable-line {');
    expect(decl(line, '-webkit-line-clamp'), '交付物又回到单行截断').toBe('2');
    expect(decl(line, 'white-space')).toBe('normal');
  });

  it('折叠态待解锁阶段只留标题 + 待解锁，不在卡面铺满说明', () => {
    const rule = ruleAfter('.stage--todo:not(.stage--open) .stage__title > small');
    expect(decl(rule, 'display'), '待解锁阶段折叠后说明行又出来了').toBe('none');
  });

  it('「问题背景」收成圆角轻按钮，不再露浏览器原生直角边框', () => {
    const head = ruleAfter('.sidecard__bg-head {');
    expect(decl(head, 'font'), '没有继承字体就会回到原生钮样式').toBe('inherit');
    expect(decl(head, 'border')).toContain('1px solid transparent');
    expect(decl(head, 'border-radius')).toBe('var(--mk-radius-pill)');
    expect(decl(head, 'background')).toContain('color-mix');
  });

  it('进入逐条微调后的滚动定位要给吸顶导航留白，提示条不能被盖住', () => {
    const stages = ruleAfter('.stages {');
    expect(Number((decl(stages, 'scroll-margin-top') ?? '0px').replace('px', '')), '微调提示条又被压在吸顶导航下面').toBeGreaterThanOrEqual(60);
  });

  it('当前任务的知识点不再变蓝：蓝色只留给行动按钮', () => {
    expect(css, '当前任务又给 KC 覆盖了蓝色').not.toContain('.task--current .task__kc');
  });
});