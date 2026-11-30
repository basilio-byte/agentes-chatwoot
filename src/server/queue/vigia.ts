import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { CaminhoDoRepasse, ConversationStatus } from "@/generated/prisma/enums";
import { clienteDoAgente } from "@/server/integrations/chatwoot/credenciais";
import { resolverAtendente } from "@/server/integrations/chatwoot/atendentes";
import { opcoesDeAusencia } from "@/server/integrations/chatwoot/ausencias-config";
import { entregarAoHumano } from "@/server/integrations/chatwoot/resolucao";
import { executarPrazosVencidos } from "@/server/prazos/executar";
import { executarPesquisasVencidas } from "@/server/nps/executar";
import { conferirSaldoEAvisar } from "@/server/alerta-de-saldo/alerta";
import { encerrarOrfas } from "@/server/execucoes/orfas";
import { conferirJanelas } from "@/server/janela/conferir";
import { conferirCobrancas } from "@/server/cobranca/conferir";
import { conferirPresentes } from "@/server/aniversario/conferir";
import { conferirNotasFiscais } from "@/server/notas-fiscais/conferir";
import { emitirNotasFiscais } from "@/server/notas-fiscais/emissao/emitir";
import { conferirAutoVendas } from "@/server/auto-venda/conferir";
import { conferirFollowupsDeReserva } from "@/server/followup-reserva/conferir";
import { conferirPedidosDeExtra } from "@/server/extras/conferir";
import { limparContatosResolvidos } from "@/server/limpeza-do-contato/conferir";
import { conferirLeadsNoCrm } from "@/server/lead-no-crm/conferir";
import { tirarRetratoDaLeva } from "@/server/renovacao/retrato";
import { propagarReajustes } from "@/server/renovacao/propagar";
import { avancarTarefasDoLote } from "@/server/renovacao/avancar";
import { moverParaNotificacao } from "@/server/renovacao/notificar";
import { avisarPorWhatsapp } from "@/server/renovacao/avisar";
import { avisarNoChat } from "@/server/renovacao/avisar-no-chat";
import { fecharCiclosPagos } from "@/server/renovacao/fechar";
import { acompanharContratos } from "@/server/acompanhamento/conferir";
import { conferirValidacaoDeContratos } from "@/server/validacao-de-contratos/conferir";
import { pedirAquecimentoDoPainel } from "@/server/painel/aquecer";
import { vereditoDaEscalada } from "./escalada";
import { esperouDemais, minutosDeEspera } from "./espera";

/**
 * Vigia das conversas paradas.
 *
 * Existe porque nem toda falha grita. O laço do agente tem rede de segurança
 * para o que ele consegue ver — exceção, resposta vazia, laço de transferência.
 * Mas modelo pendurado, worker morto no meio do turno ou job perdido não
 * produzem erro nenhum: só silêncio, e o cliente esperando sem saber.
 *
 * Roda de minuto em minuto no worker e entrega a uma pessoa toda conversa em
 * que o cliente esperou além do tempo configurado. No mesmo relógio, executa os
 * prazos que os agentes registraram (`prazos/executar.ts`), as etapas vencidas
 * da pesquisa de satisfação (`nps/executar.ts`), encerra as execuções que um
 * reinício deixou marcadas como rodando (`execucoes/orfas.ts`), confere o saldo
 * da OpenRouter para o alerta por WhatsApp (`alerta-de-saldo/alerta.ts`), a
 * janela de 24 h do WhatsApp (`janela/conferir.ts`), as etiquetas de cobrança
 * do ClickUp (`cobranca/conferir.ts`), os pedidos de presente de aniversário
 * (`aniversario/conferir.ts`) e o ganho da venda autônoma paga
 * (`auto-venda/conferir.ts`).
 */
const INTERVALO_MS = 60_000;

