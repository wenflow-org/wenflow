import { logger } from '../../utils/logger';
import { getRequestContext, requestContextStorage } from '../../gateway/api-gateway/context';

export class BackgroundTaskRejectedError extends Error {
  readonly code = 'BACKGROUND_TASK_TRACKER_DRAINING';

  constructor(readonly taskName: string) {
    super(`服务正在关闭，拒绝启动后台任务：${taskName}`);
    this.name = 'BackgroundTaskRejectedError';
  }
}

export class BackgroundTaskTracker {
  private accepting = true;
  private inFlight = new Set<Promise<void>>();

  isAccepting(): boolean {
    return this.accepting;
  }

  track<T>(name: string, task: () => Promise<T>): Promise<T> {
    if (!this.accepting) return Promise.reject(new BackgroundTaskRejectedError(name));

    let operation: Promise<T>;
    try {
      operation = Promise.resolve(task());
    } catch (error) {
      operation = Promise.reject(error);
    }

    const settlement: Promise<void> = operation.then(() => undefined, () => undefined).finally(() => {
      this.inFlight.delete(settlement);
    });
    this.inFlight.add(settlement);
    return operation;
  }

  async drain(): Promise<void> {
    this.accepting = false;
    while (this.inFlight.size > 0) {
      await Promise.allSettled([...this.inFlight]);
    }
  }
}

export const backgroundTaskTracker = new BackgroundTaskTracker();

export function runBackgroundTask<T>(
  name: string,
  task: () => Promise<T>,
  context: Record<string, unknown> = {},
  /** 显式 context 覆盖：调度器发起的后台任务没有请求上下文可继承，
   *  由调用方按任务归属补关键字段（如虚拟学习者路径补 sourceEntry:'simulation'，
   *  让出站 LLM 调用计入 VL RPM 通道）。覆盖优先于继承。 */
  contextOverride: Record<string, unknown> = {}
): void {
  void startBackgroundTask(name, task, context, contextOverride).catch(error => {
    if (error instanceof BackgroundTaskRejectedError) {
      logger.info('[background-task] rejected while draining', { name, ...context });
      return;
    }
    logger.warn('[background-task] failed', {
      name,
      ...context,
      error: error instanceof Error ? error.message : String(error)
    });
  });
}

/**
 * 需要自己观察结果的启动入口（2026-12-12 会话评审后台化）：
 * 与 runBackgroundTask 同样脱离请求 abortSignal，但不吞异常——调用方负责把
 * 成功/失败写进任务状态（如轮询接口）。
 */
export function startBackgroundTask<T>(
  name: string,
  task: () => Promise<T>,
  context: Record<string, unknown> = {},
  contextOverride: Record<string, unknown> = {}
): Promise<T> {
  // 后台任务脱离请求级 abortSignal 与 streamRequest：acp-context 中间件会在 HTTP 连接关闭时
  // abort 请求上下文，若后台任务继承该信号，连接一关（响应结束、页面跳转）
  // 进行中的 LLM 调用就会被取消（"API request canceled"）；同时避免误消费父 SSE 流。
  // 保留 traceId/userId 等溯源字段。
  const {
    abortSignal: _detachedAbortSignal,
    streamRequest: _detachedStreamRequest,
    ...detachedContext
  } = getRequestContext();
  const mergedContext = { ...detachedContext, ...contextOverride };
  return backgroundTaskTracker.track(name, () => requestContextStorage.run(mergedContext, task));
}
