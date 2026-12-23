/**
 * truthCard v1 core (P1, frozen by plan/pedagogy.md §1).
 *
 * This module is the single structural contract for `truthCard/v1` objects:
 *   - `validateTruthCard(raw)` checks shape/enums/ranges/uniqueness/references only;
 *   - `normalizeTruthCard(raw, { conceptId, kcId })` stamps the authoritative path
 *     identity and enforces the source-status gate by downgrading unverifiable
 *     `verified` cards to `draft`;
 *   - `isTruthCard(raw)` is the type guard (true iff validate succeeds);
 *   - `compactTruthCardForPrompt(card)` is the teaching-prompt projection;
 *   - `truthCardCriteria(card)` returns a defensive `{ id, text }[]` copy.
 *
 * Structural only — what this module deliberately does NOT do:
 *   - It does not judge whether the claim is true, whether criteria are good, or
 *     whether a quote really appears in course materials / supports the claim.
 *     Those are subject-reviewer / judge questions, not code questions.
 *   - It does not judge source authority (textbook vs blog), nor whether a
 *     `reviewedBy` name is a real subject editor. No code can mark a card
 *     `verified` on its own: verification exists only when the card already
 *     carries explicit reviewer fields; normalize only ever downgrades.
 *
 * Source gate (sourceStatus === 'verified'), explicit contract:
 *   1. `authorityRefs` is non-empty;
 *   2. `reviewedBy` is a non-empty string;
 *   3. at least one authorityRef has both non-empty `verifiedBy` and a valid
 *      ISO `verifiedAt`.
 *   `reviewedAt` at card level is accepted as an optional audit timestamp (the
 *   pedagogy gate mentions reviewedBy+reviewedAt), but the core gate keys on
 *   `reviewedBy` + ref-level `verifiedBy`/`verifiedAt`; it is not required.
 *   If a `verified` card fails the gate:
 *     - `validateTruthCard` returns `{ ok: false, errors }` (gate errors are
 *       reported with the structural errors);
 *     - `normalizeTruthCard` keeps a structurally valid card but downgrades it
 *       to `sourceStatus: 'draft'`, clears `reviewedBy`/`reviewedAt` and clears
 *       `verifiedBy`/`verifiedAt` on every ref, and reports a warning through
 *       `normalizeTruthCardWithDiagnostics` / `options.onWarning`.
 *   `authorityRefs` may be empty ONLY when `sourceStatus === 'draft'`.
 *   `draft` and `disputed` are never promoted by this module.
 *
 * Identity: `normalizeTruthCard` treats `{ conceptId, kcId }` as the
 * authoritative path identity and overwrites stale/raw values (warns when it
 * differs). `validateTruthCard` does not overwrite identity: stale identity is
 * still structurally valid there, so callers that own the path mapping should
 * call normalizeTruthCard.
 *
 * `raw` must be a parsed value (plain object); JSON strings are NOT parsed here.
 * Validation returns a canonical clone: known fields only, trimmed identifiers,
 * optional absent fields omitted. Unknown fields are dropped (schema is frozen).
 * Optional `caseBank[].sourceRef` is accepted (board readers use it) and, like
 * `boundaryCases[].sourceRef`, must point at an `authorityRefs[].refId`.
 */

export const TRUTH_CARD_SCHEMA = 'truthCard/v1' as const;

/** Format of truthCardVersion: truthCard/v1@YYYY-MM-DD.N (calendar date checked in validation). */
export const TRUTH_CARD_VERSION_RE = /^truthCard\/v1@\d{4}-\d{2}-\d{2}\.\d+$/;

export type TruthCardSourceStatus = 'verified' | 'draft' | 'disputed';
export type TruthCardHalfLifeTier = 'core' | 'stable' | 'volatile';
export type TruthCardBoundaryKind = 'in' | 'out' | 'contested';
export type TruthCardCaseRole = 'near' | 'far' | 'counterexample';
export type TruthCardAuthoritySourceType = 'textbook' | 'paper' | 'primary' | 'editor';

export interface TruthCardCriterion {
  id: string;
  text: string;
}

