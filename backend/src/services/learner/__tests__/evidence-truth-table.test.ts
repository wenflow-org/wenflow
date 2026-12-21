const learningPathFindFirst = jest.fn();
const teachingSessionFindUnique = jest.fn();
const learnerEvidenceFindMany = jest.fn();

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: {
    learning_paths: { findFirst: learningPathFindFirst },
    teaching_sessions: { findUnique: teachingSessionFindUnique },
    learner_evidence: { findMany: learnerEvidenceFindMany },
  },
}));

import {
  BLOCKED_REASON_MESSAGES,
  DELAYED_PROBE_WINDOW_HOURS,
  EVIDENCE_TRUTH_TABLE_VERSION,
  FOUR_LABELS,
  deriveEvidenceTruthTable,
  loadEvidenceTruthTable,
  readKcRosterFromAnnotation,
  type EvidenceLedgerRowInput,
  type TruthTableKcInput,
} from '../evidence-truth-table';

const HOUR = 60 * 60 * 1000;
const T0 = Date.parse('2026-12-20T02:52:35.221Z');

const ROSTER: TruthTableKcInput[] = [
  { kcId: 'kc-1a', kcName: 'KC A', conceptId: 'concept-1', truthCardSourceStatus: 'verified', transferProbeSeeds: ['seed-1', 'seed-2'] },
  { kcId: 'kc-1b', kcName: 'KC B', conceptId: 'concept-1', truthCardSourceStatus: 'verified' },
];

function activePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    status: 'active',
    truthCardSourceStatus: 'verified',
    kcId: 'kc-1a',
    kcName: 'KC A',
    criterionId: 'kc-1a.c1',
    criterionText: 'criterion text',
    quote: { messageId: 101, start: 0, end: 12, sha256: 'sha', text: '学习者原话' },
    level: 'far',
    independence: 'spontaneous',
    independent: true,
    correct: true,
    wrongConcept: null,
    confidence: 0.85,
    coveredEligible: true,
    answerExposureLog: { cap: 'none' },
    ...overrides,
  };
}

function row(id: string, payload: Record<string, unknown> | string, opts: Partial<EvidenceLedgerRowInput> = {}): EvidenceLedgerRowInput {
  return {
    id,
    sessionId: 'sess-1',
    evidenceType: 'transfer:evidence',
    payload: typeof payload === 'string' ? payload : JSON.stringify(payload),
    occurredAt: new Date(T0),
    ...opts,
  };
}

function derive(rows: EvidenceLedgerRowInput[], extra: Partial<Parameters<typeof deriveEvidenceTruthTable>[0]> = {}) {
  return deriveEvidenceTruthTable({
    rows,
    kcs: ROSTER,
    scope: { userId: 'u1', pathId: 'p1', sessionId: 'sess-1', taskId: 't1' },
    now: new Date(T0 + 2 * HOUR),
    ...extra,
  });
}

function kcOf(table: ReturnType<typeof derive>, kcId: string) {
  const kc = table.kcs.find((k) => k.kcId === kcId);
  if (!kc) throw new Error('missing kc ' + kcId);
  return kc;
}

