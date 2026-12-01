/**
 * 基础设施模型配置纯函数测试（不触网、不读库）。
 *
 * 关注三件事：
 * 1. 环境变量只作为默认/回落，平台配置可逐字段覆盖；
 * 2. 非法配置在保存前被拦下（地址/模型/超时/批量/环境变量名）；
 * 3. rerank 没有批量概念，任何输入都收敛为 null。
 */
import {
  DEFAULT_DECISION_MODEL,
  DEFAULT_DECISION_TIMEOUT_MS,
  DEFAULT_EMBEDDING_BATCH_SIZE,
  DEFAULT_INFRA_TIMEOUT_MS,
  defaultInfraModelsConfig,
  mergeInfraModelsConfig,
  migrateLegacyModelPool,
  resolveInfraEndpoint,
  resolveInfraModelsBaseUrl,
  validateInfraModelsConfig,
} from '../infra-config';

const ENV = {
  EMBEDDING_API_URL: 'https://gw.example/v1/embeddings',
  EMBEDDING_API_KEY: 'test-key',
  EMBEDDING_MODEL: 'BAAI/bge-m3',
  EMBEDDING_TIMEOUT_MS: '15000',
  EMBEDDING_BATCH_SIZE: '16',
  RERANK_API_URL: 'https://gw.example/v1/rerank',
  RERANK_MODEL: 'BAAI/bge-reranker-v2-m3',
} as NodeJS.ProcessEnv;

describe('infra-config 默认值与合并', () => {
  it('未落库时按环境变量生成默认配置，required 默认 true', () => {
    const config = defaultInfraModelsConfig(ENV);
    expect(config.embedding.endpoint).toBe('https://gw.example/v1/embeddings');
    expect(config.embedding.model).toBe('BAAI/bge-m3');
    expect(config.embedding.timeoutMs).toBe(15000);
    expect(config.embedding.batchSize).toBe(16);
    expect(config.rerank.endpoint).toBe('https://gw.example/v1/rerank');
    expect(config.rerank.model).toBe('BAAI/bge-reranker-v2-m3');
    expect(config.rerank.batchSize).toBeNull();
    expect(config.required).toBe(true);
  });

  it('缺省超时/批量回落到平台默认值', () => {
    const config = defaultInfraModelsConfig({} as NodeJS.ProcessEnv);
    expect(config.embedding.timeoutMs).toBe(DEFAULT_INFRA_TIMEOUT_MS);
    expect(config.embedding.batchSize).toBe(DEFAULT_EMBEDDING_BATCH_SIZE);
  });

  it('decision 默认是可选 StartLux 能力，不参与 required 判定', () => {
    const config = defaultInfraModelsConfig({} as NodeJS.ProcessEnv);
    expect(config.decision).toMatchObject({
      provider: 'startlux',
      connectionMode: 'own',
      model: DEFAULT_DECISION_MODEL,
      models: [DEFAULT_DECISION_MODEL],
      apiKeyEnv: 'STARTLUX_DECISION_API_KEY',
      timeoutMs: DEFAULT_DECISION_TIMEOUT_MS,
      batchSize: null,
      dimensions: null,
      authStyle: 'bearer',
    });
    expect(config.required).toBe(true);
  });

  it('decision 可用环境变量切到自建端点', () => {
    const config = defaultInfraModelsConfig({
      DECISION_PROVIDER: 'custom',
      DECISION_CUSTOM_URL: 'http://127.0.0.1:9000/v1/systemone',
      DECISION_CUSTOM_MODEL: 'laya',
      DECISION_CUSTOM_AUTH_STYLE: 'header',
    } as NodeJS.ProcessEnv);
    expect(config.decision).toMatchObject({
      provider: 'custom',
      endpoint: 'http://127.0.0.1:9000/v1/systemone',
      model: 'laya',
      apiKeyEnv: 'DECISION_CUSTOM_API_KEY',
      authStyle: 'header',
    });
  });

  it('平台配置只覆盖显式字段，空串/非法数字回落默认', () => {
    const base = defaultInfraModelsConfig(ENV);
    const merged = mergeInfraModelsConfig(base, {
      embedding: { endpoint: 'https://platform.example/v1/embeddings', model: '', timeoutMs: 0, batchSize: 64 },
      rerank: { model: 'BAAI/bge-reranker-v3', batchSize: 8 },
      required: true,
    });
    expect(merged.embedding.endpoint).toBe('https://platform.example/v1/embeddings');
    expect(merged.embedding.model).toBe('BAAI/bge-m3');
    expect(merged.embedding.timeoutMs).toBe(15000);
    expect(merged.embedding.batchSize).toBe(64);
    expect(merged.rerank.model).toBe('BAAI/bge-reranker-v3');
    expect(merged.rerank.batchSize).toBeNull();
  });

  it('decision 切 provider：强制独立连接，批量/维度收敛为 null', () => {
    const merged = mergeInfraModelsConfig(defaultInfraModelsConfig(ENV), {
      decision: {
        provider: 'custom',
        connectionMode: 'inherit',
        endpoint: 'http://127.0.0.1:9000/v1/systemone',
        model: 'laya',
        models: ['laya'],
        authStyle: 'raw',
        batchSize: 8,
        dimensions: 1024,
      },
    });
    expect(merged.decision).toMatchObject({
      provider: 'custom',
      connectionMode: 'own',
      endpoint: 'http://127.0.0.1:9000/v1/systemone',
      model: 'laya',
      apiKeyEnv: 'DECISION_CUSTOM_API_KEY',
      authStyle: 'raw',
      batchSize: null,
      dimensions: null,
    });
  });

  it('decision 只切 provider 时清掉上一家的地址与模型', () => {
    const merged = mergeInfraModelsConfig(defaultInfraModelsConfig(ENV), {
      decision: { provider: 'custom' },
    });
    expect(merged.decision).toMatchObject({
      provider: 'custom',
      endpoint: '',
      model: '',
      models: [],
      apiKeyEnv: 'DECISION_CUSTOM_API_KEY',
    });
  });
});

