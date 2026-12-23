/**
 * 学习者入口解析（专题对学习者无感，2026-12-13）。
 *
 * 会话归属由 /start 路由在服务端决定：取第一个成立的引用——显式 topicPackId（同样校验口令）→
 * 入口链接的 slug + 口令 → 部署默认专题（DEFAULT_TOPIC_PACK_SLUG）。学习者端不解析、
 * 不展示任何专题界面，所以这里有两条口径不能破：
 * 1. 解析不出必须返回 null（普通会话）；请求不带引用且未配默认专题时不触 DB，
 *    没有专题的部署行为与改动前逐键相同；
 * 2. 部署默认专题不校验口令（学习者端已没有输入口令的地方）；显式 id 与「按链接进入」
 *    都校验口令，缺/错口令不绑定该包并按后续优先级回落。
 */
import bcrypt from 'bcryptjs';

const mockPrisma = {
  topic_packs: { findUnique: jest.fn(), count: jest.fn() },
  topic_pack_materials: { findMany: jest.fn(), count: jest.fn(), findUnique: jest.fn() },
};

jest.mock('../../../config/database', () => ({ __esModule: true, default: mockPrisma }));

import {
  getDeploymentDefaultTopicSlug,
  getTopicPackStatsForAdmin,
  resolveLearnerTopicPack,
} from '../topic-pack.service';

function packRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'pack-1',
    slug: 'quadratic',
    title: '二次函数专题',
    summary: null,
    audience: '初三学生',
    scopeInclude: JSON.stringify(['二次函数图像']),
    scopeExclude: JSON.stringify(['竞赛题']),
    status: 'active',
    entryEnabled: true,
    accessCodeHash: null,
    createdBy: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    lastSyncedAt: null,
    _count: { materials: 1 },
    ...overrides,
  };
}

const rows: Record<string, ReturnType<typeof packRow>> = {};
let codeHash = '';

function seedPack(row: ReturnType<typeof packRow>) {
  rows[`id:${row.id}`] = row;
  rows[`slug:${row.slug}`] = row;
}

function seedMaterials(materialIds: string[]) {
  mockPrisma.topic_pack_materials.findMany.mockResolvedValue(materialIds.map((materialId) => ({ materialId })));
}

beforeEach(() => {
  jest.clearAllMocks();
  for (const key of Object.keys(rows)) delete rows[key];
  delete process.env.DEFAULT_TOPIC_PACK_SLUG;
  mockPrisma.topic_packs.findUnique.mockImplementation(async (args: { where?: { id?: string; slug?: string } }) => {
    const where = args?.where || {};
    if (where.slug) return rows[`slug:${where.slug}`] ?? null;
    if (where.id) return rows[`id:${where.id}`] ?? null;
    return null;
  });
  mockPrisma.topic_pack_materials.findMany.mockResolvedValue([]);
});

beforeAll(async () => {
  codeHash = await bcrypt.hash('ab12', 4);
});

