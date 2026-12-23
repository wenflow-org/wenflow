/**
 * 课堂对话区排版层级（2026-12-05 第三批）。
 *
 * 前三批把「壳子」收干净后，正文字墙反而暴露得更明显：每条回复都是三四段等宽、等灰、
 * 等细的文字，结论 / 类比 / 引用原句 / 最后的追问全糊在同一层。
 *
 * 这批同时卡住两端——只改一边一定会跑偏：
 *  · 前端：气泡内 strong / em / blockquote / li 一套排版规则（此前一条都没有，全靠 UA 默认值）；
 *  · 提示词：克制型 Markdown 的允许清单与禁用清单（否则模型要么不输出、要么堆 ### 变成报告体）。
 *
 * 顺带钉住一个真实缺陷：暗色 strong 规则写在 `:deep()` 之外，v-html 注入的 <strong> 不带
 * scopeId，编译成 `strong[data-v-x]` 从来匹配不上——那条规则自加入起就没生效过。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { readLearningPageSource } from '../../../test-utils/learningPageSource';
import { compileStyle, parse } from 'vue/compiler-sfc';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(resolve(here, rel), 'utf8');

const page = readLearningPageSource();
const bare = page.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
const { descriptor, errors } = parse(page);
const mockStyles = descriptor.styles.map((s) => s.content).join('\n');
/** 去注释后的样式：本仓注释会复述旧值，不剥会误命中 */
const css = mockStyles.replace(/\/\*[\s\S]*?\*\//g, '');

/** 取包含某个选择器的整条规则（按大括号配平）。
 *  本文件的排版规则大多是「分组选择器」（`A,\nB {`），所以不能要求选择器后面紧跟 `{`：
 *  先定位该选择器出现的位置，再回溯到它所在选择器表的起点（上一个 `}` 或块首）。
 *  选择器要从行首开始匹配，避免 `.x strong` 命中 `.y .x strong`。 */
function ruleOf(selector: string): string {
  const hit = new RegExp(`(^|\\n)\\s*(?:\\.learn\\s+)?${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*(,|\\{)`, 'm').exec(css);
  expect(hit, `没找到规则 ${selector}`).toBeTruthy();
  // 回溯到选择器表起点
  let start = hit!.index + (hit![1] ? 1 : 0);
  const prevClose = css.lastIndexOf('}', start);
  const prevOpen = css.lastIndexOf('{', start);
  if (prevOpen > prevClose) start = css.lastIndexOf('\n', prevOpen) + 1;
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

describe('课堂气泡排版层级：前端', () => {
  it('模板与样式可解析', () => {
    expect(errors).toEqual([]);
  });

  it('加粗提字重并用极淡强调底纹（2026-12-11 升级，仍不引入具体彩色色值）', () => {
    const strong = ruleOf('.msg__bubble--html strong');
    expect(decl(strong, 'font-weight'), '强调字重不是 600：400 与 700 之间这一档才立得住').toBe('600');
    // 允许用 ink token，但禁止出现具体色值（彩色强调是 Quiet UI 明确不要的）
    expect(decl(strong, 'color')).toContain('var(--');
    expect(decl(strong, 'background'), '强调底纹应是低比例混合色，不是实色块').toContain('color-mix');
  });

  it('暗色强调必须命中 v-html 注入的 strong（选择器带 .learn 且直指 strong）', () => {
    const at = css.indexOf("[data-theme='dark'] .learn .msg__bubble--html strong");
    expect(at, '暗色强调规则不在 —— 暗色下强调字会和正文同色').toBeGreaterThan(-1);
    // 反例守卫：只写 .msg--ai .msg__bubble strong 会漏掉 v-html 注入的节点，必须已删除
    expect(bare, '旧的无效规则又回来了：[data-theme] .msg--ai .msg__bubble strong 编译成 strong[data-v-x]').not.toMatch(
      /\[data-theme='dark'\] \.msg--ai \.msg__bubble strong \{/,
    );
    expect(bare).not.toMatch(/\[data-theme='dark'\] \.msg--ai \.msg__bubble b,/);
  });

  it('scoped 编译确实会把不带 :deep 的 strong 钉上 scopeId（钉住上面那条的前提）', () => {
    const scope = (source: string) => compileStyle({ source, id: 'data-v-proof', scoped: true, filename: 'x.vue' }).code;
    expect(scope('.x strong { color: red; }'), 'scoped 语义变了，本测试的论证需要复核').toContain('strong[data-v-proof]');
    expect(scope('.x :deep(strong) { color: red; }')).toContain('strong');
    expect(scope('.x :deep(strong) { color: red; }')).not.toContain('strong[data-v-proof]');
  });

  it('短列表疏朗：项间距 6px、外层 12px，marker 用弱化色', () => {
    expect(decl(ruleOf('.msg__bubble--html li'), 'margin')).toContain('6px');
    expect(decl(ruleOf('.msg__bubble--html ul'), 'margin')).toContain('12px');
    expect(decl(ruleOf('.msg__bubble--html ul'), 'padding-left')).toBe('20px');
    // marker 可在 faint 上叠一层低比例强调色，但必须仍含弱化 token
    expect(decl(ruleOf('.msg__bubble--html li::marker'), 'color')).toContain('var(--faint');
  });

  it('列表符号显式声明（防任何全局 reset 把它洗掉）', () => {
    expect(decl(ruleOf('.msg__bubble--html ul > li'), 'list-style')).toContain('disc');
    expect(decl(ruleOf('.msg__bubble--html ol > li'), 'list-style')).toContain('decimal');
  });

  it('引用块是 2.5px 强调左线 + 缩进 + 极淡底色（2026-12-11 升级）', () => {
    const bq = ruleOf('.msg__bubble--html blockquote');
    expect(decl(bq, 'border-left')).toContain('2.5px');
    expect(decl(bq, 'padding'), '缩进没了，引用和正文分不开').toContain('12px');
    // 底色必须是低比例混合，不能变成第二层实色卡
    expect(decl(bq, 'background'), '引用块底色应是低比例混合色').toContain('color-mix');
  });

  it('段落间距落在 12–16px（2026-12-11 升级为 14px）', () => {
    const p = decl(ruleOf('.msg__bubble--html p'), 'margin') || '';
    const px = Number((p.match(/(\d+)px/) || [])[1]);
    expect(px).toBeGreaterThanOrEqual(12);
    expect(px).toBeLessThanOrEqual(16);
  });

  it('历史消息里的 ### 标题被压回正文字号（存量兜底，不是鼓励用标题）', () => {
    const h = ruleOf('.msg__bubble--html h1');
    expect(decl(h, 'font-size'), '标题仍按 UA 大字号渲染：老消息会顶着 AI 报告视觉').toBe('inherit');
    expect(decl(h, 'font-weight')).toBe('700');
  });

  it('斜体不硬用 oblique（中文没有真斜体，会把汉字挤歪）', () => {
    expect(decl(ruleOf('.msg__bubble--html em'), 'font-style')).toBe('normal');
  });
});

describe('课堂气泡排版层级：提示词端', () => {
  const prompt = read('../../../../../prompts/core/teaching-turn.yaml');

  it('提示词里有克制型 Markdown 的允许清单', () => {
    expect(prompt, '缺加粗的克制用量上限').toMatch(/\*\*加粗\*\*.*1[~–-]3\s*处/);
    expect(prompt, '缺短列表的适用范围').toContain('单级短列表');
    expect(prompt, '缺引用材料原句的用法').toContain('引用题干');
    expect(prompt, '缺「最后一问单独成段」').toContain('单独成段');
  });

  it('提示词里有禁用清单（防八股文）', () => {
    expect(prompt, '没禁标题').toMatch(/严禁写成.*`###`.*标题/);
    expect(prompt, '没禁分割线').toContain('`---` 分割线');
    expect(prompt, '没禁 AI 报告体').toContain('AI 报告体');
  });

  it('排版条款在 reply 相关口径里（与「不超过 3 个短块」同处，模型一定读到）', () => {
    const at = prompt.indexOf('- name: reply');
    expect(at, '没找到 reply 字段定义').toBeGreaterThan(-1);
    const field = prompt.slice(at, prompt.indexOf('- name: analysis', at));
    expect(field, '排版条款没挂进 reply 的 desc').toContain('排版规范');
    // 和既有的形态预算同处一段，不是另起一条容易被跳过的规则
    expect(field, '与形态预算脱节了').toContain('3 个短块');
  });

  it('没有新增顶层规则（规则编号被测试锁定，插条会打乱编译产物编号）', () => {
    const rules = prompt.slice(prompt.indexOf('\nrules:'), prompt.indexOf('\noutput') > 0 ? prompt.indexOf('\noutput') : undefined);
    expect(rules, '排版条款不该是一条独立规则：它会顶掉后续所有编号').not.toMatch(/^\s{2}- 排版层级/m);
  });
});

describe('板书辅助说明已移除（2026-12-21 用户反馈）', () => {
  it('左栏板书上方不再渲染行动提示/心法句，相关计算与绑定一并移除', () => {
    expect(bare, 'boardPhaseHint 计算或绑定还在').not.toContain('boardPhaseHint');
    expect(bare, '左栏 hint 节点还在').not.toContain('boardrail__hint');
    expect(bare, '点名阶段行动句还在').not.toContain('先认清板上核心部件');
    expect(bare, '完课提示句还在').not.toContain('整课知识骨架复盘');
    expect(bare, '审错提示句还在').not.toContain('找出最容易判断错的环节');
    expect(bare, '迁移提示句还在').not.toContain('去判断新的情境');
    expect(bare, '旧心法句还在').not.toContain('顺着板面骨架');
    expect(bare, '旧心法句还在').not.toContain('把各条分线合回');
  });

  it('LearningBoardRail 模板的标题行与板书主体之间不再插说明文字', () => {
    const rail = read('../learning/LearningBoardRail.vue');
    expect(rail).not.toContain('boardrail__hint');
    expect(rail).not.toContain('boardPhaseHint');
  });
});