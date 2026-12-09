/**
 * 危险开关启动硬门（2026-12-08）
 *
 * 背景：`doc/admin/ENVIRONMENT_VARIABLES.md` 登记了「可关闭安全/审计/质量门」的开关，
 * 但此前只是**文档约定**——生产环境把 `SKIP_PERMISSIONS_AUDIT=1` 写进 `.env` 就能静默关掉
 * 权限审计，没有任何东西拦。solo 项目尤其容易在排障时留下这类开关。
 *
 * 分两档，判据是「开启后是不是撤掉了一道已有的防线」：
 * - **阻断档**（{@link GUARD_WEAKENING_SWITCHES}）：撤掉防线。生产环境开启即拒绝启动。
 *   这类开关没有"应该在生产开着"的合理解释——留着只可能是调试忘了删。
 * - **提醒档**（{@link BEHAVIOR_SWITCHES}）：只切换实现/实验分支，不走旁路。
 *   生产允许开（灰度需要），但启动日志必须列出，避免"以为自己在跑默认实现"。
 *
 * 判据只认显式开启：`=1` / `=true`。留空、`=0`、`=false` 一律视为关闭。
 *
 * 明确排除（容易被误列进来）：
 * - `PROMPT_OVERRIDE` / `USE_COMPILED_PROMPT`：只在 `src/scripts/**` 读取，服务进程无消费者。
 * - `MATERIAL_FIT_GATE_FORCE` / `MATERIAL_QUALITY_GATE_FORCE`：只在测试运行时生效
 *   （`if (inTestRuntime && ... !== '1') return false`），生产设了也没有任何效果。
 */

export interface DangerSwitch {
  name: string;
  /** 开启后失去了什么（写进启动错误/告警文案，运维据此判断该不该删） */
  risk: string;
}

/** 生产环境开启即拒绝启动：这些开关的作用就是关掉某个既有防线。 */
export const GUARD_WEAKENING_SWITCHES: readonly DangerSwitch[] = [
  {
    name: 'SKIP_PERMISSIONS_AUDIT',
    risk: '跳过敏感存储权限审计（.env / 日志 / SQLite 文件权限不再校验）',
  },
  {
    name: 'WENFLOW_ALLOW_MULTI_INSTANCE',
    risk: '跳过单实例锁：限流与定时任务互斥失效，多实例写同一 SQLite 会互相踩',
  },
  {
    name: 'KC_PROMOTION_ALLOW_REAL',
    risk: '允许对真实用户执行概念晋升，直接改真实学习者的记忆数据',
  },
  {
    name: 'PATH_EVAL_BYPASS_GATES',
    risk: '路径产出绕过代码层质检门（范围/契约校验），供离线评测单独看 prompt 质量',
  },
  {
    name: 'SKILLS_FILE_DISABLED',
    risk: '跳过 skills.yaml 户口簿校验（规格里的单版回滚点，不得长期开着）',
  },
  {
    name: 'MATERIAL_QUALITY_GATE_DISABLED',
    risk: '关闭资料质量闸门，低质/转储类资料可入库并进入课堂',
  },
  {
    name: 'MATERIAL_FIT_GATE_DISABLED',
    risk: '关闭资料与目标的匹配闸门，不相关资料来源放行',
  },
  {
    name: 'MATERIAL_FIT_GATE_FAIL_OPEN',
    risk: '匹配闸门失败时放行（fail-open）：上游异常会静默变成「匹配通过」',
  },
  {
    name: 'MATERIAL_RERANK_GATE_DISABLED',
    risk: '关闭资料重排闸门，候选资料的排序校验不再执行',
  },
  {
    name: 'PROMPT_DEBUG_ENVELOPE',
    risk: '响应里附带 prompt 调试信封，等于把系统提示词下发给客户端',
  },
];

/**
 * 生产允许开启、但启动必须列出的行为开关。
 * 它们改变实现路径，不绕过校验——硬拒会误伤灰度，故只告警。
 */
