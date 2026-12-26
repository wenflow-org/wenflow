/**
 * 课堂顶栏 / 板书提醒 2026-12-18 用户走查回归：
 * - PC「要点」上方不再空一行课堂环节进度：阶段步收进「本节要点」浮层；
 * - 宽屏左栏已常驻板书时，对话顶栏不再重复一颗「板书」按钮，对话流里也不再贴「本课板书」提醒卡；
 * - 移动端提醒改落在右上角「板书」入口（有新板亮蓝点，打开灯箱即消）；
 * - 窄屏不预挂常驻板书 iframe，只保留灯箱一份。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { readLearningPageSource } from '../../../test-utils/learningPageSource';

const here = dirname(fileURLToPath(import.meta.url));
const mainSource = readFileSync(resolve(here, '../V2LearningPage.vue'), 'utf8');
const railSource = readFileSync(resolve(here, '../learning/LearningBoardRail.vue'), 'utf8');

const page = readLearningPageSource();
const bare = page.replace(/\/\*[\s\S]*?\*\//g, '');

describe('课堂顶栏与板书提醒（2026-12-18）', () => {
  it('顶部条不再单列课堂环节进度：阶段步收进本节要点浮层', () => {
    const barAt = bare.indexOf('class="lessonbar"');
    const phaseAt = bare.indexOf('class="kp__phase"');
    expect(barAt).toBeGreaterThan(-1);
    expect(phaseAt).toBeGreaterThan(barAt);
    const topbar = bare.slice(barAt, phaseAt);
    expect(topbar, '顶部条还挂着「进入 / 学习」阶段步').not.toContain('lessonbar__steps');
    const kpPhase = bare.slice(phaseAt, bare.indexOf('class="kp__anchor"', phaseAt));
    expect(kpPhase).toContain('课堂进度');
    expect(kpPhase).toContain('class="lessonbar__steps kp__phase-steps"');
    expect(kpPhase).toContain('{{ step.label }}');
    expect(kpPhase).toContain('@click="jumpPhase(step)"');
  });

  it('对话流不再内嵌「本课板书」提醒卡；宽屏左栏有板时右上角「板书」按钮也不重复显示', () => {
    expect(bare).not.toContain('board-inline-card');
    expect(bare).not.toContain('打开完整板书');
    expect(bare).not.toContain('class="board-inline');
    expect(bare).toContain('.learn .learn__body--with-board .lessonbar__board { display: none; }');
  });

  it('移动端「板书」入口承担提醒：有新板亮蓝点，宽屏不亮，点开即消', () => {
    expect(bare).toContain("'lessonbar__board--unread': boardUnread");
    expect(bare).toContain('class="lessonbar__board-dot"');
    expect(bare).toContain("window.matchMedia('(min-width: 1200px)').matches");
    // 2026-12-23：蓝点改按 boardRevision 置读（旧实现看对象引用，每轮虚报一次）
    expect(bare).toContain('boardUnread.value = revision > seenBoardRevision;');
    expect(bare).toContain('seenBoardRevision = Math.max(seenBoardRevision, revision)');
    expect(bare).toContain('boardUnread.value = false;');
    expect(bare).toContain('@click="openBoard"');
  });

  it('窄屏不预挂常驻板书 iframe：只有灯箱一份；≥1200 才挂左栏', () => {
    expect(bare).toContain('v-if="currentBoard && boardWide"');
    // 使用点/接线的 props 会被聚合器剥掉（只保留结构指令），直接读主文件与板书栏源码。
    expect(mainSource).toContain(':board-wide="viewportWidth >= 1200"');
    expect(mainSource).toMatch(/vvh, viewportWidth, highlightedMsgId/);
    expect(railSource).toContain('boardWide: boolean;');
    expect(bare).toContain('.learn .kp__phase .lessonbar__steps { flex-wrap: wrap; overflow: visible; row-gap: 2px; }');
    expect(bare).not.toContain('.lessonbar__step:not(.is-done):not(.is-current)');
  });
});
