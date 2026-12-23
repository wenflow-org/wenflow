/**
 * 模型供应商编辑接口（`/api/admin/model-providers`）：错误映射、平台通道特例、
 * 两个「真实调用」端点的护栏（无模型/无密钥时不发请求）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mockSecretRows = new Map<string, { providerId: string; apiKey: string; apiKeyEnv: string | null }>();
const mockSetAuditAction = jest.fn();
const mockSafeHttpRequest = jest.fn();
const mockTestConnection = jest.fn();
const mockGetConfig = jest.fn();
/** #177 删除门禁读到的启用 skill 绑定（默认空，按需在用例里覆写）。 */
const mockSkillBindings: Array<{ skillId: string; model: string | null; endpoint: string | null }> = [];

jest.mock('../../../config/system-database', () => ({
  __esModule: true,
  default: {
    provider_secrets: {
      findUnique: async ({ where }: { where: { providerId: string } }) => mockSecretRows.get(where.providerId) ?? null,
      findMany: async () => [...mockSecretRows.values()],
      upsert: async ({ where, create, update }: { where: { providerId: string }; create: { apiKey?: string | null }; update: { apiKey?: string | null } }) => {
        mockSecretRows.set(where.providerId, { providerId: where.providerId, apiKey: update.apiKey ?? create.apiKey, apiKeyEnv: null });
      },
      deleteMany: async ({ where }: { where: { providerId: string } }) => {
        mockSecretRows.delete(where.providerId);
      }
    },
    // #177 删除门禁会读启用中的 skill 绑定；默认无绑定，按需在用例里覆写。
    skill_model_configs: {
      findMany: async () => mockSkillBindings
    }
  }
}));

jest.mock('../../../utils/secret-crypto', () => ({
  __esModule: true,
  encryptSecret: (value: string) => `wfsec:v1:test:${Buffer.from(value, 'utf-8').toString('base64')}`,
  decryptSecret: (value: string) =>
    value.startsWith('wfsec:v1:test:') ? Buffer.from(value.slice('wfsec:v1:test:'.length), 'base64').toString('utf-8') : null
}));

jest.mock('../../../middleware/audit-context', () => ({
  __esModule: true,
  setAuditAction: (...args: unknown[]) => mockSetAuditAction(...args),
  setAuditBefore: jest.fn(),
  setAuditAfter: jest.fn()
}));

jest.mock('../../../utils/safe-http', () => ({
  __esModule: true,
  safeHttpRequest: (...args: unknown[]) => mockSafeHttpRequest(...args)
}));

jest.mock('../../../services/platform/api-config.service', () => ({
  __esModule: true,
  default: {
    testConnection: (...args: unknown[]) => mockTestConnection(...args),
    getConfig: () => mockGetConfig()
  }
}));

import router from '../model-providers';
import { invalidateProviderSecretCache } from '../../../services/security/provider-secrets.service';
import { reloadLlmProvidersIfChanged } from '../../../config/models.config';
import { toErrorPayload } from '../../../core/app-error';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'model-providers-route-test-'));
const tempConfig = path.join(tmpDir, 'llm-providers.json');

const FIXTURE = {
  providers: {
    platform: { name: '平台', recommended: true, models: { 'm-chat': { label: 'M Chat', tier: 'chat' } } },
    custom: {
      name: '自建通道',
      baseUrl: 'https://api.example.com/v1',
      apiKeyEnv: 'CUSTOM_KEY',
      models: { 'cm-1': { label: 'CM 1', tier: 'chat' } }
    }
  },
  defaults: { chat: 'm-chat', reasoning: 'm-chat' }
};

interface MockResponse {
  status: jest.Mock;
  json: jest.Mock;
  locals: Record<string, unknown>;
}

function createRes(): MockResponse {
  const res: MockResponse = { status: jest.fn(), json: jest.fn(), locals: {} };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res;
}

type RouteLayer = {
  route?: {
    path?: string;
    methods?: Record<string, boolean | undefined>;
    stack: Array<{ handle: (...args: unknown[]) => unknown }>;
  };
};

