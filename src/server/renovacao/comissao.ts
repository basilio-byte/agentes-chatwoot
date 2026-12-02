import { pagouOCicloNovo, type CobrancaPaga } from "./fechamento";
import { loteAnteriorAoRetrato, loteChegou } from "./propagacao";
import { diferencaMensal } from "./regras";

/**
 * A comissão de renovação: quanto o financeiro ganha pelos contratos que
 * renovaram COM reajuste e foram pagos no mês.
 *
 * As regras são do Laércio (prints de 01 e 02/12/2026), conferidas contra a aba
 * de novembro da planilha "Relatório de Renovação de Contratos":
 *
 * - **A base é a diferença**: valor renovado menos o valor de antes do lote,
 *   POR MÊS (no plano anual, dividida por 12; no semestral, por 6) — a mesma
 *   conta de `diferencaMensal`, que a tela da leva já mostra.
 * - **Teto de R$ 500 por CONTRATO** (R$ 1.000 na unidade da One). Por contrato,
 *   não por cliente: quem tem dois contratos tem dois tetos.
 * - **Só conta o que foi PAGO, no mês do pagamento.** Inadimplência, churn e
 *   negativado não descontam nada: só deixam de somar.
 * - **A janela é das levas M−3 a M+1**: paga em dezembro pode ser a renovação
 *   de setembro que atrasou ou a de janeiro paga adiantada.
 * - **Divisão 50% Pedro, 50% Laércio.**
 *
 * Tudo aqui é puro e testado; a leitura do banco está em `comissao-consulta.ts`.
 *
 * ⚠ **Quatro critérios dependem de resposta do Laércio** (perguntas enviadas em
 * 02/12/2026), e cada um mora numa função só, para mudar sem mexer no resto:
 * o mês em que entra a renovação paga ANTES da leva (`mesDaComissao`), a fatura
 * antiga paga depois do lote (`pagouOCicloNovo` exige a venda no valor novo), a
 * troca de contrato (o contrato novo não tem "valor de antes" no retrato) e o
 * valor de antes quando houve renegociação no ano (`valorDeAntes`).
 */

/** Teto por contrato, em centavos, quando a unidade não tem um próprio. */
export const TETO_PADRAO_CENTAVOS = 50_000;

/**
 * Teto por unidade do Conexa, em centavos. ⚠ A One deve ter R$ 1.000, mas a
 * unidade dela ("One Oliveira") é INVISÍVEL ao token do sistema (só 3 e 4,
 * medido em 01/12/2026): nenhuma cobrança dela chega aqui. Quando o token
 * passar a enxergá-la, o id entra nesta tabela.
 */
export const TETO_POR_UNIDADE: Readonly<Record<number, number>> = {};

/** Quem recebe, e quanto de cada real. A última pessoa fica com o centavo que sobrar. */
export const DIVISAO: readonly { nome: string; parte: number }[] = [
  { nome: "Pedro", parte: 0.5 },
  { nome: "Laércio", parte: 0.5 },
];

/** A janela de levas: M−3 a M+1. */
export const LEVAS_ANTES = 3;
export const LEVAS_DEPOIS = 1;

/**
 * O primeiro mês que o sistema apura. Novembro/2026 foi fechado à mão: o
 * retrato só existe desde 10/11, e os pagamentos de outubro não estão todos em
 * `CobrancaFiscal`.
 */
export const PRIMEIRO_MES = "2026-11";

/**
 * Até quantos dias ANTES da fidelidade um reajuste ainda é deste ciclo, e até
 * quantos DEPOIS. Medido no retrato em 02/12/2026: os reajustes do ciclo caem de
 * 7 a 68 dias antes da fidelidade; os do ano anterior, a 288 ou mais. Sem esta
 * régua, um contrato cujo lote ainda não veio carregaria o reajuste do ano
 * passado, e o primeiro pagamento guardado contaria como renovação.
 */
