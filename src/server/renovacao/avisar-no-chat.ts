import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { dentroDoHorario } from "@/server/cobranca/regras";
import type { ClickUpClient } from "@/server/integrations/clickup/client";
import { camposDaTarefa } from "@/server/integrations/clickup/campos-da-tarefa";
import { abrirClickUp } from "@/server/integrations/clickup/sistema";
import type { ClickUpTarefa } from "@/server/integrations/clickup/tipos";
import { enviarAoGoogleChat } from "@/server/integrations/google-chat/client";

import {
  chaveDoAvisoNoChat,
  dentroDaJanela,
  etapaDoStatus,
  montarAvisoNoChat,
  type EtapaDoAviso,
  type ItemDoAviso,
} from "./chat";
import { LISTA_BASE_DE_CLIENTES, PAGINAS_MAXIMAS, tarefaDoFluxo } from "./clickup";
import { configDaRenovacao, hostDoConexaDaSeahub, lerWebhookDoChat } from "./config";
import { PROVIDER_RENOVACAO, STATUS_NOTIFICACAO, STATUS_RENOVACAO } from "./regras";
import { gravarResumoDoDia } from "./rodadas";

/**
 * A rodada do aviso no Google Chat do financeiro. As regras estão em `chat.ts`.
 *
 * - **desligado**: lê a configuração e para.
 * - **sombra**: lê o ClickUp, decide e REGISTRA o que mandaria
 *   (`gchat-sombra:…`), sem falar com o Google.
 * - **ligado**: reserva cada entrada (`gchat:…`) ANTES de mandar, manda UM resumo
 *   com tudo o que é novo e fecha as reservas com o desfecho.
 *
 * ⚠ **Recusa libera; incerto segura.** O Google recusou (4xx) ou pediu para
 * esperar (429): nada saiu, as reservas são desfeitas e a próxima rodada tenta.
 * Sem resposta, prazo ou 5xx: pode ter saído, a reserva vira `incerto` e não se
 * repete — um resumo em dobro no espaço é pior que um a menos, e o desfecho fica
 * escrito no resumo do dia.
 *
 * ⚠ Processo que cai entre reservar e mandar deixa a reserva `reservado`: aquelas
 * entradas não são avisadas de novo. Mesma escolha do WhatsApp ao cliente ONE.
 *
 * De 30 em 30 minutos, em horário comercial, depois da rodada que move para
 * `notificação` — as que ela acabou de mover entram no mesmo ciclo do vigia.
 */

export const CONFERIR_A_CADA_MS = 30 * 60_000;
export const CHAVE_DO_RESUMO = "avisos-chat";

let ultimaConferencia = 0;
let rodando = false;

type Cliente = Pick<ClickUpClient, "listarTarefasDaLista" | "tempoNoStatus">;

export type RodadaDoAvisoNoChat = {
  acao:
    | "cedo"
    | "em andamento"
    | "fora do horário"
    | "desligado"
    | "sem endereço"
    | "sem clickup"
    | "conferido";
  modo?: "sombra" | "ligado";
  motivo?: string;
  noStatus?: number;
  /** Ligado: as entradas que foram no resumo. */
  avisadas?: string[];
  /** Sombra: as que iriam. */
  planejadas?: string[];
  /** O Google recusou ou não respondeu: o motivo, sem o endereço. */
  falha?: string;
  incertas?: number;
};

async function tarefasDosDoisStatus(cliente: Cliente) {
  const tarefas: ClickUpTarefa[] = [];
  for (let pagina = 0; pagina < PAGINAS_MAXIMAS; pagina++) {
    const { tasks } = await cliente.listarTarefasDaLista(LISTA_BASE_DE_CLIENTES, {
      statuses: [STATUS_RENOVACAO, STATUS_NOTIFICACAO],
      page: pagina,
    });
    tarefas.push(...tasks);
    if (tasks.length < 100) break;
  }
  return tarefas;
}

