import { db } from "@/lib/db";

import {
  apurarComissao,
  levasDaComissao,
  somarMeses,
  type ApuracaoDaComissao,
  type CobrancaDaComissao,
  type ContratoAtivo,
  inteiro,
  negociacaoDeUmaParcela,
  negociacaoGravada,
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
 * Os contratos ativos de hoje e o nome do cliente vêm da conferência de datas da
 * base (`ConferenciaDeData`, a foto diária de todos os contratos ativos, com o
 * nome da tarefa no ClickUp): é por ela que a troca de contrato é achada (o
 * contrato que acabou não está nela, o novo está), e `GET /contracts` não
 * devolve nome.
 *
 * As cobranças são as de TODOS os clientes desde oito meses antes do mês: o
 * contrato novo da troca é de um cliente que pode não estar no retrato, e o
 * reajuste do ciclo cai até 120 dias antes da fidelidade da leva mais antiga.
 */

export type ComissaoDaTela = ApuracaoDaComissao & {
  /** Nome da tarefa do ClickUp por contrato (ou, sem ela, por cliente). */
  nomes: Record<number, string>;
  /** Quando o retrato foi lido pela última vez. */
  lidoEm: Date | null;
  /** Quando a foto dos contratos ativos foi tirada; nula = a troca não foi procurada. */
  ativosLidosEm: Date | null;
};

export async function lerComissao(mes: string): Promise<ComissaoDaTela> {
  const levas = levasDaComissao(mes);
  const desde = `${somarMeses(mes, -8)}-01`;

  const [retratos, gravadas, conferencia] = await Promise.all([
    db.retratoDeRenovacao.findMany({
      where: { leva: { in: levas } },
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
    }),
    db.cobrancaFiscal.findMany({
      where: { quitadaEm: { not: null, gte: desde } },
      select: {
        cobrancaId: true,
        empresaId: true,
        clienteId: true,
        quitadaEm: true,
        valorCentavos: true,
        cobranca: true,
        itens: true,
      },
    }),
    db.conferenciaDeData.findMany({
      select: {
        contratoId: true,
        clienteId: true,
        plano: true,
        valorCentavos: true,
        fidelidade: true,
        tarefaNome: true,
        lidoEm: true,
      },
    }),
  ]);

  const contratos: ContratoDaComissao[] = retratos.map(({ lidoEm: _lidoEm, ...r }) => r);

  const cobrancas: CobrancaDaComissao[] = gravadas.map((g) => {
    const lida = (g.cobranca ?? {}) as {
      tipo?: unknown;
      valorPagoCentavos?: unknown;
      vendasIds?: unknown;
      negociacao?: unknown;
    };
    return {
      id: g.cobrancaId,
      empresaId: g.empresaId,
      clienteId: g.clienteId,
      tipo: typeof lida.tipo === "string" ? lida.tipo : null,
      pagaEm: g.quitadaEm,
      valorPagoCentavos: inteiro(lida.valorPagoCentavos) ?? g.valorCentavos,
      valorCentavos: g.valorCentavos,
      // Só "sem venda" quando o Conexa disse que não há nenhuma: lista ausente não é lista vazia.
      semVendaLigada: Array.isArray(lida.vendasIds) && lida.vendasIds.length === 0,
      vendas: vendasGravadas(g.itens),
      negociacao: negociacaoGravada(lida.negociacao),
      negociacaoAVista: negociacaoDeUmaParcela(lida.negociacao),
    };
  });

  // A foto dos contratos ativos: uma linha por contrato (a mesma pode repetir
  // quando o contrato casou com mais de uma tarefa).
  const ativosPorId = new Map<number, ContratoAtivo>();
  let ativosLidosEm: Date | null = null;
  for (const l of conferencia) {
    if (!ativosLidosEm || l.lidoEm > ativosLidosEm) ativosLidosEm = l.lidoEm;
    if (l.contratoId === null || l.clienteId === null || ativosPorId.has(l.contratoId)) continue;
    ativosPorId.set(l.contratoId, {
      contratoId: l.contratoId,
      clienteId: l.clienteId,
      plano: l.plano,
      valorCentavos: l.valorCentavos,
      fidelidade: l.fidelidade,
    });
  }
  const ativos = ativosPorId.size ? [...ativosPorId.values()] : null;

  const apuracao = apurarComissao({ mes, contratos, cobrancas, ativos });

  // Nome por contrato; sem tarefa casada ao contrato, o de qualquer tarefa do cliente.
  const porCliente = new Map<number, string>();
  const porContrato = new Map<number, string>();
  for (const l of conferencia) {
    if (!l.tarefaNome) continue;
    if (l.clienteId !== null && !porCliente.has(l.clienteId)) porCliente.set(l.clienteId, l.tarefaNome);
    if (l.contratoId !== null) porContrato.set(l.contratoId, l.tarefaNome);
  }
  const nomes: Record<number, string> = {};
  for (const c of [...apuracao.linhas, ...apuracao.conferir, ...apuracao.aguardando]) {
    const nome = porContrato.get(c.contratoId) ?? porCliente.get(c.clienteId);
    if (nome) nomes[c.contratoId] = nome;
  }

  const lidoEm = retratos.reduce<Date | null>(
    (maior, r) => (!maior || r.lidoEm > maior ? r.lidoEm : maior),
    null,
  );

  return { ...apuracao, nomes, lidoEm, ativosLidosEm: ativos ? ativosLidosEm : null };
}
