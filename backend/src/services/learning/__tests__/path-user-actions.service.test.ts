/**
 * 路径卡片用户级操作服务契约（重命名 / 置顶 / 归档）：
 * 归属、状态边界（generating / archived）、标题校验、幂等置顶、归档清置顶。
 */
const mockWithTransaction = jest.fn();
const mockTx = {
  learning_paths: {
    findUnique: jest.fn(),
    update: jest.fn(),
  },
};

jest.mock('../../../config/database', () => ({ __esModule: true, default: {} }));
jest.mock('../../../utils/with-transaction', () => ({
  withTransaction: (fn: (tx: unknown) => unknown) => mockWithTransaction(fn),
}));
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import {
  PATH_USER_ACTION_ERRORS,
  updateLearningPathForUser,
} from '../path-user-actions.service';

const BASE_PATH = { id: 'p1', userId: 'u1', status: 'active', pinnedAt: null as Date | null };
const UPDATED = {
  id: 'p1',
  title: '新标题',
  name: '新标题',
  status: 'active',
  pinnedAt: null as Date | null,
  updatedAt: new Date('2026-12-20T08:00:00.000Z'),
};

function prime(path: Record<string, unknown> | null = BASE_PATH) {
  jest.clearAllMocks();
  mockWithTransaction.mockImplementation((fn: (tx: unknown) => unknown) => fn(mockTx));
  mockTx.learning_paths.findUnique.mockResolvedValue(path);
  mockTx.learning_paths.update.mockResolvedValue(UPDATED);
}

function updateData() {
  return mockTx.learning_paths.update.mock.calls[0][0].data as Record<string, unknown>;
}

