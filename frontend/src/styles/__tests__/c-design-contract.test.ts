/**
 * B/C 共享设计语法契约守卫（2026-12-16 首批，doc/guides/DESIGN_SYSTEM_CONTRACT.md）。
 *
 * 现有两路域级契约（design-account-controls / design-learning-controls）锁具体页面；
 * 本文件锁“跨页共享”的四条硬规则：
 *   1) 圆角阶梯与控件档 8px / 徽章 4px / 分段器 12+8 的落点；
 *   2) C 端复选框只用 MkCheckbox（保留原生 input），页内导航用 MkSubTabs；全前端无裸 <select>；
 *   3) C 端文案红线：无 Lv./XP、无五个旧称号、无 🔥；
 *   4) 成就页卡片平面（1px 边框、0 阴影）。
 *
 * 说明：这是静态源码守卫（与其余设计测试同风格），渲染层由域级测试与 UI 走查承担；
 * CSS 拆分、--mk-* 退场、管理端表格 checkbox 迁移不在首批，未在此断言。
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cssPx } from '../../test-utils/cssPx';

const here = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(here, '../..');
const REPO = resolve(SRC, '../..');
const read = (rel: string) => readFileSync(resolve(SRC, rel), 'utf8');

/** 剥注释（HTML 注释 / 块注释 / 行注释），避免把“说明里写的旧值”当违规。 */
function stripComments(source: string): string {
  return source
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\/])\/\/[^\n\r]*/g, '$1')
    .replace(/^\s*\*.*$/gm, '');
}

/** 取一个选择器自己的声明块（行首精确匹配）。
 *  selector 可能同时出现在“共享列表规则”和“独立规则”里（如 .btn-primary--lg 先出现在
 *  高度共享块），传 mustDeclare 时跳过不含该声明的候选，继续找真正声明它的规则。 */
function ruleBody(source: string, selector: string, mustDeclare?: string): string {
  const css = stripComments(source);
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp('(?:^|\\n)[ \\t]*' + escaped + '\\s*\\{', 'gm');
  let match: RegExpExecArray | null;
  while ((match = re.exec(css))) {
    const open = css.indexOf('{', match.index);
    let depth = 0;
    for (let i = open; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          const body = css.slice(open + 1, i);
          if (!mustDeclare || decl(body, mustDeclare) !== null) return body;
          break;
        }
      }
    }
  }
  throw new Error('找不到规则 ' + selector + (mustDeclare ? '（含 ' + mustDeclare + '）' : ''));
}

function decl(rule: string, prop: string): string | null {
  for (const chunk of rule.split(';')) {
    const at = chunk.indexOf(':');
    if (at < 0) continue;
    if (chunk.slice(0, at).trim() === prop) return chunk.slice(at + 1).trim();
  }
  return null;
}

function radius(rel: string, selector: string): number | null {
  return cssPx(decl(ruleBody(read(rel), selector, 'border-radius'), 'border-radius'));
}

function walkCss(rel: string): string {
  const start = resolve(SRC, rel);
  const out: string[] = [];
  const visit = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
        visit(full);
      } else if (/\.(vue|ts)$/.test(entry.name) && !/\.test\.ts$/.test(entry.name)) {
        out.push(full);
      }
    }
  };
  visit(start);
  return out.map((f) => readFileSync(f, 'utf8')).join('\n');
}