export interface TruthCardBoundaryCase {
  caseId: string;
  text: string;
  kind: TruthCardBoundaryKind;
  why: string;
  /** Must match an authorityRefs[].refId when present. */
  sourceRef?: string;
}

export interface TruthCardCommonMisconception {
  label: string;
  claim: string;
  correction: string;
  teacherInduced?: boolean;
}

export interface TruthCardCaseBankItem {
  caseId: string;
  text: string;
  role: TruthCardCaseRole;
  /** Optional provenance link to authorityRefs[].refId (not in the frozen field list, accepted for board/case provenance). */
  sourceRef?: string;
}

export interface TruthCardAuthorityRef {
  refId: string;
  sourceType: TruthCardAuthoritySourceType;
  citation: string;
  quote: string;
  locator: string;
  url?: string;
  verifiedBy?: string | null;
  verifiedAt?: string | null;
}

export interface TruthCardV1 {
  schema: typeof TRUTH_CARD_SCHEMA;
  truthCardVersion: string;
  conceptId: string;
  kcId: string;
  name: string;
  shortLabel: string;
  claim: string;
  criteria: TruthCardCriterion[];
  mechanism: string;
  coreContrasts: string[];
  boundaryCases: TruthCardBoundaryCase[];
  commonMisconceptions: TruthCardCommonMisconception[];
  caseBank: TruthCardCaseBankItem[];
  masteryAction: string;
  transferProbeSeeds: string[];
  authorityRefs: TruthCardAuthorityRef[];
  sourceStatus: TruthCardSourceStatus;
  reviewedBy: string | null;
  /** Optional card-level review timestamp; accepted when present, not required by the gate. */
  reviewedAt?: string | null;
  halfLifeTier: TruthCardHalfLifeTier;
}

export type TruthCardValidationResult =
  | { ok: true; card: TruthCardV1 }
  | { ok: false; errors: string[] };

export interface TruthCardIdentity {
  /** Authoritative conceptId from the path mapping (overrides a stale raw value). */
  conceptId?: string | null;
  /** Authoritative kcId from the path mapping (overrides a stale raw value). */
  kcId?: string | null;
}

export interface TruthCardNormalizeOptions extends TruthCardIdentity {
  /** Called once per warning (identity override, verified->draft downgrade). */
  onWarning?: (warning: string) => void;
}

export interface TruthCardNormalizationResult {
  card: TruthCardV1 | null;
  warnings: string[];
  errors: string[];
  downgraded: boolean;
}

/** Boundary case shape used in the compact teaching-prompt projection (sourceRef is dropped). */
export interface TruthCardPromptBoundaryCase {
  caseId: string;
  text: string;
  kind: TruthCardBoundaryKind;
  why: string;
}

/**
 * Compact prompt projection: all teaching-relevant content, no provenance bulk.
 * Drops: schema, authorityRefs (citations/quotes/verification), reviewedBy,
 * reviewedAt, halfLifeTier, and sourceRef pointers. Keeps sourceStatus plus a
 * derived `verified` flag so prompts can label non-verified cards as 待审校
 * instead of calling them 教材/权威.
 */
export interface TruthCardPromptProjection {
  truthCardVersion: string;
  kcId: string;
  conceptId: string;
  name: string;
  shortLabel: string;
  claim: string;
  criteria: TruthCardCriterion[];
  mechanism: string;
  coreContrasts: string[];
  boundaryCases: TruthCardPromptBoundaryCase[];
  commonMisconceptions: TruthCardCommonMisconception[];
  caseBank: TruthCardCaseBankItem[];
  masteryAction: string;
  transferProbeSeeds: string[];
  sourceStatus: TruthCardSourceStatus;
  verified: boolean;
}

type PlainRecord = Record<string, unknown>;

function isPlainRecord(value: unknown): value is PlainRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function hasOwn(record: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (month < 1 || month > 12 || day < 1) return false;
  const daysInMonth = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= daysInMonth[month - 1];
}

function isIsoDateLike(value: string): boolean {
  const text = value.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(text);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!isValidCalendarDate(year, month, day)) return false;
  return !Number.isNaN(Date.parse(text));
}

