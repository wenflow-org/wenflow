// 用户 Agent 托管配置路由
import express from 'express';
import { z } from 'zod';
import {
  listUserAgentConfigs,
  findUserAgentConfig,
  updateUserAgentConfig,
  createUserAgentConfig,
  listUserAgentCallLogs,
} from '../services/users/user-agent-config.repo';
import { randomUUID as uuidv4 } from 'crypto';
import {
  OFFICIAL_AGENT_DEFINITIONS,
  getAgentLifecycleStatus,
  isOfficialAgent
} from '../services/agent-catalog.service';
import { decryptSecret, encryptSecret } from '../utils/secret-crypto';
import { logger } from '../utils/logger';
import { requireUser } from '../middleware/require-user';
import { validateBody } from '../core/validation';

const router = express.Router();

// systemPrompt 可能内嵌凭据，落库一律加密（信封 AES-256-GCM）
const SYSTEM_PROMPT_SECRET_CONTEXT = 'main.user_agent_configs.systemPrompt';
const encryptSystemPrompt = (value?: string | null): string | null | undefined =>
  value ? encryptSecret(value, SYSTEM_PROMPT_SECRET_CONTEXT) : value;
const decryptSystemPrompt = (value?: string | null): string | null | undefined => {
  if (!value) return value;
  try {
    return decryptSecret(value, SYSTEM_PROMPT_SECRET_CONTEXT);
  } catch {
    // 存量明文兼容：非信封格式视为历史明文直接返回
    logger.warn('[user-agents] systemPrompt 非加密信封，按存量明文处理');
    return value;
  }
};

// 参数校验：model/temperature/maxTokens/systemPrompt 类型与范围（L5 修复）
const MAX_SYSTEM_PROMPT_CHARS = 8000;

/**
 * POST / 与 PUT /:name 的配置请求体：与 validateAgentConfigInput 同语义
 * （temperature 0-2、maxTokens 1-131072 整数、systemPrompt ≤8000 字符；
 * 现有代码用 Number() 转换数值，故用 coerce）。agentName 必填性/托管校验与
 * customCode/codeRepositoryId 拒绝逻辑仍是 handler 的业务判断。
 */
const agentConfigBodySchema = z.object({
  agentName: z.string().optional(),
  sourceType: z.string().optional(),
  model: z.string().nullable().optional(),
  temperature: z.coerce.number()
    .min(0, 'temperature 必须是 0-2 之间的数值')
    .max(2, 'temperature 必须是 0-2 之间的数值')
    .nullable()
    .optional(),
  maxTokens: z.coerce.number()
    .int('maxTokens 必须是 1-131072 之间的整数')
    .min(1, 'maxTokens 必须是 1-131072 之间的整数')
    .max(131072, 'maxTokens 必须是 1-131072 之间的整数')
    .nullable()
    .optional(),
  systemPrompt: z.string()
    .max(MAX_SYSTEM_PROMPT_CHARS, `systemPrompt 过长（最多 ${MAX_SYSTEM_PROMPT_CHARS} 字符）`)
    .nullable()
    .optional(),
  enabled: z.boolean().optional(),
  customCode: z.unknown().optional(),
  codeRepositoryId: z.unknown().optional()
}).passthrough();

function validateAgentConfigInput(body: any): string | null {
  if (body === null || typeof body !== 'object') {
    return '请求体格式无效';
  }
  if (body.model !== undefined && body.model !== null && typeof body.model !== 'string') {
    return 'model 必须是字符串';
  }
  if (body.temperature !== undefined && body.temperature !== null) {
    const t = Number(body.temperature);
    if (!Number.isFinite(t) || t < 0 || t > 2) {
      return 'temperature 必须是 0-2 之间的数值';
    }
  }
  if (body.maxTokens !== undefined && body.maxTokens !== null) {
    const m = Number(body.maxTokens);
    if (!Number.isInteger(m) || m < 1 || m > 131072) {
      return 'maxTokens 必须是 1-131072 之间的整数';
    }
  }
  if (body.systemPrompt !== undefined && body.systemPrompt !== null && typeof body.systemPrompt !== 'string') {
    return 'systemPrompt 必须是字符串';
  }
  if (typeof body.systemPrompt === 'string' && body.systemPrompt.length > MAX_SYSTEM_PROMPT_CHARS) {
    return `systemPrompt 过长（最多 ${MAX_SYSTEM_PROMPT_CHARS} 字符）`;
  }
  return null;
}

