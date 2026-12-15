-- AlterTable
ALTER TABLE "Run" ADD COLUMN "report" TEXT;
ALTER TABLE "Run" ADD COLUMN "taskArn" TEXT;
ALTER TABLE "Run" ADD COLUMN "tokenExpiresAt" DATETIME;
ALTER TABLE "Run" ADD COLUMN "tokenHash" TEXT;

-- AlterTable
ALTER TABLE "Session" ADD COLUMN "userId" TEXT;

-- AlterTable
ALTER TABLE "User" ADD COLUMN "captureMode" TEXT;

-- AlterTable
ALTER TABLE "WorkItem" ADD COLUMN "assigneeUserId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Run_tokenHash_key" ON "Run"("tokenHash");

-- CreateIndex
CREATE INDEX "Session_userId_endedAt_idx" ON "Session"("userId", "endedAt");

-- CreateIndex
CREATE INDEX "WorkItem_assigneeUserId_status_idx" ON "WorkItem"("assigneeUserId", "status");

