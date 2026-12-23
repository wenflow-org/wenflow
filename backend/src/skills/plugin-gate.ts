/**
 * 插件启停门（SSOT，2026-12-08）
 *
 * 停用插件 = 其成员 Skill 一律不执行。此前只有 `executeSkillWithResult` 内部判断，
 * 而 `Gateway.executeSkill`（管理端 test/trial 与 user-mcp 直调入口）绕过该门，
 * 导致「已停用插件」的 Skill 仍可被手动试跑。把判断收敛到这一个函数，
 * 两个分发点都调用它，新增成员 Skill 或新增入口都不会漏判。
 */
import { pluginIdOfSkill, pluginNameOf } from '../config/plugin-catalog';
import { getPluginStates } from '../services/plugins/plugin-states.service';

/** Skill 所属插件被停用时抛错；未登记插件的 Skill 直接放行。 */
export async function assertSkillPluginEnabled(skillId: string): Promise<void> {
  const pluginId = pluginIdOfSkill(skillId);
  if (!pluginId) return;
  const states = await getPluginStates();
  if (states[pluginId] === false) {
    const error = new Error(`插件「${pluginNameOf(pluginId)}」已停用，Skill「${skillId}」未执行`) as Error & { code: string };
    // 路由层据此回 409（策略拒绝）而不是 500（服务故障）。
    error.code = 'PLUGIN_DISABLED';
    throw error;
  }
}