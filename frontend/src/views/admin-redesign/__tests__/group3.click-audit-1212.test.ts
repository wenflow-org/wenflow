/**
 * 仿真评测组 · 点击走查（2026-12-12）。
 *
 * 1) 导入卡：展开 YAML 示例后最长一行把单列 grid 的 auto 轨道撑到 1103px，
 *    卡片 overflow:clip 把拖拽区文字与示例一起切断；
 * 2) 平台生产：空提交报错后，改正输入错误文案不消失（「请输入称呼」压在已填的输入框下）；
 * 3) 评审报告：lead 列固定 180px，加「仅供参考」后 81 分被按位换行成 8 / 1。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');

describe('导入卡：示例展开不撑破左栏', () => {
  it('单列 grid 显式 minmax(0,1fr)', () => {
    const src = read('src/views/admin-redesign/CardImportPage.vue');
    expect(src).toMatch(/\.ci-body \{ display: grid; grid-template-columns: minmax\(0, 1fr\);/);
  });
});

describe('平台生产：改正即清错', () => {
  const src = read('src/views/admin-redesign/VirtualLearnerCreate.vue');
  it('称呼与人物背景输入时清除各自错误', () => {
    expect(src).toMatch(/placeholder="例如：焦虑的转行者 \/ 自由职业写作者" @input="errors\.name = ''"/);
    expect(src).toMatch(/@input="errors\.story = ''"/);
  });
});

describe('评审报告：参考总分不按位换行', () => {
  const src = read('src/views/admin-redesign/SessionAudit.vue');
  it('总分整行可折行、数字与单位不拆开', () => {
    expect(src).toMatch(/\.sa-total \{[^}]*flex-wrap: wrap;/);
    expect(src).toMatch(/\.sa-total__value \{[^}]*flex: none;[^}]*white-space: nowrap;/);
    expect(src).toMatch(/\.sa-total__scale \{[^}]*white-space: nowrap;/);
  });
});
