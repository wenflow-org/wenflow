/**
 * truthCard v1 core tests (P1).
 *
 * Covers: valid cards (draft/disputed/verified), each structural group,
 * ids/duplicates/ranges/references, the source gate (validate rejects,
 * normalize downgrades), identity normalization (stale/missing conceptId/kcId),
 * the compact prompt projection, criteria view, and isTruthCard.
 */
import educationFixture from '../__fixtures__/truth-cards/education.json';
import psychologyFixture from '../__fixtures__/truth-cards/psychology.json';
import {
  TRUTH_CARD_SCHEMA,
  TRUTH_CARD_VERSION_RE,
  compactTruthCardForPrompt,
  isTruthCard,
  normalizeTruthCard,
  normalizeTruthCardWithDiagnostics,
  truthCardCriteria,
  validateTruthCard,
  type TruthCardV1,
} from '../truth-card';

type MutableCard = Record<string, unknown>;
type CardMutation = (card: MutableCard) => void;
type RejectionCase = [label: string, mutation: CardMutation, fragment: string];

const education = educationFixture as unknown as TruthCardV1;
const psychology = psychologyFixture as unknown as TruthCardV1;

const TEST_REVIEWER = 'test-fixture-reviewer';
const TEST_DATE = '2026-12-17';

const FROZEN_FIELDS = [
  'schema',
  'truthCardVersion',
  'conceptId',
  'kcId',
  'name',
  'shortLabel',
  'claim',
  'criteria',
  'mechanism',
  'coreContrasts',
  'boundaryCases',
  'commonMisconceptions',
  'caseBank',
  'masteryAction',
  'transferProbeSeeds',
  'authorityRefs',
  'sourceStatus',
  'reviewedBy',
  'halfLifeTier',
];

const PROMPT_FIELDS = [
  'truthCardVersion',
  'kcId',
  'conceptId',
  'name',
  'shortLabel',
  'claim',
  'criteria',
  'mechanism',
  'coreContrasts',
  'boundaryCases',
  'commonMisconceptions',
  'caseBank',
  'masteryAction',
  'transferProbeSeeds',
  'sourceStatus',
  'verified',
];

function cloneValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function cardRecord(base: TruthCardV1 = education): MutableCard {
  return cloneValue(base) as unknown as MutableCard;
}

function mutate(base: TruthCardV1, mutation: CardMutation): MutableCard {
  const card = cardRecord(base);
  mutation(card);
  return card;
}

function listAt(card: MutableCard, key: string): MutableCard[] {
  return card[key] as MutableCard[];
}

function expectInvalid(raw: unknown): string[] {
  const result = validateTruthCard(raw);
  // Use `in` narrowing: tsconfig.tests.json inherits strictNullChecks:false, under
  // which a boolean-literal discriminant (`result.ok`) does not narrow.
  if ('card' in result) throw new Error('expected truthCard to be rejected, but it was accepted');
  return result.errors;
}

function errorText(raw: unknown): string {
  return expectInvalid(raw).join(' | ');
}

function expectInvalidWith(raw: unknown, fragment: string): void {
  expect(errorText(raw)).toContain(fragment);
}

function expectValid(raw: unknown): TruthCardV1 {
  const result = validateTruthCard(raw);
  if ('errors' in result) throw new Error('expected valid truthCard, got: ' + result.errors.join(' | '));
  return result.card;
}

function mustCard(value: TruthCardV1 | null | undefined): TruthCardV1 {
  if (!value) throw new Error('expected a truthCard, got null/undefined');
  return value;
}

function verifyFirstRef(card: MutableCard): void {
  const ref = listAt(card, 'authorityRefs')[0];
  ref.verifiedBy = TEST_REVIEWER;
  ref.verifiedAt = TEST_DATE;
}

function verifiedCard(base: TruthCardV1 = education): MutableCard {
  const card = cardRecord(base);
  card.sourceStatus = 'verified';
  card.reviewedBy = TEST_REVIEWER;
  card.reviewedAt = TEST_DATE;
  verifyFirstRef(card);
  return card;
}

function draftWithoutAuthorityRefs(): MutableCard {
  const card = cardRecord();
  card.authorityRefs = [];
  for (const boundaryCase of listAt(card, 'boundaryCases')) delete boundaryCase.sourceRef;
  for (const bankItem of listAt(card, 'caseBank')) delete bankItem.sourceRef;
  return card;
}

