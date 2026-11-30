-- Três pedidos de resposta na pesquisa de satisfação (pedido do Régis, task
-- "Melhoria conversão do NPS", 30/11/2026): a pesquisa, o 1º lembrete e o
-- último, e 2 h até resolver depois dele.
--
-- 1. A coluna que separa as duas voltas de LEMBRADA. Nenhuma view do contrato
--    de métricas a lê: nada muda para quem consome metricas_v1.
-- 2. A pesquisa já lembrada pela versão anterior recebeu o lembrete que promete
--    encerrar em 1 h: para ela, aquele foi o último, e ela termina como antes.
-- 3. A config de produção, só no que está EXATAMENTE no padrão anterior (a regra
--    de "mudou um @default, migre as linhas"): o 1º lembrete deixa de prometer
--    o encerramento, e o prazo depois do último passa de 1 h para 2 h. O que
--    alguém escolheu de propósito não é tocado.

-- AlterTable
ALTER TABLE "PesquisaNps" ADD COLUMN "ultimoLembreteEm" TIMESTAMP(3);

UPDATE "PesquisaNps"
SET "ultimoLembreteEm" = "lembreteEm"
WHERE "status" = 'LEMBRADA';

UPDATE "Integration"
SET "config" = jsonb_set("config", '{textos,lembrete}', to_jsonb('Olá! 👋 Consegue responder nossa pesquisa do último atendimento? É só mandar um número de 1 a 5. Sua opinião nos ajuda a melhorar sempre. 💙'::text))
WHERE "provider" = 'NPS'
  AND "config" #>> '{textos,lembrete}' = 'Olá! 👋 Consegue responder nossa pesquisa do último atendimento? Sua opinião nos ajuda a melhorar sempre. 💙

Este atendimento será encerrado automaticamente após 1 hora.
Se precisar falar conosco novamente, basta enviar uma nova mensagem.';

UPDATE "Integration"
SET "config" = jsonb_set("config", '{horasAteEncerrar}', '2'::jsonb)
WHERE "provider" = 'NPS'
  AND "config" -> 'horasAteEncerrar' = '1'::jsonb;
