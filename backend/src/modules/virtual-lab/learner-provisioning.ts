/**
 * 虚拟学习者创建/身份生成/故事生成的共享工厂
 *
 * 职责（从 batch-job / batch-experiment / routes 三处重复逻辑提取）：
 * 1. 创建 users + virtual_learner_profiles 骨架
 * 2. 兜底补全 personaSeed（scenario designer 必填字段）
 * 3. 调 persona designer 生成人设并写回 profile
 * 4. 调 scenario designer 生成故事并写回 storyPool
 *
 * 不含：
 * - builtin-learners/seeder（presetKey 幂等、特殊 email，保持独立）
 * - routes 的 draft-profile（返回结果不写库，由前端 PUT，不在此收敛）
 */
import { randomUUID as uuid } from 'node:crypto';
import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { prisma } from '../../config/database';
import { executeSkill } from '../../skills';
import { virtualLearnerPersonaDesignerDefinition } from '../../skills/simulation-persona-designer';
import { virtualLearnerScenarioDesignerDefinition } from '../../skills/simulation-scenario-designer';
import { ensureCardKey } from './services/card-import.service';
import { buildSamplingDirectives, type SamplingDirectives } from './learner-sampling';
import { logger } from '../../utils/logger';

// -------------------------------------------------------
// 1. 创建学习者（users + profile）
// -------------------------------------------------------

export interface ProvisionInput {
  name: string;
  learningGoal?: string;
  knowledgeLevel?: string;
  profile?: Record<string, unknown>;
  knownConcepts?: string[];
  struggleConcepts?: string[];
  personalityTraits?: Record<string, unknown>;
  tags?: string[];
  notes?: string;
}

export interface ProvisionResult {
  userId: string;
  profileId: string;
  email: string;
}

export async function provisionVirtualProfile(input: ProvisionInput): Promise<ProvisionResult> {
  const email = `virtual_${uuid().substring(0, 8)}@test.local`;
  const hashedPassword = await bcrypt.hash(randomBytes(32).toString('hex'), 10);

  const user = await prisma.users.create({
    data: {
      id: uuid(),
      email,
      name: input.name,
      password: hashedPassword,
      role: 'user',
      currentLevel: input.knowledgeLevel || 'beginner',
      isAdmin: false,
      isVirtualLearner: true,
      updatedAt: new Date(),
    },
  });

  const profileId = uuid();
  // 批量创建的自建卡同样要带 cardKey（没有 key 的卡会被「导出卡库」静默跳过）
  const profileWithCardKey = ensureCardKey(input.profile || {}, profileId, input.tags || []);
  const profile = await prisma.virtual_learner_profiles.create({
    data: {
      id: profileId,
      userId: user.id,
      profile: JSON.stringify(profileWithCardKey),
      learningGoal: input.learningGoal || '',
      knowledgeLevel: input.knowledgeLevel || 'beginner',
      knownConcepts: input.knownConcepts ? JSON.stringify(input.knownConcepts) : null,
      struggleConcepts: input.struggleConcepts ? JSON.stringify(input.struggleConcepts) : null,
      simulationTemperature: 0.8,
      personalityTraits: input.personalityTraits ? JSON.stringify(input.personalityTraits) : null,
      tags: input.tags ? JSON.stringify(input.tags) : null,
      notes: input.notes || null,
    },
  });

  logger.info('[learner-provisioning] profile created', {
    userId: user.id,
    email,
    name: input.name,
  });

  return { userId: user.id, profileId: profile.id, email };
}

// -------------------------------------------------------
// 2. Persona seed 兜底补全（scenario designer 必填字段）
// -------------------------------------------------------
// 从 routes L1064-1073 / batch-job L320-329 提取，消除重复

export function ensurePersonaFallbacks(
  profileData: Record<string, unknown>,
  learningGoal?: string,
): Record<string, unknown> {
  const seed = { ...profileData };

  if (!String(seed.education || '').trim()) seed.education = learningGoal ? '在职学习' : '自学';
  if (!['reading', 'watching', 'doing', 'listening'].includes(String(seed.learningStyle || ''))) seed.learningStyle = 'doing';
  if (!Number.isFinite(Number(seed.age))) seed.age = 28;
  if (!Array.isArray(seed.knownConcepts) || !seed.knownConcepts.length) seed.knownConcepts = ['基础概念'];
  if (!Array.isArray(seed.struggleConcepts) || !seed.struggleConcepts.length) seed.struggleConcepts = ['方法不清晰'];
  if (!Array.isArray(seed.emotionalTriggers) || !seed.emotionalTriggers.length) seed.emotionalTriggers = ['遇到挫折'];
  if (!Array.isArray(seed.failurePatterns) || !seed.failurePatterns.length) seed.failurePatterns = ['半途而废'];
  if (!['career', 'interest', 'necessity', 'social'].includes(String(seed.motivationType || ''))) seed.motivationType = 'career';
  if (!['minimal', 'moderate', 'abundant'].includes(String(seed.availableTime || ''))) seed.availableTime = 'moderate';

  return seed;
}