describe('infra-config 校验', () => {
  it('合法配置返回空错误数组', () => {
    expect(validateInfraModelsConfig(defaultInfraModelsConfig(ENV))).toEqual([]);
  });

  it('拦下非 http(s) 地址、空模型、越界超时、越界批量与非法环境变量名', () => {
    const config = defaultInfraModelsConfig(ENV);
    config.embedding.endpoint = 'ftp://gw.example/v1/embeddings';
    config.embedding.model = '';
    config.embedding.timeoutMs = 500;
    config.embedding.batchSize = 999;
    config.embedding.apiKeyEnv = 'BAD-ENV';
    const errors = validateInfraModelsConfig(config);
    expect(errors.length).toBeGreaterThanOrEqual(5);
    expect(errors.join('\n')).toContain('http:// 或 https://');
    expect(errors.join('\n')).toContain('模型 id 不能为空');
    expect(errors.join('\n')).toContain('超时');
    expect(errors.join('\n')).toContain('批量大小');
    expect(errors.join('\n')).toContain('密钥环境变量名');
  });

  it('允许只配置其中一个：另一个地址为空 = 未配置，不再拦截首配', () => {
    const config = defaultInfraModelsConfig({} as NodeJS.ProcessEnv)
    config.embedding.endpoint = 'https://gw.example/v1/embeddings'
    config.rerank.endpoint = ''
    expect(validateInfraModelsConfig(config)).toEqual([])

    // 反过来只配重排同样合法
    config.embedding.endpoint = ''
    config.rerank.endpoint = 'https://gw.example/v1/rerank'
    expect(validateInfraModelsConfig(config)).toEqual([])
  })

  it('维度为空允许，非整数或越界拒绝', () => {
    const config = defaultInfraModelsConfig(ENV);
    config.embedding.dimensions = 1024;
    expect(validateInfraModelsConfig(config)).toEqual([]);
    config.embedding.dimensions = -1;
    expect(validateInfraModelsConfig(config).join('\n')).toContain('向量维度');
  });

  it('inherit 模式不要求服务地址与环境变量名', () => {
    const config = defaultInfraModelsConfig({} as NodeJS.ProcessEnv);
    config.embedding.connectionMode = 'inherit';
    config.embedding.endpoint = '';
    expect(validateInfraModelsConfig(config)).toEqual([]);
  });

  it('decision：只接受 startlux / custom，且不允许沿用对话连接', () => {
    const config = defaultInfraModelsConfig({} as NodeJS.ProcessEnv);
    config.decision.provider = 'bge';
    config.decision.connectionMode = 'inherit';
    config.decision.authStyle = 'bad' as never;
    const errors = validateInfraModelsConfig(config).join('\n');
    expect(errors).toContain('startlux / custom');
    expect(errors).toContain('必须使用独立服务地址');
    expect(errors).toContain('bearer / raw / header');
  });

  it('decision 自建端点允许无鉴权（没有 key 也能配置）', () => {
    const config = defaultInfraModelsConfig({} as NodeJS.ProcessEnv);
    config.decision = {
      ...config.decision,
      provider: 'custom',
      endpoint: 'http://127.0.0.1:9000/v1/systemone',
      model: '',
      models: [],
      apiKeyEnv: 'DECISION_CUSTOM_API_KEY',
      authStyle: 'bearer',
    };
    expect(validateInfraModelsConfig(config)).toEqual([]);
  });
});

