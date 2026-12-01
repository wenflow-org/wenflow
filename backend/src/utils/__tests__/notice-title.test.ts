import { NOTICE_TITLE_MAX, normalizeNoticeTitle, noticeTitleError } from '../notice-title';

describe('通知 / 公告标题契约', () => {
  it('上限统一为 50 字', () => {
    expect(NOTICE_TITLE_MAX).toBe(50);
  });

  it('去掉首尾空白，内部空格保留', () => {
    expect(normalizeNoticeTitle('  系统维护 通知  ')).toBe('系统维护 通知');
    expect(normalizeNoticeTitle(null)).toBe('');
  });

  it('空标题与超限都拒绝，边界 50 通过', () => {
    expect(noticeTitleError('   ')).toBe('标题必填');
    expect(noticeTitleError('字'.repeat(51))).toBe('标题最多 50 个字');
    expect(noticeTitleError('字'.repeat(50))).toBeNull();
  });

  it('首尾空白不计入长度（落库值已 trim）', () => {
    expect(noticeTitleError(`  ${'字'.repeat(50)}  `)).toBeNull();
  });
});