describe('evidence-truth-table: 只读投影与四标签（C3）', () => {
  beforeEach(() => jest.clearAllMocks());

  it('空账本：四标签全 false，不发明 met；draft truthCard 记待审校', () => {
    const table = deriveEvidenceTruthTable({
      rows: [],
      kcs: [
        { kcId: 'kc-1a', kcName: 'A', truthCardSourceStatus: 'verified' },
        { kcId: 'kc-1b', kcName: 'B', truthCardSourceStatus: 'draft' },
      ],
      scope: { userId: 'u1', pathId: 'p1' },
      now: new Date(T0),
    });
    expect(table.version).toBe(EVIDENCE_TRUTH_TABLE_VERSION);
    expect(table.advisory).toBe(true);
    expect(table.hardGate).toBe(false);
    expect('met' in table).toBe(false);
    expect(table.labels).toEqual(FOUR_LABELS);
    expect(FOUR_LABELS).toEqual({ covered: '覆盖', independent: '独立', learned: '已学会', mastered: '已掌握' });
    expect(table.totals).toMatchObject({ totalKcs: 2, covered: 0, independent: 0, learned: 0, mastered: 0, activeRows: 0, needsReviewRows: 0 });
    expect(table.kcs.map((k) => k.kcId)).toEqual(['kc-1a', 'kc-1b']);
    for (const kc of table.kcs) {
      expect(kc).toMatchObject({ covered: false, independent: false, learned: false, mastered: false });
    }
    expect(kcOf(table, 'kc-1a').blockedReasons.map((r) => r.code)).toEqual(['no-transfer-evidence']);
    expect(kcOf(table, 'kc-1b').blockedReasons.map((r) => r.code)).toEqual(['no-transfer-evidence', 'truthcard-not-verified']);
    expect(kcOf(table, 'kc-1b').truthCardStatus).toBe('draft');
    expect(table.blockedReasons.find((r) => r.code === 'no-transfer-evidence')).toMatchObject({ count: 2, kcIds: ['kc-1a', 'kc-1b'] });
  });

  it('cued 只算 covered 不算 independent；UI 不能再把覆盖当独立', () => {
    const table = derive([row('e1', activePayload({ level: 'near', independence: 'cued', independent: false }))]);
    const kc = kcOf(table, 'kc-1a');
    expect(kc).toMatchObject({ covered: true, independent: false, learned: false, mastered: false });
    expect(kc.blockedReasons.map((r) => r.code)).toEqual(['covered-not-independent']);
    expect(kc.evidence[0]).toMatchObject({ counted: true, countedForIndependent: false, independence: 'cued', independent: false });
    expect(table.totals).toMatchObject({ covered: 1, independent: 0, learned: 0, mastered: 0 });
  });

  it('active+verified+spontaneous far 算已学会，但 24h 内不授予已掌握（待延迟确认）', () => {
    const table = derive([row('e1', activePayload())], { now: new Date(T0 + 2 * HOUR) });
    const kc = kcOf(table, 'kc-1a');
    expect(kc).toMatchObject({ covered: true, independent: true, learned: true, mastered: false });
    expect(kc.blockedReasons.map((r) => r.code)).toEqual(['delayed-confirmation-pending']);
    expect(kc.delayedConfirmation).toMatchObject({ satisfied: false, anchorEvidenceId: 'e1', dueAt: new Date(T0 + 24 * HOUR).toISOString(), gapHours: null });
    expect(kc.delayedConfirmation.rule).toContain('retention:probe:result does not count');
    const plan = table.delayedMasteryPlan.find((p) => p.kcId === 'kc-1a')!;
    expect(plan).toMatchObject({ state: 'awaiting', reason: 'min-delay-not-reached', anchorEvidenceId: 'e1' });
    expect(plan.dueAt).toBe(new Date(T0 + 24 * HOUR).toISOString());
    expect(plan.windowEndsAt).toBe(new Date(T0 + 72 * HOUR).toISOString());
    expect(plan.probeSeeds).toEqual(['seed-1', 'seed-2']);
    expect(plan.countsForMastery).toBe('only-new-transfer-evidence-row-judged-by-transfer-judge');
  });

  it('满 24h 且不同 session 的第二条独立正确证据 → 已掌握；70h 内 state=due，过期 overdue', () => {
    const rows = [
      row('e1', activePayload(), { sessionId: 'sess-1', occurredAt: new Date(T0) }),
      row('e2', activePayload({ criterionId: 'kc-1a.c2', level: 'near', independence: 'open_invite' }), { sessionId: 'sess-2', occurredAt: new Date(T0 + 24 * HOUR) }),
    ];
    const table = derive(rows, { now: new Date(T0 + 30 * HOUR) });
    const kc = kcOf(table, 'kc-1a');
    expect(kc).toMatchObject({ covered: true, independent: true, learned: true, mastered: true });
    expect(kc.blockedReasons).toEqual([]);
    expect(kc.delayedConfirmation).toMatchObject({ satisfied: true, anchorEvidenceId: 'e1', confirmationEvidenceId: 'e2', gapHours: 24 });
    expect(table.totals.masteredKcs).toEqual(['kc-1a']);
    expect(table.delayedMasteryPlan.find((p) => p.kcId === 'kc-1a')!.state).toBe('confirmed');
    // 同一对证据，现在处于 24–72h 窗口内但尚未有第二条 → due
    const dueTable = derive([rows[0]], { now: new Date(T0 + 25 * HOUR) });
    expect(kcOf(dueTable, 'kc-1a').blockedReasons.map((r) => r.code)).toEqual(['delayed-confirmation-due']);
    expect(dueTable.delayedMasteryPlan.find((p) => p.kcId === 'kc-1a')!).toMatchObject({ state: 'due', reason: 'delayed-probe-due' });
    // 超过 72h 仍没有第二条 → overdue，但仍不算 mastered
    const overdueTable = derive([rows[0]], { now: new Date(T0 + (DELAYED_PROBE_WINDOW_HOURS + 1) * HOUR) });
    expect(kcOf(overdueTable, 'kc-1a').mastered).toBe(false);
    expect(overdueTable.delayedMasteryPlan.find((p) => p.kcId === 'kc-1a')!).toMatchObject({ state: 'overdue', reason: 'delayed-probe-window-passed' });
  });

  it('同一 session 内相隔 30h 的两条不能算延迟确认；两条 near 无 far 也不能 mastered', () => {
    const sameSession = [
      row('e1', activePayload(), { sessionId: 'sess-1', occurredAt: new Date(T0) }),
      row('e2', activePayload({ level: 'near' }), { sessionId: 'sess-1', occurredAt: new Date(T0 + 30 * HOUR) }),
    ];
    const t1 = derive(sameSession, { now: new Date(T0 + 31 * HOUR) });
    expect(kcOf(t1, 'kc-1a').mastered).toBe(false);
    expect(kcOf(t1, 'kc-1a').delayedConfirmation.satisfied).toBe(false);
    expect(kcOf(t1, 'kc-1a').blockedReasons.map((r) => r.code)).toContain('delayed-confirmation-due');
    const nearOnly = [
      row('e1', activePayload({ level: 'near' }), { sessionId: 'sess-1', occurredAt: new Date(T0) }),
      row('e2', activePayload({ level: 'near', independence: 'open_invite' }), { sessionId: 'sess-2', occurredAt: new Date(T0 + 24 * HOUR) }),
    ];
    const t2 = derive(nearOnly, { now: new Date(T0 + 30 * HOUR) });
    expect(kcOf(t2, 'kc-1a')).toMatchObject({ independent: true, learned: true, mastered: false });
    expect(kcOf(t2, 'kc-1a').blockedReasons.map((r) => r.code)).toEqual(['far-evidence-missing']);
    expect(t2.delayedMasteryPlan.find((p) => p.kcId === 'kc-1a')!).toMatchObject({ state: 'not-eligible', reason: 'far-independent-required' });
  });

  it('未修复的 wrongConcept 阻塞 mastered；已 addressed 不阻塞', () => {
    const pair = [
      row('e1', activePayload(), { sessionId: 'sess-1', occurredAt: new Date(T0) }),
      row('e2', activePayload({ criterionId: 'kc-1a.c2' }), { sessionId: 'sess-2', occurredAt: new Date(T0 + 24 * HOUR) }),
      row('e3', activePayload({ level: 'near', independence: 'cued', independent: false, wrongConcept: { label: '错误概念', claim: '秩等于箭头个数' } }), { sessionId: 'sess-2', occurredAt: new Date(T0 + 2 * HOUR) }),
    ];
    const open = derive(pair, { now: new Date(T0 + 30 * HOUR) });
    expect(kcOf(open, 'kc-1a')).toMatchObject({ covered: true, independent: true, learned: true, mastered: false });
    expect(kcOf(open, 'kc-1a').blockedReasons.map((r) => r.code)).toContain('wrong-concept-open');
    expect(kcOf(open, 'kc-1a').counts.wrongConceptOpenRows).toBe(1);
    const e3 = kcOf(open, 'kc-1a').evidence.find((e) => e.evidenceId === 'e3')!;
    expect(e3).toMatchObject({ counted: false, isWrongConceptOpen: true, wrongConcept: '错误概念 / 秩等于箭头个数' });
    const repaired = [pair[0], pair[1], row('e3', activePayload({ level: 'near', independence: 'cued', independent: false, wrongConcept: { label: '错误概念', claim: 'x' }, repairStatus: 'addressed' }), { sessionId: 'sess-2', occurredAt: new Date(T0 + 2 * HOUR) })];
    const fixed = derive(repaired, { now: new Date(T0 + 30 * HOUR) });
    expect(kcOf(fixed, 'kc-1a')).toMatchObject({ mastered: true });
    expect(kcOf(fixed, 'kc-1a').blockedReasons).toEqual([]);
  });

  it('needs_review / draft truthCard 的行必须在证据卡里可见但不计入；即使其他 active 行已 covered 也提示待审校', () => {
    const rows = [
      row('e-active', activePayload(), { sessionId: 'sess-2', occurredAt: new Date(T0 + 1 * HOUR) }),
      row('e-review', activePayload({ status: 'needs_review', truthCardSourceStatus: 'draft', criterionId: 'kc-1a.c1' }), { sessionId: 'sess-1' }),
      row('e-disputed', activePayload({ status: 'disputed', criterionId: 'kc-1a.c2' }), { sessionId: 'sess-1' }),
    ];
    const table = derive(rows, { now: new Date(T0 + 2 * HOUR) });
    const kc = kcOf(table, 'kc-1a');
    expect(kc).toMatchObject({ covered: true, independent: true, learned: true, mastered: false });
    expect(kc.counts).toMatchObject({ allRows: 3, activeRows: 1, countedRows: 1, countedIndependentRows: 1, needsReviewRows: 2 });
    expect(kc.blockedReasons.map((r) => r.code)).toEqual(['evidence-needs-review', 'delayed-confirmation-pending']);
    const reviewCard = kc.evidence.find((e) => e.evidenceId === 'e-review')!;
    expect(reviewCard).toMatchObject({ status: 'needs_review', counted: false, isNeedsReview: true });
    expect(reviewCard.notCountedReasons).toEqual(expect.arrayContaining(['evidence-needs-review', 'truthcard-not-verified']));
    expect(table.totals).toMatchObject({ activeRows: 1, needsReviewRows: 2 });
    // 只用 needs_review 行：covered 必须 false
    const reviewOnly = derive([rows[1]], { now: new Date(T0 + 2 * HOUR) });
    expect(kcOf(reviewOnly, 'kc-1a').covered).toBe(false);
    // roster 当前 truthCard 为 verified：历史 draft 行按 evidence-needs-review 提示（不重复报 truthcard-not-verified）
    expect(kcOf(reviewOnly, 'kc-1a').blockedReasons.map((r) => r.code)).toEqual(['evidence-needs-review']);
  });

  it('不做默认语义兜底：缺字段 / restate / 低置信 / 错答 / told / coveredEligible=false 一律不计入', () => {
    const rows = [
      row('restate', activePayload({ level: 'restate' })),
      row('lowconf', activePayload({ confidence: 0.69 })),
      row('wrong', activePayload({ correct: false })),
      row('told', activePayload({ independence: 'cued', independent: false, coveredEligible: false, answerExposureLog: { cap: 'told' } })),
      row('no-level', activePayload({ level: undefined })),
      row('no-indep', activePayload({ independence: undefined, independent: undefined })),
      row('no-conf', activePayload({ confidence: undefined })),
      row('scaffolded', activePayload({ independence: 'scaffolded', independent: false })),
    ];
    const table = derive(rows, { now: new Date(T0 + 2 * HOUR) });
    const kc = kcOf(table, 'kc-1a');
    expect(kc).toMatchObject({ covered: false, independent: false, learned: false, mastered: false });
    expect(kc.counts).toMatchObject({ allRows: 8, activeRows: 8, countedRows: 0 });
    expect(kc.blockedReasons.map((r) => r.code)).toEqual(['evidence-not-counted']);
    const byId = new Map(kc.evidence.map((e) => [e.evidenceId, e]));
    for (const id of ['restate', 'lowconf', 'wrong', 'told', 'no-level', 'no-indep', 'no-conf', 'scaffolded']) {
      expect(byId.get(id)!.counted).toBe(false);
      expect(byId.get(id)!.notCountedReasons.length).toBeGreaterThan(0);
    }
    expect(byId.get('told')!.exposureCap).toBe('told');
    expect(byId.get('restate')!.level).toBe('restate');
    expect(byId.get('no-level')!.level).toBeNull();
    expect(byId.get('no-indep')!.independence).toBeNull();
    expect(byId.get('no-conf')!.confidence).toBeNull();
  });

  it('exposure=told 即使 independence 仍是 spontaneous 也不能算 covered（coveredEligible=false）', () => {
    const table = derive([row('e1', activePayload({ coveredEligible: false, answerExposureLog: { cap: 'told' } }))]);
    const kc = kcOf(table, 'kc-1a');
    expect(kc.covered).toBe(false);
    expect(kc.evidence[0].counted).toBe(false);
    expect(kc.evidence[0].notCountedReasons).toContain('evidence-not-counted');
  });

  it('独立字段显式 independent=false 时不算独立（即使 independence 枚举为 spontaneous）', () => {
    const table = derive([row('e1', activePayload({ independent: false }))]);
    expect(kcOf(table, 'kc-1a')).toMatchObject({ covered: true, independent: false, learned: false });
  });

  it('retention:probe:result（24–72h 保持探针）不计入掌握或任何四标签', () => {
    const retention: EvidenceLedgerRowInput = {
      id: 'rp1', sessionId: 'sess-1', evidenceType: 'retention:probe:result',
      payload: JSON.stringify({ probeId: 'p1', conceptKey: 'KC A', passed: true, judgedBy: 'code', detail: 'ok', occurredAt: new Date(T0 + 30 * HOUR).toISOString() }),
      occurredAt: new Date(T0 + 30 * HOUR),
    };
    const table = derive([row('e1', activePayload(), { sessionId: 'sess-1', occurredAt: new Date(T0) }), retention], { now: new Date(T0 + 31 * HOUR) });
    const kc = kcOf(table, 'kc-1a');
    expect(kc.mastered).toBe(false);
    expect(kc.learned).toBe(true);
    expect(table.totals.ignoredRetentionProbeRows).toBe(1);
    expect(kc.evidence.some((e) => e.evidenceId === 'rp1')).toBe(false);
    expect(kc.blockedReasons.map((r) => r.code)).toEqual(['delayed-confirmation-due']);
    expect(table.delayedMasteryPlan.find((p) => p.kcId === 'kc-1a')!.state).toBe('due');
  });

  it('无效 payload / 缺 kcId 计诊断且不抛错；roster 外的 KC 被忽略（不污染分母）', () => {
    const rows: EvidenceLedgerRowInput[] = [
      row('good', activePayload()),
      row('bad-json', 'not-json'),
      row('no-kc', activePayload({ kcId: undefined })),
      row('other-kc', activePayload({ kcId: 'kc-999', kcName: 'other' })),
      { id: 'ret', sessionId: 'sess-1', evidenceType: 'retention:probe:result', payload: '{}', occurredAt: new Date(T0) },
    ];
    const table = derive(rows);
    expect(table.totals.invalidPayloadRows).toBe(2);
    expect(table.totals.ignoredOutOfRosterRows).toBe(1);
    expect(table.totals.ignoredRetentionProbeRows).toBe(1);
    expect(table.kcs.map((k) => k.kcId)).toEqual(['kc-1a', 'kc-1b']);
    expect(kcOf(table, 'kc-1a').covered).toBe(true);
  });

  it('未提供 roster 时从账本发现 KC；evidenceUnavailableKcIds 只作如实 blocked reason，不猜语义', () => {
    const table = deriveEvidenceTruthTable({
      rows: [row('e1', activePayload({ kcId: 'kc-x', kcName: 'X' }))],
      scope: { userId: 'u1', pathId: 'p1' },
      now: new Date(T0 + 2 * HOUR),
      evidenceUnavailableKcIds: ['kc-y'],
    });
    expect(table.kcs.map((k) => k.kcId)).toEqual(['kc-x']);
    expect(kcOf(table, 'kc-x').covered).toBe(true);
    // unavailable 只影响已是 roster 的 KC（kc-y 不在 roster/rows 中 → 不发明该类）
    const withRoster = deriveEvidenceTruthTable({
      rows: [],
      kcs: [{ kcId: 'kc-y', kcName: 'Y', truthCardSourceStatus: 'verified' }],
      scope: { userId: 'u1', pathId: 'p1' },
      now: new Date(T0),
      evidenceUnavailableKcIds: ['kc-y'],
    });
    expect(kcOf(withRoster, 'kc-y').blockedReasons.map((r) => r.code)).toEqual(['evidence-unavailable', 'no-transfer-evidence']);
    expect(BLOCKED_REASON_MESSAGES['evidence-unavailable']).toContain('未记为没学会');
  });

  it('同一条消息多 criterion 行各自进证据卡，但都正确计入（去重留给 BKT 层）', () => {
    const rows = [
      row('e1', activePayload({ criterionId: 'kc-1a.c1' })),
      row('e2', activePayload({ criterionId: 'kc-1a.c2' })),
    ];
    const kc = kcOf(derive(rows), 'kc-1a');
    expect(kc.evidence).toHaveLength(2);
    expect(kc.counts.countedRows).toBe(2);
    expect(kc.covered).toBe(true);
  });
});

