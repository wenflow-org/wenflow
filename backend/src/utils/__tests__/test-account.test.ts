/**
 * 测试/虚拟账号识别单点测试（ADMIN_DEEP_LEARNER_AUDIT P1：风险队列被测试账号污染）
 * - isTestAccountUser：与前端 Users.vue isTestAccount 命名约定对齐（virtual_ / @test.local / TEST_ACCOUNT_PREFIXES）
 * - REAL_USER_WHERE：email 条件与 admin/platform.ts 等价，供 listForAdmin excludeTest 复用
 */
import { isTestAccountUser } from '../test-account';

// findTestAccountUserIds / findRealUserIds / buildRealUserWhere 会查库，这里用 mock 提供行集
const usersFindMany = jest.fn();
jest.mock('../../config/database', () => ({
  __esModule: true,
  default: { users: { findMany: (...args: unknown[]) => usersFindMany(...args) } },
}));

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { findTestAccountUserIds, findRealUserIds, findNonVirtualUserIds, buildRealUserWhere, buildQaUserWhere, findQaAccountIds } = require('../test-account');

describe('isTestAccountUser', () => {
  it('虚拟学习者：id 以 virtual_ 开头', () => {
    expect(isTestAccountUser({ id: 'virtual_93e4c032', name: '某人', email: 'a@b.com' })).toBe(true);
  });

  it('虚拟学习者：email 以 virtual_ 开头或 @test.local 结尾', () => {
    expect(isTestAccountUser({ id: 'u1', name: '某人', email: 'virtual_93e4c032@test.local' })).toBe(true);
    expect(isTestAccountUser({ id: 'u1', name: '某人', email: 'anything@test.local' })).toBe(true);
  });

  it('审计/测试账号：email 或 name 命中约定前缀（e2e_/audit_probe_/uxaudit_/ui_check/motion_review/qa_audit_）', () => {
    expect(isTestAccountUser({ id: 'u1', name: 'E2E_ms0fz3yx', email: 'e2e@example.com' })).toBe(true);
    expect(isTestAccountUser({ id: 'u1', name: '财务助理小陈', email: 'audit_probe_01@example.com' })).toBe(true);
    expect(isTestAccountUser({ id: 'u1', name: 'motion_review', email: 'm@example.com' })).toBe(true);
    expect(isTestAccountUser({ id: 'u1', name: 'uxaudit_7', email: 'x@example.com' })).toBe(true);
    expect(isTestAccountUser({ id: 'u1', name: 'ui_check', email: 'x@example.com' })).toBe(true);
    expect(isTestAccountUser({ id: 'u1', name: 'qa_audit_0821', email: 'x@example.com' })).toBe(true);
  });

  it('dev.db 实测账号模式：shotsnap / verify_real_user / vcheck / vqa_audit / align_ / qa_delete_test_', () => {
    expect(isTestAccountUser({ id: 'u1', name: 'shotsnap547618', email: 'shotsnap547618@wenflow.local' })).toBe(true);
    expect(isTestAccountUser({ id: 'u1', name: 'x', email: 'shotsnap206060@wenflow.local' })).toBe(true);
    expect(isTestAccountUser({ id: 'u1', name: 'verify_real_user_0821', email: 'verify_real_user_0821@wenflow.local' })).toBe(true);
    expect(isTestAccountUser({ id: 'u1', name: 'vchecksgxvef', email: 'vchecksgxvef@wenflow.local' })).toBe(true);
    expect(isTestAccountUser({ id: 'u1', name: 'vqa_audit_user', email: 'vqa_audit_user@wenflow.local' })).toBe(true);
    expect(isTestAccountUser({ id: 'u1', name: 'align_x0tlh', email: 'align_x0tlh@wenflow.local' })).toBe(true);
    expect(isTestAccountUser({ id: 'u1', name: 'qa_delete_test_879', email: 'qa_delete_test_879@wenflow.local' })).toBe(true);
  });

  it('2026-10-07 F3-4 运营走查补收：uitest/uxtest/ui_audit_/audit_tester/eval/simb_/vqa_/vizcheck/logocheck/pe-finalverify', () => {
    // 这批账号在「仅真实」311 行里 isTestAccount 全为 false（行内无徽章），KPI 因此高估
    for (const [name, email] of [
      ['uitest0jrs9', 'uitest0jrs9@wenflow.local'],
      ['uitest0925', 'uitest0925@wenflow.local'],
      ['uxtest0923', 'uxtest0923@wenflow.local'],
      ['ui_audit_20260815231831', 'ui_audit_20260815231831@wenflow.local'],
      ['audit_tester', 'audit_tester@wenflow.local'],
      ['EvalRound2', 'EvalRound2@wenflow.local'],
      ['EvalRound3', 'EvalRound3@wenflow.local'],
      ['EvalNight1', 'EvalNight1@wenflow.local'],
      ['eval082612426', 'eval082612426@wenflow.local'],
      ['simB_luowen', 'simB_luowen@wenflow.local'],
      ['vqa_1789051985', 'vqa_1789051985@wenflow.local'],
      ['vizcheck01', 'vizcheck01@wenflow.local'],
      ['logocheck2', 'logocheck2@wenflow.local'],
      ['pe-finalverify', 'pe-finalverify@wenflow.local'],
    ] as [string, string][]) {
      expect(isTestAccountUser({ id: 'u1', name, email })).toBe(true);
    }
  });

  it('真实用户不误伤', () => {
    expect(isTestAccountUser({ id: 'u1', name: '陈晓', email: 'chenxiao@example.com' })).toBe(false);
    expect(isTestAccountUser({ id: 'u1', name: 'admin', email: 'admin@wenflow.local' })).toBe(false);
    expect(isTestAccountUser({ id: 'u1', name: 'review', email: 'motion@example.com' })).toBe(false);
    expect(isTestAccountUser({ id: 'u1', name: '123', email: '123@123.com' })).toBe(false);
    expect(isTestAccountUser({ id: 'u1', name: 'aaa', email: 'aaa@wenflow.local' })).toBe(false);
    // 短前缀不能误吞相近人名：Eva/Evan 不命中 eval，Simba 不命中 simb_
    expect(isTestAccountUser({ id: 'u1', name: 'Eva', email: 'eva@example.com' })).toBe(false);
    expect(isTestAccountUser({ id: 'u1', name: 'Evan Li', email: 'evan@example.com' })).toBe(false);
    expect(isTestAccountUser({ id: 'u1', name: 'Simba', email: 'simba@example.com' })).toBe(false);
  });

  it('2026-12-21 R11：wf_test_/wenflow_trial 与走查脚本 wf_* 账号族归测试口径', () => {
    // 用户 R11 反馈：选「真实」时仍混着 wf_test_* 与 wenflow_trial*；根因是前缀清单漏收。
    // 同时补收本机 dev.db / 历史 iso 库实测存在的自动化 wf_* 家族，避免同一类再漏。
    for (const [name, email] of [
      ['wf_test_20261219', 'wf_test_20261219@wenflow.local'],
      ['wf_test2026', 'wf_test2026@wenflow.local'],
      ['wenflow_trial_20261220', 'wenflow_trial_20261220@wenflow.local'],
      ['wenflow_trial', 'wenflow_trial@wenflow.local'],
      ['wf_smoke_1797534986683', 'wf_smoke_1797534986683@wenflow.local'],
      ['wf_long_1797537029970', 'wf_long_1797537029970@wenflow.local'],
      ['wf_freeze_live_20261218-1450', 'wf_freeze_live_20261218-1450@wenflow.local'],
      ['wf_fixboard_long_20261218_1940', 'wf_fixboard_long_20261218_1940@wenflow.local'],
      ['wf_learner_1', 'wf_learner_1@wenflow.local'],
      ['wfprobe1', 'wfprobe1@example.com'],
    ] as [string, string][]) {
      expect(isTestAccountUser({ id: 'u1', name, email })).toBe(true);
    }
  });

  it('R11：扩前缀不误伤相近命名（只认完整约定前缀）', () => {
    expect(isTestAccountUser({ id: 'u1', name: 'wenflowfan', email: 'wenflowfan@example.com' })).toBe(false);
    expect(isTestAccountUser({ id: 'u1', name: 'trial_user', email: 'trial_user@example.com' })).toBe(false);
    expect(isTestAccountUser({ id: 'u1', name: 'wf_reviewer', email: 'wangfang@example.com' })).toBe(false);
    expect(isTestAccountUser({ id: 'u1', name: '张三', email: 'wfzhang@example.com' })).toBe(false);
  });

  it('空值不误伤', () => {
    expect(isTestAccountUser({})).toBe(false);
    expect(isTestAccountUser({ id: 'u1', name: null, email: null })).toBe(false);
  });
});

