-- AlterTable
ALTER TABLE "ChatMessage" ADD COLUMN "authorUserId" TEXT;

-- CreateTable
CREATE TABLE "InboxMention" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "threadId" TEXT,
    "messageId" TEXT,
    "snippet" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "readAt" DATETIME
);

-- CreateTable
CREATE TABLE "OutboundNotification" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "channel" TEXT NOT NULL,
    "recipient" TEXT NOT NULL,
    "payload" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" DATETIME
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Role" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "key" TEXT NOT NULL,
    "departmentId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "titleAr" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'agent',
    "userId" TEXT,
    "reportsToKey" TEXT,
    "executor" TEXT NOT NULL DEFAULT 'api',
    "modelRoute" TEXT NOT NULL DEFAULT 'worker',
    "instructions" TEXT NOT NULL,
    "autonomy" TEXT NOT NULL DEFAULT 'L1',
    "allowedCommands" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "sort" INTEGER NOT NULL DEFAULT 100,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Role_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "Department" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Role" ("allowedCommands", "autonomy", "createdAt", "departmentId", "enabled", "executor", "id", "instructions", "key", "level", "modelRoute", "reportsToKey", "sort", "title", "titleAr", "updatedAt") SELECT "allowedCommands", "autonomy", "createdAt", "departmentId", "enabled", "executor", "id", "instructions", "key", "level", "modelRoute", "reportsToKey", "sort", "title", "titleAr", "updatedAt" FROM "Role";
DROP TABLE "Role";
ALTER TABLE "new_Role" RENAME TO "Role";
CREATE UNIQUE INDEX "Role_key_key" ON "Role"("key");
CREATE INDEX "Role_userId_idx" ON "Role"("userId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "InboxMention_userId_readAt_idx" ON "InboxMention"("userId", "readAt");

-- CreateIndex
CREATE INDEX "OutboundNotification_status_nextAttemptAt_idx" ON "OutboundNotification"("status", "nextAttemptAt");

