/**
 * 模型供应商注册表写服务（管理台 BYOK 编辑器后端）：
 * 写前三道闸（结构校验 / defaults 自洽 / 备份）、原子写与热重载、$header 保真、
 * 只读降级、密钥不落文件、以及各增删改的拒绝面（重复 id、默认模型引用、改名等）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mockSecretRows = new Map<string, { providerId: string; apiKey: string; apiKeyEnv: string | null }>();
/** #177 运行期引用门禁读到的平台默认与启用 skill 绑定（默认无，按需覆写） */
const mockGetConfig = jest.fn();
const mockInvalidateCache = jest.fn();
const mockSkillBindings: Array<{ skillId: string; model: string | null; endpoint: string | null }> = [];

jest.mock('../../../gateway/api-gateway', () => ({
  getAPIGateway: () => ({ invalidateCache: mockInvalidateCache })
}));

jest.mock('../../../config/system-database', () => ({
  __esModule: true,
  default: {
    provider_secrets: {
      findUnique: async ({ where }: { where: { providerId: string } }) => mockSecretRows.get(where.providerId) ?? null,
      findMany: async () => [...mockSecretRows.values()],
      upsert: async ({ where, create, update }: { where: { providerId: string }; create: { apiKey?: string | null; apiKeyEnv?: string | null }; update: { apiKey?: string | null; apiKeyEnv?: string | null } }) => {
        const prev = mockSecretRows.get(where.providerId);
        mockSecretRows.set(where.providerId, {
          providerId: where.providerId,
          apiKey: (update.apiKey ?? create.apiKey) as string,
          apiKeyEnv: update.apiKeyEnv ?? create.apiKeyEnv ?? prev?.apiKeyEnv ?? null
        });
      },
      deleteMany: async ({ where }: { where: { providerId: string } }) => {
        mockSecretRows.delete(where.providerId);
      }
    },
    // #177：门禁读平台默认（经 apiConfigService，已 mock）+ 启用 skill 绑定 + 写后归一化读平台行
    skill_model_configs: { findMany: async () => mockSkillBindings },
    platform_api_configs: { findUnique: async () => null, update: async () => undefined }
  }
}));

jest.mock('../../platform/api-config.service', () => ({
  __esModule: true,
  default: { getConfig: (...args: unknown[]) => mockGetConfig(...args) }
}));

jest.mock('../../../utils/secret-crypto', () => ({
  __esModule: true,
  encryptSecret: (value: string) => `wfsec:v1:test:${Buffer.from(value, 'utf-8').toString('base64')}`,
  decryptSecret: (value: string) =>
    value.startsWith('wfsec:v1:test:') ? Buffer.from(value.slice('wfsec:v1:test:'.length), 'base64').toString('utf-8') : null
}));

import {
  PLATFORM_PROVIDER_ID,
  RegistryEditError,
  addModel,
  addModels,
  buildProvidersView,
  clearProviderKey,
  createProvider,
  deleteModel,
  deleteProvider,
  updateModel,
  updateProvider
} from '../model-providers.service';
import * as modelsConfig from '../../../config/models.config';
import { invalidateProviderSecretCache, resolveProviderApiKey, setProviderSecret } from '../../security/provider-secrets.service';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'model-providers-test-'));
const tempConfig = path.join(tmpDir, 'llm-providers.json');

const HEADER = '供应商注册表（测试夹具）';

const FIXTURE = {
  $header: HEADER,
  $rules: ['规则一'],
  providers: {
    platform: {
      name: '平台',
      recommended: true,
      models: {
        'm-chat': { label: 'M Chat', tier: 'chat' },
        'm-extra': { label: 'M Extra', tier: 'chat' },
        'm-reason': { label: 'M Reason', tier: 'reasoning', supportsThinking: true }
      }
    },
    custom: {
      name: '自建通道',
      enabled: true,
      baseUrl: 'https://api.example.com/v1',
      apiKeyEnv: 'CUSTOM_KEY',
      models: {}
    }
  },
  aliases: { chat: ['m-chat', 'm-extra'] },
  defaults: { chat: 'm-chat', reasoning: 'm-reason' }
};

function writeFixture(): void {
  fs.writeFileSync(tempConfig, `${JSON.stringify(FIXTURE, null, 2)}\n`, 'utf-8');
}

