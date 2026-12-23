// 学习路径用户级操作：重命名 / 置顶 / 归档（PATCH /api/learning/paths/:pathId）
// 只改归属校验通过的单条路径；列表默认排除 archived（见 queries/path-views.queries.ts），
// 归档不清里程碑/任务/课堂数据，管理员仍可在后台「已下线」看到并恢复。
import type { Prisma } from '@prisma/client';
import { AppError, ForbiddenError, NotFoundError } from '../../core/app-error';
import { logger } from '../../utils/logger';
import { withTransaction } from '../../utils/with-transaction';

export const PATH_TITLE_MAX_LENGTH = 120;

export interface UpdateLearningPathInput {
  title?: string;
  pinned?: boolean;
  archived?: boolean;
}

export interface UpdatedLearningPathSummary {
  id: string;
  title: string;
  name: string | null;
  status: string;
  pinnedAt: Date | null;
  updatedAt: Date;
}

/** 错误码集中声明，路由/测试/前端文案共用同一口径。 */
export const PATH_USER_ACTION_ERRORS = {
  archived: 'PATH_ARCHIVED',
  generating: 'PATH_GENERATING_BUSY',
  restoreUnsupported: 'PATH_RESTORE_UNSUPPORTED',
  archiveConflict: 'PATH_ARCHIVE_CONFLICT',
  titleInvalid: 'PATH_TITLE_INVALID',
} as const;

const UPDATED_PATH_SELECT = {
  id: true,
  title: true,
  name: true,
  status: true,
  pinnedAt: true,
  updatedAt: true,
} satisfies Prisma.learning_pathsSelect;

function normalizeTitle(raw: string): string {
  const title = raw.trim();
  if (!title || title.length > PATH_TITLE_MAX_LENGTH) {
    throw new AppError(`路径标题需为 1-${PATH_TITLE_MAX_LENGTH} 个字符`, {
      status: 400,
      code: PATH_USER_ACTION_ERRORS.titleInvalid,
    });
  }
  return title;
}

/**
 * 更新一条归属当前用户的路径。
 * 状态边界：
 * - archived 路径是终态（用户侧无恢复入口）：一律 409 PATH_ARCHIVED；
 * - generating 路径的标题会被生成收尾覆盖、归档会与后台 run 竞争：只允许置顶，
 *   重命名/归档返回 409 PATH_GENERATING_BUSY；
 * - archived:false 不支持（防止用户自行恢复管理员下线内容）；
 * - archived:true 不允许与 title/pinned 同请求（归档即清置顶，语义单一）。
 */
export async function updateLearningPathForUser(
  pathId: string,
  userId: string,
  input: UpdateLearningPathInput
): Promise<UpdatedLearningPathSummary> {
  if (input.archived === false) {
    throw new AppError('暂不支持取消归档或恢复已归档的路径', {
      status: 400,
      code: PATH_USER_ACTION_ERRORS.restoreUnsupported,
    });
  }
  const wantsTitle = input.title !== undefined;
  const wantsArchive = input.archived === true;
  const wantsPin = input.pinned !== undefined;
  const title = wantsTitle ? normalizeTitle(input.title as string) : undefined;
  if (wantsArchive && (wantsTitle || wantsPin)) {
    throw new AppError('归档时不能同时修改标题或置顶状态', {
      status: 400,
      code: PATH_USER_ACTION_ERRORS.archiveConflict,
    });
  }

  return withTransaction(async (tx) => {
      const path = await tx.learning_paths.findUnique({
        where: { id: pathId },
        select: { id: true, userId: true, status: true, pinnedAt: true },
      });
      if (!path) throw new NotFoundError('学习路径不存在');
      if (path.userId !== userId) throw new ForbiddenError('无权修改此学习路径');
      if (path.status === 'archived') {
        throw new AppError('已归档的路径不可修改', {
          status: 409,
          code: PATH_USER_ACTION_ERRORS.archived,
        });
      }
      if (path.status === 'generating' && (wantsTitle || wantsArchive)) {
        throw new AppError(
          wantsArchive ? '路径正在生成中，生成完成后才能归档' : '路径正在生成中，生成完成后才能重命名',
          { status: 409, code: PATH_USER_ACTION_ERRORS.generating }
        );
      }

      const now = new Date();
      const data: Prisma.learning_pathsUpdateInput = { updatedAt: now };
      if (wantsArchive) {
        data.status = 'archived';
        data.pinnedAt = null;
      } else {
        if (title !== undefined) {
          data.title = title;
          data.name = title;
        }
        if (wantsPin) {
          // 重复置顶保持原 pinnedAt（幂等，不改变已置顶卡之间的相对顺序）；取消置顶清空。
          if (input.pinned === true) {
            if (path.pinnedAt === null) data.pinnedAt = now;
          } else {
            data.pinnedAt = null;
          }
        }
      }

      const updated = await tx.learning_paths.update({
        where: { id: pathId },
        data,
        select: UPDATED_PATH_SELECT,
      });
      logger.info('学习路径用户级更新', {
        pathId,
        userId,
        action: wantsArchive ? 'archive' : (wantsTitle ? 'rename' : 'pin'),
        pinned: updated.pinnedAt !== null,
        status: updated.status,
      });
      return updated;
  }, { label: 'learning.pathUserActions.update' });
}
