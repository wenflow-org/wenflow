/**
 * 课堂开课准备态回归（2026-12-11，1920×1080 走查）。
 *
 * 实测问题：加载卡只有 560px，飘在整屏空灰中央；页头内容 900px、正文列 900px，
 * 状态卡却像一张没关干净的弹窗。加载态现在吃满正文同列、贴底成全高工作台。
 * 2026-12-12 铁律：页面不写解释说明文案，加载态只报状态。
 */

import { describe, expect, it } from 'vitest';
import { readLearningPageSource } from '../../test-utils/learningPageSource';

const page = readLearningPageSource();

describe('课堂准备态：与正文同列的全高工作台', () => {
  it('状态页不再用 560px 居中卡片，宽度与正文列一致', () => {
    expect(page).not.toContain('width: min(560px, 100%)');
    expect(page).toMatch(/\.learn__stage \{[\s\S]*?max-width: 880px;[\s\S]*?display: flex;[\s\S]*?padding: 14px 16px 0;/);
    expect(page).toMatch(/@media \(min-width: 1280px\) \{\s*\.learn__stage \{ max-width: 960px; \}/);
  });

  it('状态卡吃满剩余高度，桌面贴底，手机恢复完整四边框（平面 0 阴影）', () => {
    expect(page).toMatch(/\.stage-card \{[\s\S]*?flex: 1;[\s\S]*?width: 100%;[\s\S]*?align-content: center;/);
    // 2026-12-16 1.2 一致性：阶段卡去投影，手机档同样只保留完整四边框。
    expect(page).toMatch(/@media \(max-width: 900px\) \{[\s\S]*?\.stage-card \{[\s\S]*?border-bottom: 1px solid var\(--line\);[\s\S]*?box-shadow: none;/);
    expect(page).toContain('.learn__stage--terminal { justify-content: center; align-items: center;');
  });

  it('加载态骨架与正文同构（2026-12-18）：同一套 learn__body / boardrail / tutor / composer 壳——宽屏左板书 440 + 右 tutor，不再自定义「聊天左·板书右」窄单卡', () => {
    expect(page).toContain('class="learn__stage learn__stage--loading"');
    expect(page).toContain('class="learn__body learn__body--with-board"');
    expect(page).toContain('class="boardrail stage-skel__rail"');
    expect(page).toContain('class="tutor stage-skel__tutor"');
    expect(page).toContain('class="stage-skel__msg stage-skel__msg--ai"');
    expect(page).toContain('class="stage-skel__msg stage-skel__msg--user"');
    expect(page).toContain('class="composer stage-skel__composer"');
    expect(page).toContain('class="composer__box stage-skel__composer-box"');
    expect(page).toMatch(/\.v2-page\.learn \.learn__stage--loading \{[\s\S]*?max-width: 880px;/);
    expect(page).toMatch(/@media \(min-width: 1200px\) \{\s*\.v2-page\.learn \.learn__stage--loading \{ max-width: 1520px; \}/);
    expect(page).toMatch(/\.v2-page\.learn \.learn__stage--loading > \.learn__body \{[\s\S]*?padding: 0;/);
    expect(page).not.toContain('stage-skel__main');
    expect(page).not.toContain('stage-board__canvas');
    expect(page).not.toContain('.learn .stage-board {');
  });

  it('加载态：等待只报真实秒数 + 温和说明，20s 不制造失败墙，90s 才给出口（2026-12-22 r15）', () => {
    expect(page).toContain('class="stage-card__hint"');
    expect(page).toContain('首次准备可能需要 40–60 秒，还在生成，会自动继续…');
    expect(page).toContain('已等待较久，可能仍在生成。可以继续等待，或重新尝试接回本次生成。');
    expect(page).toContain('正在接回本次生成，请稍等…');
    expect(page, '慢等待不再被写成失败墙').not.toContain('加载时间超出预期');
    expect(page, '加载卡不再用「正在重试」描述仍在进行的生成').not.toContain("'正在重试'");
    expect(page).not.toContain('可以重新尝试，或先返回路径详情');
  });

  it('⋯ 菜单的联网开关收成两行，开关独占右侧不溢出弹层', () => {
    expect(page).toContain('class="learn__menu-copy"');
    expect(page).toContain("下节生效 · {{ webSupplementAllowed ? '已开启' : '已关闭' }}");
    expect(page).not.toContain('learn__menu-switch-wrap');
    expect(page).toMatch(/\.learn__menu-item\[role='switch'\] \{[\s\S]*?white-space: normal;/);
    expect(page).toMatch(/\.learn__menu-switch \{[\s\S]*?flex: 0 0 auto;/);
  });
});
