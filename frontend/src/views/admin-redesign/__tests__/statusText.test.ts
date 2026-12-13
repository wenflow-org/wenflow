// @vitest-environment node
/**
 * statusText.ts 本地化字典测试：
 * 已知枚举必须命中中文映射；未知值原样回退；空值不崩溃
 */
import { describe, expect, it } from 'vitest';
import {
  statusText,
  stageText,
  stageBadgeCls,
  categoryText,
  actionText,
  pathActionText,
  targetTypeText,
  stageProgressIndex,
  stageProgress,
  stageTimeline,
  stageTimelineText,
  monthDayText,
  sessionProgressPct,
  sessionProgressText,
  sessionProgressTone,
  sessionProgressDone,
  sessionTaskPositionText,
  sessionProgressTitle,
  GOAL_STAGE_TOTAL,
  runHealthTone
} from '../statusText';

describe('statusText', () => {
  it('核心状态映射', () => {
    expect(statusText('completed')).toBe('已完成');
    expect(statusText('success')).toBe('成功');
    expect(statusText('error')).toBe('失败'); // 失败族统一（error/err/failed/fail 同词）
    expect(statusText('timeout')).toBe('超时');
    expect(statusText('failed')).toBe('失败');
    expect(statusText('active')).toBe('进行中');
    expect(statusText('draft')).toBe('草稿');
    expect(statusText('published')).toBe('已发布');
  });

  it('大小写不敏感（后端枚举混杂 snake_case）', () => {
    expect(statusText('Completed')).toBe('已完成');
    expect(statusText('IN_PROGRESS')).toBe('进行中');
  });

  it('未知值原样返回（不丢信息）', () => {
    expect(statusText('unknown-state')).toBe('unknown-state');
  });

  it('空值返回空串', () => {
    expect(statusText(null)).toBe('');
    expect(statusText(undefined)).toBe('');
  });
});

describe('stageText（Goal 会话阶段）', () => {
  it('五阶段映射', () => {
    expect(stageText('understanding')).toBe('澄清中');
    expect(stageText('proposal')).toBe('方案确认中');
    expect(stageText('planning')).toBe('规划中');
    expect(stageText('completed')).toBe('已完成');
    expect(stageText('failed')).toBe('失败');
  });

  it('未知值回退原文', () => {
    expect(stageText('archived')).toBe('archived');
  });
});

describe('stageBadgeCls（G1：会话域阶段列徽章单源档位）', () => {
  it('已完成 → ok；失败 → bad', () => {
    expect(stageBadgeCls('completed')).toBe('mk-badge--ok');
    expect(stageBadgeCls('failed')).toBe('mk-badge--bad');
  });

  it('方案收敛中 / 已取消 → warn', () => {
    expect(stageBadgeCls('proposal')).toBe('mk-badge--warn');
    expect(stageBadgeCls('cancelled')).toBe('mk-badge--warn');
  });

  it('澄清中 / 规划中 / initial → info', () => {
    expect(stageBadgeCls('understanding')).toBe('mk-badge--info');
    expect(stageBadgeCls('planning')).toBe('mk-badge--info');
    expect(stageBadgeCls('initial')).toBe('mk-badge--info');
  });

  it('未知阶段 → muted，空值不崩溃', () => {
    expect(stageBadgeCls('mystery')).toBe('mk-badge--muted');
    expect(stageBadgeCls(null)).toBe('mk-badge--muted');
  });
});

describe('categoryText（Skill 类别）', () => {
  it('核心类别映射', () => {
    expect(categoryText('analysis')).toBe('分析');
    expect(categoryText('generation')).toBe('生成');
    expect(categoryText('teaching')).toBe('教学');
    expect(categoryText('simulation')).toBe('模拟');
  });
});