// -------------------------------------------------------
// 3. 生成人设（persona designer）并写回 profile
// -------------------------------------------------------

export interface GeneratePersonaOptions {
  /** preferredLevels 透传（通常 null，seeder 传 profile.knowledgeLevel） */
  preferredLevels?: string[];
  /** 保留式调用：已有人设则跳过（batch-job 的 generatePersonaAndUpdate） */
  skipIfPresent?: boolean;
  /** 学生样本提示（batch-experiment / routes 的 student mode） */
  studentHints?: string[];
  /** batch 语义：要求 nameHint/background 完整，否则抛出（让调用方重试） */
  requireComplete?: boolean;
  /** 覆盖 existingPersonaSeed 的 nameHint（batch-job 传 name，此时 profile JSON 里可能没有） */
  existingNameHint?: string;
  /** 覆盖 existingPersonaSeed 的 background/notes（batch-job 传 cohort） */
  existingBackground?: string;
  /**
   * 分层采样坐标（C3，2026-11-21）：批量实验传入递增序号，由代码掷出
   * availableTime/techComfort/learningStyle/cognitiveLoadTolerance/motivationType 组合；
   * 不传时用随机序号（单次生成）。
   */
  samplingIndex?: number;
  /** 显式指定采样结果（优先级高于 samplingIndex；测试/回放用） */
  samplingDirectives?: SamplingDirectives;
  /** 是否强制传统学生样本（不传则由抽样序号决定） */
  sampleType?: 'student' | 'general';
}

export async function generateAndApplyPersona(
  profileId: string,
  opts: GeneratePersonaOptions = {},
): Promise<void> {
  const profile = await prisma.virtual_learner_profiles.findUnique({ where: { id: profileId } });
  if (!profile) throw new Error('学习者不存在');

  const profileData = JSON.parse(profile.profile || '{}') as Record<string, unknown>;
  if (opts.skipIfPresent && String(profileData.nameHint || '').trim() && String(profileData.background || '').trim()) {
    return; // 已有完整人设
  }

  // 合并：DB profile + 调用方覆盖（batch-job 传 nameHint/cohort）
  const existingPersonaSeed = {
    ...profileData,
    ...(opts.existingNameHint ? { nameHint: opts.existingNameHint, name: opts.existingNameHint } : {}),
    ...(opts.existingBackground ? { background: opts.existingBackground, notes: opts.existingBackground } : {}),
  };

  // C3（2026-11-21）：分层采样在代码里掷坐标；提示词只围绕坐标构造人物。
  const samplingDirectives = opts.samplingDirectives
    || buildSamplingDirectives(
      opts.samplingIndex ?? Math.floor(Math.random() * 12),
      { student: opts.sampleType === 'student' ? true : opts.sampleType === 'general' ? false : undefined }
    );

  const result = await executeSkill(virtualLearnerPersonaDesignerDefinition, {
    preferredLevels: opts.preferredLevels || (profile.knowledgeLevel ? [profile.knowledgeLevel] : undefined),
    existingPersonaSeed,
    samplingDirectives,
    // P2-26：键名必须是 recentPersonaHints——persona designer 只读该键（index.ts buildUserPayload），
    // 旧实现挂 recentScenarioHints 被静默丢弃，sampleType='student' 的批量实验指令永不生效。
    ...(opts.studentHints?.length ? { recentPersonaHints: opts.studentHints } : {}),
  });

  const resultRecord = result && typeof result === 'object' ? result as Record<string, unknown> : {};
  const rawPersonaSeed = resultRecord.personaSeed || resultRecord.profile || result;
  const personaSeed = rawPersonaSeed && typeof rawPersonaSeed === 'object'
    ? rawPersonaSeed as Record<string, unknown>
    : null;
  if (!personaSeed || !String(personaSeed.nameHint || '').trim()) {
    if (opts.requireComplete) {
      throw new Error('personaSeed 缺 nameHint/background，重试');
    }
    logger.warn('[learner-provisioning] persona generation failed or missing fields', { profileId });
    return; // 不阻断（batch-experiment 语义）
  }

  // nameHint 变了 → 同步 users.name。模板卡没有关联账号（userId 为空）：没有可同步的用户名，跳过即可。
  const linkedUserId = profile.userId;
  if (linkedUserId) {
    const userName = await prisma.users.findUnique({ where: { id: linkedUserId }, select: { name: true } });
    const nameFromSeed = String(personaSeed.name || personaSeed.nameHint || '').trim();
    if (nameFromSeed && userName && nameFromSeed !== userName.name) {
      await prisma.users.update({ where: { id: linkedUserId }, data: { name: nameFromSeed } }).catch(() => {});
    }
  }

  // A1（2026-11-21）：personalityTraits 是独立列，模拟器只读列。此前只写 profile JSON，
  // 导致生成的人设 trait 全部丢失、所有学习者退化成同一组默认值。
  const personaTraits = personaSeed.personalityTraits && typeof personaSeed.personalityTraits === 'object'
    ? personaSeed.personalityTraits
    : null;
  await prisma.virtual_learner_profiles.update({
    where: { id: profileId },
    data: {
      profile: JSON.stringify({ ...profileData, ...personaSeed }),
      ...(personaTraits ? { personalityTraits: JSON.stringify(personaTraits) } : {}),
    },
  });

  logger.info('[learner-provisioning] persona applied', { profileId, nameHint: String(personaSeed.nameHint || '').slice(0, 20) });
}

