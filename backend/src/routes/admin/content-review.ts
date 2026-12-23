/**
 * 内容抽检（#121）：把 #47 的 CLI 闭环接到管理端。
 *
 * - GET  /api/admin/content-review?days=7&rate=0.05&realOnly=0
 *   返回窗口内确定性抽样（教师回合）+ 覆盖率/错误率。
 * - POST /api/admin/content-review/label  { messageId, verdict, note? }
 *   与 CLI 同表同键：learner_evidence / evidenceType=content:correctness:review /
 *   evidenceKey=content-correctness-review / eventId=msg:<id>。两边可互相读取，不建第二套存储。
 *
 * 抽样规则（确定性哈希、每会话上限）全部复用 services/ai-teaching/content-correctness，
 * 管理端只做参数校验与读写，不重写一套口径。
 */
import express from 'express';
import { z } from 'zod';
import { validateBody } from '../../core/validation';
import {
  CONTENT_VERDICTS,
  computeContentReviewMetrics,
  parseContentReviewLabel,
  serializeContentReviewLabel,
  type ContentReviewLabel,
  type ContentVerdict,
} from '../../services/ai-teaching/content-correctness';
import {
  countTodayContentReviewLabels,
  findContentReviewLabels,
  findTeachingMessage,
  findTeachingSessionBrief,
  loadSampledContentTurns,
  upsertContentReviewLabel,
} from '../../services/admin/content-review.repo';
import type { ContentReviewItem } from '@wenflow/contracts';
import { AppError, BadRequestError, NotFoundError, isAppError } from '../../core/app-error';

const router = express.Router();

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/** 每日标注目标：抽 5% 后 40 条上下，10 条/天约 4 天清空一批（运营节奏，不是硬门禁）。 */
const CONTENT_REVIEW_DAILY_TARGET = 10;

const CONTENT_VERDICT_VALUES = CONTENT_VERDICTS as unknown as [ContentVerdict, ...ContentVerdict[]];

/* 标注载荷：messageId 沿用 Number() 转换（非数字/Infinity 由 schema 拦下）；
   verdict 先 String() 再校验枚举；note 与 handler 同口径 trim + 截 500 字。 */
const contentReviewLabelBodySchema = z.object({
  messageId: z.coerce.number(),
  verdict: z.preprocess((value) => String(value || ''), z.enum(CONTENT_VERDICT_VALUES)),
  note: z.preprocess(
    (value) => (typeof value === 'string' ? value.trim().slice(0, 500) : ''),
    z.string()
  ),
}).passthrough();

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

router.get('/', async (req, res, next) => {
  try {
    const days = clampInt(req.query.days, 7, 1, 90);
    const rateRaw = Number(req.query.rate);
    const rate = Number.isFinite(rateRaw) && rateRaw > 0 && rateRaw <= 1 ? rateRaw : 0.05;
    const realOnly = String(req.query.realOnly || '') === '1' || String(req.query.realOnly || '') === 'true';
    const limit = clampInt(req.query.limit, 40, 1, 200);

    const { sampled, scannedSessions, realSessions, virtualSessions } = await loadSampledContentTurns({ days, rate, realOnly, limit });
    const ids = sampled.map((turn) => turn.messageId);
    const rows = await findContentReviewLabels(ids);
    const labels = rows
      .map((row) => parseContentReviewLabel(row.payload))
      .filter((label): label is ContentReviewLabel => Boolean(label));
    const labelByMessage = new Map(labels.map((label) => [label.messageId, label]));
    const metrics = computeContentReviewMetrics({ sampledIds: ids, labels });
    /* 今日标注量按全表算，而不是只数当前抽样里还在的标签：抽样窗口会随新会话滚动，
       昨天标过的条目今天可能已滑出样本，只数样本内会让「今日进度」无故归零。 */
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const todayLabeled = await countTodayContentReviewLabels(todayStart);

    res.json({
      success: true,
      data: {
        windowDays: days,
        rate,
        realOnly,
        scannedSessions,
        realSessions,
        virtualSessions,
        todayLabeled,
        dailyTarget: CONTENT_REVIEW_DAILY_TARGET,
        ...metrics,
        items: sampled.map((turn) => ({
          messageId: turn.messageId,
          sessionId: turn.sessionId,
          userId: turn.userId,
          content: turn.content,
          label: labelByMessage.get(turn.messageId) || null,
        })) satisfies ContentReviewItem[],
      },
    });
  } catch (error: unknown) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError(errorMessage(error, '内容抽检读取失败'), { status: 500, expose: true }));
  }
});

router.post('/label', validateBody(contentReviewLabelBodySchema), async (req, res, next) => {
  try {
    const messageId = Number(req.body?.messageId);
    const verdict = String(req.body?.verdict || '') as ContentVerdict;
    const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 500) : '';
    if (!Number.isFinite(messageId)) {
      throw new BadRequestError('messageId 必须是消息侧表自增 id');
    }
    if (!CONTENT_VERDICTS.includes(verdict)) {
      throw new BadRequestError(`verdict 必须是 ${CONTENT_VERDICTS.join(' | ')}`);
    }
    const row = await findTeachingMessage(messageId);
    if (!row) {
      throw new NotFoundError('消息不存在（只抽侧表 teaching_session_messages）');
    }
    /* 抽检对象只有教师回合：页面只展示 assistant，但直接调接口此前能标学员消息，
       错误率分母会被非教师内容污染。写侧按 payload.role 收口（旧行 role 缺失时放行，保持兼容）。 */
    let role = '';
    try {
      const payload = JSON.parse(String(row.payload || '{}'));
      role = String(payload?.role || '').toLowerCase();
    } catch {
      role = '';
    }
    if (role && !['assistant', 'ai', 'teacher'].includes(role)) {
      throw new BadRequestError('只允许标注教师回合（assistant）');
    }
    const session = await findTeachingSessionBrief(row.sessionId);
    if (!session) {
      throw new NotFoundError('消息所属会话不存在');
    }
    const label: ContentReviewLabel = {
      messageId,
      verdict,
      note: note || undefined,
      reviewerUserId: String(req.user?.userId || 'admin'),
      labeledAt: new Date().toISOString(),
    };
    await upsertContentReviewLabel({
      messageId,
      session,
      sessionId: row.sessionId,
      payload: serializeContentReviewLabel(label),
    });
    res.json({ success: true, data: { label } });
  } catch (error: unknown) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError(errorMessage(error, '标注失败'), { status: 500, expose: true }));
  }
});

export default router;
