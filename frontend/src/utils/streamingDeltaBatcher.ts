// SSE delta 批处理：把连续到达的文本合并为每帧（或 50ms 兜底）一次回调，
// 让流式气泡既能实时上屏，又不为每个网络 chunk 触发整页重渲染。
export interface StreamingDeltaBatcher {
  push: (delta: string) => void;
  flush: () => void;
  reset: () => void;
}

export function createStreamingDeltaBatcher(apply: (delta: string) => void, fallbackMs = 50): StreamingDeltaBatcher {
  let pending = '';
  let hasStreamed = false;
  let frame = 0;
  let frameIsRaf = false;

  const cancel = () => {
    if (!frame) return;
    if (frameIsRaf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
    else window.clearTimeout(frame);
    frame = 0;
  };

  const flush = () => {
    cancel();
    if (!pending) return;
    const chunk = pending;
    pending = '';
    apply(chunk);
  };

  const schedule = () => {
    if (frame) return;
    const run = () => {
      frame = 0;
      flush();
    };
    if (typeof requestAnimationFrame === 'function') {
      frameIsRaf = true;
      frame = requestAnimationFrame(run);
    } else {
      frameIsRaf = false;
      frame = window.setTimeout(run, fallbackMs);
    }
  };

  return {
    push(delta) {
      if (!delta) return;
      pending += delta;
      if (!hasStreamed) {
        hasStreamed = true;
        flush();
      } else {
        schedule();
      }
    },
    flush,
    reset() {
      cancel();
      pending = '';
      hasStreamed = false;
    },
  };
}
