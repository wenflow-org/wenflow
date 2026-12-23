import { describe, expect, it } from 'vitest';
import {
  announcementPublishedToast,
  archiveAnnouncementMessage,
  publishAnnouncementMessage,
} from '../announcementAudienceCopy';

describe('公告受众文案（2026-12-18 B 端验收 F1）', () => {
  it('仅管理员：确认与 Toast 不得声称全站用户/用户端可见', () => {
    const confirm = publishAnnouncementMessage('维护通知', 'admin');
    expect(confirm).toContain('仅管理员可见');
    expect(confirm).not.toContain('全站用户');
    const toast = announcementPublishedToast('维护通知', 'admin');
    expect(toast).toContain('仅管理员可见');
    expect(toast).not.toContain('用户端');
    expect(archiveAnnouncementMessage('维护通知', 'admin')).toContain('管理员端将不再展示');
  });

  it('学习者 / 全部用户：保留清晰可见范围', () => {
    expect(publishAnnouncementMessage('x', 'learner')).toContain('学习者端立即可见');
    expect(publishAnnouncementMessage('x', 'all')).toContain('全站用户立即可见');
    expect(announcementPublishedToast('x', 'all')).toContain('用户端立即可见');
    expect(archiveAnnouncementMessage('x', 'learner')).toContain('学习者端将不再展示');
    expect(archiveAnnouncementMessage('x', 'all')).toContain('用户端将不再展示');
  });
});
