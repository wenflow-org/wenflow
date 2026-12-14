/**
 * 课堂板书 / 交互走查修复（2026-12-05）。
 *
 * 这批问题都只在「真的点进去」之后才暴露，静态首屏看不出来：
 *
 * ① 板书放大套娃：左栏「放大」与板书右下角「点击放大」各挂一套弹层 ——
 *    点「放大」先弹出一张和侧栏差不多窄的竖卡（因为灯箱里又放了个仍带
 *    「点击放大」的 TeachingFigure），再点它才在弹窗上叠出第二层宽表。
 * ② 「点条目追问」连点把输入框拼成残句：追加式拼接、不去重、末尾挂逗号。
 * ③ 本课材料双标题 + 板书出现后不收起：两块同时展开，材料被挤成窄滚动窗。
 * ④ 停止按钮是亮珊瑚红圆球（与目标规划页同一颗）。
 * ⑤ 「本节要点」浮层里硬画迷你力导图：节点压连线、词中折行、内部滚动把读数顶出去。
 * ⑥ 开场同屏两份材料（左栏常驻 + 气泡里又贴一份，且被截成「…课上继续展开」）。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { readLearningPageSource } from '../../../test-utils/learningPageSource';
import { parse } from 'vue/compiler-sfc';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(resolve(here, rel), 'utf8');

const page = readLearningPageSource();
const figure = read('../../../components/TeachingFigure.vue');

/** 剥注释：本仓注释会复述旧值（"不再 overflow:auto"），不剥会误命中 */
const barePage = page.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
const { descriptor, errors } = parse(page);
const styles = descriptor.styles.map((s) => s.content).join('\n');
const bareStyles = styles.replace(/\/\*[\s\S]*?\*\//g, '');

function ruleOf(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start, `没找到规则 ${selector}`).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = css.indexOf('{', start); i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(start, i + 1);
    }
  }
  throw new Error(`${selector} 不配平`);
}

function decl(rule: string, prop: string): string | null {
  const body = rule.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[^{]*\{/, '').replace(/\}$/, '');
  for (const chunk of body.split(';')) {
    const at = chunk.indexOf(':');
    if (at < 0) continue;
    if (chunk.slice(0, at).trim() !== prop) continue;
    return chunk.slice(at + 1).trim();
  }
  return null;
}

describe('课堂板书 / 交互走查（2026-12-05）', () => {
  it('模板与样式可解析', () => {
    expect(errors).toEqual([]);
  });

  /* ---------- ① 板书放大只有一层 ---------- */

  it('① 灯箱里的 TeachingFigure 关掉自己的放大入口（不再套娃）', () => {
    const modal = barePage.slice(barePage.indexOf('class="boardmodal"'), barePage.indexOf('</Teleport>', barePage.indexOf('class="boardmodal"')));
    expect(modal, '灯箱里的图没关放大：会叠出第二层弹窗').toContain('no-zoom');
    expect(modal, '灯箱没把可用宽传下去：对照表仍按卡内竖排出图').toContain(':zoom-width="boardZoomWidth"');
  });

  it('① TeachingFigure 的 noZoom 真的撤掉「点击放大」与可点性', () => {
    expect(figure, '缺 noZoom 开关').toContain('noZoom');
    expect(figure, '「点击放大」角标没跟 noZoom 联动').toMatch(/v-if="!noZoom[^>]*>点击放大</);
    // 两份画布（位置线 / 渲染器 SVG）都要禁用
    const canvases = figure.match(/:disabled="noZoom"/g) ?? [];
    expect(canvases.length, '两份画布都要在 noZoom 时禁用点击').toBe(2);
  });

  it('① 灯箱有明确关闭键，且标题条固定、内容区独立滚动', () => {
    const close = ruleOf(bareStyles, '.boardmodal__close');
    expect(decl(close, 'position'), '关闭键又浮回内容右上角，宽表一滚就压表头').toBeNull();
    expect(decl(close, 'width')).toBe('36px');
    expect(decl(ruleOf(bareStyles, '.boardmodal__body'), 'overflow')).toBe('auto');
    expect(barePage, '缺可读的弹窗标题').toContain('boardmodal__title');
  });

  /* ---------- ② 追问芯片 → 整块撤除（2026-12-05 同日二次走查） ----------
     上一轮把芯片改成单选替换，但板面本来就是 4 张独立卡片、标题就在板上，
     底下再照抄成 4 颗按钮既占版面又让人把同一句话读两遍。整块（含管道）已删，
     追问改为直接在输入框里说哪一张。断言见 resume-dispatch-1205 的降噪⑤。 */

  /* ---------- ③ 本课材料：去双标题 + 板书出现自动收起 ---------- */

  it('③ 材料条不再有自己的一行标题（顶栏收成一行「板书 | 材料 | 放大」）', () => {
    const rail = barePage.slice(barePage.indexOf('class="boardrail"'), barePage.indexOf('</aside>', barePage.indexOf('class="boardrail"')));
    expect(rail, '材料条仍在写二级标题').not.toContain('boardrail__material-head');
    expect(rail, '材料条仍有自己的 bar').not.toContain('boardrail__material-bar');
    expect(rail, '缺顶栏「材料」开合').toContain('boardrail__tab');
  });

  it('③ 板书一出现就把材料收成单行', () => {
    expect(page, '缺自动收起：两块同展开会把材料挤成窄滚动窗').toMatch(
      /watch\(currentBoard, \(board, prev\) => \{\s*\n\s*if \(board && !prev\) materialRailExpanded\.value = false;/,
    );
  });

  /* ---------- ④ 停止按钮中性色 ---------- */

  it('④ 停止按钮不再是危险红', () => {
    const stop = ruleOf(bareStyles, '.composer__send--stop');
    expect(decl(stop, 'background'), '停止按钮又变回珊瑚红').not.toContain('danger');
    /* 2026-12-12 暗色走查：底色不能再写 var(--mk-ink)——暗色主题里它近白，
       白方块落在近白圆上看不见；改用 ink 26% 混 surface 的中性灰。 */
    expect(decl(stop, 'background'), '停止按钮底色又回到会随主题翻白的 --mk-ink').toBe(
      'color-mix(in srgb, var(--ink) 26%, var(--surface))',
    );
    expect(decl(stop, 'color')).toBe('var(--text-on-primary)');
  });

  /* ---------- ⑤ 本节要点浮层：图谱档恢复真图 ---------- */

  it('⑤ 图谱页签画真图，并给图谱档加宽浮窗', () => {
    const kp = barePage.slice(barePage.indexOf('id="learn-kp-panel"'), barePage.indexOf('</aside>', barePage.indexOf('id="learn-kp-panel"')));
    expect(kp, '图谱页签又退化成关系列表').toContain('<MkGraph');
    expect(kp, '缺去专页的出口').toContain('查看完整图谱');
    expect(kp).toContain("'kp--graph': kpView === 'graph'");
    expect(bareStyles, '图谱档没有加宽：380px 里长标签仍会压连线').toMatch(
      /\.kp--graph \{ width: min\(540px, calc\(100vw - 28px\)\); \}/,
    );
    // 切换视图后重新夹位置，避免加宽把右缘顶出阶段条
    expect(barePage).toContain('watch(kpView, () => {');
  });

  /* ---------- ⑥ 开场不再同屏两份材料 ---------- */

  it('⑥ 左栏显示材料时，开场气泡不再贴一份', () => {
    expect(page, '缺左栏可见性判定').toContain('const railShowsMaterial = computed');
    expect(barePage, '开场气泡仍无条件贴材料').toContain('&& !railShowsMaterial');
  });
});
