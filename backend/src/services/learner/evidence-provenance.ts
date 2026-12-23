import prisma from '../../config/database';

export type EvidenceActorType = 'human' | 'virtual' | 'synthetic';
export type EvidenceSourceType =
  | 'review'
  | 'warmup'
  | 'retention-probe'
  | 'simulation-recall'
  | 'checkpoint'
  | 'anchor'
  | 'event';
export type EvidenceScorerType =
  | 'code'
  | 'model-rubric'
  | 'model-reference'
  | 'model-state'
  | 'self-report'
  | 'system';
export type EvidenceMeasurementType =
  | 'observation'
  | 'scheduled-review'
  | 'intervention'
  | 'process';

export interface EvidenceProvenance {
  actorType: EvidenceActorType;
  sourceType: EvidenceSourceType;
  scorerType: EvidenceScorerType;
  measurementType: EvidenceMeasurementType;
}

const SYNTHETIC_EMAIL_PREFIXES = [
  'pe-',
  'e2e',
  'seq-',
  'mv-',
  'test-',
  'bot-',
  'probe-',
  'smoke-',
  'audit-',
  'fixture-',
];

export function classifyActorType(
  user: { isVirtualLearner?: boolean | null; email?: string | null } | null | undefined,
): EvidenceActorType {
  if (!user) return 'human';
  if (user.isVirtualLearner) return 'virtual';
  const email = typeof user.email === 'string' ? user.email.trim().toLowerCase() : '';
  if (email) {
    if (
      SYNTHETIC_EMAIL_PREFIXES.some((prefix) => email.startsWith(prefix))
      || email.includes('@test.')
      || email.includes('@example.')
      || email.endsWith('.local')
    ) {
      return 'synthetic';
    }
  }
  return 'human';
}

const actorCache = new Map<string, { value: EvidenceActorType; expiresAt: number }>();
const ACTOR_CACHE_TTL_MS = 5 * 60 * 1000;
const ACTOR_CACHE_MAX_ENTRIES = 1000;

function pruneActorCache(now: number): void {
  for (const [key, entry] of actorCache) {
    if (entry.expiresAt <= now) actorCache.delete(key);
  }
  while (actorCache.size >= ACTOR_CACHE_MAX_ENTRIES) {
    const oldestKey = actorCache.keys().next().value as string | undefined;
    if (oldestKey === undefined) break;
    actorCache.delete(oldestKey);
  }
}

export async function resolveActorTypeForUser(userId: string): Promise<EvidenceActorType> {
  if (!userId) return 'human';
  const now = Date.now();
  const cached = actorCache.get(userId);
  if (cached && cached.expiresAt > now) return cached.value;

  try {
    const findUnique = (prisma as unknown as {
      users?: { findUnique?: (args: unknown) => Promise<{ isVirtualLearner?: boolean | null; email?: string | null } | null> };
    })?.users?.findUnique;
    if (typeof findUnique !== 'function') return 'human';
    const user = await findUnique({
      where: { id: userId },
      select: { isVirtualLearner: true, email: true },
    });
    const actorType = classifyActorType(user);
    pruneActorCache(now);
    actorCache.set(userId, { value: actorType, expiresAt: now + ACTOR_CACHE_TTL_MS });
    return actorType;
  } catch {
    return 'human';
  }
}

export async function buildEvidenceProvenance(
  userId: string,
  sourceType: EvidenceSourceType,
  scorerType: EvidenceScorerType,
  measurementType: EvidenceMeasurementType,
): Promise<EvidenceProvenance> {
  const actorType = await resolveActorTypeForUser(userId);
  return { actorType, sourceType, scorerType, measurementType };
}

export function inferReviewProvenance(
  event: { source?: string | null; id?: string | null },
  data: { mode?: string | null },
): Omit<EvidenceProvenance, 'actorType'> {
  const mode = typeof data?.mode === 'string' ? data.mode.trim() : '';
  const source = typeof event?.source === 'string' ? event.source.trim() : '';
  const id = typeof event?.id === 'string' ? event.id.trim() : '';

  if (mode === 'retention-probe' || source === 'retention-probe' || id.startsWith('retention-probe:')) {
    return {
      sourceType: 'retention-probe',
      scorerType: 'code',
      measurementType: 'intervention',
    };
  }
  if (mode === 'simulation-recall' || source === 'simulation-recall' || id.startsWith('sim-recall:')) {
    return {
      sourceType: 'simulation-recall',
      scorerType: 'code',
      measurementType: 'scheduled-review',
    };
  }
  if (mode === 'tutor' || source === 'warmup-writeback') {
    return {
      sourceType: 'warmup',
      scorerType: 'model-state',
      measurementType: 'scheduled-review',
    };
  }
  return {
    sourceType: 'review',
    scorerType: 'model-state',
    measurementType: 'scheduled-review',
  };
}
