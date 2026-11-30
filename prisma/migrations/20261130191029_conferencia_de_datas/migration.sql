-- CreateTable
CREATE TABLE "ConferenciaDeData" (
    "id" TEXT NOT NULL,
    "situacao" TEXT NOT NULL,
    "contratoId" INTEGER,
    "clienteId" INTEGER,
    "plano" TEXT,
    "fidelidade" TEXT,
    "valorCentavos" INTEGER,
    "tarefaId" TEXT,
    "tarefaNome" TEXT,
    "tarefaUrl" TEXT,
    "tarefaStatus" TEXT,
    "dataDeReajuste" TEXT,
    "diferencaDias" INTEGER,
    "motivo" TEXT,
    "lidoEm" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ConferenciaDeData_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ConferenciaDeData_situacao_idx" ON "ConferenciaDeData"("situacao");
