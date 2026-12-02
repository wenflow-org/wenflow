-- Add provenance contract columns to learner_evidence
ALTER TABLE "learner_evidence" ADD COLUMN "actorType" TEXT;
ALTER TABLE "learner_evidence" ADD COLUMN "sourceType" TEXT;
ALTER TABLE "learner_evidence" ADD COLUMN "scorerType" TEXT;
ALTER TABLE "learner_evidence" ADD COLUMN "measurementType" TEXT;

CREATE INDEX "learner_evidence_evidenceType_actorType_sourceType_occurredAt_idx"
  ON "learner_evidence"("evidenceType", "actorType", "sourceType", "occurredAt");
