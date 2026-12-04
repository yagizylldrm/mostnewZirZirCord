-- Faz 0B: refresh token families, spent-token tracking, access token revocation.
-- Additive only. Rollback notes: docs/bot-platform-progress.md (0B).

-- AlterTable
ALTER TABLE "User" ADD COLUMN "tokensRevokedAt" TIMESTAMP(3);

-- AlterTable: existing tokens each become their own family (the default is evaluated per row).
ALTER TABLE "RefreshToken" ADD COLUMN "familyId" UUID NOT NULL DEFAULT gen_random_uuid();

-- CreateTable
CREATE TABLE "SpentRefreshToken" (
    "tokenHash" TEXT NOT NULL,
    "familyId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "deviceHash" TEXT NOT NULL,
    "usedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SpentRefreshToken_pkey" PRIMARY KEY ("tokenHash")
);

-- CreateIndex
CREATE INDEX "RefreshToken_familyId_idx" ON "RefreshToken"("familyId");

-- CreateIndex
CREATE INDEX "SpentRefreshToken_userId_usedAt_idx" ON "SpentRefreshToken"("userId", "usedAt");

-- AddForeignKey
ALTER TABLE "SpentRefreshToken" ADD CONSTRAINT "SpentRefreshToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
