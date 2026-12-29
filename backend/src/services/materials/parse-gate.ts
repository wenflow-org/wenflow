/**
 * 资料解析并发闸门（单进程内，单实例部署下即全局上限）。
 *
 * 背景：officeparser 是进程内 CPU/内存密集解析（超时已 abort，但 PDF 单页炸弹等仍会占用一段时间）。
 * 用户上传路由原先自持一份 `activeMaterialParses` 计数器；专题包上传/导入/本地目录/MCP 同步
 * 也走同一个解析器，却没有任何闸门，多个请求并发时可把内存与事件循环打满。
 *
 * 这里把计数器抽成共享模块：所有入口共用同一份上限，超限立即抛 429（与用户上传同口径，
 * 不在进程内排队堆内存）。测试可用 `resetMaterialParseGateForTests` 复位。
 */
export const MAX_CONCURRENT_MATERIAL_PARSES = 2;

let activeMaterialParses = 0;

/** 解析闸门占用中的错误：带 status/code，走统一错误信封映射为 429 MATERIAL_PARSE_BUSY。 */
export class MaterialParseBusyError extends Error {
  readonly status = 429;
  readonly code = 'MATERIAL_PARSE_BUSY';

  constructor(message = '资料解析任务较多，请稍后重试') {
    super(message);
    this.name = 'MaterialParseBusyError';
  }
}

export function getActiveMaterialParseCount(): number {
  return activeMaterialParses;
}

export function isMaterialParseBusy(): boolean {
  return activeMaterialParses >= MAX_CONCURRENT_MATERIAL_PARSES;
}

/** 非阻塞占用一个解析槽位；已满返回 false（调用方据此返回 429）。 */
export function tryAcquireMaterialParseSlot(): boolean {
  if (activeMaterialParses >= MAX_CONCURRENT_MATERIAL_PARSES) return false;
  activeMaterialParses += 1;
  return true;
}

/** 释放一个解析槽位（幂等保护：不会减到负数）。 */
export function releaseMaterialParseSlot(): void {
  activeMaterialParses = Math.max(0, activeMaterialParses - 1);
}

/** 占用槽位执行一次解析任务；任务结束（含抛错）必定释放。 */
export async function withMaterialParseSlot<T>(run: () => Promise<T>): Promise<T> {
  if (!tryAcquireMaterialParseSlot()) throw new MaterialParseBusyError();
  try {
    return await run();
  } finally {
    releaseMaterialParseSlot();
  }
}

/** 测试专用：清空计数，避免用例之间互相污染。 */
export function resetMaterialParseGateForTests(): void {
  activeMaterialParses = 0;
}