describe('resolveLearnerTopicPack', () => {
  it('未带引用且未配置默认专题：返回 null，且不触 DB（普通部署零变化）', async () => {
    expect(await resolveLearnerTopicPack()).toBeNull();
    expect(await resolveLearnerTopicPack({ topicPackId: '', topicSlug: '', topicCode: '' })).toBeNull();
    expect(mockPrisma.topic_packs.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.topic_pack_materials.findMany).not.toHaveBeenCalled();
  });

  it('显式 topicPackId 优先于链接与部署默认专题', async () => {
    seedPack(packRow({ id: 'pack-x', slug: 'linked' }));
    seedPack(packRow({ id: 'pack-default', slug: 'deployment' }));
    process.env.DEFAULT_TOPIC_PACK_SLUG = 'deployment';
    mockPrisma.topic_pack_materials.findMany.mockImplementation(async (args: { where: { packId: string } }) =>
      [{ materialId: `m-${args.where.packId}` }]);

    const resolved = await resolveLearnerTopicPack({ topicPackId: ' pack-x ', topicSlug: 'linked' });

    expect(resolved?.scope.id).toBe('pack-x');
    expect(resolved?.scope.exclude).toEqual(['竞赛题']);
    expect(resolved?.materialIds).toEqual(['m-pack-x']);
  });

  it('显式 id 指向未开放的包：回落到部署默认专题，而不是普通会话', async () => {
    seedPack(packRow({ id: 'pack-closed', slug: 'closed', entryEnabled: false }));
    seedPack(packRow({ id: 'pack-default', slug: 'deployment' }));
    process.env.DEFAULT_TOPIC_PACK_SLUG = 'deployment';
    seedMaterials(['m-default']);

    const resolved = await resolveLearnerTopicPack({ topicPackId: 'pack-closed' });

    expect(resolved?.scope.id).toBe('pack-default');
  });

  it('显式 topicPackId 指向带口令的包：缺口令或错口令都不绑定（未配默认 → 普通会话）', async () => {
    seedPack(packRow({ id: 'pack-gated', slug: 'gated', accessCodeHash: codeHash }));

    expect(await resolveLearnerTopicPack({ topicPackId: 'pack-gated' })).toBeNull();
    expect(await resolveLearnerTopicPack({ topicPackId: 'pack-gated', topicCode: 'wrong' })).toBeNull();
  });

  it('显式 topicPackId 指向带口令的包：带对 topicCode 才绑定', async () => {
    seedPack(packRow({ id: 'pack-gated', slug: 'gated', accessCodeHash: codeHash }));
    seedMaterials(['m-gated']);

    const resolved = await resolveLearnerTopicPack({ topicPackId: 'pack-gated', topicCode: ' ab12 ' });

    expect(resolved?.scope.id).toBe('pack-gated');
    expect(resolved?.materialIds).toEqual(['m-gated']);
  });

  it('显式 id 缺口令/错口令：继续回落 slug + code 对应的包', async () => {
    seedPack(packRow({ id: 'pack-gated', slug: 'gated', accessCodeHash: codeHash }));
    seedPack(packRow({ id: 'pack-link', slug: 'linked' }));
    seedMaterials(['m-link']);

    const resolved = await resolveLearnerTopicPack({ topicPackId: 'pack-gated', topicSlug: 'linked' });

    expect(resolved?.scope.id).toBe('pack-link');
    expect(resolved?.materialIds).toEqual(['m-link']);
  });

  it('显式 id 缺口令/错口令：没有可用链接时回落到部署默认专题', async () => {
    seedPack(packRow({ id: 'pack-gated', slug: 'gated', accessCodeHash: codeHash }));
    seedPack(packRow({ id: 'pack-default', slug: 'deployment' }));
    process.env.DEFAULT_TOPIC_PACK_SLUG = 'deployment';
    seedMaterials(['m-default']);

    expect((await resolveLearnerTopicPack({ topicPackId: 'pack-gated' }))?.scope.id).toBe('pack-default');
    expect((await resolveLearnerTopicPack({ topicPackId: 'pack-gated', topicCode: 'wrong' }))?.scope.id).toBe('pack-default');
  });

  it('入口链接的 slug：未设口令时直接绑定', async () => {
    seedPack(packRow({ id: 'pack-link', slug: 'linked' }));
    seedMaterials(['m-link-1', 'm-link-2']);

    const resolved = await resolveLearnerTopicPack({ topicSlug: ' linked ' });

    expect(resolved?.scope.id).toBe('pack-link');
    expect(resolved?.materialIds).toEqual(['m-link-1', 'm-link-2']);
  });

  it('入口链接的 slug + 正确口令：绑定', async () => {
    seedPack(packRow({ id: 'pack-link', slug: 'linked', accessCodeHash: codeHash }));
    seedMaterials(['m-link-1']);

    const resolved = await resolveLearnerTopicPack({ topicSlug: 'linked', topicCode: ' ab12 ' });

    expect(resolved?.scope.id).toBe('pack-link');
  });

  it('入口链接的口令缺失或错误：不绑定该包；未配默认专题时就是普通会话', async () => {
    seedPack(packRow({ id: 'pack-link', slug: 'linked', accessCodeHash: codeHash }));

    expect(await resolveLearnerTopicPack({ topicSlug: 'linked' })).toBeNull();
    expect(await resolveLearnerTopicPack({ topicSlug: 'linked', topicCode: 'wrong' })).toBeNull();
  });

  it('部署默认专题：即使设了口令也绑定（学习者端没有输入口令的地方）', async () => {
    seedPack(packRow({ id: 'pack-default', slug: 'deployment', accessCodeHash: codeHash }));
    process.env.DEFAULT_TOPIC_PACK_SLUG = ' Deployment ';
    seedMaterials(['m-default']);

    const resolved = await resolveLearnerTopicPack();

    expect(resolved?.scope.id).toBe('pack-default');
    expect(resolved?.materialIds).toEqual(['m-default']);
  });

  it('部署默认专题未开入口或不存在：普通会话', async () => {
    seedPack(packRow({ id: 'pack-default', slug: 'deployment', entryEnabled: false }));
    process.env.DEFAULT_TOPIC_PACK_SLUG = 'deployment';
    expect(await resolveLearnerTopicPack()).toBeNull();

    process.env.DEFAULT_TOPIC_PACK_SLUG = 'missing';
    expect(await resolveLearnerTopicPack()).toBeNull();
  });

  it('非法形态的 slug 按未提供处理：未配默认专题时就是普通会话，且不触 DB', async () => {
    // 超长 topicPackId 的形态拦截在路由层（见 goal-conversation.routes.contract）。
    expect(await resolveLearnerTopicPack({ topicSlug: 'Bad Slug!' })).toBeNull();
    expect(mockPrisma.topic_packs.findUnique).not.toHaveBeenCalled();
  });

  it('非法形态的 slug 不挡部署默认专题：链接写错的学习者仍拿到部署的默认专题', async () => {
    seedPack(packRow({ id: 'pack-default', slug: 'deployment' }));
    process.env.DEFAULT_TOPIC_PACK_SLUG = 'deployment';

    const resolved = await resolveLearnerTopicPack({ topicSlug: 'Bad Slug!' });

    expect(resolved?.scope.id).toBe('pack-default');
  });
});

describe('部署默认专题的后台可见性', () => {
  it('getDeploymentDefaultTopicSlug：读取并归一化环境变量，未配置为空串', () => {
    expect(getDeploymentDefaultTopicSlug()).toBe('');
    process.env.DEFAULT_TOPIC_PACK_SLUG = ' Adult-Attachment ';
    expect(getDeploymentDefaultTopicSlug()).toBe('adult-attachment');
  });

  it('getTopicPackStatsForAdmin：读数条附带部署默认专题 slug', async () => {
    mockPrisma.topic_packs.count.mockResolvedValue(3);
    mockPrisma.topic_pack_materials.count.mockResolvedValue(7);
    process.env.DEFAULT_TOPIC_PACK_SLUG = 'deployment';

    await expect(getTopicPackStatsForAdmin()).resolves.toEqual({
      total: 3,
      active: 3,
      entryOpen: 3,
      materialTotal: 7,
      defaultTopicSlug: 'deployment',
    });
  });
});
