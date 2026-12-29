import prisma from '../config/database';

/**
 * 测试/虚拟账号识别单点（管理端风险队列/统计口径/登录守卫共用）。
 * 判据只有一处：`isTestAccountUser`（JS 正则/字面判断）；SQL 侧一律经
 * `buildRealUserWhere` / `findRealUserIds` 复用同一判据，避免出现第二套匹配实现。
 *
 * 命名约定（前端 admin-redesign learner-profile.ts isTestAccountUser 与此保持同步）：
 * - 虚拟学习者：id 以 virtual_ 开头，或 email 形如 virtual_xxx@test.local（virtual-learners.ts:1129 生成）
 * - 审计/测试账号：email/name 命中 TEST_ACCOUNT_PREFIXES 任一前缀
 * - 其余测试邮箱：以 @test.local 结尾
 *
 * 前缀清单来自 dev.db 实测账号分布（2026-08-15 审计 + 2026-10-07 运营走查 F3-4 复核）：
 * shotsnap（14 个，截图回归批量注册）、verify_real_user / vcheck / vqa_audit / align_
 * （ad-hoc 开发/验证账号）、qa_delete_test_（删除链路回归，含软删测试）；
 * 2026-10-07 补：uitest / uxtest / ui_audit_ / audit_ / eval / simb_ / vqa_ / vizcheck /
 * logocheck / pe-finalverify（「仅真实」311 行里仍混进的 25 行明显测试/仿真账号，
 * 见 F3-4 复核记录）。分类口径与 backend/scripts/data-governance/
 * provenance-rules.mjs 的 mechanical 规则表对齐（该表是来源治理单一事实源，本清单只取
 * 其中「账号身份」前缀，不含 s?r1-/f1-r3-/seq-r2- 等「本轮实测批次」规则——那类仍是真人驱动）。
 *
 * ⚠ 不能扩到 pe-* / ev2_* / e2e* / ld*_* 等通用机械前缀：用户侧登录守卫（auth.service.ts:170）
 * 复用本单点拒绝登录，而历史测量探针使用的探针账号正是 pe-<persona>
 * （注册后立刻登录，34 个 persona 批量跑）。扩到 pe- 会把整条测量探针链路锁死；
 * 本组只收 F3-4 点名的这一批，通用机械前缀留给来源治理口径（synthetic_student）处理。
 *
 * 新增测试命名时先补前缀清单，勿在各调用处内联条件。
 */

/**
 * 测试/审计账号命名前缀（email 或 name 命中即视为测试账号）。
 * 前缀一律按**字面**匹配（`TEST_ACCOUNT_PREFIX_PATTERN` 的正则已转义），不交给 SQL 的 LIKE。
 */