describe('truthCard v1 constants and fixtures', () => {
  it('exposes the frozen schema string and version pattern', () => {
    expect(TRUTH_CARD_SCHEMA).toBe('truthCard/v1');
    expect(TRUTH_CARD_VERSION_RE.test('truthCard/v1@2026-12-17.1')).toBe(true);
    expect(TRUTH_CARD_VERSION_RE.test('truthCard/v1@2026-12-17.10')).toBe(true);
    expect(TRUTH_CARD_VERSION_RE.test('truthCard/v1@2026-12-17')).toBe(false);
    expect(TRUTH_CARD_VERSION_RE.test('truthCard/v2@2026-12-17.1')).toBe(false);
    expect(TRUTH_CARD_VERSION_RE.test('truthCard/v1@2026/12/17.1')).toBe(false);
    expect(TRUTH_CARD_VERSION_RE.test('truthCard/v1@2026-12-17.1.2')).toBe(false);
    expect(TRUTH_CARD_VERSION_RE.test(' truthCard/v1@2026-12-17.1')).toBe(false);
  });

  it('education fixture matches the pedagogy kc-1a example and is truthfully a draft', () => {
    const card = expectValid(education);
    expect(card.schema).toBe('truthCard/v1');
    expect(card.kcId).toBe('kc-1a');
    expect(card.conceptId).toBe('cpt_edu_kc1a_essence');
    expect(card.name).toBe('教育本质的属加种差界定');
    expect(card.shortLabel).toBe('属加种差');
    expect(card.claim).toContain('有目的地培养人的社会活动');
    expect(card.criteria.map((criterion) => criterion.id)).toEqual(['kc-1a.c1', 'kc-1a.c2']);
    expect(card.boundaryCases.map((boundaryCase) => boundaryCase.kind)).toEqual(['in', 'contested', 'out']);
    expect(card.caseBank.map((bankItem) => bankItem.role)).toEqual(['near', 'counterexample']);
    expect(card.authorityRefs[0].refId).toBe('a1');
    expect(card.authorityRefs[0].verifiedBy).toBeNull();
    expect(card.authorityRefs[0].verifiedAt).toBeNull();
    expect(card.sourceStatus).toBe('draft');
    expect(card.reviewedBy).toBeNull();
    expect(card.halfLifeTier).toBe('core');
    expect(card).toEqual(education);
  });

  it('psychology fixture is structurally valid and truthfully a draft (no invented reviewer)', () => {
    const card = expectValid(psychology);
    expect(card.kcId).toBe('kc-1a');
    expect(card.conceptId).toBe('cpt_psy_kc1a_attribution');
    expect(card.name).toBe('归因三维度的可观察判据');
    expect(card.claim).toContain('可控性');
    expect(card.claim).toContain('习得性无助');
    expect(card.criteria.length).toBeGreaterThanOrEqual(1);
    expect(card.boundaryCases.some((boundaryCase) => boundaryCase.kind === 'out')).toBe(true);
    expect(card.boundaryCases.some((boundaryCase) => boundaryCase.kind === 'in' || boundaryCase.kind === 'contested')).toBe(true);
    expect(card.sourceStatus).toBe('draft');
    expect(card.reviewedBy).toBeNull();
    for (const ref of card.authorityRefs) {
      expect(ref.verifiedBy ?? null).toBeNull();
      expect(ref.verifiedAt ?? null).toBeNull();
    }
    expect(card).toEqual(psychology);
  });
});

describe('valid truthCard forms', () => {
  it('accepts a verified card with reviewedBy, reviewedAt and a verified ref', () => {
    const raw = verifiedCard();
    const card = expectValid(raw);
    expect(card.sourceStatus).toBe('verified');
    expect(card.reviewedBy).toBe(TEST_REVIEWER);
    expect(card.reviewedAt).toBe(TEST_DATE);
    expect(card.authorityRefs[0].verifiedBy).toBe(TEST_REVIEWER);
    expect(card.authorityRefs[0].verifiedAt).toBe(TEST_DATE);
    expect(isTruthCard(raw)).toBe(true);
  });

  it('accepts verified without the optional card-level reviewedAt', () => {
    const raw = verifiedCard();
    delete raw.reviewedAt;
    const card = expectValid(raw);
    expect(card.sourceStatus).toBe('verified');
    expect('reviewedAt' in card).toBe(false);
  });

  it('accepts verified when only one of several authorityRefs is verified', () => {
    const raw = verifiedCard(psychology);
    const card = expectValid(raw);
    expect(card.authorityRefs.length).toBe(2);
    expect(card.authorityRefs[0].verifiedBy).toBe(TEST_REVIEWER);
    expect(card.authorityRefs[1].verifiedBy).toBeNull();
  });

  it('accepts disputed cards with authorityRefs and does not require a reviewer', () => {
    const raw = cardRecord();
    raw.sourceStatus = 'disputed';
    const card = expectValid(raw);
    expect(card.sourceStatus).toBe('disputed');
    expect(card.reviewedBy).toBeNull();
    const normalized = mustCard(normalizeTruthCard(raw, { conceptId: education.conceptId, kcId: education.kcId }));
    expect(normalized.sourceStatus).toBe('disputed');
  });

  it('allows empty authorityRefs only for draft', () => {
    const raw = draftWithoutAuthorityRefs();
    const card = expectValid(raw);
    expect(card.authorityRefs).toEqual([]);
    expect(card.sourceStatus).toBe('draft');
    const normalized = mustCard(normalizeTruthCard(raw, { conceptId: education.conceptId, kcId: education.kcId }));
    expect(normalized.authorityRefs).toEqual([]);
    expect(normalized.sourceStatus).toBe('draft');
  });

  it('accepts optional caseBank.sourceRef when it resolves to an authorityRef', () => {
    const raw = cardRecord();
    listAt(raw, 'caseBank')[0].sourceRef = 'a1';
    const card = expectValid(raw);
    expect(card.caseBank[0].sourceRef).toBe('a1');
  });

  it('accepts null optional values and drops them from the canonical card', () => {
    const raw = cardRecord();
    listAt(raw, 'boundaryCases')[0].sourceRef = null;
    listAt(raw, 'commonMisconceptions')[0].teacherInduced = null;
    listAt(raw, 'authorityRefs')[0].url = null;
    const card = expectValid(raw);
    expect('sourceRef' in card.boundaryCases[0]).toBe(false);
    expect('teacherInduced' in card.commonMisconceptions[0]).toBe(false);
    expect('url' in card.authorityRefs[0]).toBe(false);
  });

  it('accepts the count boundaries: 4 criteria and 4 probe seeds', () => {
    const raw = cardRecord();
    listAt(raw, 'criteria').push(
      { id: 'kc-1a.c3', text: '第三条判据' },
      { id: 'kc-1a.c4', text: '第四条判据' }
    );
    (raw.transferProbeSeeds as string[]).push('探针三', '探针四');
    const card = expectValid(raw);
    expect(card.criteria).toHaveLength(4);
    expect(card.transferProbeSeeds).toHaveLength(4);
  });

  it('accepts exactly one out and one in boundary case', () => {
    const raw = cardRecord();
    raw.boundaryCases = listAt(raw, 'boundaryCases').filter((boundaryCase) => boundaryCase.caseId === 'b1' || boundaryCase.caseId === 'b3');
    const card = expectValid(raw);
    expect(card.boundaryCases.map((boundaryCase) => boundaryCase.kind).sort()).toEqual(['in', 'out']);
  });
});

