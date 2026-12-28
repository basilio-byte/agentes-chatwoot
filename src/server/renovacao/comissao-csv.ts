import type { ApuracaoDaComissao, ContratoPendente, LinhaDaComissao } from "./comissao";

/**
 * A planilha da comissão de renovação do mês — no formato da aba de novembro do
 * "Relatório de Renovação de Contratos", para o Laércio conferir lado a lado.
 *
 * Mesmas escolhas do CSV de `/consumo` e da conferência de datas: `;` de
 * separador e vírgula no decimal (Excel em português), CRLF e BOM.
 *
 * Uma tabela só, com a SITUAÇÃO na primeira coluna: o que conta, o que uma
 * pessoa confere e o que ainda não foi pago. O total e a divisão vão no fim,
 * depois de uma linha em branco.
 */

export const ROTULO_DA_PERIODICIDADE: Record<string, string> = {
  monthly: "Mensal",
  bimonthly: "Bimestral",
  quarterly: "Trimestral",
  semester: "Semestral",
  yearly: "Anual",
};

const COLUNAS = [
  "Situação",
  "Cliente",
  "Nº do cliente (Conexa)",
  "Contrato",
  "Contrato anterior (troca)",
  "Plano",
  "Leva",
  "Periodicidade",
  "Valor anterior",
  "Origem do valor anterior",
  "Valor renovado",
  "Diferença por mês",
  "Comissão",
  "Teto aplicado",
  "Cobrança",
  "Paga em",
  "Observação",
];

const ORIGEM: Record<LinhaDaComissao["origemDoAnterior"], string> = {
  fatura: "Fatura anterior ao reajuste",
  retrato: "Retrato (véspera do lote)",
  deduzido: "Calculado do percentual",
  troca: "Contrato anterior (troca de contrato)",
};

function celula(valor: string) {
  return /[;"\n\r]/.test(valor) ? `"${valor.replace(/"/g, '""')}"` : valor;
}

function reais(centavos: number | null | undefined) {
  return centavos == null ? "" : (centavos / 100).toFixed(2).replace(".", ",");
}

function periodicidade(p: string | null) {
  return p ? (ROTULO_DA_PERIODICIDADE[p.toLowerCase()] ?? p) : "";
}

export function comissaoParaCsv(
  apuracao: ApuracaoDaComissao,
  nomes: Record<number, string> = {},
): string {
  const conta = (l: LinhaDaComissao) => [
    "Conta",
    nomes[l.contratoId] ?? "",
    String(l.clienteId),
    String(l.contratoId),
    l.contratoAnteriorId === null ? "" : String(l.contratoAnteriorId),
    l.plano ?? "",
    l.leva,
    periodicidade(l.periodicidade),
    reais(l.anteriorCentavos),
    l.cobrancaAnteriorId === null
      ? ORIGEM[l.origemDoAnterior]
      : `${ORIGEM[l.origemDoAnterior]} (cobrança ${l.cobrancaAnteriorId})`,
    reais(l.atualCentavos),
    reais(l.diferencaCentavos),
    reais(l.comissaoCentavos),
    l.tetoAplicado ? "Sim" : "Não",
    String(l.cobrancaId),
    l.pagaEm,
    l.pagoPorNegociacao
      ? "Paga dentro de uma negociação à vista, que lista a fatura do contrato no valor renovado"
      : l.pagoSemVenda
        ? "Paga por cobrança sem venda ligada, no valor exato do contrato renovado"
        : "",
  ];

  const pendente = (situacao: string) => (p: ContratoPendente) => [
    situacao,
    nomes[p.contratoId] ?? "",
    String(p.clienteId),
    String(p.contratoId),
    "",
    p.plano ?? "",
    p.leva ?? "",
    "",
    "",
    "",
    reais(p.atualCentavos),
    "",
    "",
    "",
    "",
    "",
    p.motivo.replace(/\s+/g, " ").trim(),
  ];

  const linhas = [
    ...apuracao.linhas.map(conta),
    ...apuracao.conferir.map(pendente("Conferir")),
    ...apuracao.aguardando.map(pendente("Aguardando pagamento")),
  ];

  const vazio = COLUNAS.map(() => "");
  const resumo = (rotulo: string, centavos: number) => {
    const linha = [...vazio];
    linha[0] = rotulo;
    linha[COLUNAS.indexOf("Comissão")] = reais(centavos);
    return linha;
  };

  const corpo = [
    COLUNAS,
    ...linhas,
    vazio,
    resumo("Total", apuracao.totalCentavos),
    ...apuracao.divisao.map((p) => resumo(p.nome, p.centavos)),
  ].map((l) => l.map(celula).join(";"));

  return `﻿${corpo.join("\r\n")}\r\n`;
}

/** `comissao-de-renovacao-2026-12.csv`. */
export function nomeDaPlanilhaDaComissao(mes: string) {
  return `comissao-de-renovacao-${mes}.csv`;
}
