/**
 * 学习路径详情页 + 两个弹窗的走查修复（2026-12-05）。
 *
 * 这一批都是"点进弹窗/展开态才暴露"的问题，静态页面看不出来：
 *
 * ① 弹层按钮塌陷：`Teleport to="body"` 把弹窗搬出了 `.v2-page`，而按钮的
 *    高度/内边距/底色全写在 `.v2-page .btn-primary` 里 → 一条都不匹配，
 *    浏览器 UA 样式漏出来（文字贴边、无底色）。修法是给弹层根节点加
 *    `.v2-portal`，选择器写成 `:is(.v2-page, .v2-portal)`，声明仍只有一份。
 * ② 只剩 1 个可选范围时不出单选卡（一颗孤零零亮蓝框的按钮不像选项），
 *    改一句静默说明，占位符同步换成"只微调这一阶段"的例子。
 * ③「调整历史」假展开：后端 lineage 恒下发对象，全 null 也是对象，
 *    于是从没调过的路径也出一张卡、展开只有"调整时间"。
 * ④「路径说明」此前顶贴顶部（flex-start + 56px），与同页「调整标题」的居中弹窗对不上轴；
 *    内部还把只有 3 行的"问题背景"再套一层折叠，点进来本来就是要看说明。
 * ⑤ 课次「看本课目标」展开后，「本课说明」把上方「本课要解决」的预览整段重打一遍。
 * ⑥ 头卡「开始学习」是胶囊、课表里同名按钮是 8px 圆角，同屏两形状。
 * ⑦ 阶段快捷条在 ≤3 阶段时与下方「课程安排」逐条重名，且每枚都被截成「…」。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { pathDetailBundle } from '../../../test-utils/pathDetailBundle';
import { readCssBundle } from '../../../test-utils/cssBundle';

const here = dirname(fileURLToPath(import.meta.url));
const page = pathDetailBundle.source;
const v2css = readCssBundle(resolve(here, '../v2.css'));
const strip = readFileSync(resolve(here, '../../../components/learning/PathStageStrip.vue'), 'utf8');
const constants = readFileSync(
  resolve(here, '../../../../../backend/src/services/learning/learning.constants.ts'),
  'utf8',
);
/** 剥注释：新标签的说明里会引用旧词（"原为「反思学习效果」"），不剥会误命中 */
const bareConstants = constants.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

const styles = pathDetailBundle.styles;
const parseErrors = pathDetailBundle.parseErrors;
/** 剥注释：本仓规则块里的注释会复述旧值（"不再 overflow:auto"），不剥会误命中 */
const bareStyles = styles.replace(/\/\*[\s\S]*?\*\//g, '');
const bareCss = v2css.replace(/\/\*[\s\S]*?\*\//g, '');
const barePage = page.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '');

/** 取选择器自己的声明块：拆分后样式统一带命名空间前缀（.detail / .v2-portal / :is(...)），
    因此允许选择器出现在行内任意前缀之后。先按原先的行首精确匹配找（保留旧行为，
    避免先撞上 `[data-theme='dark'] :is(...) .btn-ghost` 这类派生规则），找不到再回退到前缀匹配。 */
function ruleOf(css: string, selector: string, mustDeclare?: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns = [
    new RegExp(`(?:^|\\n)[ \\t]*${esc} \\{`, 'gm'),
    new RegExp(`(?:^|\\n)[^{}\\n]*${esc}(?![\\w-])[^{}\\n]*\\{`, 'gm'),
  ];
  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(css))) {
      const start = m.index + (css[m.index] === '\n' ? 1 : 0);
      let depth = 0;
      let block = '';
      for (let i = css.indexOf('{', start); i < css.length; i += 1) {
        if (css[i] === '{') depth += 1;
        if (css[i] === '}') {
          depth -= 1;
          if (depth === 0) { block = css.slice(start, i + 1); break; }
        }
      }
      if (!mustDeclare || decl(block, mustDeclare) !== null) return block;
    }
  }
  throw new Error(`没找到独立的规则 ${selector}${mustDeclare ? `（含 ${mustDeclare}）` : ''}`);
}

/** 逐条声明解析（先把注释与选择器剥掉，再按 `;` 切）——
    正则 `[{;\s]prop` 只吃掉一个空白字符，规则缩进两个空格时会漏判。 */
function decl(rule: string, prop: string): string | null {
  const body = rule
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[^{]*\{/, '')
    .replace(/\}$/, '');
  for (const chunk of body.split(';')) {
    const at = chunk.indexOf(':');
    if (at < 0) continue;
    if (chunk.slice(0, at).trim() !== prop) continue;
    return chunk.slice(at + 1).trim();
  }
  return null;
}