function handlerFor(method: 'get' | 'post' | 'patch' | 'delete', routePath: string) {
  const routeStack = (router as unknown as { stack: RouteLayer[] }).stack;
  const layer = routeStack.find(
    (l: RouteLayer) => l.route && l.route.path === routePath && l.route.methods?.[method]
  );
  if (!layer?.route) throw new Error(`没有找到路由 ${method.toUpperCase()} ${routePath}`);
  const stack = layer.route.stack;
  interface TestRes {
    status: (code: number) => TestRes;
    json: (payload: unknown) => TestRes;
  }
  const handler = stack[stack.length - 1].handle as (
    req: unknown,
    res: TestRes,
    next: (error?: unknown) => void
  ) => Promise<void>;
  return (req: unknown, res: unknown) => {
    const testRes = res as TestRes;
    const next = (error?: unknown) => {
      if (error !== undefined) {
        const payload = toErrorPayload(error, false);
        testRes.status(payload.status).json(payload.body);
      }
    };
    return handler(req, testRes, next);
  };
}

beforeAll(() => {
  process.env.LLM_PROVIDERS_CONFIG = tempConfig;
});

beforeEach(() => {
  // 注册表路径是**进程级**环境变量（同一 worker 里别的测试文件也会改它），每个用例都重新钉住
  process.env.LLM_PROVIDERS_CONFIG = tempConfig;
  fs.writeFileSync(tempConfig, `${JSON.stringify(FIXTURE, null, 2)}\n`, 'utf-8');
  mockSecretRows.clear();
  mockSkillBindings.length = 0;
  mockSetAuditAction.mockClear();
  mockSafeHttpRequest.mockReset();
  mockTestConnection.mockReset();
  mockGetConfig.mockReset();
  invalidateProviderSecretCache();
  mockGetConfig.mockResolvedValue({ apiUrl: 'https://platform.example.com/v1', apiKey: 'platform-key', defaultTemperature: 0.7, defaultMaxTokens: 256 });
  reloadLlmProvidersIfChanged(true);
});

afterAll(() => {
  delete process.env.LLM_PROVIDERS_CONFIG;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('GET /api/admin/model-providers', () => {
  it('回吐视图与文件状态', async () => {
    const res = createRes();
    await handlerFor('get', '/')({ params: {}, body: {} }, res);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: true, data: expect.objectContaining({ registry: expect.objectContaining({ path: tempConfig }) }) })
    );
  });
});

describe('PATCH /:id（平台通道特例）', () => {
  it('平台通道：地址与密钥字段被剥掉，只接受展示名/说明/启用位', async () => {
    const res = createRes();
    await handlerFor('patch', '/:id')(
      { params: { id: 'platform' }, body: { name: '平台（改）', baseUrl: 'https://evil.example.com/v1', apiKeyEnv: 'MY_KEY', apiKey: 'sk-should-be-ignored' } },
      res
    );
    const file = JSON.parse(fs.readFileSync(tempConfig, 'utf-8'));
    expect(file.providers.platform.name).toBe('平台（改）');
    expect(file.providers.platform.baseUrl).toBeUndefined();
    expect(file.providers.platform.apiKeyEnv).toBeUndefined();
    expect(mockSecretRows.size).toBe(0);
    expect(mockSetAuditAction).toHaveBeenCalledWith(res, 'model-provider-update', { targetType: 'model-provider', targetId: 'platform' });
  });
});