export async function vigiarEsperas(agora = Date.now()): Promise<number> {
  const paradas = await db.conversation.findMany({
    where: {
      status: ConversationStatus.BOT,
      aguardandoDesde: { not: null },
    },
    select: {
      id: true,
      chatwootConversationId: true,
      aguardandoDesde: true,
      status: true,
      portaAgentId: true,
      ultimaFalha: true,
      agent: { select: { name: true, fallbackMinutos: true, fallbackAtendente: true } },
    },
  });

  let escaladas = 0;

  for (const conversa of paradas) {
    const minutos = minutosDeEspera(conversa.agent?.fallbackMinutos);
    if (!esperouDemais(conversa, minutos, agora)) continue;

    try {
      if (await escalar(conversa, minutos)) escaladas++;
    } catch (erro) {
      // Uma conversa que não deu para escalar não pode impedir as outras.
      logger.error(
        { conversa: conversa.chatwootConversationId, erro },
        "vigia não conseguiu escalar",
      );
    }
  }

  return escaladas;
}

type Parada = {
  id: string;
  chatwootConversationId: number;
  portaAgentId: string | null;
  ultimaFalha: string | null;
  agent: { name: string; fallbackAtendente: string | null } | null;
};

/** `true` se escalou; `false` se a conversa ao vivo mostrou que não cabia. */
async function escalar(conversa: Parada, minutos: number): Promise<boolean> {
  // Sem a porta não há credencial para falar com o Chatwoot. Marca como humana
  // mesmo assim: o cliente ao menos deixa de esperar por um bot que não vem.
  const cliente = conversa.portaAgentId
    ? await clienteDoAgente(conversa.portaAgentId)
    : null;

  const conversaId = conversa.chatwootConversationId;

  if (cliente) {
    // ⚠ Confere o Chatwoot AO VIVO antes de falar. O banco pode estar atrasado
    // — o webhook de conta que registra "uma pessoa assumiu" pode não ter
    // chegado —, e escalar por cima de quem já está atendendo mandaria
    // "desculpe a demora" e tiraria a conversa dessa pessoa. Se a leitura
    // falhar, a exceção sobe e o vigia tenta de novo no minuto seguinte: na
    // dúvida, não fala.
    const veredito = vereditoDaEscalada(await cliente.obterConversa(conversaId));
    if (!veredito.escalar) {
      if (!veredito.resolvida && veredito.donoHumano) {
        await entregarAoHumano(
          conversaId,
          `vigia: ${veredito.motivo} — não escalou por cima`,
          CaminhoDoRepasse.PESSOA_ASSUMIU,
        );
      } else {
        // Resolvida ou adiada: ninguém espera o bot numa conversa em que ele não
        // pode agir. O corte de resolução segue com o webhook e o worker.
        await db.conversation.updateMany({
          where: { chatwootConversationId: conversaId },
          data: { aguardandoDesde: null },
        });
      }
      logger.info(
        { conversa: conversaId, motivo: veredito.motivo },
        "vigia não escalou: a conversa já tinha mudado no Chatwoot",
      );
      return false;
    }

    const nota = [
      `⚠️ O cliente está esperando há mais de ${minutos} minuto(s) e o agente` +
        ` "${conversa.agent?.name ?? "?"}" não respondeu.`,
      conversa.ultimaFalha
        ? `Última falha registrada: ${conversa.ultimaFalha}`
        : "Nenhum erro foi registrado — provável travamento do modelo ou do processamento.",
      "Alguém precisa assumir daqui.",
    ].join("\n");

    await cliente.enviarMensagem(conversaId, nota, { privado: true });

    // Antes de atribuir: preencher assignee_id faz a regra global calar o bot,
    // e a mensagem ao cliente seria descartada.
    await cliente.enviarMensagem(
      conversaId,
      "Desculpe a demora! Já estou chamando alguém da equipe para continuar seu atendimento 😊",
    );

    await cliente.alternarStatus(conversaId, "open");

    const alvo = conversa.agent?.fallbackAtendente;
    if (alvo) {
      const achado = resolverAtendente(
        alvo,
        await cliente.listarAtendentes(),
        await opcoesDeAusencia(),
      );
      if (achado.tipo === "achado") {
        await cliente.atribuir(conversaId, { assigneeId: achado.atendente.id });
      } else {
        logger.warn(
          { conversa: conversaId, alvo },
          "atendente de fallback não existe no Chatwoot — conversa fica na fila",
        );
      }
    }
  }

  await entregarAoHumano(
    conversaId,
    `vigia: cliente esperou mais de ${minutos} min sem resposta`,
    CaminhoDoRepasse.VIGIA_DE_ESPERA,
  );

  logger.warn(
    { conversa: conversaId, minutos },
    "conversa escalada por espera do cliente",
  );
  return true;
}

