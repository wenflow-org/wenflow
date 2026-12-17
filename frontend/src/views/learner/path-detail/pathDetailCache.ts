/**
 * 路径详情预取缓存（2026-12-17 用户走查「切换路径屏幕会闪烁一下」）。
 *
 * 路由守卫在离开旧页面前先调 prefetchPathDetail；详情页 setup/路由参数变化时 take 走它，
 * 首帧就有完整路径数据，避免整页 loading 先闪一下再换成内容。
 * - 只保留短短 15s：悬停预取 → 点击/守卫复用；过期自动丢弃，不长期保存旧数据；
 * - take 即删除：缓存只服务「这一次进入」，不会跨用户/跨很久复用；
 * - 同一路径并发只发一次 GET（hover 后马上点击不会双请求）。
 */
import { learningAPI } from '@/api/learning';
import type { PathDetailRecord } from './types';

const TTL_MS = 15_000;

interface PrefetchedPath {
  data: PathDetailRecord;
  at: number;
}

const entries = new Map<string, PrefetchedPath>();
const inflight = new Map<string, Promise<PathDetailRecord>>();

function freshEntry(id: string): PrefetchedPath | null {
  const entry = entries.get(id);
  if (!entry) return null;
  if (Date.now() - entry.at > TTL_MS) {
    entries.delete(id);
    return null;
  }
  return entry;
}

/** 只读查看（路由守卫判断是否还要发请求） */
export function peekPrefetchedPathDetail(id: string): PathDetailRecord | null {
  return freshEntry(id)?.data ?? null;
}

/** 详情页消费：取走即删，确保缓存只服务紧接着的这一次挂载。 */
export function takePrefetchedPathDetail(id: string): PathDetailRecord | null {
  const entry = freshEntry(id);
  if (!entry) return null;
  entries.delete(id);
  return entry.data;
}

/** 预取（hover / 路由守卫 / 点击均可调用）；同 id 并发复用同一个 Promise。 */
export function prefetchPathDetail(id: string): Promise<PathDetailRecord> {
  if (!id) return Promise.reject(new Error('missing path id'));
  const cached = freshEntry(id);
  if (cached) return Promise.resolve(cached.data);
  const pending = inflight.get(id);
  if (pending) return pending;
  let request!: Promise<PathDetailRecord>;
  request = learningAPI.getPathDetail(id)
    .then((data) => {
      const record = data as unknown as PathDetailRecord;
      entries.set(id, { data: record, at: Date.now() });
      return record;
    })
    .finally(() => {
      if (inflight.get(id) === request) inflight.delete(id);
    });
  inflight.set(id, request);
  return request;
}

/** 路由守卫用：等待预取最多 maxWaitMs；超时/失败不抛，保证导航继续。 */
export async function waitForPathDetailPrefetch(id: string, maxWaitMs = 1200): Promise<void> {
  if (!id) return;
  await new Promise<void>((resolve) => {
    const timer = window.setTimeout(resolve, maxWaitMs);
    prefetchPathDetail(id)
      .catch(() => null)
      .finally(() => {
        window.clearTimeout(timer);
        resolve();
      });
  });
}

/** 测试/登出清理用：不传 id 清空全部。 */
export function clearPathDetailPrefetch(id?: string): void {
  if (typeof id === 'string') {
    entries.delete(id);
    inflight.delete(id);
    return;
  }
  entries.clear();
  inflight.clear();
}