export const TEST_ACCOUNT_PREFIXES: string[] = [
  'e2e_',
  'audit_probe_',
  'uxaudit_',
  'ui_check',
  'motion_review',
  'qa_audit_',
  'shotsnap',
  'verify_real_user',
  'vcheck',
  'vqa_audit',
  'align_',
  'qa_delete_test_',
  // 2026-10-07（F3-4）：运营走查「仅真实」口径仍混进的测试/仿真账号命名
  'uitest', // uitest0jrs9 / uitest0925 / uitest3v6f…（.ui-audit 走查注册）
  'uxtest', // uxtest0923
  'ui_audit_', // ui_audit_20260815231831
  'audit_', // audit_tester / audit_probe_*（前者旧清单漏收）
  'eval', // eval082612426 / EvalRound2 / EvalRound3 / EvalNight1
  'simb_', // simB_luowen（仿真 cohort B）
  'vqa_', // vqa_1789051985 / vqa_audit_user
  'vizcheck', // vizcheck01 / vizcheck-m / vizcheck-d
  'logocheck', // logocheck2
  'pe-finalverify', // pe-finalverify / pe-finalverify2-4
  // 同一复核的「更宽特征集」命中（F3-4 证据：点名特征集 25 行 / 宽集 31 行，差额即这四族）
  'menutest', // menutest0901（菜单走查）
  'goalprobe', // goalprobe0926（目标链路探针）
  'ev_p', // ev_probe_goal_*（evidence pack 探针）
  'gw-upload-probe', // gw-upload-probe / gw-upload-probe2
  // 2026-12-05 五页走查补：自动化走查脚本批量注册的账号（dev.db 实测 4 个）。
  //   flow_verify_<日期>  流程验证
  //   ui_after_<n>_<id>   走查后置检查
  //   ui_res_<id>         走查结果
  // 只收这几族明确的自动化命名——与上方「不扩到 pe-*/ev2_*/e2e* 等通用机械前缀」的告诫一致：
  // e2e_ 已在上方清单里（字面匹配，非通配），不在此重复；
  // ui_check / ui_audit_ 早已在清单里，这里只补实测漏掉的两族。
  // 不收裸 ui_ 通配：真人可能自选 ui_ 开头的账号名，误判会让他静默从统计里消失。
  'flow_verify_',
  'ui_after_',
  'ui_res_',
  // 2026-12-21 R11 运营走查：验收/自动化脚本用的 wf_* 账号族与 wenflow_trial* 仍混在「真实」里。
  // 本机 dev.db 在库：wf_smoke_* / wf_long_* / wf_freeze_* / wf_fixboard_*（历史 iso 库另有
  // wf_learner_* / wf_register_* / wf_onboard_* / wfprobe*）；用户库里实测 wf_test_* / wenflow_trial*。
  // 这些都是走查脚本批量注册的合成账号（无真人自选），补进同一前缀单点，前后端清单保持同步。
  // 注意：只进统计/展示口径（TEST_ACCOUNT_PREFIXES），不进 LOGIN_BLOCKED——不影响这些账号登录。
  'wf_test',
  'wf_smoke_',
  'wf_long_',
  'wf_freeze_',
  'wf_fixboard_',
  'wf_learner_',
  'wf_register_',
  'wf_onboard_',
  'wf_fix_',
  'wf_ui_',
  'wf_admin_',
  'wf_btn_',
  'wfprobe',
  'wenflow_trial',
];

/** 前缀按字面拼进正则（当前清单只有字母/数字/`_`/`-`，仍显式转义，避免以后加前缀踩坑）。 */
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * 登录守卫专用前缀（**比统计口径窄**）：
 * - 只收「自动化生成、真人几乎不会自选」的命名；用户自选的 uitest/uxtest/menutest/
 *   vizcheck/logocheck/eval 不进这组——否则真人注册一个叫 uitest2026 的账号就永远登不进去，
 *   而且返回的是 INVALID_CREDENTIALS，用户只会以为密码错了（#117 实测两例）。
 * - 统计口径（TEST_ACCOUNT_PREFIXES）保持不变：误判只会让管理端少算一个测试账号，
 *   不会影响真人登录。
 */
export const LOGIN_BLOCKED_ACCOUNT_PREFIXES: string[] = [
  'e2e_',
  'audit_probe_',
  'uxaudit_',
  'ui_check',
  'motion_review',
  'qa_audit_',
  'shotsnap',
  'verify_real_user',
  'vcheck',
  'vqa_audit',
  'align_',
  'qa_delete_test_',
  'ui_audit_',
  'audit_',
  'simb_',
  'vqa_',
  'pe-finalverify',
  'ev_p',
  'gw-upload-probe',
  'goalprobe',
];
const LOGIN_BLOCKED_PATTERN = new RegExp(`^(${LOGIN_BLOCKED_ACCOUNT_PREFIXES.map(escapeRegExp).join('|')})`, 'i');
const TEST_ACCOUNT_PREFIX_PATTERN = new RegExp(`^(${TEST_ACCOUNT_PREFIXES.map(escapeRegExp).join('|')})`, 'i');

export function isTestAccountUser(u: { id?: string; name?: string | null; email?: string | null }): boolean {
  const id = String(u.id || '');
  const name = String(u.name || '');
  const email = String(u.email || '');
  if (/^virtual_/.test(id)) return true;
  if (/@test\.local$/i.test(email)) return true;
  if (/^virtual_/i.test(email)) return true;
  if (TEST_ACCOUNT_PREFIX_PATTERN.test(email)) return true;
  if (TEST_ACCOUNT_PREFIX_PATTERN.test(name)) return true;
  return false;
}

