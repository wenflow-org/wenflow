/**
 * v2learning-page 静态契约合并套件。
 *
 * 2026-12-01 测试治理：把按走查批次拆分的纯源码锁文件合并为一个 contract suite。
 * 每个 suite 保留独立函数作用域与原有断言，只减少文件碎片；行为/mount 测试仍单独保留。
 */

import { readFileSync } from 'node:fs';

import { dirname, resolve } from 'node:path';

import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { parse } from 'vue/compiler-sfc';

import { cssPx } from '../../../test-utils/cssPx';
import { readLearningPageSource } from '../../../test-utils/learningPageSource';

function suite_kp_floating_test(): void {
/**
 * 课堂页知识点浮窗护栏（2026-10-08 用户侧走查：「不要抽屉页面，改成悬浮窗，像 goal 阶段那样」）
 *
 * 原实现是 `position: fixed` 的左侧全高抽屉 + `inset: 0` 遮罩：一打开遮住整页、
 * 对话区不可点，移动端看起来像换了一个页面。改后是头部入口下方的非模态浮窗：
 * 定位框为 .learn__head-right（position: relative），绝对定位不占对话布局高度、
 * 宽度按视口收敛（移动端不会从左侧溢出）、内容超出时浮窗内部滚动，且不再有遮罩。
 *
 * 这里锁住的是「几何与语义」这类回归时最容易悄悄改回去的点，不看像素值。
 */

const source = readLearningPageSource();

const stripComments = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '');

function ruleAfter(selector: string): string {
  const css = stripComments(source);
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
  const m = new RegExp(`(?:^|[;{\\s])${prop}\\s*:\\s*([^;]+);`).exec(rule);
  return m ? m[1].trim() : null;
}

describe('课堂页知识点浮窗（原全高抽屉退役）', () => {
  it('遮罩层整体退役：既无 .kp-scrim 规则，也无它的淡入关键帧', () => {
    expect(stripComments(source), '又出现了 .kp-scrim 遮罩').not.toContain('.kp-scrim');
    expect(source, '遮罩的淡入关键帧应一并删掉').not.toContain('kp-fade-in');
    // 模板里也不该再有 scrim 节点
    expect(source).not.toContain('class="kp-scrim"');
  });

  it('浮窗是锚定在阶段条入口下方的绝对定位盒子，不再压满全高、不再横滑入', () => {
    const kp = ruleAfter('.kp {');
    expect(decl(kp, 'position'), '抽屉又回来了（fixed 全高）').toBe('absolute');
    // 全高抽屉的三件套：inset 铺满 / bottom 贴底 / translateX(-102%) 横滑入场
    expect(decl(kp, 'bottom'), '又出现了贴底（全高抽屉特征）').toBeNull();
    expect(decl(kp, 'inset')).toBeNull();
    expect(decl(kp, 'transform') ?? '', '又出现了横滑入场').not.toContain('translateX');
    // 宽度按视口收敛：移动端从右侧定位时左侧不会溢出屏幕
    expect(decl(kp, 'width'), '浮窗宽度没有按视口收敛').toContain('100vw');
    // 入口在阶段条最左侧：浮窗必须贴着入口展开，right 对齐会让触发点与面板隔 200+px
    expect(decl(kp, 'left'), '浮窗没有跟阶段条入口同列展开').toBe('var(--tutor-pad-x, 14px)');
    expect(decl(kp, 'right'), '浮窗又改成右对齐，离「要点」入口太远').toBeNull();
  });

  it('浮窗自带高度上限与内部滚动，不会把对话区顶出视口', () => {
    const kp = ruleAfter('.kp {');
    expect(decl(kp, 'max-height'), '没有高度上限，长知识点列表会超出视口').toMatch(/dvh|vh/);
    expect(decl(kp, 'overflow') ?? decl(kp, 'overflow-y')).toBe('auto');
  });

  it('定位框就是阶段条（position: sticky 即绝对定位上下文）', () => {
    // 入口 2026-12-12 从页头搬进阶段条，浮窗跟着搬：靠的就是这条 sticky 定位上下文。
    // 不能直接 ruleAfter('.lessonbar {')——带板书的通栏规则也以 `.lessonbar {` 结尾，会先命中。
    expect(stripComments(source), '阶段条丢了定位上下文，浮窗会锚到视口').toMatch(/\.lessonbar\s*\{[^{}]*?position:\s*sticky;/);
  });

  it('浮窗挂在阶段条内、紧跟在「要点 / 板书」之后，不再吊在页头', () => {
    const panelAt = source.indexOf('<aside v-if="knowledgePoints.length" id="learn-kp-panel"');
    const barAt = source.indexOf('class="lessonbar"');
    const afterBar = source.indexOf('<div v-if="resumedNotice" class="tutor__resume">');
    expect(panelAt).toBeGreaterThan(-1);
    expect(barAt).toBeGreaterThan(-1);
    expect(panelAt, '浮窗没有跟着入口留在阶段条里').toBeGreaterThan(barAt);
    expect(panelAt, '浮窗掉到阶段条下面去了（不再贴着入口）').toBeLessThan(afterBar);
    expect(source.indexOf('</header>'), '浮窗仍在页头里').toBeLessThan(panelAt);
  });
});
}
suite_kp_floating_test();

