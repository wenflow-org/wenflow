// @vitest-environment node
/**
 * 二级/三级页来源记忆（2026-10-08 走查）：openSubPage 原先只对 session/session-real
 * 保存 from，导致「学习者详情 → 路径详情」返回时直接落回一级列表。这里锁住
 * 「带 from 就记来源」的通用行为，避免又退化成按 view 白名单。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { openSubPage, closeSubPage, subPage, setSubPageLabel, setSubPageFrom } from '../store';

describe('openSubPage 来源记忆', () => {
  beforeEach(() => {
    subPage.value = null;
  });

  it('非 session 的二级→三级（path）同样保存 from，返回时回到来源详情而非列表', () => {
    openSubPage('path', 'path-1', { from: { view: 'learner', id: 'u1', label: '张三' } });
    expect(subPage.value).toMatchObject({ view: 'path', id: 'path-1', from: { view: 'learner', id: 'u1' } });
    closeSubPage();
    expect(subPage.value).toMatchObject({ view: 'learner', id: 'u1', label: '张三' });
  });

  it('未传 from 时行为不变：返回即回一级列表', () => {
    openSubPage('path', 'path-2');
    closeSubPage();
    expect(subPage.value).toBeNull();
  });

  it('includeTest 与 from 可同时保留（虚拟/测试账号可查场景）', () => {
    openSubPage('path', 'path-3', { includeTest: true, from: { view: 'virtual', id: 'v1' } });
    expect(subPage.value).toMatchObject({ view: 'path', id: 'path-3', includeTest: true });
    expect(subPage.value?.from).toMatchObject({ view: 'virtual', id: 'v1' });
  });

  it('来源页的落点页签也记住（2026-10-18：座舱 Path 页签 → 学习者详情 → 返回仍落 Path）', () => {
    openSubPage('learner', 'u9', { from: { view: 'session-real', id: 'gc_1', label: '会话监控', stage: 'path' } });
    closeSubPage();
    expect(subPage.value).toMatchObject({ view: 'session-real', id: 'gc_1', label: '会话监控', stage: 'path' });
  });

  it('回写名称不丢来源（面包屑取名后仍能返回原页）', () => {
    openSubPage('path', 'path-4', { from: { view: 'learner', id: 'u2' } });
    setSubPageLabel('路径 A');
    expect(subPage.value?.label).toBe('路径 A');
    closeSubPage();
    expect(subPage.value).toMatchObject({ view: 'learner', id: 'u2' });
  });

  it('来源链可叠到三层以上（2026-10-24 画像 → 学习详情 → 座舱），逐层回退', () => {
    subPage.value = {
      view: 'virtual', id: 'p1', label: '画像',
      from: { view: 'card', id: 'c1', label: '身份卡' }
    };
    openSubPage('learner', 'u1', { tab: 'memory', from: { view: 'virtual', id: 'p1', label: '画像' } });
    expect(subPage.value?.from?.parent).toMatchObject({ view: 'card', id: 'c1' });
    closeSubPage();
    expect(subPage.value).toMatchObject({
      view: 'virtual', id: 'p1', from: { view: 'card', id: 'c1' }
    });
    closeSubPage();
    expect(subPage.value).toMatchObject({ view: 'card', id: 'c1' });
  });

  it('把祖先页当 from 透传时不复制 parent（PathDetail 换开座舱的场景）', () => {
    subPage.value = {
      view: 'path', id: 'lp1',
      from: { view: 'learner', id: 'u1', label: '张三' }
    };
    openSubPage('session-real', 'gc1', {
      stage: 'path',
      from: { view: 'learner', id: 'u1', label: '张三' }
    });
    expect(subPage.value?.from).toMatchObject({ view: 'learner', id: 'u1' });
    expect(subPage.value?.from?.parent).toBeUndefined();
  });

  it('载荷反查来源只补缺字段：旧深链只有 fromId 时补可读名/落点，不同来源不覆盖', () => {
    subPage.value = { view: 'session-real', id: 'ts1', from: { view: 'user', id: 'u1' } };
    setSubPageFrom({ view: 'user', id: 'u1', label: 'cs', tab: 'sessions' });
    expect(subPage.value?.from).toMatchObject({ view: 'user', id: 'u1', label: 'cs', tab: 'sessions' });
    // 载荷晚到但指向另一个人：显式/已有来源优先，不硬编错误人名
    setSubPageFrom({ view: 'user', id: 'u2', label: '别人' });
    expect(subPage.value?.from).toMatchObject({ view: 'user', id: 'u1', label: 'cs' });
  });
});
