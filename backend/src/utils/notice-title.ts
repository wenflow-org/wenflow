/**
 * 通知 / 公告标题长度契约（2026-12-01 全项目审计 P2）。
 *
 * 与前端 `utils/noticeTitle.ts` 的 NOTICE_TITLE_MAX 保持一致：两端都按 50 字。
 * 管理端表单拦输入，服务端在这里再校验一次——API 直调超限返回 400，
 * 不再像旧通知路由那样静默 slice，避免「填了 80 字，落库只剩一截」。
 */
export const NOTICE_TITLE_MAX = 50;

/** 去掉首尾空白；内部空白保留原样（标题里的空格是有意义的）。 */
export function normalizeNoticeTitle(value: unknown): string {
  return String(value ?? '').trim();
}

/** 返回第一条错误；通过时返回 null。 */
export function noticeTitleError(value: unknown): string | null {
  const title = normalizeNoticeTitle(value);
  if (!title) return '标题必填';
  if (title.length > NOTICE_TITLE_MAX) return `标题最多 ${NOTICE_TITLE_MAX} 个字`;
  return null;
}
