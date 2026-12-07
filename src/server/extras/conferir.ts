import { createHash } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { agoraEmSaoPaulo, diaEmSaoPaulo } from "@/lib/tempo";
import { IntegrationProvider } from "@/generated/prisma/enums";
import { camposDaTarefa } from "@/server/integrations/clickup/campos-da-tarefa";
import type { ClickUpClient } from "@/server/integrations/clickup/client";
import { abrirClickUp } from "@/server/integrations/clickup/sistema";
import type { ClickUpTarefa } from "@/server/integrations/clickup/tipos";
import type { ConexaClient } from "@/server/integrations/conexa/client";
import { abrirConexa } from "@/server/integrations/conexa/sistema";
import { lerResumoAnterior, serializarResumo, somarAoDia } from "@/server/renovacao/resumo-do-dia";
import { lerConfigExtras, type ExtrasConfig } from "./config";
import {
  comentarioDaConferencia,
  conferirPedido,
  foraDoEscopo,
  lerPedido,
  type Conferencia,
  type OutroPedido,
  type ReservaDoDia,
  type TarefaDoPedido,
  type TaxaDoDia,
  type Turno,
} from "./regras";

/**
 * A rodada da pré-verificação dos extras, no relógio do vigia (as regras e o
 * porquê de cada uma em `regras.ts`).
 *
 * - **Lê a lista do financeiro inteira dos últimos `diasParaTras` dias** e guarda
 *   UMA linha por tarefa em `PedidoDeExtra`, inclusive o que fica de fora (obra,
 *   DL, evento interno), com o motivo. A primeira rodada levanta o histórico.
 * - **Sem mudança na tarefa, não relê o Conexa.** A assinatura é o que foi lido
 *   do pedido; só o que ainda está em conferência, ou com aviso, e é recente, é
 *   conferido de novo de tempos em tempos — a taxa pode ser lançada depois.
 * - ⚠ **O Conexa limita a 60 idas por minuto, e os agentes usam o mesmo
 *   limite**: cada par cliente + dia custa duas idas, no máximo
 *   `PARES_POR_RODADA` por rodada, com pausa entre elas. O que passar fica para
 *   a rodada seguinte, na ordem em que os pedidos foram feitos.
 * - ⚠ **Leitura que falha não vira conclusão.** Sem as reservas ou as taxas, o
 *   pedido não é conferido: volta na rodada seguinte. Senão uma queda do Conexa
 *   mandaria tudo para conferência.
 * - **Sombra não escreve nada no ClickUp.** Ligado, o pedido que passou ganha a
 *   etiqueta e um comentário com as provas; o que não passou ganha só o
 *   comentário com o que conferir. Uma vez por conclusão (`aplicadoChave`), e só
 *   em tarefa "solicitado" que o analista ainda não marcou como "verificado".
 */

export const CONFERIR_A_CADA_MS = 15 * 60_000;
/** Das 7h às 20h (São Paulo): pedido de madrugada espera a manhã. */
export const HORA_DE_INICIO = 7;
export const HORA_DE_FIM = 20;
export const PARES_POR_RODADA = 12;
const PAUSA_ENTRE_IDAS_MS = 700;
const RECONFERIR_DEPOIS_MS = 3 * 60 * 60_000;
const DIAS_PARA_RECONFERIR = 14;
const PAGINAS_MAXIMAS = 15;
/** `WebhookEvent.provider` do resumo do dia (`rodada:<dia>`). Sem dado pessoal. */
export const PROVIDER_EXTRAS = "EXTRAS";

let ultimaConferencia = 0;
let rodando = false;

export type RodadaDeExtras = {
  acao: "cedo" | "fora do horário" | "em andamento" | "desligada" | "iniciada" | "conferido";
  modo?: ExtrasConfig["modo"];
  lidas?: number;
  conferidas?: number;
  preVerificadas?: number;
  emConferencia?: number;
  foraDoEscopo?: number;
  adiadas?: number;
  aplicadas?: string[];
  falhas?: string[];
  erro?: string;
};

