/**
 * 兼容层：实现已下沉 `core/simulation-clock-resolver`（2026-12-16 结构治理）。
 * 既有模块/测试仍可从本路径引用；services 侧应直接引用 core。
 *
 * 黑盒轨（blackbox-api）强制不绑定模拟钟（#172-5b）：其时间戳/证据一律取真实墙钟，
 * 即使全局 dateSimulation 或画像级时钟已开启，会话级入口也必须返回 null，
 * 避免同一会话出现「模拟日 / 真实日」两套口径（A3-06）。
 */
import { resolveSessionSimulatedNow as resolveCoreSessionSimulatedNow } from '../../../core/simulation-clock-resolver';
import { safeJsonParse } from '../../../utils/safe-json';
import { getVirtualSessionMode } from '../session-mode';

export { resolveUserSimulatedNow } from '../../../core/simulation-clock-resolver';

export async function resolveSessionSimulatedNow(
  session: { stageResults: string | null; createdAt: Date },
  profile?: { profile: string | null } | null,
): Promise<Date | null> {
  try {
    const stageResults = safeJsonParse<Record<string, unknown>>(session.stageResults ?? null, {});
    if (getVirtualSessionMode(stageResults) === 'blackbox-api') return null;
  } catch {
    // 解析失败时仍交给 core 的 try/catch 统一兜底
  }
  return resolveCoreSessionSimulatedNow(session, profile);
}