/** Desde quando cada tarefa está no status — em lotes de 100, o teto da API. */
async function entradas(cliente: Cliente, ids: string[]) {
  const desde: Awaited<ReturnType<Cliente["tempoNoStatus"]>> = {};
  for (let i = 0; i < ids.length; i += 100) {
    Object.assign(desde, await cliente.tempoNoStatus(ids.slice(i, i + 100)));
  }
  return desde;
}

type Candidato = { chave: string; etapa: EtapaDoAviso; item: ItemDoAviso; rotulo: string };

export async function avisarNoChat(
  opcoes: { forcar?: boolean } = {},
  agora = new Date(),
): Promise<RodadaDoAvisoNoChat> {
  if (rodando) return { acao: "em andamento" };

  const config = await configDaRenovacao();
  if (config.avisoNoChat === "desligado") return { acao: "desligado" };
  const modo = config.avisoNoChat;

  if (!opcoes.forcar && agora.getTime() - ultimaConferencia < CONFERIR_A_CADA_MS) {
    return { acao: "cedo" };
  }
  if (!opcoes.forcar && !dentroDoHorario(agora)) return { acao: "fora do horário" };
  rodando = true;
  ultimaConferencia = agora.getTime();

  try {
    const endereco = modo === "ligado" ? await lerWebhookDoChat() : null;
    if (modo === "ligado" && !endereco) {
      const rodada: RodadaDoAvisoNoChat = {
        acao: "sem endereço",
        modo,
        motivo: "o aviso está ligado, mas o endereço do webhook do Google Chat não está cadastrado",
      };
      await registrar(agora, rodada);
      return rodada;
    }

    const clickup = await abrirClickUp("aviso de renovação no Google Chat");
    if ("erro" in clickup) return { acao: "sem clickup", motivo: clickup.erro };
    const cliente = clickup.cliente as Cliente;

    const lista = await tarefasDosDoisStatus(cliente);
    const desde = lista.length ? await entradas(cliente, lista.map((t) => t.id)) : {};
    const host = await hostDoConexaDaSeahub();

    const candidatos: Candidato[] = [];
    for (const tarefa of lista) {
      const etapa = etapaDoStatus(tarefa.status?.status);
      if (!etapa) continue;
      const entrada = desde[tarefa.id];
      // O tempo lido tem de ser do status DE AGORA: se diz outro, a tarefa mudou
      // entre as duas leituras e fica para a próxima rodada.
      if (!entrada || entrada.desde == null || etapaDoStatus(entrada.status) !== etapa) continue;
      if (!dentroDaJanela(entrada.desde, agora.getTime())) continue;

      const t = tarefaDoFluxo(tarefa, undefined, host);
      const produto = camposDaTarefa(tarefa)["TIPO DE PRODUTO"];
      candidatos.push({
        chave: chaveDoAvisoNoChat(modo, etapa, tarefa.id, entrada.desde),
        etapa,
        rotulo: `${etapa === "renovacao" ? "renovação" : "notificação"}: ${t.nome}`,
        item: {
          nome: t.nome,
          url: t.url ?? null,
          dataDeReajuste: t.dataDeReajuste ?? null,
          valor: t.valor ?? null,
          produto: typeof produto === "string" ? produto.trim() : null,
          outraEmpresa: !!t.deOutraConta,
        },
      });
    }

    const jaVistas = new Set(
      candidatos.length
        ? (
            await db.webhookEvent.findMany({
              where: {
                provider: PROVIDER_RENOVACAO,
                externalId: { in: candidatos.map((c) => c.chave) },
              },
              select: { externalId: true },
            })
          ).map((e) => e.externalId)
        : [],
    );
    const novos = candidatos.filter((c) => !jaVistas.has(c.chave));

    const rodada: RodadaDoAvisoNoChat =
      modo === "sombra"
        ? await ensaiar(novos, lista.length)
        : await mandar(novos, lista.length, endereco as string, config.chatMencionarTodos);
    await registrar(agora, rodada);
    return rodada;
  } catch (erro) {
    logger.error({ erro }, "aviso de renovação no Google Chat falhou");
    await registrar(agora, { acao: "conferido", modo, falha: (erro as Error).message });
    throw erro;
  } finally {
    rodando = false;
  }
}