/** Chamada pelo vigia a cada minuto; confere de fato a cada `CONFERIR_A_CADA_MS`. */
export async function conferirPedidosDeExtra(
  agora = new Date(),
  opcoes: { esperar?: boolean; forcar?: boolean; pausa?: number } = {},
): Promise<RodadaDeExtras> {
  if (rodando) return { acao: "em andamento" };
  if (!opcoes.forcar && agora.getTime() - ultimaConferencia < CONFERIR_A_CADA_MS) {
    return { acao: "cedo" };
  }
  const hora = Number(agoraEmSaoPaulo(agora).hora.slice(0, 2));
  if (!opcoes.forcar && (hora < HORA_DE_INICIO || hora >= HORA_DE_FIM)) {
    return { acao: "fora do horário" };
  }

  const integracao = await db.integration.findUnique({
    where: { provider: IntegrationProvider.EXTRAS },
    select: { enabled: true, config: true },
  });
  if (!integracao?.enabled) return { acao: "desligada" };
  const config = lerConfigExtras(integracao.config);

  ultimaConferencia = agora.getTime();
  rodando = true;
  const rodada = rodar(agora, config, opcoes.pausa ?? PAUSA_ENTRE_IDAS_MS)
    .catch((erro: unknown): RodadaDeExtras => {
      logger.error({ erro }, "extras: a rodada falhou");
      return { acao: "conferido", modo: config.modo, erro: mensagem(erro) };
    })
    .then(async (r) => {
      await registrarRodada(agora, r);
      return r;
    })
    .finally(() => {
      rodando = false;
    });

  if (opcoes.esperar) return rodada;
  void rodada.then((r) => {
    if (r.conferidas || r.aplicadas?.length || r.falhas?.length || r.erro) {
      logger.info(r, "extras conferidos");
    }
  });
  return { acao: "iniciada" };
}

/** Só para teste: esquece o relógio entre um caso e outro. */
export function reiniciarRelogioDosExtras() {
  ultimaConferencia = 0;
  rodando = false;
}

/** A tarefa do ClickUp no formato que as regras leem. */
export function tarefaDoPedido(t: ClickUpTarefa): TarefaDoPedido {
  const campos: Record<string, string> = {};
  for (const [nome, valor] of Object.entries(camposDaTarefa(t))) {
    if (typeof valor === "string" || typeof valor === "number") campos[nome] = String(valor);
  }
  const criador = t.creator ?? null;
  return {
    id: t.id,
    nome: t.name ?? "",
    texto: t.text_content ?? "",
    criadaEm: new Date(Number(t.date_created ?? 0)),
    status: t.status?.status ?? null,
    tags: (t.tags ?? []).map((tag) => tag.name),
    url: t.url ?? null,
    criador: {
      id: typeof criador?.id === "number" ? criador.id : null,
      nome: criador?.username ?? null,
    },
    campos,
  };
}

/** O que foi LIDO do pedido. Mudou, confere de novo. */
export function assinaturaDaTarefa(t: TarefaDoPedido): string {
  const campos = Object.keys(t.campos)
    .sort()
    .map((k) => [k, t.campos[k]]);
  return createHash("sha256")
    .update(JSON.stringify([t.nome, t.texto, campos, t.criador.id]))
    .digest("hex")
    .slice(0, 32);
}

/**
 * As regras da tela que mudam a conclusão: a lista de quem faz extra, os
 * feriados e os produtos de taxa. Entram na assinatura de cada pedido, então
 * mudar a configuração reconfere os pedidos já vistos — senão a lista nova só
 * valeria para os pedidos novos, e no modo ligado o pedido antigo ainda em
 * "solicitado" ganharia a etiqueta pela conclusão de antes.
 */
