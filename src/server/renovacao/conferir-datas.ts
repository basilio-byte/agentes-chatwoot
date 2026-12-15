import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { diaEmSaoPaulo } from "@/lib/tempo";
import type { ClickUpClient } from "@/server/integrations/clickup/client";
import { abrirClickUp } from "@/server/integrations/clickup/sistema";

import { LISTA_BASE_DE_CLIENTES, tarefaDoFluxo, type TarefaDoFluxo } from "./clickup";
import { hostDoConexaDaSeahub } from "./config";
import {
  contarPorSituacao,
  conferirDatas,
  ordenarConferencia,
  statusDeClienteAtivo,
  type LinhaDaConferencia,
  type SituacaoDaConferencia,
} from "./conferencia";
import { PROVIDER_RENOVACAO, type ContratoDaLeva } from "./regras";

/**
 * A rodada da conferência de datas: lê as tarefas ATIVAS da Base de clientes,
 * cruza com os contratos ativos que o retrato acabou de ler e grava a foto em
 * `ConferenciaDeData`.
 *
 * ⚠ **Roda DENTRO do retrato, com os contratos que ele já leu.** Ler o Conexa de
 * novo custaria mais ~28 páginas por dia, no mesmo limite de 60/min que os
 * agentes usam. Uma vez por dia, como o retrato.
 *
 * ⚠ **Leitura incompleta NÃO substitui a foto.** Faltando contrato, toda tarefa
 * dele viraria "sem contrato"; faltando tarefa, todo contrato viraria "sem
 * tarefa" — uma foto falsa, com cara de defeito da equipe. A de ontem fica, e o
 * desfecho diz por quê.
 *
 * ⚠ **Nunca lança.** Quem chama é o retrato, e a conferência falhar não pode
 * desfazer o que ele gravou.
 */

/** ~1.340 tarefas ativas em 30/11/2026, 100 por página. Folga para crescer. */
export const PAGINAS_MAXIMAS_DA_BASE = 30;
/** O token é o mesmo dos agentes no CRM: sem pressa, uma página por vez. */
export const PAUSA_ENTRE_PAGINAS_MS = 400;
export const CHAVE_DA_CONFERENCIA = "conferencia";

type Cliente = Pick<ClickUpClient, "obterLista" | "listarTarefasDaLista">;

export type LeituraDaBase = { tarefas: TarefaDoFluxo[]; completa: boolean; status: string[] };

