-- Faz 6: bot invites, installed bots, command toggles (additive only).
-- AlterTable
ALTER TABLE "SessionBot" ADD COLUMN     "disabledCommands" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "installedById" UUID;

-- CreateTable
CREATE TABLE "BotInvite" (
    "id" UUID NOT NULL,
    "botId" UUID NOT NULL,
    "codeHash" TEXT NOT NULL,
    "codeLast4" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BotInvite_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BotInvite_codeHash_key" ON "BotInvite"("codeHash");

-- CreateIndex
CREATE INDEX "BotInvite_botId_idx" ON "BotInvite"("botId");

-- AddForeignKey
ALTER TABLE "BotInvite" ADD CONSTRAINT "BotInvite_botId_fkey" FOREIGN KEY ("botId") REFERENCES "Bot"("userId") ON DELETE CASCADE ON UPDATE CASCADE;