describe('真实用户过滤单点（buildRealUserWhere / findRealUserIds）', () => {
  const rows = [
    { id: 'u-real', name: '陈晓', email: 'chenxiao@example.com', isVirtualLearner: false },
    { id: 'u-dot', name: '[e2e-del] a', email: 'e2e.del.587389.a@example.com', isVirtualLearner: false },
    { id: 'u-underscore', name: 'e2e_ms0fz3yx', email: 'e2e_ms0fz3yx@example.com', isVirtualLearner: false },
    { id: 'u-eval', name: 'EvalRound2', email: 'EvalRound2@wenflow.local', isVirtualLearner: false },
    { id: 'u-simb', name: 'simB_luowen', email: 'simB_luowen@wenflow.local', isVirtualLearner: false },
    { id: 'u-wf-test', name: 'wf_test_20261219', email: 'wf_test_20261219@wenflow.local', isVirtualLearner: false },
    { id: 'u-trial', name: 'wenflow_trial_20261220', email: 'wenflow_trial_20261220@wenflow.local', isVirtualLearner: false },
    { id: 'u-virtual', name: '虚拟', email: 'virtual_1@test.local', isVirtualLearner: true },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    usersFindMany.mockResolvedValue(rows);
  });

  it('按 isTestAccountUser 判定 id 集合：虚拟、下划线前缀、无下划线前缀都排除', async () => {
    const excluded = await findTestAccountUserIds();
    expect(excluded.sort()).toEqual(['u-eval', 'u-simb', 'u-underscore', 'u-trial', 'u-virtual', 'u-wf-test'].sort());
  });

  it('下划线与「点」不能混为一谈：e2e.del@… 是真实账号，必须留在列表里', async () => {
    // 这正是 2026-10-09 修的 bug：Prisma 的 startsWith('e2e_') 在 SQLite 上编译成
    // LIKE 'e2e_%'，`_` 当通配符把 e2e.del@… 也吃掉了。新口径必须保留它。
    const real = await findRealUserIds();
    expect(real).toContain('u-dot');
    expect(real).not.toContain('u-underscore');
  });

  it('实测测试账号（Eval*/simB_*）仍被排除，且判定不依赖 SQL 的大小写不敏感', async () => {
    const real = await findRealUserIds();
    expect(real).not.toContain('u-eval');
    expect(real).not.toContain('u-simb');
    // R11：wf_test_/wenflow_trial 不再被算进真实口径
    expect(real).not.toContain('u-wf-test');
    expect(real).not.toContain('u-trial');
  });

  it('buildRealUserWhere 产出 id 排除式，且 extra 可覆盖同名键', async () => {
    const where = await buildRealUserWhere({ deletedAt: null });
    expect(where.isVirtualLearner).toBe(false);
    expect((where.id as { notIn: string[] }).notIn).toContain('u-underscore');
    expect((where.id as { notIn: string[] }).notIn).toEqual(expect.arrayContaining(['u-wf-test', 'u-trial']));
    expect((where.id as { notIn: string[] }).notIn).not.toContain('u-dot');
    expect(where.deletedAt).toBeNull();
    // extra 覆盖：显式传入的 isVirtualLearner 生效
    const overridden = await buildRealUserWhere({ isVirtualLearner: true });
    expect(overridden.isVirtualLearner).toBe(true);
  });
});