/**
 * 登录 / 存量会话是否应被拒（**窄判据**）：只拒绝虚拟学习者与 unmistakable 的自动化账号。
 * 与 isTestAccountUser 分开是刻意的——后者还承担管理端「真实/测试」统计分口径，
 * 两者混用会让「统计上的测试账号」等于「不能登录」，从而误伤真人（#117）。
 */
export function isLoginBlockedSyntheticUser(u: { id?: string; name?: string | null; email?: string | null }): boolean {
  const id = String(u.id || '');
  const name = String(u.name || '');
  const email = String(u.email || '');
  if (/^virtual_/.test(id)) return true;
  if (/@test\.local$/i.test(email)) return true;
  if (/^virtual_/i.test(email)) return true;
  if (LOGIN_BLOCKED_PATTERN.test(email)) return true;
  if (LOGIN_BLOCKED_PATTERN.test(name)) return true;
  return false;
}

/**
 * Prisma where：排除虚拟学习者与测试/审计账号。
 *
 * ⚠ 2026-10-09 起**不再用 Prisma 的 startsWith 表达前缀**，改为按 id 排除（见下方
 * findTestAccountUserIds / buildRealUserWhere）。原因：Prisma 在 SQLite 上把 startsWith
 * 编译成 LIKE，且**不转义 LIKE 元字符**，`_` 会被当成「任意一个字符」——
 * `startsWith: 'e2e_'` 实际是 `LIKE 'e2e_%'`，会把 `e2e.del.587389.a@example.com`
 * 这类真实账号一起排除掉（实测：该账号在列表/KPI/导出里静默消失，而同一个模块的
 * isTestAccountUser 用字面正则判定它「不是测试账号」，两半口径分叉）。
 * 也不能改用 `gte/lt` 区间去模拟「字面前缀」：LIKE 对 ASCII 大小写不敏感，而区间比较是
 * 大小写敏感的，`simB_luowen` / `EvalRound2` 这类账号会因此漏进统计。
 * 结论：SQL 侧一律以 isTestAccountUser 为唯一判据（取回 id/email/name 后过滤），
 * 从结构上保证两半不会再分叉。
 *
 * 性能：这些调用点都在管理端/KPI 查询里，且库内 users 规模有限；同一请求内请只算一次
 * 并把结果传下去（platform-overview.service.ts 就是这么做的）。
 */
export async function findTestAccountUserIds(): Promise<string[]> {
  const rows = await prisma.users.findMany({
    select: { id: true, email: true, name: true, isVirtualLearner: true },
  });
  return rows.filter((row) => row.isVirtualLearner || isTestAccountUser(row)).map((row) => row.id);
}

/**
 * 管理端默认口径（2026-10-21 用户拍板「没有测试，测试只是备注」）：
 * 只排除虚拟学习者（它有自己的域），其余账号一律照常计入——测试/审计账号
 * 只是行内的「测试」备注，不再是一个视角，也不从统计里剔除。
 *
 * 为什么不是「排除虚拟 + 测试」：那是旧的三分模型（真实 / 虚拟 / 测试），
 * 教学组六页曾各挂一枚「真实 / 测试」开关；用户拍板后开关全撤，
 * 口径只剩一件事：虚拟学习者的数据归虚拟学习者域，其余都在教学口径里。
 *
 * ⚠ 2026-12-05 修订：上述「测试账号只是备注」在**业务列表页**上行不通——目标对话 /
 * 学习路径 / 教学会话 / 学习状态 / 复习积压 五页的顶部 KPI 被 e2e_* / vcheck_* 等
 * 批量回归账号拉偏（实测把「平均掌握度」压到 18%、学习路径塞进一批 0% 僵尸路径），
 * 而这些行在表里明明白白挂着「测试」灰标——用户看到的是「你把测试数据算进了业务指标」。
 * 所以五页恢复「排除测试账号」开关，默认开启；本条函数保持原语义不动（它是「非虚拟」，
 * 不等于「真实」），需要排除测试时走下面的 `buildListUserWhere`。
 */
