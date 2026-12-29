/**
 * 目标规划 · 确认生成不闪窗（2026-12-05）。
 *
 * 现象：点「确认，生成我的路径」到「路径已创建」之间，浮层会空一帧。
 * 根因：doConfirm 先清 proposalReviewRequested → showProposal 为 false → 浮层整块卸载；
 * 回包清空 live.proposal 后 preview 分支也无内容；等 learningPath 落地才被 watcher 重挂。
 *
 * 口径：预览 / 提交中 / 已创建 三个态共用同一个 Modal 壳，全程 0 次卸载重挂。
 */
import { readFileSync } from 'node:fs';

import { dirname, resolve } from 'node:path';

import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { goalConversationBundle } from '../../../test-utils/goalConversationBundle';

const here = dirname(fileURLToPath(import.meta.url));
const page = goalConversationBundle.source;
const panel = readFileSync(resolve(here, '../../../components/goal/GoalProposalPanel.vue'), 'utf8');

function block(startMarker: string, endMarker: string): string {
  const start = page.indexOf(startMarker);
  expect(start, `没找到 ${startMarker}`).toBeGreaterThan(-1);
  return page.slice(start, page.indexOf(endMarker, start));
}

describe('确认生成：同一个 Modal 壳原位换态', () => {
  it('showProposal 在提交中保持挂载（此前卸载正是闪窗来源）', () => {
    const show = block('const showProposal = computed', ');');
    expect(show, '提交中被卸载，浮层必闪一帧').toContain('confirming.value');
  });

  it('doConfirm 成功后不回 preview（回包已清空 proposal，preview 无内容）', () => {
    const confirm = block('async function doConfirm()', '\n}');
    expect(confirm, '成功后落回 preview 会闪空窗').not.toContain("phase.value = 'preview';".repeat(1).concat('\n  }\n  }'));
    expect(confirm, '成功后没有统一进 done 面板').toContain("phase.value = 'done';");
    expect(confirm, '失败时没有留在浮层内重试').toContain('confirmError.value = true;');
  });

  it('D2-01：doConfirm 必须核对 isCompleted 终态后才进 done，非终局回预览提示再确认', () => {
    const confirm = block('async function doConfirm()', '\n}');
    const mainSuccess = confirm.slice(confirm.indexOf('// D2-01：确认回包不保证已到终局'));
    expect(mainSuccess, '没有核对确认回包的终态').toContain('live.isCompleted === true');
    const guardIdx = mainSuccess.indexOf('if (!completed)');
    const doneIdx = mainSuccess.indexOf("phase.value = 'done';");
    expect(guardIdx, '缺少非终局分支').toBeGreaterThan(-1);
    expect(doneIdx, '缺少终局 done 分支').toBeGreaterThan(-1);
    expect(guardIdx, '非终局判断必须在 done 之前').toBeLessThan(doneIdx);
    expect(mainSuccess.slice(guardIdx, doneIdx), '非终局分支没有 return 拦截 done').toContain('return;');
  });

  it('提交中预览卡用快照兜底（live.proposal 已被消费）', () => {
    const review = block('const reviewProposal = computed', ');');
    expect(review, '提交中方案被清空后没有回落快照，浮层会空白').toContain('confirming.value && !live.proposal');
  });

  it('主按钮原位变加载态，不换组件', () => {
    expect(panel, '主按钮没有加载文案').toContain('正在创建路径…');
    expect(panel, '主按钮没有禁用态').toContain(':disabled="confirming"');
    expect(panel, '加载态没有告知读屏').toContain(':aria-busy="confirming"');
    expect(page, '父组件没有把 confirming 传下去').toContain(':confirming="confirming"');
  });

  it('提交中不能被 Esc / 遮罩 / × 关掉（否则等同丢请求）', () => {
    expect(block('function onProposalKey', '\n}'), 'Esc 在提交中仍可关').toContain('!confirming.value');
    expect(block('function dismissProposalX', '\n}'), '× 在提交中仍可关').toContain('if (confirming.value) return;');
  });
});