describe('QA 账号口径（教学组测试视角，2026-10-21 剔除虚拟学习者）', () => {
  const rows = [
    { id: 'u-real', name: '陈晓', email: 'chenxiao@example.com', isVirtualLearner: false },
    { id: 'u-qa', name: 'vcheck_abc123', email: 'vcheck_abc123@wenflow.local', isVirtualLearner: false },
    { id: 'u-virtual', name: '孙浩', email: 'builtin_student@preset.local', isVirtualLearner: true },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    usersFindMany.mockResolvedValue(rows);
  });

  it('findQaAccountIds 只回有凭据的测试账号（虚拟学习者不进教学口径）', async () => {
    // 注意 u-virtual 的邮箱不以 virtual_/@test.local 命名也仍按 isVirtualLearner 列排除
    expect(await findQaAccountIds()).toEqual(['u-qa']);
  });

  it('buildQaUserWhere 产出「非虚拟 ∧ id in QA」正反双条件', async () => {
    const where = await buildQaUserWhere({ deletedAt: null });
    expect(where.isVirtualLearner).toBe(false);
    expect((where.id as { in: string[] }).in).toEqual(['u-qa']);
    expect(where.deletedAt).toBeNull();
  });

  it('没有 QA 账号时落空集，不退化成「不加条件」（否则会把全部账号放回来）', async () => {
    usersFindMany.mockResolvedValue([rows[0], rows[2]]);
    const where = await buildQaUserWhere();
    expect((where.id as { in: string[] }).in).toHaveLength(1);
    expect((where.id as { in: string[] }).in[0]).not.toBe('u-real');
  });

  it('R11：wf_test_/wenflow_trial 进 test 档正清单，real 档排除，all 档仍含', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { buildScopeUserWhere } = require('../test-account');
    usersFindMany.mockResolvedValue([
      ...rows,
      { id: 'u-wf-test', name: 'wf_test_20261219', email: 'wf_test_20261219@wenflow.local', isVirtualLearner: false },
      { id: 'u-trial', name: 'wenflow_trial_20261220', email: 'wenflow_trial_20261220@wenflow.local', isVirtualLearner: false },
    ]);
    expect((await findQaAccountIds()).sort()).toEqual(['u-qa', 'u-trial', 'u-wf-test'].sort());
    const real = await buildScopeUserWhere('real');
    expect((real.id as { notIn: string[] }).notIn).toEqual(expect.arrayContaining(['u-trial', 'u-wf-test']));
    const test = await buildScopeUserWhere('test');
    expect((test.id as { in: string[] }).in).toEqual(expect.arrayContaining(['u-trial', 'u-wf-test']));
    const all = await buildScopeUserWhere('all');
    expect(all.isVirtualLearner).toBe(false);
    expect(all.id).toBeUndefined();
  });
});

