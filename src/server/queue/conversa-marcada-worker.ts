import type { Job } from "bullmq";
import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { executarAgente } from "@/server/agents/runner";
import { ehInterrupcao } from "@/server/agents/cancelamento";
import { ehSemCredito, MOTIVO_SEM_CREDITO } from "@/server/agents/sem-credito";
import { RunSource } from "@/generated/prisma/enums";
import {
  clienteDeLeitura,
  clienteDoAgente,
} from "@/server/integrations/chatwoot/credenciais";
import type { ChatwootClient } from "@/server/integrations/chatwoot/client";
import { humanidadeDoDono } from "@/server/integrations/chatwoot/regras";
import { montarTranscricao, quemAtendeu } from "@/server/conversa-encerrada/ciclo";
import {
  lerAtendimento,
  registrarDesfecho,
} from "@/server/conversa-encerrada/leitura";
import { abrirClickUp } from "@/server/integrations/clickup/sistema";
import { recortarAtendimentoAtual } from "@/server/conversa-marcada/recorte";
import { tasksQueAindaBarram } from "@/server/conversa-marcada/vigentes";
import {
  DIAS_DE_REGISTRO,
  mensagemDaConversaMarcada,
  notaJaRegistrada,
  notaSemDono,
  tasksRegistradas,
} from "@/server/conversa-marcada/mensagem";
import { getRedis } from "./conexao";
import { agendarConversaMarcada, type JobConversaMarcada } from "./conversa-marcada";

/**
 * Uma marcação por vez em cada conversa e agente.
 *
 * ⚠ A trava de task em dobro (passo 3) lê as tasks que o agente JÁ criou, e
 * a fila roda dois jobs ao mesmo tempo. Na conversa 15246 (16/11/2026) a
 * Kelly marcou o checkbox três vezes em 50 s — o sistema desmarca na hora, e
 * parece que não salvou —, as duas primeiras rodaram juntas e saíram duas
 * tasks no CRM Comercial. A que chega com outra rodando espera ela terminar
 * e só então confere: aí a task da primeira já está lá.
 */
const TRAVA_TTL_S = 20 * 60;
const ESPERA_SE_OCUPADA_MS = 45_000;
/** 30 × 45 s passa do TTL: a trava de um turno que caiu no meio já expirou. */
const ESPERAS_MAXIMAS = 30;
const PRAZO_DO_REDIS_MS = 1_500;
const chaveDaTrava = (dados: JobConversaMarcada) =>
  `checkbox:rodando:${dados.agentId}:${dados.chatwootConversationId}`;

/**
 * Executa um gatilho de checkbox: alguém da equipe marcou um campo numa conversa
 * do Chatwoot, e o agente trabalha sobre o atendimento atual, em segundo plano —
 * a passagem manual para os CRMs que o n8n fazia (15/09/2026).
 *
 * A ordem é a das decisões do usuário, e cada passo antes do modelo existe para
 * não gastar nem registrar à toa:
 *  1. desmarca o checkbox, lendo e mesclando os atributos da conversa;
 *  2. sem pessoa dona da conversa, não roda — nota pedindo para atribuir;
 *  3. este agente já criou task nesta conversa há pouco, e ela ainda está em
 *     andamento (não ganha, fechada nem apagada): não roda — nota com o link;
 *  4. só então lê o atendimento e chama o agente.
 */