describe('actionText（审计动作）', () => {
  it('审计动作映射', () => {
    expect(actionText('user-create')).toBe('创建用户');
    expect(actionText('admin-login')).toBe('管理员登录');
    expect(actionText('session-revoke')).toBe('强制下线会话');
  });

  it('虚拟学习者域动作映射（A5 审计语义化）', () => {
    expect(actionText('virtual-create')).toBe('派生学习者');
    expect(actionText('virtual-update')).toBe('更新虚拟画像');
    expect(actionText('virtual-delete')).toBe('删除虚拟学习者');
    expect(actionText('virtual-story-generate')).toBe('生成故事');
    expect(actionText('virtual-story-update')).toBe('编辑故事');
    expect(actionText('virtual-story-delete')).toBe('删除故事');
    expect(actionText('virtual-session-start')).toBe('启动虚拟实验');
    expect(actionText('virtual-session-delete')).toBe('删除虚拟会话');
    expect(actionText('virtual-session-stale-reclaim')).toBe('回收无响应会话');
    expect(actionText('virtual-session-batch-terminate')).toBe('批量终止虚拟会话');
    expect(actionText('virtual-cascade-delete')).toBe('级联删除虚拟数据');
    expect(actionText('Virtual-Session-Start')).toBe('启动虚拟实验');
  });

  it('未知动作回退原文', () => {
    expect(actionText('mystery-action')).toBe('mystery-action');
  });

  it('插件启停写入的英文动作键有中文名（2026-10-24）', () => {
    expect(actionText('plugin-toggle')).toBe('启停插件');
  });
});

describe('pathActionText（HTTP path → 中文动作，兜底老审计行）', () => {
  it('高频/低频接口路径都能语义化', () => {
    expect(pathActionText('/api/admin/system/capabilities/probe')).toBe('探测模型能力');
    expect(pathActionText('/api/admin/virtual-learners/abc/projection-token')).toBe('生成虚拟投影令牌');
    expect(pathActionText('/api/admin/virtual-learners/sessions/s1/start-learning')).toBe('开始虚拟会话学习');
    expect(pathActionText('/api/admin/virtual-learners/sessions/s1/autopilot/stop')).toBe('暂停虚拟会话自动驾驶');
  });

  it('需要区分方法的通用资源路径按 method 映射', () => {
    expect(pathActionText('/api/admin/virtual-learners/abc', 'DELETE')).toBe('删除虚拟学习者');
    expect(pathActionText('/api/admin/virtual-learners/abc', 'PUT')).toBe('更新虚拟画像');
    expect(pathActionText('/api/admin/virtual-learners/sessions/s1', 'DELETE')).toBe('删除虚拟会话');
    expect(pathActionText('/api/admin/sessions/s1', 'DELETE')).toBe('强制下线会话');
  });

  /* 2026-12-12 审计走查：失败动作下拉曾出现三个同名「管理操作」（25 / 8 / 4），
     这三条路径没有语义规则，全部落到 RAW_ACTION_FALLBACK。 */
  it('虚拟会话推进/恢复不再落成「管理操作」', () => {
    expect(pathActionText('/api/admin/virtual-learners/sessions/s1/advance-day', 'POST')).toBe('推进虚拟会话一天');
    expect(pathActionText('/api/admin/virtual-learners/sessions/s1/resume', 'POST')).toBe('恢复虚拟会话');
  });

  it('管理侧写入的老审计行不再印接口路径（2026-10-23 运营视角）', () => {
    expect(pathActionText('/api/admin/api-config', 'PUT')).toBe('修改模型接入配置');
    expect(pathActionText('/api/admin/field-routings/routings/skill%3Ateaching-turn/control.shouldTriggerPeer', 'PATCH')).toBe('修改字段路由');
    expect(pathActionText('/api/admin/prompt-lab/core/teaching-wrapup/field/summary.topicSummary', 'PATCH')).toBe('修改 Prompt 字段');
    expect(pathActionText('/api/admin/skills/path-task-design/test', 'POST')).toBe('测试 Skill');
    expect(pathActionText('/api/admin/api-config/test-model', 'POST')).toBe('测试模型连通性');
  });

  it('卡库批量操作不再印原始路径（2026-10-24 审计走查）', () => {
    expect(pathActionText('/api/admin/virtual-learners/cards/clone', 'POST')).toBe('卡派生虚拟学习者');
    expect(pathActionText('/api/admin/virtual-learners/cards/validate', 'POST')).toBe('校验学习者卡');
    expect(pathActionText('/api/admin/virtual-learners/cards/import', 'POST')).toBe('导入学习者卡');
  });

  it('未命中返回空串（调用方再回退原始 path）', () => {
    expect(pathActionText('/api/admin/whatever')).toBe('');
    expect(pathActionText(null)).toBe('');
  });
});

