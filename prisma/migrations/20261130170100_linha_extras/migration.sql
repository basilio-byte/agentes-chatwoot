-- Cria a linha de Integration da pre-verificacao dos extras, DESLIGADA.
--
-- Em migration separada da que cria o valor 'EXTRAS', pelo mesmo motivo das
-- linhas de NPS, janela, cobranca, renovacao e follow-up: o Postgres nao deixa
-- usar um valor de enum na mesma transacao em que ele foi criado.
--
-- Nasce desligada e, ligada, comeca em modo sombra: so registra o que faria,
-- sem mexer em tarefa nenhuma do ClickUp.
INSERT INTO "Integration" ("id", "provider", "label", "config", "enabled", "status", "createdAt", "updatedAt")
SELECT gen_random_uuid(), 'EXTRAS', 'Pré-verificação de extras', '{}'::jsonb, false, 'NOT_CONFIGURED', NOW(), NOW()
WHERE NOT EXISTS (
  SELECT 1 FROM "Integration" WHERE "provider" = 'EXTRAS'
);