function isValidTruthCardVersion(value: unknown): value is string {
  if (typeof value !== 'string' || !TRUTH_CARD_VERSION_RE.test(value)) return false;
  const datePart = value.slice('truthCard/v1@'.length, 'truthCard/v1@'.length + 10);
  const parts = datePart.split('-').map(Number);
  return isValidCalendarDate(parts[0], parts[1], parts[2]);
}

function readRequiredString(
  record: PlainRecord,
  key: string,
  path: string,
  errors: string[],
  trim = false
): string {
  const value = record[key];
  if (!isNonEmptyString(value)) {
    errors.push(path + ': expected a non-empty string');
    return '';
  }
  return trim ? value.trim() : value;
}

interface ParsedTruthCard {
  card: TruthCardV1 | null;
  errors: string[];
  gateErrors: string[];
  warnings: string[];
}

function parseTruthCard(raw: unknown, identity: TruthCardIdentity): ParsedTruthCard {
  const errors: string[] = [];
  const gateErrors: string[] = [];
  const warnings: string[] = [];

  if (!isPlainRecord(raw)) {
    return { card: null, errors: ['truthCard: expected a plain object'], gateErrors, warnings };
  }

  // ---- identity: path mapping override is authoritative for normalize ----
  const conceptOverride = isNonEmptyString(identity.conceptId) ? identity.conceptId.trim() : null;
  const kcOverride = isNonEmptyString(identity.kcId) ? identity.kcId.trim() : null;
  let conceptId = '';
  if (conceptOverride) {
    conceptId = conceptOverride;
    if (!isNonEmptyString(raw.conceptId)) {
      warnings.push('conceptId: filled from path identity ' + JSON.stringify(conceptOverride) + ' (raw value missing)');
    } else if (raw.conceptId.trim() !== conceptOverride) {
      warnings.push('conceptId: replaced stale ' + JSON.stringify(raw.conceptId) + ' with path identity ' + JSON.stringify(conceptOverride));
    }
  } else if (isNonEmptyString(raw.conceptId)) {
    conceptId = raw.conceptId.trim();
  } else {
    errors.push('conceptId: expected a non-empty string');
  }
  let kcId = '';
  if (kcOverride) {
    kcId = kcOverride;
    if (!isNonEmptyString(raw.kcId)) {
      warnings.push('kcId: filled from path identity ' + JSON.stringify(kcOverride) + ' (raw value missing)');
    } else if (raw.kcId.trim() !== kcOverride) {
      warnings.push('kcId: replaced stale ' + JSON.stringify(raw.kcId) + ' with path identity ' + JSON.stringify(kcOverride));
    }
  } else if (isNonEmptyString(raw.kcId)) {
    kcId = raw.kcId.trim();
  } else {
    errors.push('kcId: expected a non-empty string');
  }

  let schema: typeof TRUTH_CARD_SCHEMA | null = null;
  if (raw.schema === TRUTH_CARD_SCHEMA) schema = TRUTH_CARD_SCHEMA;
  else errors.push('schema: expected ' + JSON.stringify(TRUTH_CARD_SCHEMA));

  let truthCardVersion = '';
  if (isValidTruthCardVersion(raw.truthCardVersion)) truthCardVersion = raw.truthCardVersion;
  else errors.push('truthCardVersion: expected truthCard/v1@YYYY-MM-DD.N with a valid calendar date');

  const name = readRequiredString(raw, 'name', 'name', errors);
  const shortLabel = readRequiredString(raw, 'shortLabel', 'shortLabel', errors);
  const claim = readRequiredString(raw, 'claim', 'claim', errors);
  const mechanism = readRequiredString(raw, 'mechanism', 'mechanism', errors);
  const masteryAction = readRequiredString(raw, 'masteryAction', 'masteryAction', errors);

  // ---- criteria: 1-4, unique ids ----
  const criteria: TruthCardCriterion[] = [];
  const rawCriteria = raw.criteria;
  if (!Array.isArray(rawCriteria)) {
    errors.push('criteria: expected an array of 1-4 items');
  } else {
    if (rawCriteria.length < 1 || rawCriteria.length > 4) {
      errors.push('criteria: expected 1-4 items, got ' + rawCriteria.length);
    }
    const seenCriteriaIds = new Set<string>();
    rawCriteria.forEach((item, index) => {
      const path = 'criteria[' + index + ']';
      if (!isPlainRecord(item)) {
        errors.push(path + ': expected an object');
        return;
      }
      const id = readRequiredString(item, 'id', path + '.id', errors, true);
      const text = readRequiredString(item, 'text', path + '.text', errors);
      if (id) {
        if (seenCriteriaIds.has(id)) errors.push(path + '.id: duplicate id ' + JSON.stringify(id));
        else seenCriteriaIds.add(id);
      }
      criteria.push({ id, text });
    });
  }

  // ---- coreContrasts: >= 1 non-empty strings ----
  const coreContrasts: string[] = [];
  const rawContrasts = raw.coreContrasts;
  if (!Array.isArray(rawContrasts)) {
    errors.push('coreContrasts: expected an array of at least 1 non-empty string');
  } else {
    if (rawContrasts.length < 1) errors.push('coreContrasts: at least 1 item is required');
    rawContrasts.forEach((item, index) => {
      if (!isNonEmptyString(item)) {
        errors.push('coreContrasts[' + index + ']: expected a non-empty string');
        return;
      }
      coreContrasts.push(item);
    });
  }

  // ---- boundaryCases: >=1 out + >=1 in/contested, unique caseIds ----
  const boundaryCases: TruthCardBoundaryCase[] = [];
  const boundarySourceRefs: Array<{ path: string; refId: string }> = [];
  let hasOut = false;
  let hasInOrContested = false;
  const rawBoundaryCases = raw.boundaryCases;
  if (!Array.isArray(rawBoundaryCases)) {
    errors.push('boundaryCases: expected an array');
  } else {
    if (rawBoundaryCases.length < 1) errors.push('boundaryCases: at least 1 item is required');
    const seenCaseIds = new Set<string>();
    rawBoundaryCases.forEach((item, index) => {
      const path = 'boundaryCases[' + index + ']';
      if (!isPlainRecord(item)) {
        errors.push(path + ': expected an object');
        return;
      }
      const caseId = readRequiredString(item, 'caseId', path + '.caseId', errors, true);
      const text = readRequiredString(item, 'text', path + '.text', errors);
      const kindValue = item.kind;
      let kind: TruthCardBoundaryKind | null = null;
      if (kindValue === 'in' || kindValue === 'out' || kindValue === 'contested') kind = kindValue;
      else errors.push(path + '.kind: expected one of "in", "out", "contested"');
      const why = readRequiredString(item, 'why', path + '.why', errors);
      let sourceRef: string | undefined;
      if (hasOwn(item, 'sourceRef') && item.sourceRef !== null && item.sourceRef !== undefined) {
        if (isNonEmptyString(item.sourceRef)) {
          sourceRef = item.sourceRef.trim();
          boundarySourceRefs.push({ path: path + '.sourceRef', refId: sourceRef });
        } else {
          errors.push(path + '.sourceRef: expected a non-empty string when present');
        }
      }
      if (caseId) {
        if (seenCaseIds.has(caseId)) errors.push(path + '.caseId: duplicate caseId ' + JSON.stringify(caseId));
        else seenCaseIds.add(caseId);
      }
      if (kind === 'out') hasOut = true;
      if (kind === 'in' || kind === 'contested') hasInOrContested = true;
      const boundaryCase: TruthCardBoundaryCase = { caseId, text, kind: kind as TruthCardBoundaryKind, why };
      if (sourceRef) boundaryCase.sourceRef = sourceRef;
      boundaryCases.push(boundaryCase);
    });
    if (!hasOut) errors.push('boundaryCases: at least one case with kind "out" is required');
    if (!hasInOrContested) errors.push('boundaryCases: at least one case with kind "in" or "contested" is required');
  }

  // ---- commonMisconceptions: >=1, labels act as ids (unique) ----
  const commonMisconceptions: TruthCardCommonMisconception[] = [];
  const rawMisconceptions = raw.commonMisconceptions;
  if (!Array.isArray(rawMisconceptions)) {
    errors.push('commonMisconceptions: expected an array');
  } else {
    if (rawMisconceptions.length < 1) errors.push('commonMisconceptions: at least 1 item is required');
    const seenLabels = new Set<string>();
    rawMisconceptions.forEach((item, index) => {
      const path = 'commonMisconceptions[' + index + ']';
      if (!isPlainRecord(item)) {
        errors.push(path + ': expected an object');
        return;
      }
      const label = readRequiredString(item, 'label', path + '.label', errors, true);
      const claimText = readRequiredString(item, 'claim', path + '.claim', errors);
      const correction = readRequiredString(item, 'correction', path + '.correction', errors);
      const entry: TruthCardCommonMisconception = { label, claim: claimText, correction };
      if (hasOwn(item, 'teacherInduced') && item.teacherInduced !== null && item.teacherInduced !== undefined) {
        if (typeof item.teacherInduced === 'boolean') entry.teacherInduced = item.teacherInduced;
        else errors.push(path + '.teacherInduced: expected a boolean when present');
      }
      if (label) {
        if (seenLabels.has(label)) errors.push(path + '.label: duplicate misconception label ' + JSON.stringify(label));
        else seenLabels.add(label);
      }
      commonMisconceptions.push(entry);
    });
  }

  // ---- caseBank: >=1, unique caseIds ----
  const caseBank: TruthCardCaseBankItem[] = [];
  const caseBankSourceRefs: Array<{ path: string; refId: string }> = [];
  const rawCaseBank = raw.caseBank;
  if (!Array.isArray(rawCaseBank)) {
    errors.push('caseBank: expected an array');
  } else {
    if (rawCaseBank.length < 1) errors.push('caseBank: at least 1 item is required');
    const seenBankIds = new Set<string>();
    rawCaseBank.forEach((item, index) => {
      const path = 'caseBank[' + index + ']';
      if (!isPlainRecord(item)) {
        errors.push(path + ': expected an object');
        return;
      }
      const caseId = readRequiredString(item, 'caseId', path + '.caseId', errors, true);
      const text = readRequiredString(item, 'text', path + '.text', errors);
      const roleValue = item.role;
      let role: TruthCardCaseRole | null = null;
      if (roleValue === 'near' || roleValue === 'far' || roleValue === 'counterexample') role = roleValue;
      else errors.push(path + '.role: expected one of "near", "far", "counterexample"');
      let sourceRef: string | undefined;
      if (hasOwn(item, 'sourceRef') && item.sourceRef !== null && item.sourceRef !== undefined) {
        if (isNonEmptyString(item.sourceRef)) {
          sourceRef = item.sourceRef.trim();
          caseBankSourceRefs.push({ path: path + '.sourceRef', refId: sourceRef });
        } else {
          errors.push(path + '.sourceRef: expected a non-empty string when present');
        }
      }
      if (caseId) {
        if (seenBankIds.has(caseId)) errors.push(path + '.caseId: duplicate caseId ' + JSON.stringify(caseId));
        else seenBankIds.add(caseId);
      }
      const bankItem: TruthCardCaseBankItem = { caseId, text, role: role as TruthCardCaseRole };
      if (sourceRef) bankItem.sourceRef = sourceRef;
      caseBank.push(bankItem);
    });
  }

  // ---- transferProbeSeeds: 2-4 distinct non-empty strings ----
  const transferProbeSeeds: string[] = [];
  const rawSeeds = raw.transferProbeSeeds;
  if (!Array.isArray(rawSeeds)) {
    errors.push('transferProbeSeeds: expected an array of 2-4 items');
  } else {
    if (rawSeeds.length < 2 || rawSeeds.length > 4) {
      errors.push('transferProbeSeeds: expected 2-4 items, got ' + rawSeeds.length);
    }
    const seenSeeds = new Set<string>();
    rawSeeds.forEach((item, index) => {
      if (!isNonEmptyString(item)) {
        errors.push('transferProbeSeeds[' + index + ']: expected a non-empty string');
        return;
      }
      const key = item.trim();
      if (seenSeeds.has(key)) errors.push('transferProbeSeeds[' + index + ']: duplicate probe seed');
      else seenSeeds.add(key);
      transferProbeSeeds.push(item);
    });
  }

  // ---- authorityRefs: required array; item shape/enums/uniqueness ----
  const authorityRefs: TruthCardAuthorityRef[] = [];
  const refIds = new Set<string>();
  const rawAuthorityRefs = raw.authorityRefs;
  let authorityRefCount = 0;
  if (!Array.isArray(rawAuthorityRefs)) {
    errors.push('authorityRefs: expected an array');
  } else {
    authorityRefCount = rawAuthorityRefs.length;
    rawAuthorityRefs.forEach((item, index) => {
      const path = 'authorityRefs[' + index + ']';
      if (!isPlainRecord(item)) {
        errors.push(path + ': expected an object');
        return;
      }
      const refId = readRequiredString(item, 'refId', path + '.refId', errors, true);
      const sourceTypeValue = item.sourceType;
      let sourceType: TruthCardAuthoritySourceType | null = null;
      if (sourceTypeValue === 'textbook' || sourceTypeValue === 'paper' || sourceTypeValue === 'primary' || sourceTypeValue === 'editor') {
        sourceType = sourceTypeValue;
      } else {
        errors.push(path + '.sourceType: expected one of "textbook", "paper", "primary", "editor"');
      }
      const citation = readRequiredString(item, 'citation', path + '.citation', errors);
      const quote = readRequiredString(item, 'quote', path + '.quote', errors);
      const locator = readRequiredString(item, 'locator', path + '.locator', errors);
      const ref: TruthCardAuthorityRef = {
        refId,
        sourceType: sourceType as TruthCardAuthoritySourceType,
        citation,
        quote,
        locator,
      };
      if (hasOwn(item, 'url') && item.url !== null && item.url !== undefined) {
        if (isNonEmptyString(item.url)) ref.url = item.url.trim();
        else errors.push(path + '.url: expected a non-empty string when present');
      }
      if (hasOwn(item, 'verifiedBy')) {
        if (item.verifiedBy === null) ref.verifiedBy = null;
        else if (isNonEmptyString(item.verifiedBy)) ref.verifiedBy = item.verifiedBy.trim();
        else errors.push(path + '.verifiedBy: expected a non-empty string or null');
      }
      if (hasOwn(item, 'verifiedAt')) {
        if (item.verifiedAt === null) ref.verifiedAt = null;
        else if (isNonEmptyString(item.verifiedAt) && isIsoDateLike(item.verifiedAt)) ref.verifiedAt = item.verifiedAt.trim();
        else errors.push(path + '.verifiedAt: expected an ISO date/datetime string or null');
      }
      if (refId) {
        if (refIds.has(refId)) errors.push(path + '.refId: duplicate refId ' + JSON.stringify(refId));
        else refIds.add(refId);
      }
      authorityRefs.push(ref);
    });
  }

  // ---- sourceRef integrity: references must resolve to an authorityRef ----
  for (const link of [...boundarySourceRefs, ...caseBankSourceRefs]) {
    if (!refIds.has(link.refId)) {
      errors.push(link.path + ': unknown authorityRefs refId ' + JSON.stringify(link.refId));
    }
  }

  // ---- sourceStatus / reviewedBy / reviewedAt / halfLifeTier ----
  let sourceStatus: TruthCardSourceStatus | null = null;
  if (raw.sourceStatus === 'verified' || raw.sourceStatus === 'draft' || raw.sourceStatus === 'disputed') sourceStatus = raw.sourceStatus;
  else errors.push('sourceStatus: expected one of "verified", "draft", "disputed"');

  let reviewedBy: string | null = null;
  if (!hasOwn(raw, 'reviewedBy')) {
    errors.push('reviewedBy: required (use null when not reviewed)');
  } else if (raw.reviewedBy === null) {
    reviewedBy = null;
  } else if (isNonEmptyString(raw.reviewedBy)) {
    reviewedBy = raw.reviewedBy.trim();
  } else {
    errors.push('reviewedBy: expected a non-empty string or null');
  }

  let reviewedAt: string | null | undefined;
  if (hasOwn(raw, 'reviewedAt')) {
    if (raw.reviewedAt === null) reviewedAt = null;
    else if (isNonEmptyString(raw.reviewedAt) && isIsoDateLike(raw.reviewedAt)) reviewedAt = raw.reviewedAt.trim();
    else errors.push('reviewedAt: expected an ISO date/datetime string or null when present');
  }

  let halfLifeTier: TruthCardHalfLifeTier | null = null;
  if (raw.halfLifeTier === 'core' || raw.halfLifeTier === 'stable' || raw.halfLifeTier === 'volatile') halfLifeTier = raw.halfLifeTier;
  else errors.push('halfLifeTier: expected one of "core", "stable", "volatile"');

  // ---- source gate (verified only; draft/disputed never need reviewer fields) ----
  if (sourceStatus === 'verified') {
    if (!Array.isArray(rawAuthorityRefs) || authorityRefCount === 0) {
      gateErrors.push('sourceStatus "verified" requires non-empty authorityRefs');
    }
    if (!isNonEmptyString(reviewedBy)) {
      gateErrors.push('sourceStatus "verified" requires a non-empty reviewedBy');
    }
    const hasVerifiedRef = authorityRefs.some((ref) => isNonEmptyString(ref.verifiedBy) && isNonEmptyString(ref.verifiedAt));
    if (!hasVerifiedRef) {
      gateErrors.push('sourceStatus "verified" requires at least one authorityRef with verifiedBy and verifiedAt');
    }
  }
  if (sourceStatus === 'disputed' && Array.isArray(rawAuthorityRefs) && authorityRefCount === 0) {
    errors.push('authorityRefs: may be empty only when sourceStatus is "draft"');
  }

  if (errors.length > 0 || !schema || !sourceStatus || !halfLifeTier) {
    return { card: null, errors, gateErrors, warnings };
  }

  const card: TruthCardV1 = {
    schema,
    truthCardVersion,
    conceptId,
    kcId,
    name,
    shortLabel,
    claim,
    criteria,
    mechanism,
    coreContrasts,
    boundaryCases,
    commonMisconceptions,
    caseBank,
    masteryAction,
    transferProbeSeeds,
    authorityRefs,
    sourceStatus,
    reviewedBy,
    halfLifeTier,
  };
  if (reviewedAt !== undefined) card.reviewedAt = reviewedAt;
  return { card, errors, gateErrors, warnings };
}

