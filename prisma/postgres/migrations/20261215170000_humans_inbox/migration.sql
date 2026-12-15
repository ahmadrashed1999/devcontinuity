-- AlterTable
ALTER TABLE "ChatMessage" ADD COLUMN "authorUserId" TEXT;

-- AlterTable
ALTER TABLE "Role" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'agent',
ADD COLUMN "userId" TEXT;

-- CreateTable
CREATE TABLE "InboxMention" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "threadId" TEXT,
    "messageId" TEXT,
    "snippet" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "readAt" TIMESTAMP(3),

    CONSTRAINT "InboxMention_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OutboundNotification" (
    "id" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "recipient" TEXT NOT NULL,
    "payload" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "OutboundNotification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Role_userId_idx" ON "Role"("userId");

-- CreateIndex
CREATE INDEX "InboxMention_userId_readAt_idx" ON "InboxMention"("userId", "readAt");

-- CreateIndex
CREATE INDEX "OutboundNotification_status_nextAttemptAt_idx" ON "OutboundNotification"("status", "nextAttemptAt");
