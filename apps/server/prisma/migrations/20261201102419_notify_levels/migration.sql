-- AlterEnum
ALTER TYPE "NotifyLevel" ADD VALUE 'USER_MENTIONS';

-- CreateTable
CREATE TABLE "ChannelNotify" (
    "channelId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "level" "NotifyLevel" NOT NULL,

    CONSTRAINT "ChannelNotify_pkey" PRIMARY KEY ("channelId","userId")
);

-- CreateIndex
CREATE INDEX "ChannelNotify_userId_idx" ON "ChannelNotify"("userId");

-- AddForeignKey
ALTER TABLE "ChannelNotify" ADD CONSTRAINT "ChannelNotify_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "Channel"("id") ON DELETE CASCADE ON UPDATE CASCADE;