export function versaoDasRegras(config: Pick<ExtrasConfig, "prestadores" | "feriadosLocais" | "produtosDeTaxa">) {
  const ordenado = (xs: (string | number)[]) => [...xs].map(String).sort();
  return createHash("sha256")
    .update(
      JSON.stringify([
        ordenado(config.prestadores.map((p) => p.trim().toLowerCase())),
        ordenado(config.feriadosLocais.map((f) => f.trim().toLowerCase())),
        ordenado(config.produtosDeTaxa),
      ]),
    )
    .digest("hex")
    .slice(0, 12);
}

/** A conclusão que vai para a tarefa: mudou, comenta de novo. */
export function chaveDaConclusao(c: Conferencia): string {
  return createHash("sha256")
    .update(JSON.stringify([c.situacao, c.problemas, c.avisos]))
    .digest("hex")
    .slice(0, 32);
}

const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function rodar(agora: Date, config: ExtrasConfig, pausa: number): Promise<RodadaDeExtras> {
  const clickup = await abrirClickUp("extras");
  if ("erro" in clickup) return { acao: "conferido", modo: config.modo, erro: clickup.erro };
  const conexa = await abrirConexa("extras");
  if ("erro" in conexa) return { acao: "conferido", modo: config.modo, erro: conexa.erro };

  // 1. As tarefas da lista nos últimos dias (todas: o que fica de fora também é registrado).
  const desde = agora.getTime() - config.diasParaTras * 86_400_000;
  const lidas: ClickUpTarefa[] = [];
  for (let page = 0; page < PAGINAS_MAXIMAS; page++) {
    const { tasks } = await clickup.cliente.listarTarefasDaLista(config.listaId, {
      page,
      incluirFechadas: true,
      criadasDepoisDe: desde,
      // ⚠ Os extras do Sebrae e do Seahub são SUBTAREFAS de "EXTRAS - …".
      incluirSubtarefas: true,
    });
    lidas.push(...(tasks ?? []));
    if ((tasks ?? []).length < 100) break;
  }
  // As agrupadoras ("EXTRAS - SEBRAE") são o `parent` das subtarefas lidas junto.
  const pais = new Set(lidas.map((t) => t.parent).filter((p): p is string => !!p));
  const tarefas: TarefaDoPedido[] = lidas.map((t) => ({ ...tarefaDoPedido(t), temSubtarefas: pais.has(t.id) }));
  // Na ordem em que foram feitos: o repetido é sempre o que veio depois.
  tarefas.sort((a, b) => a.criadaEm.getTime() - b.criadaEm.getTime());

  const existentes = new Map(
    (
      await db.pedidoDeExtra.findMany({
        where: { tarefaId: { in: tarefas.map((t) => t.id) } },
      })
    ).map((l) => [l.tarefaId, l]),
  );

  const r: Required<Pick<RodadaDeExtras, "lidas" | "conferidas" | "preVerificadas" | "emConferencia" | "foraDoEscopo" | "adiadas" | "aplicadas" | "falhas">> = {
    lidas: tarefas.length,
    conferidas: 0,
    preVerificadas: 0,
    emConferencia: 0,
    foraDoEscopo: 0,
    adiadas: 0,
    aplicadas: [],
    falhas: [],
  };
  const lidosDoConexa = new Map<string, { reservas: ReservaDoDia[]; taxas: TaxaDoDia[] }>();
  const regras = versaoDasRegras(config);

  for (const tarefa of tarefas) {
    const assinatura = `${assinaturaDaTarefa(tarefa)}:${regras}`;
    const antes = existentes.get(tarefa.id);

    // 2. Fora do escopo: registra o motivo, sem Conexa.
    const motivo = foraDoEscopo(tarefa, config.prestadores);
    if (motivo) {
      r.foraDoEscopo++;
      if (!antes || antes.assinatura !== assinatura || antes.situacao !== "fora") {
        await gravar(tarefa, assinatura, agora, {
          situacao: "fora",
          motivoFora: motivo,
          problemas: [],
          avisos: [],
          provas: [],
        });
      }
      continue;
    }

    const pedido = lerPedido(tarefa, config.prestadores);

    // 3. Já conferido e sem mudança: só reconfere o que está pendente e é recente.
    const pendente =
      antes && antes.situacao !== "fora" && (antes.situacao === "conferir" || lista(antes.avisos).length > 0);
    const recente = tarefa.criadaEm.getTime() >= agora.getTime() - DIAS_PARA_RECONFERIR * 86_400_000;
    // ⚠ O que estava "fora" e agora está dentro (o extra sem cliente, depois da
    // regra de 07/12/2026) confere de novo, mesmo sem a tarefa ter mudado.
    const precisa =
      !antes ||
      antes.situacao === "fora" ||
      antes.assinatura !== assinatura ||
      (pendente && recente && agora.getTime() - antes.conferidoEm.getTime() >= RECONFERIR_DEPOIS_MS);
    if (!precisa) {
      if (antes && config.modo === "ligado" && antes.situacao !== "fora") {
        await aplicar(clickup.cliente, tarefa, config, {
          situacao: antes.situacao as Conferencia["situacao"],
          problemas: lista(antes.problemas),
          avisos: lista(antes.avisos),
          provas: lista(antes.provas),
        }, antes.aplicadoChave, r);
      }
      continue;
    }

    // 4. Reservas e taxas do cliente no dia, uma vez por par na rodada.
    let reservas: ReservaDoDia[] = [];
    let taxas: TaxaDoDia[] = [];
    if (pedido.data && pedido.clienteId !== null) {
      const par = `${pedido.clienteId}:${pedido.data}`;
      let lido = lidosDoConexa.get(par);
      if (!lido) {
        if (lidosDoConexa.size >= PARES_POR_RODADA) {
          r.adiadas++;
          continue;
        }
        try {
          lido = await lerDoConexa(conexa.cliente, pedido.clienteId, pedido.data, config.produtosDeTaxa, pausa);
        } catch (erro) {
          r.falhas.push(`${tarefa.id}: não consegui ler o Conexa (${mensagem(erro)})`);
          continue;
        }
        lidosDoConexa.set(par, lido);
      }
      reservas = lido.reservas;
      taxas = lido.taxas;
    }

    // 5. Os outros pedidos do mesmo dia, para repetição e para a soma das taxas.
    const outros: OutroPedido[] = pedido.data
      ? (
          await db.pedidoDeExtra.findMany({
            where: { data: pedido.data, situacao: { not: "fora" }, tarefaId: { not: tarefa.id } },
          })
        ).map((o) => ({
          tarefaId: o.tarefaId,
          url: o.tarefaUrl,
          criadaEm: o.tarefaCriadaEm,
          prestador: o.prestador,
          turno: (o.turno as Turno | null) ?? null,
          clienteId: o.clienteId,
          valor: o.valorCentavos === null ? null : o.valorCentavos / 100,
        }))
      : [];

    const conclusao = conferirPedido({
      pedido,
      reservas,
      taxas,
      outros,
      feriadosLocais: config.feriadosLocais,
    });
    r.conferidas++;
    if (conclusao.situacao === "pre_verificado") r.preVerificadas++;
    else r.emConferencia++;

    await gravar(tarefa, assinatura, agora, {
      situacao: conclusao.situacao,
      motivoFora: null,
      problemas: conclusao.problemas,
      avisos: conclusao.avisos,
      provas: conclusao.provas,
      prestador: pedido.prestador,
      data: pedido.data,
      turno: pedido.turno,
      clienteId: pedido.clienteId,
      valorCentavos: pedido.valor === null ? null : Math.round(pedido.valor * 100),
      centroDeCusto: pedido.centroDeCusto,
    });

    if (config.modo === "ligado") {
      await aplicar(clickup.cliente, tarefa, config, conclusao, antes?.aplicadoChave ?? null, r);
    }
  }

  return { acao: "conferido", modo: config.modo, ...r };
}