export function iniciarVigia(): NodeJS.Timeout {
  const rodar = async () => {
    // Primeiro porque é instantâneo e não espera resposta: só PEDE ao painel, de
    // dentro do container, que deixe quentes as leituras externas das telas
    // (macros do Chatwoot, modelos da OpenAI, categorias do Conexa). A cada 4 min,
    // das 6h às 22h; logo depois do deploy, repete em segundos até o painel subir.
    try {
      pedirAquecimentoDoPainel();
    } catch (erro) {
      logger.error({ erro }, "pedido de aquecimento do painel falhou");
    }

    // As tarefas são independentes de propósito: falha nos prazos não pode calar
    // a escalada que já existia, nem a pesquisa de satisfação, nem o contrário.
    try {
      const n = await vigiarEsperas();
      if (n > 0) logger.warn({ escaladas: n }, "vigia escalou conversas paradas");
    } catch (erro) {
      logger.error({ erro }, "vigia falhou");
    }

    try {
      const rodada = await executarPrazosVencidos();
      if (rodada.vistos > 0) logger.info(rodada, "prazos da conversa conferidos");
    } catch (erro) {
      logger.error({ erro }, "prazos da conversa falharam");
    }

    try {
      const rodada = await executarPesquisasVencidas();
      if (rodada.vistas > 0) logger.info(rodada, "pesquisas de satisfação conferidas");
    } catch (erro) {
      logger.error({ erro }, "pesquisas de satisfação falharam");
    }

    try {
      const rodada = await encerrarOrfas();
      if (rodada.execucoes || rodada.agendamentos) {
        logger.warn(rodada, "execuções órfãs encerradas");
      }
    } catch (erro) {
      logger.error({ erro }, "encerramento de execuções órfãs falhou");
    }

    // Por último: é a única tarefa que fala com a OpenRouter e pode demorar, e
    // ela mesma segura o ritmo (confere a cada 10 min, não a cada minuto).
    try {
      await conferirSaldoEAvisar();
    } catch (erro) {
      logger.error({ erro }, "alerta de saldo falhou");
    }

    // Depois de tudo: é a que mais lê o Chatwoot, e segura o próprio ritmo
    // (confere a cada 5 min, e não se sobrepõe a si mesma).
    try {
      const rodada = await conferirJanelas();
      if (rodada.avisadas || rodada.fechadas || rodada.falhas) {
        logger.info(rodada, "janela do WhatsApp conferida");
      }
    } catch (erro) {
      logger.error({ erro }, "conferência da janela do WhatsApp falhou");
    }

    // Só INICIA a rodada, sem esperar: com 30 s entre envios ela leva minutos,
    // e prender o vigia atrasaria a escalada. Confere a cada 30 min, em horário
    // comercial, e não se sobrepõe a si mesma.
    try {
      const rodada = await conferirCobrancas();
      if (rodada.acao === "iniciada") logger.info("aviso de cobrança: conferência iniciada");
    } catch (erro) {
      logger.error({ erro }, "aviso de cobrança falhou ao iniciar");
    }

    // Notas fiscais em modo sombra: lê o Conexa a cada 30 min e grava só no
    // nosso banco. Só INICIA a rodada — com o Conexa lento ela leva minutos.
    try {
      const rodada = await conferirNotasFiscais();
      if (rodada.acao === "iniciada") logger.info("notas fiscais: conferência iniciada");
    } catch (erro) {
      logger.error({ erro }, "notas fiscais falharam ao iniciar");
    }

    // Emissão das notas na Spedy: DESLIGADA por padrão (chave própria na tela,
    // além do liga/desliga da integração). Confere a cada 5 min e não se
    // sobrepõe; nota que já saiu continua sendo acompanhada mesmo desligada.
    try {
      const rodada = await emitirNotasFiscais();
      if (rodada.enviadas || rodada.falhas || rodada.incertas || rodada.semChave?.length || rodada.erro) {
        logger.info(rodada, "notas fiscais: emissão");
      }
    } catch (erro) {
      logger.error({ erro }, "notas fiscais: a emissão falhou");
    }

    // Só consulta o Conexa enquanto houver pedido de presente esperando, e no
    // máximo a cada 5 min; sem pedido, é uma consulta ao banco.
    try {
      const rodada = await conferirPresentes();
      if (rodada.reservados || rodada.entregues || rodada.falhas) {
        logger.info(rodada, "presentes de aniversário conferidos");
      }
    } catch (erro) {
      logger.error({ erro }, "presentes de aniversário falharam");
    }

    // Venda autônoma paga vira "ganho" no CRM Comercial. Confere de hora em hora,
    // em horário comercial; só abre o Conexa com reserva esperando pagamento.
    try {
      await conferirAutoVendas();
    } catch (erro) {
      logger.error({ erro }, "auto venda: a conferência falhou ao iniciar");
    }

    // Follow-up da reserva que um agente criou e não foi paga: de 5 em 5 min, e
    // só abre o Conexa e o Chatwoot para a reserva cuja hora chegou. Só INICIA a
    // rodada — desligada (o padrão), é uma consulta ao banco.
    try {
      await conferirFollowupsDeReserva();
    } catch (erro) {
      logger.error({ erro }, "follow-up de reserva: a conferência falhou ao iniciar");
    }

    // Pré-verificação dos pedidos de extra do financeiro: de 15 em 15 min, das
    // 7h às 20h. Só INICIA a rodada (ela espaça as idas ao Conexa); desligada
    // (o padrão), é uma consulta ao banco. Em sombra não escreve no ClickUp.
    try {
      await conferirPedidosDeExtra();
    } catch (erro) {
      logger.error({ erro }, "extras: a conferência falhou ao iniciar");
    }

    // Limpeza dos campos do contato 15 min depois da resolução: de 2 em 2 min, e
    // sem pendente é uma consulta ao banco.
    try {
      const rodada = await limparContatosResolvidos();
      if (rodada.limpas || rodada.falhas || rodada.expiradas) {
        logger.info(rodada, "limpeza do contato conferida");
      }
    } catch (erro) {
      logger.error({ erro }, "limpeza do contato falhou");
    }

    // Lead comercial que chegou a uma pessoa da equipe sem task no CRM: de 3 em 3
    // min, e só INICIA a rodada (cada registro é uma execução de ~40 s do agente
    // de CRM). Desligado, o padrão, é uma consulta ao banco.
    try {
      await conferirLeadsNoCrm();
    } catch (erro) {
      logger.error({ erro }, "lead no CRM: a conferência falhou ao iniciar");
    }

    // Retrato da leva de renovação: uma vez por dia, guarda o valor de cada
    // contrato ENQUANTO o lote de reajuste daquela leva não acontece. É a
    // única fonte do "Valor Anterior" — o Conexa sobrescreve o valor no lote.
    try {
      const rodada = await tirarRetratoDaLeva();
      if (rodada.acao === "conferido") logger.info(rodada, "renovação: retrato da leva");
    } catch (erro) {
      logger.error({ erro }, "renovação: o retrato da leva falhou");
    }

    // Propagação do reajuste para o ClickUp: de meia em meia hora, em horário
    // comercial, e só abre o ClickUp quando o lote passou em algum contrato da
    // leva. Num `try` próprio — é a última tarefa, e falhar aqui não pode calar
    // o resto do vigia.
    try {
      const rodada = await propagarReajustes();
      if (rodada.acao === "propagado") logger.info(rodada, "renovação: reajuste propagado");
    } catch (erro) {
      logger.error({ erro }, "renovação: a propagação do reajuste falhou");
    }

    // A tarefa cujo reajuste já estava lançado e que só agora chegou a
    // `notificação renovação` vai para `pg pendente`. Só abre o ClickUp quando
    // uma reserva de propagação nomeou tarefa que ficou para trás.
    try {
      const rodada = await avancarTarefasDoLote();
      if (rodada.acao === "conferido" && rodada.avancadas?.length) {
        logger.info(rodada, "renovação: status avançado");
      }
    } catch (erro) {
      logger.error({ erro }, "renovação: o avanço de status falhou");
    }

    // Fase 2b: de `renovação` para `notificação renovação` depois de dois dias.
    // ⚠ Nasce DESLIGADA — a troca dispara o e-mail de aviso AO CLIENTE pela
    // automação do ClickUp. Desligada, a rodada é a leitura de uma configuração.
    try {
      const rodada = await moverParaNotificacao();
      if (rodada.acao === "conferido" && rodada.movidas?.length) {
        logger.info(rodada, "renovação: tarefas movidas para notificação");
      }
    } catch (erro) {
      logger.error({ erro }, "renovação: a notificação falhou");
    }

    // O resumo no Google Chat do financeiro: quem entrou em `renovação` e em
    // `notificação renovação`. DEPOIS da rodada acima, para as que ela acabou de
    // mover irem no mesmo ciclo. ⚠ Nasce DESLIGADO; não fala com cliente.
    try {
      const rodada = await avisarNoChat();
      if (rodada.acao === "conferido" && (rodada.avisadas?.length || rodada.falha)) {
        logger.info(rodada, "renovação: aviso no Google Chat");
      }
    } catch (erro) {
      logger.error({ erro }, "renovação: o aviso no Google Chat falhou");
    }

    // Fase 4: o cliente pagou o valor reajustado, a tarefa vai para `ongoing`.
    // ⚠ Nasce DESLIGADA — `ongoing` faz o ClickUp mandar o e-mail de cliente
    // renovado e chamar o webhook de datas. Só abre o Conexa com tarefa nomeada
    // por uma reserva de propagação e parada em `pg pendente`.
    try {
      const rodada = await fecharCiclosPagos();
      if (rodada.acao === "conferido" && rodada.fechadas?.length) {
        logger.info(rodada, "renovação: ciclos fechados pelo pagamento");
      }
    } catch (erro) {
      logger.error({ erro }, "renovação: o fechamento pelo pagamento falhou");
    }

    // WhatsApp da renovação para o cliente ONE, no lugar do fluxo do n8n. Só
    // INICIA a rodada, sem esperar (30 s entre envios). ⚠ Nasce DESLIGADA, e
    // ligar fala com o CLIENTE; o modo sombra só registra para quem iria.
    try {
      const rodada = await avisarPorWhatsapp();
      if (rodada.acao === "iniciada") logger.info("renovação: conferência do WhatsApp iniciada");
    } catch (erro) {
      logger.error({ erro }, "renovação: o WhatsApp ao cliente falhou ao iniciar");
    }

    // Acompanhamento de contratos: de dez em dez minutos, confere pagamento e
    // assinatura das tasks em Onboarding com etiqueta e fala com o cliente.
    // ⚠ Nasce DESLIGADA — desligada, a rodada é uma consulta ao banco e para.
    try {
      const rodada = await acompanharContratos();
      if (rodada.acao === "conferido" && rodada.enviadas) {
        logger.info(rodada, "acompanhamento de contratos");
      }
    } catch (erro) {
      logger.error({ erro }, "o acompanhamento de contratos falhou");
    }

    // Re-conferência de contratos: de dez em dez minutos, devolve à fila a task
    // que a equipe corrigiu à mão. ⚠ Só aciona o agente quando a task MUDOU
    // desde a última olhada — parada, a rodada custa uma listagem.
    try {
      const rodada = await conferirValidacaoDeContratos();
      if (rodada.acao === "conferido" && rodada.acionadas) {
        logger.info(rodada, "re-conferência de contratos");
      }
    } catch (erro) {
      logger.error({ erro }, "a re-conferência de contratos falhou");
    }
  };

  void rodar();
  const timer = setInterval(rodar, INTERVALO_MS);
  timer.unref?.();
  return timer;
}
