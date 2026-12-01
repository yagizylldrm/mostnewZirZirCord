-- CreateTable
CREATE TABLE "SessionRole" (
    "id" UUID NOT NULL,
    "sessionId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT,
    "permissions" TEXT[],
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SessionRole_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MemberRole" (
    "sessionId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "roleId" UUID NOT NULL,

    CONSTRAINT "MemberRole_pkey" PRIMARY KEY ("roleId","userId")
);

-- CreateIndex
CREATE INDEX "SessionRole_sessionId_idx" ON "SessionRole"("sessionId");

-- CreateIndex
CREATE INDEX "MemberRole_sessionId_userId_idx" ON "MemberRole"("sessionId", "userId");

-- AddForeignKey
ALTER TABLE "SessionRole" ADD CONSTRAINT "SessionRole_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemberRole" ADD CONSTRAINT "MemberRole_sessionId_userId_fkey" FOREIGN KEY ("sessionId", "userId") REFERENCES "SessionMember"("sessionId", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MemberRole" ADD CONSTRAINT "MemberRole_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "SessionRole"("id") ON DELETE CASCADE ON UPDATE CASCADE;