// 获取 Agent 列表（平台托管）
router.get('/', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const filter = req.query.filter as string; // all, system, custom

    // 获取用户的 Agent 配置
    const userAgents = await listUserAgentConfigs(userId);
    
    // 合并数据
    let agents: any[] = [];
    
    if (filter === 'custom') {
      // 托管模式下不提供用户自定义 Agent
      agents = [];
    } else if (filter === 'system') {
      // 只显示系统 Agent（带用户配置状态）
      const published = await Promise.all(
        OFFICIAL_AGENT_DEFINITIONS.map(async oa => ({
          ...oa,
          lifecycleStatus: await getAgentLifecycleStatus(oa.id)
        }))
      );

      agents = published
        .filter(oa => oa.lifecycleStatus === 'published')
        .map((oa: any) => {
        const userConfig = userAgents.find(ua => ua.agentName === oa.id);
        return {
          ...oa,
          agentName: oa.id,
          enabled: userConfig ? userConfig.enabled : true, // 默认启用
          sourceType: 'PLATFORM',
          userConfigId: userConfig?.id,
          isSystem: true,
          model: userConfig?.model || process.env.AI_MODEL || '',
          temperature: userConfig?.temperature || 0.7,
          maxTokens: userConfig?.maxTokens || 4096,
          systemPrompt: decryptSystemPrompt(userConfig?.systemPrompt) || '',
          version: userConfig?.version || '1.0.0'
        };
      });
    } else {
      // 显示所有
      const published = await Promise.all(
        OFFICIAL_AGENT_DEFINITIONS.map(async oa => ({
          ...oa,
          lifecycleStatus: await getAgentLifecycleStatus(oa.id)
        }))
      );

      const systemAgents = published
        .filter(oa => oa.lifecycleStatus === 'published')
        .map((oa: any) => {
        const userConfig = userAgents.find(ua => ua.agentName === oa.id);
        return {
          ...oa,
          agentName: oa.id,
          enabled: userConfig ? userConfig.enabled : true,
          sourceType: 'PLATFORM',
          userConfigId: userConfig?.id,
          isSystem: true,
          model: userConfig?.model || process.env.AI_MODEL || '',
          temperature: userConfig?.temperature || 0.7,
          maxTokens: userConfig?.maxTokens || 4096,
          systemPrompt: decryptSystemPrompt(userConfig?.systemPrompt) || '',
          version: userConfig?.version || '1.0.0'
        };
      });
      
      agents = [...systemAgents];
    }

    res.json({
      success: true,
      data: agents,
      total: agents.length
    });
  } catch (error) {
    next(error);
  }
});

// 获取 Agent 配置详情
router.get('/:name', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const { name } = req.params;

    if (!isOfficialAgent(name)) {
      return res.status(404).json({
        success: false,
        error: { message: '仅支持平台托管 Agent' }
      });
    }

    const agent = await findUserAgentConfig(userId, name);

    if (!agent) {
      return res.status(404).json({
        success: false,
        error: { message: 'Agent 配置不存在' }
      });
    }

    res.json({
      success: true,
      data: agent
    });
  } catch (error) {
    next(error);
  }
});

// 创建/更新平台托管 Agent 配置
router.post('/', validateBody(agentConfigBodySchema), async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const {
      agentName,
      sourceType = 'PLATFORM',
      model,
      temperature,
      maxTokens,
      systemPrompt,
      enabled
    } = req.body;

    // 验证必填字段
    if (!agentName) {
      return res.status(400).json({
        success: false,
        error: { message: '缺少必填字段：agentName' }
      });
    }

    if (!isOfficialAgent(agentName)) {
      return res.status(400).json({
        success: false,
        error: { message: '仅允许配置平台托管 Agent' }
      });
    }

    if (sourceType !== 'PLATFORM') {
      return res.status(400).json({
        success: false,
        error: { message: '当前版本不支持用户自定义 Agent 导入' }
      });
    }

    if (req.body.codeRepositoryId || req.body.customCode) {
      return res.status(400).json({
        success: false,
        error: { message: '当前版本不支持代码仓库或内联代码配置' }
      });
    }

    const validationError = validateAgentConfigInput(req.body);
    if (validationError) {
      return res.status(400).json({
        success: false,
        error: { message: validationError }
      });
    }

    const existing = await findUserAgentConfig(userId, agentName);

    let agent;
    
    if (existing) {
      // 更新现有配置
      agent = await updateUserAgentConfig({
        where: { id: existing.id },
        data: {
          sourceType: 'PLATFORM',
          codeRepositoryId: null,
          model,
          temperature,
          maxTokens,
          systemPrompt: encryptSystemPrompt(systemPrompt),
          customCode: null,
          ...(enabled !== undefined && { enabled }),
          version: incrementVersion(existing.version),
          updatedAt: new Date()
        }
      });
    } else {
      // 创建新配置
      const data: any = {
        id: uuidv4(),
        agentName,
        sourceType: 'PLATFORM',
        codeRepositoryId: null,
        model,
        temperature,
        maxTokens,
        systemPrompt: encryptSystemPrompt(systemPrompt),
        customCode: null,
        enabled: enabled !== undefined ? enabled : true,
        version: '1.0.0',
        updatedAt: new Date(),
        users: {
          connect: { id: userId }
        }
      };
      agent = await createUserAgentConfig({ data });
    }

    res.json({
      success: true,
      data: {
        ...agent,
        systemPrompt: decryptSystemPrompt(agent.systemPrompt) || ''
      }
    });
  } catch (error) {
    next(error);
  }
});

