/**
 * C 端移动端视觉走查修复回归（2026-12-19，C-MOBILE-01..04）。
 *
 * 四条都是静态读代码看不出、真在 390×844 打开页面才暴露的几何问题，修复均为移动档
 * 局部 CSS（桌面 1440 不动），所以这里锁住「移动档怎么改 + 级联位置 + 桌面原规则仍在」：
 *
 *  C-MOBILE-01 课堂「伴学」FAB fixed 压住消息气泡文字、下沿压 composer 8px：
 *              ≤640 把 FAB 停靠进 composer 底部预留带（padding-bottom 48 / FAB bottom 10），
 *              并把原本给悬浮球让位的 78px 滚动底距收回 14px。该块必须在文件末尾压过
 *              ≤900 与 max-height:520 的 .composer 简写，否则 cascade 会把底带抹掉。
 *  C-MOBILE-02 知识图谱缩放/图例工具条在首屏被底部 dock 切掉（只露 20px 顶边）：
 *              ≤720 把 .mk-ge__canvas-tools 从 absolute 改成随 .km 滚区吸底的 sticky；
 *              同时把 v2.css 给 .km 的 84px 呼吸位从滚动容器 padding 挪到 .km__main，
 *              否则 sticky bottom 以内容盒为基准会停在 dock 上方 94px。
 *  C-MOBILE-03 目标对话「回到底部」胶囊 absolute 压住历史消息文字：
 *              ≤1100 改成 .chat 的普通 flex 子项（独占一行居中），桌面 absolute 保留。
 *  C-MOBILE-04 路径详情 Hero 标题在 390 只有 226px 宽 → 孤字/词中断行：
 *              ≤1100 标题跨两列吃满 324px、字号 17px + text-wrap: balance，环缩回第 1 行。
 *
 * 真实几何/逐字 Range/命中测试证据见 audit-reports/bc-visual-audit-20261218/fixes-c-mobile/。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readLearningPageStyles } from '../../../test-utils/learningPageSource';
import { goalConversationBundle } from '../../../test-utils/goalConversationBundle';
import { pathDetailBundle } from '../../../test-utils/pathDetailBundle';

const here = dirname(fileURLToPath(import.meta.url));
const learnerDir = resolve(here, '..');

const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '');

/** 从 `@media ... {` 的起点按大括号配平返回整块（含嵌套 @media）。 */
function blockAt(css: string, at: number): string {
  let depth = 0;
  for (let i = css.indexOf('{', at); i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(at, i + 1);
    }
  }
  throw new Error('@media 块不配平');
}

/** 枚举查询串完全一致的 @media 块（如 '@media (max-width: 640px) {'）。 */
function mediaBlocks(css: string, query: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (;;) {
    const at = css.indexOf(query, from);
    if (at < 0) return out;
    const block = blockAt(css, at);
    out.push(block);
    from = at + block.length;
  }
}

/* ---------------- C-MOBILE-01 · 课堂伴学 FAB ---------------- */

