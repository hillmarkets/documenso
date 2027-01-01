-- CreateTable
CREATE TABLE "HillLighthouseFirm" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "teamId" INTEGER NOT NULL,
    "machineUserId" INTEGER NOT NULL,
    "tokenIssuedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HillLighthouseFirm_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "HillLighthouseFirm_organisationId_key" ON "HillLighthouseFirm"("organisationId");

-- CreateIndex
CREATE UNIQUE INDEX "HillLighthouseFirm_teamId_key" ON "HillLighthouseFirm"("teamId");

-- CreateIndex
CREATE UNIQUE INDEX "HillLighthouseFirm_machineUserId_key" ON "HillLighthouseFirm"("machineUserId");
