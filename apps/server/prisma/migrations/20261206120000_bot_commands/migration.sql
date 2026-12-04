-- Faz 4: bot slash commands (additive only).
CREATE TABLE "BotCommand" (
    "botId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "options" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BotCommand_pkey" PRIMARY KEY ("botId","name")
);

ALTER TABLE "BotCommand" ADD CONSTRAINT "BotCommand_botId_fkey" FOREIGN KEY ("botId") REFERENCES "Bot"("userId") ON DELETE CASCADE ON UPDATE CASCADE;
