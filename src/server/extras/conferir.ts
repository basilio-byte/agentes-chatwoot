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
  conferirExtraDeManutencao,
  contarAnexos,
  ehExtraDeManutencao,
  lerExtraDeManutencao,
  type OutroDaManutencao,
} from "./manutencao";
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
 * - **Extras da manutenção** (`manutencao.ts`, 14/12/2026) passam pelo mesmo
 *   laço, com modo próprio: o gatilho é a etiqueta "verificado" que o Fúlvio
 *   põe (o contrário do extra de reserva, em que ela é do analista), e os
 *   anexos exigem ler a tarefa uma a uma — no máximo `MANUTENCAO_POR_RODADA`.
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
/**
 * Quantas tarefas da manutenção a rodada lê uma a uma (os anexos só vêm no
 * detalhe). O token do ClickUp é o mesmo dos agentes: a primeira rodada depois
 * do deploy levanta o histórico aos poucos, em vez de cem chamadas de uma vez.
 */
export const MANUTENCAO_POR_RODADA = 15;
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
  /** Extras da manutenção conferidos nesta rodada (também somados em `conferidas`). */
  manutencao?: number;
  /** Extras da manutenção que ainda esperam a etiqueta "verificado" (estado de agora). */
  aguardandoVerificado?: number;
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
  const responsaveis = (t.assignees ?? [])
    .map((a) => a.username ?? null)
    .filter((n): n is string => !!n);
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
    responsaveis,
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

