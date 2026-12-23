import { ACHIEVEMENTS, type AchievementDefinition } from './achievement-system';

/**
 * 成就改名后的旧标题兼容（2026-12-16，C 端去游戏化）。
 *
 * 五个成就只改了展示名，id / type / requirement / xpReward 不变；历史 achievements 行
 * 仍是旧 title（通常 id 仍是 ach_${userId}_${achievementId}）。这里在读取、判重、计数时
 * 把旧 title 当作同一成就的别名，避免：
 *  - 旧解锁记录被当成未解锁（earnedAt 丢失）；
 *  - checkAndUnlockAchievements / 手动发放把旧记录当新成就再发一次 XP；
 *  - 管理端 /definitions 的 unlockCount 漏算旧名记录。
 * 只做读取路径归一，不迁移数据库（旧行保留原 title 与 earnedAt）。
 */
export const LEGACY_ACHIEVEMENT_TITLES: Readonly<Record<string, readonly string[]>> = {
  task_50: ['学习达人'],
  streak_30: ['月度冠军'],
  ktl_5: ['知识小成'],
  ktl_7: ['知识大成'],
  ktl_9: ['知识宗师'],
};

/**
 * 旧分类兼容（2026-12-21）：『速成高手』原挂在 mastery（掌握）下，现归入 efficiency
 * （学习效率）。历史解锁记录的 type 仍是 mastery，读取归一 / 判重 / 计数时把旧分类
 * 当作同一成就的别名，避免旧记录被当成未解锁或漏计。
 */
export const LEGACY_ACHIEVEMENT_TYPES: Readonly<Record<string, readonly string[]>> = {
  speed_learner: ['mastery'],
};

/** 成就解锁记录的稳定主键（历史与现在的写入都用它）。 */
export function achievementRecordId(userId: string, achievementId: string): string {
  return `ach_${userId}_${achievementId}`;
}

/** 当前名 + 历史旧名（去重；当前名永远在首位）。 */
export function achievementTitleAliases(
  achievement: Pick<AchievementDefinition, 'id' | 'name'>
): string[] {
  const legacy = LEGACY_ACHIEVEMENT_TITLES[achievement.id] ?? [];
  return [achievement.name, ...legacy.filter((title) => title !== achievement.name)];
}

/** 当前分类 + 历史旧分类（去重；当前分类永远在首位）。 */
export function achievementTypeAliases(
  achievement: Pick<AchievementDefinition, 'id' | 'type'>
): string[] {
  const legacy = LEGACY_ACHIEVEMENT_TYPES[achievement.id] ?? [];
  return [achievement.type, ...legacy.filter((type) => type !== achievement.type)];
}

/** 按 type + title（含旧名别名）找到当前成就定义；找不到返回 undefined。 */
export function resolveAchievementDefinitionByRecord(
  type: string | null | undefined,
  title: string
): AchievementDefinition | undefined {
  return ACHIEVEMENTS.find(
    (achievement) =>
      (type == null || achievementTypeAliases(achievement).includes(type)) &&
      achievementTitleAliases(achievement).includes(title)
  );
}

/** 管理端解锁记录展示：旧 title 归一为当前规范名；不认识的 title 原样返回。 */
export function canonicalAchievementTitle(type: string | null | undefined, title: string): string {
  return resolveAchievementDefinitionByRecord(type, title)?.name ?? title;
}

/**
 * 管理端解锁记录展示：旧分类归一为当前定义的分类。
 * 典型：『速成高手』历史行 type=mastery，现定义归 efficiency；否则记录表仍显示
 * 「知识掌握」+ 大脑图标（与定义表的「学习效率」+ 仪表盘图标打架）。其它 mastery 不受影响。
 */
export function canonicalAchievementType(type: string | null | undefined, title: string): string {
  return resolveAchievementDefinitionByRecord(type, title)?.type ?? type ?? '';
}

/**
 * 成就图标只接受可渲染的图片 URL/绝对路径。
 * 2026-12-21：历史 achievements.iconUrl 有 emoji（旧定义 icon 直接落库）；
 * 前端 `<img :src>` 把 emoji 当 URL 请求 → 破图。读取/写入两侧统一清洗，
 * 非 URL 返回 null，由前端 AchIcon 色块线性图标兜底。
 */
export function renderableAchievementIconUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const url = value.trim();
  if (!url) return null;
  if (/^(https?:\/\/|\/(?!\/)|data:image\/)/i.test(url)) return url;
  return null;
}

/** 一条解锁记录是否属于该成就：优先稳定记录 id，再按 type + 当前名/旧名匹配。 */
export function recordMatchesAchievement(
  record: { id?: string | null; type?: string | null; title?: string | null },
  definition: Pick<AchievementDefinition, 'id' | 'type' | 'name'>,
  userId?: string
): boolean {
  if (userId && record.id === achievementRecordId(userId, definition.id)) return true;
  if (!achievementTypeAliases(definition).includes(record.type ?? '')) return false;
  return achievementTitleAliases(definition).includes(record.title ?? '');
}

/** 在一批用户解锁记录里定位成就对应行：优先稳定 id，再按 type + 当前名/旧名。 */
export function findAchievementRecordForDefinition<
  T extends { id: string; type?: string | null; title?: string | null }
>(
  records: readonly T[],
  userId: string,
  definition: Pick<AchievementDefinition, 'id' | 'type' | 'name'>
): T | undefined {
  const stableId = achievementRecordId(userId, definition.id);
  const byStableId = records.find((record) => record.id === stableId);
  if (byStableId) return byStableId;
  return records.find((record) => recordMatchesAchievement(record, definition, userId));
}

/** 管理端 /definitions：把 groupBy(type,title) 的计数归到当前定义 id（旧名算给新定义）。 */
export function countUnlocksByDefinition(
  groups: ReadonlyArray<{
    type: string | null;
    title: string;
    _count: { _all?: number | null };
  }>
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const group of groups) {
    const definition = resolveAchievementDefinitionByRecord(group.type, group.title);
    if (!definition) continue;
    counts.set(definition.id, (counts.get(definition.id) ?? 0) + (group._count._all ?? 0));
  }
  return counts;
}