export async function processarConversaMarcada(job: Job<JobConversaMarcada>) {
  const dados = job.data;
  const log = logger.child({
    gatilhoId: dados.gatilhoId,
    conversa: dados.chatwootConversationId,
    atributo: dados.atributo,
  });

  const gatilho = await lerGatilho(dados.gatilhoId);

  // Reconferência: desligado, ou o checkbox saiu da configuração, entre a
  // marcação e a execução. Aí nem o checkbox é tocado — quem desligou pode
  // estar tratando a conversa de outro jeito.
  if (
    !gatilho?.enabled ||
    !gatilho.atributos.includes(dados.atributo) ||
    !gatilho.agent.active ||
    gatilho.agent.archivedAt
  ) {
    await registrarDesfecho(dados, "ignorado", "gatilho ou agente foi desligado antes da execução");
    return;
  }

  // Token de usuário, para ler E para desmarcar: o do bot não lê, e caixa sem o
  // nosso robô não teria com que escrever o atributo.
  const leitura = await clienteDeLeitura();
  if (!leitura) {
    // Configuração, não instabilidade: tentar de novo não resolve.
    await registrarDesfecho(
      dados,
      "falhou",
      "sem token de leitura do Chatwoot — configure em Integrações → Chatwoot",
    );
    return;
  }

  const avisos: string[] = [];

  // 1. Desmarca na hora. Falhar aqui não impede o registro: o pior caso é o
  // checkbox continuar marcado, e isso fica escrito no detalhe da entrega.
  // A marcação que esperou outra terminar já desmarcou: escrever os atributos
  // de novo faria o Chatwoot rodar outra vez as automações da conversa.
  if (!dados.jaDesmarcado) {
    try {
      await leitura.cliente.definirAtributosDaConversa(dados.chatwootConversationId, {
        [dados.atributo]: null,
      });
    } catch (erro) {
      const mensagem = erro instanceof Error ? erro.message : String(erro);
      log.warn({ erro: mensagem }, "não consegui desmarcar o checkbox");
      avisos.push(`checkbox não desmarcado: ${mensagem}`);
    }
  }

  // Outra marcação desta conversa rodando: espera ela terminar.
  const trava = await pegarTrava(dados);
  if (trava === "ocupada" && (dados.esperas ?? 0) < ESPERAS_MAXIMAS) {
    await agendarConversaMarcada(
      { ...dados, esperas: (dados.esperas ?? 0) + 1, jaDesmarcado: true },
      ESPERA_SE_OCUPADA_MS,
    );
    await anotarEspera(dados.webhookEventId);
    log.info({ esperas: (dados.esperas ?? 0) + 1 }, "checkbox: outra marcação desta conversa rodando, esperando");
    return;
  }

  try {
    await registrarOuExecutar(dados, gatilho, leitura, avisos, log);
  } finally {
    if (trava === "nossa") await soltarTrava(dados);
  }
}

async function lerGatilho(id: string) {
  return db.gatilhoDeConversa.findUnique({
    where: { id },
    include: { agent: { select: { name: true, active: true, archivedAt: true } } },
  });
}

