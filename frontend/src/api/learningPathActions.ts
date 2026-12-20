// 路径卡片用户级操作 API（重命名 / 置顶 / 归档）：独立小模块，避免继续撑大 api/learning.ts（500 行预算）。
import api from '../utils/api';

export interface UpdateLearningPathPayload {
  title?: string;
  pinned?: boolean;
  archived?: boolean;
}

export interface LearningPathPatchResult {
  id: string;
  title: string;
  name?: string | null;
  status: string;
  pinnedAt: string | null;
  updatedAt: string;
}

/** PATCH /learning/paths/:pathId → 更新后的最小路径摘要（user 客户端已解包 { success, data, message }）。 */
export async function updateLearningPath(
  pathId: string,
  payload: UpdateLearningPathPayload,
): Promise<LearningPathPatchResult> {
  const response = await api.patch(`/learning/paths/${pathId}`, payload);
  return response?.data as LearningPathPatchResult;
}