describe('resolveInfraEndpoint', () => {
  it('裸域名补 /v1 与类型路径', () => {
    expect(resolveInfraEndpoint('https://gw.example', 'embedding'))
      .toBe('https://gw.example/v1/embeddings');
    expect(resolveInfraEndpoint('https://gw.example/', 'rerank'))
      .toBe('https://gw.example/v1/rerank');
  });

  it('已带 /v1 时只补类型路径', () => {
    expect(resolveInfraEndpoint('https://gw.example/v1', 'embedding'))
      .toBe('https://gw.example/v1/embeddings');
    expect(resolveInfraEndpoint('https://gw.example/v1/', 'rerank'))
      .toBe('https://gw.example/v1/rerank');
  });

  it('空地址返回空串', () => {
    expect(resolveInfraEndpoint('', 'embedding')).toBe('');
  });
});

/* P1（2026-11-04）：向量 / 重排卡要能「向上游拉清单再挑」，得先从带类型路径的端点回到 base。
   剥掉的只是末尾那一类型段，其余路径（自建网关的 /openai/v1 之类）必须原样保留。 */
describe('resolveInfraModelsBaseUrl', () => {
  it('剥掉末尾的类型段', () => {
    expect(resolveInfraModelsBaseUrl('https://gw.example/v1/embeddings'))
      .toBe('https://gw.example/v1');
    expect(resolveInfraModelsBaseUrl('https://gw.example/v1/rerank'))
      .toBe('https://gw.example/v1');
    expect(resolveInfraModelsBaseUrl('https://gw.example/v1/')).toBe('https://gw.example/v1');
  });

  it('非标准路径只去类型段，不吃掉网关自己的前缀', () => {
    expect(resolveInfraModelsBaseUrl('https://gw.example/openai/v1/embeddings'))
      .toBe('https://gw.example/openai/v1');
  });

  it('没有类型段时原样返回（已是 base 就别再削）', () => {
    expect(resolveInfraModelsBaseUrl('https://gw.example/v1')).toBe('https://gw.example/v1');
    expect(resolveInfraModelsBaseUrl('')).toBe('');
  });
});

/*
 * 模型池（2026-11-05 用户「我拉去了四个，配置了四个，那我可以选择其中一个作为启用吧」）：
 * 一条连接可以配多个模型，其中一个是启用态。这里钉的是池子与启用项之间的不变量——
 * 池子空 ⟺ 未选择模型；启用项一定在池子里；旧记录（只有单个 model）读出来是一个只含它的池子。
 */
describe('模型池', () => {
  it('默认配置的池子里就是那一个默认模型', () => {
    const config = defaultInfraModelsConfig(ENV);
    expect(config.embedding.models).toEqual(['BAAI/bge-m3']);
    expect(config.rerank.models).toEqual(['BAAI/bge-reranker-v2-m3']);
  });

  it('显式给池子：整体覆盖并保留顺序', () => {
    const merged = mergeInfraModelsConfig(defaultInfraModelsConfig(ENV), {
      embedding: { models: ['BAAI/bge-m3', 'BAAI/bge-large-zh-v1.5', 'text-embedding-3-large'], model: 'BAAI/bge-large-zh-v1.5' },
    });
    expect(merged.embedding.models).toEqual(['BAAI/bge-m3', 'BAAI/bge-large-zh-v1.5', 'text-embedding-3-large']);
    expect(merged.embedding.model).toBe('BAAI/bge-large-zh-v1.5');
  });

  it('只切启用项（不传池子）：池子不变', () => {
    const base = mergeInfraModelsConfig(defaultInfraModelsConfig(ENV), {
      embedding: { models: ['BAAI/bge-m3', 'BAAI/bge-large-zh-v1.5'], model: 'BAAI/bge-m3' },
    });
    const merged = mergeInfraModelsConfig(base, { embedding: { model: 'BAAI/bge-large-zh-v1.5' } });
    expect(merged.embedding.model).toBe('BAAI/bge-large-zh-v1.5');
    expect(merged.embedding.models).toEqual(['BAAI/bge-m3', 'BAAI/bge-large-zh-v1.5']);
  });

  it('切到池子外的 id：落回池中第一个，不写矛盾状态', () => {
    const merged = mergeInfraModelsConfig(defaultInfraModelsConfig(ENV), {
      embedding: { models: ['BAAI/bge-m3', 'BAAI/bge-large-zh-v1.5'], model: 'not-configured' },
    });
    expect(merged.embedding.model).toBe('BAAI/bge-m3');
    expect(merged.embedding.models).toEqual(['BAAI/bge-m3', 'BAAI/bge-large-zh-v1.5']);
  });

  it('清空池子 = 未选择模型（合法态）', () => {
    const merged = mergeInfraModelsConfig(defaultInfraModelsConfig(ENV), {
      embedding: { models: [], model: '' },
    });
    expect(merged.embedding.models).toEqual([]);
    expect(merged.embedding.model).toBe('');
    // 空池子是「还没选」，不是配置错误
    const config = defaultInfraModelsConfig(ENV);
    config.embedding.models = [];
    config.embedding.model = '';
    expect(validateInfraModelsConfig(config)).toEqual([]);
  });

  it('池子里重复的 id 去重，空串丢弃', () => {
    const merged = mergeInfraModelsConfig(defaultInfraModelsConfig(ENV), {
      embedding: { models: ['a', 'a', '', 'b'], model: 'a' },
    });
    expect(merged.embedding.models).toEqual(['a', 'b']);
  });

  it('旧记录（只有 model、没有 models）读出来是一个只含它的池子', () => {
    const migrated = migrateLegacyModelPool({
      embedding: { model: 'BAAI/bge-large-zh-v1.5' },
      rerank: { model: '' },
      required: true,
    }) as { embedding: { models: string[] }; rerank: { models: string[] } };
    expect(migrated.embedding.models).toEqual(['BAAI/bge-large-zh-v1.5']);
    expect(migrated.rerank.models).toEqual([]);
  });

  it('已带 models 的记录原样通过迁移（不覆盖新数据）', () => {
    const raw = { embedding: { model: 'a', models: ['a', 'b'] } };
    const migrated = migrateLegacyModelPool(raw) as { embedding: { models: string[] } };
    expect(migrated.embedding.models).toEqual(['a', 'b']);
  });

  it('校验：启用项不在池子里 / 池内有重复，都要拦下', () => {
    const config = defaultInfraModelsConfig(ENV);
    config.embedding.models = ['a', 'b'];
    config.embedding.model = 'c';
    expect(validateInfraModelsConfig(config).join('\n')).toContain('不在已配置的模型里');
    config.embedding.model = 'a';
    config.embedding.models = ['a', 'a'];
    expect(validateInfraModelsConfig(config).join('\n')).toContain('重复项');
  });
});

