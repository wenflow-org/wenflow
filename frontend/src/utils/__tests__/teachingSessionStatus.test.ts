/**
 * 2026-12-21 R11：教学会话状态展示的跨页同源契约。
 * 同一 status 在后台教学会话列表 / 学习者学习历史 / 通知铃铛只允许一个词。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { teachingSessionStatusLabel } from '../teachingSessionStatus';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(resolve(here, rel), 'utf8');
const notif = read('../../views/learner/V2NotifCenter.vue');
/* 2027-01-01 ACC-01/03：课堂列表拆为子组件（可继续/已超时/已完成分档），状态词随子组件同源。 */
const notifSessions = read('../../views/learner/V2NotifOpenSessions.vue');
const history = read('../../views/learner/V2LearningHistory.vue');
const admin = read('../../views/admin/TeachingSessions.vue');

describe('teachingSessionStatusLabel（唯一状态字典）', () => {
  it('paused / timeout / active 等状态各只有一个词', () => {
    expect(teachingSessionStatusLabel('paused')).toBe('已暂停');
    expect(teachingSessionStatusLabel('timeout')).toBe('已超时');
    expect(teachingSessionStatusLabel('active')).toBe('进行中');
    expect(teachingSessionStatusLabel('completed')).toBe('已完成');
    expect(teachingSessionStatusLabel('discarded')).toBe('已废弃');
    expect(teachingSessionStatusLabel('superseded')).toBe('已被替代');
    expect(teachingSessionStatusLabel('abandoned')).toBe('已放弃');
  });

  it('大小写不敏感、未知值原样、空值空串（不猜状态）', () => {
    expect(teachingSessionStatusLabel('PAUSED')).toBe('已暂停');
    expect(teachingSessionStatusLabel('mystery')).toBe('mystery');
    expect(teachingSessionStatusLabel('')).toBe('');
    expect(teachingSessionStatusLabel(null)).toBe('');
  });
});

describe('跨页同源（静态契约 + 渲染断言见各页测试）', () => {
  it('三处页面都从 @/utils/teachingSessionStatus 取词，不再自造旧状态词', () => {
    for (const [name, src] of [['通知铃铛', notif + notifSessions], ['学习历史', history], ['后台教学会话', admin]] as const) {
      expect(src, `${name} 未引用共享状态字典`).toContain('teachingSessionStatusLabel');
      expect(src, `${name} 未从共享模块导入`).toContain('@/utils/teachingSessionStatus');
    }
    // 旧的三套词/两档 activity 标题不得在模板逻辑里复活（注释已清理后）
    expect(notif).not.toContain('课堂进行中');
    expect(notif).not.toContain('课堂空闲中');
    expect(history).not.toContain('上次停在这里');
    expect(history).not.toContain('中断未完成');
    expect(admin).not.toContain("timeout: '超时'");
    expect(admin).not.toContain("label: '超时'");
  });
});