describe('structural rejection: each required field / group', () => {
  it('rejects non-object raw values without throwing', () => {
    for (const raw of [null, undefined, 42, true, 'truthCard', [], JSON.stringify(education)]) {
      expectInvalidWith(raw, 'plain object');
    }
  });

  const metaCases: RejectionCase[] = [
    ['missing schema', (c) => { delete c.schema; }, 'schema'],
    ['wrong schema', (c) => { c.schema = 'truthCard/v2'; }, 'schema'],
    ['missing truthCardVersion', (c) => { delete c.truthCardVersion; }, 'truthCardVersion'],
    ['truthCardVersion without revision', (c) => { c.truthCardVersion = 'truthCard/v1@2026-12-17'; }, 'truthCardVersion'],
    ['truthCardVersion with an impossible calendar date', (c) => { c.truthCardVersion = 'truthCard/v1@2026-02-30.1'; }, 'truthCardVersion'],
    ['truthCardVersion with a non-numeric revision', (c) => { c.truthCardVersion = 'truthCard/v1@2026-12-17.x'; }, 'truthCardVersion'],
    ['missing conceptId', (c) => { delete c.conceptId; }, 'conceptId'],
    ['blank conceptId', (c) => { c.conceptId = '   '; }, 'conceptId'],
    ['non-string conceptId', (c) => { c.conceptId = 42; }, 'conceptId'],
    ['missing kcId', (c) => { delete c.kcId; }, 'kcId'],
    ['blank kcId', (c) => { c.kcId = ''; }, 'kcId'],
  ];
  for (const [label, mutation, fragment] of metaCases) {
    it('rejects ' + label, () => {
      expectInvalidWith(mutate(education, mutation), fragment);
    });
  }

  const textCases: RejectionCase[] = [
    ['missing name', (c) => { delete c.name; }, 'name'],
    ['blank name', (c) => { c.name = '   '; }, 'name'],
    ['missing shortLabel', (c) => { delete c.shortLabel; }, 'shortLabel'],
    ['non-string shortLabel', (c) => { c.shortLabel = 9; }, 'shortLabel'],
    ['missing claim', (c) => { delete c.claim; }, 'claim'],
    ['blank claim', (c) => { c.claim = ' '; }, 'claim'],
    ['missing mechanism', (c) => { delete c.mechanism; }, 'mechanism'],
    ['missing masteryAction', (c) => { delete c.masteryAction; }, 'masteryAction'],
    ['non-string masteryAction', (c) => { c.masteryAction = 5; }, 'masteryAction'],
  ];
  for (const [label, mutation, fragment] of textCases) {
    it('rejects ' + label, () => {
      expectInvalidWith(mutate(education, mutation), fragment);
    });
  }

  const criteriaCases: RejectionCase[] = [
    ['missing criteria', (c) => { delete c.criteria; }, 'criteria'],
    ['criteria not an array', (c) => { c.criteria = {}; }, 'criteria'],
    ['empty criteria', (c) => { c.criteria = []; }, 'expected 1-4'],
    ['five criteria', (c) => { listAt(c, 'criteria').push({ id: 'kc-1a.c3', text: 'c3' }, { id: 'kc-1a.c4', text: 'c4' }, { id: 'kc-1a.c5', text: 'c5' }); }, 'expected 1-4'],
    ['criterion not an object', (c) => { (c.criteria as unknown[])[0] = 'oops'; }, 'criteria[0]'],
    ['criterion missing id', (c) => { delete listAt(c, 'criteria')[0].id; }, 'criteria[0].id'],
    ['criterion blank text', (c) => { listAt(c, 'criteria')[0].text = '  '; }, 'criteria[0].text'],
    ['duplicate criterion id', (c) => { listAt(c, 'criteria')[1].id = listAt(c, 'criteria')[0].id; }, 'duplicate id'],
  ];
  for (const [label, mutation, fragment] of criteriaCases) {
    it('rejects ' + label, () => {
      expectInvalidWith(mutate(education, mutation), fragment);
    });
  }

  const contrastCases: RejectionCase[] = [
    ['missing coreContrasts', (c) => { delete c.coreContrasts; }, 'coreContrasts'],
    ['empty coreContrasts', (c) => { c.coreContrasts = []; }, 'at least 1'],
    ['non-string coreContrasts item', (c) => { c.coreContrasts = ['ok', 5]; }, 'coreContrasts[1]'],
    ['blank coreContrasts item', (c) => { c.coreContrasts = ['']; }, 'coreContrasts[0]'],
  ];
  for (const [label, mutation, fragment] of contrastCases) {
    it('rejects ' + label, () => {
      expectInvalidWith(mutate(education, mutation), fragment);
    });
  }

  const boundaryCaseCases: RejectionCase[] = [
    ['missing boundaryCases', (c) => { delete c.boundaryCases; }, 'boundaryCases'],
    ['empty boundaryCases', (c) => { c.boundaryCases = []; }, 'at least 1'],
    ['boundary case not an object', (c) => { (c.boundaryCases as unknown[])[0] = 'oops'; }, 'boundaryCases[0]'],
    ['boundary case missing caseId', (c) => { delete listAt(c, 'boundaryCases')[0].caseId; }, 'boundaryCases[0].caseId'],
    ['boundary case blank text', (c) => { listAt(c, 'boundaryCases')[0].text = '  '; }, 'boundaryCases[0].text'],
    ['boundary case missing why', (c) => { delete listAt(c, 'boundaryCases')[0].why; }, 'boundaryCases[0].why'],
    ['boundary case invalid kind', (c) => { listAt(c, 'boundaryCases')[0].kind = 'maybe'; }, 'boundaryCases[0].kind'],
    ['duplicate boundary caseId', (c) => { listAt(c, 'boundaryCases')[1].caseId = listAt(c, 'boundaryCases')[0].caseId; }, 'duplicate caseId'],
    ['no out boundary case', (c) => { const list = listAt(c, 'boundaryCases'); list[0].kind = 'in'; list[1].kind = 'contested'; list[2].kind = 'in'; }, 'at least one case with kind'],
    ['no in or contested boundary case', (c) => { for (const boundaryCase of listAt(c, 'boundaryCases')) boundaryCase.kind = 'out'; }, 'at least one case with kind'],
    ['boundary sourceRef does not resolve', (c) => { listAt(c, 'boundaryCases')[0].sourceRef = 'a404'; }, 'unknown authorityRefs refId'],
    ['blank boundary sourceRef', (c) => { listAt(c, 'boundaryCases')[0].sourceRef = '   '; }, 'boundaryCases[0].sourceRef'],
    ['non-string boundary sourceRef', (c) => { listAt(c, 'boundaryCases')[0].sourceRef = 7; }, 'boundaryCases[0].sourceRef'],
  ];
  for (const [label, mutation, fragment] of boundaryCaseCases) {
    it('rejects ' + label, () => {
      expectInvalidWith(mutate(education, mutation), fragment);
    });
  }

  const misconceptionCases: RejectionCase[] = [
    ['missing commonMisconceptions', (c) => { delete c.commonMisconceptions; }, 'commonMisconceptions'],
    ['empty commonMisconceptions', (c) => { c.commonMisconceptions = []; }, 'at least 1'],
    ['misconception not an object', (c) => { (c.commonMisconceptions as unknown[])[0] = 'oops'; }, 'commonMisconceptions[0]'],
    ['misconception missing label', (c) => { delete listAt(c, 'commonMisconceptions')[0].label; }, 'commonMisconceptions[0].label'],
    ['misconception blank claim', (c) => { listAt(c, 'commonMisconceptions')[0].claim = ' '; }, 'commonMisconceptions[0].claim'],
    ['misconception missing correction', (c) => { delete listAt(c, 'commonMisconceptions')[0].correction; }, 'commonMisconceptions[0].correction'],
    ['misconception non-boolean teacherInduced', (c) => { listAt(c, 'commonMisconceptions')[0].teacherInduced = 'yes'; }, 'commonMisconceptions[0].teacherInduced'],
    ['duplicate misconception label', (c) => { const list = listAt(c, 'commonMisconceptions'); list.push({ label: list[0].label, claim: '重复', correction: '重复' }); }, 'duplicate misconception label'],
  ];
  for (const [label, mutation, fragment] of misconceptionCases) {
    it('rejects ' + label, () => {
      expectInvalidWith(mutate(education, mutation), fragment);
    });
  }

  const caseBankCases: RejectionCase[] = [
    ['missing caseBank', (c) => { delete c.caseBank; }, 'caseBank'],
    ['empty caseBank', (c) => { c.caseBank = []; }, 'at least 1'],
    ['caseBank item not an object', (c) => { (c.caseBank as unknown[])[0] = 'oops'; }, 'caseBank[0]'],
    ['caseBank item missing caseId', (c) => { delete listAt(c, 'caseBank')[0].caseId; }, 'caseBank[0].caseId'],
    ['caseBank item blank text', (c) => { listAt(c, 'caseBank')[0].text = ' '; }, 'caseBank[0].text'],
    ['caseBank item invalid role', (c) => { listAt(c, 'caseBank')[0].role = 'unknown'; }, 'caseBank[0].role'],
    ['duplicate caseBank caseId', (c) => { listAt(c, 'caseBank')[1].caseId = listAt(c, 'caseBank')[0].caseId; }, 'duplicate caseId'],
    ['caseBank sourceRef does not resolve', (c) => { listAt(c, 'caseBank')[0].sourceRef = 'a404'; }, 'unknown authorityRefs refId'],
    ['blank caseBank sourceRef', (c) => { listAt(c, 'caseBank')[0].sourceRef = ' '; }, 'caseBank[0].sourceRef'],
  ];
  for (const [label, mutation, fragment] of caseBankCases) {
    it('rejects ' + label, () => {
      expectInvalidWith(mutate(education, mutation), fragment);
    });
  }

  const seedCases: RejectionCase[] = [
    ['missing transferProbeSeeds', (c) => { delete c.transferProbeSeeds; }, 'transferProbeSeeds'],
    ['one transferProbeSeed', (c) => { c.transferProbeSeeds = ['只有一个']; }, 'expected 2-4'],
    ['five transferProbeSeeds', (c) => { (c.transferProbeSeeds as string[]).push('探针三', '探针四', '探针五'); }, 'expected 2-4'],
    ['blank transferProbeSeed', (c) => { (c.transferProbeSeeds as string[])[1] = '   '; }, 'transferProbeSeeds[1]'],
    ['non-string transferProbeSeed', (c) => { (c.transferProbeSeeds as unknown[])[1] = 7; }, 'transferProbeSeeds[1]'],
    ['duplicate transferProbeSeed', (c) => { (c.transferProbeSeeds as string[])[1] = (c.transferProbeSeeds as string[])[0]; }, 'duplicate probe seed'],
  ];
  for (const [label, mutation, fragment] of seedCases) {
    it('rejects ' + label, () => {
      expectInvalidWith(mutate(education, mutation), fragment);
    });
  }

  const authorityCases: RejectionCase[] = [
    ['missing authorityRefs', (c) => { delete c.authorityRefs; }, 'authorityRefs'],
    ['authorityRefs not an array', (c) => { c.authorityRefs = {}; }, 'authorityRefs'],
    ['authorityRef not an object', (c) => { (c.authorityRefs as unknown[])[0] = 'oops'; }, 'authorityRefs[0]'],
    ['authorityRef missing refId', (c) => { delete listAt(c, 'authorityRefs')[0].refId; }, 'authorityRefs[0].refId'],
    ['authorityRef invalid sourceType', (c) => { listAt(c, 'authorityRefs')[0].sourceType = 'blog'; }, 'authorityRefs[0].sourceType'],
    ['authorityRef blank citation', (c) => { listAt(c, 'authorityRefs')[0].citation = ' '; }, 'authorityRefs[0].citation'],
    ['authorityRef blank quote', (c) => { listAt(c, 'authorityRefs')[0].quote = ''; }, 'authorityRefs[0].quote'],
    ['authorityRef missing locator', (c) => { delete listAt(c, 'authorityRefs')[0].locator; }, 'authorityRefs[0].locator'],
    ['duplicate authorityRef refId', (c) => { const list = listAt(c, 'authorityRefs'); list.push({ ...list[0] }); }, 'duplicate refId'],
    ['authorityRef invalid verifiedAt', (c) => { listAt(c, 'authorityRefs')[0].verifiedAt = 'yesterday'; }, 'authorityRefs[0].verifiedAt'],
    ['authorityRef non-string verifiedBy', (c) => { listAt(c, 'authorityRefs')[0].verifiedBy = 123; }, 'authorityRefs[0].verifiedBy'],
    ['authorityRef non-string url', (c) => { listAt(c, 'authorityRefs')[0].url = 42; }, 'authorityRefs[0].url'],
    ['empty authorityRefs for disputed', (c) => { c.sourceStatus = 'disputed'; c.authorityRefs = []; for (const boundaryCase of listAt(c, 'boundaryCases')) delete boundaryCase.sourceRef; }, 'may be empty only'],
  ];
  for (const [label, mutation, fragment] of authorityCases) {
    it('rejects ' + label, () => {
      expectInvalidWith(mutate(education, mutation), fragment);
    });
  }

  const statusCases: RejectionCase[] = [
    ['missing sourceStatus', (c) => { delete c.sourceStatus; }, 'sourceStatus'],
    ['invalid sourceStatus', (c) => { c.sourceStatus = 'published'; }, 'sourceStatus'],
    ['missing reviewedBy', (c) => { delete c.reviewedBy; }, 'reviewedBy'],
    ['blank reviewedBy', (c) => { c.reviewedBy = ''; }, 'reviewedBy'],
    ['non-string reviewedBy', (c) => { c.reviewedBy = 42; }, 'reviewedBy'],
    ['invalid reviewedAt', (c) => { c.reviewedAt = 'not-a-date'; }, 'reviewedAt'],
    ['non-string reviewedAt', (c) => { c.reviewedAt = 42; }, 'reviewedAt'],
    ['missing halfLifeTier', (c) => { delete c.halfLifeTier; }, 'halfLifeTier'],
    ['invalid halfLifeTier', (c) => { c.halfLifeTier = 'forever'; }, 'halfLifeTier'],
  ];
  for (const [label, mutation, fragment] of statusCases) {
    it('rejects ' + label, () => {
      expectInvalidWith(mutate(education, mutation), fragment);
    });
  }

  it('aggregates all structural errors instead of stopping at the first', () => {
    const raw = cardRecord();
    delete raw.name;
    raw.criteria = [];
    raw.halfLifeTier = 'forever';
    const errors = errorText(raw);
    expect(errors).toContain('name');
    expect(errors).toContain('criteria');
    expect(errors).toContain('halfLifeTier');
  });
});

