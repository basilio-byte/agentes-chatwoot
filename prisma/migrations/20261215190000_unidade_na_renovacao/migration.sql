-- A unidade do Conexa em cada contrato da renovacao (15/12/2026). O token novo
-- passou a ver a unidade 5 (ONE - OLIVEIRA NETO EMPREENDIMENTOS LTDA), e a
-- listagem de contratos nao diz a unidade: o retrato le unidade por unidade e
-- grava aqui. Nulo = linha de antes, quando so a 3 e a 4 eram vistas.
-- Nenhuma view do contrato de metricas le estas tabelas.

-- AlterTable
ALTER TABLE "RetratoDeRenovacao" ADD COLUMN "unidade" INTEGER;

-- AlterTable
ALTER TABLE "ConferenciaDeData" ADD COLUMN "unidade" INTEGER;
