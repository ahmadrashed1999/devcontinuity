-- AlterTable
ALTER TABLE "ChatThread" ADD COLUMN "userId" TEXT;

-- CreateIndex
CREATE INDEX "ChatThread_userId_idx" ON "ChatThread"("userId");