describe('source gate on validateTruthCard', () => {
  it('rejects verified when reviewedBy is null even if a ref is verified', () => {
    const raw = verifiedCard();
    raw.reviewedBy = null;
    const errors = errorText(raw);
    expect(errors).toContain('requires a non-empty reviewedBy');
    expect(validateTruthCard(raw).ok).toBe(false);
  });

  it('rejects verified when no ref has both verifiedBy and verifiedAt', () => {
    const raw = verifiedCard();
    listAt(raw, 'authorityRefs')[0].verifiedBy = null;
    listAt(raw, 'authorityRefs')[0].verifiedAt = null;
    expect(errorText(raw)).toContain('requires at least one authorityRef with verifiedBy and verifiedAt');
  });

  it('treats a ref with verifiedBy but no verifiedAt as unverified', () => {
    const raw = verifiedCard();
    listAt(raw, 'authorityRefs')[0].verifiedAt = null;
    expect(errorText(raw)).toContain('requires at least one authorityRef with verifiedBy and verifiedAt');
  });

  it('treats a ref with verifiedAt but no verifiedBy as unverified', () => {
    const raw = verifiedCard();
    listAt(raw, 'authorityRefs')[0].verifiedBy = null;
    expect(errorText(raw)).toContain('requires at least one authorityRef with verifiedBy and verifiedAt');
  });

  it('rejects verified with empty authorityRefs', () => {
    const raw = draftWithoutAuthorityRefs();
    raw.sourceStatus = 'verified';
    raw.reviewedBy = TEST_REVIEWER;
    raw.reviewedAt = TEST_DATE;
    const errors = errorText(raw);
    expect(errors).toContain('requires non-empty authorityRefs');
    expect(errors).toContain('requires at least one authorityRef with verifiedBy and verifiedAt');
  });
});