/* 显示名称（2026-11-05 用户「模型id和模型名称不能改吗」）：id 是键、名称给人看。
   存的是 id → 名称，跟着池子走——池子变了名称也得跟着裁，不能留孤儿。 */
describe('模型显示名称', () => {
  it('默认没有名称（卡行退回显示 id）', () => {
    expect(defaultInfraModelsConfig(ENV).embedding.labels).toEqual({});
  });

  it('按池子写入：空串即删除该条，池子外的名称进不来', () => {
    const base = defaultInfraModelsConfig(ENV);
    const config = mergeInfraModelsConfig(base, {
      embedding: { labels: { 'BAAI/bge-m3': '主向量模型' } },
    });
    expect(config.embedding.labels).toEqual({ 'BAAI/bge-m3': '主向量模型' });

    // 换池子 = 整体换：旧池子里的名称随旧 id 一起裁掉，池子外的键进不来
    const two = mergeInfraModelsConfig(config, {
      embedding: { models: ['a', 'b'], model: 'a', labels: { a: 'A', orphan: '不该出现' } },
    });
    expect(two.embedding.labels).toEqual({ a: 'A' });
    const cleared = mergeInfraModelsConfig(two, { embedding: { labels: { a: '  ' } } });
    expect(cleared.embedding.labels).toEqual({});
    // 清空整份名称也是「给了 labels」：空表即清空（否则界面里删得掉、库里删不掉）
    expect(mergeInfraModelsConfig(config, { embedding: { labels: {} } }).embedding.labels).toEqual({});
  });

  it('没提交 labels 时保留已有名称（PUT 是 partial 合并）', () => {
    const named = mergeInfraModelsConfig(defaultInfraModelsConfig(ENV), {
      embedding: { labels: { 'BAAI/bge-m3': '主向量' } },
    });
    const afterTimeout = mergeInfraModelsConfig(named, { embedding: { timeoutMs: 30000 } });
    expect(afterTimeout.embedding.timeoutMs).toBe(30000);
    expect(afterTimeout.embedding.labels).toEqual({ 'BAAI/bge-m3': '主向量' });
  });

  it('删掉模型时它的名称一起裁掉', () => {
    const two = mergeInfraModelsConfig(defaultInfraModelsConfig(ENV), {
      embedding: { models: ['a', 'b'], model: 'a', labels: { a: 'A', b: 'B' } },
    });
    expect(two.embedding.labels).toEqual({ a: 'A', b: 'B' });
    const one = mergeInfraModelsConfig(two, { embedding: { models: ['a'], model: 'a' } });
    expect(one.embedding.labels).toEqual({ a: 'A' });
  });
});
