-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_goal_scheduling_ledger" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "goalId" TEXT NOT NULL DEFAULT '',
    "date" TEXT NOT NULL,
    "budgetMinutes" INTEGER NOT NULL DEFAULT 30,
    "consumedMinutes" REAL NOT NULL DEFAULT 0,
    "plannedTasks" TEXT,
    "loadAvg" REAL,
    "status" TEXT NOT NULL DEFAULT 'scheduled',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_goal_scheduling_ledger" ("budgetMinutes", "consumedMinutes", "createdAt", "date", "goalId", "id", "loadAvg", "plannedTasks", "status", "updatedAt", "userId") SELECT "budgetMinutes", "consumedMinutes", "createdAt", "date", coalesce("goalId", '') AS "goalId", "id", "loadAvg", "plannedTasks", "status", "updatedAt", "userId" FROM "goal_scheduling_ledger";
DROP TABLE "goal_scheduling_ledger";
ALTER TABLE "new_goal_scheduling_ledger" RENAME TO "goal_scheduling_ledger";
CREATE INDEX "goal_scheduling_ledger_userId_date_idx" ON "goal_scheduling_ledger"("userId", "date");
CREATE UNIQUE INDEX "goal_scheduling_ledger_userId_goalId_date_key" ON "goal_scheduling_ledger"("userId", "goalId", "date");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