describe('契约 1：圆角阶梯与 C 端控件落点', () => {
  it('tokens.css 是唯一真源：6 档圆角 4/6/8/12/16/999', () => {
    const tokens = read('styles/tokens.css');
    expect(tokens).toMatch(/--wf-radius-xs:\s*4px;/);
    expect(tokens).toMatch(/--wf-radius-sm:\s*6px;/);
    expect(tokens).toMatch(/--wf-radius-md:\s*8px;/);
    expect(tokens).toMatch(/--wf-radius-lg:\s*12px;/);
    expect(tokens).toMatch(/--wf-radius-xl:\s*16px;/);
    expect(tokens).toMatch(/--wf-radius-pill:\s*999px;/);
  });

  it('账户 / 认证 / 营销控件：按钮与输入 8px，徽章 4px，分段器外轨 12/项 8', () => {
    expect(radius('components/user/uc.css', '.uc-btn')).toBe(8);
    expect(radius('components/user/uc.css', '.uc-btn--sm')).toBe(8);
    expect(radius('components/user/uc.css', '.uc-field__input')).toBe(8);
    expect(radius('components/user/uc.css', '.uc-badge')).toBe(4);
    expect(radius('components/user/CapabilityShell.vue', '.uc__seg')).toBe(12);
    expect(radius('components/user/CapabilityShell.vue', '.uc__seg__btn')).toBe(8);
    expect(radius('views/learner/V2Login.vue', '.field__input')).toBe(8);
    expect(radius('views/learner/V2Register.vue', '.field__input')).toBe(8);
    expect(radius('views/learner/V2ResetPassword.vue', '.field__input')).toBe(8);
    expect(radius('views/learner/v2.css', ':is(.v2-page, .v2-portal) .btn-primary--block')).toBe(8);
    expect(radius('views/learner/v2.css', ':is(.v2-page, .v2-portal) .btn-primary--lg')).toBe(8);
    expect(radius('views/HomeNext.vue', '.hn-btn')).toBe(8);
    expect(radius('views/HomeNext.vue', '.hn-stage__go')).toBe(8);
    expect(radius('views/learner/V2Onboarding.vue', '.ob__cta')).toBe(8);
    expect(radius('components/MarketingNav.vue', '.mknav__btn')).toBe(8);
    expect(radius('components/MarketingNav.vue', '.mknav__link')).toBe(8);
    expect(radius('components/MarketingNav.vue', '.mknav__links')).toBe(12);
  });

  it('学习页 / 目标对话 / 资料库 / 路径 / 课后控件的按钮 8px，学习页分段器 12+8', () => {
    expect(radius('views/learner/learning/V2LearningPage.css', '.learn .kp__views')).toBe(12);
    expect(radius('views/learner/learning/V2LearningPage.css', '.learn .kp__view')).toBe(8);
    for (const sel of [
      '.learn .kp-btn',
      '.learn .gate__go',
      '.learn .tutor__resume-go',
      '.learn .tutor__jump-bottom',
      '.learn .composer__send',
      '.learn .peerdock__send',
    ]) {
      expect(radius('views/learner/learning/V2LearningPage.css', sel), sel).toBe(8);
    }
    expect(radius('views/learner/V2Library.vue', '.library__upload')).toBe(8);
    expect(radius('views/learner/V2Library.vue', '.library__search')).toBe(8);
    expect(radius('views/learner/V2LearningState.vue', '.seg__item')).toBe(8);
    expect(radius('views/learner/goal-conversation/goal-conversation.css', '.goal .scene-card')).toBe(8);
    expect(radius('views/learner/goal-conversation/goal-conversation.css', '.goal .chat__jump')).toBe(8);
    expect(radius('views/learner/V2LearningPaths.vue', '.filter')).toBe(8);
    expect(radius('views/learner/V2LearningPaths.vue', '.paths__filter-opt')).toBe(8);
    expect(radius('views/learner/learning/GapsDrawer.vue', '.gaps-drawer__btn')).toBe(8);
    expect(radius('components/learning/SessionFeedbackPanel.vue', '.feedback-btn')).toBe(8);
    expect(radius('components/CompletionCard.vue', '.completion-btn')).toBe(8);
    expect(radius('views/LearningEvaluationPage.vue', '.evaluation-transcript-card .evaluation-transcript-toggle')).toBe(8);
    expect(radius('views/learner/V2NotifCenter.vue', '.nc__retry')).toBe(8);
  });

  it('禁止主操作 / 输入 / 分段器项再落回 999px 胶囊', () => {
    const mustNotBePill: Array<[string, string]> = [
      ['components/user/uc.css', '.uc-btn'],
      ['components/user/uc.css', '.uc-field__input'],
      ['views/learner/V2Login.vue', '.field__input'],
      ['views/HomeNext.vue', '.hn-btn'],
      ['components/MarketingNav.vue', '.mknav__btn'],
      ['views/learner/learning/V2LearningPage.css', '.learn .kp-btn'],
      ['views/learner/learning/V2LearningPage.css', '.learn .kp__views'],
      ['views/learner/learning/V2LearningPage.css', '.learn .composer__send'],
      ['views/learner/V2LearningPaths.vue', '.filter'],
    ];
    for (const [file, sel] of mustNotBePill) {
      const raw = decl(ruleBody(read(file), sel, 'border-radius'), 'border-radius');
      expect(raw, file + ' ' + sel).not.toMatch(/pill|999px/);
    }
  });
});

