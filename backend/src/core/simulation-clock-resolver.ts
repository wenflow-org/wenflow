/**
 * 实例级「当前模拟钟时刻」解析（core 公共 helper，夜间审计 M-15）
 *
 * 背景：模拟钟 AsyncLocalStorage（simulation-clock-context）此前只绑在两个 HTTP 入口
 * ——assisted-shared 的 runAssistedSessionMutationWithSimClock 与 advance-day 的 runTasks
 * 分支——后台执行链（autopilot 执行主体、outbox 消费者）里的写入点 simulatedNowOr()
 * 恒回落真实墙钟，同一张 memory_traces 出现双钟口径（M-15）。
 *
 * 2026-12-16 结构治理：从 `modules/virtual-lab/services/simulation-clock-resolver` 下沉到
 * core，使 services（learner 消费者）不必反向依赖 modules/virtual-lab；会话级 clock >
 * 画像级 clock > 全局 settings 的解析链与预期零变化，未启用/解析失败一律返回 null。
 */
import prisma from '../config/database';
import { logger } from '../utils/logger';
import { safeJsonParse } from '../utils/safe-json';
import { resolveSimulationClock } from './simulation-clock';
import { getVirtualLabSettings, DEFAULT_VIRTUAL_LAB_SETTINGS } from './virtual-lab-settings';

async function resolveSimulatedNowFromParts(parts: {
  stageResultsClock: unknown;
  profileClock: unknown;
  sessionCreatedAt: Date;
}): Promise<Date | null> {
  const settings = await getVirtualLabSettings().catch(() => ({ ...DEFAULT_VIRTUAL_LAB_SETTINGS }));
  const clock = resolveSimulationClock({
    stageResultsClock: (parts.stageResultsClock ?? null) as Parameters<typeof resolveSimulationClock>[0]['stageResultsClock'],
    profileClock: (parts.profileClock ?? null) as Parameters<typeof resolveSimulationClock>[0]['profileClock'],
    settings: settings.dateSimulation,
    sessionCreatedAt: parts.sessionCreatedAt,
  });
  if (!clock.enabled) return null;
  const asOf = new Date(clock.simulatedNow);
  return Number.isNaN(asOf.getTime()) ? null : asOf;
}

/**
 * 会话执行入口用（如 autopilot execute）：从虚拟会话行（+可选画像行）解析该会话当前
 * 模拟时刻。会话行自身就是时钟锚点，比按画像回查最近会话更准。
 */
export async function resolveSessionSimulatedNow(
  session: { stageResults: string | null; createdAt: Date },
  profile?: { profile: string | null } | null,
): Promise<Date | null> {
  try {
    const stageResults = safeJsonParse<Record<string, unknown>>(session.stageResults ?? null, {});
    const profileData = profile
      ? safeJsonParse<Record<string, unknown>>(profile.profile ?? null, {})
      : {};
    return await resolveSimulatedNowFromParts({
      stageResultsClock: stageResults?.simulationClock ?? null,
      profileClock: profileData?.simulationClock ?? null,
      sessionCreatedAt: session.createdAt,
    });
  } catch (error) {
    logger.warn('[simulation-clock] 会话模拟钟解析失败（回退真实墙钟）', {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/**
 * 后台消费者用（如 review:completed 消费者）：按 VL 实例（userId）当前模拟时刻解析。
 * 与 modules/virtual-lab/routes/virtual-learners.projections.ts resolveInstanceSimulatedNow 同链路：
 * 画像级最近一条会话作会话级时钟锚点（会话级 clock > 画像级 > 全局 settings）。
 * 非 VL 用户 / 未启用日期模拟 / 解析失败 → null（调用方维持真实墙钟，行为零变化）。
 */
export async function resolveUserSimulatedNow(userId: string): Promise<Date | null> {
  try {
    const profile = await prisma.virtual_learner_profiles.findUnique({
      where: { userId },
      select: { id: true, profile: true, createdAt: true },
    });
    if (!profile) return null;
    const latest = await prisma.virtual_sessions.findFirst({
      where: { virtualProfileId: profile.id },
      orderBy: { updatedAt: 'desc' },
      select: { id: true, stageResults: true, createdAt: true },
    }).catch(() => null);
    const stageResults = safeJsonParse<Record<string, unknown>>(latest?.stageResults ?? null, {});
    const profileData = safeJsonParse<Record<string, unknown>>(profile.profile ?? null, {});
    return await resolveSimulatedNowFromParts({
      stageResultsClock: stageResults?.simulationClock ?? null,
      profileClock: profileData?.simulationClock ?? null,
      sessionCreatedAt: latest?.createdAt ?? profile.createdAt,
    });
  } catch (error) {
    logger.warn('[simulation-clock] 实例模拟钟解析失败（回退真实墙钟）', {
      userId,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}
