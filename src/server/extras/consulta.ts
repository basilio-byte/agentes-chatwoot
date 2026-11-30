import { db } from "@/lib/db";
import { ultimasRodadasDosExtras } from "./conferir";

/**
 * A leitura da pré-verificação dos extras, a MESMA para a aba de Integrações e
 * para `ver_pedidos_de_extra` no MCP: o que a conferência concluiu de cada
 * pedido, os totais por situação e as últimas rodadas.
 *
 * Sem nome de cliente nem telefone: o pedido guarda o NÚMERO do cliente no
 * Conexa, o nome de quem fez o extra (é da equipe) e o link da tarefa.
 */

export type SituacaoDoExtra = "pre_verificado" | "conferir" | "fora";

export const ROTULO_DA_SITUACAO: Record<SituacaoDoExtra, string> = {
  pre_verificado: "pré-verificado",
  conferir: "conferir",
  fora: "fora do escopo",
};

export async function lerPedidosDeExtra(
  filtro: { situacao?: SituacaoDoExtra | "todas"; limite?: number } = {},
) {
  const limite = Math.min(Math.max(filtro.limite ?? 40, 1), 200);
  const situacao = filtro.situacao ?? "todas";
  const where =
    situacao === "todas" ? { situacao: { not: "fora" } } : { situacao };

  const [linhas, contagem, rodadas] = await Promise.all([
    db.pedidoDeExtra.findMany({ where, orderBy: { tarefaCriadaEm: "desc" }, take: limite }),
    db.pedidoDeExtra.groupBy({ by: ["situacao"], _count: { _all: true } }),
    ultimasRodadasDosExtras(),
  ]);

  const porSituacao = { pre_verificado: 0, conferir: 0, fora: 0 } as Record<SituacaoDoExtra, number>;
  for (const c of contagem) {
    if (c.situacao in porSituacao) porSituacao[c.situacao as SituacaoDoExtra] = c._count._all;
  }

  return {
    porSituacao,
    rodadas,
    pedidos: linhas.map((p) => ({
      tarefaId: p.tarefaId,
      tarefaUrl: p.tarefaUrl,
      pedidoEm: p.tarefaCriadaEm,
      statusDaTarefa: p.status,
      prestador: p.prestador,
      data: p.data,
      turno: p.turno,
      clienteId: p.clienteId,
      valor: p.valorCentavos === null ? null : p.valorCentavos / 100,
      centroDeCusto: p.centroDeCusto,
      situacao: p.situacao as SituacaoDoExtra,
      motivoFora: p.motivoFora,
      problemas: lista(p.problemas),
      avisos: lista(p.avisos),
      provas: lista(p.provas),
      conferidoEm: p.conferidoEm,
      noClickUp: p.aplicacao,
      aplicadoEm: p.aplicadoEm,
    })),
  };
}

function lista(valor: unknown): string[] {
  return Array.isArray(valor) ? valor.filter((v): v is string => typeof v === "string") : [];
}
