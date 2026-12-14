/**
 * 路由策略：**用户自有 provider 优先**的技能集合（2026-12-14 从 `api-gateway/router.ts`
 * 抽出，Phase 4.2）。
 *
 * 这不是权限白名单：它不控制技能能不能被调用，只决定「当调用链从用户自有 provider
 * （user-provider / user-agent-override）起步时，该技能用谁的模型」。集合内的技能
 * 忽略 `skill_model_configs` 的模型绑定、走用户自己的 chatModel；集合外的技能绑定照常生效。
 *
 * 分组（2026-10-02 模型分组 A/B 拍板）：用户自有 provider 上仅这些技能用用户自己的模型
 * （agnes 组的 A/B 靶面 = 对话学生本尊：goal 阶段对话 + learn 阶段对话）；路径/评估/收尾链
 * 技能按 skill_model_configs 绑定走 ds（好 key、质量锚定——path 生成质量锚定整条学习路径）。
 *
 * 配置加载即校验（空串 / 重复直接 throw）：漏配、改名后残留的死条目、复制粘贴产生的重复项
 * 都是静默故障源，宁可在进程启动时炸掉也不让路由悄悄漂移。
 */

const USER_MODEL_PREFERRED_SKILLS_RAW = [
  'teaching-turn',
  'simulation-learn-turn',
  'simulation-epistemic-grounding',
  'teaching-peer-reinforcement',
  'profile-adaptive-copy',
  'profile-learning-predict',
  'simulation-goal-dialogue',
  // 2026-10-05：跑批把 ds 空出来（外部测试零影响）——这两条一并纳入用户模型优先集。
  // 只有「调用链从用户自有 provider 起步」（有 user-agent 绑定的上下文，跑批 admin 即此）
  // 才走用户模型；外部测试者无绑定 → 技能行 ds 照常生效。
  'goal-conversation',
  'teaching-opening',
  // 2026-10-10：teaching-wrapup 与上两条同境——绑定链上技能行 ds 落到无 ds 通道的分组
  //（实测「No available channel for deepseek-v4.1-flash under group 周卡」8/8 全灭，
  // wrapup 是链上唯一既被绑定又钉 ds 的环节，整晚 completed 课总结全退 fallback）。
  // 收口本就是学习对话链的一环，随链走用户模型；外部测试者无绑定不受影响。
  'teaching-wrapup',
] as const;

/** 校验并冻结技能列表：空串/空白串、重复项在模块加载时直接 throw。 */
function validateAndFreeze(skills: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  for (const skill of skills) {
    if (!skill.trim()) {
      throw new Error('USER_MODEL_PREFERRED_SKILLS 含空串或纯空白技能 id');
    }
    if (seen.has(skill)) {
      throw new Error(`USER_MODEL_PREFERRED_SKILLS 含重复技能 id：「${skill}」`);
    }
    seen.add(skill);
  }
  return Object.freeze([...skills]);
}

/** 用户自有 provider 上优先用用户自己模型的技能（顺序即历史分组顺序，勿随意重排）。 */
export const USER_MODEL_PREFERRED_SKILLS: readonly string[] = validateAndFreeze(
  USER_MODEL_PREFERRED_SKILLS_RAW
);

/** 供 O(1) 判定使用的只读集合。 */
export const USER_MODEL_PREFERRED_SKILL_SET: ReadonlySet<string> = new Set(
  USER_MODEL_PREFERRED_SKILLS
);

/** 该技能在用户自有 provider 链上是否应优先用用户模型（而非 skill_model_configs 绑定）。 */
export function shouldPreferUserModel(skillId: string): boolean {
  return USER_MODEL_PREFERRED_SKILL_SET.has(skillId);
}
