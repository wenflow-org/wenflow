-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_agent_lab_configs" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agentName" TEXT NOT NULL,
    "extraConfig" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_agent_lab_configs" ("agentName", "createdAt", "extraConfig", "id", "updatedAt") SELECT "agentName", "createdAt", "extraConfig", "id", "updatedAt" FROM "agent_lab_configs";
DROP TABLE "agent_lab_configs";
ALTER TABLE "new_agent_lab_configs" RENAME TO "agent_lab_configs";
CREATE UNIQUE INDEX "agent_lab_configs_agentName_key" ON "agent_lab_configs"("agentName");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