export const BEHAVIOR_SWITCHES: readonly DangerSwitch[] = [
  { name: 'WENFLOW_TWO_STAGE_TEACHING', risk: '两阶段教学：先 reasoning 产 analysis，再 chat 产 reply' },
  { name: 'TEACHING_PRECHECK_DECISION', risk: '课堂前检改用决策模型（旧开关：1=on / 0=off，未设走 MODE）' },
  { name: 'TEACHING_PRECHECK_MODE', risk: '课堂前检模式：shadow（默认，只判定不注入）/ on（注入 controls.precheck）/ off' },
  { name: 'TEACHING_PRECHECK_PREFILTER_DISABLED', risk: '课堂前检跳过代码预过滤，全部交给模型判' },
  { name: 'TEACHING_PRECHECK_PREFILTER', risk: '课堂前检预筛：always（默认，每轮都判）/ hints（旧白名单，实测漏掉 84.7% 学员发言）' },
  { name: 'TEACHING_PRECHECK_MAX_ATTEMPTS', risk: '课堂前检单轮判定尝试次数（默认 shadow 2 / on 1）；提高会增加决策模型调用量' },
  { name: 'TEACHING_PRECHECK_RETRY_BACKOFF_MS', risk: '课堂前检重试退避基数（默认 600ms，按尝试次数线性放大）' },
  { name: 'TEACHING_ARGUMENT_TASK_DECISION', risk: '论证判别改用决策模型' },
  { name: 'RESPONSE_TRIAGE_DECISION', risk: '响应分诊改用决策模型' },
  { name: 'LOG_TRIAGE_DECISION_MODEL', risk: '日志归因指定决策模型' },
  { name: 'LOG_TRIAGE_DISABLED', risk: '日志归因整体停用，失败事件不再分类' },
  { name: 'DECISION_DISABLED', risk: '决策模型层整体停用，判定退回确定性兜底' },
  { name: 'MATERIAL_RANK_DECISION_DISABLED', risk: '资料排序停用决策模型判定' },
  { name: 'VIRTUAL_PATH_REVIEW_EXPERIMENT', risk: '路径评审走实验分支（仅虚拟学习者生效）' },
  { name: 'TEACHING_VISUAL_ENABLED', risk: '启用课堂配图生成（默认关闭，需额外视觉模型调用）' },
  { name: 'PROMPT_HOT_RELOAD', risk: '提示词文件改动直接热重载入库，绕过发布流程' },
  { name: 'ENABLE_RETIRED_ACCEPTANCE_EVIDENCE', risk: '重跑已退役的验收证据正则（每轮 44 条，纯开销）' },
];

/** 只有显式开启才算（留空 / 0 / false 一律关闭）。 */
export function isSwitchOn(value: string | undefined): boolean {
  if (value === undefined) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === '1' || normalized === 'true';
}

export interface DangerSwitchScan {
  /** 生产环境下会导致拒绝启动的开关 */
  blocking: DangerSwitch[];
  /** 生产环境下仅告警的行为开关 */
  behavioral: DangerSwitch[];
}

export function scanDangerSwitches(env: NodeJS.ProcessEnv = process.env): DangerSwitchScan {
  return {
    blocking: GUARD_WEAKENING_SWITCHES.filter((item) => isSwitchOn(env[item.name])),
    behavioral: BEHAVIOR_SWITCHES.filter((item) => isSwitchOn(env[item.name])),
  };
}

/**
 * 生产环境硬门：任一阻断档开关开启即抛错（`bootstrapEnvironment` 里 fail-fast）。
 * 非生产环境不阻断——本地调试正是这些开关的用途。
 *
 * @returns 命中的阻断档（非生产）与行为开关，供启动日志统一输出。
 */
export function assertDangerSwitchesSafe(
  env: NodeJS.ProcessEnv = process.env,
  nodeEnv: string | undefined = env.NODE_ENV
): DangerSwitchScan {
  const scan = scanDangerSwitches(env);
  if (nodeEnv !== 'production' || scan.blocking.length === 0) return scan;

  const lines = scan.blocking.map((item) => `  - ${item.name}=1：${item.risk}`);
  throw new Error(
    `生产环境检测到已关闭防线的高危开关，拒绝启动：\n${lines.join('\n')}\n`
    + '这些开关只用于本地调试与离线评测。请从 .env / 环境变量中删除后重启；'
    + '确需改变行为请改用正式配置项（管理端设置或 prompts/*.yaml）。'
  );
}