export async function buildNonVirtualUserWhere(
  extra?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return { isVirtualLearner: false, ...(extra || {}) };
}

/**
 * 非虚拟账号 id 清单（虚拟学习者之外的全部账号），供按用户聚合的统计口径复用。
 *
 * extra 可传 Prisma where 片段（如 `{ deletedAt: null }`）把已软删账号排除在业务量口径之外
 * （D6-02：总览任务 KPI 与 statBizUserWhere 同源）；不传时保持历史行为（含软删账号），
 * 供运行量/日志归属等按 userId 聚合的统计继续使用。
 */
export async function findNonVirtualUserIds(extra?: Record<string, unknown>): Promise<string[]> {
  const rows = await prisma.users.findMany({
    ...(extra ? { where: extra } : {}),
    select: { id: true, isVirtualLearner: true },
  });
  return rows.filter((row) => !row.isVirtualLearner).map((row) => row.id);
}

/**
 * 业务列表页的统一口径入口（2026-12-05）：五页（目标对话 / 学习路径 / 教学会话 /
 * 学习状态 / 复习积压）共用这一处，避免每页各写一遍 `includeTest ? ... : ...`。
 *
 * - `excludeTest` = true（**新默认**）：只算真实账号（¬虚拟 ∧ ¬测试/审计），
 *   即 `buildRealUserWhere`；
 * - `excludeTest` = false：退回旧口径 `buildNonVirtualUserWhere`（仅排除虚拟学习者），
 *   用于「我想看含测试的全量」。
 *
 * 同一请求内列表与 KPI 必须用同一份 where —— 否则会出现「表里 3 行、KPI 说 60 条」
 * 的自相矛盾（这正是本次要走查修复的问题）。所以两个入口都收在这个函数上。
 *
 * 为什么参数名是 excludeTest 而不是 includeTest：五页的默认语义变了（默认排除），
 * 沿用 includeTest 会让「传 false 才是默认」显得别扭，而且与 includeTest 的旧含义
 * （按 id 直查虚拟账号的逃生口）会撞车。
 */
export async function buildListUserWhere(
  excludeTest: boolean,
  extra?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  // 软删账号默认不进业务列表/KPI（回收站是单独的状态视角，不走本入口）。
  const withSoftDelete = { deletedAt: null, ...(extra || {}) };
  return excludeTest
    ? buildRealUserWhere(withSoftDelete)
    : buildNonVirtualUserWhere(withSoftDelete);
}

/** 解析查询里的 excludeTest：**缺省视为 true**（默认排除测试账号）。 */
export function parseExcludeTest(raw: unknown): boolean {
  if (raw === undefined || raw === null || raw === '') return true;
  const s = String(raw).toLowerCase();
  return !(s === 'false' || s === '0' || s === 'no');
}

/**
 * 数据范围三档（2026-12-05 用户定稿）：`real | test | all`。
 *
 * 来历：五页原先只有一枚「排除测试账号」开关——「打开 = 排除」是反向双重否定，
 * 而且没法切过去**专门看**测试账号（排查回归数据时最想要的那个视角恰好缺失）。
 * 现在页头是一枚三段器，后端就用同一个枚举，三档互斥且穷尽：
 *
 * - `real`（默认）：¬虚拟 ∧ ¬测试/审计 —— 业务指标该看的数
 * - `test`        ：测试/审计账号（**不含**虚拟学习者）——排查自动化/回归数据
 * - `all`         ：¬虚拟（虚拟学习者始终归自己的域，不进业务页）
 *
 * `includeTest=true` 仍是**按 id 直查**的逃生口（详情页打开某个虚拟账号），
 * 不是一个页面视角，因此在 buildListScopeWhere 里保持原样优先。
 */
export type UserScope = 'real' | 'test' | 'all';

/** 解析 `?scope=`：非法值一律回落到 `real`（缺省即默认档，不让脏参数把页面筛成空）。 */
export function parseUserScope(raw: unknown): UserScope {
  const s = String(raw ?? '').toLowerCase();
  return s === 'test' || s === 'all' ? s : 'real';
}