// 更新 Agent 配置
router.put('/:name', validateBody(agentConfigBodySchema), async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const { name } = req.params;
    const {
      model,
      temperature,
      maxTokens,
      systemPrompt,
      customCode,
      codeRepositoryId
    } = req.body;

    if (!isOfficialAgent(name)) {
      return res.status(400).json({
        success: false,
        error: { message: '仅允许更新平台托管 Agent 配置' }
      });
    }

    if (customCode !== undefined || codeRepositoryId !== undefined) {
      return res.status(400).json({
        success: false,
        error: { message: '当前版本不支持用户代码导入' }
      });
    }

    const validationError = validateAgentConfigInput(req.body);
    if (validationError) {
      return res.status(400).json({
        success: false,
        error: { message: validationError }
      });
    }

    const agent = await findUserAgentConfig(userId, name);

    if (!agent) {
      return res.status(404).json({
        success: false,
        error: { message: 'Agent 配置不存在' }
      });
    }

    const updated = await updateUserAgentConfig({
      where: { id: agent.id },
      data: {
        ...(model !== undefined && { model }),
        ...(temperature !== undefined && { temperature }),
        ...(maxTokens !== undefined && { maxTokens }),
        ...(systemPrompt !== undefined && { systemPrompt: encryptSystemPrompt(systemPrompt) }),
        version: incrementVersion(agent.version),
        updatedAt: new Date()
      }
    });

    res.json({
      success: true,
      data: {
        ...updated,
        systemPrompt: decryptSystemPrompt(updated.systemPrompt) || ''
      }
    });
  } catch (error) {
    next(error);
  }
});

// 删除 Agent 配置
router.delete('/:name', async (req, res, next) => {
  try {
    return res.status(403).json({
      success: false,
      error: { message: '托管 Agent 不支持删除，请使用启用/禁用控制' }
    });
  } catch (error) {
    next(error);
  }
});

// 启用 Agent
router.post('/:name/enable', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const { name } = req.params;

    if (!isOfficialAgent(name)) {
      return res.status(400).json({
        success: false,
        error: { message: '仅支持平台托管 Agent' }
      });
    }

    const agent = await findUserAgentConfig(userId, name);

    if (!agent) {
      return res.status(404).json({
        success: false,
        error: { message: 'Agent 配置不存在' }
      });
    }

    await updateUserAgentConfig({
      where: { id: agent.id },
      data: { enabled: true, updatedAt: new Date() }
    });

    res.json({
      success: true,
      message: 'Agent 已启用'
    });
  } catch (error) {
    next(error);
  }
});

// 禁用 Agent
router.post('/:name/disable', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const { name } = req.params;

    if (!isOfficialAgent(name)) {
      return res.status(400).json({
        success: false,
        error: { message: '仅支持平台托管 Agent' }
      });
    }

    const agent = await findUserAgentConfig(userId, name);

    if (!agent) {
      return res.status(404).json({
        success: false,
        error: { message: 'Agent 配置不存在' }
      });
    }

    await updateUserAgentConfig({
      where: { id: agent.id },
      data: { enabled: false, updatedAt: new Date() }
    });

    res.json({
      success: true,
      message: 'Agent 已禁用'
    });
  } catch (error) {
    next(error);
  }
});

// 测试 Agent
router.post('/:name/test', async (req, res, next) => {
  try {
    res.status(403).json({
      success: false,
      error: { message: '托管 Agent 的调试入口在管理端实验室，请联系管理员处理' }
    });
  } catch (error) {
    next(error);
  }
});

// 获取 Agent 调用日志
router.get('/:name/logs', async (req, res, next) => {
  try {
    const userId = requireUser(req).userId;
    const { name } = req.params;
    // limit 钳制：防止 limit 无上限导致全表扫描（1-100）
    const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 50, 1), 100);

    if (!isOfficialAgent(name)) {
      return res.status(400).json({
        success: false,
        error: { message: '仅支持平台托管 Agent' }
      });
    }

    const logs = await listUserAgentCallLogs(userId, name, limit);

    res.json({
      success: true,
      data: logs,
      total: logs.length
    });
  } catch (error) {
    next(error);
  }
});

// 辅助函数：版本号递增
function incrementVersion(version: string): string {
  const parts = version.split('.').map(Number);
  parts[2] = (parts[2] || 0) + 1;
  return parts.join('.');
}

export default router;