describe('路径详情页走查（2026-12-05）', () => {
  it('模板与样式可解析', () => {
    expect(parseErrors).toEqual([]);
  });

  /* ---------- ① 弹层按钮不再塌陷 ---------- */

  it('① 两个 Teleport 弹层都带 .v2-portal', () => {
    const masks = [...page.matchAll(/class="(side-modal-mask|adjust-dialog-mask)[^"]*"/g)].map((m) => m[0]);
    expect(masks.length, '弹层根节点数量变了，先确认结构').toBe(2);
    for (const mask of masks) {
      expect(mask, `${mask} 缺 v2-portal：Teleport 出 .v2-page 后按钮会掉回 UA 样式`).toContain('v2-portal');
    }
  });

  it('① 控件档与焦点环的选择器同时覆盖 .v2-page 和 .v2-portal，且声明仍只有一份', () => {
    for (const sel of [
      ':is(.v2-page, .v2-portal) .btn-primary {',
      ':is(.v2-page, .v2-portal) .btn-ghost {',
    ]) {
      expect(bareCss, `缺 ${sel}`).toContain(sel);
    }
    // 「只有一份」：不许另起一段 .v2-portal .btn-primary 复制一套数值
    expect(bareCss).not.toMatch(/\.v2-portal\s+\.btn-primary\s*\{/);
    expect(bareCss).not.toMatch(/\.v2-portal\s+\.btn-ghost\s*\{/);
    // 主/次按钮的内边距与高度确实还在（塌陷就是这三条丢了）
    const primary = ruleOf(bareCss, ':is(.v2-page, .v2-portal) .btn-primary');
    expect(decl(primary, 'padding')).toBe('0 14px');
    expect(decl(primary, 'height')).toBe('32px');
    const ghost = ruleOf(bareCss, ':is(.v2-page, .v2-portal) .btn-ghost');
    expect(decl(ghost, 'padding')).toBe('0 14px');
    expect(decl(ghost, 'height')).toBe('32px');
  });

  it('① .v2-portal 补回被 .v2-page 作用域带走的画布变量', () => {
    const portal = ruleOf(bareCss, '.v2-portal');
    expect(decl(portal, '--canvas'), '弹层底色 var(--canvas) 会落空').toContain('color-mix');
  });

  /* ---------- ② 只剩一个范围时不出单选卡 ---------- */

  it('② 单范围走静默说明，且占位符不再教跨阶段改写', () => {
    expect(page, '缺 reshapeSingleScope 判定').toContain('const reshapeSingleScope = computed');
    expect(page, '模板没走单范围分支').toContain('v-if="reshapeSingleScope"');
    expect(page).toContain('adjust-scope__single');
    // 单范围时占位符必须换掉：教「从第 3 阶段起」与锁死当前阶段自相矛盾
    const ph = page.slice(page.indexOf('const adjustPlaceholder'), page.indexOf('const adjustConfirmText'));
    expect(ph, '单范围没有独立占位符').toContain('reshapeSingleScope.value');
    expect(ph).toContain('这一阶段理论太多');
  });

  /* ---------- ③ 调整历史假展开 ---------- */

  it('③「调整历史」按"确有调整"判定，而不是"lineage 对象存在"', () => {
    expect(page, '缺 lineageHasAdjustment').toContain('const lineageHasAdjustment = computed');
    expect(barePage, '模板仍在用旧条件（lineageRows 非空就出卡）').not.toContain('v-if="lineageRows.length || lineageSourcePathId"');
    // 有重排快照但无 replanLineage 时也要出卡（快照兜底，2026-12-14 E2E）
    expect(barePage).toContain('v-if="lineageHasAdjustment || latestReplanSnapshot"');
    // 时间行只在确有调整时给，且不再借 createdAt 冒充
    const rows = barePage.slice(barePage.indexOf('const lineageRows'), barePage.indexOf('const lineageSourcePathId'));
    expect(rows, '时间行仍无条件挂 createdAt').not.toMatch(/const createdAt = formatLineageTime/);
    expect(rows, '时间行没跟「确有调整」绑').toContain('if (rows.length && adjustedAt)');
  });

  it('③ 没调整过时整段不渲染，也不再写"初始创建于"占位说明（2026-12-17）', () => {
    expect(barePage, '旧的「还没有调整过」占位条又回来了').not.toContain('class="sidecard__lineage-none"');
    expect(barePage, '占位说明文案又回来了').not.toContain('这条路径还没有调整过，初始创建于');
    expect(barePage).toContain('v-if="lineageHasAdjustment || latestReplanSnapshot"');
  });

  /* ---------- ④ 路径说明：居中 + 去嵌套折叠 ---------- */

  it('④「路径说明」弹层垂直居中（与调整弹窗同轴）', () => {
    const mask = ruleOf(bareStyles, '.side-modal-mask');
    expect(decl(mask, 'align-items'), '仍是 flex-start：弹层会顶贴顶部导航').toBe('safe center');
  });

  it('④ 弹层内容直接平铺：问题背景不再套第二层折叠，设计意图折叠卡/目录副标已移除', () => {
    expect(barePage, '弹层里还有旧的问题背景折叠块').not.toContain('class="sidecard__bg"');
    expect(barePage, '弹层里还有 v-if="!sideOpen" 的折叠头').not.toContain('v-if="!sideOpen"');
    expect(barePage, '弹层里还有 bgExpanded/sideOpen 的折叠正文').not.toContain('v-if="bgExpanded || sideOpen"');
    expect(barePage, '旧的「设计意图」折叠卡头又回来了').not.toContain('class="sidecard__head"');
    expect(barePage, '设计意图预览占位又回来了').not.toContain('class="sidecard__preview"');
    expect(barePage).toContain('class="detail-note__body"');
    expect(barePage).toContain('v-if="sceneProblemBackground"');
    expect(barePage).not.toContain('<p>设计依据、学习资料与调整历史</p>');
  });

  /* ---------- ⑤ 课次目标展开不复读 ---------- */

  it('⑤ 展开「看本课目标」后，上方预览行隐去（本课说明接过完整正文）', () => {
    const preview = page.slice(page.indexOf('class="task__goal-preview"') - 400, page.indexOf('class="task__goal-preview"') + 200);
    expect(preview, '预览行没跟展开态联动：同一段话会读两遍').toContain('!expandedTaskGoalIds.has(task.id)');
    // 展开区仍保留完整本课说明（复读去掉、信息不丢）
    expect(page).toContain('<span class="task__goal-label">本课说明</span>');
    expect(page).toContain('<p class="task__goal-value">{{ task.description }}</p>');
  });

  /* ---------- ⑥ 主按钮圆角统一 ---------- */

  it('⑥ 主按钮回标准控件档圆角（不再同屏一胶囊一 8px）', () => {
    const primary = ruleOf(bareCss, ':is(.v2-page, .v2-portal) .btn-primary');
    expect(decl(primary, 'border-radius'), '主按钮又变成胶囊了：与课表里的同名按钮两形状').toBe('var(--wf-radius-md)');
    // 2026-12-16 设计契约首批：大幅 CTA 与表单全宽提交键也收回控件档 8px，不再保留胶囊/16px
    expect(
      decl(ruleOf(bareCss, ':is(.v2-page, .v2-portal) .btn-primary--lg', 'border-radius'), 'border-radius'),
    ).toBe('var(--wf-radius-md)');
    expect(
      decl(ruleOf(bareCss, ':is(.v2-page, .v2-portal) .btn-primary--block', 'border-radius'), 'border-radius'),
    ).toBe('var(--wf-radius-md)');
  });

  /* ---------- ⑦ 阶段快捷条 ---------- */

  it('⑦ 阶段快捷条一律不渲染（2026-12-18 用户：先不显示，不好看）', () => {
    const main = readFileSync(resolve(here, '../V2LearningPathDetail.vue'), 'utf8');
    expect(main, '阶段快捷条又回到路径详情页了').not.toContain('PathStageStrip');
    expect(main, '快捷条阶段数据/跳转函数不再被页面消费').not.toContain('stageStripItems');
  });

  it('⑦ 阶段少时单项等分吃满，不再右空 60% 又各自截断', () => {
    expect(strip).toContain("'path-strip__list--even': stages.length <= 6");
    const even = ruleOf(strip.replace(/\/\*[\s\S]*?\*\//g, ''), '.path-strip__list--even .path-strip__item');
    expect(decl(even, 'flex')).toBe('1 1 0');
    expect(decl(even, 'max-width'), '还钉着 240 上限：宽画布右侧会空一大条').toBe('none');
  });

  /* ---------- ⑧ 硬编码领域词 ---------- */

  it('⑧ metacognitive 兜底标签不再锁死「学习」这一件事', () => {
    expect(bareConstants, '「反思学习效果」又被写回来了').not.toContain('反思学习效果');
    expect(bareConstants).toContain("evaluate: '复盘与迁移'");
  });
});
