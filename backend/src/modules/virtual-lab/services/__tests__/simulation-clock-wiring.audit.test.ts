/**
 * 模拟时钟接线审计（源码级回归守卫）
 *
 * 目的：日期模拟依赖"写入点使用 simulatedNowOr()"这一约定。约定是**白名单**式的——
 * 有人新增写入点或用回裸 `new Date()` 时，模拟日数据会静默落到真实日期。此测试把该约定
 * 固化成可回归断言，防止退化（不追求全仓无 `new Date()`，只钉住已接线的关键路径）。
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const SRC = resolve(__dirname, '../../../..'); // backend/src
const read = (rel: string) => readFileSync(resolve(SRC, rel), 'utf8');

/** 必须在写入点接入模拟时钟的模块 */
const WIRED_MODULES = [
  'services/memory/memory-trace.service.ts',
  'services/metrics/LearningMetricService.ts',
  'modules/virtual-lab/learner-memory.ts',
  'services/ai-teaching/TeachingSessionRepository.ts',
  'services/ai-teaching/teaching-turn-engine.context.ts',
  'services/ai-teaching/teaching-session-lifecycle.ts',
  'services/ai-teaching/teaching-session-ops.ts',
  'modules/virtual-lab/coordinators/simulation.coordinator.ts',
];

