import { Router } from 'express';
import { getModelRegistryOverview } from '../../services/agents/model-registry.service';
import { runModelRegistryPreflight } from '../../services/agents/model-preflight.service';
import { AppError, isAppError } from '../../core/app-error';

const router = Router();

/**
 * GET /api/admin/model-registry — 模型配置总览（**只读**）
 *
 * 设计：doc/architecture/MODEL_GATEWAY_DESIGN.md §4.1/§4.2/§4.5（P2⑤ 方案 B：读模型统一，不做写入口）。
 * 汇总「代码能力注册表 + platform_api_configs 别名覆盖」的生效状态：
 * - models：每个模型的能力（思考/推理档）与限额（输出上限、缺省、推理预留、并发）
 * - aliases：别名成员、DB 覆盖声明、默认选中项、requireThinking 下的选中项与降级标记
 * - defaults：平台 defaultModel 的解析结果与来源（别名/具体）
 * - warnings：配置漂移（未注册模型、别名为空、未被引用、废弃 model 副本）
 *
 * 模型能力的唯一写源仍是 `config/models.config.ts`；本接口不提供写操作。
 */
router.get('/', async (_req, res, next) => {
  try {
    const data = await getModelRegistryOverview();
    res.json({ success: true, data });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError(error instanceof Error ? error.message : String(error), { status: 500, expose: true }));
  }
});

/**
 * POST /api/admin/models/registry/preflight — 全量 Skill 路由预检（只读探测，0 重试）
 */
router.post('/preflight', async (_req, res, next) => {
  try {
    const data = await runModelRegistryPreflight();
    res.json({ success: true, data });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError(error instanceof Error ? error.message : String(error), { status: 500, expose: true }));
  }
});

export default router;
