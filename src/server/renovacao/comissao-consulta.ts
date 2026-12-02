import { db } from "@/lib/db";

import {
  apurarComissao,
  levasDaComissao,
  type ApuracaoDaComissao,
  type CobrancaDaComissao,
  inteiro,
  vendasGravadas,
  type ContratoDaComissao,
} from "./comissao";

/**
 * A leitura da comissão de renovação — a MESMA para a aba "Comissão" de
 * `/renovacoes`, a planilha que ela baixa e a ferramenta do MCP.
 *
 * Tudo vem do banco, nada do Conexa ao vivo: os contratos e o valor de antes do
 * lote são o retrato (`RetratoDeRenovacao`), e os pagamentos são as cobranças
 * que as notas fiscais já registram (`CobrancaFiscal`, com as vendas e o
 * contrato de cada uma). Abrir a aba não custa nenhuma ida ao ERP.
 *
 * O nome do cliente vem da conferência de datas da base (`ConferenciaDeData`,
 * o nome da tarefa no ClickUp): `GET /contracts` não devolve nome, e a tarefa de
 * quem já pagou saiu do fluxo de renovação.
 */

export type ComissaoDaTela = ApuracaoDaComissao & {
  /** Nome da tarefa do ClickUp por contrato (ou, sem ela, por cliente). */
  nomes: Record<number, string>;
  /** Quando o retrato foi lido pela última vez. */
  lidoEm: Date | null;
};

export async function lerComissao(mes: string): Promise<ComissaoDaTela> {
  const levas = levasDaComissao(mes);

  const retratos = await db.retratoDeRenovacao.findMany({
    where: { leva: { in: levas }, reajusteEm: { not: null } },
    select: {
      contratoId: true,
      clienteId: true,
      leva: true,
      fidelidade: true,
      plano: true,
      periodicidade: true,
      valorCentavos: true,
      valorAtualCentavos: true,
      reajusteDoRetrato: true,
      reajusteEm: true,
      reajustePct: true,
      reajusteIndice: true,
      lidoEm: true,
    },
  });

  const contratos: ContratoDaComissao[] = retratos.map(({ lidoEm: _lidoEm, ...r }) => r);
  const clientes = [...new Set(contratos.map((c) => c.clienteId))];
  const desde = contratos.reduce<string | null>(
    (menor, c) => (c.reajusteEm && (!menor || c.reajusteEm < menor) ? c.reajusteEm : menor),
    null,
  );

  const [gravadas, conferencia] = await Promise.all([
    clientes.length && desde
      ? db.cobrancaFiscal.findMany({
          where: { clienteId: { in: clientes }, quitadaEm: { not: null, gte: desde } },
          select: {
            cobrancaId: true,
            empresaId: true,
            clienteId: true,
            quitadaEm: true,
            valorCentavos: true,
            cobranca: true,
            itens: true,
          },
        })
      : Promise.resolve([]),
    clientes.length
      ? db.conferenciaDeData.findMany({
          where: { clienteId: { in: clientes }, tarefaNome: { not: null } },
          select: { contratoId: true, clienteId: true, tarefaNome: true },
        })
      : Promise.resolve([]),
  ]);

  const cobrancas: CobrancaDaComissao[] = gravadas.map((g) => {
    const lida = (g.cobranca ?? {}) as { tipo?: unknown; valorPagoCentavos?: unknown };
    return {
      id: g.cobrancaId,
      empresaId: g.empresaId,
      clienteId: g.clienteId,
      tipo: typeof lida.tipo === "string" ? lida.tipo : null,
      pagaEm: g.quitadaEm,
      valorPagoCentavos: inteiro(lida.valorPagoCentavos) ?? g.valorCentavos,
      vendas: vendasGravadas(g.itens),
    };
  });

  // Nome por contrato; sem tarefa casada ao contrato, o de qualquer tarefa do cliente.
  const porCliente = new Map<number, string>();
  const nomes: Record<number, string> = {};
  for (const l of conferencia) {
    if (l.clienteId !== null && l.tarefaNome && !porCliente.has(l.clienteId)) {
      porCliente.set(l.clienteId, l.tarefaNome);
    }
    if (l.contratoId !== null && l.tarefaNome) nomes[l.contratoId] = l.tarefaNome;
  }
  for (const c of contratos) {
    if (!nomes[c.contratoId] && porCliente.has(c.clienteId)) {
      nomes[c.contratoId] = porCliente.get(c.clienteId) as string;
    }
  }

  const lidoEm = retratos.reduce<Date | null>(
    (maior, r) => (!maior || r.lidoEm > maior ? r.lidoEm : maior),
    null,
  );

  return { ...apurarComissao({ mes, contratos, cobrancas }), nomes, lidoEm };
}