describe('错误映射', () => {
  it('自建供应商被清空地址 → 400 + code=invalid', async () => {
    const res = createRes();
    await handlerFor('patch', '/:id')({ params: { id: 'custom' }, body: { baseUrl: '' } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      success: false,
      error: expect.objectContaining({ code: 'invalid', message: expect.stringContaining('服务地址不能清空') })
    }));
  });

  it('未知供应商 → 404 + code=not-found', async () => {
    const res = createRes();
    await handlerFor('delete', '/:id')({ params: { id: 'ghost' }, body: {} }, res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      error: expect.objectContaining({ code: 'not-found' })
    }));
  });

  it('写成功时把告警一起回吐（前端要展示）', async () => {
    // 删掉别名引用的模型 → 保存成功但带告警
    const file = JSON.parse(fs.readFileSync(tempConfig, 'utf-8'));
    file.aliases = { chat: ['cm-1'] };
    fs.writeFileSync(tempConfig, `${JSON.stringify(file, null, 2)}\n`, 'utf-8');
    reloadLlmProvidersIfChanged(true);
    const res = createRes();
    await handlerFor('delete', '/:id/models/:modelId')({ params: { id: 'custom', modelId: 'cm-1' }, body: {} }, res);
    const payload = res.json.mock.calls[0][0];
    expect(payload.success).toBe(true);
    expect(payload.warnings.join(' ')).toContain('别名「chat」');
  });

  /* 2026-11-05 产品决定下线 #177 目录外默认门禁，见 CHANGELOG：
     DB 平台默认引用不再阻止删除模型（文件 root.defaults 的校验仍在 service 里）。 */
  it('#177 已下线：删除被平台 DB 默认引用的模型 → 不再拦截', async () => {
    mockGetConfig.mockResolvedValue({
      apiUrl: 'https://platform.example.com/v1',
      apiKey: 'platform-key',
      defaultModel: 'cm-1',
      defaultReasoningModel: 'cm-1',
      defaultEvaluationModel: 'cm-1',
      chatModels: [],
      reasoningModels: [],
      lightModels: []
    });
    const res = createRes();
    await handlerFor('delete', '/:id/models/:modelId')({ params: { id: 'custom', modelId: 'cm-1' }, body: {} }, res);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
    // 模型已从文件里删掉
    const file = JSON.parse(fs.readFileSync(tempConfig, 'utf-8'));
    expect(file.providers.custom.models['cm-1']).toBeUndefined();
  });

  /* 2026-11-05 产品决定下线 #177 运行期引用门禁，见 CHANGELOG：skill 绑定不再阻止删除模型。 */
  it('#177 已下线：删除被走平台通道的 skill 显式绑定的模型 → 不再拦截', async () => {
    mockSkillBindings.push({ skillId: 'goal-conversation', model: 'cm-1', endpoint: null });
    const res = createRes();
    await handlerFor('delete', '/:id/models/:modelId')({ params: { id: 'custom', modelId: 'cm-1' }, body: {} }, res);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
    const file = JSON.parse(fs.readFileSync(tempConfig, 'utf-8'));
    expect(file.providers.custom.models['cm-1']).toBeUndefined();
  });

  it('自带独立 endpoint 的 skill 绑定不阻止删除（模型由其实例通道提供）', async () => {
    mockSkillBindings.push({ skillId: 'goal-conversation', model: 'cm-1', endpoint: 'http://127.0.0.1:30001/v1' });
    const res = createRes();
    await handlerFor('delete', '/:id/models/:modelId')({ params: { id: 'custom', modelId: 'cm-1' }, body: {} }, res);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
  });

  /* 2026-11-05 产品决定下线 #177 供应商级门禁，见 CHANGELOG：
     删整条通道不再因平台 DB 默认引用而被拦。 */
  it('#177 已下线：删除被平台默认引用的供应商 → 不再拦截', async () => {
    mockGetConfig.mockResolvedValue({
      apiUrl: 'https://platform.example.com/v1',
      apiKey: 'platform-key',
      defaultModel: 'cm-1',
      defaultReasoningModel: 'm-chat',
      defaultEvaluationModel: 'm-chat',
      chatModels: [],
      reasoningModels: [],
      lightModels: []
    });
    const res = createRes();
    await handlerFor('delete', '/:id')({ params: { id: 'custom' }, body: {} }, res);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
    const file = JSON.parse(fs.readFileSync(tempConfig, 'utf-8'));
    expect(file.providers.custom).toBeUndefined();
  });

  /* 2026-11-05 产品决定下线 #177 供应商级门禁，见 CHANGELOG：skill 绑定不再阻止停用通道。 */
  it('#177 已下线：停用被走平台通道 skill 绑定的供应商 → 不再拦截', async () => {
    mockSkillBindings.push({ skillId: 'goal-conversation', model: 'cm-1', endpoint: null });
    const res = createRes();
    await handlerFor('patch', '/:id')({ params: { id: 'custom' }, body: { enabled: false } }, res);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
    const file = JSON.parse(fs.readFileSync(tempConfig, 'utf-8'));
    expect(file.providers.custom.enabled).toBe(false);
  });

  it('未被运行期引用的供应商停用照常放行', async () => {
    const res = createRes();
    await handlerFor('patch', '/:id')({ params: { id: 'custom' }, body: { enabled: false } }, res);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
  });

  it('重命名（不改启用位）不触发供应商级门禁', async () => {
    mockGetConfig.mockResolvedValue({
      apiUrl: 'https://platform.example.com/v1',
      apiKey: 'platform-key',
      defaultModel: 'cm-1',
      defaultReasoningModel: 'm-chat',
      defaultEvaluationModel: 'm-chat',
      chatModels: [],
      reasoningModels: [],
      lightModels: []
    });
    const res = createRes();
    await handlerFor('patch', '/:id')({ params: { id: 'custom' }, body: { name: '自建通道 2' } }, res);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
  });
});