/**
 * 写服务的规范输出（与 collapseShortArrays + 换行沿袭同规则）。
 * 单测里直接复刻一遍，是为了把「编辑一轮后文件逐字节不变」钉成回归断言——
 * 那是 git diff 卫生与运维改文件时的可预期性（格式被悄悄重排会淹没真实改动）。
 */
function canonical(value: unknown, eol: '\n' | '\r\n'): string {
  const collapsed = JSON.stringify(value, null, 2).replace(/\[[^[\]{}]*\]/g, (match) => {
    const flat = match.replace(/\s*\n\s*/g, ' ').replace(/\s{2,}/g, ' ').replace(/\[ /, '[').replace(/ \]/, ']');
    return flat.length <= 120 ? flat : match;
  });
  const text = `${collapsed}\n`;
  return eol === '\r\n' ? text.replace(/\n/g, '\r\n') : text;
}

interface RegistryModelEntry {
  label?: string;
  tier?: string;
  vision?: boolean;
  defaultMaxTokens?: number;
  maxOutputTokens?: number;
  reasoningEfforts?: unknown;
  [key: string]: unknown;
}

interface RegistryProviderEntry {
  name?: string;
  enabled?: boolean;
  baseUrl?: string;
  apiKeyEnv?: string;
  models: Record<string, RegistryModelEntry>;
  [key: string]: unknown;
}

interface RegistryFile {
  $header?: string;
  $rules?: string[];
  providers: Record<string, RegistryProviderEntry>;
  aliases?: Record<string, string[]>;
  defaults?: Record<string, string>;
  [key: string]: unknown;
}

function readFile(): RegistryFile {
  return JSON.parse(fs.readFileSync(tempConfig, 'utf-8')) as RegistryFile;
}

function providerIds(): string[] {
  return Object.keys(readFile().providers);
}

async function expectEditError(run: () => Promise<unknown>, status: number, fragment: string): Promise<RegistryEditError> {
  try {
    await run();
  } catch (e) {
    expect(e).toBeInstanceOf(RegistryEditError);
    const error = e as RegistryEditError;
    expect(error.status).toBe(status);
    expect(error.message).toContain(fragment);
    return error;
  }
  throw new Error(`期望抛 RegistryEditError（${fragment}），但调用成功了`);
}

beforeAll(() => {
  process.env.LLM_PROVIDERS_CONFIG = tempConfig;
});

beforeEach(() => {
  writeFixture();
  mockSecretRows.clear();
  mockSkillBindings.length = 0;
  // #177 门禁默认：平台三档默认未配、无 skill 绑定 → 增删改一律放行（与既有用例语义一致）
  mockGetConfig.mockReset();
  mockGetConfig.mockResolvedValue({
    defaultModel: '',
    defaultReasoningModel: '',
    defaultEvaluationModel: '',
    chatModels: [],
    reasoningModels: [],
    lightModels: []
  });
  invalidateProviderSecretCache();
  delete process.env.CUSTOM_KEY;
  // 让模块内的注册表状态对准夹具（每次编辑后都会强制重载，这里只是起点）
  modelsConfig.reloadLlmProvidersIfChanged(true);
});

