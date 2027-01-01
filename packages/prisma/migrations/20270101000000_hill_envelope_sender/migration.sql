-- CreateTable
CREATE TABLE "HillEnvelopeSender" (
    "envelopeId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HillEnvelopeSender_pkey" PRIMARY KEY ("envelopeId")
);