describe('normalizeTruthCard: identity stamping', () => {
  it('replaces stale conceptId/kcId with the path identity and warns, without mutating raw', () => {
    const raw = cardRecord();
    raw.conceptId = 'cpt_stale';
    raw.kcId = 'kc-0z';
    const snapshot = JSON.stringify(raw);
    const diag = normalizeTruthCardWithDiagnostics(raw, { conceptId: education.conceptId, kcId: education.kcId });
    expect(diag.downgraded).toBe(false);
    expect(diag.errors).toEqual([]);
    const card = mustCard(diag.card);
    expect(card.conceptId).toBe('cpt_edu_kc1a_essence');
    expect(card.kcId).toBe('kc-1a');
    expect(diag.warnings).toHaveLength(2);
    expect(diag.warnings.join(' | ')).toContain('replaced stale');
    expect(JSON.stringify(raw)).toBe(snapshot);
    expect(validateTruthCard(card).ok).toBe(true);
  });

  it('validateTruthCard is structural only: stale identity still validates; normalize is the stamping step', () => {
    const raw = cardRecord();
    raw.conceptId = 'cpt_stale';
    raw.kcId = 'kc-0z';
    const validated = expectValid(raw);
    expect(validated.conceptId).toBe('cpt_stale');
    expect(validated.kcId).toBe('kc-0z');
    const normalized = mustCard(normalizeTruthCard(raw, { conceptId: education.conceptId, kcId: education.kcId }));
    expect(normalized.conceptId).toBe(education.conceptId);
    expect(normalized.kcId).toBe(education.kcId);
  });

  it('fills missing conceptId/kcId from the path mapping', () => {
    const raw = cardRecord();
    delete raw.conceptId;
    delete raw.kcId;
    expect(validateTruthCard(raw).ok).toBe(false);
    const diag = normalizeTruthCardWithDiagnostics(raw, { conceptId: education.conceptId, kcId: education.kcId });
    const card = mustCard(diag.card);
    expect(card.conceptId).toBe(education.conceptId);
    expect(card.kcId).toBe(education.kcId);
    expect(diag.warnings.join(' | ')).toContain('filled from path identity');
    expect(diag.downgraded).toBe(false);
    expect(validateTruthCard(card).ok).toBe(true);
  });

  it('does not warn when identity already matches the path mapping', () => {
    const diag = normalizeTruthCardWithDiagnostics(education, { conceptId: education.conceptId, kcId: education.kcId });
    expect(diag.warnings).toEqual([]);
    expect(diag.errors).toEqual([]);
    expect(diag.downgraded).toBe(false);
    expect(diag.card).toEqual(education);
  });

  it('works without identity options when raw already carries identity', () => {
    expect(normalizeTruthCard(education)).toEqual(education);
  });

  it('ignores blank identity overrides and keeps the raw identity', () => {
    const card = mustCard(normalizeTruthCard(education, { conceptId: '   ', kcId: '' }));
    expect(card.conceptId).toBe(education.conceptId);
    expect(card.kcId).toBe(education.kcId);
  });

  it('returns null for structural errors even when identity is supplied', () => {
    const raw = cardRecord();
    delete raw.claim;
    const diag = normalizeTruthCardWithDiagnostics(raw, { conceptId: education.conceptId, kcId: education.kcId });
    expect(diag.card).toBeNull();
    expect(diag.downgraded).toBe(false);
    expect(diag.errors.join(' | ')).toContain('claim');
  });

  it('returns null for non-object raw values (JSON strings are not parsed here)', () => {
    const identity = { conceptId: education.conceptId, kcId: education.kcId };
    expect(normalizeTruthCard(null, identity)).toBeNull();
    expect(normalizeTruthCard(JSON.stringify(education), identity)).toBeNull();
  });

  it('does not treat malformed verification metadata as a downgradeable gate failure', () => {
    const raw = verifiedCard();
    raw.reviewedAt = 'not-a-date';
    const diag = normalizeTruthCardWithDiagnostics(raw, { conceptId: education.conceptId, kcId: education.kcId });
    expect(diag.card).toBeNull();
    expect(diag.downgraded).toBe(false);
    expect(diag.errors.join(' | ')).toContain('reviewedAt');
  });
});

