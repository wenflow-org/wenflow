/**
 * R11 中低优回归（2026-12-21）：
 *  B. /admin/ops-hub 各表时间列统一为可核对的绝对时间 YYYY-MM-DD HH:mm（应用时区），title 给完整时刻；
 *  C. 目标对话「操作」表头与动作组对齐（2027-01-02 起统一回平台规范右对齐，
 *     th.mk-th--right.mk-c-act + .mk-actions 右对齐；学习业务五页同口径）；
 *     公告表 8 个 th 与 8 个 td 对齐、无空白表头（R10 已修，锁回归）；
 *  D. 设置页 onMounted 不再自动 focus「当前密码」。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { fmtAppDate, fmtAppDateFull } from '../appDate';
import { fmtDateTime } from '../feedback/text';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(resolve(here, rel), 'utf8').replace(/\r\n/g, '\n');

describe('R11-B · OpsHub 时间列统一绝对时间（应用时区）', () => {
  // 2026-12-21T15:35:00Z = 北京时间 2026-12-21 23:35（PST 浏览器下仍应显示这一时刻）
  const ISO = '2026-12-21T15:35:00.000Z';

  it('fmtAppDate / fmtDateTime 输出 YYYY-MM-DD HH:mm，不混「昨天 / N 天前」', () => {
    expect(fmtAppDate(ISO)).toBe('2026-12-21 23:35');
    expect(fmtDateTime(ISO)).toBe('2026-12-21 23:35');
    expect(fmtAppDate(null)).toBe('—');
    expect(fmtAppDate('not-a-date')).toBe('—');
  });

  it('fmtAppDateFull 给精确到秒的完整时刻 + 时区（title 悬停口径）', () => {
    const full = fmtAppDateFull(ISO);
    expect(full).toContain('2026-12-21 23:35:00');
    expect(full).toContain('北京时间（UTC+8）');
  });

  it('反馈 / 成就解锁记录 / 站内通知 / 公告：主口径 absolute，不再用 timeAgo 做时间列', () => {
    const feedback = read('../Feedback.vue');
    const achievements = read('../OpsAchievements.vue');
    const notifications = read('../Notifications.vue');
    const announcements = read('../Announcements.vue');
    // 反馈：行 createdAt 由 mapRow 用 fmtDateTime 绝对化；title 走 fmtAppDateFull
    expect(feedback).toContain('createdAt: fmtDateTime(String(f.createdAt || \'\'))');
    expect(feedback).toContain(':title="fmtAppDateFull(r.createdAtRaw)"');
    expect(feedback).not.toMatch(/timeAgo\(/);
    // 成就解锁记录：主口径 fmtDate（appDate 应用时区），title 完整时刻；本地 fmtDate 已删
    expect(achievements).toContain(':title="fmtAppDateFull(r.earnedAt)">{{ fmtDate(r.earnedAt) }}</td>');
    expect(achievements).not.toMatch(/timeAgo\(/);
    // 站内通知：发送时间改绝对；notifTimeAgo 相对包装已删
    expect(notifications).toContain(':title="fmtAppDateFull(n.createdAt)">{{ fmtDate(n.createdAt) }}</td>');
    expect(notifications).not.toMatch(/\{\{\s*notifTimeAgo\(/);
    expect(notifications).not.toContain('function notifTimeAgo');
    expect(notifications).not.toMatch(/timeAgo\(/);
    // 公告：发布 / 过期主口径已是 fmtDate，title 由 timeAgo 改为完整绝对时刻
    expect(announcements).toContain(':title="r.publishedAt ? fmtAppDateFull(r.publishedAt) : \'\'"');
    expect(announcements).not.toMatch(/timeAgo\(/);
  });
});

describe('R11-C · 表格「操作」列与表头对齐', () => {
  it('目标对话：操作表头与动作组回到平台规范右对齐（不再保留只在本页生效的左对齐特例）', () => {
    const src = read('../GoalConversations.vue');
    expect(src).toContain('<th scope="col" class="mk-th--right mk-c-act">操作</th>');
    expect(src).not.toContain('.gc-table th.mk-c-act { text-align: left; }');
    expect(src).not.toContain('.gc-table .mk-actions { justify-content: flex-start; }');
  });

  it('公告 / 目标对话：thead 的 th 与首行 td 数量一致，且没有空白表头单元格', () => {
    for (const file of ['../Announcements.vue', '../GoalConversations.vue']) {
      const src = read(file);
      const thead = src.slice(src.indexOf('<thead>'), src.indexOf('</thead>'));
      const tbody = src.slice(src.indexOf('<tbody>'), src.indexOf('</tbody>'));
      const thCount = (thead.match(/<th[\s>]/g) || []).length;
      const firstRow = tbody.slice(tbody.indexOf('<tr'), tbody.indexOf('</tr>', tbody.indexOf('<tr')));
      const tdCount = (firstRow.match(/<td[\s>]/g) || []).length;
      expect(thCount, `${file} thead 列数`).toBeGreaterThan(0);
      // 目标对话最后两列有 v-if（按列显隐），thead/td 的显隐条件同源，总数必然相等
      expect(tdCount, `${file} 首行 td 数应等于 th 数`).toBe(thCount);
      // 不允许空 th（空白表头单元格）；允许仅含 button（排序表头）或文本
      expect(thead).not.toMatch(/<th[^>]*>\s*<\/th>/);
    }
  });
});

describe('R11-D · 设置页进入不抢焦点', () => {
  it('onMounted 不再 focus 当前密码；校验失败时的聚焦仍在', () => {
    const src = read('../../user/Settings.vue');
    // ACC-07/08：改密/停用逻辑抽到 useSettingsSecurity.ts（Settings.vue 冻结只许减行）；
    // 行为锁随源码位置一起看两份文件：页面挂载不 focus，用户提交校验失败才 focus。
    const security = read('../../user/useSettingsSecurity.ts');
    const onMounted = src.slice(src.indexOf('onMounted(async () => {'), src.indexOf('const loadApiConfig'));
    expect(onMounted).not.toContain('pwdOldEl.value?.focus');
    expect(onMounted).not.toContain('.focus(');
    expect(security).not.toContain('onMounted');
    // 用户点「修改密码」校验失败时仍把焦点送到出错字段（用户主动触发，不抢初始焦点）
    expect(security).toContain('pwdOldEl.value?.focus({ preventScroll: true })');
    expect(security).toContain('pwdNewEl.value?.focus({ preventScroll: true })');
    expect(security).toContain('pwdConfirmEl.value?.focus({ preventScroll: true })');
  });
});