describe('C-MOBILE-01 课堂伴学入口在手机上进输入区提示行，不再占独立底带', () => {
  const learningStyles = readLearningPageStyles();
  const rawBlocks = mediaBlocks(learningStyles, '@media (max-width: 640px) {');
  const raw = rawBlocks.find(
    (b) => /\.learn \.peerfab \{[^}]*display:\s*none;/.test(b) && b.includes('.learn .composer {'),
  );
  const flat = raw ? stripComments(raw).replace(/\s+/g, ' ') : '';
  const composer = readFileSync(resolve(learnerDir, 'learning/LearningComposer.vue'), 'utf8');

  it('≤640 取消 48px 独立底带：composer 回到 10px、FAB 隐藏、滚动区只留 14px', () => {
    expect(raw, '找不到取消伴学底带的 ≤640 规则（.peerfab display:none + .composer）').toBeTruthy();
    expect(flat).toContain('.learn .composer { padding-bottom: calc(10px + env(safe-area-inset-bottom, 0px)); }');
    expect(flat).toContain('.learn .peerfab { display: none; }');
    expect(flat).toContain('.learn .tutor__scroll { padding-bottom: 14px; }');
    expect(flat).not.toContain('padding-bottom: calc(48px');
  });

  it('伴学入口在输入区提示行右侧：内联按钮、可发出 open-peer，不新增一行', () => {
    expect(composer).toContain('class="composer__peer-inline"');
    expect(composer).toContain("emit('open-peer')");
    expect(learningStyles).toMatch(/\.learn \.composer__peer-inline \{[^}]*display: inline-flex/);
    expect(learningStyles).toContain('.learn .composer__hint--single { width: 100%; justify-content: space-between;');
  });

  it('该块位于 ≤900 / max-height:520 的 .composer/.tutor__scroll 旧规则之后（级联成立）', () => {
    expect(raw).toBeTruthy();
    const at = learningStyles.indexOf(raw!);
    expect(at, '找不到该 ≤640 块在样式表中的位置').toBeGreaterThan(-1);
    const last78 = learningStyles.lastIndexOf('padding: 14px var(--tutor-pad-x) 78px;');
    expect(last78, '≤900 的 .tutor__scroll 78px 规则不见了').toBeGreaterThan(-1);
    expect(at, '≤640 规则写在 ≤900 的 78px 规则之前会被整条覆盖').toBeGreaterThan(last78);
    const shortViewport = learningStyles.indexOf('@media (max-height: 520px) {');
    expect(shortViewport, 'max-height:520 的 composer 简写不见了').toBeGreaterThan(-1);
    expect(at, '≤640 规则必须先压过 max-height:520 的 .composer padding-bottom 简写').toBeGreaterThan(shortViewport);
  });

  /**
   * 2026-12-23 用户走查：手机档 FAB 已隐藏，但平板/桌面仍浮在右下角，本节可完成时
   * 正好压住绿色收束条里的「完成本节」。只抬不藏（150px 让出收束条高度），
   * 与门禁态「直接收起」是两套处理。
   */
  it('ready 态把 FAB 抬到收束条之上（只抬不藏），门禁态仍直接收起', () => {
    expect(learningStyles).toMatch(/\.learn \.peerfab--ready \{ bottom: calc\(150px/);
    expect(learningStyles).toContain('.peerfab--quiz { display: none; }');
    expect(learningStyles).toContain('.peerfab--gate { display: none; }');
  });

  it('桌面/平板 fixed 入口形状与 641–1100 抬升规则仍在（1440 回归）', () => {
    expect(learningStyles).toMatch(/\.learn \.peerfab \{[^}]*position: fixed; right: 22px; bottom: 22px;/);
    const tablet = mediaBlocks(learningStyles, '@media (min-width: 641px) and (max-width: 1100px) {');
    expect(tablet.some((b) => /\.learn \.peerfab \{[^}]*bottom:\s*calc\(110px/.test(b))).toBe(true);
  });
});

/* ---------------- C-MOBILE-02 · 知识图谱工具条 ---------------- */

describe('C-MOBILE-02 知识图谱缩放/图例工具条首屏完整可见（吸底在 dock 上方）', () => {
  const km = readFileSync(resolve(learnerDir, 'V2KnowledgeMap.vue'), 'utf8');
  const style = km.slice(km.indexOf('<style scoped>'));
  const raw = mediaBlocks(style, '@media (max-width: 720px) {').find((b) => b.includes('.mk-ge__canvas-tools'));
  const flat = raw ? stripComments(raw).replace(/\s+/g, ' ') : '';

  it('≤720 把 .mk-ge__canvas-tools 改成 static 文档流且右对齐（不再 sticky 悬浮遮挡图谱）', () => {
    expect(raw, '≤720 没有画布工具条的 static 规则').toBeTruthy();
    expect(flat).toContain('.km__card :deep(.mk-ge__canvas-tools) { position: static; display: flex; justify-content: flex-end;');
    expect(flat).toContain('width: auto;');
    expect(flat).toContain('margin: 0;');
    expect(flat).toContain('padding: 6px 8px 4px;');
    expect(flat).not.toContain('position: sticky');
  });

  it('把 84px 底部呼吸位从 .km 滚动容器挪进 .km__main（sticky 基准才是 dock 上沿）', () => {
    expect(flat).toContain('html .v2-page.km { padding-bottom: 0; }');
    expect(flat).toContain('.km__main { padding-bottom: calc(84px + var(--mk-space-4)); }');
    /* 必须写在 ≤1100 的 .km__main padding 简写和 ≤720 的 360px 画布规则之后才生效 */
    const at = style.indexOf(raw!);
    expect(at).toBeGreaterThan(style.lastIndexOf('@media (max-width: 1100px) {'));
    expect(at).toBeGreaterThan(style.lastIndexOf('height: 360px;'));
  });

  it('画布高度不动（360px，保留为四行标签预留的 104px 底部取景内边距）', () => {
    expect(style).toContain('height: 360px;');
    expect(flat).not.toContain('.mk-graph');
  });
});

/* ---------------- C-MOBILE-03 · 目标对话回到底部 ---------------- */

describe('C-MOBILE-03 「回到底部」胶囊在移动档独占一行，不压历史消息', () => {
  const goalCss = goalConversationBundle.styles;
  const raw = mediaBlocks(goalCss, '@media (max-width: 1100px) {').find((b) => b.includes('.goal .chat__jump {'));
  const rule = raw ? /\.goal \.chat__jump \{([^}]*)\}/.exec(raw)?.[1] ?? '' : '';

  it('≤1100 的 .chat__jump 走普通 flex 子项：static + 居中 + 44 触控高', () => {
    expect(raw, '≤1100 没有 .chat__jump 的移动档规则').toBeTruthy();
    expect(rule).toContain('position: static');
    expect(rule).toContain('align-self: center');
    expect(rule).toContain('transform: none');
    expect(rule).toContain('flex: 0 0 auto');
    expect(rule).toContain('min-height: 44px');
    expect(rule, '又变回 absolute 悬浮会重新压住历史气泡文字').not.toContain('position: absolute');
  });

  it('桌面 >1100 仍是钉在输入坞上方的 absolute 浮标（1440 回归）', () => {
    const base = /\.goal \.chat__jump \{([^}]*)\}/.exec(goalCss)?.[1] ?? '';
    expect(base).toContain('position: absolute');
    expect(base).toContain('bottom: 118px');
    expect(base).toContain('z-index: 6');
  });
});

/* ---------------- C-MOBILE-04 · 路径详情 Hero 标题 ---------------- */

describe('C-MOBILE-04 路径详情 Hero 标题跨两列 + 平衡断行，390 不再孤字/词中断行', () => {
  const pdCss = pathDetailBundle.styles;
  const raw = mediaBlocks(pdCss, '@media (max-width: 1100px) {').find((b) => b.includes('.detail .hero h1 { grid-column: 1 / -1;'));
  const h1 = raw ? /\.detail \.hero h1 \{([^}]*)\}/.exec(raw)?.[1] ?? '' : '';
  const ring = raw ? /\.detail \.hero__ring \{([^}]*)\}/.exec(raw)?.[1] ?? '' : '';

  it('≤1100 标题占满两列（324px）、17px + balance，环只占第 1 行', () => {
    expect(raw, '≤1100 没有跨列的 hero 标题规则').toBeTruthy();
    expect(h1).toContain('grid-column: 1 / -1;');
    expect(h1).toContain('grid-row: 2;');
    expect(h1).toContain('font-size: calc(17px * var(--mk-fs-scale));');
    expect(h1).toContain('text-wrap: balance;');
    expect(ring).toContain('grid-row: 1;');
    expect(ring, '环仍跨两行会与跨列标题重叠').not.toContain('span 2');
  });

  it('桌面基础档标题规则不动（20px，无 balance）', () => {
    const base = /\.detail \.hero h1 \{([^}]*)\}/.exec(pdCss)?.[1] ?? '';
    expect(base).toContain('font-size: calc(20px * var(--mk-fs-scale));');
    expect(base).not.toContain('text-wrap');
  });
});
