-- Extras da manutencao (pedido do Pedro Olinto, 14/12/2026): o Fulvio cria na
-- lista do financeiro um pedido por trabalhador e por dia, e a pre-verificacao
-- passa a conferir esses tambem (data, servico descrito, anexos e repeticao).
-- Nenhuma view do contrato de metricas le a tabela PedidoDeExtra.
-- As linhas que ja existem sao todas de extra de reserva (ou de fora): o
-- padrao 'reserva' descreve as duas, e a rodada regrava o tipo de cada uma.
-- anexosChaves guarda so nome e tamanho de cada arquivo, nunca o conteudo.

-- AlterTable
ALTER TABLE "PedidoDeExtra" ADD COLUMN "tipo" TEXT NOT NULL DEFAULT 'reserva';
ALTER TABLE "PedidoDeExtra" ADD COLUMN "servicos" TEXT;
ALTER TABLE "PedidoDeExtra" ADD COLUMN "anexos" INTEGER;
ALTER TABLE "PedidoDeExtra" ADD COLUMN "anexosChaves" JSONB NOT NULL DEFAULT '[]';

-- CreateIndex
CREATE INDEX "PedidoDeExtra_tipo_data_idx" ON "PedidoDeExtra"("tipo", "data");