describe('normalizeTruthCard: verified source gate downgrade', () => {
  it('downgrades verified with reviewedBy null and clears all verification claims', () => {
    const raw = verifiedCard();
    raw.reviewedBy = null;
    const snapshot = JSON.stringify(raw);
    expect(errorText(raw)).toContain('requires a non-empty reviewedBy');
    const diag = normalizeTruthCardWithDiagnostics(raw, { conceptId: education.conceptId, kcId: education.kcId });
    expect(diag.downgraded).toBe(true);
    expect(diag.errors).toEqual([]);
    expect(diag.warnings.join(' | ')).toContain('downgraded to');
    const card = mustCard(diag.card);
    expect(card.sourceStatus).toBe('draft');
    expect(card.reviewedBy).toBeNull();
    expect(card.reviewedAt).toBeNull();
    for (const ref of card.authorityRefs) {
      expect(ref.verifiedBy).toBeNull();
      expect(ref.verifiedAt).toBeNull();
    }
    expect(card.authorityRefs[0].citation).toBe(education.authorityRefs[0].citation);
    expect(card.authorityRefs[0].quote).toBe(education.authorityRefs[0].quote);
    expect(card.authorityRefs[0].locator).toBe(education.authorityRefs[0].locator);
    expect(card.criteria).toEqual(education.criteria);
    expect(card.claim).toBe(education.claim);
    expect(JSON.stringify(raw)).toBe(snapshot);
    expect(validateTruthCard(card).ok).toBe(true);
    expect(isTruthCard(card)).toBe(true);
  });

  it('downgrades verified when no ref has both verifiedBy and verifiedAt', () => {
    const raw = verifiedCard();
    listAt(raw, 'authorityRefs')[0].verifiedBy = null;
    listAt(raw, 'authorityRefs')[0].verifiedAt = null;
    expect(errorText(raw)).toContain('requires at least one authorityRef with verifiedBy and verifiedAt');
    const diag = normalizeTruthCardWithDiagnostics(raw, { conceptId: education.conceptId, kcId: education.kcId });
    expect(diag.downgraded).toBe(true);
    const card = mustCard(diag.card);
    expect(card.sourceStatus).toBe('draft');
    expect(card.reviewedBy).toBeNull();
    expect(card.reviewedAt).toBeNull();
    expect(card.authorityRefs.every((ref) => ref.verifiedBy === null && ref.verifiedAt === null)).toBe(true);
    expect(validateTruthCard(card).ok).toBe(true);
  });

  it('downgrades verified when a ref has verifiedBy but verifiedAt is missing', () => {
    const raw = verifiedCard();
    listAt(raw, 'authorityRefs')[0].verifiedAt = null;
    const diag = normalizeTruthCardWithDiagnostics(raw, { conceptId: education.conceptId, kcId: education.kcId });
    expect(diag.downgraded).toBe(true);
    const card = mustCard(diag.card);
    expect(card.sourceStatus).toBe('draft');
    expect(card.reviewedBy).toBeNull();
    expect(card.reviewedAt).toBeNull();
    expect(card.authorityRefs[0].verifiedBy).toBeNull();
    expect(card.authorityRefs[0].verifiedAt).toBeNull();
    expect(validateTruthCard(card).ok).toBe(true);
  });

  it('downgrades verified with empty authorityRefs (only draft may omit refs)', () => {
    const raw = draftWithoutAuthorityRefs();
    raw.sourceStatus = 'verified';
    raw.reviewedBy = TEST_REVIEWER;
    raw.reviewedAt = TEST_DATE;
    const errors = errorText(raw);
    expect(errors).toContain('requires non-empty authorityRefs');
    expect(errors).toContain('requires at least one authorityRef with verifiedBy and verifiedAt');
    const diag = normalizeTruthCardWithDiagnostics(raw, { conceptId: education.conceptId, kcId: education.kcId });
    expect(diag.downgraded).toBe(true);
    const card = mustCard(diag.card);
    expect(card.sourceStatus).toBe('draft');
    expect(card.authorityRefs).toEqual([]);
    expect(card.reviewedBy).toBeNull();
    expect(card.reviewedAt).toBeNull();
    expect(validateTruthCard(card).ok).toBe(true);
  });

  it('warns through onWarning for downgrade and stale-identity replacement', () => {
    const raw = verifiedCard();
    raw.reviewedBy = null;
    raw.conceptId = 'cpt_stale';
    raw.kcId = 'kc-0z';
    const seen: string[] = [];
    const card = mustCard(normalizeTruthCard(raw, {
      conceptId: education.conceptId,
      kcId: education.kcId,
      onWarning: (warning) => seen.push(warning),
    }));
    expect(card.sourceStatus).toBe('draft');
    expect(card.conceptId).toBe(education.conceptId);
    expect(card.kcId).toBe(education.kcId);
    expect(seen.some((warning) => warning.includes('replaced stale'))).toBe(true);
    expect(seen.some((warning) => warning.includes('downgraded'))).toBe(true);
  });

  it('leaves a fully verifiable verified card as verified (no downgrade, no warning)', () => {
    const raw = verifiedCard();
    const diag = normalizeTruthCardWithDiagnostics(raw, { conceptId: education.conceptId, kcId: education.kcId });
    expect(diag.downgraded).toBe(false);
    expect(diag.warnings).toEqual([]);
    const card = mustCard(diag.card);
    expect(card.sourceStatus).toBe('verified');
    expect(card.reviewedBy).toBe(TEST_REVIEWER);
    expect(card.reviewedAt).toBe(TEST_DATE);
    expect(card.authorityRefs[0].verifiedBy).toBe(TEST_REVIEWER);
    expect(card.authorityRefs[0].verifiedAt).toBe(TEST_DATE);
  });

  it('never promotes a draft card to verified', () => {
    const raw = cardRecord();
    raw.reviewedBy = TEST_REVIEWER;
    raw.reviewedAt = TEST_DATE;
    verifyFirstRef(raw);
    expect(expectValid(raw).sourceStatus).toBe('draft');
    const diag = normalizeTruthCardWithDiagnostics(raw, { conceptId: education.conceptId, kcId: education.kcId });
    expect(diag.downgraded).toBe(false);
    const card = mustCard(diag.card);
    expect(card.sourceStatus).toBe('draft');
    expect(isTruthCard(card)).toBe(true);
  });
});