describe('targetTypeText（审计目标类型）', () => {
  it('已知类型映射', () => {
    expect(targetTypeText('user')).toBe('用户');
    expect(targetTypeText('session')).toBe('会话');
    expect(targetTypeText('virtual-learner')).toBe('虚拟学习者');
    expect(targetTypeText('virtual-session')).toBe('虚拟会话');
    expect(targetTypeText('plugin')).toBe('插件');
  });

  /* 2026-11-02 评审：后端这些路由也会写审计（prompt-lab / learning-content / api-config /
     mcp / infra-models / notifications / skill-model-configs），漏映射就在「目标类型」列直出英文 */
  it('后端会写进审计、但此前漏映射的取值', () => {
    expect(targetTypeText('skill')).toBe('技能');
    expect(targetTypeText('skill-model-config')).toBe('技能模型配置');
    expect(targetTypeText('learning-path')).toBe('学习路径');
    expect(targetTypeText('api-config')).toBe('接入配置');
    expect(targetTypeText('infra-models')).toBe('基础模型');
    expect(targetTypeText('mcp-tool')).toBe('MCP 工具');
    expect(targetTypeText('notification')).toBe('站内通知');
  });

  it('空值 → —', () => {
    expect(targetTypeText('')).toBe('—');
    expect(targetTypeText(null)).toBe('—');
  });

  it('未知类型回退原文', () => {
    expect(targetTypeText('whatever-new-type')).toBe('whatever-new-type');
  });
});

describe('stageProgress（Goal 阶段过程步，单源：创建→澄清→方案→完成）', () => {
  it('四步序号：创建 0 / 澄清 1 / 方案 2 / 完成 3', () => {
    expect(stageProgressIndex('initial')).toBe(0);
    expect(stageProgressIndex('understanding')).toBe(1);
    expect(stageProgressIndex('proposal')).toBe(2);
    expect(stageProgressIndex('proposing')).toBe(2);
    expect(stageProgressIndex('ready')).toBe(2);
    expect(stageProgressIndex('planning')).toBe(2);
    expect(stageProgressIndex('completed')).toBe(3);
  });

  it('失败/取消给中断位（2 / 1）；未知阶段回退 0；空值不崩溃', () => {
    expect(stageProgressIndex('failed')).toBe(2);
    expect(stageProgressIndex('cancelled')).toBe(1);
    expect(stageProgressIndex('mystery')).toBe(0);
    expect(stageProgressIndex(null)).toBe(0);
    expect(stageProgress(undefined)).toEqual({ index: 0, total: GOAL_STAGE_TOTAL });
    expect(GOAL_STAGE_TOTAL).toBe(4);
  });
});

describe('stageTimeline（Goal 会话轻量阶段时间线，列表展示单源）', () => {
  const base = {
    createdAt: '2026-08-12T02:00:00.000Z',
    updatedAt: '2026-08-13T04:00:00.000Z',
    completedAt: '2026-08-14T06:00:00.000Z'
  };

  it('进行中：创建 → 当前阶段（跨日）', () => {
    const tl = stageTimeline({ ...base, stage: 'understanding', status: 'active' });
    expect(tl).toEqual([
      { label: '创建', date: '08-12' },
      { label: '澄清中', date: '08-13' }
    ]);
    expect(stageTimelineText({ ...base, stage: 'understanding', status: 'active' })).toBe('创建 08-12 → 澄清中 08-13');
  });

  it('已完成：创建 → 完成（用 completedAt）', () => {
    const tl = stageTimeline({ ...base, stage: 'completed', status: 'completed' });
    expect(tl.map((i) => i.label)).toEqual(['创建', '已完成']);
    expect(tl[1].date).toBe('08-14');
  });

  it('同日收敛为最晚一条（「创建 08-12 → 澄清中 08-12」只留「澄清中 08-12」）', () => {
    const tl = stageTimeline({
      createdAt: '2026-08-12T02:00:00.000Z',
      updatedAt: '2026-08-12T09:00:00.000Z',
      stage: 'understanding',
      status: 'active'
    });
    expect(tl).toEqual([{ label: '澄清中', date: '08-12' }]);
  });

  it('取消：终态标签用最近更新时间，同日与当前阶段收敛', () => {
    const tl = stageTimeline({
      ...base,
      stage: 'proposal',
      status: 'cancelled',
      completedAt: null
    });
    expect(tl.map((i) => i.label)).toEqual(['创建', '已取消']);
    expect(tl[1].date).toBe('08-13');
  });

  it('无时间戳 → 空列表（前端显示 —）', () => {
    expect(stageTimeline({ stage: 'understanding', status: 'active' })).toEqual([]);
    expect(stageTimelineText({})).toBe('');
    expect(stageTimelineText(null as unknown as Record<string, never>)).toBe('');
  });

  it('非法日期不崩坏', () => {
    expect(stageTimelineText({ createdAt: 'not-a-date', updatedAt: 'x', stage: 'understanding', status: 'active' })).toBe('');
  });
});