async function lerDoConexa(
  cliente: Pick<ConexaClient, "listarReservas" | "listarVendas">,
  clienteId: number,
  dia: string,
  produtosDeTaxa: number[],
  pausa: number,
): Promise<{ reservas: ReservaDoDia[]; taxas: TaxaDoDia[] }> {
  const reservasLidas = await cliente.listarReservas({
    customerId: clienteId,
    bookingDateTimeFrom: `${dia}T00:00:00-03:00`,
    bookingDateTimeTo: `${dia}T23:59:59-03:00`,
    limit: 50,
  });
  await esperar(pausa);
  const vendas = await cliente.listarVendas({ customerId: clienteId, dateFrom: dia, dateTo: dia, limit: 50 });
  await esperar(pausa);

  const reservas = reservasLidas.itens.map((b) => {
    const lugar = b.place as { name?: string } | undefined;
    return {
      id: Number(b.bookingId ?? b.id),
      sala: typeof lugar?.name === "string" ? lugar.name : null,
      status: typeof b.status === "string" ? b.status : null,
      inicio: typeof b.startTime === "string" ? new Date(b.startTime) : null,
      fim: typeof b.finalTime === "string" ? new Date(b.finalTime) : null,
    };
  });
  const taxas = vendas.itens
    .filter((v) => produtosDeTaxa.includes(Number((v.product as { id?: number } | undefined)?.id)))
    .map((v) => ({
      id: Number(v.saleId ?? v.id),
      valor: Number(v.amount ?? 0),
      status: typeof v.status === "string" ? v.status : null,
    }));
  return { reservas, taxas };
}

