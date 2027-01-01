/**
 * 三页细节修复护栏（2026-11-06 走查：知识图谱 / 学习状态 / 学习历史）
 *
 * ① 图谱：路径下拉在 ≥1600 视口向右下漂移 40~50px——.v2-page 的 zoom（1.08~1.3）让
 *    getBoundingClientRect 返回视觉坐标，弹层数值却写在缩放子树里；分离子图上下留
 *    220px 空洞、底部节点撞图例；选中节点后其它节点 0.35 太暗、名字读不出。
 * ② 状态：单日数据整图 98% 全空、唯一点贴死右壁；「近 3 天」小字与 [近7天] 切换器矛盾；
 *    复习清单空态独占 ~100px；窗口切换器 36px 大胶囊在手机换行。
 * ③ 历史：顶部 4 个 tab 拉成 1100px 巨型跑道；总计量与日历卡内「本月」统计上下重复两遍；
 *    单列时日历格子被拉成 140px 超扁长条、无学习日没有底色像渲染缺了一半。
 * ④ 图谱二次（2026-11-07 走查）：卡贴死 sticky 导航无顶距；侧栏 [»] 绝对定位盖住
 *    16 字长标题；宽度一度改成全幅工作台（无帽满屏）被用户否掉，回到与学习状态同档
 *    （组件内 880 居中 + ≥1680 名单 1360），护栏双向锁死不许再摆到任一极端。
 */
import { describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import MkSelect from '../../../components/mk/MkSelect.vue';
import { cssPx } from '../../../test-utils/cssPx';
import { readCssBundle } from '../../../test-utils/cssBundle';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(resolve(here, rel), 'utf8');
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '');

const graph = read('../../../components/mk/MkGraph.vue');
const runtime = read('../../../components/mk/graphRuntime.ts');
const explorer = read('../../../components/mk/MkGraphExplorer.vue');
const km = read('../V2KnowledgeMap.vue');
const v2css = readCssBundle(resolve(here, '../v2.css'));
const state = read('../V2LearningState.vue');
const dash = read('../V2Dashboard.vue');
const paths = read('../V2LearningPaths.vue');
const history = read('../V2LearningHistory.vue');
/* R10：月份限定词（isCurrentMonth → 本月 / N月）随按月数据 composable 拆出，断言改读该源 */
const historyMonth = read('../useLearningHistoryMonth.ts');
const shell = read('../../../components/user/CapabilityShell.vue');
const listbox = read('../../../components/mk/useListbox.ts');