/**
 * Structural validation of a truthCard/v1 value.
 *
 * Returns a canonical clone on success. A `verified` card that fails the source
 * gate is reported as `{ ok: false, errors }` (use normalizeTruthCard if you
 * want the downgrade-to-draft behavior instead). Does not mutate `raw`.
 */
export function validateTruthCard(raw: unknown): TruthCardValidationResult {
  const parsed = parseTruthCard(raw, {});
  if (!parsed.card || parsed.gateErrors.length > 0) {
    return { ok: false, errors: [...parsed.errors, ...parsed.gateErrors] };
  }
  return { ok: true, card: parsed.card };
}

/** Type guard: true iff validateTruthCard(raw).ok. */
export function isTruthCard(raw: unknown): raw is TruthCardV1 {
  return validateTruthCard(raw).ok;
}

function downgradeUnverifiableVerified(card: TruthCardV1): TruthCardV1 {
  const next: TruthCardV1 = {
    ...card,
    sourceStatus: 'draft',
    reviewedBy: null,
    authorityRefs: card.authorityRefs.map((ref) => ({
      ...ref,
      verifiedBy: null,
      verifiedAt: null,
    })),
  };
  if (hasOwn(card, 'reviewedAt')) next.reviewedAt = null;
  return next;
}

/**
 * Normalize a truthCard for persistence: stamp authoritative path identity and
 * apply the source gate. See module doc for the exact verified requirements.
 *
 * - Structural errors -> `{ card: null, errors, warnings, downgraded: false }`.
 * - `verified` card failing the source gate -> structurally valid card is kept
 *   as `draft`; `reviewedBy`/`reviewedAt` and every ref's verifiedBy/verifiedAt
 *   are cleared; a warning is recorded; `downgraded: true`.
 * - Otherwise -> canonical card, `downgraded: false`.
 * Never promotes draft/disputed to verified.
 */