/** Passos 2 a 4, já com a conversa só para esta marcação. */
async function registrarOuExecutar(
  dados: JobConversaMarcada,
  gatilho: NonNullable<Awaited<ReturnType<typeof lerGatilho>>>,
  leitura: NonNullable<Awaited<ReturnType<typeof clienteDeLeitura>>>,
  avisos: string[],
  log: Pick<typeof logger, "error" | "warn" | "info">,
) {
  let estado: Awaited<ReturnType<ChatwootClient["obterConversa"]>>;
  try {
    estado = await leitura.cliente.obterConversa(dados.chatwootConversationId);
  } catch (erro) {
    // Nada foi registrado ainda: seguro para o BullMQ tentar de novo.
    const mensagem = erro instanceof Error ? erro.message : String(erro);
    await registrarDesfecho(dados, "falhou", `não consegui ler a conversa: ${mensagem}`);
    throw erro;
  }

  const conversa = await db.conversation.findUnique({
    where: { chatwootConversationId: dados.chatwootConversationId },
    select: { id: true, portaAgentId: true },
  });
  // As notas saem pelo robô da caixa, como as do atendimento — e é a mesma
  // porta que o turno recebe, porque os agentes internos não têm bot próprio.
  const portaId = conversa?.portaAgentId ?? null;

  // 2. O dono da conversa é quem entra no registro. Robô dono conta como ninguém.
  const donoEhPessoa =
    estado.assigneeId != null && humanidadeDoDono(estado.assigneeTipo) === true;
  if (!donoEhPessoa) {
    const notada = await deixarNota(
      portaId,
      dados.chatwootConversationId,
      notaSemDono({ atributo: dados.atributo, agente: gatilho.agent.name }),
    );
    await registrarDesfecho(
      dados,
      "ignorado",
      juntar(["conversa sem pessoa responsável", rastroDaNota(notada), ...avisos]),
    );
    return;
  }

  // 3. Registro que este agente já fez nesta conversa. Lido das execuções, sem
  // modelo: é o caso da 10912, em que o CRM tinha criado a task de manhã e o
  // checkbox da tarde tentou outra.
  if (conversa) {
    let registradas = tasksRegistradas(
      await db.toolCall.findMany({
        where: {
          toolName: "clickup_criar_tarefa",
          isError: false,
          createdAt: { gte: new Date(Date.now() - DIAS_DE_REGISTRO * 24 * 60 * 60 * 1000) },
          run: { agentId: gatilho.agentId, conversationId: conversa.id },
        },
        orderBy: { createdAt: "desc" },
        take: 5,
        select: { output: true, createdAt: true },
      }),
    );

    // A task que já foi GANHA (ou fechada, arquivada, apagada) não barra: a cliente que
    // reserva toda semana pela mesma conversa pede outra reserva, não uma duplicata.
    if (registradas.length > 0) {
      const clickup = await abrirClickUp("checkbox");
      if (!("erro" in clickup)) {
        const antes = registradas.length;
        registradas = await tasksQueAindaBarram(registradas, (id) => clickup.cliente.obterTarefa(id));
        if (registradas.length < antes) {
          avisos.push(`${antes - registradas.length} task(s) anterior(es) já ganha(s) ou fechada(s) não barraram`);
        }
      }
    }

    if (registradas.length > 0) {
      const notada = await deixarNota(
        portaId,
        dados.chatwootConversationId,
        notaJaRegistrada({
          atributo: dados.atributo,
          agente: gatilho.agent.name,
          tasks: registradas,
        }),
      );
      await registrarDesfecho(
        dados,
        "ignorado",
        juntar([
          `task já registrada nesta conversa: ${registradas[0].url ?? registradas[0].nome ?? "sem link"}`,
          rastroDaNota(notada),
          ...avisos,
        ]),
      );
      return;
    }
  }

  // 4. O atendimento, e o agente.
  let atendimento: Awaited<ReturnType<typeof lerAtendimento>>;
  try {
    atendimento = await lerAtendimento(
      leitura.cliente,
      dados.chatwootConversationId,
      (mensagens) => recortarAtendimentoAtual(mensagens, dados.marcadoEm),
    );
  } catch (erro) {
    const mensagem = erro instanceof Error ? erro.message : String(erro);
    await registrarDesfecho(dados, "falhou", `não consegui ler a conversa: ${mensagem}`);
    throw erro;
  }

  try {
    const resultado = await executarAgente({
      agentId: gatilho.agentId,
      source: RunSource.CONVERSA_MARCADA,
      conversationId: conversa?.id,
      chatwootConversationId: dados.chatwootConversationId,
      inboxId: dados.inboxId,
      canalAgentId: portaId ?? undefined,
      mensagem: mensagemDaConversaMarcada({
        atributo: dados.atributo,
        conversationId: dados.chatwootConversationId,
        link: `${leitura.config.baseUrl}/app/accounts/${leitura.config.accountId}/conversations/${dados.chatwootConversationId}`,
        marcadoEm: dados.marcadoEm,
        contatoNome: dados.contatoNome,
        telefone: dados.telefone,
        dono: estado.assigneeNome,
        atendentes: quemAtendeu(atendimento.mensagens, gatilho.contasDeAutomacao),
        transcricao: montarTranscricao(
          atendimento.mensagens,
          gatilho.contasDeAutomacao,
          atendimento.completa,
        ),
      }),
    });

    await registrarDesfecho(
      dados,
      "executado",
      juntar([
        `run ${resultado.runId} · ${resultado.toolCalls.length} tool(s) · ${resultado.iteracoes} iteração(ões)`,
        ...avisos,
      ]),
    );
  } catch (erro) {
    // Parada pedida no painel encerra aqui: relançar faria o BullMQ rodar o
    // turno inteiro de novo, tools e tudo.
    if (ehInterrupcao(erro)) {
      await registrarDesfecho(dados, "interrompido", erro.message);
      return;
    }

    // Falta de saldo: repetir não repõe crédito, e o BullMQ rodaria o turno
    // inteiro de novo. Fica escrito na entrega, junto do que já foi feito
    // nesta conversa (desmarcar o checkbox, por exemplo).
    if (ehSemCredito(erro)) {
      await registrarDesfecho(dados, "falhou", juntar([MOTIVO_SEM_CREDITO, ...avisos]));
      return;
    }

    const mensagem = erro instanceof Error ? erro.message : String(erro);
    await registrarDesfecho(dados, "falhou", juntar([mensagem, ...avisos]));

    const runId = (erro as { runId?: string } | undefined)?.runId;
    const jaExecutouTool = runId
      ? (await db.toolCall.count({ where: { runId } })) > 0
      : false;

    if (jaExecutouTool) {
      // A task pode já estar no CRM: de novo seria task em dobro.
      log.error({}, "gatilho de checkbox falhou depois de executar tool — sem nova tentativa");
      return;
    }

    log.error({ erro: mensagem }, "gatilho de checkbox falhou antes de qualquer tool — tentando de novo");
    throw erro;
  }
}