describe('evidence-truth-table: KC roster 读取', () => {
  const template = JSON.stringify({
    kcAnnotation: {
      conceptKcs: [
        { conceptId: 'concept-1', kcs: [
          { kcId: 'kc-1a', name: 'KC A', truthCard: { sourceStatus: 'verified', transferProbeSeeds: ['s1', 's2'] } },
          { kcId: 'kc-1b', name: 'KC B', truthCard: { sourceStatus: 'draft' } },
        ] },
        { conceptId: 'concept-2', kcs: [
          { kcId: 'kc-2a', name: 'KC 2A', truthCard: { sourceStatus: 'verified' } },
          { kcId: 'kc-1a', name: 'duplicate kc-1a must be ignored', truthCard: { sourceStatus: 'draft' } },
        ] },
      ],
      taskKcLinks: [
        { taskId: 'task-1', linkedKCs: ['kc-2a', 'kc-1a'] },
        { taskKey: 'task-key-2', linkedKCs: ['kc-1b'] },
      ],
    },
  });

  it('读取顶层 conceptKcs + 按 kcId 去重 + 带出 probeSeeds/状态', () => {
    const roster = readKcRosterFromAnnotation(template, null);
    expect(roster.map((k) => k.kcId)).toEqual(['kc-1a', 'kc-1b', 'kc-2a']);
    expect(roster[0]).toMatchObject({ kcName: 'KC A', conceptId: 'concept-1', truthCardSourceStatus: 'verified', transferProbeSeeds: ['s1', 's2'] });
    expect(roster[1]).toMatchObject({ truthCardSourceStatus: 'draft', kcName: 'KC B' });
  });

  it('taskKcLinks 命中时只取 linkedKCs（保持 primary-first 顺序）；未命中回退全部 KC', () => {
    expect(readKcRosterFromAnnotation(template, 'task-1').map((k) => k.kcId)).toEqual(['kc-2a', 'kc-1a']);
    expect(readKcRosterFromAnnotation(template, 'task-key-2').map((k) => k.kcId)).toEqual(['kc-1b']);
    expect(readKcRosterFromAnnotation(template, 'task-unknown').map((k) => k.kcId)).toEqual(['kc-1a', 'kc-1b', 'kc-2a']);
  });

  it('坏模板 / 缺失 annotation 返回空 roster，不抛错', () => {
    expect(readKcRosterFromAnnotation(null, null)).toEqual([]);
    expect(readKcRosterFromAnnotation('not-json', null)).toEqual([]);
    expect(readKcRosterFromAnnotation(JSON.stringify({ kcAnnotation: {} }), null)).toEqual([]);
  });
});