export function normalizeTruthCardWithDiagnostics(
  raw: unknown,
  options: TruthCardNormalizeOptions = {}
): TruthCardNormalizationResult {
  const parsed = parseTruthCard(raw, { conceptId: options.conceptId, kcId: options.kcId });
  const warnings = [...parsed.warnings];
  const emit = (): void => {
    if (!options.onWarning) return;
    for (const warning of warnings) options.onWarning(warning);
  };
  if (!parsed.card) {
    emit();
    return { card: null, warnings, errors: [...parsed.errors, ...parsed.gateErrors], downgraded: false };
  }
  if (parsed.gateErrors.length > 0) {
    warnings.push('sourceStatus "verified" downgraded to "draft": ' + parsed.gateErrors.join('; '));
    const card = downgradeUnverifiableVerified(parsed.card);
    emit();
    return { card, warnings, errors: [], downgraded: true };
  }
  emit();
  return { card: parsed.card, warnings, errors: [], downgraded: false };
}

/**
 * Normalize a truthCard for persistence. Returns null on structural errors;
 * downgrades an unverifiable `verified` card to `draft` (see
 * normalizeTruthCardWithDiagnostics for warnings/diagnostics).
 */
export function normalizeTruthCard(
  raw: unknown,
  options: TruthCardNormalizeOptions = {}
): TruthCardV1 | null {
  return normalizeTruthCardWithDiagnostics(raw, options).card;
}