export const DIAS_ANTES_DA_FIDELIDADE = 120;
export const DIAS_DEPOIS_DA_FIDELIDADE = 60;

/**
 * A venda do ciclo novo pode vir UM centavo abaixo do valor do contrato: o
 * Conexa arredonda diferente nos dois (medido em 02/12/2026: R$ 139,65 de venda
 * para um contrato de R$ 139,66, e R$ 143,27 para R$ 143,28). Sem a folga,
 * esses pagamentos iam para "conferir" como se fossem do ciclo anterior — que
 * fica uns 4% abaixo, longe de um centavo.
 */
export const TOLERANCIA_REAIS = 0.015;

export type ContratoDaComissao = {
  contratoId: number;
  clienteId: number;
  leva: string;
  fidelidade: string;
  plano: string | null;
  periodicidade: string | null;
  /** O valor que o retrato guardou (congelado no lote). */
  valorCentavos: number;
  /** O valor de agora. */
  valorAtualCentavos: number;
  reajusteDoRetrato: string | null;
  reajusteEm: string | null;
  reajustePct: number | null;
  reajusteIndice: string | null;
};

export type VendaDaCobranca = {
  id: number;
  contratoId: number | null;
  valorCentavos: number | null;
};

export type CobrancaDaComissao = {
  id: number;
  empresaId: number;
  clienteId: number;
  /** `contractual`, `loose`… */
  tipo: string | null;
  /** `AAAA-MM-DD`; nulo = não paga. */
  pagaEm: string | null;
  valorPagoCentavos: number | null;
  vendas: VendaDaCobranca[];
};

export type OrigemDoAnterior = "retrato" | "deduzido";

export type LinhaDaComissao = {
  contratoId: number;
  clienteId: number;
  leva: string;
  fidelidade: string;
  plano: string | null;
  periodicidade: string | null;
  anteriorCentavos: number;
  origemDoAnterior: OrigemDoAnterior;
  atualCentavos: number;
  reajusteEm: string;
  reajustePct: number | null;
  /** A diferença POR MÊS, em centavos. Negativa quando o valor caiu. */
  diferencaCentavos: number;
  comissaoCentavos: number;
  tetoCentavos: number;
  tetoAplicado: boolean;
  cobrancaId: number;
  pagaEm: string;
  empresaId: number;
};

export type ContratoPendente = {
  contratoId: number;
  clienteId: number;
  leva: string;
  fidelidade: string;
  plano: string | null;
  atualCentavos: number;
  reajusteEm: string;
  motivo: string;
};

export type ApuracaoDaComissao = {
  mes: string;
  levas: string[];
  linhas: LinhaDaComissao[];
  totalCentavos: number;
  divisao: { nome: string; centavos: number }[];
  /** Pago no mês, mas a conta não fecha sozinha: uma pessoa decide. */
  conferir: ContratoPendente[];
  /** Reajustado e ainda sem o pagamento do ciclo novo. */
  aguardando: ContratoPendente[];
  /** Renovações pagas em outro mês (contam lá). */
  pagosEmOutroMes: number;
  /** Contratos da janela cujo lote deste ciclo ainda não veio. */
  semReajusteDoCiclo: number;
};

/** Inteiro do JSON gravado, ou nulo (`""`, `null` e fração não são inteiros). */
export function inteiro(v: unknown) {
  const n = Number(v);
  return v !== null && v !== "" && Number.isInteger(n) ? n : null;
}

/**
 * As vendas gravadas em `CobrancaFiscal.itens` (o `ItemClassificado` das notas
 * fiscais), só com o que a comissão usa: o id da venda, o contrato e o valor.
 */
export function vendasGravadas(itens: unknown): VendaDaCobranca[] {
  if (!Array.isArray(itens)) return [];
  const vendas: VendaDaCobranca[] = [];
  for (const bruto of itens as { id?: unknown; contratoId?: unknown; valorCentavos?: unknown }[]) {
    const id = inteiro(bruto?.id);
    if (id === null) continue;
    vendas.push({ id, contratoId: inteiro(bruto.contratoId), valorCentavos: inteiro(bruto.valorCentavos) });
  }
  return vendas;
}