// -------------------------------------------------------
// 4. 生成故事（scenario designer）并写回 storyPool
// -------------------------------------------------------

export interface GenerateStoryOptions {
  /** 额外 hints（student 样本 / recent hints / learner memory） */
  extraHints?: string[];
  /** preferredMotivations 透传 */
  preferredMotivations?: string[];
  /** 已有故事池计数（日志用） */
  existingStoryCount?: number;
}

export async function generateAndApplyStory(
  profileId: string,
  opts: GenerateStoryOptions = {},
): Promise<boolean> {
  const profile = await prisma.virtual_learner_profiles.findUnique({ where: { id: profileId } });
  if (!profile) return false;

  const profileData = JSON.parse(profile.profile || '{}') as Record<string, unknown>;
  const existingStoryPool: Array<Record<string, unknown>> = Array.isArray(profileData.storyPool)
    ? profileData.storyPool as Array<Record<string, unknown>>
    : [];

  // 兜底补全（与 routes 和 batch-job 共用）
  const personaSeedForStory = ensurePersonaFallbacks(profileData, profile.learningGoal);

  const result = await executeSkill(virtualLearnerScenarioDesignerDefinition, {
    preferredMotivations: opts.preferredMotivations || (profileData.motivationType ? [profileData.motivationType] : undefined),
    recentScenarioHints: opts.extraHints || [],
    existingPersonaSeed: personaSeedForStory,
    existingStoryPool,
  });

  const resultRecord = result && typeof result === 'object' ? result as Record<string, unknown> : {};
  const outputRecord = resultRecord.output && typeof resultRecord.output === 'object'
    ? resultRecord.output as Record<string, unknown>
    : {};
  const rawStory = resultRecord.story ?? outputRecord.story;
  const newStory = rawStory && typeof rawStory === 'object' ? rawStory as Record<string, unknown> : null;
  if (!newStory) {
    logger.warn('[learner-provisioning] story generation returned no story', { profileId });
    return false;
  }

  /* 新故事一律从 pending 起（2026-12-05 走查）：模型输出里偶尔自带 status，
     直接展开会把刚生成、一次都没跑过的故事写成「已完成」，与故事行下方的
     「未运行」并排打架。status 是生命周期状态，只由本章生长/运行推进写入。 */
  const storyWithStatus = { ...newStory, status: 'pending' as const, createdAt: new Date().toISOString() };
  await prisma.virtual_learner_profiles.update({
    where: { id: profileId },
    data: {
      profile: JSON.stringify({
        ...profileData,
        storyPool: [...existingStoryPool, storyWithStatus],
      }),
    },
  });

  logger.info('[learner-provisioning] story applied', { profileId, title: String(newStory.title || '').slice(0, 30) });
  return true;
}