type Gravacao = {
  situacao: "pre_verificado" | "conferir" | "fora";
  motivoFora: string | null;
  problemas: string[];
  avisos: string[];
  provas: string[];
  prestador?: string | null;
  data?: string | null;
  turno?: string | null;
  clienteId?: number | null;
  valorCentavos?: number | null;
  centroDeCusto?: string | null;
};

async function gravar(tarefa: TarefaDoPedido, assinatura: string, agora: Date, g: Gravacao) {
  const dados = {
    tarefaUrl: tarefa.url,
    tarefaCriadaEm: tarefa.criadaEm,
    status: tarefa.status,
    prestador: g.prestador ?? null,
    data: g.data ?? null,
    turno: g.turno ?? null,
    clienteId: g.clienteId ?? null,
    valorCentavos: g.valorCentavos ?? null,
    centroDeCusto: g.centroDeCusto ?? null,
    situacao: g.situacao,
    motivoFora: g.motivoFora,
    problemas: g.problemas as unknown as Prisma.InputJsonValue,
    avisos: g.avisos as unknown as Prisma.InputJsonValue,
    provas: g.provas as unknown as Prisma.InputJsonValue,
    assinatura,
    conferidoEm: agora,
  };
  await db.pedidoDeExtra.upsert({
    where: { tarefaId: tarefa.id },
    update: dados,
    create: { tarefaId: tarefa.id, ...dados },
  });
}

/**
 * Modo ligado: a etiqueta e o comentário na tarefa, uma vez por conclusão.
 * Só em "solicitado", e nunca depois de o analista marcar "verificado".
 */
