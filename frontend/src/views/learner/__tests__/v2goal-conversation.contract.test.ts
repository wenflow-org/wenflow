/**
 * V2GoalConversation 静态契约合并套件。
 *
 * 2026-12-01 测试治理：原 8 个按走查批次拆分的源码锁文件合并为一个 contract suite。
 * 每个 suite 仍在独立函数作用域内定义自己的 CSS/AST helper，断言与覆盖不变；
 * 只是减少文件碎片，方便后续整体替换为视觉/行为测试。
 *
 * 2026-12-14 页面拆分：主 SFC 改为「主文件 + goal-conversation/ 子组件 +
 * learning/goal-conversation composable + 独立 CSS」后，本套件统一从
 * test-utils/goalConversationBundle 读取聚合 source / 缝合后的模板 AST / 聚合样式；
 * 断言语义与拆分前等价，未删除任何判例。
 */

import { describe, expect, it } from 'vitest';

import { cssPx } from '../../../test-utils/cssPx';
import { goalConversationBundle } from '../../../test-utils/goalConversationBundle';

function suite_chat_dock_test(): void {
/**
 * 「目标规划」底部三段布局与冗余元素退役的护栏（2026-11-06 走查·四项定稿）
 *
 * 病根：待确认条/输入区/元数据行原本是 .chat 的并列 flex 子项，三者之间靠
 * `::before { background: linear-gradient(180deg, transparent, var(--canvas)) }`
 * 假装分隔。这个渐变在暗色下读成一条黑带、浅色下读成灰蓝脏带，还盖掉了贴底气泡
 * 下缘的描边——用户三张截图点名「学习方案 · 待确认 上下的黑边」。
 *
 * 修复口径：布局本身保证不重叠，不再用遮罩粉饰。
 *  1) 贴底坞 .chat__dock 是唯一的贴底容器：待确认条 / 输入区 / 元数据行在里面，
 *     滚动区在坞上方自然结束；坞透明、无边框、无渐变伪元素。
 *     2026-11-18 用户复选：待确认条保持在输入框上方，不随消息流滚动。
 *  2) 消息反馈栏（👍👎🔄📋）整体退役——澄清期每轮都是问句，复制/重新生成没有对象，
 *     手机上每轮白吃 ~36px。
 *  3) 路径预览弹窗（Modal）里的 ⓘ「内容由 AI 生成」整行删除，全断面唯一出口是
 *     输入框正下方的 .chat__under-hint。
 *  4) PC 也不再给 AI 消息挂头像（含「正在梳理关键信息」的等待态）。
 */

const source = goalConversationBundle.source;
const errors = goalConversationBundle.parseErrors;
const root = goalConversationBundle.templateRoot as unknown as TplNode | undefined;

type TplNode = { type: number; tag?: string; props?: { name?: string; value?: { content?: string } }[]; children?: TplNode[] };
const classOf = (n: TplNode): string =>
  ((n.props || []).find((p) => p.name === 'class')?.value?.content || '').trim();
const hasClass = (n: TplNode, cls: string): boolean => classOf(n).split(/\s+/).includes(cls);

function nodes(root: TplNode, pred: (n: TplNode) => boolean): TplNode[] {
  const found: TplNode[] = [];
  const walk = (n: TplNode) => {
    if (n.type === 1 && pred(n)) found.push(n);
    (n.children || []).forEach(walk);
  };
  walk(root);
  return found;
}

const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '');

function ruleOf(selector: string): string {
  const css = stripComments(source);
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

function decl(rule: string, prop: string): string | null {
  const m = new RegExp(`(?:^|[;{\\s])${prop}\\s*:\\s*([^;]+);`).exec(rule);
  return m ? m[1].trim() : null;
}

describe('底部三段：贴底坞取代渐变遮罩', () => {
  it('模板里恰好一个 .chat__dock，贴底元素都在里面', () => {
    expect(errors).toEqual([]);
    expect(root, '模板 AST 解析失败').toBeTruthy();
    const docks = nodes(root as TplNode, (n) => hasClass(n, 'chat__dock'));
    expect(docks.length, '.chat__dock 应恰好一处（多了就是两套底流）').toBe(1);

    const inside = new Set<string>();
    for (const child of docks[0].children || []) {
      if (child.type !== 1) continue;
      for (const cls of ['proposal-invite', 'composer', 'chat__under-hint', 'composer--entry']) {
        if (hasClass(child, cls)) inside.add(cls);
      }
    }
    for (const cls of ['proposal-invite', 'composer', 'chat__under-hint']) {
      expect(inside.has(cls), `${cls} 没进 .chat__dock：并列 flex 子项会重新引入遮挡`).toBe(true);
    }
    /* 2026-11-20：路径创建/生成进度统一收进右上角通知中心，对话底坞不再出现生成 pill。 */
    expect(source, '生成 pill 已从目标页退役，不应在坞或模板任何位置复活').not.toContain('gen-pill');
    /* 用户 2026-11-18 复选：确认面板保持在输入框上方，不随消息流滚走 */
    const scrolls = nodes(root as TplNode, (n) => hasClass(n, 'chat__scroll'));
    expect(scrolls.length, '会话流滚动区应恰好一处').toBe(1);
    const inlineInvites = nodes(scrolls[0], (n) => hasClass(n, 'proposal-invite'));
    expect(inlineInvites.length, '确认条不应再出现在对话滚动区内').toBe(0);
    /* 入口态的 composer 在 .entry 里，不许被一起收进会话态的坞 */
    expect(inside.has('composer--entry'), '入口态输入区不该进会话态坞').toBe(false);
  });

  it('out_of_scope 只做内部边界，不在确认面板展示「本轮暂不展开」', () => {
    expect(source).not.toContain('本轮暂不展开');
    expect(source).not.toContain('reviewProposal.skip');
    expect(source).not.toContain('proposal__skip-list');
  });

  it('滚动区不再为悬浮条补底衬（--pill / --invite 两个 class 判例退役）', () => {
    expect(source).not.toContain('chat__scroll--pill');
    expect(source).not.toContain('chat__scroll--invite');
    expect(source, '滚动区只应剩 blur/哑火一个修饰类').toContain("'chat__scroll--dim': showProposal");
  });

  it('坞与输入区都不再有渐变伪元素或分割线', () => {
    const css = stripComments(source);
    expect(css, '输入区上方的渐变遮罩（深色黑带根源）不许复辟').not.toMatch(/\.composer::before/);
    expect(css, '待确认条上方的渐变遮罩（本次核心 Bug）不许复辟').not.toMatch(/\.proposal-invite::before/);
    const dock = ruleOf('.chat__dock');
    expect(decl(dock, 'display')).toBe('flex');
    expect(decl(dock, 'background')).toBe('transparent');
    expect(decl(dock, 'border'), '坞不能自带分割线（层次靠留白）').toBeNull();
    expect(decl(dock, 'box-shadow')).toBeNull();
    expect(decl(dock, 'flex')).toBe('0 0 auto');
  });

  it('坞里的待确认条只有外框，没有上下分割线', () => {
    const invite = ruleOf('.proposal-invite');
    expect(decl(invite, 'border-top'), '待确认条上方不许再画分割线').toBeNull();
    expect(decl(invite, 'border-bottom'), '待确认条下方不许再画分割线').toBeNull();
  });
});

describe('消息反馈栏退役（目标规划页不挂 👍👎🔄📋）', () => {
  it('模板里没有 MessageActions / 操作条容器', () => {
    expect(source).not.toContain('<MessageActions');
    expect(source).not.toContain('MessageActions.vue');
    expect(source).not.toContain('msg__content--actions');
    expect(source).not.toContain('msg__bubble--relative');
  });

  it('随之无引用的处理器与依赖不残留（否则 vue-tsc 会报未使用）', () => {
    for (const dead of ['hoveredMsgId', 'onBubbleEnter', 'onBubbleLeave', 'copyMessage', 'sendMessageFeedback', 'regenerateMessage']) {
      expect(source, `${dead} 已无派发方`).not.toContain(dead);
    }
    expect(source).not.toContain("from '@/utils/clipboard'");
    expect(source).not.toContain("from '@/api/feedback'");
  });

  it('失败恢复仍留在气泡内联「重试」上', () => {
    expect(source).toContain('class="msg__retry"');
  });
});

describe('AI 声明只有一个出口（输入框正下方）', () => {
  it('路径预览弹窗的 .proposal__note 里没有 ⓘ 声明', () => {
    const notes = nodes(root as TplNode, (n) => hasClass(n, 'proposal__note'));
    expect(notes.length, '弹窗说明块应仍存在（资料提示/生成提示）').toBeGreaterThan(0);
    for (const note of notes) {
      const hasNote = nodes(note, (n) => n.tag === 'AiContentNote').length > 0;
      expect(hasNote, '弹窗里不许再挂 AI 声明（与确认按钮抢焦点）').toBe(false);
    }
  });

  it('全模板只剩两处 AiContentNote：会话态 under-hint + 入口态输入框提示行', () => {
    const all = nodes(root as TplNode, (n) => n.tag === 'AiContentNote');
    expect(all.length, '声明出口应恰好两处（会话态 1 + 入口态 1）').toBe(2);
    expect(source).toContain('class="chat__under-hint"');
    /* 2026-11-07 走查 图2：入口态原先另有一份沉在 .goal__foot（margin-top:auto 贴视口最底），
       1440p 下离输入框几百像素；现并入输入框下方那行（与「Enter 发送 · Shift+Enter 换行」同行）。 */
    expect(source).toContain('class="composer__hint"');
    expect(source, '入口态页脚那份声明应已撤除').not.toContain('goal__ai-note');
  });
});

describe('PC 不再给 AI 消息挂头像（含等待态）', () => {
  it('模板里没有头像元素或头像样式', () => {
    expect(source).not.toContain('msg__avatar');
    /* 全页唯一的 <img> 是未登录门的品牌标（登录后才能进来的会话流里不逐条自报家门） */
    const imgs = nodes(root as TplNode, (n) => n.tag === 'img');
    expect(imgs.length, '会话流里不该再有头像 <img>').toBe(1);
    expect(classOf(imgs[0]), '唯一保留的 <img> 必须是未登录门品牌标').toBe('login-gate__logo');
  });
});
}
suite_chat_dock_test();

