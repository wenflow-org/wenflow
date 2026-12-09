/**
 * 严格校验激活态清单 + 基线对账（纯函数，无 IO）。
 *
 * 背景（2026-12-09 P0 归因）：`skill-output-validator` 的严格 schema 路径是**按 skill 声明能力
 * opt-in** 的——core 文件只要把 enum / 嵌套 object 的子字段**结构化声明出来**（enumValues /
 * properties），编译限制里的 `enum-values-unavailable` / `object-properties-unavailable` 就会消失，
 * 该 skill 从「宽容校验」**静默翻成「严格校验」**。
 *
 * 这个翻转本身没有开关、没有日志、没有门禁：
 *   - 2026-12-07 `a57f3fc9b` 给 goal-conversation 补全结构化声明 → 阻塞性 limitation 6 → 0；
 *   - 同一天 goal 的结构化输出重试率 13% → 32%，两天后 22.9% 的既有口径继续成立；
 *   - 归因显示 74% 的失败尝试来自「声明形态与模型写法不一致」，不是模型能力问题。
 *
 * 因此把「哪些 skill 在严格路径上、为什么不在」固化成一份**显式认领的基线**：
 * 任何 skill 的激活态变化都必须更新基线并进 PR review，不允许再有一次静默翻转。
 */

export interface StrictActivationEntry {
  /** true = 当前走严格 schema 校验；false = 宽容路径 */
  active: boolean;
  /** 走宽容路径的原因（激活时为 []）。形如 `object-properties-unavailable:milestones` */
  blocking: string[];
}

export type StrictActivationInventory = Record<string, StrictActivationEntry>;

export interface StrictActivationDrift {
  skillId: string;
  from: StrictActivationEntry | null;
  to: StrictActivationEntry;
  kind: 'activated' | 'deactivated' | 'blocking-changed' | 'added' | 'removed';
}

function sameEntry(a: StrictActivationEntry | null, b: StrictActivationEntry | null): boolean {
  if (!a || !b) return a === b;
  if (a.active !== b.active) return false;
  const left = [...a.blocking].sort();
  const right = [...b.blocking].sort();
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

export function diffStrictActivation(
  baseline: StrictActivationInventory,
  current: StrictActivationInventory
): StrictActivationDrift[] {
  const drift: StrictActivationDrift[] = [];
  for (const [skillId, entry] of Object.entries(current)) {
    const base = baseline[skillId] ?? null;
    if (!base) {
      drift.push({ skillId, from: null, to: entry, kind: 'added' });
      continue;
    }
    if (sameEntry(base, entry)) continue;
    const kind: StrictActivationDrift['kind'] = base.active === entry.active
      ? 'blocking-changed'
      : entry.active
        ? 'activated'
        : 'deactivated';
    drift.push({ skillId, from: base, to: entry, kind });
  }
  for (const [skillId, entry] of Object.entries(baseline)) {
    if (!(skillId in current)) drift.push({ skillId, from: entry, to: { active: false, blocking: [] }, kind: 'removed' });
  }
  return drift.sort((a, b) => a.skillId.localeCompare(b.skillId));
}

/**
 * 翻转的影响面播报：激活（宽容→严格）是**风险方向**，它会让此前通过的输出突然开始失败重试。
 * 文案要直接告诉 reviewer 该看什么，而不是只说「清单变了」。
 */
export function formatStrictActivationDrift(drift: StrictActivationDrift[]): string[] {
  const lines: string[] = [];
  for (const item of drift) {
    if (item.kind === 'activated') {
      lines.push(
        `[激活] ${item.skillId}：宽容 → 严格。`
        + '该 skill 此前所有「写法与声明不一致」的输出都会开始触发整轮重试——'
        + '请确认 core 文件的字段声明与提示词正文已对齐（尤其是嵌套数组、可选对象、枚举）后再认领。',
      );
      continue;
    }
    if (item.kind === 'deactivated') {
      lines.push(
        `[回落] ${item.skillId}：严格 → 宽容（阻塞项：${item.to.blocking.join(', ') || '无'}）。`
        + '校验强度下降，请确认这是有意的（例如临时去掉结构化声明以止血）。',
      );
      continue;
    }
    if (item.kind === 'blocking-changed') {
      lines.push(
        `[阻塞项变化] ${item.skillId}：${item.from?.blocking.join(', ') || '无'} → ${item.to.blocking.join(', ') || '无'}。`,
      );
      continue;
    }
    if (item.kind === 'added') {
      lines.push(`[新增] ${item.skillId}：严格路径 ${item.to.active ? 'ON' : 'OFF'}。`);
      continue;
    }
    lines.push(`[移除] ${item.skillId}：core 文件已不存在或不再被扫描。`);
  }
  return lines;
}