function suite_lesson_contract_test(): void {
/**
 * 课堂契约（2026-11-19 课堂全面改造；2026-11-25 学生端减法）：
 * ① 开课/恢复响应带 lessonContract，结课浮层展示核心 KC 与独立证据门槛；
 * ② 学生端课堂主屏不再渲染契约横栏与自由支线遥测（只留管理端/结课浮层）；
 * ③ 结课浮层展示契约达成与停车区，不把契约外探索判成失败。
 *
 * 模板入口字段由后端 engine/startSession 注入；这里锁字段名与渲染入口，改名不锁会静默退化。
 */

const source = readLearningPageSource();
/* 门禁文案与持久出口文案已收进共享模块（课堂页 + 反馈页同一份） */
const here = dirname(fileURLToPath(import.meta.url));
const gateCopySource = readFileSync(resolve(here, '../closureGate.ts'), 'utf8');

describe('V2LearningPage 课堂契约：学生端撤卡片、结课浮层保留', () => {
  it('过载降级时缺口提示/终检口径与放宽门槛同源（不再用原 requiredIndependent 或未过终检逼学员）', () => {
    expect(source).toContain('isOverloadRelaxedReport');
    expect(source).toContain('const overloadRelaxed = computed');
    // 过载课堂不要求覆盖所有 KC、不把终检 pending/failed 算成必须补的缺口
    expect(source).toContain('!overloadRelaxed.value && coreKcs.length');
    expect(source).toContain('if (overloadRelaxed.value) return false;');
    // 缺口项与进度条都走 effectiveIndependentRequired（2026-12-23：缺口合并成单一笔
    // 「还有 N 个要点还没独立答对」，两种缺口取 max，不再分别报数）
    expect(source).toContain('effectiveIndependentRequired.value - (report?.independentCount ?? 0)');
    expect(source).toContain('const gapTargets = Math.max(independentGaps, uncovered);');
    // 结课浮层保留覆盖度事实，同时明确是负荷保护放宽，避免与 met 读成矛盾
    expect(source).toContain('已按负荷保护放宽完成要求');
  });

  it('学生端不再渲染契约横栏（自由支线/已验证/独立答对数）', () => {
    // 2026-11-25 学生端减法：契约遥测只留管理端与结课浮层，课堂主屏不展示
    expect(source).not.toContain('class="contract"');
    expect(source).not.toContain('本节完成要求');
    expect(source).not.toContain('自由支线');
    expect(source).not.toContain('branchLabel');
    expect(source).not.toContain('branchRemaining');
  });

  it('结课浮层仍消费契约覆盖度与独立证据口径', () => {
    expect(source).toContain('contractCoreKcs');
    // 独立答对口径收口到 independentProgressLabel computed（2026-11-22：超额时改「达标线」
    // 措辞，不再读出 2/1 这类像出错的超额分数）；required/minIndependentEvidence 回退链
    // 移进 computed，结课浮层统一消费它。
    expect(source).toContain('independentProgressLabel');
    // 2026-12-16 过载降级复核：有效门槛优先走 effectiveRequiredIndependent，旧回退链移进 lessonProgress 纯函数
    expect(source).toContain('resolveEffectiveRequiredIndependent(lessonReport.value, lessonContract.value?.minIndependentEvidence)');
    expect(source).toContain('effectiveIndependentRequired.value');
    expect(source).toContain('contractCoveredCount');
  });

  it('停车区可见，且不会渲染成主线失败', () => {
    expect(source).toContain('contractParkingLot');
    // 2026-12-04：三个分母并列时各自标注含义（P2-10），文案改为「课后待探索 N 个问题」
    expect(source).toContain('课后待探索');
    expect(source).not.toContain('停车区（未完成）');
  });

  it('开课/恢复/回合响应都把契约与报告写入本地状态', () => {
    expect(source).toContain('lessonContract.value = s.lessonContract');
    expect(source).toContain('lessonReport.value = s.lessonReport');
    expect(source).toContain('lessonContract.value = r.lessonContract');
    expect(source).toContain('lessonReport.value = r.lessonReport');
    expect(source).toContain('branchInfo.value = r.branch');
  });

  it('结课浮层展示契约达成与停车区', () => {
    expect(source).toContain('class="finish__contract"');
    // P2（2026-12-20）：contractCoveredCount 是覆盖口径，不再冒充「独立完成」；独立证据另列。
    expect(source).toContain('本课重点：已覆盖');
    expect(source).not.toContain('本课重点：独立完成');
    expect(source).toContain('课后待探索');
  });

  it('结算被契约缺口拒绝时走页内门禁并展示逐条原因，不落「稍后重试」故障弹窗', () => {
    expect(source).toContain("LESSON_CONTRACT_NOT_MET");
    expect(gateCopySource).toContain('还差几步才能完成本节课');
    expect(source).toMatch(/LESSON_CONTRACT_NOT_MET[\s\S]{0,4000}showSettleGate/);
  });

  it('完成入口不提前摆出：知识点未全掌握且契约未达标时不显示', () => {
    expect(source).toContain('const canCompleteLesson = computed');
    // 前置条件可以增加（如 !initing），但「可完课且未弹完成提示」这一核心组合不能丢
    // 收束卡/结算中还要继续收口额外入口，但「可完课且未弹完成提示」仍是核心组合
    expect(source).toMatch(/v-if="[^"]*canCompleteLesson && !showReadyBanner[^"]*"/);
    expect(source).toMatch(/allKpMastered[\s\S]{0,800}canCompleteLesson/);
    // 提前离开只走 ⋯ 菜单的「结束学习（不计入完成）」；文案与反馈页共用同一常量
    expect(source).toContain('END_WITHOUT_FINISH_LABEL');
    expect(gateCopySource).toContain('结束学习（不计入完成）');
  });

  it('契约报告存在时以 met 为准：课末终检未过不提前摆完成，改提示去作答', () => {
    expect(source).toContain('if (lessonReport.value) return lessonReport.value.met === true || isEvidenceV2Report(lessonReport.value)');
    expect(source).toContain('const showFinishBlocked = computed');
    expect(source).toContain('课末检查还没通过');
    expect(source).toContain('finishMissingItems');
    expect(source).toContain('goAnswerFinishGate');
  });

  it('evidence-v2 报告不被课内 met=false 拦完成（独立证据由课后 judge 生成，与后端 gate 同口径）', () => {
    expect(source).toContain('isEvidenceV2Report(lessonReport.value)');
    expect(source).toContain('if (lessonReport.value && lessonReport.value.met === false && !evidenceV2)');
    expect(source).toContain('if (isEvidenceV2Report(lessonReport.value)) return items');
    expect(gateCopySource).toContain('export function isEvidenceV2Report');
  });

  it('恢复会话从 sessionArtifacts 回填契约/报告，刷新后不会只看 4/4 就放完成', () => {
    expect(source).toContain('detail.state?.sessionArtifacts');
    expect(source).toContain('artifacts.lessonContract');
    expect(source).toContain('artifacts.lessonReport');
    expect(source).toContain('artifacts.exitTicket');
  });
});
}
suite_lesson_contract_test();