describe('sessionProgress（教学会话进度列单源：任务 x/y + 迷你条档位）', () => {
  const p = { taskIndex: 3, totalTasks: 5, milestoneIndex: 2, totalMilestones: 4 };

  it('百分比 = 任务位置/总数（钳制 0-100）', () => {
    expect(sessionProgressPct(p)).toBe(60);
    expect(sessionProgressPct({ taskIndex: 5, totalTasks: 5, milestoneIndex: 2, totalMilestones: 4 })).toBe(100);
    expect(sessionProgressPct({ taskIndex: 0, totalTasks: 0, milestoneIndex: 1, totalMilestones: 4 })).toBe(null);
    expect(sessionProgressPct(null)).toBe(null);
  });

  /* 2026-11-02 P2-4：三种状态都要带单位「任务」——裸 x/y 与同屏「里程碑 x/y」无法分辨 */
  it('文本 = 任务 x/y；中断「中断于任务 x/y」；完成「结束于任务 x/y」；无数据 → —', () => {
    expect(sessionProgressText(p, 'active')).toBe('任务 3/5');
    expect(sessionProgressText(p, 'completed')).toBe('结束于任务 3/5');
    expect(sessionProgressText(p, 'succeeded')).toBe('结束于任务 3/5');
    expect(sessionProgressText(p, 'failed')).toBe('中断于任务 3/5');
    expect(sessionProgressText(p, 'timeout')).toBe('中断于任务 3/5');
    expect(sessionProgressText(p, 'finalization_failed')).toBe('中断于任务 3/5');
    expect(sessionProgressText(null, 'active')).toBe('—');
    expect(sessionProgressText({ taskIndex: 9, totalTasks: 5, milestoneIndex: 1, totalMilestones: 4 }, 'active')).toBe('任务 5/5');
  });

  it('条档位：完成 → ok；失败/超时/收尾失败/废弃 → bad；其余默认蓝条', () => {
    expect(sessionProgressTone('completed')).toBe('ok');
    expect(sessionProgressTone('succeeded')).toBe('ok');
    expect(sessionProgressTone('failed')).toBe('bad');
    expect(sessionProgressTone('timeout')).toBe('bad');
    expect(sessionProgressTone('finalization_failed')).toBe('bad');
    expect(sessionProgressTone('discarded')).toBe('bad');
    expect(sessionProgressTone('active')).toBe(null);
    expect(sessionProgressTone(null)).toBe(null);
  });

  it('终态完成判定：completed/succeeded 为终态完成，其余非终态完成', () => {
    expect(sessionProgressDone('completed')).toBe(true);
    expect(sessionProgressDone('succeeded')).toBe(true);
    expect(sessionProgressDone('Completed')).toBe(true);
    expect(sessionProgressDone('active')).toBe(false);
    expect(sessionProgressDone('failed')).toBe(false);
    expect(sessionProgressDone('timeout')).toBe(false);
    expect(sessionProgressDone('')).toBe(false);
    expect(sessionProgressDone(null)).toBe(false);
  });

  it('进度 title：taskIndex 是 1-based，0 表示没进到任务——如实说，不 clamp 成「第 1 个」', () => {
    expect(sessionTaskPositionText(p)).toBe('第 3 个任务（本阶段共 5 个）');
    expect(sessionTaskPositionText({ taskIndex: 0, totalTasks: 4, milestoneIndex: 1, totalMilestones: 3 })).toBe('未进入具体任务（本阶段共 4 个）');
    // 越界（数据脏）夹到总数，不显示「第 9 个（共 5 个）」
    expect(sessionTaskPositionText({ taskIndex: 9, totalTasks: 5, milestoneIndex: 1, totalMilestones: 3 })).toBe('第 5 个任务（本阶段共 5 个）');
    expect(sessionTaskPositionText(null)).toBe('');
    expect(sessionTaskPositionText({ taskIndex: 1, totalTasks: 0, milestoneIndex: 0, totalMilestones: 0 })).toBe('');
  });

  it('进度 title 全文：可选带里程碑前缀；无任务维度给空串（调用方不挂空 title）', () => {
    expect(sessionProgressTitle(p)).toBe('第 3 个任务（本阶段共 5 个）');
    expect(sessionProgressTitle(p, { withMilestone: true })).toBe('阶段 2/4 · 第 3 个任务（本阶段共 5 个）');
    // 里程碑读数缺失时不硬写「阶段 0/0」
    expect(sessionProgressTitle({ taskIndex: 2, totalTasks: 5, milestoneIndex: 0, totalMilestones: 0 }, { withMilestone: true })).toBe('第 2 个任务（本阶段共 5 个）');
    expect(sessionProgressTitle(null, { withMilestone: true })).toBe('');
  });
});

