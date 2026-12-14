-- AlterTable
ALTER TABLE "ChatThread" ADD COLUMN "roleKey" TEXT;

-- CreateIndex
CREATE INDEX "ChatThread_roleKey_idx" ON "ChatThread"("roleKey");
