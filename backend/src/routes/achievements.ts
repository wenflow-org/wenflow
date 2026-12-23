// 成就路由
import express from 'express';
import achievementService from '../services/achievements/achievement.service';
import { authMiddleware } from '../middleware/auth.middleware';
import { requireUser } from '../middleware/require-user';
import { normalizeTimeZone } from '../services/time/day-boundary';

const router = express.Router();

// 所有成就路由都需要认证
router.use(authMiddleware);

// 获取所有成就及其解锁状态
router.get('/all', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    // 可选 tz（浏览器 IANA 时区）：成就连续天数按用户本地日切分，与学习台/账户的
    // localDateKey 同源；缺省/非法时回落应用时区 Asia/Shanghai（旧调用方不变）。
    const tz = normalizeTimeZone(req.query.tz) || undefined;

    const achievements = await achievementService.getAllAchievementsWithStatus(userId, tz);

    res.json({
      success: true,
      data: achievements
    });
  } catch (error) {
    next(error);
  }
});

export default router;