describe('契约 2：控件原语单一化（checkbox / 页签 / 下拉）', () => {
  it('MkCheckbox 保留真实原生 input，并统一 18px / 4px 方框', () => {
    const source = read('components/mk/MkCheckbox.vue');
    expect(source).toContain('type="checkbox"');
    expect(source).toContain('class="mk-checkbox"');
    expect(radius('components/mk/MkCheckbox.vue', '.mk-checkbox__box')).toBe(4);
    expect(source).toContain('input:focus-visible + .mk-checkbox__box');
    expect(source).not.toContain('role="checkbox"');
  });

  it('C 端登录 / 资料挂载 / 孤立概念勾选全部用 MkCheckbox，不再手写原生 checkbox', () => {
    for (const file of [
      'views/learner/V2Login.vue',
      'components/learning/MaterialUploadArea.vue',
      'components/mk/MkGraphExplorer.vue',
    ]) {
      const stripped = stripComments(read(file));
      expect(stripped, file).toContain('MkCheckbox');
      expect(stripped, file + ' 仍有裸 checkbox').not.toMatch(/<input[^>]*type=["']checkbox["']/);
    }
  });

  it('资料库页签改用 MkSubTabs 下划线原语，不再自绘胶囊 tab', () => {
    const source = read('views/learner/V2Library.vue');
    expect(source).toContain("import MkSubTabs from '@/components/mk/MkSubTabs.vue'");
    expect(source).toMatch(/<MkSubTabs[\s\S]*?:tabs="tabs"[\s\S]*?id-base="library-filter"/);
    expect(stripComments(source)).not.toContain('library__tab');
  });

  it('全前端生产源码无裸 <select>（MkSelect 为唯一下拉原语）', () => {
    const hits: string[] = [];
    const visit = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
          visit(full);
        } else if (/\.vue$/.test(entry.name)) {
          const stripped = stripComments(readFileSync(full, 'utf8'));
          if (/<select[\s>]/.test(stripped)) hits.push(relative(SRC, full));
        }
      }
    };
    visit(resolve(SRC, 'views'));
    visit(resolve(SRC, 'components'));
    expect(hits, '发现裸 <select>: ' + hits.join(', ')).toEqual([]);
  });
});

describe('契约 3：C 端文案红线', () => {
  const cEndSource = walkCss('views/learner')
    + '\n' + walkCss('components/learning')
    + '\n' + walkCss('components/user')
    + '\n' + walkCss('components/ui')
    + '\n' + ['views/Profile.vue', 'views/HomeNext.vue', 'views/VisionNext.vue', 'components/CompletionCard.vue', 'components/MarketingNav.vue', 'views/LearningEvaluationPage.vue']
      .map((f) => read(f))
      .join('\n');
  const visible = stripComments(cEndSource);

  it('无等级 / XP / 经验值奖励等游戏化展示', () => {
    expect(visible).not.toMatch(/\bLv\.\s*\d/);
    expect(visible).not.toMatch(/\bXP\b/);
    expect(visible).not.toMatch(/经验值/);
  });

  it('无五个旧成就称号与火焰催办', () => {
    for (const word of ['知识小成', '知识大成', '知识宗师', '学习达人', '月度冠军', '🔥']) {
      expect(visible, word).not.toContain(word);
    }
    expect(visible).not.toMatch(/点亮\s*第?\s*\d*\s*天?\s*连续记录/);
  });

  it('账户身份行改用严肃的个人档案口径，学习台用「连续学习」而非「连续记录」', () => {
    expect(read('views/Profile.vue')).toContain('学习者 · 个人学习档案');
    expect(stripComments(read('views/learner/V2Dashboard.vue'))).not.toContain('连续记录');
  });
});

describe('契约 4：成就卡片平面化与共享规范文档', () => {
  it('成就页卡片 1px 边框、去掉卡片阴影', () => {
    const card = ruleBody(read('views/learner/V2Achievements.vue'), '.card');
    expect(card).toContain('border: 1px solid var(--line);');
    expect(card).not.toContain('box-shadow');
  });

  it('共享设计契约文档存在并登记测试守卫路径', () => {
    const doc = resolve(REPO, 'doc/guides/DESIGN_SYSTEM_CONTRACT.md');
    expect(existsSync(doc)).toBe(true);
    const content = readFileSync(doc, 'utf8');
    expect(content).toContain('frontend/src/styles/__tests__/c-design-contract.test.ts');
    expect(content).toContain('--wf-radius-md');
    expect(content).toContain('MkCheckbox');
  });
});