describe('updateLearningPathForUser', () => {
  beforeEach(() => prime());

  it('重命名：trim 后同时写 title 与 name（列表 name 兜底同源）并更新 updatedAt', async () => {
    const result = await updateLearningPathForUser('p1', 'u1', { title: '  新标题  ' });
    expect(result).toEqual(UPDATED);
    const args = mockTx.learning_paths.update.mock.calls[0][0];
    expect(args.where).toEqual({ id: 'p1' });
    expect(args.data.title).toBe('新标题');
    expect(args.data.name).toBe('新标题');
    expect(args.data.updatedAt).toBeInstanceOf(Date);
    expect(args.data).not.toHaveProperty('status');
    expect(args.data).not.toHaveProperty('pinnedAt');
  });

  it.each(['', '   ', 'x'.repeat(121)])('非法标题 %j → 400 PATH_TITLE_INVALID 且不写库', async (title) => {
    await expect(updateLearningPathForUser('p1', 'u1', { title })).rejects.toMatchObject({
      status: 400,
      code: PATH_USER_ACTION_ERRORS.titleInvalid,
    });
    expect(mockTx.learning_paths.update).not.toHaveBeenCalled();
  });

  it('路径不存在 → 404；归属不符 → 403，且不写库', async () => {
    prime(null);
    await expect(updateLearningPathForUser('p1', 'u1', { pinned: true })).rejects.toMatchObject({ status: 404 });
    prime({ ...BASE_PATH, userId: 'someone-else' });
    await expect(updateLearningPathForUser('p1', 'u1', { pinned: true })).rejects.toMatchObject({
      status: 403,
      message: '无权修改此学习路径',
    });
    expect(mockTx.learning_paths.update).not.toHaveBeenCalled();
  });

  it('置顶：未置顶 → 写入 pinnedAt；已置顶重复置顶保持原时间（幂等）', async () => {
    await updateLearningPathForUser('p1', 'u1', { pinned: true });
    expect(updateData().pinnedAt).toBeInstanceOf(Date);

    prime({ ...BASE_PATH, pinnedAt: new Date('2026-12-01T00:00:00.000Z') });
    await updateLearningPathForUser('p1', 'u1', { pinned: true });
    const data = updateData();
    expect(data.updatedAt).toBeInstanceOf(Date);
    expect(data).not.toHaveProperty('pinnedAt');
  });

  it('取消置顶：pinnedAt 置 null', async () => {
    prime({ ...BASE_PATH, pinnedAt: new Date() });
    await updateLearningPathForUser('p1', 'u1', { pinned: false });
    const data = updateData();
    expect(data.pinnedAt).toBeNull();
    expect(data).not.toHaveProperty('status');
  });

  it('归档：status=archived 且清空 pinnedAt，不改 title', async () => {
    prime({ ...BASE_PATH, pinnedAt: new Date() });
    mockTx.learning_paths.update.mockResolvedValue({ ...UPDATED, status: 'archived' });
    await updateLearningPathForUser('p1', 'u1', { archived: true });
    const data = updateData();
    expect(data.status).toBe('archived');
    expect(data.pinnedAt).toBeNull();
    expect(data).not.toHaveProperty('title');
    expect(data).not.toHaveProperty('name');
  });

  it('已归档路径任何修改 → 409 PATH_ARCHIVED（含再次归档）', async () => {
    prime({ ...BASE_PATH, status: 'archived' });
    for (const input of [{ title: '新标题' }, { pinned: true }, { archived: true }]) {
      await expect(updateLearningPathForUser('p1', 'u1', input)).rejects.toMatchObject({
        status: 409,
        code: PATH_USER_ACTION_ERRORS.archived,
      });
    }
    expect(mockTx.learning_paths.update).not.toHaveBeenCalled();
  });

  it('生成中：只允许置顶；重命名 / 归档 → 409 PATH_GENERATING_BUSY', async () => {
    prime({ ...BASE_PATH, status: 'generating' });
    await expect(updateLearningPathForUser('p1', 'u1', { title: '新标题' })).rejects.toMatchObject({
      status: 409,
      code: PATH_USER_ACTION_ERRORS.generating,
      message: '路径正在生成中，生成完成后才能重命名',
    });
    await expect(updateLearningPathForUser('p1', 'u1', { archived: true })).rejects.toMatchObject({
      status: 409,
      code: PATH_USER_ACTION_ERRORS.generating,
      message: '路径正在生成中，生成完成后才能归档',
    });
    expect(mockTx.learning_paths.update).not.toHaveBeenCalled();

    await updateLearningPathForUser('p1', 'u1', { pinned: true });
    expect(updateData().pinnedAt).toBeInstanceOf(Date);
  });

  it('archived:false 不支持自助恢复 → 400 PATH_RESTORE_UNSUPPORTED', async () => {
    await expect(updateLearningPathForUser('p1', 'u1', { archived: false })).rejects.toMatchObject({
      status: 400,
      code: PATH_USER_ACTION_ERRORS.restoreUnsupported,
    });
    expect(mockTx.learning_paths.update).not.toHaveBeenCalled();
  });

  it('归档与标题/置顶混传 → 400 PATH_ARCHIVE_CONFLICT', async () => {
    await expect(updateLearningPathForUser('p1', 'u1', { archived: true, pinned: false })).rejects.toMatchObject({
      status: 400,
      code: PATH_USER_ACTION_ERRORS.archiveConflict,
    });
    await expect(updateLearningPathForUser('p1', 'u1', { archived: true, title: 'x' })).rejects.toMatchObject({
      status: 400,
      code: PATH_USER_ACTION_ERRORS.archiveConflict,
    });
    expect(mockTx.learning_paths.update).not.toHaveBeenCalled();
  });

  it('completed / failed 路径允许重命名与归档（仅 generating 受限）', async () => {
    for (const status of ['completed', 'failed']) {
      prime({ ...BASE_PATH, status });
      await updateLearningPathForUser('p1', 'u1', { title: '新标题' });
      expect(updateData().title).toBe('新标题');
      prime({ ...BASE_PATH, status });
      await updateLearningPathForUser('p1', 'u1', { archived: true });
      expect(updateData().status).toBe('archived');
    }
  });
});