function suite_composer_box_test(): void {
/**
 * 「目标规划」会话态输入盒的护栏（2026-10-08，390×844 实测 + 独立视觉审查）
 *
 * 病根一：回形针带着一个 margin-top 偏移，注释写着「按钮 32 高」——那是旧尺寸的算法，
 * 按钮早已 44。而 .composer__box 是 align-items:flex-end 的 flex 容器，盒高由最高子项决定，
 * 于是这 4.5px 既把输入盒从 57 撑到 61.3（单行文字 16px，61 的盒子大半是死白），
 * 又把回形针中心压到 705.3、比首行文字中线 703.3 低 2px（发送键同因贴底而偏 2px）。
 * 按钮与内容区等高时 flex-start 的中心本就落在首行中线上，偏移纯属多余。
 *
 * 病根二：会话态底条与入口态 hero 输入共用同一档控件尺寸（44px），单行盒子被撑到 61px。
 * 会话态是常驻底条，控件收到 36 后盒高 ≈49，盒子贴着文字；红色停止键也不再是整条最重的一块。
 * 入口态保持 44 不动：它既是首屏 hero 输入，也是 mobile:spec 的量测态（375 视口跑
 * /goal-conversation 入口态，lt44 预算只有 2），动它会改门禁口径。
 *
 * 本护栏锁四件事：
 *  1) 基础规则与移动块里都不再有 .composer__attach 的 margin-top 偏移；
 *  2) 会话态盒 min-height 收到 48、回形针与发送键同档 36；
 *  3) 入口态的 .composer__send 仍是 44（不许把门禁量测态一起收小）；
 *  4) 会话态 textarea 上下内边距与 36 控件档配套（6px → 内容 36，三者中线重合）。
 *
 * 2026-11-06 走查：会话态输入区收进 .chat__dock（严格 flex 三段），
 * 四条钩子选择器由 `.chat > .composer …` 改为 `.chat__dock > .composer …`。
 */

const source = goalConversationBundle.source;

function mobileBlock(): string {
  const marker = '@media (max-width: 1100px) {';
  const start = source.indexOf(marker);
  expect(start, `文件里没有 ${marker}`).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`${marker} 不闭合`);
}

/** 注释里也会出现「margin-top:」这类字样，先剥掉再解析，否则会把注释文本读成声明 */
const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '');

function ruleOf(cssRaw: string, selector: string): string {
  const css = stripComments(cssRaw);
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

function decl(rule: string, prop: string): string | null {
  const m = new RegExp(`(?:^|[;{\\s])${prop}\\s*:\\s*([^;]+);`).exec(rule);
  return m ? m[1].trim() : null;
}

describe('会话态移动输入盒：控件贴中线、盒子贴文字', () => {
  const mobile = mobileBlock();

  it('回形针不再用过期的 margin-top 偏移（按钮 44 与内容区等高，flex-start 即中线对齐）', () => {
    expect(decl(ruleOf(source, '.composer__attach'), 'margin-top')).toBeNull();
    expect(
      stripComments(mobile),
      '移动块里仍给 .composer__attach 写了 margin-top：它会把回形针压低 2px 并撑高输入盒'
    ).not.toMatch(/\.composer__attach\s*\{[^}]*margin-top\s*:/);
  });

  it('会话态收紧到 36 档，入口态仍保留 44 触控尺寸（后者是 mobile:spec 的量测态）', () => {
    expect(decl(ruleOf(mobile, '.chat__dock > .composer .composer__box'), 'min-height')).toBe('48px');
    for (const selector of ['.chat__dock > .composer .composer__attach', '.chat__dock > .composer .composer__send']) {
      const rule = ruleOf(mobile, selector);
      expect(decl(rule, 'width'), `${selector} 宽度没收紧`).toBe('36px');
      expect(decl(rule, 'height'), `${selector} 高度没收紧`).toBe('36px');
    }
    const entrySend = ruleOf(mobile, '.composer__send');
    expect(decl(entrySend, 'width'), '入口态发送键被一起收小了，会改 mobile:spec 的 lt44 口径').toBe('44px');
    expect(decl(entrySend, 'height')).toBe('44px');
  });

  it('会话态 textarea 上下内边距与 36 控件档配套（内容 36 → 三者中线重合）', () => {
    expect(decl(ruleOf(mobile, '.chat__dock > .composer .composer__textarea'), 'padding')).toBe('6px 0');
  });

  it('输入盒四边内边距等距（左 16 让回形针一侧多缩进 8px，整条控件重心偏左）', () => {
    const box = ruleOf(source, '.composer__box');
    const padding = (decl(box, 'padding') || '').split(/\s+/).filter(Boolean);
    // 一值形式即四边等距；多值形式必须是四个相同的值
    const sides = padding.length === 1
      ? [padding[0], padding[0], padding[0], padding[0]]
      : padding;
    expect(sides, `.composer__box padding 不是四边等距：${decl(box, 'padding')}`).toHaveLength(4);
    expect(new Set(sides).size, `四边取值不一致：${sides.join(' ')}`).toBe(1);
  });
});
}
suite_composer_box_test();

