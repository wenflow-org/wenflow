/**
 * 虚拟学习者画像只读查询（core 共享部分）。
 * 2026-12-16 结构治理：`findProfileById` 从 `modules/virtual-lab/services/virtual-learner-profile.repo`
 * 下沉，供 services（prompt-ops/simulated-eval-engine）直接引用 core，避免反向依赖 modules。
 */
import prisma from '../config/database';

export function findProfileById(id: string) {
  return prisma.virtual_learner_profiles.findUnique({ where: { id } });
}