describe('runHealthTone（R2 状态点四档：ok/warn/bad/muted）', () => {  it('R2 硬约束 2：失败/超时必须落到 bad，不得静默降级为灰', () => {
    expect(runHealthTone('failed')).toBe('bad');
    expect(runHealthTone('error')).toBe('bad');
    expect(runHealthTone('timeout')).toBe('bad');
    expect(runHealthTone('FAILED')).toBe('bad');
  });

  it('进行中与已完成 → ok（一切正常且用户无需行动）', () => {
    expect(runHealthTone('running')).toBe('ok');
    expect(runHealthTone('active')).toBe('ok');
    expect(runHealthTone('in_progress')).toBe('ok');
    expect(runHealthTone('completed')).toBe('ok');
    expect(runHealthTone('succeeded')).toBe('ok');
  });

  it('未开始/排队/暂停/已放弃 → warn（需关注且运营可行动）', () => {
    expect(runHealthTone('created')).toBe('warn');
    expect(runHealthTone('pending')).toBe('warn');
    expect(runHealthTone('queued')).toBe('warn');
    expect(runHealthTone('paused')).toBe('warn');
    expect(runHealthTone('abandoned')).toBe('warn');
    expect(runHealthTone('cancelled')).toBe('warn');
  });

  it('空值与未知状态 → muted（无数据/不适用，不是 ok）', () => {
    expect(runHealthTone('')).toBe('muted');
    expect(runHealthTone(null)).toBe('muted');
    expect(runHealthTone(undefined)).toBe('muted');
    expect(runHealthTone('something-unknown')).toBe('muted');
  });

  it('与 runStateTone 同源：ok/running 折叠为 ok，bad 保持 bad', () => {
    for (const s of ['running', 'completed', 'active']) expect(runHealthTone(s)).toBe('ok');
    for (const s of ['failed', 'error', 'timeout']) expect(runHealthTone(s)).toBe('bad');
  });
});

describe('结果态方言收敛（统一走字典单源）', () => {
  it('原页面私有写法一律改由 statusText 给出', () => {
    // 曾散落在 VirtualProfile.formatRunResult / QuickLearnPanel.statusLabel / 终止确认文案
    expect(statusText('created')).toBe('已创建'); // 页内曾写「创建中」
    expect(statusText('incomplete')).toBe('未完成');
    expect(statusText('failed')).toBe('失败'); // 页内曾写「已失败」/「未完成」
    expect(statusText('error')).toBe('失败'); // 失败族统一（error/err/failed/fail 同词）
    expect(statusText('abandoned')).toBe('已放弃'); // 页内曾写「已终止」
    expect(statusText('aborted')).toBe('已中止');
    expect(statusText('interrupted')).toBe('已中断');
    expect(statusText('stopped')).toBe('已停止'); // 停止态枚举（会话/运维处置）
    expect(statusText('done')).toBe('已完成');
  });
});

describe('monthDayText（阶段列副行日期写法）', () => {
  it("'MM-DD' → 'M月D日'：裸日期不再读成数字区间（走查 F2）", () => {
    expect(monthDayText('10-13')).toBe('10月13日');
    expect(monthDayText('01-05')).toBe('1月5日');
    expect(monthDayText('12-31')).toBe('12月31日');
  });

  it('空串 / 非该形状原样返回（不编造日期）', () => {
    expect(monthDayText('')).toBe('');
    expect(monthDayText('10/13')).toBe('10/13');
    expect(monthDayText('已下线')).toBe('已下线');
  });
});
