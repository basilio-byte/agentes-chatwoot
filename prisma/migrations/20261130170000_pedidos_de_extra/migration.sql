-- Pre-verificacao dos pedidos de extra (pedido do Pedro Olinto, 30/11/2026):
-- o provider EXTRAS e a tabela com o que a rodada concluiu de cada pedido.
-- Nenhuma view do contrato de metricas le a tabela nova; acrescentar valor ao
-- enum IntegrationProvider nao quebra as views (ELSE lower(...)).
-- A linha de Integration vem na migration seguinte: o Postgres nao deixa usar
-- um valor de enum na mesma transacao em que ele foi criado.

-- AlterEnum
ALTER TYPE "IntegrationProvider" ADD VALUE 'EXTRAS';

-- CreateTable
CREATE TABLE "PedidoDeExtra" (
    "id" TEXT NOT NULL,
    "tarefaId" TEXT NOT NULL,
    "tarefaUrl" TEXT,
    "tarefaCriadaEm" TIMESTAMP(3) NOT NULL,
    "status" TEXT,
    "prestador" TEXT,
    "data" TEXT,
    "turno" TEXT,
    "clienteId" INTEGER,
    "valorCentavos" INTEGER,
    "centroDeCusto" TEXT,
    "situacao" TEXT NOT NULL,
    "motivoFora" TEXT,
    "problemas" JSONB NOT NULL DEFAULT '[]',
    "avisos" JSONB NOT NULL DEFAULT '[]',
    "provas" JSONB NOT NULL DEFAULT '[]',
    "assinatura" TEXT NOT NULL,
    "conferidoEm" TIMESTAMP(3) NOT NULL,
    "aplicadoChave" TEXT,
    "aplicadoEm" TIMESTAMP(3),
    "aplicacao" TEXT,
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizadoEm" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PedidoDeExtra_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PedidoDeExtra_tarefaId_key" ON "PedidoDeExtra"("tarefaId");

-- CreateIndex
CREATE INDEX "PedidoDeExtra_situacao_tarefaCriadaEm_idx" ON "PedidoDeExtra"("situacao", "tarefaCriadaEm");

-- CreateIndex
CREATE INDEX "PedidoDeExtra_clienteId_data_idx" ON "PedidoDeExtra"("clienteId", "data");

-- CreateIndex
CREATE INDEX "PedidoDeExtra_data_idx" ON "PedidoDeExtra"("data");
