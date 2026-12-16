import type { PhaseLane, RosterSkillLike, StageFlow } from './types'

/* ================= 业务相位分行（2026-12-09） =================
   9 步一字排开约 4100px，适配宽度只能压到 26%——卡题读不出来。
   按编排定义声明的 `step.phase` 折成若干行后，最宽一行通常只有 1–4 格，
   同样的视口能放大一倍多；「什么时候跑」也由行的位置直接表达。

   规则（都是显示层口径，不改编排文件）：
   - 连续同相位合并成一行；
   - **没有 phase 的步骤并入下一条有相位的行**（末尾则并入上一条），
     因为闸口胶囊、跨阶段引用这类步骤属于它后面那一段的业务时段；
   - 整条链都没有 phase → 返回空数组，调用方退回原来的单行扁平布局
     （01/02 的表现与改造前完全一致）。 */

export function buildPhaseLanes<T extends { phase?: string }>(steps: T[]): Array<PhaseLane<T>> {
  const lanes: Array<PhaseLane<T>> = []
  if (!steps.some((s) => s.phase)) return lanes
  let pending: T[] = []
  for (const s of steps) {
    if (!s.phase) {
      if (lanes.length) lanes[lanes.length - 1].steps.push(s)
      else pending.push(s)
      continue
    }
    const last = lanes[lanes.length - 1]
    if (last && last.phase === s.phase) last.steps.push(s)
    else {
      lanes.push({ phase: s.phase, steps: [...pending, s] })
      pending = []
    }
  }
  // 全是无相位步骤且排在最后：兜回上一条行，不丢卡（不另造一个「无相位」行）
  if (pending.length && lanes.length) lanes[lanes.length - 1].steps.push(...pending)
  return lanes
}

/**
 * 把**相邻且同组**的相位行并成一行（2026-12-10 用户走查：纵向泳道切出大片死黑）。
 *
 * 装配 1 张 + 开场 1 张各占一整行，右边空掉三分之二画布；两者都发生在「进入课堂」
 * 这一刻，并成一行后是 3 张卡并排、行数 4→3，而节奏差异（装配每回合 / 开场一次）
 * 仍写在行头 repeat 里。
 *
 * 输出行的 `phase` 换成分组 id（如 `enter`），行头文案由调用方按分组 id 取
 * （orchestratorCopy.laneMeta）——**合的是行，不是语义**：卡片自身 phase 不变，
 * 「谁一次性、谁在循环里」的判定完全不受影响。
 *
 * 只并相邻行：同组相位若被别的相位隔开就不跨过去并，否则卡片顺序会失真。
 */
export function mergeLanesByGroup<T extends { phase?: string }>(
  lanes: Array<PhaseLane<T>>,
  groupOf: (phase?: string) => string,
): Array<PhaseLane<T>> {
  const out: Array<PhaseLane<T>> = []
  for (const lane of lanes) {
    const g = groupOf(lane.phase)
    const last = out[out.length - 1]
    if (last && groupOf(last.phase) === g) last.steps.push(...lane.steps)
    else out.push({ phase: g, steps: [...lane.steps] })
  }
  return out
}

/* ================= 名册差集（2026-12-10） =================
   学情与记忆页签写着「7 个」，画布上只有 4 个 Skill：profile-state-review /
   profile-concept-consolidate / profile-concept-load 三个 aux 既没有 defStep、
   也没有字段路由行，于是被静默丢掉。

   这不是渲染 bug——一个 skill 只有落在 defSteps（编排执行序）或有 routing 行时才画得出来，
   上面三个是后台/离线任务，本来就不在事件主链上。但「页签数 ≠ 画布数」且不给任何交代，
   读者只能自己去数名册。所以这里算出差集，由画布在图下方如实列出：
   「名册里还有这几个，不在本图执行序内」。不画边、不并进主链（那会凭空造出调用关系）。 */

export function missingStageSkills(roster: RosterSkillLike[], flow: StageFlow): RosterSkillLike[] {
  const bare = (id: string) => id.replace(/^skill:/, '')
  const drawn = new Set(flow.steps.map((s) => bare(s.agentId)))
  return roster.filter((s) => !drawn.has(bare(s.id)))
}