describe('业务列表口径默认排除软删账号（2026-12-08 审计）', () => {
  const rows = [
    { id: 'u-real', name: '陈晓', email: 'chenxiao@example.com', isVirtualLearner: false },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    usersFindMany.mockResolvedValue(rows);
  });

  it('buildListUserWhere 无论是否排除测试都叠加 deletedAt: null', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { buildListUserWhere } = require('../test-account');
    expect(await buildListUserWhere(true)).toMatchObject({ deletedAt: null });
    expect(await buildListUserWhere(false)).toMatchObject({ deletedAt: null });
  });

  it('buildScopeUserWhere 三档都叠加 deletedAt: null（test 档也不例外）', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { buildScopeUserWhere } = require('../test-account');
    for (const scope of ['real', 'test', 'all'] as const) {
      expect(await buildScopeUserWhere(scope)).toMatchObject({ deletedAt: null });
    }
  });

  it('显式传入的软删条件优先（回收站视角可控）', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { buildListUserWhere } = require('../test-account');
    const where = await buildListUserWhere(true, { deletedAt: { not: null } });
    expect(where.deletedAt).toEqual({ not: null });
  });
});

describe('id 清单可按软删过滤（D6-02：总览任务 KPI 与 statBizUserWhere 同源）', () => {
  const rows = [
    { id: 'u-real', name: '陈晓', email: 'chenxiao@example.com', isVirtualLearner: false, deletedAt: null },
    { id: 'u-deleted', name: '已删账号', email: 'deleted@example.com', isVirtualLearner: false, deletedAt: new Date('2026-12-01T00:00:00Z') },
    { id: 'u-test', name: 'e2e_scope', email: 'e2e_scope@example.com', isVirtualLearner: false, deletedAt: null },
    { id: 'u-virtual', name: '虚拟', email: 'virtual_1@test.local', isVirtualLearner: true, deletedAt: null },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    usersFindMany.mockImplementation((args: { where?: { deletedAt?: unknown } }) =>
      Promise.resolve(args?.where?.deletedAt === null ? rows.filter((row) => row.deletedAt === null) : rows)
    );
  });

  it('findRealUserIds({ deletedAt: null }) 排除软删账号，同时保留虚拟/测试排除口径', async () => {
    const ids = await findRealUserIds({ deletedAt: null });
    expect(ids).toEqual(['u-real']);
    expect(usersFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: { deletedAt: null } }));
  });

  it('findNonVirtualUserIds({ deletedAt: null }) 排除软删账号，只保留非虚拟账号', async () => {
    const ids = await findNonVirtualUserIds({ deletedAt: null });
    expect(ids).toEqual(['u-real', 'u-test']);
  });

  it('不传 extra 时保持历史行为（不附加 where，运行量口径仍含软删账号）', async () => {
    const real = await findRealUserIds();
    expect(real).toEqual(expect.arrayContaining(['u-real', 'u-deleted']));
    expect(usersFindMany.mock.calls[0][0]).not.toHaveProperty('where');
    const nonVirtual = await findNonVirtualUserIds();
    expect(nonVirtual).toEqual(expect.arrayContaining(['u-deleted', 'u-test']));
  });
});
