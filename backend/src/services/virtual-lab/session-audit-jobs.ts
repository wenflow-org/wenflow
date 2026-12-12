/**
 * 会话评审后台任务状态（2026-12-12）。
 *
 * 双评估是 1–4 分钟的同步调用；页面一关就会中断（前端轮询需要知道任务还在不在）。
 * 状态放进程内存：管理台单实例运行，任务完成后的真源仍是虚拟会话里落库的报告；
 * 进程重启丢状态时，状态接口回落到「有没有报告」，不会误报运行中。
 */
export type AuditJobState = 'running' | 'done' | 'failed';

export interface AuditJob {
  status: AuditJobState;
  startedAt: number;
  finishedAt: number | null;
  error: string | null;
}

const JOB_TTL_MS = 15 * 60 * 1000;
const jobs = new Map<string, AuditJob>();

function prune(now = Date.now()): void {
  for (const [id, job] of jobs) {
    if (job.status !== 'running' && job.finishedAt && now - job.finishedAt > JOB_TTL_MS) {
      jobs.delete(id);
    }
  }
}

/** 开始一轮；已有 running 时返回 false（调用方直接回 202，避免重复计费）。 */
export function beginAuditJob(sessionId: string, now = Date.now()): boolean {
  prune(now);
  const current = jobs.get(sessionId);
  if (current?.status === 'running') return false;
  jobs.set(sessionId, { status: 'running', startedAt: now, finishedAt: null, error: null });
  return true;
}

export function finishAuditJob(sessionId: string, error?: string | null, now = Date.now()): void {
  const current = jobs.get(sessionId);
  jobs.set(sessionId, {
    status: error ? 'failed' : 'done',
    startedAt: current?.startedAt ?? now,
    finishedAt: now,
    error: error || null,
  });
}

export function readAuditJob(sessionId: string, now = Date.now()): AuditJob | null {
  prune(now);
  const job = jobs.get(sessionId);
  return job ? { ...job } : null;
}

/** 仅测试用：清空进程内状态。 */
export function resetAuditJobsForTest(): void {
  jobs.clear();
}