/** `AAAA-MM` somado de `n` meses. */
export function somarMeses(mes: string, n: number) {
  const [ano, m] = mes.split("-").map(Number);
  const d = new Date(Date.UTC(ano, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** As levas que podem ter renovação paga no mês: M−3 a M+1. */
export function levasDaComissao(mes: string) {
  const levas: string[] = [];
  for (let i = -LEVAS_ANTES; i <= LEVAS_DEPOIS; i++) levas.push(somarMeses(mes, i));
  return levas;
}

/** Os meses que a tela oferece: de `PRIMEIRO_MES` até o de hoje, o mais recente primeiro. */
export function mesesDaComissao(hoje: string) {
  const atual = hoje.slice(0, 7);
  const meses: string[] = [];
  for (let m = atual; m >= PRIMEIRO_MES; m = somarMeses(m, -1)) meses.push(m);
  return meses.length ? meses : [PRIMEIRO_MES];
}

/**
 * Em que mês a renovação paga entra: o do PAGAMENTO. ⏳ Pergunta 1 ao Laércio
 * (02/12/2026): a leva de novembro paga em outubro entra em outubro (adiantada)
 * ou em novembro? Se for na leva, é aqui que muda.
 */
export function mesDaComissao(pagaEm: string) {
  return pagaEm.slice(0, 7);
}

function diasEntre(de: string, ate: string) {
  const [a1, m1, d1] = de.split("-").map(Number);
  const [a2, m2, d2] = ate.split("-").map(Number);
  return Math.round((Date.UTC(a2, m2 - 1, d2) - Date.UTC(a1, m1 - 1, d1)) / 86_400_000);
}

/** O reajuste de agora é o DESTE ciclo (e não o do ano passado)? */
export function reajusteDoCiclo(c: Pick<ContratoDaComissao, "reajusteEm" | "fidelidade">) {
  if (!c.reajusteEm || !c.fidelidade) return false;
  const antes = diasEntre(c.reajusteEm, c.fidelidade);
  return antes <= DIAS_ANTES_DA_FIDELIDADE && antes >= -DIAS_DEPOIS_DA_FIDELIDADE;
}

/**
 * O valor de antes do lote deste ciclo.
 *
 * - O retrato CONGELADO no lote é o valor exato da véspera (`loteChegou`).
 * - Quando o lote veio antes de o retrato existir (a leva de novembro/2026), o
 *   valor de antes é CALCULADO do percentual (valor ÷ (1 + %)), a mesma conta
 *   da aba da leva (`valorAnterior`).
 *
 * ⚠ A propagação exige que a ida e volta feche no centavo (`comValorDeduzido`),
 * porque compara o resultado com o valor escrito na tarefa. Aqui essa exigência
 * não protege nada — o erro máximo é de um centavo — e jogava para "conferir"
 * contratos pagos em que o Conexa arredondou diferente (3 em novembro/2026).
 *
 * ⏳ Pergunta 4 ao Laércio: quando o contrato foi renegociado no ano, o "de
 * antes" é o da véspera do lote (é o que esta função dá) ou o de um ano atrás?
 */
export function valorDeAntes(
  c: ContratoDaComissao,
): { centavos: number; origem: OrigemDoAnterior } | { motivo: string } {
  if (!reajusteDoCiclo(c)) return { motivo: "o lote de reajuste deste ciclo ainda não veio" };
  if (loteChegou(c)) return { centavos: c.valorCentavos, origem: "retrato" };
  if (loteAnteriorAoRetrato(c)) {
    const centavos = Math.round(c.valorAtualCentavos / (1 + (c.reajustePct as number) / 100));
    if (centavos > 0) return { centavos, origem: "deduzido" };
  }
  return { motivo: "sem o valor de antes do reajuste (nem retrato de antes do lote, nem percentual)" };
}

/** O teto do contrato, pela unidade da cobrança que pagou. */
export function tetoDaUnidade(empresaId: number) {
  return TETO_POR_UNIDADE[empresaId] ?? TETO_PADRAO_CENTAVOS;
}

/** A comissão de um contrato: a diferença por mês, nunca negativa, até o teto. */
export function comissaoDoContrato(diferencaCentavos: number, tetoCentavos: number) {
  return Math.min(Math.max(diferencaCentavos, 0), tetoCentavos);
}

/** A parte de cada pessoa; a última fica com o centavo que sobrar. */
export function dividir(totalCentavos: number, divisao = DIVISAO) {
  let restante = totalCentavos;
  return divisao.map((p, i) => {
    const centavos = i === divisao.length - 1 ? restante : Math.round(totalCentavos * p.parte);
    restante -= centavos;
    return { nome: p.nome, centavos };
  });
}

/**
 * O contrato já teve o ciclo novo pago? A MESMA régua do fechamento no
 * pagamento (`pagouOCicloNovo`): a cobrança paga depois do lote, com a venda
 * DESTE contrato no valor reajustado, pagando pelo menos esse valor.
 *
 * ⏳ Pergunta 2 ao Laércio: o cliente que pagou depois do lote uma fatura ANTIGA
 * (venda no valor de antes) ainda não conta — conta quando pagar a primeira no
 * valor novo. É o que esta régua faz.
 */
export function pagamentoDoCiclo(c: ContratoDaComissao, cobrancas: CobrancaDaComissao[]) {
  const vendasDoContrato = new Map<number, number | null>();
  const pagas: CobrancaPaga[] = [];
  for (const cob of cobrancas) {
    if (cob.clienteId !== c.clienteId || !cob.pagaEm) continue;
    pagas.push({
      id: cob.id,
      pagaEm: cob.pagaEm,
      valorPago: cob.valorPagoCentavos == null ? null : cob.valorPagoCentavos / 100,
      vendas: cob.vendas.map((v) => v.id),
    });
    for (const v of cob.vendas) {
      if (v.contratoId === c.contratoId) {
        vendasDoContrato.set(v.id, v.valorCentavos == null ? null : v.valorCentavos / 100);
      }
    }
  }
  return pagouOCicloNovo({
    reajusteEm: c.reajusteEm as string,
    valorDoContrato: c.valorAtualCentavos / 100,
    cobrancas: pagas,
    vendasDoContrato,
    tolerancia: TOLERANCIA_REAIS,
  });
}

/**
 * O cliente pagou no mês, depois do lote, uma cobrança que PODE ser a
 * renovação deste contrato e não provou: ou ela traz a venda dele (no valor de
 * antes, ou sem valor legível), ou é contratual e não traz venda de contrato
 * nenhum (itens não lidos). Cobrança só de OUTROS contratos não é pista.
 */
export function pistasDePagamento(
  c: ContratoDaComissao,
  cobrancas: CobrancaDaComissao[],
  mes: string,
) {
  return cobrancas.filter((cob) => {
    if (cob.clienteId !== c.clienteId || !cob.pagaEm) return false;
    if (mesDaComissao(cob.pagaEm) !== mes || cob.pagaEm < (c.reajusteEm ?? "")) return false;
    if (cob.vendas.some((v) => v.contratoId === c.contratoId)) return true;
    const temContrato = cob.vendas.some((v) => v.contratoId !== null);
    return (cob.tipo ?? "").toLowerCase() === "contractual" && !temContrato;
  });
}

function pendente(c: ContratoDaComissao, motivo: string): ContratoPendente {
  return {
    contratoId: c.contratoId,
    clienteId: c.clienteId,
    leva: c.leva,
    fidelidade: c.fidelidade,
    plano: c.plano,
    atualCentavos: c.valorAtualCentavos,
    reajusteEm: c.reajusteEm as string,
    motivo,
  };
}

function dia(iso: string) {
  const [a, m, d] = iso.split("-");
  return `${d}/${m}/${a}`;
}

/** A apuração do mês: o que conta, o que uma pessoa confere e o que ainda não foi pago. */
export function apurarComissao(entrada: {
  mes: string;
  contratos: ContratoDaComissao[];
  cobrancas: CobrancaDaComissao[];
}): ApuracaoDaComissao {
  const { mes, cobrancas } = entrada;
  const levas = levasDaComissao(mes);
  const naJanela = entrada.contratos.filter((c) => levas.includes(c.leva));

  const linhas: LinhaDaComissao[] = [];
  const conferir: ContratoPendente[] = [];
  const aguardando: ContratoPendente[] = [];
  let pagosEmOutroMes = 0;
  let semReajusteDoCiclo = 0;
  const empresaDa = new Map(cobrancas.map((c) => [c.id, c.empresaId]));

  for (const c of naJanela) {
    // Contrato de R$ 0 (cortesia, plano antigo zerado) não renova nada.
    if (c.valorAtualCentavos <= 0) continue;
    if (!reajusteDoCiclo(c)) {
      semReajusteDoCiclo++;
      continue;
    }

    const pagamento = pagamentoDoCiclo(c, cobrancas);
    if (!pagamento.pagou) {
      const pistas = pistasDePagamento(c, cobrancas, mes);
      if (pistas.length) {
        const ids = pistas.map((p) => p.id).join(", ");
        conferir.push(pendente(c, `o cliente pagou no mês (cobrança ${ids}), mas ${pagamento.motivo}`));
      } else {
        aguardando.push(pendente(c, pagamento.motivo));
      }
      continue;
    }

    const { evidencia } = pagamento;
    if (mesDaComissao(evidencia.pagaEm) !== mes) {
      pagosEmOutroMes++;
      continue;
    }

    const antes = valorDeAntes(c);
    if ("motivo" in antes) {
      conferir.push(pendente(c, `pago em ${dia(evidencia.pagaEm)} (cobrança ${evidencia.cobrancaId}), mas ${antes.motivo}`));
      continue;
    }

    const diferencaCentavos = Math.round(
      diferencaMensal(antes.centavos, c.valorAtualCentavos, c.periodicidade),
    );
    const empresaId = empresaDa.get(evidencia.cobrancaId) ?? 0;
    const tetoCentavos = tetoDaUnidade(empresaId);
    const comissaoCentavos = comissaoDoContrato(diferencaCentavos, tetoCentavos);

    linhas.push({
      contratoId: c.contratoId,
      clienteId: c.clienteId,
      leva: c.leva,
      fidelidade: c.fidelidade,
      plano: c.plano,
      periodicidade: c.periodicidade,
      anteriorCentavos: antes.centavos,
      origemDoAnterior: antes.origem,
      atualCentavos: c.valorAtualCentavos,
      reajusteEm: c.reajusteEm as string,
      reajustePct: c.reajustePct,
      diferencaCentavos,
      comissaoCentavos,
      tetoCentavos,
      tetoAplicado: diferencaCentavos > tetoCentavos,
      cobrancaId: evidencia.cobrancaId,
      pagaEm: evidencia.pagaEm,
      empresaId,
    });
  }

  linhas.sort((a, b) => a.pagaEm.localeCompare(b.pagaEm) || a.clienteId - b.clienteId || a.contratoId - b.contratoId);
  const porLeva = (a: ContratoPendente, b: ContratoPendente) =>
    a.fidelidade.localeCompare(b.fidelidade) || a.clienteId - b.clienteId;
  conferir.sort(porLeva);
  aguardando.sort(porLeva);

  const totalCentavos = linhas.reduce((s, l) => s + l.comissaoCentavos, 0);
  return {
    mes,
    levas,
    linhas,
    totalCentavos,
    divisao: dividir(totalCentavos),
    conferir,
    aguardando,
    pagosEmOutroMes,
    semReajusteDoCiclo,
  };
}