function suite_composer_footer_test(): void {
/**
 * 「目标规划」输入区底部提示条的护栏（2026-10-07，移动端 390/320 实测 + 独立视觉审查）
 *
 * 病根一：移动端把「新目标」按钮塞进输入框下的元数据条（字数计数 + AI 声明）里。
 * 独立视觉审查的结论是三条：① 那一条被用户读作被动状态文本，动作按钮放进去等于藏起来；
 * ② 它的描边药丸样式与页面上方的「快捷补充」建议 chip 同形，但行为相反（一个填入输入框、
 * 一个离开当前会话），会诱导误点；③ 它正上方 30px 就是底部导航的「目标规划」tab，
 * 两者目的地是同一片区域、无从区分。
 * 而「开始另一个目标」本来就有出口：点底部「目标规划」进入无参路由，
 * route.params watcher 走 resetToEntry，并保留「继续上次的规划」恢复入口（390 实测可复现）。
 * 因此该按钮是冗余的，已删除，连同已无派发方的 v2:new-goal 监听链。
 *
 * 病根二：输入盒有 ≈295px 的硬下限，≤355 视口顶出列宽（320 实测右缘 321.3 > 视口 320）。原因是
 * 各级 flex/grid 项的 min-width:auto —— textarea 没写 cols（浏览器按 cols=20 给内在最小宽），
 * 而承载它的 .composer__box 是单列 grid 的 grid item，两者都要显式归零才真的能收缩。
 *
 * 本护栏锁四件事：
 *  1) 提示条里不许再出现按钮/链接（它是元数据行，不是动作行）；
 *  2) .composer__hint 的左右内缩与 .composer 的左右内边距一致（否则提示条比输入框多探出去）；
 *  3) textarea 与 .composer__box 都显式 min-width:0（两级都归零才生效，缺一不可）；
 *  4) 提示条内文本一律 ≥12px（mobile:spec 的 fonts 门禁）。
 */

const source = goalConversationBundle.source;

type TplNode = { type: number; tag?: string; props?: { name?: string; value?: { content?: string } }[]; children?: TplNode[] };
const classOf = (n: TplNode): string =>
  ((n.props || []).find((p) => p.name === 'class')?.value?.content || '').trim();

/** 取模板里 class 含指定类名的**全部**元素（同页有入口态与会话态两个 .composer__hint，
    只取第一个会让断言落在另一个节点上变成空转） */
function templateNodesWithClass(root: TplNode, cls: string): TplNode[] {
  const found: TplNode[] = [];
  const walk = (n: TplNode) => {
    if (n.type === 1 && classOf(n).split(/\s+/).includes(cls)) found.push(n);
    (n.children || []).forEach(walk);
  };
  walk(root);
  return found;
}

function mediaBlockByMarker(marker: string): string {
  const start = source.indexOf(marker);
  expect(start, `文件里没有 ${marker}`).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`${marker} 不闭合`);
}

function wideBlock(): string {
  return mediaBlockByMarker('@media (min-width: 1101px) {');
}

function mobileBlock(): string {
  const marker = '@media (max-width: 1100px) {';
  const start = source.indexOf(marker);
  expect(start, `文件里没有 ${marker}`).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`${marker} 不闭合`);
}

/** 注释里也会出现「min-width:auto」这类字样，先剥掉再解析声明，否则会把注释文本读成声明值 */
const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '');

