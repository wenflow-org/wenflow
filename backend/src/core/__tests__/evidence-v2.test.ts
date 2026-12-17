import { resolveEvidenceV2Assignment } from '../evidence-v2';

const KEYS = [
  'EVIDENCE_V2_DISABLED',
  'EVIDENCE_V2_PATH_IDS',
  'EVIDENCE_V2_USER_IDS',
  'EVIDENCE_V2_PERCENT',
  'EVIDENCE_V2_SALT',
];

describe('evidence-v2 A/B cohort switch', () => {
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  it('defaults to control and does not touch anything when unconfigured', () => {
    expect(resolveEvidenceV2Assignment({ userId: 'u1', pathId: 'p1' })).toEqual({
      enabled: false,
      cohort: 'control',
      bucket: null,
      reason: 'off',
    });
  });

  it('supports exact path allowlist and user allowlist for isolated pilots', () => {
    process.env.EVIDENCE_V2_PATH_IDS = 'p-v2, p-other';
    expect(resolveEvidenceV2Assignment({ userId: 'u1', pathId: 'p-v2' })).toMatchObject({
      enabled: true,
      cohort: 'v2',
      reason: 'path-list',
    });
    expect(resolveEvidenceV2Assignment({ userId: 'u1', pathId: 'p-control' }).enabled).toBe(false);

    delete process.env.EVIDENCE_V2_PATH_IDS;
    process.env.EVIDENCE_V2_USER_IDS = 'u-v2';
    expect(resolveEvidenceV2Assignment({ userId: 'u-v2', pathId: 'p-any' })).toMatchObject({
      enabled: true,
      cohort: 'v2',
      reason: 'user-list',
    });
    expect(resolveEvidenceV2Assignment({ userId: 'u-other', pathId: 'p-any' }).enabled).toBe(false);
  });

  it('assigns a stable bucket by user+path and treats percent as the share of cohorts', () => {
    process.env.EVIDENCE_V2_PERCENT = '50';
    const a = resolveEvidenceV2Assignment({ userId: 'stable-user', pathId: 'stable-path' });
    const b = resolveEvidenceV2Assignment({ userId: 'stable-user', pathId: 'stable-path' });
    expect(a).toEqual(b);
    expect(a.bucket).toBeGreaterThanOrEqual(0);
    expect(a.bucket).toBeLessThan(100);
    expect(a.enabled).toBe((a.bucket as number) < 50);
    expect(a.cohort).toBe(a.enabled ? 'v2' : 'control');
  });

  it('100 percent enables all, zero / invalid falls back to control', () => {
    process.env.EVIDENCE_V2_PERCENT = '100';
    expect(resolveEvidenceV2Assignment({ userId: 'u1', pathId: 'p1' }).enabled).toBe(true);
    process.env.EVIDENCE_V2_PERCENT = '0';
    expect(resolveEvidenceV2Assignment({ userId: 'u1', pathId: 'p1' }).enabled).toBe(false);
    process.env.EVIDENCE_V2_PERCENT = 'not-a-number';
    expect(resolveEvidenceV2Assignment({ userId: 'u1', pathId: 'p1' }).enabled).toBe(false);
  });

  it('kill switch overrides path/user/percent allowlists', () => {
    process.env.EVIDENCE_V2_PATH_IDS = 'p1';
    process.env.EVIDENCE_V2_USER_IDS = 'u1';
    process.env.EVIDENCE_V2_PERCENT = '100';
    process.env.EVIDENCE_V2_DISABLED = '1';
    expect(resolveEvidenceV2Assignment({ userId: 'u1', pathId: 'p1' })).toMatchObject({
      enabled: false,
      cohort: 'control',
      reason: 'disabled-env',
    });
  });
});
