/**
 * 审计日志列宽预算回归（2026-12-21 走查）。
 *
 * 1280 档内容区实测 1026px：
 * - 时间列原 150px（实得 158，内容区 126 < 文本 145）文字溢出压进操作者列；
 * - 操作者列原 145px（实得 152，内容区 120 < `admin@wenflow.local` 136）邮箱被截；
 * - 登录 IP 列原 108px，`127.0.0.1（本机）`（107px）在 1440/1280 都被截。
 * 这里锁住重排后的列宽预算与窄屏换行兜底（像素级验收见 r9 截图）。
 */
import { describe, expect, it } from 'vitest';
import AuditLogsSource from '../AuditLogs.vue?raw';

function widthOf(cls: string): number {
  const m = new RegExp(`\\.${cls} \\{ width: (\\d+)px; \\}`).exec(AuditLogsSource);
  return m ? Number(m[1]) : NaN;
}

describe('AuditLogs 列宽预算（1280 档 1026px）', () => {
  it('操作审计 8 列合计不超过 1026px，时间/操作者/结果/IP 按实测文本给足', () => {
    const w = {
      time: widthOf('al-c-time'),
      admin: widthOf('al-c-admin'),
      action: widthOf('al-c-action'),
      tt: widthOf('al-c-tt'),
      target: widthOf('al-c-target'),
      result: widthOf('al-c-result'),
      ip: widthOf('al-c-ip'),
      expand: widthOf('al-c-expand'),
    };
    for (const [k, v] of Object.entries(w)) expect(v, `${k} 列宽缺失`).toBeGreaterThan(0);
    const sum = w.time + w.admin + w.action + w.tt + w.target + w.result + w.ip + w.expand;
    // 合计留出余量，1280 档由 table-layout:fixed 按权重摊到 1026px，不出现横滚
    expect(sum).toBeLessThanOrEqual(1026);
    expect(sum).toBeGreaterThanOrEqual(960);
    // 13px 等宽 `YYYY-MM-DD HH:mm:ss` = 145px；`admin@wenflow.local` = 136px；
    // `127.0.0.1（本机）` = 107px；结果行 = 110px。均按 14px 两侧内衬 + 余量校准。
    expect(w.time).toBeGreaterThanOrEqual(173);
    expect(w.admin).toBeGreaterThanOrEqual(164);
    expect(w.ip).toBeGreaterThanOrEqual(136);
    expect(w.result).toBeGreaterThanOrEqual(137);
  });

  it('登录审计 6 列合计不超过 1026px，IP 列从 108px 放大到可容纳本地 IP', () => {
    const sum = widthOf('al-c-time') + widthOf('al-c-admin') + widthOf('al-c-ip') + widthOf('al-c-result')
      + widthOf('al-c-reason') + 116;
    expect(sum).toBeLessThanOrEqual(1026);
    expect(widthOf('al-c-ip')).toBeGreaterThanOrEqual(136);
    expect(widthOf('al-c-reason')).toBeLessThanOrEqual(260);
  });

  it('本页表格内衬统一 14px（全局 th 12 / td 16 在本页错位 4px）', () => {
    expect(AuditLogsSource).toMatch(/\.al-table th, \.al-table td,\s*\n\.al-login-table th, \.al-login-table td \{ padding-left: 14px; padding-right: 14px; \}/);
  });

  it('窄于 1280 时操作者邮箱与 IP 允许换行，不用省略号硬切', () => {
    expect(AuditLogsSource).toContain('@media (max-width: 1279px)');
    const block = AuditLogsSource.slice(AuditLogsSource.indexOf('@media (max-width: 1279px)'));
    expect(block).toContain('.al-table .log-admin');
    expect(block).toContain('.al-login-table .log-admin');
    expect(block).toContain('.al-table .log-ip .al-ellipsis');
    expect(block).toContain('overflow-wrap: anywhere');
  });

  it('动作列超长被省略时，单元格 title 给可读中文动作名（不是原始 action 键）', () => {
    expect(AuditLogsSource).toContain(":title=\"actionLabelOf(log) || log.action\"");
    expect(AuditLogsSource).toMatch(/\.log-action \{[^}]*max-width: 100%;/);
  });
});