function ruleOf(cssRaw: string, selector: string): string {
  const css = stripComments(cssRaw);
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

function decl(rule: string, prop: string): string | null {
  const m = new RegExp(`(?:^|[;{\\s])${prop}\\s*:\\s*([^;]+);`).exec(rule);
  return m ? m[1].trim() : null;
}

const px = (v: string | null): number | null => {
  if (v === null) return null;
  // 2026-12-03：calc(Npx * var(--mk-fs-scale)) 取 N 作基准字号（档位只会往上放大）
  const scaled = /^calc\(\s*(-?[\d.]+)px\s*\*/.exec(v);
  if (scaled) return Number(scaled[1]);
  if (v === '0') return 0;
  const m = /^(-?[\d.]+)px$/.exec(v);
  return m ? Number(m[1]) : null;
};

describe('输入区底部提示条：只放元数据，不放动作', () => {
  const errors = goalConversationBundle.parseErrors;
  const root = goalConversationBundle.templateRoot as unknown as TplNode | undefined;

  it('提示条里都没有按钮或链接（动作不再混进元数据行）', () => {
    expect(errors).toEqual([]);
    expect(root, '模板 AST 解析失败').toBeTruthy();
    /* 2026-11-06 走查：会话态元数据并入 .chat__under-hint（输入框正下方），提示条只剩入口态一处 */
    const hints = templateNodesWithClass(root as TplNode, 'composer__hint');
    expect(hints.length, '模板里 .composer__hint 应只剩入口态一处').toBe(1);
    const underHints = templateNodesWithClass(root as TplNode, 'chat__under-hint');
    expect(underHints.length, '会话态元数据行应挂在输入框正下方').toBe(1);
    const interactive: string[] = [];
    for (const hint of [...hints, ...underHints]) {
      const walk = (n: TplNode) => {
        if (n.type === 1 && (n.tag === 'button' || n.tag === 'a' || n.tag === 'router-link')) {
          interactive.push(n.tag);
        }
        (n.children || []).forEach(walk);
      };
      (hint.children || []).forEach(walk);
    }
    expect(
      interactive,
      `.提示条里出现了 ${interactive.join(', ')}：它是元数据行，动作按钮会被读作被动状态文本`
    ).toEqual([]);
  });

  it('「新目标」按钮与其死事件链已移除（出口由底部「目标规划」tab 承担）', () => {
    expect(templateNodesWithClass(root as TplNode, 'composer__new-goal')).toEqual([]);
    expect(source, 'v2:new-goal 已无派发方，不该再留监听').not.toContain("addEventListener('v2:new-goal'");
    expect(source).not.toContain('function onNewGoalEvent');
  });

  it('移动端 hint dock 整套退役（2026-11-06）：绝对定位缝不再存在', () => {
    const block = mobileBlock();
    expect(block, '移动端媒体块里不该再有 hint 规则（主元数据行已并入 under-hint）').not.toContain('.composer__hint');
    expect(source).not.toContain('composer__hint-right');
    expect(source, 'under-hint 基础档应隐藏（移动端位置被底部导航接管），PC 档规则在 ≥1101 块里').toContain('.chat__under-hint { display: none; }');
  });

  it('两级 min-width:0 都在（缺一级就压不回列宽）', () => {
    expect(decl(ruleOf(source, '.composer__textarea'), 'min-width'), 'textarea 没归零 → 保留 cols=20 的内在最小宽').toBe('0');
    expect(decl(ruleOf(source, '.composer__box'), 'min-width'), '.composer__box 是 grid item，min-width:auto 会把整列撑到 ≈295px').toBe('0');
  });

  it('提示条文本不低于 12px（mobile:spec 的 fonts 口径）', () => {
    const sizes = [
      decl(ruleOf(source, '.composer__hint'), 'font-size'),
      decl(ruleOf(source, '.composer__count'), 'font-size'),
      decl(ruleOf(wideBlock(), '.chat__under-hint'), 'font-size'),
    ];
    for (const raw of sizes) {
      const size = px(raw);
      expect(size, `提示条没读到 font-size`).not.toBeNull();
      expect(size!, `提示条字号 ${size} < 12，会破 fonts 门禁`).toBeGreaterThanOrEqual(12);
    }
  });

  it('under-hint：AI 声明与快捷键同行居中，仅 PC 档显示（≥3500 计数同源）', () => {
    /* 2026-11-06 走查：免责行从对话流顶部挪到输入框正下方，与快捷键合并单行浅灰小字 */
    const wide = wideBlock();
    const under = ruleOf(wide, '.chat__under-hint');
    expect(decl(under, 'justify-content')).toBe('center');
    expect(px(decl(under, 'font-size'))).toBeGreaterThanOrEqual(12);
    expect(source).toContain('<AiContentNote />');
    expect(source).toContain('SEND_SHORTCUT_HINT');
    expect(source).toContain('input.length >= 3500');
    /* 对话流顶部的免责行整体退役（2026-11-06 二次走查：移动端黑洞+免责行头顶）——
       全断面声明唯一出口 = under-hint */
    expect(source).not.toContain('chat__ai-note');
  });
});
}
suite_composer_footer_test();

function suite_jump_bottom_test(): void {
/**
 * 目标规划页：长对话「回到底部」入口（2026-11-11 长会话走查）。
 *
 * 此前 onScrollPin 只维护一个非响应式的 pinToBottom：用户上翻阅读后，新消息到达不会跟随，
 * 页面也没有任何回到最新的入口，只能一路手动滑到底。修法是把贴底状态做成响应式，
 * 离开底部时浮出一颗按钮；点击恢复贴底。这里锁住模板入口与关键样式，
 * 防止后续「屏效比」清理误删。
 */

const source = goalConversationBundle.source;
const css = source.replace(/\/\*[\s\S]*?\*\//g, '');

function ruleOf(selector: string): string {
  const start = css.indexOf(`${selector} {`);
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
const decl = (rule: string, prop: string): string | null =>
  new RegExp(`(?:^|[;{\\s])${prop}\\s*:\\s*([^;]+);`).exec(rule)?.[1]?.trim() ?? null;

/** 从 @media 起点取一个按大括号配平的整块（含嵌套 @media）。 */
function mediaBlockAt(at: number): string {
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

describe('目标规划：回到底部', () => {
  it('只在离开底部时渲染，带可读文案与 aria-label', () => {
    expect(source).toContain('v-if="!atBottom"');
    expect(source).toContain('class="chat__jump"');
    expect(source).toContain('aria-label="回到底部"');
    expect(source).toContain('@click="jumpToLatest"');
    expect(source).toContain('atBottom.value = pinToBottom');
  });

  it('桌面档浮标钉在输入坞上方、不参与滚动区高度', () => {
    const rule = ruleOf('.chat__jump');
    expect(decl(rule, 'position')).toBe('absolute');
    expect(decl(rule, 'bottom'), '浮标没有抬高，会压住输入框').not.toBeNull();
    expect(decl(rule, 'z-index')).not.toBeNull();
  });

  it('移动档改为独占一行（不压历史消息文字），触控仍 44 高', () => {
    /* C-MOBILE-03（2026-12-19）：≤1100 的 .chat__jump 不再是悬浮胶囊，而是 .chat 的
       普通 flex 子项——滚动区与输入坞之间单独一行；逐字 Range 命中由 14 字降为 0。 */
    const mobile = [...css.matchAll(/@media \(max-width: 1100px\) \{/g)]
      .map((m) => mediaBlockAt(m.index!))
      .find((b) => b.includes('.goal .chat__jump {'));
    expect(mobile, '≤1100 没有回到底部胶囊的移动档规则').toBeTruthy();
    const rule = /\.goal \.chat__jump \{([^}]*)\}/.exec(mobile!)![1];
    expect(rule).toContain('position: static');
    expect(rule).toContain('align-self: center');
    expect(rule).toContain('min-height: 44px');
    expect(rule, '又变回 absolute 悬浮会压住气泡文字').not.toContain('position: absolute');
  });
});
}
suite_jump_bottom_test();

function suite_pill_align_test(): void {
/**
 * 移动端「目标信息」药丸与阶段导航同高的护栏（2026-10-07 实测 390 视口）
 *
 * 病根：.panel 是绝对定位的「零占位锚点带」，药丸靠 align-items:center 落在这条带的中线上；
 * 而 .chat__head 是另一条带（padding 10 + .stage-nav__item 40 + padding 10 = 60）。
 * 两条带各自居中，**只要高度不一致，药丸就会偏离阶段导航的中线**。
 * 2026-10-07 实测：.panel 写死 height:47px（早于「阶段导航抬到 40px 触控下限」那次改动），
 * 药丸中心 96.2 vs 阶段导航中心 102.7 —— 药丸比它该在的那一行高 6.5px，
 * 看起来是「浮」在阶段导航上方的孤立小卡。
 *
 * 护栏锁三件事，缺一不可（jsdom 没有布局，只能锁源码里那条可推导的等式）：
 *  1) .panel 不再写死 height —— 写死值会随 .stage-nav__item 的高度漂移（这就是本次的病因）；
 *  2) 两条带的上下 padding 相同（都取自 .chat__head 的 10px）；
 *  3) .panel__head 的 min-height 与 .stage-nav__item 的 min-height 相同 ——
 *     两条带的高度 = padding*2 + 各自子元素高度，子元素等高才是真正的等高条件。
 */

const source = goalConversationBundle.source;

/** 取出 @media (max-width: 1100px) 整块（移动端药丸规则都在这里） */
function mobileBlock(): string {
  const marker = '@media (max-width: 1100px) {';
  const start = source.indexOf(marker);
  expect(start, `文件里没有 ${marker}`).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`${marker} 不闭合`);
}

/** 从 `.sel {` 起花括号配平，取出一条声明块 */
function ruleOf(css: string, selector: string): string {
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

/** 读一条声明的值；缺失返回 null（不抛错，缺失本身由调用方断言） */
function decl(rule: string, prop: string): string | null {
  const m = new RegExp(`(?:^|[;{\\s])${prop}\\s*:\\s*([^;]+);`).exec(rule);
  return m ? m[1].trim() : null;
}

const px = (v: string | null): number | null => {
  if (v === null) return null;
  // 2026-12-03：calc(Npx * var(--mk-fs-scale)) 取 N 作基准字号（档位只会往上放大）
  const scaled = /^calc\(\s*(-?[\d.]+)px\s*\*/.exec(v);
  if (scaled) return Number(scaled[1]);
  // 0 可以不带单位（`padding: 10px 0` 是常态写法），其余必须带 px
  if (v === '0') return 0;
  const m = /^(-?[\d.]+)px$/.exec(v);
  return m ? Number(m[1]) : null;
};

/** 上下 padding 的数值（简写四值：`a` / `a b` / `a b c` / `a b c d` 都要能读） */
function verticalPadding(rule: string): { top: number; bottom: number } | null {
  const v = decl(rule, 'padding');
  if (!v) return null;
  const parts = v.split(/\s+/).map((p) => px(p));
  if (parts.some((p) => p === null)) return null;
  const n = parts as number[];
  if (n.length === 1) return { top: n[0], bottom: n[0] };
  if (n.length === 2) return { top: n[0], bottom: n[0] };
  if (n.length === 3) return { top: n[0], bottom: n[2] };
  return { top: n[0], bottom: n[2] };
}

describe('移动端目标信息药丸：与阶段导航严格同高', () => {
  const mobile = mobileBlock();

  it('.panel 锚点带不写死 height（写死值会随阶段导航高度漂移，2026-10-07 的病根）', () => {
    const rule = ruleOf(mobile, '.panel');
    expect(
      decl(rule, 'height'),
      '.panel 写死了 height：它与 .chat__head 是两条独立居中的带，写死值一旦与阶段导航的实际高度不一致，药丸就会偏离中线'
    ).toBe('auto');
  });

  it('.panel 与 .chat__head 用同一条上下 padding', () => {
    const panelPad = verticalPadding(ruleOf(mobile, '.panel'));
    const headPad = verticalPadding(ruleOf(source, '.chat__head'));
    expect(panelPad, '.panel 没读到上下 padding').toBeTruthy();
    expect(headPad, '.chat__head 没读到上下 padding').toBeTruthy();
    expect(panelPad, `.panel 上下 padding ${JSON.stringify(panelPad)} 与 .chat__head ${JSON.stringify(headPad)} 不一致，两条带中线会错开`).toEqual(headPad);
  });

  it('.panel__head 与 .stage-nav__item 同高（两条带等高的真正条件）', () => {
    const pillH = px(decl(ruleOf(mobile, '.panel__head'), 'min-height'));
    const navH = px(decl(ruleOf(mobile, '.stage-nav__item'), 'min-height'));
    expect(pillH, '.panel__head 没读到 min-height').not.toBeNull();
    expect(navH, '.stage-nav__item 没读到 min-height').not.toBeNull();
    expect(
      pillH,
      `药丸 min-height ${pillH} ≠ 阶段导航 ${navH}：两条带的高度差会让药丸偏离中线`
    ).toBe(navH);
  });

  it('药丸自身高度 ≥36（mobile:spec 的触控下沿），且不因对齐被压回 38 以下', () => {
    const pillH = px(decl(ruleOf(mobile, '.panel__head'), 'min-height'));
    expect(pillH).not.toBeNull();
    expect(pillH!).toBeGreaterThanOrEqual(36);
  });
});
}
suite_pill_align_test();

function suite_recent_row_test(): void {
/**
 * 「最近会话」行内不被撑破的护栏（2026-10-07 实测 390 视口，工作流用户侧走查发现）
 *
 * 病根：.recent__list 是 display:grid，轨道是隐式 auto。auto 轨的**最小尺寸是内容最小宽**，
 * 而 .recent__preview 是 white-space:nowrap —— 一句标题的 min-content 有 525px，轨道就被
 * 撑到 525px，比 358px 的容器宽 167px。行尾的「昨天/10月5日」与「›」被推到 x≈529（视口只有
 * 390，完全在屏外、点不到），标题也在行右缘被切掉半字。
 * 行内那套 `flex:1 + min-width:0 + ellipsis` 因此全程没生效：它只作用于行内，管不住轨宽。
 *
 * 关键反直觉点：**裸 1fr 也不安全**。按 CSS 规范，`1fr` 作为轨道时其 min sizing function
 * 仍是 auto（= 内容最小宽），所以 `grid-template-columns: 1fr` 会复现同一个 bug。
 * 只有 `minmax(0, …)` 这类**把最小宽度钉成 0**的轨道才管得住 nowrap 子元素。
 * 本护栏因此不比对字符串，而是逐轨校验 min sizing function 是否为 0。
 */

/** 取页面样式文本（拆分后为独立 CSS 单文件） */
function styleText(): string {
  expect(goalConversationBundle.parseErrors).toEqual([]);
  const styles = goalConversationBundle.styles;
  expect(styles.trim(), '没读到 <style> 内容').not.toBe('');
  return styles;
}

/** 从字面 `.cls {` 起花括号配平，取出一条声明块（选中嵌套 @media 内层同名规则时返回最外层那条） */
function ruleOf(css: string, selector: string): string {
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

/** 拆 `grid-template-columns` 的值：顶层空格分隔的轨道（括号内的空格不算，否则 minmax(0, 1fr) 会被劈成两半） */
function tracksOf(value: string): string[] {
  const tracks: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of value.trim()) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (/\s/.test(ch) && depth === 0) {
      if (cur) tracks.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur) tracks.push(cur);
  return tracks;
}

/** 轨道的最小尺寸是否为 0（唯一能挡住 nowrap 子元素撑宽轨道的形式） */
function minIsZero(track: string): boolean {
  const mm = /^minmax\(\s*([^,]+?)\s*,/.exec(track);
  const min = mm ? mm[1] : null;
  if (min === null) return false; // 裸 1fr / auto / min-content / max-content / 固定 px 一律不放行
  return /^0(px|lv|sv|dvw|%)?$/.test(min) || min === '0';
}

describe('最近会话：grid 轨道必须钉住最小宽度', () => {
  const css = styleText();

  it('.recent__list 是 grid（改回 flex/block 要先重看这条护栏）', () => {
    expect(ruleOf(css, '.recent__list')).toMatch(/display:\s*grid/);
  });

  it('每条轨道的最小宽度都是 0（裸 1fr 不合格）', () => {
    const rule = ruleOf(css, '.recent__list');
    const m = /grid-template-columns:\s*([^;]+);/.exec(rule);
    expect(m, '.recent__list 没写 grid-template-columns，隐式 auto 轨会被 nowrap 标题撑爆').toBeTruthy();
    const tracks = tracksOf(m![1]);
    expect(tracks.length).toBeGreaterThan(0);
    for (const t of tracks) {
      expect(minIsZero(t), `轨道「${t}」的最小宽度不是 0：nowrap 标题的 min-content 会把它撑出容器`).toBe(true);
    }
  });

  it('护栏不腐化：标题仍是 nowrap+ellipsis（否则这条测试会因去掉 nowrap 而空转）', () => {
    const rule = ruleOf(css, '.recent__preview');
    expect(rule).toMatch(/white-space:\s*nowrap/);
    expect(rule).toMatch(/text-overflow:\s*ellipsis/);
    expect(rule).toMatch(/min-width:\s*0/);
  });

  it('护栏不腐化：行尾的时间与「›」不被压缩（flex: none），否则又会被挤出视口', () => {
    expect(ruleOf(css, '.recent__time')).toMatch(/flex:\s*none/);
    expect(ruleOf(css, '.recent__go')).toMatch(/flex:\s*none/);
  });
});
}
suite_recent_row_test();

function suite_ux_visual_review_test(): void {
/**
 * 「目标规划」页用户侧视觉走查（2026-10-08）四条修复的源码锁：
 *
 *  #55 入口副标题被 52ch（≈412px @13.5px）挤成两行、第二行只剩「段安排。」
 *      —— 同列卡片/输入框都是 640px，整句本来一行放得下。副标题回到 640 这条列。
 *  #58 点「确认，生成我的路径」后 stageIndex 仍停在 3，面板顶继续喊「可生成路径」，
 *      与正在转的生成浮层矛盾 —— 生成态改为跟随 phase。
 *  #57 澄清期状态字恒为「继续澄清中」：1/7、4/7、5/7 三屏同字，读不出「还差什么、
 *      何时进下一步」—— 改为由 7 项清单推导的「还差 N 项关键信息」，并在第 1 步
 *      右侧给出「已收集 N/7」，把步骤条与清单对应起来。
 *  #60 完成态浮层动作行按内容宽（247px）居中在 620px 卡片里、左右各空 ~187px，
 *      「查看我的路径」没有占住视觉重心 —— 桌面档让动作行撑满、主按钮独占余宽。
 */

const source = goalConversationBundle.source;

const errors = goalConversationBundle.parseErrors;
/** 全量样式（拆分后为独立 CSS 单文件；注释里也会出现选择器字样，ruleOf 里先剥注释再找） */
const allStyles = goalConversationBundle.styles;
/** 独立 CSS 单文件即最后一块：媒体查询覆盖规则与基础规则同源 */
const lastStyle = goalConversationBundle.styles;

const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '');

/** 从字面 `.cls {` 起花括号配平，取出一条声明块 */
function ruleOf(cssRaw: string, selector: string): string {
  const css = stripComments(cssRaw);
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

function decl(rule: string, prop: string): string | null {
  const m = new RegExp(`(?:^|[;{\\s])${prop}\\s*:\\s*([^;]+);`).exec(rule);
  return m ? m[1].trim() : null;
}

/** 取一个 `const X = computed(() => {…})` 的整块（模板串里的 ${…} 花括号自平衡，不影响配平） */
function computedBlock(name: string): string {
  const marker = `const ${name} = computed(() => {`;
  const start = source.indexOf(marker);
  expect(start, `没找到 ${name} 的 computed`).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`${name} 的 computed 不配平`);
}

/** 从字面 `@media (…) {` 起花括号配平地取出整个媒体查询块。
    拆分后样式集中在独立 CSS 单文件，同名媒体块可能被基础规则或分区规则拆成多个，
    这里聚合全部同名块——与拆分前「跨多个 <style> 块取并集」的语义一致。 */
function mediaBlock(css: string, query: string): string {
  const marker = `@media ${query} {`;
  const blocks: string[] = [];
  let from = 0;
  while (from < css.length) {
    const start = css.indexOf(marker, from);
    if (start < 0) break;
    let depth = 0;
    let end = css.length;
    for (let i = css.indexOf('{', start); i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) { end = i + 1; break; }
      }
    }
    blocks.push(css.slice(start, end));
    from = end;
  }
  expect(blocks.length, `样式里没有 ${marker}`).toBeGreaterThan(0);
  return blocks.join('\n');
}

describe('目标规划页：用户侧视觉走查四条修复', () => {
  it('模板可解析（源码锁的前提）', () => {
    expect(errors).toEqual([]);
  });

  it('#55 入口副标题与卡片列同为 640px（不再被 52ch 挤成两行）', () => {
    const hero = ruleOf(allStyles, '.entry__hero p');
    expect(decl(hero, 'max-width'), '副标题仍被收窄，第二行会只剩「段安排。」').toBe('640px');
    // 护栏不腐化：卡片列确实是 640（副标题跟的是同一列宽）
    expect(decl(ruleOf(allStyles, '.entry__cards'), 'max-width')).toBe('640px');
  });

  it('#58 生成态阶段标签跟随 phase，不再只看 stageIndex', () => {
    const block = computedBlock('stageLabel');
    const gen = block.indexOf("phase.value === 'generating'");
    const s3 = block.indexOf('live.stageIndex === 3');
    expect(gen, 'stageLabel 没有 phase==="generating" 分支：点确认后仍会喊「可生成路径」').toBeGreaterThan(-1);
    expect(gen, 'stageIndex 检查排在 phase 之前，生成态仍会返回「可生成路径」').toBeLessThan(s3);
    expect(block).toContain('生成中');
  });

  it('#57 澄清期状态字由三态清单推导（只把「还没聊到」算还差）', () => {
    // 注释里也会提到旧文案，先剥注释再看代码
    const block = stripComments(computedBlock('stageLabel'));
    expect(block, '状态字不再区分系统默认与未收集，会把默认项算成还差').toContain('live.missingCount');
    expect(block, '系统默认项没有单独提示').toContain('live.defaultCount');
    expect(block).toContain('还差');
    expect(block, '默认项也当成已确认，伪收集会复发').not.toContain('live.totalFields - live.filledCount');
    expect(block, '静态兜底文案又回来了：三屏同字的问题会复发').not.toContain('继续澄清中');
  });

  it('#61 澄清期不弹底部确认条（追问胶囊与确认 CTA 不打架）', () => {
    const start = source.indexOf('const proposalInviteVisible');
    const block = stripComments(source.slice(start, source.indexOf('/* 焦点管理', start)));
    expect(start, '没找到 proposalInviteVisible').toBeGreaterThan(-1);
    expect(block, '确认条判据必须是 proposing').toContain("live.stage === 'proposing'");
    expect(block, 'understanding 阶段仍会弹确认条：首轮澄清时双 CTA 会复发').not.toContain("live.stage === 'understanding'");
  });

  it('#60 完成态浮层动作行撑满、主按钮独占余宽（桌面档）', () => {
    const wide = mediaBlock(lastStyle, '(min-width: 1101px)');
    expect(decl(ruleOf(wide, '.proposal__actions--center'), 'width'), '动作行仍按内容宽居中，主按钮旁边空一大片').toBe('100%');
    const primary = ruleOf(wide, '.proposal__actions--center .btn-primary');
    expect(decl(primary, 'flex'), '主按钮没吃满余宽，「查看我的路径」仍是一小块').toBe('1');
    expect(decl(primary, 'justify-content'), '拉满后按钮文字没居中').toBe('center');
  });

  it('2026-11-25 去时间化：确认弹窗不再报单次分钟/总时长', () => {
    expect(source, '确认弹窗仍展示「核心问题」学情诊断').not.toContain('<span>核心问题</span>');
    expect(source, '路径大纲仍展示平台默认的单次分钟').not.toContain('reviewProposal.sessionMinutes');
    expect(source, '路径大纲仍展示内容体量折算的总时长').not.toContain('reviewProposal.totalHours');
    expect(source, '弹窗按钮仍是「再补充点信息」（与调大纲行为不符）').not.toContain('>再补充点信息</button>');
    expect(source, '弹窗按钮没有改成「继续微调方向」').toContain('继续微调方向');
  });

  it('2026-11-18 走查：消息气泡按内容宽，不再被 flex 拉成整幅卡片', () => {
    /* flex column 默认 align-items:stretch 会把 .msg 拉到 92% 上限：
       短回复、typing 三点都会变成一整条横杠。 */
    expect(decl(ruleOf(allStyles, '.chat__scroll'), 'align-items'), '消息行仍被拉伸到 max-width').toBe('flex-start');
    expect(decl(ruleOf(allStyles, '.replies'), 'align-self'), '快选行被一起收成内容宽').toBe('stretch');
  });

  it('2026-12-12 复查：已完成会话第 3 步不再显示「进行中」呼吸点', () => {
    expect(source, '缺少「已生成路径」终态判据').toContain(
      "const flowDone = computed(() => live.stage === 'completed' && !!live.learningPath)"
    );
    expect(source, '缺少「确认后被拒」终态判据').toContain(
      "const flowRejected = computed(() => live.stage === 'completed' && !live.learningPath)"
    );
    const mark = stripComments(source.slice(source.indexOf('function stageMark'), source.indexOf('function stageCls')));
    expect(mark, '路径已创建时第 3 步仍是空步标（stageIndex 停在 3）').toContain("if (flowDone.value) return '✓'");
    expect(mark, '硬阻断终局仍把第 3 步当成进行中').toContain("if (flowRejected.value && i === 3) return '×'");
    const cls = stripComments(source.slice(source.indexOf('function stageCls'), source.indexOf('async function scrollToBottom')));
    expect(cls, '硬阻断第 3 步没有停止呼吸的样式钩子').toContain('stage-nav__item--failed');
    expect(source, '失败步样式缺失').toContain('.stage-nav__item--failed i { color: var(--red-ink); }');
  });

  it('2026-12-12 操作流：已生成路径的终局锁住输入区，不再承诺可追问', () => {
    expect(source, '缺少终局锁定判据').toContain(
      "const terminalLocked = computed(() => (live.stage === 'completed' || live.isCompleted) && !!live.learningPath)"
    );
    expect(source, '终态 textarea 仍可输入').toContain(
      ':disabled="startFailed || showProposal || !!live.stopped || terminalLocked"'
    );
    expect(source, '终态发送键仍可点').toContain(
      // r2：pending generating（刷新恢复自动对账中）也禁用发送，防与在途回合并发
      ':disabled="startFailed || live.pendingStatus === \'generating\' || showProposal || !!live.stopped || terminalLocked || !input.trim()"'
    );
    expect(source, '终态占位符仍在承诺可继续追问').not.toContain('路径已创建；可继续追问');
    expect(source, '终态占位符没有指路').toContain('本会话已结束；去「学习路径」继续');
    expect(source, '窄屏终态占位符过长（一行输入框会裁掉后半句）').toContain('路径已创建；去「学习路径」继续');
    // 320 档输入框只剩 ~143px，上面那句仍会折成两行：锁定态要给到两行高度，否则第二行被裁。
    expect(source, '终态 textarea 缺两行高度的样式钩子').toContain(
      ":class=\"{ 'composer__textarea--terminal': terminalLocked }\""
    );
    expect(source, '320 档终态输入框仍只有一行高').toContain('.composer__textarea--terminal { min-height: 60px; }');
  });
});

/**
 * 入口态「现代 AI 首页范式」重排（2026-11-07 用户走查第二轮）：
 *
 * 用户原话：「顺序反了（『试试这些方向』挡在了标题和输入框中间，喧宾夺主）」「输入框太单薄
 * （和上面 3 个框高度一模一样）」「标题左对齐导致头重脚轻」。要求改成
 * 居中标题 → 大号多行输入卡 → 底部轻量灵感胶囊。
 *
 * 本 describe 逐条锁死新结构：
 *  ① 视觉顺序 = 标题/副标题 → 输入大卡 → 灵感胶囊 → 最近会话（回访降为次级）；
 *  ② 标题居中且抬到 24px（全站桌面比例档上限），副标题 14px 居中；
 *  ③ 桌面档输入框升级 110px 多行面板（textarea 独占一行 + 底部动作行）；
 *  ④ 示例方向降为 36px 透明选择 chip（2026-12-16 设计契约：>28px 可点 chip 走 8px 控件档），
 *     与输入卡形成 ~3:1 体量差；
 *  ⑤ 旧的「3 列小方卡 / 行尾 › / 卡片灰底」整层退役（不留死样式）。
 */
describe('入口态：居中标题 → 大输入卡 → 轻量胶囊（2026-11-07 走查）', () => {
  /** 模板里某个字面量首次出现的位置（用于断言视觉顺序） */
  const at = (needle: string) => source.indexOf(needle);

  it('① 视觉顺序：标题 → 输入大卡 → 灵感胶囊 → 最近会话', () => {
    const hero = at('class="entry__hero"');
    const composer = at('class="composer composer--entry"');
    const cards = at('class="entry__cards"');
    const recent = at('class="recent"');
    expect(hero).toBeGreaterThan(-1);
    expect(composer, '输入大卡不在模板里').toBeGreaterThan(-1);
    expect(cards, '灵感胶囊不在模板里').toBeGreaterThan(-1);
    expect(recent, '最近会话不在模板里').toBeGreaterThan(-1);
    expect(composer, '「试试这些」又插到标题与输入框之间了（本轮要修的就是这个）').toBeGreaterThan(hero);
    expect(cards, '灵感胶囊应排在输入大卡之后').toBeGreaterThan(composer);
    expect(recent, '最近会话应排到胶囊之后（回访是次级动作）').toBeGreaterThan(cards);
  });

  it('② 标题居中并抬到 24px，副标题 14px 居中', () => {
    const hero = ruleOf(allStyles, '.entry__hero');
    expect(decl(hero, 'flex-direction'), 'hero 退回横排：恢复卡会横在标题右侧').toBe('column');
    expect(decl(hero, 'align-items'), 'hero 没居中').toBe('center');
    expect(decl(hero, 'text-align'), '标题仍左对齐（用户原话「缩在左上角」）').toBe('center');
    const h1 = ruleOf(allStyles, '.entry__hero h1');
    expect(decl(h1, 'font-size'), '标题仍是 20px 以下，压不住整页').toBe('clamp(20px, 2.4vw, 24px)');
    const p = ruleOf(allStyles, '.entry__hero p');
    expect(decl(p, 'font-size')).toBe('calc(14px * var(--mk-fs-scale))');
    expect(decl(p, 'max-width'), '#55 的 640 列护栏不能动').toBe('640px');
  });

  it('③ 输入框是百来像素的多行面板（textarea 独占一行 + 底部动作行，两档同款）', () => {
    /* 选择器必须带 .entry 前缀：≤1100 档的 `.composer__box { padding: 6px }`（会话态底条用）
       后出现且同特异性，只用 `.composer--entry .composer__box` 会被它顶掉内衬 */
    const box = ruleOf(allStyles, '.entry .composer--entry .composer__box');
    expect(decl(box, 'min-height'), '输入框还是 54px 扁条，与胶囊同高').toBe('110px');
    expect(decl(box, 'padding'), '内衬被窄屏档顶掉，卡片又瘪回去').toBe('14px 16px');
    expect(cssPx(decl(box, 'border-radius')), '输入大卡圆角没到 16px').toBe(16);
    expect(decl(box, 'flex-wrap'), '不换行就无法把 textarea 顶成独立一行').toBe('wrap');
    const ta = ruleOf(allStyles, '.entry .composer--entry .composer__textarea');
    expect(decl(ta, 'flex'), 'textarea 没占满首行').toBe('1 0 100%');
    expect(decl(ta, 'min-height'), '首行输入区太矮，没有「多行面板」的体量').toBe('52px');
    expect(decl(ta, 'order'), 'order 不是 0：DOM 里回形针在前，会折成三行').toBe('0');
    expect(decl(ruleOf(allStyles, '.entry .composer--entry .composer__send'), 'order')).toBe('2');
  });

  it('③a 桌面单行入口：占位文字与两侧 44px 图标同高', () => {
    /* 2026-12-13 用户实拍：textarea 高 44 但文字贴顶，占位符比回形针/发送键高约 10px。
       单行档必须给它上下 10px 内衬，24px 行盒才落在盒子的中线上。 */
    const at = source.indexOf('PC 入口态');
    expect(at, '找不到桌面单行入口的覆盖块').toBeGreaterThan(-1);
    const block = source.slice(at, source.indexOf('PC 方案确认', at));
    const start = block.indexOf('.entry .composer--entry .composer__textarea');
    expect(start).toBeGreaterThan(-1);
    const rule = block.slice(start, block.indexOf('}', start) + 1);
    expect(rule, 'textarea 又贴顶了：占位符会比图标高一截').toContain('padding: 9px 0;');
    expect(rule, 'padding: 0 会撤掉行盒的垂直居中').not.toContain('padding: 0;');
  });

  it('③b 焦点环画在外层大卡上，textarea 自己不再套直角蓝框', () => {    /* mk-primitives 的 `:root :focus-visible`（0,2,0）会盖住 `.composer__textarea`（0,1,0）
       的 outline: none，在圆角卡里套出一个直角蓝框（用户 图1）。必须用 :focus-visible 变体
       把特异度提到 0,3,0 才压得住。 */
    expect(allStyles, 'textarea 又会被 :root :focus-visible 套上直角蓝框').toContain('.composer__textarea:focus-visible');
    const rule = ruleOf(allStyles, '.composer__textarea:focus-visible');
    expect(decl(rule, 'outline')).toBe('none');
    // 焦点可见性由外层大卡的 focus-within 环承担（同一圈 --mk-focus-ring）
    const box = ruleOf(allStyles, '.composer__box:focus-within');
    expect(box, '外层大卡没有焦点环：去掉内层 outline 后键盘用户将看不到焦点').toContain('var(--mk-focus-ring)');
  });

  it('③c 窄屏固定间距（不再 space-evenly 把胶囊顶到视口底部）', () => {
    const narrow = mediaBlock(allStyles, '(max-width: 1100px)');
    const entry = ruleOf(narrow, '.entry');
    expect(decl(entry, 'justify-content'), 'space-evenly 又把输入框与胶囊撑到两端（图2 的 180px 白洞）').toBe('center');
  });

  it('④ 示例方向是 36px 透明选择 chip（8px 控件档，头部行与胶囊列表分两行居中）', () => {
    const wrap = ruleOf(allStyles, '.entry__cards');
    expect(decl(wrap, 'display')).toBe('grid');
    expect(decl(wrap, 'justify-items'), '示例方向容器没居中').toBe('center');
    const row = ruleOf(allStyles, '.entry__cards-list');
    expect(decl(row, 'display'), '胶囊列表退回 grid 三列').toBe('flex');
    expect(decl(row, 'flex-wrap')).toBe('wrap');
    expect(decl(row, 'justify-content'), '胶囊列表没居中').toBe('center');
    const card = ruleOf(allStyles, '.scene-card');
    expect(decl(card, 'height'), 'lt36 预算恒为 0：胶囊盒子不许低于 36px').toBe('36px');
    expect(cssPx(decl(card, 'border-radius')), '圆角没收到 8px 控件档').toBe(8);
    expect(decl(card, 'background'), '胶囊不该有实底：会和输入框抢材质').toBe('transparent');
    expect(decl(card, 'font-size')).toBe('calc(13px * var(--mk-fs-scale))');
    // 池子里的图标是 18px 的 svg，字号必须落在 svg 上
    expect(ruleOf(allStyles, '.scene-card__icon svg')).toContain('width: 15px');
  });

  it('⑤ 上一版「3 列小方卡」整层退役（不留死样式）', () => {
    expect(source, '行尾 › 已从模板移除，样式/媒体查询也要一并删').not.toContain('scene-card__go');
    const head = ruleOf(allStyles, '.entry__cards-head');
    expect(decl(head, 'display'), '头部行应为居中 flex 行').toBe('flex');
    expect(decl(head, 'justify-content')).toBe('center');
    expect(source, '重复保留的深色卡片底色覆写已无对象').not.toContain("[data-theme='dark'] .scene-card");
    expect(source, '旧的三列网格已撤').not.toContain('repeat(3, minmax(0, 1fr))');
  });
});

describe('目标规划页：初始态中间档宽度（2026-11-09 全站巡检 准则1/DRI）', () => {
  it('1024–1679 之间内容列用连续 clamp 档，不再把 640 硬塞进 1080 容器里', () => {
    // 实测（1280/1366/1536）修复前 hero/cards/composer 恒 640、容器 1080，两侧各空 220~360px
    const last = stripComments(lastStyle)
    const i = last.indexOf('@media (min-width: 1024px) and (max-width: 1679.98px)')
    expect(i, '缺中间档媒体查询：1280~1679 会回到「640 内容 + 1080 容器」的空洞').toBeGreaterThan(-1)
    const seg = last.slice(i, last.indexOf('}', last.indexOf('clamp', i)) + 1)
    for (const sel of ['.entry__hero', '.entry__cards', '.entry .composer--entry', '.entry__hero p']) {
      expect(seg, `${sel} 未纳入中间档，仍钉 640`).toContain(sel)
    }
    expect(seg, '中间档必须用连续 clamp，不要又一个死值').toContain('clamp(640px, 62vw, 960px)')
  })
})
}
suite_ux_visual_review_test();

function suite_wait_copy_test(): void {
/**
 * 目标规划等待态文案的护栏（2026-11-06 用户裁定 + 2026-12-20 P2 生成等待计时）
 *
 * 截图里三点气泡下面那行是「正在梳理关键信息… · 已等待 11s」。用户要求去掉秒数：
 * 阶段文案本身随 tick 推进（正在梳理关键信息… → 正在拆解阶段… → 正在排布任务…），
 * 已经说明「还在走」；一串一直在涨的秒数只增加焦虑、不增加信息。
 *
 * 2026-12-20 P2（r2 外部实测）：会话回复气泡仍不报秒数；但「确认后正在创建路径」的
 * 生成等待态必须给真实耗时（已等待 N 秒，只读 waitTick，不编造进度），否则只剩无限转圈。
 * 本护栏锁两件事：
 *  1) chat 等待态不再出现「已等待」计时；生成等待态的「已等待 N 秒」必须读真实 waitTick；
 *  2) 阶段文案本身必须保留——去的是 chat 的秒数，不是状态反馈。
 */

const source = goalConversationBundle.source;

describe('等待态：chat 报做什么不报秒数；生成等待报真实已等待秒数', () => {
  it('chat 等待态不出现「已等待」计时（2026-11-06 裁定仍生效）', () => {
    const chatBlock = source.slice(source.indexOf('const CHAT_WAIT_STAGES'), source.indexOf('const GEN_WAIT_STAGES'));
    const chatLive = chatBlock.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(chatLive).not.toContain('已等待');
    expect(chatLive).not.toContain('waitTick');
    const chatComputed = source
      .slice(source.indexOf('const chatWaitText = computed'), source.indexOf('const genWaitText = computed'))
      .replace(/\/\*[\s\S]*?\*\//g, '');
    expect(chatComputed).not.toContain('已等待');
    expect(chatComputed).not.toContain('waitTick');
    expect(source, 'chatWaitMeta 这层间接已被撤除').not.toContain('chatWaitMeta');
  });

  it('生成等待态报「已等待 N 秒」且只读真实 waitTick（不编造进度）', () => {
    const genComputed = source.slice(source.indexOf('const genWaitText = computed'), source.indexOf('const confirmError = ref'));
    expect(genComputed).toContain('已等待');
    expect(genComputed).toContain('waitTick');
    expect(genComputed).toContain('秒');
  });

  it('阶段文案仍在（去掉的是秒数，不是状态反馈）', () => {
    expect(source).toContain('正在把关键信息整理一下…');
    expect(source).toContain('const chatWaitText = computed');
    /* 两处等待渲染（首个 delta 前 / 流式进行中）都直接读阶段文案 */
    const reads = source.match(/\{\{ chatWaitText \}\}/g) ?? [];
    expect(reads.length, `等待文案渲染点应为 2 处，实际 ${reads.length}`).toBe(2);
  });

  it('三点等待信号仍在（2026-12-05 起改为紧凑态，不再套整条气泡壳）', () => {
    expect(source).toContain('msg__typing-dots');
    expect(source).toContain('msg msg--ai msg--typing');
    /* 首轮「横跨整栏的空黑框」正是气泡壳造成的：typing 不再复用 .msg__bubble */
    expect(source).not.toContain('msg__bubble msg__bubble--typing');
  });
});
}
suite_wait_copy_test();

function suite_entry_landing_test(): void {
/**
 * 入口态「落地页」三处对齐（2026-12-05 C 端走查）
 *
 * ① 页脚：其余六个主 Tab 都带 V2Footer，只有目标规划入口态没有，切页时少一条地标。
 *    会话态仍不给——那是满视口工作台，塞页脚会把消息区顶出折叠线（2026-09-27 用户反馈）。
 * ② 芯片材质：同一行三颗胶囊原先各自继承场景色（c.ink），抽到 amber 的那颗是暖黄、
 *    另两颗是冷色，看着像「一颗被选中」。静止态统一 --muted，场景色只在 hover 露一次。
 * ③ 最近会话：小标题居中、下面三行条目通栏左对齐，切页时视线要横跳；标题改左对齐，
 *    并补一条极浅上分隔线把它与灵感胶囊分家（不套卡片，避免与输入大卡抢材质）。
 */

const source = goalConversationBundle.source;

const errors = goalConversationBundle.parseErrors;
const allStyles = goalConversationBundle.styles;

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
  /* 先剥注释：本仓规则块内的注释会复述旧值（如「不再 overflow:auto」），
     不剥就会把注释里的旧声明当成现行值。 */
  const bare = rule.replace(/\/\*[\s\S]*?\*\//g, '');
  const m = bare.match(new RegExp(`(?:^|[{;\\s])${prop}\\s*:\\s*([^;]+);`));
  return m ? m[1].trim() : null;
}

describe('入口态落地页：页脚 / 芯片材质 / 最近会话对齐', () => {
  it('模板可解析', () => {
    expect(errors).toEqual([]);
  });

  it('① 入口态有页脚，会话态没有', () => {
    const tag = source.match(/<V2Footer[^>]*\/>/);
    expect(tag, 'V2Footer 不在模板里').toBeTruthy();
    expect(tag![0], '页脚必须挂条件，不能无条件铺在会话工作台上').toContain('v-if=');
    expect(tag![0], '页脚条件读错：应为「未登录 或 尚未开始对话」').toContain('!live.started');
  });

  it('①b 登录门禁跟随响应式 store（另一个标签页登录后本页要自愈）', () => {
    expect(source, '登录门禁仍是一次性读取：跨标签页登录后正文会停在「去登录」').toContain(
      'const loggedIn = computed(() => userStore.hasSession)'
    )
    expect(source).not.toContain('const loggedIn = hasUserSession()')
  })

  it('①c 入口态不再锁 100dvh（锁了页脚会被 overflow:hidden 整条裁掉）', () => {
    expect(source, '缺 .goal--entry 标记：入口态与会话态就没法分开锁高').toContain("'goal--entry': !loggedIn || !live.started");
    const locks = allStyles.match(/\.goal \{ height: calc\(\(var\(--vvh/g) ?? [];
    expect(locks.length, '仍有未排除入口态的锁高规则：入口态页脚会被裁掉').toBe(0);
    const excluded = allStyles.match(/\.goal:not\(\.goal--entry\) \{/g) ?? [];
    expect(excluded.length, '两处断点（≥1101 / ≤1100）都要排除入口态').toBe(2);
    expect(decl(ruleOf(allStyles, '.entry'), 'overflow'), '.entry 自己又开了内滚：页脚会被关在滚动区外').toBe('visible');
  });

  it('② 芯片静止态不再逐条继承场景色', () => {
    const cards = source.slice(source.indexOf('class="entry__cards"'), source.indexOf('class="resume"'));
    expect(cards, '模板里仍按 c.ink 逐颗上色：同一行会出现暖黄/冷色混排').not.toContain('color: c.ink');
    expect(cards, '场景色应只以 --sc-bg 变量注入（供 hover 使用）').toContain("'--sc-bg': c.bg");
    const card = ruleOf(allStyles, '.scene-card');
    expect(decl(card, 'color'), '芯片文字/图标没收到统一色').toBe('var(--muted)');
  });

  it('③ 最近会话标题左对齐，并与胶囊行分家', () => {
    const title = ruleOf(allStyles, '.recent__title');
    expect(decl(title, 'text-align'), '标题仍居中：与通栏左对齐的条目对不上轴').toBe('left');
    expect(decl(title, 'border-top'), '缺上分隔线：标题与上方灵感胶囊糊在一起').toContain('var(--line)');
  });
});
}
suite_entry_landing_test();
