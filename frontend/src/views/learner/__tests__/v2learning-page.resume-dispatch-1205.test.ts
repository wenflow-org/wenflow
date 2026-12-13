/**
 * 「从这继续」的恢复分流 + 学习台降噪（2026-12-05 课堂走查）。
 *
 * P0 实录：老师已经回完「评价词 + 追问」，学生退出再进来点「从这继续」，系统又起了一轮 LLM，
 * 于是两条教师气泡连着复读同一个例子，前一条说「正好点到要害」、后一条改口「只说到一半」。
 * 根因是入口写死成「一点就续讲」，完全不看会话停在哪。
 *
 * 这里钉住两件事：
 *  ① classifyResume 的四态分流（纯函数，逐条覆盖表格的每一行）；
 *  ② 入口真的按分流结果走，且零请求分支真的不发请求；
 *  ③ 五条降噪文案/区块确实从页面与左栏消失（不是被 CSS 藏起来）。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'vue/compiler-sfc';
import { classifyResume } from '../resumeDispatch';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(resolve(here, rel), 'utf8');

const page = read('../V2LearningPage.vue');
const bare = page.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
const { descriptor, errors } = parse(page);
const styles = descriptor.styles.map((s) => s.content).join('\n');

const ai = (text = '老师说完了') => ({ role: 'ai' as const, text });
const user = (text = '学生说的') => ({ role: 'user' as const, text });

describe('从这继续：按会话末尾状态分流', () => {
  const base = { completed: false, finalizing: false };

  it('末尾是完整的教师消息 → 零请求（idle）', () => {
    expect(classifyResume({ ...base, messages: [user(), ai()] })).toEqual({ kind: 'idle' });
    // 只有一条教师开场白、学生还没开口，也是「轮到学生」
    expect(classifyResume({ ...base, messages: [ai('开场白')] })).toEqual({ kind: 'idle' });
    expect(classifyResume({ ...base, messages: [] })).toEqual({ kind: 'idle' });
  });

  it('末尾是未获回复的学习者消息 → 续跑（continue）', () => {
    expect(classifyResume({ ...base, messages: [ai('讲完了'), user('我答')] })).toEqual({ kind: 'continue' });
  });

  it('末尾是半截/中断的教师消息 → 原地覆盖（overwrite，带上那条的下标）', () => {
    const messages = [user('问题'), ai('答案说了一半'), { role: 'ai' as const, text: '被截断…', incomplete: true }];
    expect(classifyResume({ ...base, messages })).toEqual({ kind: 'overwrite', index: 2 });
  });

  it('已结算 / 结算在途 → 终态（terminal），不弹续学条、也不调 LLM', () => {
    expect(classifyResume({ ...base, completed: true, messages: [ai()] })).toEqual({ kind: 'terminal' });
    expect(classifyResume({ ...base, finalizing: true, messages: [user('未答')] })).toEqual({ kind: 'terminal' });
  });

  it('末尾是失败占位气泡：前面是用户消息就该重发（retry），不是让老师凭空接话', () => {
    const messages = [ai('讲完了'), user('我答'), { role: 'ai' as const, text: '这条没送达', failed: true }];
    expect(classifyResume({ ...base, messages })).toEqual({ kind: 'retry' });
  });

  it('失败气泡前面的教师消息已完整 → 仍算 idle（失败提示不该被当成老师的回答）', () => {
    const messages = [ai('讲完了'), { role: 'ai' as const, text: '这条没送达', failed: true }];
    expect(classifyResume({ ...base, messages })).toEqual({ kind: 'idle' });
  });

  it('判定只看结构，不看文案：长短、问号、结尾标点都不参与', () => {
    // 很短、没问号的完整回复，仍是完整回复
    expect(classifyResume({ ...base, messages: [user(), ai('好。')] })).toEqual({ kind: 'idle' });
    // 以问号结尾但已被标成半截，仍按半截处理
    const half = [{ role: 'ai' as const, text: '你觉得呢？', incomplete: true }];
    expect(classifyResume({ ...base, messages: half })).toEqual({ kind: 'overwrite', index: 0 });
  });
});

describe('从这继续：入口真的按分流走', () => {
  it('页面用 classifyResume 算分发结果，不再无条件续讲', () => {
    expect(page, '缺分流判定').toContain('classifyResume(');
    expect(page, '缺唯一出口').toContain('function dispatchResume()');
    // 老写法：resume 分支里直接 continueFromScene()
    expect(bare, '「从这继续」仍被写死成一点就续讲').not.toMatch(
      /if \(kind === 'resume'\) \{\s*\n\s*\/\/[^\n]*\n\s*void continueFromScene\(\);/,
    );
    expect(page).toContain('dispatchResume();');
  });

  it('零请求分支只收起提示、滚到底、聚焦输入框', () => {
    const fn = page.slice(page.indexOf('function resumeIdle()'), page.indexOf('function startFromScene()'));
    expect(fn, 'idle 分支没有收起提示条').toContain('resumedNotice.value = false');
    expect(fn, 'idle 分支没有滚到底').toContain('scrollDown()');
    expect(fn, 'idle 分支没有聚焦输入框').toContain('composerEl.value?.focus()');
    expect(fn, 'idle 分支不许发请求').not.toContain('streamContinueSession');
    expect(fn, 'idle 分支不许发请求').not.toContain('doSend');
  });

  it('终态分支只落回视图，不发任何请求', () => {
    const fn = page.slice(page.indexOf('function dispatchResume()'), page.indexOf('/**\n * 恢复续讲'));
    expect(fn).toContain("if (action.kind === 'terminal')");
    const terminal = fn.slice(fn.indexOf("action.kind === 'terminal'"), fn.indexOf("action.kind === 'idle'"));
    expect(terminal, '终态分支调了续讲').not.toContain('continueFromScene');
  });

  it('覆盖分支把半截气泡的下标传下去，流写回同一条', () => {
    const fn = page.slice(page.indexOf('function dispatchResume()'), page.indexOf('/**\n * 恢复续讲'));
    expect(fn).toContain("action.kind === 'overwrite' ? action.index : undefined");
    const cont = page.slice(page.indexOf('async function continueFromScene('), page.indexOf("const wrapupText = ref('')"));
    expect(cont, '缺 overwriteIndex 入参').toContain('overwriteIndex?: number');
    expect(cont, '第一个 delta 没有接管半截气泡').toContain('overwrite.text = \'\'');
    expect(cont, '覆盖失败没有保留半截气泡').toContain('overwrite.incomplete = true');
    // 覆盖时不许 splice 掉目标气泡
    expect(cont).toContain('if (streamingBubbleIndex.value >= 0 && !overwrite) msgs.value.splice');
  });

  it('点「停止」时给半截回复打标，否则下次恢复无从判断', () => {
    const fn = page.slice(page.indexOf('function stopGeneration()'), page.indexOf('async function send('));
    expect(fn, '停止时没标记半截').toContain('m.incomplete = true');
  });

  it('条幅按钮文案跟着分流走，不再一律写「接着讲」', () => {
    expect(page).toContain('const resumeBannerLabel = computed');
    expect(bare).toContain('{{ resumeBannerLabel }}');
  });
});

describe('学习台降噪（2026-12-05）', () => {
  it('① 三处「当前段」只剩阶段条一处，且降为悬停说明', () => {
    // 左栏标题彻底没有：整个 aside 里不许出现「当前段」
    const rail = bare.slice(bare.indexOf('class="boardrail"'), bare.indexOf('</aside>', bare.indexOf('class="boardrail"')));
    expect(rail, '左栏仍挂着「当前段」').not.toContain('当前段');
    // 阶段条里的可见文字也撤掉，只留 title
    expect(bare, '阶段条仍常驻一行「当前段：…」').not.toMatch(/>\s*当前段：\{\{/);
    expect(bare).toContain('当前段：${currentSegmentTitle}');
    // 续课卡不再写当前段/本节要解决
    const line = bare.slice(bare.indexOf('class="resume-line"'), bare.indexOf('v-else-if="openingScene && !openingSceneDone && sceneCollapsed"'));
    expect(line, '续课条仍在复述当前段').not.toContain('当前段');
    expect(line, '续课条仍在复述本节要解决').not.toContain('本节要解决');
  });

  it('② 续课提示压成一行：只说上次停在哪，不带目标大段与剧透举例', () => {
    expect(bare, '缺单行提示条').toContain('class="resume-line"');
    expect(bare, '缺「上次停在」文案').toContain('上次停在「{{ resumeWhere }}」');
    expect(page, '缺落点文本').toContain('const resumeWhere = computed');
    // 六行卡里的三处原文一处都不许留
    expect(bare, '仍在写「从上次离开的地方接着学」').not.toContain('从上次离开的地方接着学');
    // 承接/重学/复习三张卡仍合法地贴「本节要解决」，这里只看续课条自己那一段
    const line = bare.slice(bare.indexOf('class="resume-line"'), bare.indexOf('v-else-if="openingScene && !openingSceneDone && sceneCollapsed"'));
    expect(line, '续课条仍在贴本节要解决').not.toContain('oscene__anchor');
    expect(line, '续课条仍在贴目标大段').not.toContain('lessonAnchor');
    // 旧的六行大卡样式已无宿主
    expect(styles, '旧的器大卡样式还在').not.toContain('.oscene--resume');
  });

  it('③ 板书上方不再有「顺着板面骨架，把前后关系串起来」', () => {
    // 只剩注释在说明「为什么删」，实现与模板里一处都不能留
    expect(bare, '心法文案还在 computed / 模板 / 样式里').not.toContain('顺着板面骨架');
  });

  it('④ 左栏顶栏收成一行：板书 | 材料 | 放大', () => {
    const rail = bare.slice(bare.indexOf('class="boardrail"'), bare.indexOf('</aside>', bare.indexOf('class="boardrail"')));
    expect(rail, '仍在写「板书与材料」').not.toContain('板书与材料');
    expect(rail, '缺「材料」开合').toContain('boardrail__tab');
    expect(rail, '缺「放大」').toContain('boardrail__expand-btn');
    // 材料条自己的那一行标题已撤
    expect(rail, '材料条仍在写二级标题').not.toContain('boardrail__material-head');
    expect(rail, '材料条仍有自己的 bar').not.toContain('boardrail__material-bar');
  });

  it('⑤「点条目追问」整块与它的管道一起撤掉', () => {
    expect(bare, '模板里还有追问芯片').not.toContain('点条目追问');
    expect(bare).not.toContain('boardrail__anchor-chip');
    expect(page, '逻辑里还留着芯片数据的 computed').not.toContain('boardAnchorItems');
    expect(page, '逻辑里还留着引用写入').not.toContain('quoteBoardItem');
    expect(styles, '样式里还留着芯片').not.toContain('.boardrail__anchors');
  });

  it('页面与样式仍可解析', () => {
    expect(errors).toEqual([]);
  });
});