describe('compactTruthCardForPrompt', () => {
  it('projects teaching content, drops provenance/review bulk, and marks draft cards unverified', () => {
    const projection = compactTruthCardForPrompt(education);
    expect(Object.keys(projection).sort()).toEqual([...PROMPT_FIELDS].sort());
    expect(projection).toEqual({
      truthCardVersion: education.truthCardVersion,
      kcId: education.kcId,
      conceptId: education.conceptId,
      name: education.name,
      shortLabel: education.shortLabel,
      claim: education.claim,
      criteria: education.criteria,
      mechanism: education.mechanism,
      coreContrasts: education.coreContrasts,
      boundaryCases: education.boundaryCases.map((boundaryCase) => ({
        caseId: boundaryCase.caseId,
        text: boundaryCase.text,
        kind: boundaryCase.kind,
        why: boundaryCase.why,
      })),
      commonMisconceptions: education.commonMisconceptions,
      caseBank: education.caseBank,
      masteryAction: education.masteryAction,
      transferProbeSeeds: education.transferProbeSeeds,
      sourceStatus: 'draft',
      verified: false,
    });
    for (const boundaryCase of projection.boundaryCases) {
      expect('sourceRef' in boundaryCase).toBe(false);
    }
    const serialized = JSON.stringify(projection);
    expect(serialized).not.toContain('authorityRefs');
    expect(serialized).not.toContain('reviewedBy');
    expect(serialized).not.toContain('halfLifeTier');
    expect(serialized).not.toContain(education.authorityRefs[0].quote);
    expect(serialized).not.toContain('schema');
  });

  it('drops boundary sourceRefs from the psychology fixture too', () => {
    const projection = compactTruthCardForPrompt(psychology);
    expect(projection.verified).toBe(false);
    expect(projection.sourceStatus).toBe('draft');
    for (const boundaryCase of projection.boundaryCases) {
      expect('sourceRef' in boundaryCase).toBe(false);
    }
    expect(projection.boundaryCases.map((boundaryCase) => boundaryCase.caseId)).toEqual(
      psychology.boundaryCases.map((boundaryCase) => boundaryCase.caseId)
    );
    expect(JSON.stringify(projection)).not.toContain(psychology.authorityRefs[0].quote);
    expect(JSON.stringify(projection)).not.toContain(psychology.authorityRefs[1].quote);
  });

  it('sets verified=true only for a verified card and never leaks reviewer/ref fields', () => {
    const raw = verifiedCard();
    const card = expectValid(raw);
    const projection = compactTruthCardForPrompt(card);
    expect(projection.verified).toBe(true);
    expect(projection.sourceStatus).toBe('verified');
    const serialized = JSON.stringify(projection);
    expect(serialized).not.toContain(TEST_REVIEWER);
    expect(serialized).not.toContain(card.authorityRefs[0].quote);
    expect(serialized).not.toContain('authorityRefs');
  });

  it('keeps teacherInduced=false when it is explicitly present', () => {
    const raw = cardRecord(psychology);
    listAt(raw, 'commonMisconceptions')[0].teacherInduced = false;
    const card = expectValid(raw);
    const projection = compactTruthCardForPrompt(card);
    expect(projection.commonMisconceptions[0].teacherInduced).toBe(false);
  });

  it('returns fresh copies and never mutates the card', () => {
    const base = cloneValue(education);
    const snapshot = JSON.stringify(base);
    const projection = compactTruthCardForPrompt(base);
    expect(JSON.stringify(base)).toBe(snapshot);
    projection.criteria[0].text = 'mutated';
    projection.coreContrasts.push('mutated');
    projection.boundaryCases[0].text = 'mutated';
    projection.commonMisconceptions[0].correction = 'mutated';
    projection.caseBank[0].text = 'mutated';
    projection.transferProbeSeeds[0] = 'mutated';
    expect(base.criteria[0].text).not.toBe('mutated');
    expect(base.coreContrasts).not.toContain('mutated');
    expect(base.boundaryCases[0].text).not.toBe('mutated');
    expect(base.commonMisconceptions[0].correction).not.toBe('mutated');
    expect(base.caseBank[0].text).not.toBe('mutated');
    expect(base.transferProbeSeeds[0]).not.toBe('mutated');
    expect(JSON.stringify(base)).toBe(snapshot);
  });

  it('returns null for null/undefined input', () => {
    expect(compactTruthCardForPrompt(null)).toBeNull();
    expect(compactTruthCardForPrompt(undefined)).toBeNull();
  });
});

