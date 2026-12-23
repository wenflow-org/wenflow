/**
 * 虚拟实验室（virtual-lab）域开关（Phase 4.2）。
 *
 * `ENABLE_VIRTUAL_LAB` 是该域的唯一挂载入口：
 * - 缺省 / 空值 → 开启（与现网行为一致，避免升级后功能静默消失）；
 * - 显式关闭值（false/0/off/no/disabled）→ 路由不挂载、调度器不启动、启动恢复不执行；
 * - 其余未知值 → 按缺省处理（开启），只认显式关闭，避免拼写错误把域意外关掉。
 *
 * 只解析环境变量，不读取数据库、不产生副作用，便于在 bootstrap 最早期调用。
 */

const DISABLED_VALUES: ReadonlySet<string> = new Set(['false', '0', 'off', 'no', 'disabled']);

/**
 * 解析 `ENABLE_VIRTUAL_LAB` 的原始值。
 * 缺省（undefined / null / 空白）返回 true；仅显式关闭值返回 false。
 */
export function parseVirtualLabEnabled(raw: string | null | undefined): boolean {
  if (raw === null || raw === undefined) return true;
  const normalized = raw.trim().toLowerCase();
  if (normalized === '') return true;
  return !DISABLED_VALUES.has(normalized);
}

/** 当前进程的虚拟实验室域是否启用。每次调用都读取 env，方便测试与运行时诊断。 */
export function isVirtualLabEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return parseVirtualLabEnabled(env.ENABLE_VIRTUAL_LAB);
}