/** As regras da manutenção que mudam a conclusão: quem pede. */
export function versaoDaManutencao(config: Pick<ExtrasConfig, "manutencao">) {
  return createHash("sha256")
    .update(JSON.stringify([...config.manutencao.solicitantes.map((p) => p.trim().toLowerCase())].sort()))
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

  const r: Contadores = {
    lidas: tarefas.length,
    conferidas: 0,
    preVerificadas: 0,
    emConferencia: 0,
    foraDoEscopo: 0,
    adiadas: 0,
    manutencao: 0,
    aguardandoVerificado: 0,
    aplicadas: [],
    falhas: [],
  };
  const lidosDoConexa = new Map<string, { reservas: ReservaDoDia[]; taxas: TaxaDoDia[] }>();
  const regras = versaoDasRegras(config);
  const manutencao: RodadaDaManutencao = {
    ligada: config.manutencao.modo !== "desligado",
    escreve: config.manutencao.modo === "ligado",
    versao: versaoDaManutencao(config),
    lidasUmaAUma: 0,
    historico: null,
    statusAgora: new Map(tarefas.map((t) => [t.id, t.status])),
    datasIncertas: new Set(
      tarefas
        .filter((t) => ehExtraDeManutencao(t, config.manutencao.solicitantes))
        .filter((t) => lerExtraDeManutencao(t).dataIncerta)
        .map((t) => t.id),
    ),
    desde,
  };

  for (const tarefa of tarefas) {
    const antes = existentes.get(tarefa.id);

    // 0. Extra da manutenção: outro caminho, sem Conexa (`manutencao.ts`).
    if (manutencao.ligada && ehExtraDeManutencao(tarefa, config.manutencao.solicitantes)) {
      await conferirDaManutencao(clickup.cliente, tarefa, antes ?? null, agora, config, manutencao, r, pausa);
      continue;
    }

    const assinatura = `${assinaturaDaTarefa(tarefa)}:${regras}`;

    // 2. Fora do escopo: registra o motivo, sem Conexa.
    const motivo = foraDoEscopo(tarefa, config.prestadores);
    if (motivo) {
      r.foraDoEscopo++;
      if (!antes || antes.assinatura !== assinatura || antes.situacao !== "fora") {
        await gravar(tarefa, assinatura, agora, {
          tipo: "reserva",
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
        await aplicar(clickup.cliente, tarefa, config, conclusaoGravada(antes), antes, r);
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
            where: { tipo: "reserva", data: pedido.data, situacao: { not: "fora" }, tarefaId: { not: tarefa.id } },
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
      tipo: "reserva",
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
      await aplicar(clickup.cliente, tarefa, config, conclusao, antes ?? null, r);
    }
  }

  return { acao: "conferido", modo: config.modo, ...r };
}

type Contadores = Required<
  Pick<
    RodadaDeExtras,
    | "lidas"
    | "conferidas"
    | "preVerificadas"
    | "emConferencia"
    | "foraDoEscopo"
    | "adiadas"
    | "manutencao"
    | "aguardandoVerificado"
    | "aplicadas"
    | "falhas"
  >
>;

type LinhaGravada = Awaited<ReturnType<typeof db.pedidoDeExtra.findMany>>[number];

type RodadaDaManutencao = {
  ligada: boolean;
  escreve: boolean;
  versao: string;
  lidasUmaAUma: number;
  /** Os pedidos da manutenção já registrados, lidos uma vez por rodada. */
  historico: Map<string, OutroDaManutencao> | null;
  /** O status de cada tarefa lida nesta rodada: o da linha gravada pode estar velho. */
  statusAgora: Map<string, string | null>;
  /**
   * Os pedidos da janela lida cuja data diverge entre o campo e a descrição.
   * Calculado da tarefa de agora, sem coluna: o pedido de fora da janela não é
   * de um dia que um pedido novo possa repetir.
   */
  datasIncertas: Set<string>;
  /** O começo da janela lida: pedido mais novo que isso que sumiu da lista foi apagado. */
  desde: number;
};

function conclusaoGravada(linha: LinhaGravada): Conferencia {
  return {
    situacao: linha.situacao as Conferencia["situacao"],
    problemas: lista(linha.problemas),
    avisos: lista(linha.avisos),
    provas: lista(linha.provas),
  };
}

/**
 * Um pedido de extra da manutenção. Sem a etiqueta "verificado" do Fúlvio, só
 * registra (para a repetição de quem vier depois). Com ela, lê a tarefa uma vez
 * (os anexos só vêm no detalhe), confere e, no modo ligado, escreve.
 */
async function conferirDaManutencao(
  cliente: Pick<ClickUpClient, "obterTarefa" | "adicionarTag" | "removerTag" | "comentarTarefa">,
  tarefa: TarefaDoPedido,
  antes: LinhaGravada | null,
  agora: Date,
  config: ExtrasConfig,
  m: RodadaDaManutencao,
  r: Contadores,
  pausa: number,
) {
  const pedido = lerExtraDeManutencao(tarefa);
  const assinatura = `${assinaturaDaTarefa(tarefa)}:m:${m.versao}:${pedido.verificado ? "v" : "-"}`;
  const basico = {
    tipo: "manutencao" as const,
    prestador: pedido.trabalhador,
    data: pedido.data,
    valorCentavos: pedido.valor === null ? null : Math.round(pedido.valor * 100),
    centroDeCusto: pedido.centroDeCusto,
    servicos: pedido.servicos || null,
  };

  if (!pedido.verificado) {
    r.aguardandoVerificado++;
    if (!antes || antes.assinatura !== assinatura || antes.situacao !== "fora") {
      await gravar(tarefa, assinatura, agora, {
        ...basico,
        situacao: "fora",
        motivoFora: 'extra da manutenção ainda sem a etiqueta "verificado"',
        problemas: [],
        avisos: [],
        provas: [],
        anexos: null,
      });
      lembrar(m, tarefa, basico, []);
    }
    return;
  }

  const pendente = antes && (antes.situacao === "conferir" || lista(antes.avisos).length > 0);
  // A repetição gravada antes da regra da data divergente (14/12/2026): reconfere
  // só esse pedido, e não a fila inteira — subir a versão releria todos, e os
  // pedidos novos, que são os últimos da fila, esperariam mais uma hora. Depois
  // de reconferido, o "repetido" some e a condição não volta a valer.
  const repeticaoPelaData = lista(antes?.problemas).some(
    (p) =>
      p.startsWith("pedido repetido") &&
      (pedido.dataIncerta || [...p.matchAll(/\/t\/([a-z0-9]+)/gi)].some((x) => m.datasIncertas.has(x[1]))),
  );
  const recente = tarefa.criadaEm.getTime() >= agora.getTime() - DIAS_PARA_RECONFERIR * 86_400_000;
  const precisa =
    !antes ||
    antes.tipo !== "manutencao" ||
    antes.situacao === "fora" ||
    antes.assinatura !== assinatura ||
    repeticaoPelaData ||
    (pendente && recente && agora.getTime() - antes.conferidoEm.getTime() >= RECONFERIR_DEPOIS_MS);
  if (!precisa) {
    if (antes && m.escreve) {
      await aplicar(cliente, tarefa, config, conclusaoGravada(antes), antes, r, { manutencao: true });
    }
    return;
  }

  if (m.lidasUmaAUma >= MANUTENCAO_POR_RODADA) {
    r.adiadas++;
    return;
  }
  m.lidasUmaAUma++;
  let detalhe: Awaited<ReturnType<ClickUpClient["obterTarefa"]>>;
  try {
    detalhe = await cliente.obterTarefa(tarefa.id);
  } catch (erro) {
    r.falhas.push(`${tarefa.id}: não consegui ler a tarefa no ClickUp (${mensagem(erro)})`);
    return;
  }
  await esperar(pausa);
  const anexos = contarAnexos(detalhe.attachments);

  const conclusao = conferirExtraDeManutencao({ pedido, anexos, outros: await historicoDaManutencao(m) });
  r.conferidas++;
  r.manutencao++;
  if (conclusao.situacao === "pre_verificado") r.preVerificadas++;
  else r.emConferencia++;

  await gravar(tarefa, assinatura, agora, {
    ...basico,
    situacao: conclusao.situacao,
    motivoFora: null,
    problemas: conclusao.problemas,
    avisos: conclusao.avisos,
    provas: conclusao.provas,
    anexos: anexos.total,
    anexosChaves: anexos.chaves,
  });
  lembrar(m, tarefa, basico, anexos.chaves);

  if (m.escreve) {
    await aplicar(cliente, tarefa, config, conclusao, antes, r, { manutencao: true });
  }
}

/**
 * Os pedidos da manutenção já registrados, para a repetição. ⚠ O que está na
 * janela lida e sumiu da lista foi apagado ou arquivado: não conta, senão o
 * pedido refeito depois de apagar o errado sairia como repetido.
 */
async function historicoDaManutencao(m: RodadaDaManutencao): Promise<OutroDaManutencao[]> {
  if (!m.historico) {
    const linhas = await db.pedidoDeExtra.findMany({ where: { tipo: "manutencao" } });
    m.historico = new Map(
      linhas.map((l) => [
        l.tarefaId,
        {
          tarefaId: l.tarefaId,
          url: l.tarefaUrl,
          criadaEm: l.tarefaCriadaEm,
          status: l.status,
          trabalhador: l.prestador,
          data: l.data,
          servicos: l.servicos,
          anexos: lista(l.anexosChaves),
        },
      ]),
    );
  }
  const vivos: OutroDaManutencao[] = [];
  for (const o of m.historico.values()) {
    const lida = m.statusAgora.has(o.tarefaId);
    if (!lida && o.criadaEm.getTime() >= m.desde) continue;
    const dataIncerta = m.datasIncertas.has(o.tarefaId);
    vivos.push(lida ? { ...o, status: m.statusAgora.get(o.tarefaId) ?? o.status, dataIncerta } : o);
  }
  return vivos;
}

function lembrar(
  m: RodadaDaManutencao,
  tarefa: TarefaDoPedido,
  b: { prestador: string | null; data: string | null; servicos: string | null },
  anexos: string[],
) {
  m.historico?.set(tarefa.id, {
    tarefaId: tarefa.id,
    url: tarefa.url,
    criadaEm: tarefa.criadaEm,
    status: tarefa.status,
    trabalhador: b.prestador,
    data: b.data,
    servicos: b.servicos,
    anexos,
  });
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
  tipo: "reserva" | "manutencao";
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
  servicos?: string | null;
  anexos?: number | null;
  anexosChaves?: string[];
};

async function gravar(tarefa: TarefaDoPedido, assinatura: string, agora: Date, g: Gravacao) {
  const dados = {
    tarefaUrl: tarefa.url,
    tarefaCriadaEm: tarefa.criadaEm,
    status: tarefa.status,
    tipo: g.tipo,
    prestador: g.prestador ?? null,
    data: g.data ?? null,
    turno: g.turno ?? null,
    clienteId: g.clienteId ?? null,
    valorCentavos: g.valorCentavos ?? null,
    centroDeCusto: g.centroDeCusto ?? null,
    servicos: g.servicos ?? null,
    anexos: g.anexos ?? null,
    anexosChaves: (g.anexosChaves ?? []) as unknown as Prisma.InputJsonValue,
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
 * Só em "solicitado". No extra de reserva, nunca depois de o analista marcar
 * "verificado"; no da manutenção, o "verificado" é do Fúlvio e é o gatilho —
 * quem diz que o financeiro já cuidou é o status sair de "solicitado".
 */
async function aplicar(
  cliente: Pick<ClickUpClient, "adicionarTag" | "removerTag" | "comentarTarefa">,
  tarefa: TarefaDoPedido,
  config: ExtrasConfig,
  conclusao: Conferencia,
  antes: Pick<LinhaGravada, "aplicadoChave" | "aplicacao"> | null,
  r: { aplicadas: string[]; falhas: string[] },
  opcoes: { manutencao?: boolean } = {},
) {
  const chave = chaveDaConclusao(conclusao);
  if (antes?.aplicadoChave === chave) return;

  const tags = tarefa.tags.map((t) => t.toLowerCase());
  if (!opcoes.manutencao && tags.includes("verificado")) {
    await db.pedidoDeExtra.update({
      where: { tarefaId: tarefa.id },
      data: { aplicadoChave: chave, aplicacao: "não mexi: o analista já marcou como verificado" },
    });
    return;
  }
  if ((tarefa.status ?? "").toLowerCase() !== "solicitado") {
    const aplicacao = `não mexi: a tarefa está em "${tarefa.status ?? "?"}"`;
    // Toda rodada passa por aqui: só grava quando muda.
    if (antes?.aplicacao !== aplicacao) {
      await db.pedidoDeExtra.update({ where: { tarefaId: tarefa.id }, data: { aplicacao } });
    }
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
    await cliente.comentarTarefa(tarefa.id, comentarioDaConferencia(conclusao, opcoes));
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
      contadores: ["conferidas", "preVerificadas", "emConferencia", "manutencao"],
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