/**
 * 按三档范围构造 where（业务列表页与总览共用）。
 *
 * extra 会覆盖同名键（如统计口径要补 `deletedAt: null`）。同一请求内列表与 KPI
 * 必须传同一份 scope —— 否则又会出现「表里 3 行、KPI 说 60 条」的自相矛盾。
 *
 * ⚠ test 档**不用 buildTestUserWhere**：那个函数返回的是顶层 `OR` 形状，
 * 被调用方套进 `where.users = ...`（关系过滤）时，Prisma 会把 `OR` 当成**该关系对象内部**
 * 的 OR 解析，语义与「用户 id 在测试清单里」并不等价——实测目标对话页 test 档
 * 返回 36 条（与 real 档一模一样），就是因为这个形状没生效。
 * 这里统一用**正向 id 清单**（测试账号数量有限，不会被 Prisma 拆成 P2029）。
 */
export async function buildScopeUserWhere(
  scope: UserScope,
  extra?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  // 软删账号默认不进业务列表/KPI：除回收站外的口径都应叠加 deletedAt: null。
  // 旧行为把这条留给调用方，结果目标对话/教学会话等页把已删账号的数据算了进去。
  const withSoftDelete = { deletedAt: null, ...(extra || {}) };
  if (scope === 'test') {
    const ids = await findQaAccountIds();
    return {
      // 空集时省掉条件：`id: { in: [] }` 匹配不到任何行，但少一条无用谓词
      ...(ids.length ? { id: { in: ids } } : { id: { in: ['__none__'] } }),
      ...withSoftDelete,
    };
  }
  if (scope === 'all') return buildNonVirtualUserWhere(withSoftDelete);
  return buildRealUserWhere(withSoftDelete);
}

/** 三档范围对应的账号 id 集合（供按 userId 聚合的统计复用，避免再扫一遍 users）。 */
export async function findScopeUserIds(scope: UserScope): Promise<string[]> {
  if (scope === 'test') return findQaAccountIds();
  if (scope === 'all') return findNonVirtualUserIds();
  return findRealUserIds();
}

/**
 * 兼容入口：先把旧的 `excludeTest` 语义翻译成三档，再走上面的单点。
 *
 * 保留它是为了让尚未改成三段器的调用点（以及按 excludeTest 写的既有测试）
 * 行为完全不变：excludeTest=true ≡ scope=real，false ≡ scope=all。
 */
export async function buildListScopeWhere(
  query: Record<string, unknown>,
  extra?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (query.scope !== undefined) return buildScopeUserWhere(parseUserScope(query.scope), extra);
  return buildListUserWhere(parseExcludeTest(query.excludeTest), { deletedAt: null, ...(extra || {}) });
}


/**
 * 真实（非虚拟、非测试/审计）账号 id 清单——历史口径，新代码请用 findNonVirtualUserIds。
 *
 * extra 可传 Prisma where 片段（如 `{ deletedAt: null }`）排除已软删账号；不传时保持历史行为。
 */
export async function findRealUserIds(extra?: Record<string, unknown>): Promise<string[]> {
  const rows = await prisma.users.findMany({
    ...(extra ? { where: extra } : {}),
    select: { id: true, email: true, name: true, isVirtualLearner: true },
  });
  return rows.filter((row) => !row.isVirtualLearner && !isTestAccountUser(row)).map((row) => row.id);
}

/**
 * 真实用户 where 片段（单点入口）：排除虚拟学习者与测试/审计账号。
 * extra 会覆盖同名键（例如统计口径要补 `deletedAt: null`）。
 *
 * ⚠ 2026-10-10（admin 走查 P2029）：notIn 只装「非虚拟」的测试/审计账号 id——
 * 虚拟学习者已由 `isVirtualLearner: false` 布尔谓词排除，再进 notIn 纯属参数浪费。
 * dev.db 实测虚拟学习者 954 + 非 virtual 测试账号 ~200，全量 notIn 直接近千参数上限；
 * Prisma 对 SQLite 的大查询会拆分正向 in，但否定过滤不可拆 → P2029 把
 * /admin/users、平台总览、活动日志三个接口整体打挂。集合语义不变：
 * excluded = virtual ∪ test ≡ ¬virtual ∧ ¬(test ∧ ¬virtual)。
 */
