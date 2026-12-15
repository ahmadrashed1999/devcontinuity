-- AlterTable
ALTER TABLE "Order" ADD COLUMN "claimedBy" TEXT;
ALTER TABLE "Order" ADD COLUMN "claimedUntil" DATETIME;

-- AlterTable
ALTER TABLE "WorkItem" ADD COLUMN "claimedBy" TEXT;
ALTER TABLE "WorkItem" ADD COLUMN "claimedUntil" DATETIME;

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Job" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "progress" INTEGER NOT NULL DEFAULT 0,
    "total" INTEGER NOT NULL DEFAULT 0,
    "message" TEXT,
    "log" TEXT,
    "result" TEXT,
    "error" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" DATETIME,
    "finishedAt" DATETIME,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "new_Job" ("createdAt", "error", "finishedAt", "id", "log", "message", "progress", "result", "startedAt", "status", "total", "type") SELECT "createdAt", "error", "finishedAt", "id", "log", "message", "progress", "result", "startedAt", "status", "total", "type" FROM "Job";
DROP TABLE "Job";
ALTER TABLE "new_Job" RENAME TO "Job";
CREATE INDEX "Job_createdAt_idx" ON "Job"("createdAt");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

