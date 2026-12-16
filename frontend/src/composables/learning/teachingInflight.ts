// 教学回合的在途消息留痕（sessionStorage）辅助（从 useTeachingSession.ts 抽出）。
import { sessionStorageSafe } from '@/utils/storage';

const INFLIGHT_KEY_PREFIX = 'wf.learn.inflight.';

export interface InflightMarker { text: string; revision: number; ts: number; key?: string; imageCount?: number }

export function markInflight(sessionId: string, text: string, revision: number, idempotencyKey: string, imageCount = 0) {
  try {
    sessionStorageSafe.setItem(INFLIGHT_KEY_PREFIX + sessionId, JSON.stringify({ text, revision, ts: Date.now(), key: idempotencyKey, imageCount } satisfies InflightMarker));
  } catch { /* 隐私模式/配额不足：留痕失败不阻断发送 */ }
}

export function clearInflight(sessionId: string) {
  try { sessionStorageSafe.removeItem(INFLIGHT_KEY_PREFIX + sessionId); } catch { /* ignore */ }
}

export function readInflight(sessionId: string): InflightMarker | null {
  try {
    const raw = sessionStorageSafe.getItem(INFLIGHT_KEY_PREFIX + sessionId);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as InflightMarker;
    return parsed && typeof parsed.text === 'string' ? parsed : null;
  } catch { return null; }
}
