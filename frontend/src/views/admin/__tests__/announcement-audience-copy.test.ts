import { describe, expect, it } from 'vitest';
import {
  announcementPublishedToast,
  archiveAnnouncementMessage,
  publishAnnouncementMessage,
} from '../announcementAudienceCopy';

describe('公告受众文案（H-10：受众与横幅上限）', () => {
  it('仅管理端记录：确认/Toast/下线都说明仅入列表、前台不展示', () => {
    const confirm = publishAnnouncementMessage('维护通知', 'admin');
    expect(confirm).toContain('仅记录在管理端列表');
    expect(confirm).toContain('前台不展示');
    expect(confirm).not.toContain('全站用户');
    expect(confirm).not.toContain('立即可见');
    expect(confirm).not.toContain('确认发布公告');
    const toast = announcementPublishedToast('维护通知', 'admin');
    expect(toast).toContain('仅记录在管理端列表');
    expect(toast).not.toContain('用户端');
    expect(toast).not.toContain('立即可见');
    const archive = archiveAnnouncementMessage('维护通知', 'admin');
    expect(archive).toContain('仍留管理端列表');
    expect(archive).toContain('前台不展示');
    expect(archive).not.toContain('管理员端');
    expect(archive).not.toContain('确认下线公告');
  });

  it('学习者 / 全部用户：说明横幅最多 3 条最新且未过期，更早的仅留列表不展示', () => {
    for (const [audience, surface] of [['learner', '学习者端'], ['all', '用户端']] as const) {
      const confirm = publishAnnouncementMessage('x', audience);
      expect(confirm).toContain(`仅未过期公告进入${surface}横幅`);
      expect(confirm).toContain('最多展示 3 条最新公告；更早的仅留管理端列表');
      expect(confirm).toContain('发布后状态为「已发布」');
      expect(confirm).not.toContain('立即可见');
      expect(confirm).not.toContain('全站用户');
      const toast = announcementPublishedToast('x', audience);
      expect(toast).toContain(`${surface}横幅最多展示 3 条最新未过期公告`);
      expect(toast).not.toContain('立即可见');
      expect(archiveAnnouncementMessage('x', audience)).toContain(`${surface}将不再展示该公告`);
    }
  });

  it('所有受众都不再承诺「立即可见」', () => {
    for (const audience of ['all', 'learner', 'admin'] as const) {
      expect(publishAnnouncementMessage('x', audience)).not.toContain('立即可见');
      expect(announcementPublishedToast('x', audience)).not.toContain('立即可见');
    }
  });
});
