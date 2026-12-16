// @vitest-environment node
/**
 * MkSelect 在用户侧的级联守卫（2026-10-28）
 *
 * 现象：用户侧 `.v2-page button:where(...)` 的归零规则特异性是 (0,1,1)，
 * 压过 MkSelect 全局样式里裸 `.mk-select__trigger` 的 (0,1,0)。结果下拉在
 * 用户页面变成透明底 + 深色边框 + 16px 字体，看起来像浏览器默认控件，
 * 而 admin 页（没有这条归零）正常。
 *
 * 这里锁两条约束，任一被改回去都会重新出现「用户侧下拉像原生控件」：
 * ① 触发器基础样式至少两层选择器（.mk-select .mk-select__trigger）；
 * ② v2 按钮归零显式排除 MK 下拉触发器。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { readCssBundle } from '../../../test-utils/cssBundle';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../../..');
const selectCss = readFileSync(resolve(root, 'src/styles/mk-select.css'), 'utf8');
const v2Css = readCssBundle(resolve(root, 'src/views/learner/v2.css'));

describe('MkSelect 用户侧级联', () => {
  it('触发器基础样式用两层选择器，压过 v2 的按钮归零', () => {
    expect(selectCss).toMatch(/\.mk-select \.mk-select__trigger\s*\{/);
    expect(selectCss).not.toMatch(/^\.mk-select__trigger\s*\{/m);
  });

  it('v2 按钮归零排除 MK 下拉触发器', () => {
    /* 2026-12-05：选择器从 `.v2-page button:where(...)` 改成
       `:is(.v2-page, .v2-portal) button:where(...)`——Teleport 到 body 的弹层里
       也要吃到同一条归零。排除项不变。 */
    const start = v2Css.indexOf('button:where(:not(.el-button)');
    expect(start).toBeGreaterThan(-1);
    const rule = v2Css.slice(v2Css.lastIndexOf('\n', start), v2Css.indexOf('{', start));
    expect(rule).toContain(':not(.mk-select__trigger)');
    expect(rule).toContain(':not(.mk-pillselect)');
    /* 作用域必须同时覆盖页面与弹层：只写 .v2-page 会让弹层里的按钮掉回 UA 样式 */
    expect(rule).toContain('.v2-page');
    expect(rule).toContain('.v2-portal');
  });
});