/** As tarefas da Base de clientes nos status de cliente ativo. */
export async function lerTarefasAtivasDaBase(
  cliente: Cliente,
  hostDaSeahub: string | null,
  pausar: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<LeituraDaBase> {
  const lista = await cliente.obterLista(LISTA_BASE_DE_CLIENTES);
  const status = statusDeClienteAtivo(lista.statuses ?? []);
  if (!status.length) return { tarefas: [], completa: false, status };

  const tarefas: TarefaDoFluxo[] = [];
  for (let pagina = 0; pagina < PAGINAS_MAXIMAS_DA_BASE; pagina++) {
    const { tasks } = await cliente.listarTarefasDaLista(LISTA_BASE_DE_CLIENTES, {
      statuses: status,
      page: pagina,
    });
    for (const t of tasks) tarefas.push(tarefaDoFluxo(t, undefined, hostDaSeahub));
    if (tasks.length < 100) return { tarefas, completa: true, status };
    await pausar(PAUSA_ENTRE_PAGINAS_MS);
  }
  return { tarefas, completa: false, status };
}

export type RodadaDaConferencia = {
  acao: "conferido" | "sem clickup" | "leitura incompleta" | "falhou";
  motivo?: string;
  contratos?: number;
  tarefas?: number;
  porSituacao?: Record<SituacaoDaConferencia, number>;
};

export async function conferirDatasDaBase(
  leitura: { contratos: ContratoDaLeva[]; completa: boolean },
  agora = new Date(),
): Promise<RodadaDaConferencia> {
  let rodada: RodadaDaConferencia;
  try {
    rodada = await executar(leitura, agora);
  } catch (erro) {
    logger.error({ erro }, "renovação: a conferência de datas falhou");
    rodada = { acao: "falhou", motivo: (erro as Error).message };
  }
  await registrar(agora, rodada);
  return rodada;
}

async function executar(
  leitura: { contratos: ContratoDaLeva[]; completa: boolean },
  agora: Date,
): Promise<RodadaDaConferencia> {
  if (!leitura.completa) {
    return {
      acao: "leitura incompleta",
      motivo: "a leitura dos contratos no Conexa não veio inteira — a foto anterior foi mantida",
    };
  }

  const clickup = await abrirClickUp("conferência de datas da renovação");
  if ("erro" in clickup) return { acao: "sem clickup", motivo: clickup.erro };

  const base = await lerTarefasAtivasDaBase(clickup.cliente as Cliente, await hostDoConexaDaSeahub());
  if (!base.completa) {
    return {
      acao: "leitura incompleta",
      motivo: base.status.length
        ? `a Base de clientes passou de ${PAGINAS_MAXIMAS_DA_BASE} páginas — a foto anterior foi mantida`
        : "não achei os status da Base de clientes — a foto anterior foi mantida",
    };
  }

  const linhas = conferirDatas(leitura.contratos, base.tarefas);
  await gravarFoto(linhas, agora);

  return {
    acao: "conferido",
    contratos: leitura.contratos.length,
    tarefas: base.tarefas.length,
    porSituacao: contarPorSituacao(linhas),
  };
}

/** Troca a foto inteira numa transação só: a tela nunca vê metade da nova. */
async function gravarFoto(linhas: LinhaDaConferencia[], agora: Date) {
  await db.$transaction([
    db.conferenciaDeData.deleteMany({}),
    db.conferenciaDeData.createMany({
      data: linhas.map((l) => ({
        situacao: l.situacao,
        contratoId: l.contratoId,
        clienteId: l.clienteId,
        unidade: l.unidade,
        plano: l.plano,
        fidelidade: l.fidelidade,
        valorCentavos: l.valor == null ? null : Math.round(l.valor * 100),
        tarefaId: l.tarefaId,
        tarefaNome: l.tarefaNome,
        tarefaUrl: l.tarefaUrl,
        tarefaStatus: l.tarefaStatus,
        dataDeReajuste: l.dataDeReajuste,
        diferencaDias: l.diferencaDias,
        motivo: l.motivo,
        lidoEm: agora,
      })),
    }),
  ]);
}

export type FotoDaConferencia = {
  /** Quando a foto foi tirada. Nulo = nunca rodou. */
  lidoEm: Date | null;
  linhas: LinhaDaConferencia[];
  porSituacao: Record<SituacaoDaConferencia, number>;
  /** A última rodada, inclusive a que NÃO trocou a foto (e o motivo). */
  ultimaRodada: { em: Date | null; resultado: string | null; detalhe: string | null } | null;
};

/**
 * A foto gravada — a MESMA leitura para a aba de `/renovacoes`, a planilha e o
 * MCP. Não abre o Conexa nem o ClickUp.
 */
export async function lerConferenciaDeDatas(): Promise<FotoDaConferencia> {
  const [gravadas, ultima] = await Promise.all([
    db.conferenciaDeData.findMany(),
    db.webhookEvent.findFirst({
      where: { provider: PROVIDER_RENOVACAO, externalId: { startsWith: `${CHAVE_DA_CONFERENCIA}:` } },
      orderBy: { createdAt: "desc" },
      select: { resultado: true, detalhe: true, processedAt: true },
    }),
  ]);

  const linhas = ordenarConferencia(
    gravadas.map((g) => ({
      situacao: g.situacao as SituacaoDaConferencia,
      contratoId: g.contratoId,
      clienteId: g.clienteId,
      unidade: g.unidade,
      plano: g.plano,
      fidelidade: g.fidelidade,
      valor: g.valorCentavos == null ? null : g.valorCentavos / 100,
      tarefaId: g.tarefaId,
      tarefaNome: g.tarefaNome,
      tarefaUrl: g.tarefaUrl,
      tarefaStatus: g.tarefaStatus,
      dataDeReajuste: g.dataDeReajuste,
      diferencaDias: g.diferencaDias,
      motivo: g.motivo,
    })),
  );

  return {
    lidoEm: gravadas[0]?.lidoEm ?? null,
    linhas,
    porSituacao: contarPorSituacao(linhas),
    ultimaRodada: ultima
      ? { em: ultima.processedAt, resultado: ultima.resultado, detalhe: ultima.detalhe }
      : null,
  };
}

/** O desfecho do dia, para o MCP e para a tela dizerem por que a foto é velha. */
async function registrar(agora: Date, rodada: RodadaDaConferencia) {
  try {
    const externalId = `${CHAVE_DA_CONFERENCIA}:${diaEmSaoPaulo(agora)}`;
    const dados = {
      resultado: rodada.acao,
      detalhe: JSON.stringify(rodada).slice(0, 2000),
      processedAt: agora,
    };
    await db.webhookEvent.upsert({
      where: { provider_externalId: { provider: PROVIDER_RENOVACAO, externalId } },
      create: { provider: PROVIDER_RENOVACAO, externalId, eventType: "conferencia-rodada", payload: {}, ...dados },
      update: dados,
    });
  } catch (erro) {
    logger.error({ erro }, "renovação: não consegui registrar o desfecho da conferência de datas");
  }
}