describe('truthCardCriteria', () => {
  it('projects criteria as defensive id/text copies', () => {
    const base = cloneValue(psychology);
    const snapshot = JSON.stringify(base);
    const criteria = truthCardCriteria(base);
    expect(criteria).toEqual(base.criteria);
    expect(criteria[0]).not.toBe(base.criteria[0]);
    criteria[0].text = 'mutated';
    expect(base.criteria[0].text).not.toBe('mutated');
    expect(JSON.stringify(base)).toBe(snapshot);
  });

  it('tolerates null/undefined and malformed criterion entries', () => {
    expect(truthCardCriteria(null)).toEqual([]);
    expect(truthCardCriteria(undefined)).toEqual([]);
    const malformed = { criteria: [null, { id: '', text: 'x' }, { id: 'ok', text: 'kept' }] } as unknown as TruthCardV1;
    expect(truthCardCriteria(malformed)).toEqual([{ id: 'ok', text: 'kept' }]);
  });
});

describe('isTruthCard', () => {
  it('is true exactly when validateTruthCard accepts', () => {
    expect(isTruthCard(education)).toBe(true);
    expect(isTruthCard(psychology)).toBe(true);
    expect(isTruthCard(verifiedCard())).toBe(true);
    expect(isTruthCard(null)).toBe(false);
    expect(isTruthCard(undefined)).toBe(false);
    expect(isTruthCard([])).toBe(false);
    expect(isTruthCard(JSON.stringify(education))).toBe(false);
    const unverifiable = verifiedCard();
    unverifiable.reviewedBy = null;
    expect(validateTruthCard(unverifiable).ok).toBe(false);
    expect(isTruthCard(unverifiable)).toBe(false);
    const missing = cardRecord();
    delete missing.criteria;
    expect(isTruthCard(missing)).toBe(false);
  });
});

describe('canonical output and non-mutation', () => {
  it('returns a canonical clone with only frozen fields and drops unknown fields', () => {
    const raw = cardRecord();
    raw.legacyField = 'drop';
    listAt(raw, 'criteria')[0].legacyField = 'drop';
    listAt(raw, 'boundaryCases')[0].legacyField = 'drop';
    listAt(raw, 'authorityRefs')[0].legacyField = 'drop';
    const snapshot = JSON.stringify(raw);
    const card = expectValid(raw);
    expect(JSON.stringify(raw)).toBe(snapshot);
    expect(Object.keys(card).sort()).toEqual([...FROZEN_FIELDS].sort());
    expect('legacyField' in card).toBe(false);
    expect('legacyField' in card.criteria[0]).toBe(false);
    expect('legacyField' in card.boundaryCases[0]).toBe(false);
    expect('legacyField' in card.authorityRefs[0]).toBe(false);
    expect(card).not.toBe(raw);
    expect(card.criteria).not.toBe(listAt(raw, 'criteria'));
    expect(card.authorityRefs[0]).not.toBe(listAt(raw, 'authorityRefs')[0]);
  });

  it('keeps reviewedAt only when supplied', () => {
    const card = expectValid(verifiedCard());
    expect(Object.keys(card).sort()).toEqual([...FROZEN_FIELDS, 'reviewedAt'].sort());
  });

  it('trims identifier fields in the canonical output but preserves text content', () => {
    const raw = cardRecord();
    raw.kcId = ' kc-1a ';
    listAt(raw, 'criteria')[0].id = '  kc-1a.c1  ';
    const card = expectValid(raw);
    expect(card.kcId).toBe('kc-1a');
    expect(card.criteria[0].id).toBe('kc-1a.c1');
    expect(card.claim).toBe(education.claim);
  });
});