async function aplicar(
  cliente: Pick<ClickUpClient, "adicionarTag" | "removerTag" | "comentarTarefa">,
  tarefa: TarefaDoPedido,
  config: ExtrasConfig,
  conclusao: Conferencia,
  aplicadoAntes: string | null,
  r: { aplicadas: string[]; falhas: string[] },
) {
  const chave = chaveDaConclusao(conclusao);
  if (aplicadoAntes === chave) return;

  const tags = tarefa.tags.map((t) => t.toLowerCase());
  if (tags.includes("verificado")) {
    await db.pedidoDeExtra.update({
      where: { tarefaId: tarefa.id },
      data: { aplicadoChave: chave, aplicacao: "não mexi: o analista já marcou como verificado" },
    });
    return;
  }
  if ((tarefa.status ?? "").toLowerCase() !== "solicitado") {
    await db.pedidoDeExtra.update({
      where: { tarefaId: tarefa.id },
      data: { aplicacao: `não mexi: a tarefa está em "${tarefa.status ?? "?"}"` },
    });
    return;
  }

  const etiqueta = config.etiqueta.toLowerCase();
  const feito: string[] = [];
  try {
    if (conclusao.situacao === "pre_verificado" && !tags.includes(etiqueta)) {
      await cliente.adicionarTag(tarefa.id, config.etiqueta);
      feito.push("etiqueta posta");
    }
    if (conclusao.situacao === "conferir" && tags.includes(etiqueta)) {
      await cliente.removerTag(tarefa.id, config.etiqueta);
      feito.push("etiqueta tirada");
    }
    await cliente.comentarTarefa(tarefa.id, comentarioDaConferencia(conclusao));
    feito.push("comentário");
  } catch (erro) {
    r.falhas.push(`${tarefa.id}: não consegui escrever no ClickUp (${mensagem(erro)})`);
    await db.pedidoDeExtra.update({
      where: { tarefaId: tarefa.id },
      data: { aplicacao: `falhou ao escrever no ClickUp${feito.length ? ` (já tinha feito: ${feito.join(", ")})` : ""}: ${mensagem(erro).slice(0, 200)}` },
    });
    return;
  }
  r.aplicadas.push(tarefa.id);
  await db.pedidoDeExtra.update({
    where: { tarefaId: tarefa.id },
    data: { aplicadoChave: chave, aplicadoEm: new Date(), aplicacao: feito.join(" e ") },
  });
}

/**
 * O desfecho do dia, SOMANDO as rodadas (a lição de `resumo-do-dia.ts`): o que
 * foi feito soma; `lidas` e `foraDoEscopo` são o estado de agora. É o que a tela
 * e o MCP leem para dizer se a rodada está rodando e se falhou — sem isso, uma
 * queda do ClickUp ou do Conexa só apareceria no log. Nunca lança.
 */
async function registrarRodada(agora: Date, rodada: RodadaDeExtras) {
  try {
    const externalId = `rodada:${diaEmSaoPaulo(agora)}`;
    const anterior = await db.webhookEvent.findUnique({
      where: { provider_externalId: { provider: PROVIDER_EXTRAS, externalId } },
      select: { detalhe: true },
    });
    const somado = somarAoDia(lerResumoAnterior(anterior?.detalhe), { ...rodada, ultimaEm: agora.toISOString() }, {
      listas: ["aplicadas", "falhas"],
      contadores: ["conferidas", "preVerificadas", "emConferencia"],
    });
    const dados = {
      resultado: rodada.erro ? "falhou" : Array.isArray(somado.falhas) && somado.falhas.length ? "com falhas" : "conferido",
      detalhe: serializarResumo(somado),
      processedAt: agora,
    };
    await db.webhookEvent.upsert({
      where: { provider_externalId: { provider: PROVIDER_EXTRAS, externalId } },
      create: { provider: PROVIDER_EXTRAS, externalId, eventType: "extras-rodada", payload: {}, ...dados },
      update: dados,
    });
  } catch (erro) {
    logger.error({ erro }, "extras: não consegui registrar o resumo do dia");
  }
}

/** As últimas rodadas registradas (uma linha por dia), para a tela e o MCP. */
export async function ultimasRodadasDosExtras(limite = 5) {
  const linhas = await db.webhookEvent.findMany({
    where: { provider: PROVIDER_EXTRAS, externalId: { startsWith: "rodada:" } },
    select: { externalId: true, resultado: true, detalhe: true, processedAt: true },
    orderBy: { createdAt: "desc" },
    take: limite,
  });
  return linhas.map((l) => ({
    dia: l.externalId.slice("rodada:".length),
    resultado: l.resultado,
    ultimaEm: l.processedAt,
    resumo: lerResumoAnterior(l.detalhe),
  }));
}

function lista(valor: unknown): string[] {
  return Array.isArray(valor) ? valor.filter((v): v is string => typeof v === "string") : [];
}

function mensagem(erro: unknown) {
  return erro instanceof Error ? erro.message : String(erro);
}
