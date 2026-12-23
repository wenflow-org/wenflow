/**
 * 首页 Hero 演示「播一次就停」护栏（2026-11-07 用户反馈）
 *
 * 用户原话：「首页这个地方循环播放了」，截图里整张目标规划卡是半透明的灰卡。
 * 病根是时间轴末尾的「淡出重播」：phase 7 做整卡 opacity:0 + 上浮，250ms 后回
 * phase 0 再来一轮，且上限是**两轮**（demoLoops >= 2）。淡出那一帧正是截图里的
 * 半透明卡；落地页上等于每隔几秒闪一下再重来，读起来像卡住重启。
 *
 * 修法：时间轴跑到结果态即止，删掉淡出/回 0 两项，观察器只在首次进视口时启动
 * 时间轴并随即 disconnect（不再充当「离开暂停、回来续播」的开关）。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(resolve(here, '../HomeNext.vue'), 'utf8');
const script = source.slice(source.indexOf('<script'), source.indexOf('</script>'));
const css = source.slice(source.indexOf('<style'));
const anchorHelper = readFileSync(resolve(here, '../../utils/homeDemoAnchor.ts'), 'utf8');

describe('首页 Hero 演示：只播一次并停在结果（2026-11-07）', () => {
  it('时间轴不再有淡出/回到起点的循环项', () => {
    expect(script, '时间轴里还有 phase 7（整卡淡出）').not.toContain('[7, 300]');
    expect(script, '时间轴里还有回 phase 0 的重播项').not.toMatch(/\[0,\s*\d+\]/);
    expect(script, '循环计数又回来了').not.toContain('demoLoops');
  });

  it('不再有两轮上限的旁路（那不是「停」而是「再播一遍」）', () => {
    expect(script, 'demoLoops >= 2 的分支说明循环上限还在').not.toContain('>= 2');
    expect(script).toContain('demoDone');
    expect(script, '时间轴走完没有置终态').toMatch(/demoIndex >= demoTimeline\.length[\s\S]{0,80}demoDone = true/);
  });

  it('淡出样式整套退役（截图里那张半透明卡就是它）', () => {
    expect(source, '模板还挂着 is-fading').not.toContain("'is-fading'");
    expect(css, 'is-fading 规则还在，说明只删了模板没删样式').not.toMatch(/\.hn-stage__chat\.is-fading\s*\{/);
    expect(css, '整卡 opacity 过渡会让它在任何重绘时发灰').not.toMatch(/\.hn-stage__chat\s*\{[^}]*transition:[^}]*opacity/);
  });

  it('观察器只负责「首次进视口启动」，不再按进出视口反复开关时间轴', () => {
    expect(script, '离屏分支又接回了 stopDemo（成开关后重进视口会重新计时）').not.toMatch(/else\s*\{\s*stopDemo\(\)/);
    expect(script, '启动后没断开观察器，重进视口还能再启动一轮').toContain('demoObserver?.disconnect()');
    expect(script, 'demoVisible 初值应为 false：进视口前不该开播').toContain('let demoVisible = false');
  });

  it('静态兜底仍在：reduced-motion 直接停在完成态（phase 99）', () => {
    expect(script).toContain("matchMedia('(prefers-reduced-motion: reduce)')");
    expect(script).toContain('? 99');
  });

  it('打字态不改变卡片高度（回复常驻布局，点只做覆盖）', () => {
    expect(source, 'AI 回复又变回 v-else 条件渲染，打字态会把卡片撑高').not.toMatch(/v-else[\s\S]{0,200}先不急着背指标/);
    expect(source, '隐藏回复的类没了，打字态会重新占位').toContain('hn-demo--hidden');
    expect(css, '打字点没有绝对定位，仍会参与高度计算').toMatch(/\.hn-typing__dots\s*\{[^}]*position:\s*absolute/);
    expect(css, '回复容器没有 position:relative，打字点无法覆盖其上').toMatch(/\.hn-bubble--ai\s*>\s*div\s*\{[^}]*position:\s*relative/);
  });
});

/** 2026-12-20 P2（r2）：首页页脚 Demo 外链是 https://wenflow.org/（本站根）——点它等于重载回首页。
 *  仓库无 /demo 路由、无独立 Demo 域名（README 的 Demo badge 指的就是本站）；改为本页 Hero 交互演示锚点。 */
describe('首页页脚 Demo 链接：不再自指、落到真实本页演示（2026-12-20）', () => {
  const footer = source.slice(source.indexOf('<footer'), source.indexOf('</footer>'));

  it('页脚不再外链 https://wenflow.org/（当前站点根，等同重载首页）', () => {
    expect(footer, '页脚还在链 wenflow.org（自指）').not.toContain('https://wenflow.org/');
    expect(footer).not.toMatch(/href="(?:\/|\/?\?[^"]*)"/);
    expect(footer).not.toContain('href="#top"');
  });

  it('「产品演示」指向本页 Hero 交互演示的 #demo，且 id 目标真实存在、平滑滚动', () => {
    expect(footer, '页脚没有本页演示锚点').toContain('href="#demo"');
    expect(footer).toContain('@click.prevent="scrollToDemo"');
    expect(footer).toContain('产品演示');
    expect(source, '模板里没有 #demo 目标（拿不到真实落点）').toMatch(/<aside\s+id="demo"\s+class="hn-stage"/);
    expect(script, '模板事件没有绑定本页锚点滚动函数').toContain("from '@/utils/homeDemoAnchor'");
    expect(anchorHelper).toContain('function scrollToDemo()');
    expect(anchorHelper).toMatch(/getElementById\('demo'\)[\s\S]{0,80}scrollIntoView\(\{ behavior: 'smooth'/);
  });
});