describe('真实调用端点', () => {
  it('供应商没有模型时拒绝测试（不发请求）', async () => {
    const file = JSON.parse(fs.readFileSync(tempConfig, 'utf-8'));
    file.providers.custom.models = {};
    fs.writeFileSync(tempConfig, `${JSON.stringify(file, null, 2)}\n`, 'utf-8');
    reloadLlmProvidersIfChanged(true);
    const res = createRes();
    await handlerFor('post', '/:id/test')({ params: { id: 'custom' }, body: {} }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      error: expect.objectContaining({ message: expect.stringContaining('先添加一个') })
    }));
    expect(mockSafeHttpRequest).not.toHaveBeenCalled();
  });

  it('没有密钥时拒绝测试与拉取（不发请求）', async () => {
    const testRes = createRes();
    await handlerFor('post', '/:id/test')({ params: { id: 'custom' }, body: {} }, testRes);
    expect(testRes.status).toHaveBeenCalledWith(400);
    expect(testRes.json).toHaveBeenCalledWith(expect.objectContaining({
      error: expect.objectContaining({ message: expect.stringContaining('密钥') })
    }));

    const pullRes = createRes();
    await handlerFor('post', '/:id/models/pull')({ params: { id: 'custom' }, body: {} }, pullRes);
    expect(pullRes.status).toHaveBeenCalledWith(400);
    expect(mockTestConnection).not.toHaveBeenCalled();
    expect(mockSafeHttpRequest).not.toHaveBeenCalled();
  });

  it('有密钥时用它自己的地址发一次真实调用，回显耗时与原文', async () => {
    mockSecretRows.set('custom', { providerId: 'custom', apiKey: 'wfsec:v1:test:c2stZ2F0ZXdheS1rZXk=', apiKeyEnv: 'CUSTOM_KEY' });
    invalidateProviderSecretCache();
    mockSafeHttpRequest.mockResolvedValue({ status: 200, statusText: 'OK', data: { model: 'cm-1', choices: [{ message: { content: '可以' } }], usage: { total_tokens: 5 } } });
    const res = createRes();
    await handlerFor('post', '/:id/test')({ params: { id: 'custom' }, body: {} }, res);
    const [endpoint, options] = mockSafeHttpRequest.mock.calls[0];
    expect(endpoint).toBe('https://api.example.com/v1/chat/completions');
    expect(options.headers.Authorization).toBe('Bearer sk-gateway-key');
    expect(options.body.model).toBe('cm-1');
    /* 2026-12-13：64 会让思考型模型把预算全花在 reasoning 上、正文为空，
       测试却回「通过」；预算固定 512。 */
    expect(options.body.max_tokens).toBe(512);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: true, data: expect.objectContaining({ content: '可以', model: 'cm-1' }) })
    );
  });

  it('上游报错时回显原文（不是「测试失败」四个字）', async () => {
    mockSecretRows.set('custom', { providerId: 'custom', apiKey: 'wfsec:v1:test:c2stZ2F0ZXdheS1rZXk=', apiKeyEnv: 'CUSTOM_KEY' });
    invalidateProviderSecretCache();
    mockSafeHttpRequest.mockResolvedValue({ status: 401, statusText: 'Unauthorized', data: { error: { message: 'invalid api key: xxx' } } });
    const res = createRes();
    await handlerFor('post', '/:id/test')({ params: { id: 'custom' }, body: {} }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      error: expect.objectContaining({ message: 'invalid api key: xxx' })
    }));
  });

  it('拉取模型列表：走既有 testConnection，并回吐已登记项', async () => {
    mockSecretRows.set('custom', { providerId: 'custom', apiKey: 'wfsec:v1:test:c2stZ2F0ZXdheS1rZXk=', apiKeyEnv: 'CUSTOM_KEY' });
    invalidateProviderSecretCache();
    mockTestConnection.mockResolvedValue({ success: true, models: ['cm-1', 'cm-2'], modelsCount: 2 });
    const res = createRes();
    await handlerFor('post', '/:id/models/pull')({ params: { id: 'custom' }, body: {} }, res);
    expect(mockTestConnection).toHaveBeenCalledWith('https://api.example.com/v1', 'sk-gateway-key');
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        models: ['cm-1', 'cm-2'],
        registered: ['cm-1'],
        // 2026-11-11：清单随附软分类，前端「推荐对话」视图不再自建模型字典
        modelOptions: [
          { id: 'cm-1', inferredType: 'llm' },
          { id: 'cm-2', inferredType: 'llm' },
        ],
      }),
    }));
  });
});
