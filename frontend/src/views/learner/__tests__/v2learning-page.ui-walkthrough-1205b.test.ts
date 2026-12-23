/**
 * 课堂页纯 UI 排版 / 裁切 / 渲染走查（2026-12-05 第二批）。
 *
 * 这批全是「只有真的点进去看」才暴露的问题，静态首屏看不出来：
 *
 *  ① 消息流垂直间距 18px 太松，叠加气泡内衬后两轮之间目测 30px，单屏只装一两轮。
 *  ② 小测提交后「我的答案」用户气泡排在 AI 反馈气泡**下方**（两轮都倒序）。
 *  ③ 小测卡激活时，底部还压着一条被禁用的常规聊天输入框 —— 双输入框叠罗汉。
 *  ④ 同一张小测卡，首次弹与答错重弹长成两个样子（一个没题干、一个有题干）。
 *  ⑤ 左栏嵌套双滚动条：外壳 + 材料区 + 板书区三层各自滚，板书标题被横着切半截。
 *  ⑥ 伴学浮窗没有关闭入口、副标题硬裁切、发送钮与主输入栏材质不一致。
 *  ⑦ ... 菜单里「联网查资料」的「已开启」是静态胶囊、不像开关；「重学本节」右侧留空。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readLearningPageSource } from '../../../test-utils/learningPageSource';
import { parse } from 'vue/compiler-sfc';

import { cssPx } from '../../../test-utils/cssPx';


const page = readLearningPageSource();
const bare = page.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
const { descriptor, errors } = parse(page);
const styles = descriptor.styles.map((s) => s.content).join('\n');
const bareStyles = styles.replace(/\/\*[\s\S]*?\*\//g, '');

/** 取某个选择器的整条规则（按大括号配平，能跨多行）。
 *  选择器必须从行首开始匹配：`.msg--ai .msg__content` 会先命中
 *  `.tutor__scroll--intro .msg--ai .msg__content`（前缀相同，覆盖品被读成基础档）。 */