function suite_mobile_footer_test(): void {
/**
 * 课堂页移动端 AI 消息页脚护栏（操作条与「问流导师 · 时间」必须同行且互不挤压）
 *
 * 触屏档 `.msg-actions` 常显。原先四枚按钮里两枚带文字（重新生成 / 复制），合计 224px，
 * 与 nowrap 的「问流导师 · 12:22」一起塞不进 390 档 280px / 375 档 266px 的页脚行：
 * 时间被压到 51px 并与按钮组叠在一起。
 *
 * 收口办法是把四枚按钮统一成纯图标（文字去掉，语义交由 title + aria-label），
 * 触点仍保留 40×40：合计 160px，一行放得下 —— 而不是把页脚拆成两行。
 * 所以这里锁两件事：
 *   1. 页面不得再给页脚加「各占一行」的覆盖（那会退回两行、并让页脚变高）；
 *   2. 桌面「meta 左 / 操作条右」同行布局不变。
 * 按钮「纯图标 + 触控尺寸」的断言在组件侧（components/chat/__tests__/message-actions.test.ts）。
 */

const source = readLearningPageSource();
const css = source.replace(/\/\*[\s\S]*?\*\//g, '');
/** 折叠空白后的整文件文本（文件是 CRLF，跨行声明要折行后才能当整串匹配） */
const flat = css.replace(/\s+/g, ' ');

function blockAt(start: number): string {
  let depth = 0;
  for (let i = css.indexOf('{', start); i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(start, i + 1);
    }
  }
  throw new Error('声明块不配平');
}

function ruleHaving(selector: string, prop: string): string {
  const re = new RegExp(`(?:^|[;{\\s])${prop}\\s*:`);
  for (let from = 0; from >= 0; ) {
    const start = css.indexOf(selector, from);
    if (start < 0) break;
    const block = blockAt(start);
    if (re.test(block)) return block;
    from = start + 1;
  }
  throw new Error(`没有找到带 ${prop} 的 ${selector}`);
}

describe('课堂页移动端 AI 消息页脚', () => {
  it('页脚保持一行：页面不再把操作条与元信息拆成各占一行', () => {
    expect(flat, '页脚又被拆成两行了').not.toContain(
      '.msg__content--actions > .msg-actions, .msg__content--actions > .msg__meta { grid-column: 1 / -1; }',
    );
    // 页脚相关的窄屏覆盖（若有）不得改这两列的占位
    const mobileBlocks = [...css.matchAll(/@media \(max-width: 900px\) \{/g)];
    for (const m of mobileBlocks) {
      const block = blockAt(m.index!).replace(/\s+/g, ' ');
      if (!block.includes('.msg__content--actions')) continue;
      expect(block, '窄屏块改了页脚列占位').not.toContain('grid-column: 1 / -1');
    }
  });

  it('桌面保持 meta 左、操作条右的同行布局', () => {
    const content = ruleHaving('.msg__content--actions {', 'grid-template-columns');
    expect(content.replace(/\s+/g, ' ')).toContain('grid-template-columns: minmax(0, 1fr) auto;');
    expect(ruleHaving('.msg__content--actions > .msg-actions', 'grid-column')).toContain('grid-column: 2');
    expect(ruleHaving('.msg__content--actions > .msg__meta', 'grid-column')).toContain('grid-column: 1');
  });

  it('触屏操作条不再把消息间距撑高：40px 点击盒用负边距收回占位', () => {
    const blocks = [...css.matchAll(/@media \(max-width: 640px\) \{/g)]
      .map((m) => blockAt(m.index!))
      .filter((b) => b.includes('.msg__content--actions > .msg-actions'));
    expect(blocks, '≤640 没有收消息操作条占位的规则').toHaveLength(1);
    const rule = blocks[0].replace(/\s+/g, ' ');
    expect(rule).toContain('margin-top: -8px');
    expect(rule).toContain('margin-bottom: -8px');
    /* 窄屏轮次间距跟着桌面一起收紧（2026-12-05 课堂走查）：18/14 都太松，
       单屏只装得下一两轮。断言只锁「比桌面更紧或同级」，不锁死具体数字。 */
    expect(flat, '窄屏底部留白没了，最后一条会被伴学球压住').toMatch(
      /\.tutor__scroll \{ padding-bottom: 78px; gap: (?:12px|var\(--wf-space-3\)); \}/,
    );
  });
});
}
suite_mobile_footer_test();

function suite_mobile_title_test(): void {
/**
 * 课堂页窄屏页头标题护栏（2026-10-08 用户侧走查）
 *
 * 病根：窄屏把任务名压成单行 + 省略号，390 实测 24 字任务名需要 390px、只分到 178px，
 * 页头只能读到「解剖自己做过的那个功…」，而页头没有别的完整标题入口。
 * 用户口径是「宁可多占一行，也不要把文案压到读不全」，故窄屏放宽到两行（桌面不受影响）。
 */

const source = readLearningPageSource();
const css = source.replace(/\/\*[\s\S]*?\*\//g, '');

function blockAt(start: number): string {
  let depth = 0;
  for (let i = css.indexOf('{', start); i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(start, i + 1);
    }
  }
  throw new Error('声明块不配平');
}

/** 取「声明块里含该属性」的那一条规则（同名选择器可能有多条） */
function ruleHaving(selector: string, prop: string): string {
  const re = new RegExp(`(?:^|[;{\\s])${prop}\\s*:`);
  for (let from = 0; from >= 0; ) {
    const start = css.indexOf(selector, from);
    if (start < 0) break;
    const block = blockAt(start);
    if (re.test(block)) return block;
    from = start + 1;
  }
  throw new Error(`没有找到带 ${prop} 的 ${selector}`);
}

const decl = (rule: string, prop: string): string | null =>
  new RegExp(`(?:^|[;{\\s])${prop}\\s*:\\s*([^;]+);`).exec(rule)?.[1]?.trim() ?? null;

describe('课堂页窄屏页头标题', () => {
  it('窄屏允许两行：标题不再被单行省略号压成半句话', () => {
    const strong = ruleHaving('.learn__title strong', '-webkit-line-clamp');
    expect(decl(strong, '-webkit-line-clamp')).toBe('2');
    expect(decl(strong, 'white-space'), '没解除单行，两行 clamp 不生效').toBe('normal');
    expect(decl(strong, 'overflow')).toBe('hidden');
  });

  it('两行 clamp 只落在 ≤900 媒体块里，桌面仍单行省略', () => {
    // 全文件有多个 ≤900 块，取含标题规则的那一个（末尾那个是 composer 的）
    const blocks = [...css.matchAll(/@media \(max-width: 900px\) \{/g)].map((m) => blockAt(m.index!));
    const hit = blocks.filter((b) => b.includes('.learn__title strong'));
    expect(hit, '两行 clamp 不在任何 ≤900 媒体块里（会误伤桌面）').toHaveLength(1);
    expect(hit[0].replace(/\s+/g, ' ')).toContain('-webkit-line-clamp: 2');
    // 基础档（桌面）保持单行 + 省略号
    const base = css.slice(0, css.indexOf('@media (max-width: 900px)'));
    const start = base.indexOf('.learn__title strong');
    expect(start, '基础档找不到标题规则').toBeGreaterThan(-1);
    const baseRule = blockAt(start);
    expect(decl(baseRule, 'white-space')).toBe('nowrap');
    expect(decl(baseRule, 'text-overflow')).toBe('ellipsis');
  });

  it('320 档放宽到三行，副标题只留节次（2026-11-25 走查）', () => {
    const blocks = [...css.matchAll(/@media \(max-width: 360px\) \{/g)].map((m) => blockAt(m.index!));
    const hit = blocks.find((b) => b.includes('.learn__title strong'));
    expect(hit, '320 没有单独放宽标题行数').toBeTruthy();
    const flat = hit!.replace(/\s+/g, ' ');
    expect(flat).toContain('-webkit-line-clamp: 3');
    expect(flat).toContain('.learn__pathname { display: none; }');
    expect(source, '副标题的路径名要单独成 span 才能在 320 隐藏').toContain('class="learn__pathname"');
  });

  it('输入盒允许收缩：320 下不被输入框固有宽度撑出视口（2026-12-12 走查）', () => {
    // .composer__box 是 .composer 网格的直接子项，min-width:auto 会取输入框的 min-content（约 305px），
    // 320 宽下整列溢出、发送键被裁掉一角。显式 min-width:0 才能让 textarea 的 min-width:0 生效。
    const box = ruleHaving('.composer__box', 'min-width');
    expect(decl(box, 'min-width'), '输入盒没写 min-width:0，320 档会右溢').toBe('0');
  });

  it('390 页头把三颗动作收进标题行，不再单独占一条动作带', () => {
    const blocks = [...css.matchAll(/@media \(max-width: 640px\) \{/g)].map((m) => blockAt(m.index!));
    const hit = blocks.find((b) => b.includes('.learn__finishbtn-short'));
    expect(hit, '≤640 没有把动作收进标题行').toBeTruthy();
    const flat = hit!.replace(/\s+/g, ' ');
    expect(flat).toContain('flex-wrap: nowrap');
    expect(flat).toContain('.learn__finishbtn-full { display: none; }');
    expect(flat).toContain('.learn__finishbtn-short { display: inline; }');
    expect(flat).toContain('.learn__kpbtn-text');
    expect(flat).toContain('flex-direction: column');
    expect(flat).toContain('text-wrap: balance');
    // 不再靠第二条动作行/满宽动作栏
    expect(flat).not.toContain('.learn__head--with-finish');
    expect(flat).not.toContain('grid-template-rows');
  });
});
}
suite_mobile_title_test();

function suite_overlays_test(): void {
/**
 * 课堂页三个浮层 + 回到底部浮标的护栏（2026-11-06 走查）
 *
 * 四组实测问题：
 *  ① 伴学浮窗「问流伴学」：每条消息头顶挂一枚琥珀色学法胶囊 + 「伴学 · 19:31」时间戳，
 *     底部常驻一行 AI 免责声明——浮窗本就矮，重复标签吃掉近 1/4 屏；
 *     追问快选与气泡同形（大圆角长条），分不清是消息还是按钮；
 *     发送键是外挂的咖啡色椭圆文字钮，与输入框各长各的；
 *  ② ⋯ 菜单 6 项 + 3 个分组标题 + 每项双行解释，手机上占掉大半个屏幕；
 *  ③ 知识点面板右上「0/2 已掌握」套着胶囊底 + ▾ 三角，标题左侧还挂一个与列表项同形的空心圆环；
 *     且面板浮在聊天气泡上、边缘字压字；
 *  ④ 「↓ 回到底部」胶囊是半透明的，底下的白色气泡文字直接透出来读成重影。
 *
 * 本护栏逐条锁死，防止这些走查结论被后续改动漂回去。
 */

const source = readLearningPageSource();

type TplNode = { type: number; tag?: string; props?: { name?: string; value?: { content?: string } }[]; children?: TplNode[] };
const classOf = (n: TplNode): string =>
  ((n.props || []).find((p) => p.name === 'class')?.value?.content || '').trim();
const hasClass = (n: TplNode, cls: string): boolean => classOf(n).split(/\s+/).includes(cls);

function findAll(root: TplNode, pred: (n: TplNode) => boolean): TplNode[] {
  const out: TplNode[] = [];
  const walk = (n: TplNode) => {
    if (n.type === 1 && pred(n)) out.push(n);
    (n.children || []).forEach(walk);
  };
  walk(root);
  return out;
}
function descendants(n: TplNode): TplNode[] {
  const out: TplNode[] = [];
  const walk = (node: TplNode) => {
    (node.children || []).forEach((c) => {
      if (c.type === 1) out.push(c);
      walk(c);
    });
  };
  walk(n);
  return out;
}

/** 注释里会复述被删掉的旧实现，断言前一律剥注释 */
const stripComments = (css: string): string =>
  css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '');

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
const has = (rule: string, re: RegExp): boolean => re.test(rule);

/** 取某个媒体查询块的完整内容（含嵌套规则），用于判「这条规则在哪个宽度档下生效」 */
function mediaOf(query: string): string[] {
  const css = stripComments(source);
  const out: string[] = [];
  let from = 0;
  for (;;) {
    const start = css.indexOf(`@media ${query} {`, from);
    if (start < 0) break;
    let depth = 0;
    for (let i = css.indexOf('{', start); i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          out.push(css.slice(start, i + 1));
          from = i + 1;
          break;
        }
      }
    }
    if (out.length === 0) break;
  }
  return out;
}

const { descriptor, errors } = parse(source);
const root = descriptor.template?.ast as unknown as TplNode | undefined;

describe('伴学浮窗「问流伴学」：去掉重复标签，控件与主界面同形', () => {
  it('免责声明行与每条消息的学法/时间标签一并撤除', () => {
    expect(errors).toEqual([]);
    const live = stripComments(source);
    for (const cls of ['peerdock__meta', 'peerdock__strategy', 'peerdock__ai-note']) {
      expect(live, `${cls} 又回到伴学里了`).not.toContain(cls);
    }
    /* 主输入区那条声明仍保留（合规要求）；这里只管伴学浮窗内部 */
    const dock = live.slice(live.indexOf('class="peerdock"'));
    expect(
      dock.slice(0, dock.indexOf('</Transition>')),
      'AI 合规声明不该再常驻伴学底部'
    ).not.toContain('<AiContentNote');
    /* 模板里也不许再出现「伴学 · 时间」这种逐条标签 */
    expect(live).not.toMatch(/伴学 · \{\{/);
  });

  it('追问快选是紧凑按钮：横排可折行、8px 圆角、带 ↳ 前缀', () => {
    const follows = ruleOf('.peerdock__follows');
    expect(has(follows, /flex-wrap:\s*wrap/)).toBe(true);
    expect(has(follows, /flex-direction:\s*column/), '又变回竖排长条了').toBe(false);
    const follow = ruleOf('.peerdock__follow');
    expect(has(follow, /border-radius:\s*(?:8px|var\(--wf-radius-md\))/)).toBe(true);
    expect(has(follow, /padding:\s*4px 10px/)).toBe(true);
    expect(source, '缺 ↳ 前缀，追问又读成消息气泡').toContain(".peerdock__follow::before { content: '↳'");
  });

  it('发送键在输入框内侧右端、32px / 8px 控件档主操作钮（2026-12-21 用户）', () => {
    const send = ruleOf('.peerdock__send');
    expect(has(send, /width:\s*32px/)).toBe(true);
    expect(has(send, /height:\s*32px/)).toBe(true);
    expect(has(send, /border-radius:\s*(?:8px|var\(--wf-radius-md\))/)).toBe(true);
    /* 外框 .peerdock__inputbox 负责边框/聚焦环；input 无自身的独立边框。 */
    const boxCss = ruleOf('.peerdock__inputbox');
    expect(has(boxCss, /display:\s*flex/)).toBe(true);
    expect(has(boxCss, /align-items:\s*center/)).toBe(true);
    expect(has(boxCss, /border:\s*1px solid/)).toBe(true);
    expect(has(ruleOf('.peerdock__inputbox:focus-within'), /box-shadow:/)).toBe(true);
    expect(has(ruleOf('.peerdock__inputbox input'), /border:\s*0/)).toBe(true);
    /* 发送键必须和 input 一起位于输入框外框的内部（不能再是框外独立一颗）。 */
    const bar = findAll(root as TplNode, (n) => hasClass(n, 'peerdock__input'))[0];
    expect(bar, '模板里找不到 .peerdock__input').toBeTruthy();
    const box = (bar.children || []).find((c) => hasClass(c, 'peerdock__inputbox'));
    expect(box, '输入框外框 .peerdock__inputbox 丢了').toBeTruthy();
    const children = box!.children || [];
    expect(children.some((c) => c.tag === 'input'), '输入框不在输入框外框内').toBe(true);
    expect(children.some((c) => hasClass(c, 'peerdock__send')), '发送键跑到输入框外面了').toBe(true);
    expect(findAll(box!, (c) => hasClass(c, 'peerdock__send'))).toHaveLength(1);
  });

  it('窄屏遮罩从 ≤640 提到 ≤1023（641–1023 这档此前完全裸奔）', () => {
    const blocks = mediaOf('(max-width: 1023px)');
    expect(blocks.length, '没有 ≤1023 的媒体块').toBeGreaterThan(0);
    expect(
      blocks.some((b) => /\.peer-backdrop\s*\{[\s\S]*?display:\s*block/.test(b)),
      '≤1023 这档没有给伴学加遮罩 → 浮窗直接压在选项/小测卡上'
    ).toBe(true);
  });

  it('移动端伴学面板收密度：浮动卡片 + 单行页头，不再整面墙', () => {
    const block = mediaOf('(max-width: 640px)').find((b) => b.includes('.peerdock__title'));
    expect(block, '≤640 没有伴学面板密度规则').toBeTruthy();
    const flat = block!.replace(/\s+/g, ' ');
    expect(flat).toContain('max-height: 64dvh');
    expect(flat).toContain('left: 10px; right: 10px');
    expect(flat).toContain('.peerdock__title { display: flex;');
    expect(flat).toContain('font-size: calc(12.5px * var(--mk-fs-scale))');
  });

  it('伴学改走平台蓝与「问流伴学」品牌名，不再出现「小启」', () => {
    const live = stripComments(source);
    expect(live).toContain('问流伴学');
    expect(live).not.toContain('小启');
    // FAB 用图标 + 伴学，而不是角色字母 Q
    expect(live).toContain('class="peerfab__icon"');
    expect(live).not.toContain('peerfab__q');
  });
});

describe('⋯ 菜单：单行项，高度减半', () => {
  it('菜单项是 6px 内边距的单行项（双行结构整体退役）', () => {
    const item = ruleOf('.learn__menu-item');
    expect(has(item, /padding:\s*6px 12px/)).toBe(true);
    const live = stripComments(source);
    expect(live, '双行项结构又回来了').not.toContain('learn__menu-item-main');
    expect(live, '菜单分隔线随双行结构一起退役').not.toContain('.learn__menu-sep {');
  });

  it('菜单里只剩真动作：状态块与「返回路径详情」不再重复', () => {
    const live = stripComments(source);
    const group = live.slice(live.indexOf('<ImmersiveMenu mask>'), live.indexOf('</ImmersiveMenu>'));
    expect(group).not.toContain('learn__live');
    /* 空态说明「本节还没有开起来，先返回路径详情…」保留（它只是指路，不是重复入口）；
       不许有的是「返回路径详情」这个**菜单项本身**——左上角返回钮已在做同一件事。 */
    const items = findAll(root as TplNode, (n) => hasClass(n, 'learn__menu-item'));
    const itemText = items.map((b) => descendants(b).map((c) => (c as unknown as { content?: string }).content || '').join(''));
    expect(itemText.some((t) => t.includes('返回路径详情')), '左上角已有返回钮，菜单里不再复读').toBe(false);
    expect(group, '菜单项不该再带开合三角等装饰').not.toContain('▾');
  });
});

describe('知识点面板：读数纯文字 + 遮罩', () => {
  it('标题左侧的装饰圆环撤除（与列表项圆环同形，读成列表项）', () => {
    const live = stripComments(source);
    expect(live, '圆环实现残留').not.toContain('kpRingDash');
    expect(live, '圆环常量残留').not.toContain('KP_RING_C');
    const main = findAll(root as TplNode, (n) => hasClass(n, 'kp__head-main'))[0];
    expect(main, '模板里找不到 .kp__head-main').toBeTruthy();
    expect(descendants(main).some((n) => n.tag === 'svg'), '标题前又插回一个 svg 圆环').toBe(false);
  });

  it('「N / M 已掌握」是纯文字（无胶囊底、无 ▾）', () => {
    const chip = ruleOf('.kp__chip');
    expect(has(chip, /background/), '读数又套回胶囊底了').toBe(false);
    const head = stripComments(source).slice(source.indexOf('class="kp__head-meta"'));
    expect(head.slice(0, head.indexOf('</span>')), '▾ 三角又回来了').not.toContain('▾');
  });

  it('窄屏给面板加遮罩（点遮罩收起）', () => {
    const blocks = mediaOf('(max-width: 1023px)');
    expect(
      blocks.some((b) => /\.kp-mask\s*\{[\s\S]*?display:\s*block/.test(b)),
      '窄屏知识点面板没有遮罩 → 面板边缘与气泡字压字'
    ).toBe(true);
    expect(stripComments(source)).toContain('<div v-if="kpOpen" class="kp-mask"');
  });
});

describe('回到底部浮标：实色不透字', () => {
  const btn = () => ruleOf('.tutor__jump-bottom');

  it('z-index 抬到消息层之上', () => {
    expect(has(btn(), /z-index:\s*9/)).toBe(true);
  });

  it('实色底 + overlay 投影（半透明底会让底下文字透出来）', () => {
    expect(has(btn(), /background:\s*var\(--surface\)/)).toBe(true);
    expect(has(btn(), /box-shadow:\s*var\(--wf-shadow-overlay\)/)).toBe(true);
    expect(btn(), '又用回 raised 档，投影太弱').not.toContain('--wf-shadow-raised');
  });
});
}
suite_overlays_test();

function suite_ui_alignment_test(): void {
/**
 * 「课程学习 /learn」页面与其他页面 UI 规范对齐的护栏（2026-11-06 走查）
 *
 * 五处实测失调：
 *  ① 顶栏右侧「深灰圆胶囊 + 蓝圆胶囊 + 绿色裸字 + 44px 大方块」四种长相并排；
 *     左侧「‹ 返回路径详情」与两行标题只隔 18px，读成一坨；
 *  ② 底部快捷选项是 3 条 width:100% 的竖排长条，一行 8 个字占近 1000px 宽；
 *  ③ 暗色下用户气泡被 [data-theme='dark'] .msg__bubble 覆写成 surface 灰（与 AI 气泡同色），
 *     且每句底下挂一行「问流导师 · 17:54」，AI 气泡又被 30px 头像右推 40px，
 *     卡点签/小测卡却贴最左 → 左侧三条边界线；
 *  ④ 小测卡紫框配蓝「提交」按钮，选项 44px、跳过另占一行，整块吃掉下方近 40% 高度；
 *  ⑤ 输入区底部提示 flex-end 偏右、字数「0 / 800」常驻、停止键是大方块。
 *
 * 本护栏逐条锁死，防止「别的页面修好了、这页又漂回去」。
 */

const source = readLearningPageSource();

type TplNode = { type: number; tag?: string; props?: { name?: string; value?: { content?: string } }[]; children?: TplNode[] };
const classOf = (n: TplNode): string =>
  ((n.props || []).find((p) => p.name === 'class')?.value?.content || '').trim();
const hasClass = (n: TplNode, cls: string): boolean => classOf(n).split(/\s+/).includes(cls);

function all(root: TplNode, pred: (n: TplNode) => boolean): TplNode[] {
  const out: TplNode[] = [];
  const walk = (n: TplNode) => {
    if (n.type === 1 && pred(n)) out.push(n);
    (n.children || []).forEach(walk);
  };
  walk(root);
  return out;
}

/** 注释里会复述被删掉的旧实现，断言前一律剥注释 */
const stripComments = (css: string): string =>
  css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '');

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
const has = (rule: string, re: RegExp): boolean => re.test(rule);

const { descriptor, errors } = parse(source);
const root = descriptor.template?.ast as unknown as TplNode | undefined;

describe('顶栏：四种长相收成一套 32/8 控件', () => {
  it('返回钮只剩图标（文字撤除，aria-label 保留）', () => {
    expect(errors).toEqual([]);
    expect(source).toContain('aria-label="返回路径详情"');
    /* 顶栏那颗按钮里不许再有文本节点（⋯ 菜单项里的「返回路径详情」是另一处，保留） */
    const back = all(root as TplNode, (n) => hasClass(n, 'learn__back'));
    expect(back.length, '模板里找不到 .learn__back').toBe(1);
    const texts = (back[0].children || []).filter((c) => c.type === 2);
    expect(texts.map((c) => (c as unknown as { content?: string }).content).join('').trim()).toBe('');
    const rule = ruleOf('.learn__back');
    expect(has(rule, /width:\s*32px/)).toBe(true);
    expect(has(rule, /border-radius:\s*(?:8px|var\(--wf-radius-md\))/)).toBe(true);
  });

  it('标题左侧有细竖线（与返回钮分开）', () => {
    const title = ruleOf('.learn__title');
    expect(has(title, /border-left:\s*1px solid/)).toBe(true);
  });

  it('右侧三件套同高同圆角；⋯ 不再是 44 大方块', () => {
    for (const sel of ['.learn__kpbtn', '.learn__finishbtn']) {
      const rule = ruleOf(sel);
      expect(has(rule, /height:\s*32px/), `${sel} 没收到 32 高`).toBe(true);
      expect(has(rule, /border-radius:\s*(?:8px|var\(--wf-radius-md\))/), `${sel} 还是圆胶囊`).toBe(true);
    }
    const menu = source.slice(source.indexOf('.learn__head-right .imm-menu__btn {'));
    expect(has(menu.slice(0, menu.indexOf('}')), /width:\s*32px/)).toBe(true);
  });

  it('「学习中」裸绿字只在异常态出现', () => {
    expect(source).toContain('v-if="initError || isLocked"');
    const span = all(root as TplNode, (n) => hasClass(n, 'learn__live--head'));
    expect(span.length, '顶栏状态字应只剩一处（异常态）').toBe(1);
  });
});

describe('快捷选项：横排短签，不再是满宽长条', () => {
  it('容器是横向可折行', () => {
    const row = ruleOf('.replies__row');
    expect(has(row, /flex-wrap:\s*wrap/)).toBe(true);
    expect(has(row, /flex-direction:\s*row/)).toBe(true);
  });

  it('单条按内容宽、32 高、8px 圆角、无圆点前缀', () => {
    const reply = ruleOf('.reply');
    expect(has(reply, /width:\s*fit-content/)).toBe(true);
    expect(has(reply, /min-height:\s*32px/)).toBe(true);
    expect(has(reply, /border-radius:\s*(?:8px|var\(--wf-radius-md\))/)).toBe(true);
    expect(stripComments(source), '蓝点前缀已撤').not.toContain('.reply::before');
  });
});

describe('对话流：用户气泡保持品牌蓝、左缘只有一条线', () => {
  it('暗色覆写只作用于 AI 气泡（否则用户气泡被刷成灰）', () => {
    const live = stripComments(source);
    expect(live).toContain("[data-theme='dark'] .learn .msg--ai .msg__bubble {");
    expect(/\[data-theme='dark'\] \.msg__bubble \{/.test(live), '又整类覆写了，用户气泡会再变灰').toBe(false);
  });

  it('AI 头像撤除（模板与样式都不留）', () => {
    expect(stripComments(source)).not.toContain('msg__avatar');
  });

  it('单条时间戳不再渲染（meta 行只为可操作项存在）', () => {
    const live = stripComments(source);
    expect(live).not.toContain('问流导师 · ');
    /* AI 的 meta 行现在只在失败时出现（重试），用户侧只在可编辑时出现 */
    expect(live).toContain('<div v-if="m.failed" class="msg__meta">');
    expect(live).toContain('<div v-if="canEditMessage(m)" class="msg__meta">');
  });

  it('卡点签是 6px 小方签并带图标', () => {
    const chip = ruleOf('.msg__chip--confuse');
    expect(has(chip, /border-radius:\s*(?:6px|var\(--wf-radius-sm\))/)).toBe(true);
    const chipNodes = all(root as TplNode, (n) => hasClass(n, 'msg__chip--confuse'));
    expect(chipNodes.length).toBe(1);
    expect(all(chipNodes[0], (n) => n.tag === 'svg').length, '卡点签缺前置图标').toBe(1);
  });
});

describe('小测卡：蓝色系 + 紧凑', () => {
  it('检查点相关规则里不再出现 --accent（紫）', () => {
    const live = stripComments(source);
    const rules = live.match(/\.checkpoint[^{]*\{[^}]*\}/g) || [];
    const purple = rules.filter((rule) => rule.includes('--accent'));
    expect(purple, `仍有 ${purple.length} 条检查点规则用紫色`).toEqual([]);
  });

  it('选项压到 36 高 / 8px 圆角', () => {
    const option = ruleOf('.checkpoint__option');
    expect(has(option, /min-height:\s*36px/)).toBe(true);
    expect(has(option, /border-radius:\s*(?:8px|var\(--wf-radius-md\))/)).toBe(true);
  });

  it('「跳过」收进头部（不再与提交并排占一行）', () => {
    expect(source).toContain('class="checkpoint__head-top"');
    const head = source.slice(source.indexOf('class="checkpoint__head-top"'), source.indexOf('checkpoint__actions'));
    expect(head).toContain('checkpoint__skip');
    const actions = source.slice(source.indexOf('class="checkpoint__actions"'));
    const actionBlock = actions.slice(0, actions.indexOf('</div>'));
    expect(actionBlock, '跳过又从头部回到动作行了').not.toContain('skipCheckpoint');
  });

  it('「问伴学」与「提交」同高：移动端都走 44px 触控档', () => {
    // 全局移动端规则把 .btn-primary 抬到 44；同伴学入口若留 36，就会一大一小
    const peer = ruleOf('.checkpoint__actions .checkpoint__peer');
    expect(has(peer, /min-height:\s*44px/)).toBe(true);
  });
});

describe('输入区细节', () => {
  it('字数只在超过 600 字时出现', () => {
    expect(source).toContain('v-if="input.length > 600"');
  });

  it('底部提示行居中（不再贴右）', () => {
    expect(has(ruleOf('.composer__hint'), /justify-content:\s*center/)).toBe(true);
    expect(has(ruleOf('.composer__hint--single'), /justify-content:\s*center/)).toBe(true);
  });

  it('发送与停止同一颗 32px / 8px 控件档主操作钮（2026-12-16 契约：不再 50% 圆形）', () => {
    const send = ruleOf('.composer__send');
    expect(has(send, /width:\s*32px/)).toBe(true);
    expect(has(send, /height:\s*32px/)).toBe(true);
    expect(has(send, /border-radius:\s*(?:8px|var\(--wf-radius-md\))/)).toBe(true);
    expect(source, '停止态只换底色，不另设尺寸').not.toMatch(/\.composer__send--stop\s*\{[^}]*width:/);
  });
});
}
suite_ui_alignment_test();

function suite_ux_visual_review_test(): void {
/**
 * 课堂页 2026-10-08 用户侧视觉走查修复的源码锁。
 *
 * #17/#21/#22/#70 头部「知识点 0/2」胶囊实测 82×26（手机）/86×28（电脑），
 *   低于 36px 触控地板，而它是知识点浮窗唯一入口 —— 补 min-height: 36px。
 * #62/#70 桌面档「‹ 返回路径详情」实测 87×20，是返回路径详情唯一鼠标出口 —— 补到 ≥36px 高。
 * #61     窄屏头部「学习中」与 12 字任务名抢宽度，末字孤行 —— 窄屏把状态收进 ⋯ 菜单。
 * #18     服务端把题干截 20 字 + 省略号当 title，与完整题干重复上屏 —— 改为前缀去重。
 * #19     判错讲解的 markdown 标记（`\d{2}` / **加粗**）按纯文本插值 —— 走 markdown 管线。
 * #66     开课准备态两处占位词 —— 任务详情并行返回即回填任务名。
 * #67     准备态等待预期「一般几秒到十几秒」与实际 45s 不符 —— 当年改区间；2026-11-05 用户终裁：区间估算也全是扯淡，一律不承诺时长。
 * #69     输入框聚焦时全局直角 outline 与外层圆角焦点环叠成两个框 —— 输入类退掉自身 outline。
 *
 * 一律不看像素值，只锁「几何/语义声明」，回归时最容易悄悄改回去的点。
 */

const source = readLearningPageSource();
const stripComments = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '');
const css = stripComments(source);

function blockAt(start: number): string {
  let depth = 0;
  for (let i = css.indexOf('{', start); i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(start, i + 1);
    }
  }
  throw new Error('声明块不配平');
}

/** 取「声明块里含该属性」的那一条规则（同名选择器可能有多条） */
function ruleHaving(selector: string, prop: string): string {
  const re = new RegExp(`(?:^|[;{\\s])${prop.replace('-', '\\-')}\\s*:`);
  for (let from = 0; from >= 0; ) {
    const start = css.indexOf(selector, from);
    if (start < 0) break;
    const block = blockAt(start);
    if (re.test(block)) return block;
    from = start + 1;
  }
  throw new Error(`没有找到带 ${prop} 的 ${selector}`);
}

const decl = (rule: string, prop: string): string | null =>
  new RegExp(`(?:^|[;{\\s])${prop.replace('-', '\\-')}\\s*:\\s*([^;]+);`).exec(rule)?.[1]?.trim() ?? null;

/** 全部 ≤900 媒体块（含内容），供「覆盖规则必须落在最后一块」的断言 */
function narrowBlocks(): string[] {
  return [...css.matchAll(/@media \(max-width: 900px\) \{/g)].map((m) => blockAt(m.index!));
}

describe('课堂页头部触控热区（#17/#21/#22/#62/#70）', () => {
  it('「知识点 0/2」在桌面收进 32 档（2026-11-06 走查：头部三件套统一 32/8px）', () => {
    const kpbtn = ruleHaving('.learn__kpbtn', 'height');
    expect(decl(kpbtn, 'height')).toBe('32px');
    expect(cssPx(decl(kpbtn, 'border-radius'))).toBe(8);
  });

  it('窄屏抬回 36px 命中区（触控下沿；桌面是 32 档）', () => {
    const hit = narrowBlocks().filter((b) => b.includes('.learn__kpbtn'));
    expect(hit, '窄屏没有任何 .learn__kpbtn 规则').not.toHaveLength(0);
    const last = hit[hit.length - 1];
    expect(last).toMatch(/height\s*:\s*36px\s*;/);
  });

  it('桌面返回钮是 32×32 图标方块（2026-11-06 走查：文字版退役）', () => {
    const back = ruleHaving('.learn__back', 'height');
    expect(decl(back, 'height')).toBe('32px');
    expect(decl(back, 'width')).toBe('32px');
    expect(cssPx(decl(back, 'border-radius'))).toBe(8);
    /* 图标靠 grid 居中，不再靠 align-items 给文字居中 */
    expect(decl(back, 'place-items')).toBe('center');
  });

  it('知识点按钮有可被读屏读到的 aria-label（走查复看未确认的点，按 #78 补上）', () => {
    // 名字要带上计数与开合状态，不能只写死一句「打开知识点」丢掉 <b> 里的进度
    const btn = /class="learn__kpbtn[^"]*"[\s\S]{0,240}?aria-expanded/.exec(source)?.[0] ?? '';
    expect(btn, '知识点按钮找不到 aria-label').toMatch(/:aria-label="`本节要点 \$\{displayMasteredCount\}\/\$\{knowledgePoints\.length\}/);
    expect(btn, 'aria-label 没有随浮窗开合变化').toMatch(/kpOpen \? '收起' : '打开'/);
  });
});

describe('课堂页窄屏头部不再和标题抢宽度（#61，2026-11-06 复判）', () => {
  /* #61 当年的解法是「窄屏把常驻的连接态收进 ⋯ 菜单」。2026-11-06 走查把「学习中」这行
     常驻绿字整条撤掉了（用户本来就在课堂里），头部只在异常态（开课失败 / 锁课）才渲染它。
     于是「收进菜单」这套机制整体退役：把红字报错藏进 ⋯ 菜单反而更糟。 */
  it('窄屏照常显示异常态（不再藏起来）', () => {
    const last = narrowBlocks();
    const tail = last[last.length - 1];
    expect(tail, '异常态被窄屏规则藏掉了，报错用户看不到').not.toContain('.learn__live--head { display: none; }');
  });

  it('菜单里的状态行机制整体退役（模板与样式都不许残留）', () => {
    expect(source, '⋯ 菜单不该再挂连接态').not.toContain('class="learn__menu-status"');
    expect(source, '状态行样式没删干净').not.toContain('.learn__menu-status {');
    /* 头部状态字的异常态门槛仍在（正常态不渲染） */
    expect(source, '头部状态字没有降成异常态专用').toContain('v-if="initError || isLocked"');
    expect(source, '头部连接态丢了窄屏标记类').toContain('class="learn__live learn__live--head"');
  });
});

describe('检查点标题不再重复截断题干（#18）', () => {
  it('title 去掉尾部省略号后是题干前缀时，只渲染完整题干', () => {
    expect(source, '前缀去重没做，只剩旧的「完全相同」判断').not.toContain('checkpoint.title !== checkpoint.question');
    expect(source).toContain('function checkpointTitlePair');
    const fn = /function checkpointTitlePair[\s\S]*?\n\}/.exec(source)?.[0] ?? '';
    expect(fn, '没有把 title 去掉尾部省略号再比对前缀').toMatch(/replace\(\/\[\.…\]\+\$\/,\s*''\)/);
    expect(fn, '没有用 startsWith 判定前缀').toContain('question.startsWith(stem)');
  });

  it('模板只渲染去重后的标题与题干，题干走 markdown', () => {
    expect(source).toContain('v-html="formatMessage(checkpointHeading)"');
    expect(source).toContain('v-if="checkpointDetail"');
    expect(source).toContain('v-html="formatMessage(checkpointDetail)"');
  });
});

describe('检查点反馈正文走 markdown（#19）', () => {
  it('判错讲解不再用纯文本插值', () => {
    expect(source, '反馈框又退回 {{ checkpointFeedback }} 纯文本插值').not.toMatch(/\{\{\s*checkpointFeedback\s*\}\}/);
    expect(source).toContain('v-html="checkpointFeedbackHtml"');
  });

  it('反馈 HTML 复用 AI 气泡的 markdown 渲染管线', () => {
    expect(source).toMatch(/const checkpointFeedbackHtml = computed\(\(\) => formatMessage\(/);
    const rule = ruleHaving('.checkpoint__feedback code', 'background');
    expect(decl(rule, 'background'), '行内 code 没有淡底，反引号内容读不出来').toContain('color-mix');
  });
});

describe('开课准备态不再用占位词与失真的等待预期（#66/#67）', () => {
  it('任务详情并行返回即回填任务名（不等开课请求）', () => {
    const boot = /const taskPromise[\s\S]*?void taskPromise\.then\([\s\S]*?\n\s*\}\);/.exec(source)?.[0] ?? '';
    expect(boot, '没有在 taskPromise 上提前回填 taskTitle').toMatch(/taskPromise\.then\(/);
    expect(boot).toMatch(/taskTitle\.value = task\?\.title \|\| task\?\.displayLabel \|\| ''/);
  });

});

describe('输入框聚焦不再套两个框（#69）', () => {
  it('输入类退掉自身直角 outline，焦点提示只留外层 .composer__box 一圈', () => {
    const rule = ruleHaving('.composer__box .composer__textarea:focus-visible', 'outline');
    expect(decl(rule, 'outline')).toBe('none');
    // 外层唯一的焦点环仍在
    const box = ruleHaving('.composer__box:focus-within', 'box-shadow');
    expect(box).toContain('var(--mk-focus-ring)');
  });
});
}
suite_ux_visual_review_test();

/**
 * 2026-12-12 630 宽走查截图复核（自包含：本套件在文件末尾，不共享上方 suite 的局部 helper）。
 *
 * 三处「看起来不对」的实证：恢复条把内部阶段名 build=「分段建构」直出给学员；
 * 暗色主题停止键用 --mk-ink 当底色（暗色下近白），白方块落在近白圆上；
 * 阶段条在 630 宽把未来 4 个阶段全藏掉，明明放得下。
 */
describe('课堂阶段条 / 恢复条 / 停止键（2026-12-12 走查）', () => {
  const page = readLearningPageSource();
  const bare = page.replace(/\/\*[\s\S]*?\*\//g, '');
  const blockAt = (start: number): string => {
    let depth = 0;
    for (let i = bare.indexOf('{', start); i < bare.length; i += 1) {
      if (bare[i] === '{') depth += 1;
      else if (bare[i] === '}') { depth -= 1; if (depth === 0) return bare.slice(start, i + 1); }
    }
    throw new Error('声明块不配平');
  };

  it('刷新还原阶段状态时保留 dialogue 形态：头部不会从 4 步变 6 步、冒出「待自测」', () => {
    const fn = bare.slice(bare.indexOf('function phaseFromTeachingState'), bare.indexOf('const shouldAskSelfAssess'));
    expect(fn).toContain("state?.profile === 'dialogue' ? 'dialogue'");
    expect(fn, '还原时又把 dialogue 折成 full/compact').not.toMatch(/profile: state\?\.profile === 'compact' \|\| count <= 1/);
  });

  it('恢复条用学员阶段名，不直出内部「分段建构」', () => {
    expect(bare).toContain('PHASE_LABELS.find((item) => item.phase === summary.phase)?.label');
    expect(bare, 'resumeWhere 又直接用后端 label（build=分段建构）').not.toMatch(/return seg && total > 1 \? `\$\{summary\.label\}/);
  });

  it('提前结课：没走到的阶段标「未进行」，不再按 index 打成已完成的勾', () => {
    const fn = bare.slice(bare.indexOf('const phaseSteps = computed'), bare.indexOf('const phaseModeBadge'));
    expect(fn, '仍用目标阶段的 index 给前面所有阶段打勾').toContain('const actualIndex =');
    expect(fn).toContain("completed.value || current.phase === 'close'");
    expect(fn, '契约一达标就把阶段条切到「完成」，会提前抹掉还没上的「检查」').not.toContain('lessonReadyToFinish');
    expect(fn).toContain('const earlyClose =');
    expect(fn).toContain('const skipped =');
    expect(fn, 'skipped 的起点应接在实际阶段之后').toMatch(/skipped = earlyClose && index >= doneLimit/);
    expect(bare).toContain("'is-skipped': step.skipped");
    expect(bare).toContain('step.label}：未进行');
  });

  it('「开始本节 / 重新开始」不再伪造一条「继续上次进度」用户消息', () => {
    const fn = bare.slice(bare.indexOf('function startFromScene()'), bare.indexOf('function resumeFromBanner()'));
    expect(fn).toContain("kind === 'continuation' || kind === 'relearn'");
    expect(fn).toContain('dispatchResume();');
    expect(fn, '又在替学生发「继续上次进度」').not.toContain('继续上次进度');
  });

  it('课堂进度收进要点浮层后，手机档也完整显示所有阶段（不再隐藏未来步 / 整行阶段步）', () => {
    expect(bare, '旧顶部阶段步对未来阶段的隐藏规则还残留').not.toContain('.lessonbar__step:not(.is-done):not(.is-current)');
    expect(bare).toContain('.learn .kp__phase .lessonbar__steps { flex-wrap: wrap; overflow: visible; row-gap: 2px; }');
    expect(bare).toContain('class="lessonbar__steps kp__phase-steps"');
  });

  it('恢复条窄屏单行：短句 + nowrap，320 档隐去文字', () => {
    expect(bare).toContain('已恢复进度');
    expect(bare).toContain('.tutor__resume-text { flex: 1; min-width: 0; font-weight: 600; white-space: nowrap; }');
    const mobile = [...bare.matchAll(/@media \(max-width: 360px\) \{/g)].map((m) => blockAt(m.index!));
    expect(mobile.some((b) => b.includes('.tutor__resume-text { display: none; }')), '320 档恢复条文字没有让位，会和两个按钮挤成两行').toBe(true);
  });

  it('暗色停止键不再用会翻白的 --mk-ink 做底色', () => {
    const at = bare.indexOf('.composer__send--stop');
    expect(at).toBeGreaterThan(-1);
    const rule = blockAt(at);
    expect(rule).toContain('color-mix');
    expect(rule, '停止键底色又变成 --mk-ink（暗色近白 + 白图标）').not.toContain('--mk-ink');
  });

  it('页头只留「返回 + 标题 + ⋯」：阶段与要点入口收在同一条阶段带里', () => {
    const head = bare.slice(bare.indexOf('<header'), bare.indexOf('</header>'));
    expect(head, '页头又塞回了阶段条').not.toContain('lessonbar__steps');
    expect(head, '页头又塞回了要点入口').not.toContain('learn__kpbtn');
    const bar = bare.slice(bare.indexOf('class="lessonbar"'), bare.indexOf('<div v-if="resumedNotice"'));
    expect(bar, '阶段带里缺要点入口').toContain('lessonbar__kp');
    expect(bar, '阶段带里缺板书入口').toContain('lessonbar__board');
  });

  it('≥1680 页头按 1120 正文列反算内衬，不再比正文右偏 80px', () => {
    const at = bare.indexOf('@media (min-width: 1680px)');
    expect(at, '缺少 ≥1680 的页头对齐规则').toBeGreaterThan(-1);
    const block = blockAt(at);
    expect(block).toContain('.learn__head');
    expect(block, '页面外壳在 ≥1680 是 1120，页头内衬必须按 1120 - 2×30 反算').toContain('(100% - 1060px)');
  });

  it('要点胶囊在阶段条里横排，320 档也不只剩裸读数', () => {
    const rule = blockAt(bare.indexOf('.lessonbar__kp {'));
    expect(rule, '≤640 的页头竖排规则会把胶囊掰成两行，必须显式 row').toMatch(/flex-direction:\s*row/);
    expect(rule).toMatch(/height:\s*28px/);
    const small = [...bare.matchAll(/@media \(max-width: 360px\) \{/g)].map((m) => blockAt(m.index!));
    expect(
      small.some((b) => b.includes('.lessonbar__kp .learn__kpbtn-text { display: none; }')),
      '320 档又把「要点」二字藏了，孤零零的 0/2 会被读成阶段进度',
    ).toBe(false);
  });

  it('续课条是扁平一行，不再画成页头下的第三张卡', () => {
    const rule = blockAt(bare.indexOf('.resume-line {'));
    expect(rule).toMatch(/border:\s*0;/);
    expect(rule).toMatch(/background:\s*transparent;/);
    expect(rule, '续课条又加回浮层阴影').not.toContain('box-shadow');
  });

  it('结课卡时长与反馈页同口径：优先平台记账 wrapup.duration', () => {
    // 模型自报的 evaluation.duration 实测与反馈页差几十倍（1 分钟 vs 54 分钟）
    expect(bare).toContain('wrapup?.duration ?? wrapup?.evaluation?.duration');
  });

  it('window.resize 也重算锁高页高度（视觉视口事件缺失时不把输入区顶出视口）', () => {
    const fn = blockAt(bare.indexOf('function onWindowResize()'));
    expect(fn).toContain('syncVvh()');
  });

  it('刷新还原阶段状态时把缺口名单一起读回', () => {
    expect(bare).toContain('Array.isArray(state?.gapKcs) ? { gapKcs: state.gapKcs }');
  });

  it('待自测的知识点直接点名（结算门禁 + 结课卡）', () => {
    expect(bare).toContain('待自测：{{ lessonPhase.gapKcs.join');
    expect(bare.match(/待自测：\{\{ lessonPhase\.gapKcs\.join/g)?.length ?? 0).toBe(2);
  });

  it('段号带量词「段」，不再和课次/要点抢 x/3', () => {
    expect(bare).toContain('${current.segment || 1}/${current.segmentCount} 段');
    expect(bare).toContain('第 ${seg}/${total} 段');
  });

  it('零字回复被停止时给可重试的失败气泡，而不是静默只剩用户消息', () => {
    expect(bare).toContain("'已停止生成'");
    expect(bare).toContain('failed: true');
  });

  it('小测判分中只报状态，不写时限说明', () => {
    expect(bare).toContain('正在判分…');
    expect(bare).not.toContain('通常需要 10–60 秒');
  });

  it('手机档顶部条不再有五件并排 / 整行阶段步：要点与板书一左一右，320 档板书只剩图标', () => {
    const small = [...bare.matchAll(/@media \(max-width: 520px\) \{/g)].map((m) => blockAt(m.index!));
    expect(small.some((b) => b.includes('.lessonbar { flex-wrap: wrap; row-gap: 4px; }')), '390 宽多枚入口仍需要允许换行').toBe(true);
    expect(small.some((b) => b.includes('.lessonbar__steps { flex: 1 1 100%; }')), '旧的顶部阶段步整行规则应随阶段步移除').toBe(false);
    expect(small.some((b) => b.includes('.lessonbar__detail { display: none; }')), '要点浮层里的段号说明不该再被手机档藏掉').toBe(false);
    const tiny = [...bare.matchAll(/@media \(max-width: 360px\) \{/g)].map((m) => blockAt(m.index!));
    expect(tiny.some((b) => b.includes('.lessonbar__board-text { display: none; }')), '320 档「板书」二字没有让位').toBe(true);
  });

  it('作答中板书暂收的占位块撑满左栏并垂直居中，不再贴顶留大片空白', () => {
    const at = bare.indexOf('.boardrail__quiz-pause {');
    expect(at, '缺少板书暂收占位样式').toBeGreaterThan(-1);
    const block = blockAt(at);
    expect(block).toContain('justify-content: center;');
    expect(block).toContain('flex: 1 1 auto;');
  });

  it('「待自测」只留标签，不挂解释文案（2026-12-12 铁律）', () => {
    expect(bare).toContain('待自测');
    expect(bare).not.toContain('听懂了不算');
    expect(bare).not.toContain('还没有你独立答过的记录');
    expect(bare).not.toContain('kp__gapnote');
    expect(bare).not.toContain('gaps-drawer__hint');
  });

  it('窄屏「回到底部」浮标抬到伴学球上方，不再重叠', () => {
    expect(bare).toContain('@media (max-width: 900px)');
    expect(bare).toContain('.tutor__jump-bottom { bottom: 170px; }');
  });

  it('收束确认卡在场时只有一套结算入口（页头/底部绿条不重复）', () => {
    expect(bare).toContain('&& !closureVisible.value');
    expect(bare).toContain('canCompleteLesson && !showReadyBanner && !closureVisible && !finalizing');
    expect(bare, '收束卡里仍在解释两颗按钮').toContain("startsWith('确认后会结算本节')");
  });

  it('刷新撞上 409 课堂忙时自动续试覆盖一整轮教学回合，不提前丢到错误页', () => {
    /* 2026-12-20 P0：等待逻辑抽到 learningBootBusy.ts（useLearningPageSession 受文件行数冻结），
       窗口从 ~34s 提到 6 分钟，并用只读 detail.revision 探测提交；非 BUSY 的 409 立即失败。 */
    const busyHelper = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../learningBootBusy.ts'), 'utf8');
    expect(busyHelper).toContain('BOOT_BUSY_WAIT_MAX_MS = 6 * 60_000');
    expect(busyHelper).toContain('Math.min(BOOT_BUSY_RETRY_MAX_MS, BOOT_BUSY_RETRY_BASE_MS * retryCount)');
    expect(busyHelper).toContain('getActiveSessions');
    expect(busyHelper).toContain('getSessionDetail');
    expect(bare).toContain('isBootBusyError');
    expect(bare, '旧的 3 次上限约 9s，撑不过一轮 20s 的教学回合').not.toContain('bootRetryCount < 3');
  });
});