describe('evidence-truth-table: DB loader（只读、归属校验）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    learningPathFindFirst.mockResolvedValue({
      id: 'p1', title: 'Path title',
      aiPromptTemplate: JSON.stringify({ kcAnnotation: {
        conceptKcs: [{ conceptId: 'concept-1', kcs: [
          { kcId: 'kc-1a', name: 'KC A', truthCard: { sourceStatus: 'verified', transferProbeSeeds: ['s1'] } },
          { kcId: 'kc-1b', name: 'KC B', truthCard: { sourceStatus: 'verified' } },
        ] }],
        taskKcLinks: [{ taskId: 'task-1', linkedKCs: ['kc-1a', 'kc-1b'] }],
      } }),
    });
    teachingSessionFindUnique.mockResolvedValue({ id: 'sess-1', userId: 'u1', learningPathId: 'p1', taskId: 'task-1' });
    learnerEvidenceFindMany.mockResolvedValue([
      { id: 'e1', sessionId: 'sess-1', taskId: 'task-1', evidenceType: 'transfer:evidence', payload: JSON.stringify(activePayload()), occurredAt: new Date(T0), createdAt: new Date(T0) },
      { id: 'rp1', sessionId: 'sess-1', taskId: 'task-1', evidenceType: 'retention:probe:result', payload: JSON.stringify({ passed: true }), occurredAt: new Date(T0 + HOUR), createdAt: new Date(T0 + HOUR) },
    ]);
  });

  it('只读加载：校验 path 归属、session 归属，并从 session 补 taskId；retention 行只计数', async () => {
    const loaded = await loadEvidenceTruthTable({ userId: 'u1', pathId: 'p1', sessionId: 'sess-1', now: new Date(T0 + 2 * HOUR) });
    expect(loaded).not.toBeNull();
    expect(loaded!.pathTitle).toBe('Path title');
    const t = loaded!.table;
    expect(t.scope).toEqual({ userId: 'u1', pathId: 'p1', sessionId: 'sess-1', taskId: 'task-1' });
    expect(t.totals).toMatchObject({ totalKcs: 2, covered: 1, independent: 1, mastered: 0, ignoredRetentionProbeRows: 1 });
    expect(learningPathFindFirst).toHaveBeenCalledWith({ where: { id: 'p1', userId: 'u1' }, select: { id: true, title: true, aiPromptTemplate: true } });
    expect(teachingSessionFindUnique).toHaveBeenCalledWith({ where: { id: 'sess-1' }, select: { id: true, userId: true, learningPathId: true, taskId: true } });
    const findArgs = learnerEvidenceFindMany.mock.calls[0][0];
    expect(findArgs.where).toEqual({ userId: 'u1', pathId: 'p1', evidenceType: { in: ['transfer:evidence', 'retention:probe:result'] } });
    // 只读：mock 里没有 create/update，且 loader 没有调用任何写接口
    expect(Object.keys(learnerEvidenceFindMany.mock.calls[0][0])).toEqual(expect.arrayContaining(['where', 'orderBy', 'select']));
  });

  it('path 不属于用户 → null；session 属于别人或别的 path → null', async () => {
    learningPathFindFirst.mockResolvedValueOnce(null);
    await expect(loadEvidenceTruthTable({ userId: 'u1', pathId: 'p1' })).resolves.toBeNull();

    teachingSessionFindUnique.mockResolvedValueOnce({ id: 'sess-1', userId: 'other', learningPathId: 'p1', taskId: 'task-1' });
    await expect(loadEvidenceTruthTable({ userId: 'u1', pathId: 'p1', sessionId: 'sess-1' })).resolves.toBeNull();

    teachingSessionFindUnique.mockResolvedValueOnce({ id: 'sess-1', userId: 'u1', learningPathId: 'p-other', taskId: 'task-1' });
    await expect(loadEvidenceTruthTable({ userId: 'u1', pathId: 'p1', sessionId: 'sess-1' })).resolves.toBeNull();

    teachingSessionFindUnique.mockResolvedValueOnce(null);
    await expect(loadEvidenceTruthTable({ userId: 'u1', pathId: 'p1', sessionId: 'sess-x' })).resolves.toBeNull();
  });

  it('缺少 userId/pathId 直接 null（不查库）', async () => {
    await expect(loadEvidenceTruthTable({ userId: '', pathId: 'p1' })).resolves.toBeNull();
    await expect(loadEvidenceTruthTable({ userId: 'u1', pathId: '' })).resolves.toBeNull();
    expect(learningPathFindFirst).not.toHaveBeenCalled();
  });
});