/**
 * Criteria view for acceptance mapping / evidence criterionHits: defensive
 * `{ id, text }[]` copies. Tolerates null/undefined and malformed entries by
 * returning an empty array / skipping them; it does not re-judge content.
 */
export function truthCardCriteria(card: TruthCardV1 | null | undefined): TruthCardCriterion[] {
  if (!card || !Array.isArray(card.criteria)) return [];
  const out: TruthCardCriterion[] = [];
  for (const criterion of card.criteria as unknown[]) {
    if (!isPlainRecord(criterion)) continue;
    if (!isNonEmptyString(criterion.id) || !isNonEmptyString(criterion.text)) continue;
    out.push({ id: criterion.id.trim(), text: criterion.text });
  }
  return out;
}

/**
 * Compact prompt projection of a validated truthCard. All content fields needed
 * for teaching/probing are kept; provenance bulk (authorityRefs quotes,
 * verification/review bookkeeping, halfLifeTier, sourceRef pointers) is dropped.
 * Returns fresh arrays/objects (mutating the projection cannot affect the card).
 */
export function compactTruthCardForPrompt(card: TruthCardV1): TruthCardPromptProjection;
export function compactTruthCardForPrompt(card: TruthCardV1 | null | undefined): TruthCardPromptProjection | null;
export function compactTruthCardForPrompt(card: TruthCardV1 | null | undefined): TruthCardPromptProjection | null {
  if (!card || typeof card !== 'object') return null;
  return {
    truthCardVersion: card.truthCardVersion,
    kcId: card.kcId,
    conceptId: card.conceptId,
    name: card.name,
    shortLabel: card.shortLabel,
    claim: card.claim,
    criteria: card.criteria.map((criterion) => ({ id: criterion.id, text: criterion.text })),
    mechanism: card.mechanism,
    coreContrasts: [...card.coreContrasts],
    boundaryCases: card.boundaryCases.map((boundaryCase) => ({
      caseId: boundaryCase.caseId,
      text: boundaryCase.text,
      kind: boundaryCase.kind,
      why: boundaryCase.why,
    })),
    commonMisconceptions: card.commonMisconceptions.map((misconception) => {
      const item: TruthCardCommonMisconception = {
        label: misconception.label,
        claim: misconception.claim,
        correction: misconception.correction,
      };
      if (misconception.teacherInduced !== undefined) item.teacherInduced = misconception.teacherInduced;
      return item;
    }),
    caseBank: card.caseBank.map((bankItem) => ({ caseId: bankItem.caseId, text: bankItem.text, role: bankItem.role })),
    masteryAction: card.masteryAction,
    transferProbeSeeds: [...card.transferProbeSeeds],
    sourceStatus: card.sourceStatus,
    verified: card.sourceStatus === 'verified',
  };
}
