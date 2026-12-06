/**
 * KC 升格判定真实链路冒烟：用真实 userId/pathId/sessionId 调课后入口，查判决证据。
 * 用法：npx ts-node --transpile-only src/scripts/smoke-kc-promotion.ts <userId> <pathId> <sessionId>
 * 只写 learner_evidence（evidenceType=kc:promotion-decision），不写 concepts/concept_edges。
 */
import 'dotenv/config';
import prisma from '../config/database';
import { loadPluginProviderConfig } from '../services/plugin-providers.service';
import { loadInfraModelConfig } from '../services/embedding/infra-config.service';
import { runKcPromotionForLesson } from '../services/learner/KcPromotionService';

async function main(): Promise<void> {
  const [userId, pathId, sessionId] = process.argv.slice(2);
  if (!userId || !pathId || !sessionId) throw new Error('用法: smoke-kc-promotion.ts <userId> <pathId> <sessionId>');
  await loadPluginProviderConfig();
  await loadInfraModelConfig();
  const eventId = `kcp_smoke_${Date.now()}`;
  await runKcPromotionForLesson({ userId, pathId, sessionId, eventId, occurredAt: new Date() });
  const rows = await prisma.learner_evidence.findMany({ where: { eventId }, orderBy: { createdAt: 'desc' } });
  console.log(JSON.stringify(rows.map((r) => ({
    id: r.id,
    evidenceKey: r.evidenceKey,
    evidenceType: r.evidenceType,
    confidence: r.confidence,
    payload: JSON.parse(r.payload),
  })), null, 2));
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(async () => prisma.$disconnect());