afterAll(() => {
  delete process.env.LLM_PROVIDERS_CONFIG;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('buildProvidersView', () => {
  it('回吐注册表原始条目 + 密钥摘要 + 文件可写状态', async () => {
    mockSecretRows.set('custom', { providerId: 'custom', apiKey: 'wfsec:v1:test:YWJjZGVmZ2hpams=', apiKeyEnv: 'CUSTOM_KEY' });
    invalidateProviderSecretCache();
    const view = await buildProvidersView();
    const custom = view.providers.find((p) => p.id === 'custom')!;
    expect(custom.status).toBe('ready');
    expect(custom.keySource).toBe('db');
    // 只回吐尾 4 位（sk-abcdefghijk 的尾巴）
    expect(custom.keyHint).toBe('····hijk');
    expect(view.providers.find((p) => p.id === PLATFORM_PROVIDER_ID)!.status).toBe('inherit');
    expect(view.registry.path).toBe(tempConfig);
    expect(view.registry.readOnly).toBe(false);
  });
});

describe('供应商', () => {
  it('新建供应商：写入文件 + 生成备份 + 默认 apiKeyEnv', async () => {
    const result = await createProvider({ id: 'acme-gw', name: 'Acme 网关', baseUrl: 'https://gw.acme.com/v1/', apiKey: 'sk-acme-123456' });
    expect(result.id).toBe('acme-gw');
    const entry = readFile().providers['acme-gw'];
    expect(entry).toMatchObject({ name: 'Acme 网关', enabled: true, baseUrl: 'https://gw.acme.com/v1', apiKeyEnv: 'PROVIDER_ACME_GW_API_KEY', models: {} });
    // 密钥只进 DB（密文），一个字都不落文件
    expect(mockSecretRows.get('acme-gw')!.apiKey).toBe('wfsec:v1:test:c2stYWNtZS0xMjM0NTY=');
    expect(fs.readFileSync(tempConfig, 'utf-8')).not.toContain('sk-acme-123456');
    const backups = fs.readdirSync(path.join(tmpDir, 'backups'));
    expect(backups).toHaveLength(1);
    // $header / $rules 原样保留
    expect(readFile().$header).toBe(HEADER);
    expect(readFile().$rules).toEqual(['规则一']);
  });

  it('保存成功后显式失效网关路由缓存（避免旧端点/旧密钥命中 60s TTL）', async () => {
    mockInvalidateCache.mockClear();
    await updateProvider(PLATFORM_PROVIDER_ID, { name: '平台（改名）' });
    expect(mockInvalidateCache).toHaveBeenCalledTimes(1);
  });

  it('新建供应商的拒绝面：id 非法 / 保留 id / 重复 / 缺地址', async () => {
    await expectEditError(() => createProvider({ id: 'Bad Id', baseUrl: 'https://a.com/v1' }), 400, '只能用小写字母');
    await expectEditError(() => createProvider({ id: PLATFORM_PROVIDER_ID, baseUrl: 'https://a.com/v1' }), 400, '保留 ID');
    await expectEditError(() => createProvider({ id: 'custom', baseUrl: 'https://a.com/v1' }), 409, '已存在');
    await expectEditError(() => createProvider({ id: 'nourl' }), 400, '必须填服务地址');
    await expectEditError(() => createProvider({ id: 'nourl', baseUrl: 'ftp://a.com' }), 400, 'http:// 或 https://');
  });

  it('停用平台通道而没别的启用供应商供模型：被挡（不然全平台无路可走）', async () => {
    await expectEditError(() => updateProvider(PLATFORM_PROVIDER_ID, { enabled: false }), 400, '没有任何 enabled 的 provider 提供模型');
    expect(readFile().providers.platform.enabled).toBeUndefined();
  });

  it('更新供应商：改名/说明/地址与密钥环境变量', async () => {
    await updateProvider('custom', { name: '自建通道 A', description: '团队自建', baseUrl: 'https://new.example.com/v1', apiKey: 'sk-new-key-999999' });
    const entry = readFile().providers.custom;
    expect(entry).toMatchObject({ name: '自建通道 A', description: '团队自建', baseUrl: 'https://new.example.com/v1', apiKeyEnv: 'CUSTOM_KEY' });
    expect(mockSecretRows.get('custom')!.apiKeyEnv).toBe('CUSTOM_KEY');
  });

  it('平台通道：拒绝清空地址（要停用请用启用开关）', async () => {
    // 平台通道没有 baseUrl，走的是 api-config；这里用自定义供应商验证「清空地址」这一条
    await expectEditError(() => updateProvider('custom', { baseUrl: '' }), 400, '服务地址不能清空');
  });

  it('删除：平台通道被拒；自建供应商连密钥一起清', async () => {
    await addModel('custom', { id: 'cm-1', tier: 'chat' });
    await addModel(PLATFORM_PROVIDER_ID, { id: 'm-chat-2', tier: 'chat' });
    mockSecretRows.set('custom', { providerId: 'custom', apiKey: 'wfsec:v1:test:eA==', apiKeyEnv: 'CUSTOM_KEY' });
    await expectEditError(() => deleteProvider(PLATFORM_PROVIDER_ID), 400, '不能删除');
    const result = await deleteProvider('custom');
    expect(providerIds()).toEqual([PLATFORM_PROVIDER_ID]);
    expect(mockSecretRows.has('custom')).toBe(false);
    // 降级下线（2026-11-04）后没有「备用链里还留着已删模型」这条告警了
    expect(result.warnings.join(' ')).not.toContain('备用链');
  });

  it('移除密钥：DB 行删掉，文件里的环境变量名保留', async () => {
    mockSecretRows.set('custom', { providerId: 'custom', apiKey: 'wfsec:v1:test:eA==', apiKeyEnv: 'CUSTOM_KEY' });
    await clearProviderKey('custom');
    expect(mockSecretRows.has('custom')).toBe(false);
    expect(readFile().providers.custom.apiKeyEnv).toBe('CUSTOM_KEY');
  });
});

describe('模型', () => {
  it('新增模型：写入规范字段顺序（不再有备用链字段）', async () => {
    const result = await addModel(PLATFORM_PROVIDER_ID, {
      id: 'm-new',
      label: 'M New',
      tier: 'reasoning',
      supportsThinking: true,
      reasoningEfforts: ['low', 'high', 'max'],
      maxOutputTokens: 131072,
      // 2026-11-04 用户「去掉降级这个功能，不要」：字段已从入参类型里下线，
      // 老客户端再传也只当没看见（下面断言它不落盘）
      ...({ fallbacks: ['m-chat'] } as Record<string, unknown>)
    });
    const entry = readFile().providers.platform.models['m-new'];
    expect(Object.keys(entry)).toEqual([
      'label', 'tier', 'supportsThinking', 'reasoningEfforts', 'maxOutputTokens'
    ]);
    expect(entry.reasoningEfforts).toEqual(['low', 'high', 'max']);
    expect(entry).not.toHaveProperty('fallbacks');
    expect(result.warnings.join(' ')).not.toContain('备用');
  });

  it('推理强度挡位：逐模型声明、去重保序、自定义词放行、老布尔键折成三档且不再写回', async () => {
    await addModel('custom', { id: 'cm-eff', tier: 'chat', supportsThinking: true, reasoningEfforts: ['high', 'low', 'high'] });
    const entry = readFile().providers.custom.models['cm-eff'];
    // 去重 + 保上传顺序（上屏顺序就是操作者填的顺序）
    expect(entry.reasoningEfforts).toEqual(['high', 'low']);

    // 空数组 = 关掉这个能力：键整个删掉，不落一个空壳
    await updateModel('custom', 'cm-eff', { reasoningEfforts: [] });
    expect(readFile().providers.custom.models['cm-eff'].reasoningEfforts).toBeUndefined();

    /* 平台词表之外的词**放行**（2026-11-05 用户「写死了五档，但是后面的请求能对上吗，
       应该放开允许填写挡位」）：数组里的每个词就是请求体里的取值，上游认什么只有运营知道。 */
    await updateModel('custom', 'cm-eff', { reasoningEfforts: ['xhigh', 'dynamic'] });
    expect(readFile().providers.custom.models['cm-eff'].reasoningEfforts).toEqual(['xhigh', 'dynamic']);

    // 只拦形态必然发不出去的值：带空格 / 空串（空串按未填处理，跳过）
    await expectEditError(
      () => updateModel('custom', 'cm-eff', { reasoningEfforts: ['very high'] }),
      400,
      '只能是不带空格的短词'
    );
    await updateModel('custom', 'cm-eff', { reasoningEfforts: ['high', ''] });
    expect(readFile().providers.custom.models['cm-eff'].reasoningEfforts).toEqual(['high']);

    // 老调用方仍传布尔：折算成历史三档；写回只产出数组，布尔键不会被留在文件里
    await updateModel('custom', 'cm-eff', { supportsReasoningEffort: true });
    const legacy = readFile().providers.custom.models['cm-eff'];
    expect(legacy.reasoningEfforts).toEqual(['low', 'high', 'max']);
    expect(legacy).not.toHaveProperty('supportsReasoningEffort');

    const view = await buildProvidersView();
    const model = view.providers.find((p) => p.id === 'custom')!.models.find((m) => m.id === 'cm-eff')!;
    expect(model.reasoningEfforts).toEqual(['low', 'high', 'max']);
  });

  it('新增模型的拒绝面：重复 id / id 非法 / 勾强度没勾思考', async () => {
    await addModel('custom', { id: 'cm-1', tier: 'chat' });
    await expectEditError(() => addModel('custom', { id: 'cm-1', tier: 'chat' }), 409, '已有模型');
    await expectEditError(() => addModel('custom', { id: 'cm 1', tier: 'chat' }), 400, '只能用字母');
    await expectEditError(() => addModel('custom', { id: 'cm-3', tier: 'chat', supportsReasoningEffort: true }), 400, '必须同时支持思考模式');
  });

  it('上游原样模型 ID：允许 / 与 :（OpenRouter 式 ID 可直接登记）', async () => {
    await addModel('custom', { id: 'meta/muse-ember-1.1:free', tier: 'chat' });
    expect(readFile().providers.custom.models['meta/muse-ember-1.1:free']).toBeTruthy();
  });

  it('批量引入：一次写入多个模型并带上推断出的能力标签', async () => {
    const result = await addModels(PLATFORM_PROVIDER_ID, [
      { id: 'm-bulk-1', supportsThinking: true, reasoningEfforts: ['low', 'medium', 'high'] },
      { id: 'm-bulk-2', vision: true }
    ]);
    expect(result.modelIds).toEqual(['m-bulk-1', 'm-bulk-2']);
    const models = readFile().providers.platform.models;
    expect(models['m-bulk-1']).toMatchObject({ tier: 'chat', supportsThinking: true, reasoningEfforts: ['low', 'medium', 'high'] });
    expect(models['m-bulk-2']).toMatchObject({ tier: 'chat', vision: true });
  });

  /* 2026-11-29 P0：上游只回 id，新增时按只读预设补能力 / 限额 / 已核对价格。
     预设只在创建时铺底，显式入参逐字段覆盖；未命中的 id 保持空白。 */
  it('新增已知模型：按只读预设补齐能力 / 限额 / 价格', async () => {
    await addModels(PLATFORM_PROVIDER_ID, [
      { id: 'gpt-4o' },
      { id: 'o3-mini' },
      { id: 'deepseek-flash' },
      { id: 'deepseek-v4-pro' },
    ]);
    const models = readFile().providers.platform.models;
    expect(models['gpt-4o']).toMatchObject({
      vision: true,
      maxOutputTokens: 16384,
    });
    // o 系列吃 low / medium / high，不是平台历史三档
    expect(models['o3-mini']).toMatchObject({
      supportsThinking: true,
      reasoningEfforts: ['low', 'medium', 'high'],
    });
    // 公开默认目录的 DeepSeek 官方模型：限额与思考能力来自预设
    expect(models['deepseek-flash']).toMatchObject({
      supportsThinking: true,
      reasoningEfforts: ['low', 'high', 'max'],
      vision: true,
      maxOutputTokens: 393216,
      defaultMaxTokens: 32768,
      reasoningReserveTokens: 8192,
      pricing: { inputPer1M: 0.3, cachedInputPer1M: 0.006, outputPer1M: 1.2 },
    });
    expect(models['deepseek-v4-pro']).toMatchObject({
      supportsThinking: true,
      reasoningEfforts: ['low', 'high', 'max'],
      vision: false,
      maxOutputTokens: 393216,
      defaultMaxTokens: 32768,
      reasoningReserveTokens: 8192,
      pricing: { inputPer1M: 1.32, cachedInputPer1M: 0.044, outputPer1M: 3.96 },
    });
  });

  it('预设只是起点：显式入参覆盖预设，未命中的模型不凭空补字段', async () => {
    await addModel('custom', { id: 'gpt-4o', maxOutputTokens: 4096, vision: false });
    expect(readFile().providers.custom.models['gpt-4o']).toMatchObject({
      vision: false,
      maxOutputTokens: 4096,
    });
    await addModel('custom', { id: 'm-unknown-family' });
    expect(readFile().providers.custom.models['m-unknown-family']).toEqual({
      label: 'm-unknown-family',
      tier: 'chat',
    });
  });

  it('批量引入是整批语义：任一 id 已存在则一个都不写', async () => {
    await expectEditError(
      () => addModels(PLATFORM_PROVIDER_ID, [{ id: 'm-bulk-new' }, { id: 'm-chat' }]),
      409,
      '已有模型'
    );
    expect(readFile().providers.platform.models['m-bulk-new']).toBeUndefined();
  });

  it('图片理解是独立能力：随模型写入、改回 false 也落盘，视图按布尔回读', async () => {
    await addModel('custom', { id: 'cm-vision', label: 'CM Vision', tier: 'chat', vision: true });
    expect(readFile().providers.custom.models['cm-vision'].vision).toBe(true);
    // 字段顺序按 MODEL_KEY_ORDER：vision 紧跟能力开关，排在限额之前
    expect(Object.keys(readFile().providers.custom.models['cm-vision'])).toEqual(['label', 'tier', 'vision']);

    await updateModel('custom', 'cm-vision', { vision: false });
    expect(readFile().providers.custom.models['cm-vision'].vision).toBe(false);

    const view = await buildProvidersView();
    const model = view.providers.find((p) => p.id === 'custom')!.models.find((m) => m.id === 'cm-vision')!;
    expect(model.vision).toBe(false);
    expect(view.providers.find((p) => p.id === PLATFORM_PROVIDER_ID)!.models.every((m) => m.vision === false)).toBe(true);
  });

  it('模型级生成参数：写入、视图回读、default/清空即删除', async () => {
    await addModel('custom', {
      id: 'cm-gen',
      label: 'CM Gen',
      tier: 'chat',
      supportsThinking: true,
      reasoningEfforts: ['low', 'max'],
      defaultThinkingMode: 'disabled',
      defaultReasoningEffort: 'max',
      defaultResponseFormat: 'json_object'
    });
    const entry = readFile().providers.custom.models['cm-gen'];
    expect(Object.keys(entry)).toEqual([
      'label', 'tier', 'supportsThinking', 'reasoningEfforts',
      'defaultThinkingMode', 'defaultReasoningEffort', 'defaultResponseFormat'
    ]);
    expect(entry.defaultThinkingMode).toBe('disabled');

    let view = await buildProvidersView();
    let model = view.providers.find((p) => p.id === 'custom')!.models.find((m) => m.id === 'cm-gen')!;
    expect(model.defaultThinkingMode).toBe('disabled');
    expect(model.defaultReasoningEffort).toBe('max');
    expect(model.defaultResponseFormat).toBe('json_object');

    // 选「跟随平台默认」/ 清空 → 从文件删掉，视图回到 null
    await updateModel('custom', 'cm-gen', {
      defaultThinkingMode: 'default',
      defaultReasoningEffort: null,
      defaultResponseFormat: 'default'
    });
    const after = readFile().providers.custom.models['cm-gen'];
    expect(after.defaultThinkingMode).toBeUndefined();
    expect(after.defaultReasoningEffort).toBeUndefined();
    expect(after.defaultResponseFormat).toBeUndefined();
    view = await buildProvidersView();
    model = view.providers.find((p) => p.id === 'custom')!.models.find((m) => m.id === 'cm-gen')!;
    expect(model.defaultThinkingMode).toBeNull();
    expect(model.defaultReasoningEffort).toBeNull();
    expect(model.defaultResponseFormat).toBeNull();

    // 非法枚举被拒
    await expectEditError(
      () => updateModel('custom', 'cm-gen', { defaultThinkingMode: 'on' }),
      400,
      '思考模式只能是'
    );
  });

  it('改模型：不允许改名、不允许档位乱填、限额必须正数', async () => {
    await addModel('custom', { id: 'cm-1', tier: 'chat' });
    await expectEditError(() => updateModel('custom', 'cm-1', { id: 'cm-2' }), 400, '不支持改名');
    await expectEditError(() => updateModel('custom', 'cm-1', { tier: 'pro' }), 400, '只能是 chat 或 reasoning');
    await expectEditError(() => updateModel('custom', 'cm-1', { maxOutputTokens: 0 }), 400, '必须是正数');
    await expectEditError(() => updateModel('custom', 'cm-9', { label: 'x' }), 404, '没有模型');
  });

  it('改模型：未提供的字段保持原值，清空的字段从文件里消失', async () => {
    await addModel('custom', { id: 'cm-1', tier: 'chat', label: 'CM', defaultMaxTokens: 4096 });
    await updateModel('custom', 'cm-1', { maxOutputTokens: 65536 });
    expect(readFile().providers.custom.models['cm-1']).toMatchObject({ label: 'CM', defaultMaxTokens: 4096, maxOutputTokens: 65536 });
    await updateModel('custom', 'cm-1', { defaultMaxTokens: null });
    expect(readFile().providers.custom.models['cm-1'].defaultMaxTokens).toBeUndefined();
  });

  it('删模型：被默认模型引用时被挡；否则删掉并告警别名残留', async () => {
    await expectEditError(() => deleteModel(PLATFORM_PROVIDER_ID, 'm-chat'), 400, '正被默认对话模型引用');
    await expectEditError(() => deleteModel(PLATFORM_PROVIDER_ID, 'm-reason'), 400, '正被默认推理模型引用');
    const result = await deleteModel(PLATFORM_PROVIDER_ID, 'm-extra');
    expect(readFile().providers.platform.models['m-extra']).toBeUndefined();
    expect(result.warnings.join(' ')).toContain('别名「chat」');
  });
});

describe('写回的文件格式（git diff 卫生 + 换行风格沿袭）', () => {
  it('增删一轮后与写前逐字节相同（含 CRLF 风格与短数组单行）', async () => {
    // 夹具按写服务的规范格式落盘（CRLF + 短数组单行），模拟「这次检出里的真文件」
    fs.writeFileSync(tempConfig, canonical(FIXTURE, '\r\n'), 'utf-8');
    const before = fs.readFileSync(tempConfig, 'utf-8');
    expect(before).toContain('\r\n');
    expect(before).toContain('"aliases"');

    await createProvider({ id: 'tmp-gw', name: '临时网关', baseUrl: 'https://tmp.example.com/v1', apiKey: 'sk-tmp-123456' });
    await addModel('tmp-gw', { id: 'tmp-model', tier: 'chat' });
    await updateModel('tmp-gw', 'tmp-model', { label: '临时模型' });
    await deleteProvider('tmp-gw');

    expect(fs.readFileSync(tempConfig, 'utf-8')).toBe(before);
  });

  it('短数组收成一行（不制造满屏无关 diff），长数组保持多行', () => {
    const text = canonical({ a: ['x'], b: ['y'.repeat(140)] }, '\n');
    expect(text).toContain('"a": ["x"]');
    expect(text).toContain('"b": [\n');
  });
});

describe('写前闸与降级', () => {
  it('别名指向已不在目录里的模型：保存成功但给出告警', async () => {
    await deleteModel(PLATFORM_PROVIDER_ID, 'm-extra');
    const result = await updateProvider(PLATFORM_PROVIDER_ID, { description: '改一下说明' });
    expect(result.warnings.join(' ')).toContain('别名');
  });

  it('文件不可读（被挪走）时拒绝编辑，不凭空长配置', async () => {
    fs.rmSync(tempConfig);
    await expectEditError(() => updateProvider(PLATFORM_PROVIDER_ID, { name: 'x' }), 409, '读不到注册表文件');
    writeFixture();
  });

  it('目录只读时给出人话并保持文件不变', async () => {
    const before = fs.readFileSync(tempConfig, 'utf-8');
    const accessSpy = jest.spyOn(fs, 'accessSync').mockImplementation(() => {
      const e = new Error('EACCES') as NodeJS.ErrnoException;
      e.code = 'EACCES';
      throw e;
    });
    await expectEditError(() => updateProvider(PLATFORM_PROVIDER_ID, { name: 'x' }), 409, '不可写');
    accessSpy.mockRestore();
    expect(fs.readFileSync(tempConfig, 'utf-8')).toBe(before);
    const view = await buildProvidersView();
    expect(view.registry.readOnly).toBe(false);
  });

  it('写后热重载失败：回滚到写前内容并如实报错', async () => {
    const before = fs.readFileSync(tempConfig, 'utf-8');
    const reloadSpy = jest.spyOn(modelsConfig, 'reloadLlmProvidersIfChanged').mockReturnValue({ reloaded: false, error: '模拟的热重载失败' });
    await expectEditError(() => updateProvider(PLATFORM_PROVIDER_ID, { name: 'x' }), 400, '已回滚到写前内容');
    reloadSpy.mockRestore();
    expect(fs.readFileSync(tempConfig, 'utf-8')).toBe(before);
  });
});

describe('运行时密钥解析（DB 密文 → 环境变量回落）', () => {
  it('DB 有密文时优先于环境变量；清掉 DB 行后回落环境变量；两处都没有返回 null', async () => {
    process.env.CUSTOM_KEY = 'env-key-abcdefgh';
    await expect(resolveProviderApiKey('custom', 'CUSTOM_KEY')).resolves.toEqual({ apiKey: 'env-key-abcdefgh', source: 'env' });
    await updateProvider('custom', { apiKey: 'db-key-12345678' });
    await expect(resolveProviderApiKey('custom', 'CUSTOM_KEY')).resolves.toEqual({ apiKey: 'db-key-12345678', source: 'db' });
    await clearProviderKey('custom');
    await expect(resolveProviderApiKey('custom', 'CUSTOM_KEY')).resolves.toEqual({ apiKey: 'env-key-abcdefgh', source: 'env' });
    delete process.env.CUSTOM_KEY;
    // 进程内 60s 缓存：环境变量在真实部署里靠重启改，测试里显式失效
    invalidateProviderSecretCache();
    await expect(resolveProviderApiKey('custom', 'CUSTOM_KEY')).resolves.toBeNull();
  });

  it('占位值按未配置处理：DB 占位回落 env；env 占位返回 null', async () => {
    process.env.CUSTOM_KEY = 'env-key-abcdefgh';
    await setProviderSecret('custom', 'sk-your-api-key', 'CUSTOM_KEY');
    await expect(resolveProviderApiKey('custom', 'CUSTOM_KEY')).resolves.toEqual({ apiKey: 'env-key-abcdefgh', source: 'env' });

    process.env.CUSTOM_KEY = 'sk-your-api-key';
    invalidateProviderSecretCache();
    await expect(resolveProviderApiKey('custom', 'CUSTOM_KEY')).resolves.toBeNull();
  });
});

/* 2026-11-05 产品决定下线 #177 运行期引用门禁，见 CHANGELOG：
   平台 DB 默认 / skill 绑定不再阻止删改注册表；文件级 defaults 自检仍然生效。 */
describe('#177 运行期引用门禁已下线（2026-11-05）', () => {
  it('#177 已下线：停用供应商不再因平台 DB 默认引用而受阻', async () => {
    // custom 先补一个模型，再让平台 DB 默认指向它——旧门禁会拦停用，现在应放行。
    await addModel('custom', { id: 'cm-1', tier: 'chat' })
    mockGetConfig.mockResolvedValue({
      defaultModel: 'cm-1',
      defaultReasoningModel: 'cm-1',
      defaultEvaluationModel: 'cm-1',
      chatModels: [],
      reasoningModels: [],
      lightModels: []
    })
    await expect(updateProvider('custom', { enabled: false })).resolves.toBeTruthy()
    expect(readFile().providers.custom.enabled).toBe(false)
  })

  it('#177 已下线：非布尔 enabled 载荷不再被 skill 绑定门禁拦截', async () => {
    mockSkillBindings.push({ skillId: 'goal-conversation', model: 'm-chat', endpoint: null })
    for (const payload of [1, 0, null, 'false', '0']) {
      await expect(updateProvider('custom', { enabled: payload } as never)).resolves.toBeTruthy()
    }
    // true 同样不受影响
    await expect(updateProvider('custom', { enabled: true })).resolves.toBeTruthy()
  })

  it('#177 已下线：删除被 skill 绑定的供应商不再拦截', async () => {
    // custom 在共享夹具里没有模型 → 本用例局部写一份带模型的目录，绑定其模型后再删整条通道
    fs.writeFileSync(tempConfig, JSON.stringify({
      providers: {
        platform: { name: '平台', recommended: true, models: { 'm-chat': { tier: 'chat' } } },
        custom: { name: '自建通道', enabled: true, baseUrl: 'https://api.example.com/v1', apiKeyEnv: 'CUSTOM_KEY', models: { 'cm-1': { tier: 'chat' } } }
      },
      aliases: { chat: ['m-chat'] },
      defaults: { chat: 'm-chat', reasoning: 'm-chat' }
    }, null, 2), 'utf-8');
    modelsConfig.reloadLlmProvidersIfChanged(true);
    mockSkillBindings.push({ skillId: 'goal-conversation', model: 'cm-1', endpoint: null });
    await expect(deleteProvider('custom')).resolves.toBeTruthy();
    expect(providerIds()).toEqual(['platform']);
  })

  it('#177 已下线：删除被平台 DB 默认引用的模型不再拦截（文件 defaults 仍指向别处）', async () => {
    mockGetConfig.mockResolvedValue({
      defaultModel: 'm-extra',
      defaultReasoningModel: '',
      defaultEvaluationModel: '',
      chatModels: [],
      reasoningModels: [],
      lightModels: []
    })
    await expect(deleteModel(PLATFORM_PROVIDER_ID, 'm-extra')).resolves.toBeTruthy()
    expect(readFile().providers.platform.models['m-extra']).toBeUndefined()
  })
});