function ruleOf(src: string, selector: string): string {
  const css = strip(src);
  const start = css.indexOf(`${selector} {`);
  expect(start, `样式里没有 ${selector} 规则`).toBeGreaterThan(-1);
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
const has = (rule: string, re: RegExp) => re.test(rule);
const declOf = (rule: string, prop: string): string | null => {
  const body = rule.slice(rule.indexOf('{') + 1, rule.lastIndexOf('}'));
  for (const chunk of body.split(';')) {
    const at = chunk.indexOf(':');
    if (at < 0) continue;
    if (chunk.slice(0, at).trim() === prop) return chunk.slice(at + 1).trim();
  }
  return null;
};

describe('下拉弹层：祖先 zoom 不再把菜单推离触发框', () => {
  it('placeMenu 按累计缩放系数换算坐标（视觉坐标 ÷ scale）', async () => {
    const w = mount(MkSelect, {
      props: {
        modelValue: 'a',
        options: [
          { value: 'a', label: '行政通知起草不再被退回' },
          { value: 'b', label: '全部路径' }
        ]
      },
      // 弹层已 Teleport 到 body；原位渲染才能从 wrapper 读 style
      global: { stubs: { teleport: true } }
    });
    const trigger = w.find('.mk-select__trigger').element as HTMLElement;
    /* 模拟 .v2-page zoom:1.08：视觉宽 108 = 布局宽 100 × 1.08，视觉坐标同步偏移 */
    Object.defineProperty(trigger, 'offsetWidth', { value: 100, configurable: true });
    const gBCR = vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({
      left: 108, top: 54, right: 216, bottom: 88.56, width: 108, height: 34.56,
      x: 108, y: 54, toJSON: () => ({})
    } as DOMRect);

    await w.find('.mk-select__trigger').trigger('click');
    await flushPromises();

    const style = (w.find('.mk-select__menu').attributes('style') || '');
    /* left 108 ÷ 1.08 = 100（局部坐标），top 88.56 ÷ 1.08 + 4 ≈ 86 */
    expect(style).toContain('left: 100px');
    expect(style).toContain('top: 86px');
    expect(style).toContain('min-width: 100px');
    gBCR.mockRestore();
    w.unmount();
  });

  it('缩放换算读的是「视觉宽 ÷ 布局宽」，源码里不再直接用裸视觉坐标', () => {
    expect(listbox).toMatch(/rect\.width \/\s*\(el\.offsetWidth \|\| rect\.width\)/);
    expect(listbox, 'left 还在裸用视觉坐标').not.toMatch(/left: `\$\{Math\.round\(rect\.left\)\}px`/);
  });
});

describe('知识图谱：聚拢、取景与选中态', () => {
  it('向心引力抬一倍（分离子图不再隔出大空洞）；分层被拒的松散回退再压低引力', () => {
    expect(graph).toMatch(/gravity: looseFallback\s*\?\s*\(narrow \? 0\.16 : 0\.07\)\s*:\s*narrow \? 0\.2 : sparseGraph \? 0\.1 : \(denseGraph \? 0\.12 : 0\.16\)/);
  });

  it('布局稳定后 fitGraphView 自适应取景（48px 安全边距，松散回退 96），只在换数据时触发', () => {
    expect(strip(graph)).toContain('function fitGraphView(');
    /* 2026-11-09：换数据时先复位「用户动过视角」标记再取景；纯 resize 走 RO 那条分支。
       2026-11-29：分层布局坐标已按画布算好，不再 fit（否则右侧标签区会被缩进包围盒）。
       2026-12-05：小图（≤8 节点）把缩放上限从 1.5 放宽到 2.4——4 个点会被 1.5 档压成
       画布正中一小团，暗色下 12px 标签读不动。 */
    expect(strip(graph)).toMatch(/if \(dataChanged\) \{\s*userRoamed = false[\s\S]*?if \(!lastLayeredLayout\) fitGraphView\(lastLooseFallback \? 96 : 48, lastGraphNodeCount > 0 && lastGraphNodeCount <= 8 \? 2\.4 : 1\.5\)/);
    expect(graph).toContain('function fitGraphView(padding = 48, maxZoom = 1.5)');
    /* 有可点的缩放控件（+/−/⟲）；⟲ 在分层布局下回 zoom=1，力导向回 fitView 初始档 */
    expect(strip(graph)).toMatch(/resetView: \(\) => \{\s*userRoamed = false[\s\S]*?fitGraphView\(lastLooseFallback \? 96 : 48\)/);
  });

  it('选中态：暗色维持 0.42/0.55，亮色用更高 dim 档（0.75/0.88，避免叠白底隐身），选中节点只亮蓝描边', () => {
    /* 2026-12-21 r4：亮色下 0.42 节点（unknown #5f6f8c→#bcc3cf，对比 1.77:1）与 0.55 连线
       （#b9bec7→#d9dbe0，1.39:1）几乎隐身；改由 graphRuntime.GRAPH_DIM_OPACITY 按主题给值。 */
    expect(graph).toMatch(/dimmed === 'select' \? dim\.nodeSelect : 1/);
    expect(graph).toMatch(/touchesSelected \? 1 : dim\.edgeSelect/);
    expect(runtime).toMatch(/dark: \{ nodeSelect: 0\.42, nodeHighlight: 0\.48, nodeHover: 0\.18, edgeSelect: 0\.55, edgeHoverOther: 0\.12 \}/);
    expect(runtime).toMatch(/light: \{ nodeSelect: 0\.75, nodeHighlight: 0\.7, nodeHover: 0\.35, edgeSelect: 0\.88, edgeHoverOther: 0\.3 \}/);
    expect(graph).toMatch(/selectedIdRef\.value === node\.id\s*\n\s*\? '#2563eb'/);
  });
});

describe('知识图谱容器与顶距（2026-11-07 走查/二次/三次）：同档宽度、标题行、黄金画布高', () => {
  /* 2026-11-07 三次走查（用户裁决「以学习状态为全站标准模板」）：
     上一版是「组件内 880 + ≥1680 拓 1360」的老阶梯，在 1280/1536 下只占 54~89%，
     与邻页不齐；现改为与状态页完全同档——共享 v2.css 的 min(92vw, 1360px)。 */
  it('容器不再自钉宽度：交给 v2.css 的 min(92vw,1360) 统一档', () => {
    const rule = ruleOf(km, '.km__main');
    expect(has(rule, /max-width:\s*880px/), '本地仍钉着 880，与状态页的 1360 档不齐').toBe(false);
    expect(has(rule, /max-width:\s*none/), '不许退回全幅无帽').toBe(false);
    expect(has(rule, /width:\s*100%/)).toBe(true);
    expect(has(rule, /margin:\s*0 auto/)).toBe(true);
    expect(strip(v2css), 'v2.css 的弹性容器没覆盖到页面 main').toContain('.v2-page > main[class]:not(.entry):not(.work)');
    /* 三个自管宽度的壳必须排除（2026-11-07 用户报「登录怎么跑左侧去了」）：
       auth/ob 是满宽盒 + 内部居中，削宽后盒子贴左 → 整页左移；
       docs 自带 780 阅读列，被顶掉后正文拉到 1360。 */
    expect(strip(v2css), '认证/引导壳没排除，登录页会被推到左边').toContain(':not(.auth__main):not(.ob__main):not(.docs-main)');
  });

  it('恢复可见标题行：h1 与 .state__head 同解剖', () => {
    /* 5 个主 Tab 切换时不能只有本页没有标题行（重心跳动） */
    expect(km).toContain('class="km__head"');
    expect(km).toMatch(/<h1>知识图谱<\/h1>/);
    expect(km).not.toMatch(/<h1 class="visually-hidden">知识图谱<\/h1>/);
    const head = ruleOf(km, '.km__head');
    expect(has(head, /display:\s*flex/)).toBe(true);
    const h1 = ruleOf(km, '.km__head h1');
    expect(has(h1, /font-size:\s*calc\(22px \* var\(--mk-fs-scale\)\)/)).toBe(true);
    expect(has(h1, /font-weight:\s*800/)).toBe(true);
  });

  it('顶部呼吸与卡片内边距同状态页：24/28/48', () => {
    const rule = ruleOf(km, '.km__main');
    expect(has(rule, /padding:\s*24px 28px 48px/)).toBe(true);
  });

  it('画布高走 flex 自适应（height="100%"），不再按 DPI 推固定像素', () => {
    /* 2026-11-10 用户裁决「改成自适应」：4K 缩放下 100dvh − 282 这类固定量总会差几像素。
       现在卡片吃掉剩余高度，链路 .km → .km__main → .km__card → .mk-ge → .mk-ge__card
       → .mk-ge__body(1fr) → .mk-ge__canvas → .mk-graph(height:100%)，全部 flex。 */
    expect(km).toContain('height="100%"');
    expect(km, '不许再按视口减固定像素算画布高').not.toMatch(/height="clamp\(\d+px, calc\(100dvh/);
    const css = strip(km);
    for (const sel of ['.km {', '.km__main {', '.km__card {']) {
      expect(css, `缺少自适应链路节点 ${sel}`).toContain(sel);
    }
    expect(css).toMatch(/\.km__card :deep\(\.mk-ge__body\) \{[^}]*grid-template-rows: minmax\(0, 1fr\)/);
    /* 2026-11-10 用户补一句「不喜欢完全贴底，还是留一点空间」：卡片底边不吃到页脚，
       桌面档留一档 margin 从剩余高度里扣（页面总高仍=视口，不产生滚动）。 */
    expect(css).toMatch(/\.km__card \{[^}]*margin-bottom: 2[0-9]px/);
    /* 2026-11-10 用户走查「放大后会超出边界」：画布盒写死 height:100% 会把图例顶到盒子外
       （图例压到卡片下沿），放大后的节点于是画到图例底下。画布盒必须是「画布 + 图例」的
       纵向流，画布用 flex-basis:0 吃剩余高度，并裁掉溢出。 */
    expect(css, '画布盒不许再写死 height:100%').not.toMatch(/\.km__card :deep\(\.mk-ge__canvas\) \{[^}]*height:\s*100%/);
    expect(css).toMatch(/\.km__card :deep\(\.mk-graph-wrap\) \{[^}]*flex:\s*1 1 0%/);
    expect(css).toMatch(/\.km__card :deep\(\.mk-ge__canvas\) \{[^}]*overflow:\s*hidden/);
    /* 画布定高后侧栏要有自己的滚动出口，否则概览/详情超出部分被裁掉 */
    expect(css).toMatch(/\.km__card :deep\(\.mk-ge__side\) \{[^}]*overflow-y:\s*auto/);
    const narrow = strip(km).slice(strip(km).indexOf('@media (max-width: 1100px)'));
    expect(narrow, '移动档不该再改画布高度变量（高度已由 prop 的 clamp 统一）').not.toMatch(/--km-h-floor:/);
  });

  it('高分屏：涌现候选存在时页根仍至少一屏，图卡吃掉剩余高度（2027-01-01 修复）', () => {
    /* 2560×1440 实测：候选存在时页根 height:auto + 图卡固定 560，页面只有 923px 高，
       底部空 517px；3840×2160 空 1213px。现在页根保留 min-height=视口，图卡继续走
       基线 flex 链吃掉剩余高度；只有候选面板展开、内容超过一屏时才自然滚动。 */
    const css = strip(km);
    expect(css).toMatch(/\.km--emergent \{[^}]*min-height:\s*calc\(\(100dvh/);
    expect(css).toMatch(/\.km--emergent \.km__card \{[^}]*min-height:\s*560px/);
    expect(css, '候选存在时图卡不再写死固定高度（会在 2560/4K 底部留下大片空白）').not.toMatch(
      /\.km--emergent \.km__card :deep\(\.mk-graph\) \{[^}]*height:/
    );
  });

  it('单条路径也显示路径归属：静态标签（不是假下拉）', () => {
    expect(explorer).toContain('mk-ge__pathonly');
    expect(explorer).toContain('当前路径');
    /* 多条仍走下拉 */
    expect(explorer).toContain('showPathRail && paths.length > 1');
  });

  it('侧栏标题行 flex 化：标题弹性折行，[»] 固定宽不再截断长标题', () => {
    const head = ruleOf(explorer, '.mk-ge__side-head');
    expect(has(head, /display:\s*flex/)).toBe(true);
    expect(has(head, /align-items:\s*flex-start/)).toBe(true);
    expect(has(head, /justify-content:\s*space-between/)).toBe(true);
    expect(cssPx(declOf(head, 'gap'))).toBe(8);
    const title = ruleOf(explorer, '.mk-ge__side-title');
    expect(has(title, /flex:\s*1/)).toBe(true);
    expect(has(title, /min-width:\s*0/)).toBe(true);
    expect(has(title, /word-break:\s*break-word/)).toBe(true);
    const toggle = ruleOf(explorer, '.mk-ge__side-toggle');
    expect(has(toggle, /flex:\s*none/)).toBe(true);
    expect(has(toggle, /position:\s*absolute/), '按钮又绝对定位钉右上、盖住标题了').toBe(false);
    /* 模板顺序：head 行先开、标题在左、按钮在右 */
    const tpl = explorer.slice(0, explorer.indexOf('<script'));
    expect(tpl.indexOf('mk-ge__side-head')).toBeGreaterThan(-1);
    expect(tpl.indexOf('mk-ge__side-title')).toBeGreaterThan(tpl.indexOf('mk-ge__side-head'));
    expect(tpl.indexOf('mk-ge__side-toggle')).toBeGreaterThan(tpl.indexOf('mk-ge__side-title'));
  });

  /* 2027-01-01 HOME-01/06：桌面默认「全部路径」聚合全景，不再按节点数自动收窄到单条路径；
     仅窄屏（≤720px）且聚合图过密时自动聚焦一条在学路径，并给说明 + 「查看全部路径（N 个概念）」出口。
     页头仍不写「概念较多…」解释句，全部路径的概念数仍收进画布下拉第一项。 */
  it('桌面默认全部路径聚合；仅窄屏（≤720）自动聚焦单条路径并提示，页头不写解释句', () => {
    const autoFocus = strip(read('../knowledge-map/useKnowledgeMapAutoFocus.ts'));
    expect(autoFocus, '窄屏收窄阈值丢了').toMatch(/AUTO_NARROW_CONNECTED_NODES = 24/);
    expect(autoFocus, '窄屏判定断点不再是 720').toContain("matchMedia('(max-width: 720px)')");
    expect(autoFocus, '桌面也会走进自动收窄').toContain('if (!narrowViewport.value) return');
    expect(km, '自动聚焦逻辑又内联回宿主').toContain('useKnowledgeMapAutoFocus');
    expect(km, '宿主又按节点数自动收窄了').not.toContain('AUTO_NARROW_CONNECTED_NODES = 24');
    expect(km, '页头又长出了「概念较多…」解释句').not.toContain('概念较多（');
    expect(km).not.toContain('km__note');
    expect(km).not.toContain('function showAllPaths');
    expect(km, '全部路径的概念数没有传给画布下拉').toContain(':total-concepts="allConceptCount"');
    /* 2026-11-29 降噪：标题下不再挂「核心概念…颜色=掌握度」说明句；
       颜色语义由摘要条的四个状态计数承担。 */
    expect(km, '标题下的说明句又回来了').not.toContain('颜色=掌握度');
  });

  it('画布缩放/侧栏开关在桌面与移动档都放大热区', () => {
    const css = strip(km);
    expect(css).toMatch(/\.km__card :deep\(\.mk-ge__zoom-btn\) \{[^}]*width: 40px/);
    expect(css).toMatch(/@media \(max-width: 1100px\)[\s\S]*?\.mk-ge__zoom-btn\) \{[^}]*width: 44px/);
  });
});

describe('学习状态：单日折线图与卡头紧凑化', () => {
  it('「近 N 天」可见小字撤除（与 [近7天] 切换器矛盾），读屏口径保留', () => {
    const live = strip(state);
    expect(live).not.toContain('drawnSpanLabel');
    expect(live, '实画天数读屏口径仍在').toContain('近 ${activeSeries.value.length} 天');
  });

  it('右缘 36px 内边距，末点不再贴死右边框；单点居中', () => {
    expect(state).toMatch(/const RIGHT_INSET = 36;/);
    expect(state).toContain('const plotX1 = chartW - chartPad - RIGHT_INSET;');
    expect(state).toContain('const POINT_INSET = 12;');
    expect(state).toContain('const usableW = plotX1 - plotX0 - POINT_INSET * 2;');
    expect(state).toContain('const x = n === 1 ? plotX0 + POINT_INSET + usableW / 2 : plotX0 + POINT_INSET + step * i;');
  });

  it('未观测日不补 0（2026-11-22 走查：补 0 会把没学的日子判成「需要休息」）', () => {
    const live = strip(state);
    // 缺失值保持 null：不进分档函数、不参与状态判断，单日数据靠图上的实点表达
    expect(live).not.toContain('days[i].ktl = 0;');
    /* 上一版补 0 方案的 0 基准虚线 lead 保持退场 */
    expect(live).not.toContain('leadPaths');
    expect(live).not.toContain('.ff-lead');
  });

  it('窗口切换器是 36px 触控友好分段控件（8px 圆角 / 12px 字号）', () => {
    const item = ruleOf(state, '.seg__item');
    expect(has(item, /min-height:\s*36px/)).toBe(true);
    // 2026-12-16 设计契约：分段器项走控件档 8px；2026-12-25 触控热区抬至 36px。
    expect(cssPx(declOf(item, 'border-radius'))).toBe(8);
    expect(has(item, /font-size:\s*calc\(12px \* var\(--mk-fs-scale\)\)/)).toBe(true);
  });

  it('页头三合一 KPI 胶囊已删除：三个数字只在各自出处展示', () => {
    const live = strip(state);
    expect(live, '页头 KPI 胶囊又回来了').not.toContain('class="kpis"');
    expect(live).not.toContain('state__head-side');
    expect(live).not.toContain('kpiWeekDisplay');
  });

  it('复习清单空态落在卡头右侧，body 只在有必要时渲染', () => {
    const live = strip(state);
    expect(live).not.toContain('rlist__empty');
    expect(live).toContain('v-else-if="!reviewLoading && !reviewLoadFailed && !reviewRows.length"');
    expect(live).toContain('v-if="reviewLoading || reviewLoadFailed || reviewRows.length" class="band__body"');
  });

  it('学习偏好默认折叠（details 无 open 属性）', () => {
    expect(state).toMatch(/<details v-if="preferenceItems\.length && hasAnyLoad" class="card band sidecard pref-fold">/);
  });

  it('窄屏页脚贴底：页级不再给 state 追加 84px 底距（会落在页脚下方）', () => {
    /* 2026-11-24 用户走查：AI 提示被托到 dock 上方一条空白带里。
       84px 只留给没有自带页脚的知识图谱页。 */
    const css = strip(v2css);
    expect(css).not.toMatch(/html \.v2-page\.state\s*\{/);
    expect(css).toMatch(/html \.v2-page\.km\s*\{[^}]*padding-bottom:\s*calc\(84px/);
  });
});

describe('学习历史：Tab 栏、双栏与格子', () => {
  it('分段器 fit-content 左对齐（外轨 12px / 分段项 8px / 36 高档），右侧有页面级插槽', () => {
    const seg = ruleOf(shell, '.uc__seg');
    expect(has(seg, /display:\s*inline-grid/)).toBe(true);
    /* 2026-12-16 设计契约首批：分段器外轨 12px、分段项 8px（原 8 / 6） */
    expect(cssPx(declOf(seg, 'border-radius'))).toBe(12);
    const segBtn = ruleOf(shell, '.uc__seg__btn');
    expect(cssPx(declOf(segBtn, 'border-radius'))).toBe(8);
    expect(strip(shell)).toContain('<slot name="seg-right" />');
  });

  it('全量统计行整行删除（与日历卡内「本月」口径读成两遍）', () => {
    const live = strip(history);
    expect(live).not.toContain('history__stats');
    expect(live).not.toContain('loadStats');
    /* 全量口径出口只剩 /learning/stats 调用也随之撤除 */
    expect(live).not.toContain("/learning/stats'");
    /* 日历卡内的月份限定词保留（当月写「本月」，翻到历史月写「N月」），
       且时长与学习状态页同口径切小时 */
    expect(live).toContain('{{ monthScopeLabel }} <b>{{ monthTotalParts.value }}</b> {{ monthTotalParts.unit }}');
    expect(historyMonth).toContain("isCurrentMonth.value ? '本月'");
    expect(live).toContain('function fmtMinutes(');
  });

  it('≥1024 左月历 38% + 右列表 62% 双栏', () => {
    const css = strip(history);
    const desk = css.slice(css.indexOf('@media (min-width: 1024px)'));
    expect(desk, '双栏规则缺失').toMatch(/grid-template-columns:\s*minmax\(0, 38fr\)\s+minmax\(0, 62fr\)/);
    expect(desk).toMatch(/\.history__month\s*\{[^}]*grid-column:\s*1/);
    expect(desk).toMatch(/\.history__body > \.history__list\s*\{[^}]*grid-column:\s*2/);
  });

  it('日历明暗分层：非当月压到 0.22，当月无学习日不再带底框', () => {
    expect(history).toMatch(/\.mday--outside, \.mday--future \{[^}]*opacity: 0\.22;/);
    /* h0 与未来日同一份干净底，只高亮有学习时长的日期 */
    expect(history).toMatch(/\.mday--h0 \{ background: none;/);
    expect(history).toMatch(/\.lg--0 \{ background: color-mix\(in srgb, var\(--ink\) 4%, transparent\)/);
  });

  it('记录行状态标签与动作链接同一行（全宽度口径）', () => {
    const aside = ruleOf(history, '.history__aside');
    expect(has(aside, /flex-direction:\s*row/)).toBe(true);
    /* 旧「窄屏才横排」的例外规则已并入基础规则 */
    expect(strip(history)).not.toMatch(/\.history__aside\s*\{[^}]*flex-direction:\s*column/);
  });
});

describe('学习路径页头（2026-11-07）：与知识图谱同构，空态上方有文案', () => {
  /* 2026-11-05 曾以「顶栏已写页名」为由把页头整块删掉，结果空态页顶部只剩一块居中图标，
     与知识图谱并排看秃一截（用户「我喜欢图谱的空态设计，上面有点文案」）。
     这里双向锁死：页头必须在，且解剖必须与 .km__head 同档。 */
  it('可见 h1，解剖对齐 .km__head（图谱页头已降噪，只留标题）', () => {
    expect(paths).toContain('class="paths__head"');
    expect(paths).toMatch(/<h1>学习路径<\/h1>/);
    const head = ruleOf(paths, '.paths__head');
    expect(has(head, /display:\s*flex/)).toBe(true);
    expect(has(head, /padding-bottom:\s*2px/)).toBe(true);
    const h1 = ruleOf(paths, '.paths__head h1');
    expect(has(h1, /font-size:\s*calc\(22px \* var\(--mk-fs-scale\)\)/)).toBe(true);
    expect(has(h1, /font-weight:\s*800/)).toBe(true);
    const sub = ruleOf(paths, '.paths__head p');
    expect(has(sub, /font-size:\s*calc\(13px \* var\(--mk-fs-scale\)\)/)).toBe(true);
    /* 与图谱的对照只比 h1（22/800）。图谱副标题已删，不再要求两边都有 p。 */
    const decls = (rule: string) => rule.slice(rule.indexOf('{'));
    expect(decls(ruleOf(km, '.km__head h1'))).toBe(decls(ruleOf(paths, '.paths__head h1')));
  });

  it('页头是 main 的首个子元素：加载 / 失败 / 空态三种情况下都在', () => {
    const stripped = strip(paths);
    const tpl = stripped.slice(0, stripped.indexOf('<script'));
    const head = tpl.indexOf('paths__head');
    expect(head).toBeGreaterThan(tpl.indexOf('main class="paths__main"'));
    /* 放在 loading 之前 = 三种状态（loading / loadError / 列表与空态）共用同一页头 */
    expect(head).toBeLessThan(tpl.indexOf('paths__loading'));
  });

});

describe('高分屏：连续容器上限 + 学习台纵向填充（2026-12-02）', () => {
  it('1280+ 容器改用连续 clamp(1120px, 82vw, 1600px)，常规档仍保持 92vw', () => {
    expect(v2css).toMatch(/@media \(min-width: 1280px\) \{[\s\S]*?--vp-container: clamp\(1120px, 82vw, 1600px\)/);
    expect(v2css, '常规档 92vw 被大屏档覆盖了').toContain('max-width: min(92vw, var(--vp-container))');
  });

  it('2560+ 容器按 62.5% 等比放大到 4K（2560=1600 / 3840=2400），不再缩成 42% 小岛', () => {
    expect(v2css).toMatch(/@media \(min-width: 2560px\) \{[\s\S]*?--vp-container: clamp\(1600px, 62\.5vw, 2400px\)/);
  });

  it('大屏学习台最多露 15 条路径，常规档仍锁 6 条', () => {
    expect(dash).toContain('.slice(0, 15)');
    expect(dash).toContain("'pathrail__item--extra': pi >= 6");
    expect(dash).toMatch(/\.pathrail__item--extra \{ display: none; \}/);
    expect(dash).toMatch(/@media \(min-width: 1800px\) and \(min-height: 1150px\) \{[\s\S]*?\.pathrail__item--extra \{ display: grid; \}/);
  });

  it('高视口路径栏吃掉剩余高度，页脚仍吸底', () => {
    expect(dash).toContain(':class="{ \'pathrail--fill\': pathRail.length >= 12 }"');
    expect(dash).toMatch(/\.dash__main \{[\s\S]*?grid-template-rows: auto auto auto minmax\(0, 1fr\)/);
    expect(dash).toMatch(/\.pathrail--fill \.pathrail__list \{[\s\S]*?grid-auto-rows: minmax\(48px, 1fr\)/);
  });

  it('goal 入口/会话在 2K/4K 同步放宽：内列 1080/1200，聊天列 960/1040', () => {
    expect(v2css).toMatch(/@media \(min-width: 2200px\) \{[\s\S]*?\.v2-page\.goal main\.entry \.entry__hero[\s\S]*?max-width: 1080px/);
    expect(v2css).toMatch(/@media \(min-width: 2800px\) \{[\s\S]*?\.v2-page\.goal main\.entry \.entry__hero[\s\S]*?max-width: 1200px/);
    expect(v2css).toMatch(/@media \(min-width: 2800px\) \{[\s\S]*?\.v2-page\.goal \.work \{ max-width: 1840px; \}/);
    expect(v2css).toMatch(/@media \(min-width: 2800px\) \{[\s\S]*?\.v2-page\.goal \.chat__scroll > \*,[\s\S]*?max-width: 1040px/);
  });

  it('双栏比例改成 1.55:1，右侧有 340px 地板，不随容器变宽漂移', () => {
    expect(dash).toContain('grid-template-columns: minmax(0, 1.55fr) minmax(340px, 1fr)');
  });

  it('学习台与知识图谱不再单独覆写容器上限，与全站顶栏和其余页严格同宽', () => {
    expect(v2css).not.toMatch(/\.v2-page\.dash \{ --vp-container:/);
    expect(km).not.toContain('max-width: 1400px');
    expect(dash).toContain('.week { grid-column: 2; grid-row: 3; align-self: start; align-content: start; }');
  });

  it('大屏页脚仍吸底：不把页脚提到内容末尾造成下方空洞', () => {
    expect(dash, '页脚吸底被移除，会悬在内容末尾').toContain('.dash__foot {');
    expect(dash).toMatch(/\.dash__foot \{\s*margin-top: auto;/);
    expect(dash, '又出现「页脚紧跟内容」的大屏覆盖').not.toContain('.v2-page.dash > main { flex: 0 0 auto; }');
  });
});