/**
 * `SET NX` com prazo, como a trava do agendamento. Redis que falha ou não
 * responde segue sem trava ("sem"): é o comportamento de antes, e a conferência
 * das tasks já criadas continua valendo. Recusar por soluço do Redis seria
 * marcação que não registra nada.
 */
async function pegarTrava(dados: JobConversaMarcada): Promise<"nossa" | "ocupada" | "sem"> {
  try {
    const gravou = await comPrazo(
      getRedis().set(chaveDaTrava(dados), dados.webhookEventId, "EX", TRAVA_TTL_S, "NX"),
    );
    return gravou === "OK" ? "nossa" : "ocupada";
  } catch {
    return "sem";
  }
}

/** Só apaga a trava que é desta marcação: a de outra, depois de um TTL vencido, fica. */
async function soltarTrava(dados: JobConversaMarcada) {
  try {
    const redis = getRedis();
    if ((await comPrazo(redis.get(chaveDaTrava(dados)))) === dados.webhookEventId) {
      await comPrazo(redis.del(chaveDaTrava(dados)));
    }
  } catch {
    // O TTL resolve.
  }
}

/** A conexão do BullMQ espera para sempre quando o Redis cai: aqui, não. */
function comPrazo<T>(promessa: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const prazo = new Promise<never>((_, rejeitar) => {
    timer = setTimeout(() => rejeitar(new Error("Redis sem resposta")), PRAZO_DO_REDIS_MS);
  });
  return Promise.race([promessa, prazo]).finally(() => clearTimeout(timer));
}

/** A entrega continua "agendado"; o detalhe diz por que ainda não rodou. */
async function anotarEspera(webhookEventId: string) {
  try {
    await db.webhookEvent.update({
      where: { id: webhookEventId },
      data: { detalhe: "esperando a marcação anterior desta conversa terminar" },
    });
  } catch {
    // Só rastro.
  }
}

/**
 * Nota interna pelo robô da caixa. Nunca lança: a nota é aviso, e falhar nela
 * não pode transformar um "não roda" em erro que o BullMQ repetiria.
 */
async function deixarNota(
  portaId: string | null,
  conversa: number,
  texto: string,
): Promise<boolean> {
  if (!portaId) return false;

  try {
    const cliente = await clienteDoAgente(portaId);
    if (!cliente) return false;
    await cliente.enviarMensagem(conversa, texto, { privado: true });
    return true;
  } catch (erro) {
    logger.warn({ portaId, conversa, erro }, "não consegui deixar a nota do checkbox");
    return false;
  }
}

function rastroDaNota(notada: boolean) {
  return notada ? "nota interna deixada" : "sem robô nesta caixa para deixar nota";
}

function juntar(partes: string[]) {
  return partes.filter(Boolean).join(" · ");
}