export async function buildRealUserWhere(
  extra?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const rows = await prisma.users.findMany({
    select: { id: true, email: true, name: true, isVirtualLearner: true },
  });
  const nonVirtualTestIds = rows
    .filter((row) => !row.isVirtualLearner && isTestAccountUser(row))
    .map((row) => row.id);
  return {
    isVirtualLearner: false,
    // 空集时省掉 id 条件：既省一条无用条件，也不依赖 `notIn: []` 的语义
    ...(nonVirtualTestIds.length ? { id: { notIn: nonVirtualTestIds } } : {}),
    ...(extra || {}),
  };
}

/**
 * 测试视角 where（2026-10-10 用户拍板：教学组口径开关从「仅真实/含测试（混合）」
 * 改为「真实 / 测试」两个互斥视角）——testOnly = 只看虚拟学习者 + 测试/审计账号。
 * 正向 in 列表（非虚拟测试账号 id 数量有限）可被 Prisma 拆分，无 P2029 风险。
 * 判据与 buildRealUserWhere 同源（isTestAccountUser 单点），extra 覆盖同名键。
 *
 * ⚠ 2026-12-05：本形状（顶层 `OR`）**只能**用在 `where` 的顶层，不能塞进关系过滤
 * （`where.users = buildTestUserWhere()`）——那样 `OR` 会被当成关系对象内部的 OR，
 * 语义与「用户属于测试清单」不等价，实测会静默返回全集。需要三档范围请用
 * `buildScopeUserWhere(scope)`：它的 test 档给的是正向 id 清单，两种用法都安全。
 * 本函数目前无生产调用点，保留是为兼容既有测试与将来需要「虚拟 ∪ 测试」的顶层查询。
 */
export async function buildTestUserWhere(
  extra?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const rows = await prisma.users.findMany({
    select: { id: true, email: true, name: true, isVirtualLearner: true },
  });
  const nonVirtualTestIds = rows
    .filter((row) => !row.isVirtualLearner && isTestAccountUser(row))
    .map((row) => row.id);
  return {
    OR: [
      { isVirtualLearner: true },
      ...(nonVirtualTestIds.length ? [{ id: { in: nonVirtualTestIds } }] : []),
    ],
    ...(extra || {}),
  };
}

/** 测试账号（有凭据的 QA / 审计账号）id 清单：**不含虚拟学习者**。
 *  虚拟学习者是无凭据的仿真身份，归「虚拟学习者」域；教学组六页的「测试」视角
 *  只放 QA 账号（2026-10-21 用户拍板「教学组彻底剔除虚拟」）。 */
export async function findQaAccountIds(): Promise<string[]> {
  const rows = await prisma.users.findMany({
    select: { id: true, email: true, name: true, isVirtualLearner: true },
  });
  return rows
    .filter((row) => !row.isVirtualLearner && isTestAccountUser(row))
    .map((row) => row.id);
}

/**
 * 教学组「测试」视角 where：只看测试/审计账号，虚拟学习者不在内。
 *
 * 与 buildTestUserWhere（虚拟 ∪ 测试）的差别只有这一条：虚拟学习者的教与学归
 * 虚拟学习者域（列表 / 详情控制台 / 会话座舱），不再混进教学口径——否则同一个
 * 虚拟学习者有两个入口、两个详情（用户与学习者点进去是账号+学习档案，
 * 虚拟学习者点进去是仿真控制台），且「测试」一词同时指 QA 数据与产品仿真流量。
 *
 * 空集时必须落到空列表（in: []），不能退化成「不加条件」——那会把全部账号放回来。
 */
export async function buildQaUserWhere(
  extra?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const ids = await findQaAccountIds();
  return {
    isVirtualLearner: false,
    id: { in: ids.length ? ids : ['__no_qa_account__'] },
    ...(extra || {}),
  };
}