describe('模拟时钟接线审计（防退化）', () => {
  it.each(WIRED_MODULES)('%s 已接入业务时钟（core/clock 或模拟时钟兼容层）', (rel) => {
    const text = read(rel);
    // Phase 4.2 起写入点统一走 core/clock 的 now()；模拟钟兼容层 simulatedNowOr() 仍是合法接线。
    expect(text).toMatch(/from '[^']*(?:simulation-clock-context|core\/clock)'/);
    expect(text).toMatch(/(?:simulatedNowOr|\bnow)\(/);
  });

  it('任务结算（task-completion.service）：台账/streak 接受 asOf（模拟日）', () => {
    const text = read('services/learning/tasks/task-completion.service.ts');
    expect(text).toMatch(/data\.asOf \?\? new Date\(\)/); // 台账与 streak 的基准时间
  });

  it('自动推进调度独立成文件，且在会话租约内推进（P0）', () => {
    const rel = 'modules/virtual-lab/services/simulated-day-scheduler.ts';
    expect(existsSync(resolve(SRC, rel))).toBe(true);
    const text = read(rel);
    expect(text).toMatch(/resolveSimulationClock/);
    expect(text).toMatch(/planClockAdvance/);
    expect(text).toMatch(/runLeasedExclusive/); // 关键：不裸写 stageResults
  });

  it('simulated-day.service 不再承载调度（已迁出，避免循环依赖）', () => {
    const text = read('modules/virtual-lab/services/simulated-day.service.ts');
    expect(text).not.toMatch(/startSimulatedDayScheduler/);
  });

  it('启动装配经模块入口注册自动推进（index.ts → bootstrap/schedulers.ts → modules/virtual-lab）', () => {
    // index.ts 拆分后调度启动收敛到 bootstrap/schedulers.ts；Phase 4.2 起 virtual-lab 域
    // 由 modules/virtual-lab 入口统一挂载（ENABLE_VIRTUAL_LAB 开关在该入口内生效）。
    const entry = read('index.ts');
    expect(entry).toMatch(/startMaintenanceSchedulers/);

    const schedulers = read('bootstrap/schedulers.ts');
    expect(schedulers).toMatch(/startVirtualLabSchedulers/);

    const moduleEntry = read('modules/virtual-lab/index.ts');
    expect(moduleEntry).toMatch(/startSimulatedDayScheduler/);
    expect(moduleEntry).toMatch(/simulated-day-scheduler/);
  });

  it('评审不再是 Learn 的门禁：resolvePathReview 自动接受并直进课堂（2026-10-01 拍板）', () => {
    // 原断言钉的是「评审失败按 accept 兜底（review-failed-non-blocking）」；2026-10-01
    // 移除 Path 评审门禁后该分支整体消失，语义升级为「Path 生成即视为接受」。断言随之改钉
    // 新语义的代码标记，保持「评审不阻断 Learn」这一守卫意图不变。
    const text = read('modules/virtual-lab/coordinators/simulation.path-phase.ts');
    expect(text).toMatch(/review-gate-removed-auto-accept/);
  });

  it('任务结算的业务时间戳走模拟时钟（不再落真墙钟）', () => {
    // learning.service：任务完成时间戳——驱动 subtasks.completedAt / 完成类 evidence /
    // 里程碑状态 / task:completed 事件（→ 学习指标 recordedAt/calculatedAt）
    expect(read('services/learning/tasks/task-completion.service.ts'))
      .toMatch(/const completedAt = data\.asOf \?\? new Date\(\)/);

    // 课堂结束时间：不得再出现真墙钟 endTime（含 finalize / timeout / fail / discard）
    for (const rel of [
      'services/ai-teaching/TeachingSessionRepository.ts',
      'services/ai-teaching/teaching-session-repository.finalization.ts',
      'services/ai-teaching/teaching-turn-engine.ts',
      'services/ai-teaching/teaching-turn-engine.commit.ts',
      'services/ai-teaching/teaching-turn-engine.commit-state.ts',
      'services/ai-teaching/teaching-turn-engine.commit-checkpoint.ts',
      'services/ai-teaching/teaching-turn-engine.commit-result.ts',
      'services/ai-teaching/teaching-turn-engine.commit-effects.ts',
      'services/ai-teaching/teaching-session-lifecycle.ts',
      'services/ai-teaching/teaching-session-end.ts',
      'services/ai-teaching/teaching-session-ops.ts',
    ]) {
      expect(read(rel)).not.toMatch(/endTime: new Date\(\)/);
    }

    // 课堂内事件时间线（classroomEventHistory）走模拟时钟
    expect(read('services/ai-teaching/teaching-classroom-flow.ts'))
      .toMatch(/occurredAt: (?:simulatedNowOr|\bnow)\(\)\.toISOString\(\)/);
  });

  it('后台执行链接线（2026-10-29 审计 M-18/M-15 回归守卫）', () => {
    // M-18：完课续章是课后即发即忘的后台语义，迁入 durability 队列后由 followup worker
    // 执行（入队即脱离请求级 abortSignal；acp-context 把 res('close') 接到 abort，响应一结束
    // scenario-designer 调用即被连带取消）。守卫：必须走 enqueueStoryChapterJob，
    // 不得退回裸 `void import(...)` 派发。
    const lifecycle =
      read('services/ai-teaching/teaching-session-lifecycle.ts') +
      '\n' +
      read('services/ai-teaching/teaching-session-end.ts');
    expect(lifecycle).toMatch(/enqueueStoryChapterJob\(/);
    expect(lifecycle).not.toMatch(/runBackgroundTask\('story-chapter\.on-session-completed'/);
    expect(lifecycle).not.toMatch(/void import\('\.\.\/\.\.\/modules\/virtual-lab\/services\/story-chapter\.service'\)/);

    // M-15①：autopilot 执行主体按会话/画像解析并叠绑模拟钟（否则链内 simulatedNowOr()
    // ——memory_traces 回写、review:completed 事件 occurredAt 入队——落真实墙钟）
    const autopilot = read('modules/virtual-lab/autopilot.service.ts');
    expect(autopilot).toMatch(/resolveSessionSimulatedNow/);
    expect(autopilot).toMatch(/runWithSimulatedClock/);

    // M-15②：review:completed 消费者按实例当前模拟时刻叠绑模拟钟（未启用 → null 直调）
    const consumer = read('services/learner/ReviewCompletedConsumer.ts');
    expect(consumer).toMatch(/resolveUserSimulatedNow/);
    expect(consumer).toMatch(/runWithSimulatedClock/);
  });
});