function ruleOf(css: string, selector: string): string {
  const at = new RegExp(`(^|\\n)(?:\\.learn\\s+)?${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{`).exec(css);
  expect(at, `没找到规则 ${selector}`).toBeTruthy();
  const start = at!.index + (at![1] ? 1 : 0);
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
  const body = rule.replace(/^[^{]*\{/, '').replace(/\}$/, '');
  for (const chunk of body.split(';')) {
    const at = chunk.indexOf(':');
    if (at < 0) continue;
    if (chunk.slice(0, at).trim() !== prop) continue;
    return chunk.slice(at + 1).trim();
  }
  return null;
}

describe('课堂页 UI 走查（2026-12-05 第二批）', () => {
  it('模板与样式可解析', () => {
    expect(errors).toEqual([]);
  });

  /* ---------- ① 消息流间距 ---------- */

  it('① 轮次间距收紧到 12–14px 档', () => {
    const scroll = ruleOf(bareStyles, '.tutor__scroll');
    const gap = cssPx(decl(scroll, 'gap')) ?? Number.NaN;
    expect(Number.isFinite(gap), '间距不是具体 px/token，无法校验').toBe(true);
    expect(gap, '轮次间距又放回 18px 以上了').toBeGreaterThanOrEqual(12);
    expect(gap, '轮次间距超出手感上限 14px').toBeLessThanOrEqual(14);
    // 窄屏那档也不能再放宽
    const mobile = bareStyles.slice(bareStyles.indexOf('padding-bottom: 78px'));
    expect(mobile.slice(0, 80)).toMatch(/gap:\s*(?:1[0-4]px|var\(--wf-space-3\))/);
  });

  it('① 紧随消息的「发现卡点」条比轮次更近（6–8px）', () => {
    const content = ruleOf(bareStyles, '.msg--ai .msg__content');
    const gap = cssPx(decl(content, 'gap')) ?? Number.NaN;
    expect(gap, '卡点条与气泡的间距超出 6–8px').toBeGreaterThanOrEqual(6);
    expect(gap).toBeLessThanOrEqual(8);
  });

  it('① 卡点条必须紧贴气泡：模板里 chip 要排在 MessageActions 之前（隐藏的操作条不得占位把 chip 顶到下一行）', () => {
    const list = readFileSync(resolve(__dirname, '../learning/LearningMessageList.vue'), 'utf8');
    const bubbleAt = list.indexOf('class="msg__bubble msg__bubble--html');
    const chipAt = list.indexOf('class="msg__chip msg__chip--confuse"');
    const actionsAt = list.indexOf('<MessageActions');
    expect(bubbleAt).toBeGreaterThan(-1);
    expect(chipAt).toBeGreaterThan(bubbleAt);
    expect(actionsAt, 'MessageActions 又跑回 chip 前面：隐藏行高会把「发现卡点」顶出约 50px 空白').toBeGreaterThan(chipAt);
  });

  /* ---------- ② 作答回显排序 ---------- */

  it('② 作答回显的 watcher 必须同步 flush（否则排在 AI 反馈下面）', () => {
    const at = page.indexOf('watch(lastAnswerEcho');
    expect(at, '缺作答回显 watcher').toBeGreaterThan(-1);
    const block = page.slice(at, page.indexOf('\n})', at) + 3);
    expect(block, '没有 flush: sync：回显会攒到下一个 tick，排到 AI 气泡后面').toContain("flush: 'sync'");
  });

  it('② AI 反馈是在 onDelta 里同步 push 的（这正是需要 sync flush 的原因）', () => {
    const fn = page.slice(page.indexOf('function appendExplanationDelta'), page.indexOf('function settleExplanation'));
    expect(fn, '讲解增量不再同步 push，注释与实现已脱节').toContain('pushMsg({');
  });

  /* ---------- ③ 双输入框叠罗汉 ---------- */

  it('③ 小测在场时只保留小测卡作答框，不再出现第二个输入入口', () => {
    expect(page, '缺「小测占用输入区」判定').toContain('const checkpointTakesComposer = computed');
    expect(bare, '常规输入栏必须在小测在场时整体不渲染').toContain('v-if="!checkpointTakesComposer" class="composer"');
    expect(bare, '「直接提问」窄带仍是第二个输入入口，必须移除').not.toContain('composer__yield');
    expect(bare, '旧的让位窄带样式应一并移除').not.toContain('composer--yield');
    // 判定中/提交中同样由小测卡接管，不能因为 submitting/pending 把常规输入栏放回来
    const at = page.indexOf('const checkpointTakesComposer = computed');
    const block = page.slice(at, page.indexOf('});', at) + 3);
    expect(block, '判定中/提交中不得恢复常规输入栏').not.toContain('checkpointSubmitting');
    expect(block).not.toContain('checkpointPending');
  });

  /* ---------- ④ 小测卡两种形态 ---------- */

  it('④ 卡片让位只在卡里还有独立标题时成立（否则题干必须留在卡内）', () => {
    const fn = page.slice(page.indexOf('function checkpointTitlePair'), page.indexOf('const checkpointHeading'));
    // 旧写法：只要题干已在气泡里就让位（→ 只剩空白输入框）
    expect(fn, '仍在无条件让位：首次弹会变成一张没题干的卡').not.toMatch(
      /if \(questionAlreadyInLastBubble\(question\)\) \{/,
    );
    expect(fn, '让位条件必须同时要求 titleIsIndependent').toMatch(
      /questionAlreadyInLastBubble\(question\) && titleIsIndependent/,
    );
  });

  /* ---------- ⑤ 左栏嵌套滚动 ---------- */

  it('⑤ 左栏外壳不再自己滚（只留两个具名滚动区）', () => {
    const at = bareStyles.indexOf('.learn__body--with-board .boardrail {');
    expect(at, '没找到左栏外壳规则').toBeGreaterThan(-1);
    const rule = bareStyles.slice(at, bareStyles.indexOf('}', at) + 1);
    expect(decl(rule, 'overflow'), '外壳又变成 overflow:auto 了，三层滚动会互相挤压').toBe('hidden');
    expect(decl(rule, 'min-height')).toBe('0');
  });

  it('⑤ 板书区与材料区不再各自写死 max-height（改由 flex 分配）', () => {
    const body = ruleOf(bareStyles, '.boardrail__body');
    expect(decl(body, 'max-height'), '板书区又有硬上限：会和材料区的硬上限打架，把标题切半截').toBeNull();
    const mat = ruleOf(bareStyles, '.boardrail__material-scroll');
    expect(decl(mat, 'max-height'), '材料区又有硬上限').toBeNull();
    expect(decl(mat, 'flex')).toBeTruthy();
  });

  /* ---------- ⑥ 伴学浮窗 ---------- */

  it('⑥ 伴学浮窗有关闭入口，且图标是 ×不是一根横线', () => {
    const dock = bare.slice(bare.indexOf('class="peerdock"'), bare.indexOf('class="peerfab"'));
    expect(dock, '浮窗仍然没有关闭按钮').toContain('peerdock__min');
    expect(dock, '关闭键图标仍是「−」，看着像装饰而不是关闭').toMatch(/peerdock__min[\s\S]{0,300}d="M6 6l12 12M18 6L6 18"/);
    expect(dock).toContain('aria-label="关闭伴学窗"');
  });

  it('⑥ 副标题给文字单独一元素接省略号（flex 容器上的 ellipsis 对匿名文本无效）', () => {
    expect(bare, '副标题仍是裸文本节点，会硬裁切').toContain('class="peerdock__status-text"');
    const t = ruleOf(bareStyles, '.peerdock__status-text');
    expect(decl(t, 'text-overflow')).toBe('ellipsis');
    expect(decl(t, 'overflow')).toBe('hidden');
  });

  it('⑥ 伴学发送钮与主输入栏同一套材质（禁用态不再是褪色蓝球）', () => {
    const send = ruleOf(bareStyles, '.peerdock__send:disabled');
    expect(decl(send, 'background'), '禁用态又变回半透明蓝').toBe('var(--mk-surface-2)');
    expect(decl(send, 'opacity'), '又用 opacity 做禁用态，和主输入栏不一致').toBe('1');
    const on = ruleOf(bareStyles, '.peerdock__send');
    expect(decl(on, 'color')).toBe('var(--text-on-primary)');
  });

  /* ---------- ⑦ ... 菜单 ---------- */

  it('⑦ 联网查资料是真正的 switch，不是静态胶囊', () => {
    expect(bare, '缺 role="switch"').toContain('role="switch"');
    expect(bare, ':aria-checked="webSupplementAllowed"').toBeTruthy();
    expect(bare, '缺可视轨道').toContain('learn__menu-switch');
    // 旧胶囊样式已无宿主
    expect(bareStyles, '旧的只读胶囊样式还在').not.toContain('.learn__menu-pill');
    expect(bare, '仍在渲染只读胶囊').not.toContain('learn__menu-pill');
  });

  it('⑦ 轨道位置本身表达状态', () => {
    const knob = ruleOf(bareStyles, '.learn__menu-switch--on .learn__menu-switch-knob');
    expect(decl(knob, 'transform'), '打开态滑块没移动，开关看不出状态').toContain('translateX');
  });

  it('⑦「重学本节」补齐右侧副说明，风险列不再断层', () => {
    const idx = bare.indexOf('learn__menu-item--danger');
    expect(idx).toBeGreaterThan(-1);
    const block = bare.slice(idx, bare.indexOf('</button>', idx));
    expect(block, '红色风险项右侧仍留空').toContain('learn__menu-meta');
    expect(block, '副说明没写清后果').toContain('清空本节记录');
  });
});