/** Sombra: grava o que iria, para não planejar a mesma entrada a cada rodada. */
async function ensaiar(novos: Candidato[], noStatus: number): Promise<RodadaDoAvisoNoChat> {
  if (novos.length) {
    await db.webhookEvent.createMany({
      data: novos.map((c) => ({
        provider: PROVIDER_RENOVACAO,
        externalId: c.chave,
        eventType: "aviso-chat",
        payload: {},
        resultado: "planejado",
        detalhe: c.rotulo.slice(0, 300),
        processedAt: new Date(),
      })),
      skipDuplicates: true,
    });
  }
  return { acao: "conferido", modo: "sombra", noStatus, planejadas: novos.map((c) => c.rotulo) };
}

async function mandar(
  novos: Candidato[],
  noStatus: number,
  endereco: string,
  mencionarTodos: boolean,
): Promise<RodadaDoAvisoNoChat> {
  if (!novos.length) return { acao: "conferido", modo: "ligado", noStatus, avisadas: [] };

  // Reserva ANTES de mandar. O que outra rodada já reservou (corrida entre dois
  // processos) não volta em `criadas` e fica fora deste resumo.
  const criadas = await db.webhookEvent.createManyAndReturn({
    data: novos.map((c) => ({
      provider: PROVIDER_RENOVACAO,
      externalId: c.chave,
      eventType: "aviso-chat",
      payload: {},
      resultado: "reservado",
      detalhe: c.rotulo.slice(0, 300),
    })),
    skipDuplicates: true,
    select: { id: true, externalId: true },
  });
  const reservadas = new Set(criadas.map((c) => c.externalId));
  const desta = novos.filter((c) => reservadas.has(c.chave));
  if (!desta.length) return { acao: "conferido", modo: "ligado", noStatus, avisadas: [] };
  const ids = criadas.map((c) => c.id);

  const texto = montarAvisoNoChat({
    renovacao: desta.filter((c) => c.etapa === "renovacao").map((c) => c.item),
    notificacao: desta.filter((c) => c.etapa === "notificacao").map((c) => c.item),
    mencionarTodos,
  });
  const envio = await enviarAoGoogleChat(endereco, texto);

  if (envio.ok) {
    await db.webhookEvent.updateMany({
      where: { id: { in: ids } },
      data: { resultado: "enviado", processedAt: new Date() },
    });
    return { acao: "conferido", modo: "ligado", noStatus, avisadas: desta.map((c) => c.rotulo) };
  }

  if (envio.tipo === "incerto") {
    await db.webhookEvent.updateMany({
      where: { id: { in: ids } },
      data: { resultado: "incerto", processedAt: new Date() },
    });
    return {
      acao: "conferido",
      modo: "ligado",
      noStatus,
      avisadas: [],
      incertas: desta.length,
      falha: `${envio.detalhe} — o resumo PODE ter saído e não será repetido`,
    };
  }

  // Nada saiu: a reserva é desfeita e a próxima rodada tenta de novo.
  await db.webhookEvent.deleteMany({ where: { id: { in: ids } } });
  return { acao: "conferido", modo: "ligado", noStatus, avisadas: [], falha: envio.detalhe };
}

/** O resumo do dia SOMA as rodadas (ver `resumo-do-dia.ts`). Nunca lança. */
async function registrar(agora: Date, rodada: RodadaDoAvisoNoChat) {
  await gravarResumoDoDia({
    chave: CHAVE_DO_RESUMO,
    eventType: "avisos-chat-rodada",
    agora,
    rodada,
    campos: { listas: ["avisadas", "planejadas"], contadores: ["incertas"] },
    resultado: (somado) =>
      rodada.falha
        ? "falhou"
        : rodada.acao === "sem endereço"
          ? "sem endereço"
          : Array.isArray(somado.avisadas) && somado.avisadas.length
            ? "avisado"
            : Array.isArray(somado.planejadas) && somado.planejadas.length
              ? "planejado"
              : "nada a avisar",
  });
}
