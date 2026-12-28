import { pagouOCicloNovo, type CobrancaPaga } from "./fechamento";
import { loteAnteriorAoRetrato, loteChegou } from "./propagacao";
import { diferencaMensal, MESES_POR_PERIODICIDADE } from "./regras";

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
 * - **Teto de R$ 500 por CONTRATO** (R$ 1.000 no plano da One, pelo nome dele:
 *   `tetoDoPlano`). Por contrato, não por cliente: quem tem dois contratos tem
 *   dois tetos.
 * - **Só conta o que foi PAGO, no mês do pagamento.** Inadimplência, churn e
 *   negativado não descontam nada: só deixam de somar.
 * - **A janela é das levas M−3 a M+1**: paga em dezembro pode ser a renovação
 *   de setembro que atrasou ou a de janeiro paga adiantada.
 * - **Divisão 50% Pedro, 50% Laércio.**
 *
 * Tudo aqui é puro e testado; a leitura do banco está em `comissao-consulta.ts`.
 *
 * **As quatro respostas do Laércio (02/12/2026)**, cada uma numa função:
 * - a renovação paga ANTES do mês da leva entra no mês do PAGAMENTO
 *   (`mesDaComissao`): "teoricamente em outubro";
 * - a fatura ANTIGA paga depois do lote não é renovação: "realmente ele não
 *   renovou" — fica em "aguardando", não em "conferir" (`pistasDePagamento`);
 * - TROCA de contrato conta como renovação: "conta como tal" (`trocasDoMes`);
 * - o valor de antes é o da FATURA ANTERIOR (`valorDeAntes`, resposta de
 *   10/12/2026 sobre o 1858): "pegar a diferença entre o valor de fatura
 *   anterior e o atual". Eu tinha lido o "ajustado" de 02/12 como "a véspera do
 *   lote", e não era.
 *
 * E a cobrança SEM venda ligada no valor exato do contrato renovado é o
 * pagamento dele (`pagamentoPeloValor`, o 2125 em dezembro/2026).
 *
 * **A negociação à vista que lista a fatura do ciclo novo também é** (28/12/2026,
 * o (5223): "ela renovou dentro de uma negociação que eu fiz onde ela pagou o
 * valor de renovação junto de valores em atraso" — `renovacaoNaNegociacao`).
 *
 * **Os dois "a conferir" de dezembro/2026 (15/12), confirmados pelo Laércio,
 * viraram regra:** o cliente sem nota automática passou a ter as vendas da
 * cobrança paga lidas (`leVendasMesmoFora`, nas notas fiscais) — a Casa 3 entra
 * sozinha —, e a negociação de atrasados do ciclo anterior deixou de ser pista
 * (`podeSerARenovacao`) — o 3971 fica em "aguardando".
 */

/** Teto por contrato, em centavos, quando a unidade não tem um próprio. */
export const TETO_PADRAO_CENTAVOS = 50_000;

/** Teto por contrato da One, em centavos: R$ 1.000, regra do Laércio. */
export const TETO_DA_ONE_CENTAVOS = 100_000;

/**
 * A marca que o Conexa põe no nome de todo plano da One: "Loja 29 - Shopping
 * Seaway (ONE Empreendimentos) - mensal". Comparada sem acento, caixa nem espaço
 * repetido (`nomeDoPlano`).
 */
export const MARCA_DA_ONE = "(ONE Empreendimentos)";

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
 * Na pista de troca FORA da renovação (`trocasForaDaJanela`): até quantos dias
 * depois do último pagamento do contrato que acabou o primeiro pagamento do novo
 * ainda sugere troca. Medido em 02/12/2026: o 2190 levou 24 dias.
 */
export const DIAS_PARA_TROCA = 75;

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
  /** O nome do produto/plano na venda — o único lugar onde o contrato que acabou ainda tem nome. */
  nome?: string | null;
};

/** Um contrato ativo hoje no Conexa, da foto diária da conferência de datas. */
export type ContratoAtivo = {
  contratoId: number;
  clienteId: number;
  plano: string | null;
  valorCentavos: number | null;
  fidelidade: string | null;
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
  /** O valor da cobrança, sem juros nem multa. Nulo = não lido. */
  valorCentavos?: number | null;
  /**
   * A cobrança não tem venda NENHUMA no Conexa (`vendasIds` vazio): foi criada
   * à mão, sem produto. Diferente de "tem vendas que não foram lidas".
   */
  semVendaLigada?: boolean;
  vendas: VendaDaCobranca[];
  /**
   * Na cobrança de NEGOCIAÇÃO de atrasados, as cobranças que ela paga, pela
   * observação do Conexa (`lerNegociacao`, nas notas fiscais). Ausente ou nula =
   * não é negociação, ou a linha ainda não foi completada.
   */
  negociacao?: CobrancaNegociadaDaComissao[] | null;
  /**
   * A negociação é de UMA parcela só (`parcela 1 de 1`): paga à vista, ela
   * quita tudo o que lista. Ausente ou falso = parcelada, ou não se sabe: o
   * pagamento da primeira parcela não diz qual das cobranças listadas quitou.
   */
  negociacaoAVista?: boolean;
};

export type CobrancaNegociadaDaComissao = {
  /** `AAAA-MM-DD`. */
  vencimento: string | null;
  valorCentavos: number | null;
};

/**
 * De onde saiu o valor de antes: a fatura anterior ao reajuste, o retrato do
 * lote, o percentual, ou o contrato trocado.
 */
export type OrigemDoAnterior = "fatura" | "retrato" | "deduzido" | "troca";

export type LinhaDaComissao = {
  contratoId: number;
  clienteId: number;
  /** Na troca, a leva do contrato que acabou: é a renovação dele que virou o contrato novo. */
  leva: string;
  /** Nula no contrato novo da troca que não tem fidelidade no Conexa. */
  fidelidade: string | null;
  plano: string | null;
  periodicidade: string | null;
  anteriorCentavos: number;
  origemDoAnterior: OrigemDoAnterior;
  /** Com a origem "fatura": a cobrança de onde saiu o valor de antes. */
  cobrancaAnteriorId: number | null;
  /** Na troca: o contrato que acabou, e o plano dele. */
  contratoAnteriorId: number | null;
  planoAnterior: string | null;
  atualCentavos: number;
  /** Nulo na troca de contrato. */
  reajusteEm: string | null;
  reajustePct: number | null;
  /** A diferença POR MÊS, em centavos. Negativa quando o valor caiu. */
  diferencaCentavos: number;
  comissaoCentavos: number;
  tetoCentavos: number;
  tetoAplicado: boolean;
  cobrancaId: number;
  pagaEm: string;
  /**
   * A cobrança que pagou não tem venda ligada: o pagamento foi reconhecido pelo
   * valor exato do contrato renovado (`pagamentoPeloValor`).
   */
  pagoSemVenda: boolean;
  /**
   * Quem pagou foi uma NEGOCIAÇÃO à vista que lista a fatura do ciclo novo, no
   * valor renovado, junto com cobranças em atraso (`renovacaoNaNegociacao`, o
   * (5223) em dezembro/2026). Sempre vem com `pagoSemVenda`.
   */
  pagoPorNegociacao: boolean;
  empresaId: number;
};

export type ContratoPendente = {
  contratoId: number;
  clienteId: number;
  leva: string | null;
  fidelidade: string | null;
  plano: string | null;
  atualCentavos: number;
  reajusteEm: string | null;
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
  for (const bruto of itens as { id?: unknown; contratoId?: unknown; valorCentavos?: unknown; nome?: unknown }[]) {
    const id = inteiro(bruto?.id);
    if (id === null) continue;
    vendas.push({
      id,
      contratoId: inteiro(bruto.contratoId),
      valorCentavos: inteiro(bruto.valorCentavos),
      nome: typeof bruto.nome === "string" ? bruto.nome : null,
    });
  }
  return vendas;
}

/**
 * As cobranças que uma negociação paga, do JSON gravado em
 * `CobrancaFiscal.cobranca.negociacao`. Nula quando não é negociação (ou a linha
 * ainda não foi completada).
 */
export function negociacaoGravada(valor: unknown): CobrancaNegociadaDaComissao[] | null {
  if (!valor || typeof valor !== "object") return null;
  const lista = (valor as { cobrancas?: unknown }).cobrancas;
  if (!Array.isArray(lista)) return null;
  return lista.map((bruto) => {
    const c = (bruto ?? {}) as { vencimento?: unknown; valorCentavos?: unknown };
    const vencimento =
      typeof c.vencimento === "string" && /^\d{4}-\d{2}-\d{2}$/.test(c.vencimento) ? c.vencimento : null;
    return { vencimento, valorCentavos: inteiro(c.valorCentavos) };
  });
}

/**
 * A negociação gravada é de uma parcela só (`parcela 1 de 1`)? Só então pagá-la
 * quita todas as cobranças que ela lista. Sem o número da parcela, ou com mais
 * de uma, é falso: na dúvida, a pessoa decide.
 */
export function negociacaoDeUmaParcela(valor: unknown): boolean {
  if (!valor || typeof valor !== "object") return false;
  const n = valor as { parcela?: unknown; deParcelas?: unknown };
  return inteiro(n.parcela) === 1 && inteiro(n.deParcelas) === 1;
}

/**
 * A negociação paga à vista a FATURA DO CICLO NOVO deste contrato, junto com
 * atrasados? Sim quando uma das cobranças que ela lista vence a partir do
 * reajuste e está no valor renovado (com a folga de um centavo).
 *
 * Foi o (5223) em 28/12/2026: a negociação 36061 listava cinco mensalidades de
 * R$ 99,90 vencidas de julho a novembro e a de R$ 104,72 vencida em 28/12, e
 * entrou em "a conferir" porque não traz venda de contrato nenhuma. O Laércio:
 * "ela renovou dentro de uma negociação que eu fiz onde ela pagou o valor de
 * renovação junto de valores em atraso". Era a decisão que a regra de 15/12
 * deixava para uma pessoa (a negociação que inclui uma cobrança vencida DEPOIS
 * do reajuste).
 *
 * ⚠ Só à vista (`negociacaoAVista`): na negociação parcelada, a parcela paga
 * não diz qual das cobranças listadas ela quitou. ⚠ E só quando as linhas são
 * legíveis: vencimento e valor ausentes não provam nada.
 */
export function renovacaoNaNegociacao(
  c: Pick<ContratoDaComissao, "reajusteEm" | "valorAtualCentavos">,
  cob: Pick<CobrancaDaComissao, "negociacao" | "negociacaoAVista" | "pagaEm">,
): boolean {
  if (cob.negociacaoAVista !== true || !c.reajusteEm || !cob.pagaEm) return false;
  if (cob.pagaEm < c.reajusteEm) return false;
  return (cob.negociacao ?? []).some(
    (n) =>
      n.vencimento !== null &&
      n.valorCentavos !== null &&
      n.vencimento >= (c.reajusteEm as string) &&
      Math.abs(n.valorCentavos - c.valorAtualCentavos) <= 1,
  );
}

/**
 * A cobrança PODE ser o pagamento da renovação deste contrato? Só a negociação
 * de atrasados responde "não": quando TODAS as cobranças que ela paga venceram
 * antes do reajuste e nenhuma está no valor reajustado, ela paga o ciclo
 * anterior. Foi o 3971 em dezembro/2026 — a negociação 34902 pagava quatro
 * mensalidades de R$ 113,86 vencidas de janeiro a 22/11, e o reajuste foi em
 * 24/11 —, que ia para "a conferir" e o Laércio respondeu "não foi renovação".
 *
 * Na dúvida, "pode": negociação sem nenhuma cobrança legível, ou com alguma sem
 * vencimento ou sem valor, continua sendo pista. Cobrança que não é negociação
 * não passa por aqui.
 */
export function podeSerARenovacao(
  c: Pick<ContratoDaComissao, "reajusteEm" | "valorAtualCentavos">,
  cob: Pick<CobrancaDaComissao, "negociacao">,
): boolean {
  const negociadas = cob.negociacao;
  if (!negociadas || !negociadas.length) return true;
  return negociadas.some(
    (n) =>
      n.vencimento === null ||
      n.valorCentavos === null ||
      !c.reajusteEm ||
      n.vencimento >= c.reajusteEm ||
      Math.abs(n.valorCentavos - c.valorAtualCentavos) <= 1,
  );
}

/**
 * As negociações de atrasados pagas no mês que NÃO são a renovação
 * (`podeSerARenovacao`): entram no motivo de "aguardando", para quem lê saber
 * por que o pagamento do cliente não contou.
 */
export function negociacoesDeAtrasados(
  c: ContratoDaComissao,
  cobrancas: CobrancaDaComissao[],
  mes: string,
) {
  return cobrancas.filter(
    (cob) =>
      cob.clienteId === c.clienteId &&
      !!cob.pagaEm &&
      mesDaComissao(cob.pagaEm) === mes &&
      cob.pagaEm >= (c.reajusteEm ?? "") &&
      cob.semVendaLigada === true &&
      !!cob.negociacao?.length &&
      !podeSerARenovacao(c, cob),
  );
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
 * Em que mês a renovação paga entra: o do PAGAMENTO, também quando foi paga
 * antes do mês da leva. Resposta do Laércio (02/12/2026) à leva de novembro paga
 * em outubro: "teoricamente em outubro".
 */
export function mesDaComissao(pagaEm: string) {
  return pagaEm.slice(0, 7);
}

function diasEntre(de: string, ate: string) {
  const [a1, m1, d1] = de.split("-").map(Number);
  const [a2, m2, d2] = ate.split("-").map(Number);
  return Math.round((Date.UTC(a2, m2 - 1, d2) - Date.UTC(a1, m1 - 1, d1)) / 86_400_000);
}

/** `AAAA-MM-DD` somado de `n` dias. */
export function somarDias(diaIso: string, n: number) {
  const [a, m, d] = diaIso.split("-").map(Number);
  return new Date(Date.UTC(a, m - 1, d + n)).toISOString().slice(0, 10);
}

/** O reajuste de agora é o DESTE ciclo (e não o do ano passado)? */
export function reajusteDoCiclo(c: Pick<ContratoDaComissao, "reajusteEm" | "fidelidade">) {
  if (!c.reajusteEm || !c.fidelidade) return false;
  const antes = diasEntre(c.reajusteEm, c.fidelidade);
  return antes <= DIAS_ANTES_DA_FIDELIDADE && antes >= -DIAS_DEPOIS_DA_FIDELIDADE;
}

/**
 * A FATURA ANTERIOR ao reajuste: a última cobrança paga ANTES do lote deste
 * ciclo que traz a venda deste contrato. O valor é o da venda dele nela (com
 * mais de uma venda do contrato na mesma cobrança, só se todas tiverem o mesmo
 * valor).
 *
 * "Antes do lote" é pela data do pagamento, e é de propósito: a fatura gerada
 * antes do lote e paga depois dele também é do ciclo anterior, mas a régua do
 * pagamento é que separa, sem depender de quando cada cobrança foi gerada. O
 * preço é olhar uma fatura mais para trás, que tem o mesmo valor a não ser que o
 * contrato tenha mudado entre as duas.
 *
 * Nula quando não há (as cobranças só são guardadas desde 05/10/2026: no plano
 * anual, a fatura de um ano atrás não está aqui até outubro/2027), ou quando a
 * mais recente não tem um valor só e legível, maior que zero: aí vale o retrato,
 * e não uma fatura mais velha.
 */
export function faturaAnterior(
  c: Pick<ContratoDaComissao, "contratoId" | "clienteId" | "reajusteEm">,
  cobrancas: CobrancaDaComissao[],
): { centavos: number; cobrancaId: number } | null {
  if (!c.reajusteEm) return null;
  let ultima: CobrancaDaComissao | null = null;
  for (const cob of cobrancas) {
    if (cob.clienteId !== c.clienteId || !cob.pagaEm || cob.pagaEm >= c.reajusteEm) continue;
    if (!cob.vendas.some((v) => v.contratoId === c.contratoId)) continue;
    if (
      ultima &&
      (cob.pagaEm < (ultima.pagaEm as string) || (cob.pagaEm === ultima.pagaEm && cob.id < ultima.id))
    ) {
      continue;
    }
    ultima = cob;
  }
  if (!ultima) return null;
  const valores = new Set(
    ultima.vendas.filter((v) => v.contratoId === c.contratoId).map((v) => v.valorCentavos),
  );
  const [valor] = [...valores];
  if (valores.size !== 1 || valor === null || valor <= 0) return null;
  return { centavos: valor, cobrancaId: ultima.id };
}

/**
 * O valor da véspera do lote, sem olhar fatura: o retrato congelado, ou o
 * calculado do percentual. É o que a tela da leva mostra como "Valor Anterior".
 */
function valorDaVesperaDoLote(c: ContratoDaComissao): number | null {
  if (loteChegou(c)) return c.valorCentavos;
  if (loteAnteriorAoRetrato(c)) {
    const centavos = Math.round(c.valorAtualCentavos / (1 + (c.reajustePct as number) / 100));
    if (centavos > 0) return centavos;
  }
  return null;
}

/**
 * O valor de antes deste ciclo, na ordem:
 *
 * 1. **A fatura anterior ao lote** (`faturaAnterior`). Resposta do Laércio em
 *    10/12/2026 sobre o 1858: "pegar a diferença entre o valor de fatura
 *    anterior e o atual". Ela e a véspera do lote só divergem quando o contrato
 *    mudou de valor entre a última fatura e o lote — que é a renovação
 *    negociada: a sala do 1858 foi faturada a R$ 4.000 em outubro, passou a
 *    R$ 5.800 antes do lote e a R$ 6.065,64 com o IPCA. Pela véspera, a
 *    diferença seria só o IPCA.
 * 2. O retrato CONGELADO no lote (`loteChegou`), quando a fatura anterior não
 *    está guardada.
 * 3. Com o lote anterior ao retrato (a leva de novembro/2026), o valor
 *    CALCULADO do percentual (valor ÷ (1 + %)), a mesma conta da aba da leva.
 *
 * ⚠ A propagação exige que a ida e volta feche no centavo (`comValorDeduzido`),
 * porque compara o resultado com o valor escrito na tarefa. Aqui essa exigência
 * não protege nada — o erro máximo é de um centavo — e jogava para "conferir"
 * contratos pagos em que o Conexa arredondou diferente (3 em novembro/2026).
 */
export function valorDeAntes(
  c: ContratoDaComissao,
  cobrancas: CobrancaDaComissao[] = [],
):
  | { centavos: number; origem: OrigemDoAnterior; cobrancaAnteriorId: number | null }
  | { motivo: string } {
  if (!reajusteDoCiclo(c)) return { motivo: "o lote de reajuste deste ciclo ainda não veio" };
  const fatura = faturaAnterior(c, cobrancas);
  if (fatura) return { centavos: fatura.centavos, origem: "fatura", cobrancaAnteriorId: fatura.cobrancaId };
  const vespera = valorDaVesperaDoLote(c);
  if (vespera !== null) {
    return { centavos: vespera, origem: loteChegou(c) ? "retrato" : "deduzido", cobrancaAnteriorId: null };
  }
  return { motivo: "sem o valor de antes do reajuste (nem fatura anterior, nem retrato de antes do lote, nem percentual)" };
}

/** O plano é da One? O nome dele traz "(ONE Empreendimentos)". */
export function ehPlanoDaOne(plano: string | null | undefined) {
  return nomeDoPlano(plano).includes(nomeDoPlano(MARCA_DA_ONE));
}

/**
 * O teto do contrato, pelo NOME DO PLANO: R$ 1.000 no da One, R$ 500 em qualquer
 * outro.
 *
 * ⚠ Não é pela unidade do Conexa, e foi assim até 18/12/2026. A One tem unidade
 * própria (a 5), mas a Duda está transferindo as salas privativas da Seahub para
 * ela — a partir de janeiro, todas — e elas mantêm o nome do plano ("Contrato:
 * Sala 08 - Loja 14 Mensal"). Pela unidade, essas salas passariam a render teto
 * de R$ 1.000, e o Laércio quer R$ 500: "Todos relativo a Salas Privativas" e
 * "Vão manter o nome" foram as respostas dele. Foi ele quem apontou a saída ("todos
 * os planos da One têm '(ONE Empreendimentos)' no nome"). Nome sem plano (nulo)
 * cai no teto da Seahub.
 */
export function tetoDoPlano(plano: string | null | undefined) {
  return ehPlanoDaOne(plano) ? TETO_DA_ONE_CENTAVOS : TETO_PADRAO_CENTAVOS;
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
 * DESTE contrato no valor reajustado, pagando pelo menos esse valor. A fatura
 * ANTIGA paga depois do lote não conta (ver `pistasDePagamento`).
 */
export function pagamentoDoCiclo(
  c: Pick<ContratoDaComissao, "contratoId" | "clienteId" | "reajusteEm" | "valorAtualCentavos">,
  cobrancas: CobrancaDaComissao[],
) {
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
  });
}

/**
 * O cliente pagou no mês, depois do lote, uma cobrança que PODE ser a
 * renovação deste contrato e não provou: ou ela traz a venda dele num valor que
 * não é nem o novo nem o de antes (ou sem valor legível), ou é contratual e não
 * traz venda de contrato nenhum (itens não lidos). Cobrança só de OUTROS
 * contratos não é pista.
 *
 * ⚠ **A fatura ANTIGA não é pista** (resposta do Laércio, 02/12/2026, sobre o
 * 5010: "realmente ele não renovou e eu tirei da lista"). A venda dele no valor
 * de antes — o da fatura anterior ou o da véspera do lote — prova que é o ciclo
 * anterior: o contrato fica em "aguardando", com o motivo dizendo isso, e não em
 * "conferir".
 *
 * A cobrança SEM venda nenhuma no Conexa também é pista, de qualquer tipo (o
 * 2125 em dezembro/2026 pagou a renovação anual por uma cobrança avulsa sem
 * produto). No valor exato do contrato, ela nem chega aqui: é o pagamento
 * (`pagamentoPeloValor`). ⚠ Menos a NEGOCIAÇÃO de atrasados do ciclo anterior
 * (`podeSerARenovacao`, 15/12/2026): a observação do Conexa diz que ela paga
 * cobranças vencidas antes do reajuste, e o contrato fica em "aguardando".
 *
 * Cobrança de R$ 0 não é pista: não pagou nada.
 */
export function pistasDePagamento(
  c: ContratoDaComissao,
  cobrancas: CobrancaDaComissao[],
  mes: string,
) {
  const antigos = new Set<number>();
  const antes = valorDeAntes(c, cobrancas);
  if ("centavos" in antes) antigos.add(antes.centavos);
  const vespera = reajusteDoCiclo(c) ? valorDaVesperaDoLote(c) : null;
  if (vespera !== null) antigos.add(vespera);
  const ehAntiga = (v: VendaDaCobranca) =>
    v.valorCentavos !== null && [...antigos].some((a) => Math.abs((v.valorCentavos as number) - a) <= 1);

  return cobrancas.filter((cob) => {
    if (cob.clienteId !== c.clienteId || !cob.pagaEm) return false;
    if (mesDaComissao(cob.pagaEm) !== mes || cob.pagaEm < (c.reajusteEm ?? "")) return false;
    if (cob.valorCentavos === 0) return false;
    const doContrato = cob.vendas.filter((v) => v.contratoId === c.contratoId);
    if (doContrato.length) return !doContrato.every(ehAntiga);
    // A negociação de atrasados do ciclo anterior não é pista (o 3971 em dezembro/2026).
    if (cob.semVendaLigada) return podeSerARenovacao(c, cob);
    const temContrato = cob.vendas.some((v) => v.contratoId !== null);
    return (cob.tipo ?? "").toLowerCase() === "contractual" && !temContrato;
  });
}

/**
 * O pagamento reconhecido pelo VALOR, quando a cobrança não traz venda nenhuma.
 *
 * O 2125 (dezembro/2026) pagou a renovação anual, R$ 1.098,77, por uma cobrança
 * avulsa criada à mão, sem produto: a régua de sempre (`pagamentoDoCiclo`)
 * procura a venda do contrato e não acha nada, e o contrato ficava em
 * "aguardando" com a renovação paga. Conta como o pagamento quando:
 *
 * - a cobrança não tem venda NENHUMA no Conexa (`semVendaLigada`): cobrança com
 *   vendas que não foram lidas não entra;
 * - foi paga depois do lote deste ciclo;
 * - o valor dela (sem juros) é o do contrato renovado, com a folga de um
 *   centavo do arredondamento do Conexa;
 * - e é o ÚNICO contrato reajustado e ainda não pago do cliente nesse valor: o
 *   (5051) tem quatro contratos iguais, e uma cobrança só não diz qual é.
 *
 * A NEGOCIAÇÃO à vista que lista a fatura do ciclo novo também é o pagamento
 * (`renovacaoNaNegociacao`, o (5223) em 28/12/2026): o valor da cobrança é o de
 * tudo o que ela quita, então a regra do valor exato não a alcança, mas a linha
 * da renovação está listada, no valor renovado, vencida a partir do reajuste. A
 * disputa entre contratos do cliente é a mesma: duas faturas iguais na mesma
 * negociação não dizem de qual contrato é cada uma.
 *
 * Só para a comissão. O fechamento no pagamento (`pagouOCicloNovo`) continua
 * exigindo a venda: lá o erro manda ao cliente o e-mail de "cliente renovado".
 */
export function pagamentoPeloValor(
  c: ContratoDaComissao,
  cobrancas: CobrancaDaComissao[],
  /** Os contratos do mesmo cliente que disputam a cobrança (reajustados, sem pagamento pela venda). */
  concorrentes: ContratoDaComissao[],
): { cobrancaId: number; pagaEm: string; empresaId: number; porNegociacao: boolean } | null {
  if (!c.reajusteEm) return null;
  const mesmoValor = (cob: CobrancaDaComissao, outro: ContratoDaComissao) =>
    cob.valorCentavos != null && Math.abs(cob.valorCentavos - outro.valorAtualCentavos) <= 1;
  // O que faz a cobrança ser o pagamento DESTE contrato: o valor exato, ou a
  // renovação listada numa negociação à vista.
  const pagaOContrato = (cob: CobrancaDaComissao, contrato: ContratoDaComissao) =>
    mesmoValor(cob, contrato) || renovacaoNaNegociacao(contrato, cob);

  const candidatas = cobrancas
    .filter(
      (cob) =>
        cob.clienteId === c.clienteId &&
        cob.semVendaLigada === true &&
        !!cob.pagaEm &&
        cob.pagaEm >= (c.reajusteEm as string) &&
        pagaOContrato(cob, c) &&
        // A negociação que só paga atrasados do ciclo anterior não é a renovação,
        // nem quando o total (com juros) cai, por acaso, no valor do contrato.
        podeSerARenovacao(c, cob),
    )
    .sort((a, b) => (a.pagaEm as string).localeCompare(b.pagaEm as string) || a.id - b.id);

  for (const cob of candidatas) {
    const disputa = concorrentes.filter(
      (o) =>
        o.contratoId !== c.contratoId &&
        o.clienteId === c.clienteId &&
        !!o.reajusteEm &&
        (cob.pagaEm as string) >= o.reajusteEm &&
        pagaOContrato(cob, o),
    );
    if (disputa.length) return null;
    return {
      cobrancaId: cob.id,
      pagaEm: cob.pagaEm as string,
      empresaId: cob.empresaId,
      // O valor exato vence: só é "por negociação" o que o valor sozinho não prova.
      porNegociacao: !mesmoValor(cob, c),
    };
  }
  return null;
}

function pendente(c: ContratoDaComissao, motivo: string): ContratoPendente {
  return {
    contratoId: c.contratoId,
    clienteId: c.clienteId,
    leva: c.leva,
    fidelidade: c.fidelidade,
    plano: c.plano,
    atualCentavos: c.valorAtualCentavos,
    reajusteEm: c.reajusteEm,
    motivo,
  };
}

function dia(iso: string) {
  const [a, m, d] = iso.split("-");
  return `${d}/${m}/${a}`;
}

const PERIODICIDADE_NO_NOME: readonly [RegExp, string][] = [
  [/\bmensal\b/, "monthly"],
  [/\bbimestral\b/, "bimonthly"],
  [/\btrimestral\b/, "quarterly"],
  [/\bsemestral\b/, "semester"],
  // `\b` antes de "anual" deixa de fora o "Bianual", que é a DURAÇÃO do contrato, não a cobrança.
  [/\banual\b/, "yearly"],
];

/**
 * A periodicidade da cobrança pelo NOME do plano (o contrato novo da troca não
 * está no retrato, e a foto da conferência de datas não guarda periodicidade).
 * "Seatech - EV Litoral (Bianual) Mensal" é mensal; nome sem nenhuma, ou com
 * duas, não vira palpite.
 */
export function periodicidadeDoNome(nome: string | null | undefined): string | null {
  if (!nome) return null;
  const texto = nome.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const achadas = new Set(PERIODICIDADE_NO_NOME.filter(([re]) => re.test(texto)).map(([, p]) => p));
  return achadas.size === 1 ? [...achadas][0] : null;
}

/** O que cada contrato recebeu: os pagamentos, com a soma das vendas dele em cada cobrança. */
function pagamentosPorContrato(cobrancas: CobrancaDaComissao[]) {
  const porContrato = new Map<
    number,
    {
      clienteId: number;
      pagamentos: { cobrancaId: number; pagaEm: string; nome: string | null; valorCentavos: number | null }[];
    }
  >();
  for (const cob of cobrancas) {
    if (!cob.pagaEm) continue;
    const vistos = new Set<number>();
    for (const v of cob.vendas) {
      if (v.contratoId === null || vistos.has(v.contratoId)) continue;
      vistos.add(v.contratoId);
      const atual = porContrato.get(v.contratoId) ?? { clienteId: cob.clienteId, pagamentos: [] };
      atual.pagamentos.push({
        cobrancaId: cob.id,
        pagaEm: cob.pagaEm,
        nome: v.nome ?? null,
        valorCentavos: v.valorCentavos,
      });
      porContrato.set(v.contratoId, atual);
    }
  }
  for (const c of porContrato.values()) c.pagamentos.sort((a, b) => a.pagaEm.localeCompare(b.pagaEm));
  return porContrato;
}

type ResultadoDasTrocas = {
  linhas: LinhaDaComissao[];
  conferir: ContratoPendente[];
  pagosEmOutroMes: number;
  /** Os contratos que ACABARAM e a troca já explicou: saem do fluxo de renovação. */
  explicados: Set<number>;
};

/**
 * **A troca de contrato na renovação conta como renovação** (resposta do
 * Laércio, 02/12/2026, sobre o 2190: "conta como tal").
 *
 * É troca quando um contrato das levas da janela ACABOU (não está entre os
 * ativos de hoje) e o mesmo cliente tem um contrato NOVO (id maior, fora do
 * retrato da janela) pago na janela da renovação do que acabou — de 120 dias
 * antes a 60 depois da fidelidade dele, a mesma régua de `reajusteDoCiclo`.
 * "Pago" é a régua de sempre: a primeira cobrança com a venda do contrato novo
 * cobrindo o valor dele.
 *
 * A comissão é a diferença POR MÊS entre o novo e o valor de antes do lote do
 * que acabou (sem lote no ciclo, o valor dele), com o mesmo teto. Na dúvida, uma
 * pessoa decide: dois contratos novos para um que acabou, ou um novo disputado
 * por dois, ou periodicidade que o nome do plano não diz, vão para "conferir".
 */
export function trocasNaRenovacao(entrada: {
  mes: string;
  contratos: ContratoDaComissao[];
  ativos: ContratoAtivo[];
  cobrancas: CobrancaDaComissao[];
}): ResultadoDasTrocas {
  const { mes, contratos, ativos, cobrancas } = entrada;
  const ativo = new Set(ativos.map((a) => a.contratoId));
  const daJanela = new Set(contratos.map((c) => c.contratoId));
  const empresaDa = new Map(cobrancas.map((c) => [c.id, c.empresaId]));

  type Novo = { novo: ContratoAtivo; cobrancaId: number; pagaEm: string };
  const pares: { antigo: ContratoDaComissao; novos: Novo[] }[] = [];
  for (const antigo of contratos) {
    if (ativo.has(antigo.contratoId) || antigo.valorAtualCentavos <= 0 || !antigo.fidelidade) continue;
    const desde = somarDias(antigo.fidelidade, -DIAS_ANTES_DA_FIDELIDADE);
    const ate = somarDias(antigo.fidelidade, DIAS_DEPOIS_DA_FIDELIDADE);
    const novos: Novo[] = [];
    for (const novo of ativos) {
      if (novo.clienteId !== antigo.clienteId || novo.contratoId <= antigo.contratoId) continue;
      if (daJanela.has(novo.contratoId) || !novo.valorCentavos || novo.valorCentavos <= 0) continue;
      const pago = pagamentoDoCiclo(
        { contratoId: novo.contratoId, clienteId: novo.clienteId, reajusteEm: desde, valorAtualCentavos: novo.valorCentavos },
        cobrancas,
      );
      if (pago.pagou && pago.evidencia.pagaEm <= ate) {
        novos.push({ novo, cobrancaId: pago.evidencia.cobrancaId, pagaEm: pago.evidencia.pagaEm });
      }
    }
    if (novos.length) pares.push({ antigo, novos });
  }

  const disputa = new Map<number, number>();
  for (const p of pares) for (const n of p.novos) disputa.set(n.novo.contratoId, (disputa.get(n.novo.contratoId) ?? 0) + 1);

  const resultado: ResultadoDasTrocas = { linhas: [], conferir: [], pagosEmOutroMes: 0, explicados: new Set() };
  for (const { antigo, novos } of pares) {
    resultado.explicados.add(antigo.contratoId);
    const ids = novos.map((n) => n.novo.contratoId).join(", ");
    if (novos.length > 1) {
      resultado.conferir.push(
        pendente(antigo, `o contrato acabou e o cliente tem ${novos.length} contratos novos pagos na renovação (${ids}): não dá para saber qual é a troca`),
      );
      continue;
    }
    const [{ novo, cobrancaId, pagaEm }] = novos;
    if ((disputa.get(novo.contratoId) ?? 0) > 1) {
      resultado.conferir.push(
        pendente(antigo, `o contrato acabou e o contrato novo ${novo.contratoId} substitui mais de um contrato deste cliente: uma pessoa decide`),
      );
      continue;
    }
    if (mesDaComissao(pagaEm) !== mes) {
      resultado.pagosEmOutroMes++;
      continue;
    }

    const pago = `trocado pelo contrato ${novo.contratoId}, pago em ${dia(pagaEm)} (cobrança ${cobrancaId})`;
    const antes = valorDeAntes(antigo, cobrancas);
    const anteriorCentavos =
      "centavos" in antes ? antes.centavos : reajusteDoCiclo(antigo) ? null : antigo.valorAtualCentavos;
    if (anteriorCentavos === null) {
      resultado.conferir.push(pendente(antigo, `${pago}, mas ${"motivo" in antes ? antes.motivo : ""}`));
      continue;
    }
    const periodicidade = periodicidadeDoNome(novo.plano);
    const mesesNovo = periodicidade ? MESES_POR_PERIODICIDADE[periodicidade] : undefined;
    const mesesAntigo = MESES_POR_PERIODICIDADE[(antigo.periodicidade ?? "").toLowerCase()] ?? 1;
    if (!mesesNovo) {
      resultado.conferir.push(
        pendente(antigo, `${pago}, mas o nome do plano novo ("${novo.plano ?? "sem nome"}") não diz se ele é mensal, semestral ou anual`),
      );
      continue;
    }

    const diferencaCentavos = Math.round(novo.valorCentavos! / mesesNovo - anteriorCentavos / mesesAntigo);
    const empresaId = empresaDa.get(cobrancaId) ?? 0;
    const tetoCentavos = tetoDoPlano(novo.plano);
    resultado.linhas.push({
      contratoId: novo.contratoId,
      clienteId: novo.clienteId,
      leva: antigo.leva,
      fidelidade: novo.fidelidade,
      plano: novo.plano,
      periodicidade,
      anteriorCentavos,
      origemDoAnterior: "troca",
      cobrancaAnteriorId: "centavos" in antes ? antes.cobrancaAnteriorId : null,
      contratoAnteriorId: antigo.contratoId,
      planoAnterior: antigo.plano,
      atualCentavos: novo.valorCentavos!,
      reajusteEm: null,
      reajustePct: null,
      diferencaCentavos,
      comissaoCentavos: comissaoDoContrato(diferencaCentavos, tetoCentavos),
      tetoCentavos,
      tetoAplicado: diferencaCentavos > tetoCentavos,
      cobrancaId,
      pagaEm,
      pagoSemVenda: false,
      pagoPorNegociacao: false,
      empresaId,
    });
  }
  return resultado;
}

/** O nome do plano sem acento, caixa nem espaço repetido ("Sala 06  - Loja" = "sala 06 - loja"). */
function nomeDoPlano(nome: string | null | undefined) {
  return (nome ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * O contrato novo cobra na mesma periodicidade do que acabou e não custa mais que
 * o último pagamento dele? Então a diferença por mês é zero ou negativa e a
 * comissão sai R$ 0,00 de qualquer jeito. "Mesma periodicidade" é o MESMO nome de
 * plano, ou dois nomes que dizem a mesma coisa ("… Mensal" e "… (ONE) Mensal":
 * `periodicidadeDoNome`, que recusa o nome sem periodicidade ou com duas).
 * Sem valor legível de um dos lados, ou com periodicidade que o nome não prova
 * igual (o valor cru só se compara dentro da mesma), não se conclui nada.
 */
function semDiferencia(
  ultimoDoAntigo: { nome: string | null; valorCentavos: number | null },
  novo: Pick<ContratoAtivo, "plano" | "valorCentavos">,
) {
  const nome = nomeDoPlano(ultimoDoAntigo.nome);
  if (!nome) return false;
  if (ultimoDoAntigo.valorCentavos === null || !novo.valorCentavos) return false;
  const periodicidade = periodicidadeDoNome(ultimoDoAntigo.nome);
  const mesmaCobranca =
    nome === nomeDoPlano(novo.plano) || (periodicidade !== null && periodicidade === periodicidadeDoNome(novo.plano));
  if (!mesmaCobranca) return false;
  return novo.valorCentavos <= ultimoDoAntigo.valorCentavos;
}

/**
 * A troca que o sistema NÃO consegue provar que foi na renovação: um contrato
 * novo começou a ser pago no mês e, até {@link DIAS_PARA_TROCA} dias antes, o
 * mesmo cliente pagou pela última vez um contrato que acabou e não é das levas
 * da janela. Pode ser a troca da renovação de um contrato de antes do retrato
 * (o caso do 2190 em novembro/2026: o antigo acabou antes de 10/11), ou uma
 * troca no meio do ano, que não é renovação. Vai para "conferir", sem contar.
 *
 * ⚠ **Mesmo plano e valor que não sobe não é para conferir** (o (1717), 17/12/2026,
 * "esse abaixo não é renovação não", Laércio): o contrato da Sala 03 foi pago em
 * 09/12 pela Seahub e refeito em 15/12 na One (as salas privativas estão indo para
 * lá), com o mesmo plano, a mesma data de início e os mesmos R$ 1.800. Se o plano
 * tem o mesmo nome e o novo não custa mais que o último pagamento do que acabou, a
 * diferença é zero ou negativa e a comissão sairia R$ 0,00 — seja renovação ou
 * não —, então não há o que uma pessoa decidir. A comparação é do valor CRU, por
 * isso só vale com a mesma periodicidade (o mesmo nome de plano, ou nomes que
 * dizem a mesma periodicidade); periodicidade diferente, ou que o nome não diz,
 * continua indo para a conferência.
 *
 * ⚠ **O nome do plano NÃO precisa ser o mesmo** (o (5670), 23/12/2026, "Esse não é
 * renovação", Laércio): a sala "Contrato: Sala 05 - Loja 24 Mensal", paga a
 * R$ 3.350,00 na Seahub (unidade 3) até 25/11, virou "Contrato: Sala 07 - Loja 26
 * (ONE) Mensal" na unidade 5, a R$ 2.700,00 — outra sala e outro valor, o mesmo
 * movimento do (1717). Só o nome diferia, e a regra de antes pedia nome igual.
 * Não olha a unidade: troca Seahub → One por um valor MAIOR continua na conferência.
 */
export function trocasForaDaJanela(entrada: {
  mes: string;
  contratos: ContratoDaComissao[];
  ativos: ContratoAtivo[];
  cobrancas: CobrancaDaComissao[];
  /** Os contratos novos que a troca na renovação já usou. */
  usados: Set<number>;
}): ContratoPendente[] {
  const { mes, ativos, usados } = entrada;
  const ativo = new Set(ativos.map((a) => a.contratoId));
  const daJanela = new Set(entrada.contratos.map((c) => c.contratoId));
  const porContrato = pagamentosPorContrato(entrada.cobrancas);
  const conferir: ContratoPendente[] = [];

  for (const novo of ativos) {
    if (daJanela.has(novo.contratoId) || usados.has(novo.contratoId) || !novo.valorCentavos) continue;
    const primeiro = porContrato.get(novo.contratoId)?.pagamentos[0];
    if (!primeiro || mesDaComissao(primeiro.pagaEm) !== mes) continue;

    const antigos: string[] = [];
    for (const [id, antigo] of porContrato) {
      if (antigo.clienteId !== novo.clienteId || id >= novo.contratoId) continue;
      if (ativo.has(id) || daJanela.has(id)) continue;
      const ultimo = antigo.pagamentos[antigo.pagamentos.length - 1];
      const dias = diasEntre(ultimo.pagaEm, primeiro.pagaEm);
      if (dias < 0 || dias > DIAS_PARA_TROCA) continue;
      if (semDiferencia(ultimo, novo)) continue;
      antigos.push(`${id}${ultimo.nome ? ` (${ultimo.nome})` : ""}, pago pela última vez em ${dia(ultimo.pagaEm)}`);
    }
    if (!antigos.length) continue;

    conferir.push({
      contratoId: novo.contratoId,
      clienteId: novo.clienteId,
      leva: null,
      fidelidade: novo.fidelidade,
      plano: novo.plano,
      atualCentavos: novo.valorCentavos,
      reajusteEm: null,
      motivo:
        `contrato novo, pago pela primeira vez em ${dia(primeiro.pagaEm)} (cobrança ${primeiro.cobrancaId}), ` +
        `que pode ser a troca do contrato ${antigos.join("; ")}, que acabou. O que acabou não é de uma leva ` +
        `desta janela (ou é de antes do retrato, de 10/11/2026): se a troca foi na renovação, conta.`,
    });
  }
  return conferir;
}

/** A apuração do mês: o que conta, o que uma pessoa confere e o que ainda não foi pago. */
export function apurarComissao(entrada: {
  mes: string;
  contratos: ContratoDaComissao[];
  cobrancas: CobrancaDaComissao[];
  /**
   * Os contratos ativos hoje (a foto da conferência de datas). Sem ela, a troca
   * de contrato não é procurada e nada diz que um contrato acabou.
   */
  ativos?: ContratoAtivo[] | null;
}): ApuracaoDaComissao {
  const { mes, cobrancas } = entrada;
  const levas = levasDaComissao(mes);
  const naJanela = entrada.contratos.filter((c) => levas.includes(c.leva));
  const ativos = entrada.ativos ?? null;
  const ativo = ativos ? new Set(ativos.map((a) => a.contratoId)) : null;

  const trocas = ativos
    ? trocasNaRenovacao({ mes, contratos: naJanela, ativos, cobrancas })
    : { linhas: [], conferir: [], pagosEmOutroMes: 0, explicados: new Set<number>() };
  const linhas: LinhaDaComissao[] = [...trocas.linhas];
  const conferir: ContratoPendente[] = [...trocas.conferir];
  if (ativos) {
    const usados = new Set(trocas.linhas.map((l) => l.contratoId));
    conferir.push(...trocasForaDaJanela({ mes, contratos: naJanela, ativos, cobrancas, usados }));
  }
  const aguardando: ContratoPendente[] = [];
  let pagosEmOutroMes = trocas.pagosEmOutroMes;
  let semReajusteDoCiclo = 0;
  const empresaDa = new Map(cobrancas.map((c) => [c.id, c.empresaId]));

  // 1ª passada: quem pagou o ciclo novo, pela venda (a régua de sempre).
  type Avaliado = { c: ContratoDaComissao; pagamento: ReturnType<typeof pagamentoDoCiclo> };
  const avaliados: Avaliado[] = [];
  for (const c of naJanela) {
    if (trocas.explicados.has(c.contratoId)) continue;
    // Contrato de R$ 0 (cortesia, plano antigo zerado) não renova nada.
    if (c.valorAtualCentavos <= 0) continue;
    if (!reajusteDoCiclo(c)) {
      semReajusteDoCiclo++;
      continue;
    }
    avaliados.push({ c, pagamento: pagamentoDoCiclo(c, cobrancas) });
  }

  // 2ª passada: sem a venda, o pagamento pelo valor exato. Disputam a cobrança
  // os contratos do cliente que ficaram sem pagamento pela venda.
  const semVenda = avaliados.filter((a) => !a.pagamento.pagou).map((a) => a.c);
  const peloValor = new Map<number, NonNullable<ReturnType<typeof pagamentoPeloValor>>>();
  for (const c of semVenda) {
    const p = pagamentoPeloValor(c, cobrancas, semVenda);
    if (p) peloValor.set(c.contratoId, p);
  }
  const usadas = new Set([...peloValor.values()].map((p) => p.cobrancaId));

  for (const { c, pagamento } of avaliados) {
    const porValor = peloValor.get(c.contratoId);
    if (!pagamento.pagou && !porValor) {
      const pistas = pistasDePagamento(c, cobrancas, mes).filter((p) => !usadas.has(p.id));
      const encerrado = ativo && !ativo.has(c.contratoId) ? "o contrato não está mais ativo no Conexa; " : "";
      if (pistas.length) {
        const ids = pistas.map((p) => p.id).join(", ");
        conferir.push(pendente(c, `${encerrado}o cliente pagou no mês (cobrança ${ids}), mas ${pagamento.motivo}`));
      } else {
        const negociacoes = negociacoesDeAtrasados(c, cobrancas, mes).map((n) => n.id);
        const nota = negociacoes.length
          ? ` (a negociação ${negociacoes.join(", ")} paga só cobranças vencidas antes do reajuste)`
          : "";
        aguardando.push(pendente(c, `${encerrado}${pagamento.motivo}${nota}`));
      }
      continue;
    }

    const evidencia = pagamento.pagou
      ? { cobrancaId: pagamento.evidencia.cobrancaId, pagaEm: pagamento.evidencia.pagaEm }
      : { cobrancaId: porValor!.cobrancaId, pagaEm: porValor!.pagaEm };
    if (mesDaComissao(evidencia.pagaEm) !== mes) {
      pagosEmOutroMes++;
      continue;
    }

    const antes = valorDeAntes(c, cobrancas);
    if ("motivo" in antes) {
      conferir.push(pendente(c, `pago em ${dia(evidencia.pagaEm)} (cobrança ${evidencia.cobrancaId}), mas ${antes.motivo}`));
      continue;
    }

    const diferencaCentavos = Math.round(
      diferencaMensal(antes.centavos, c.valorAtualCentavos, c.periodicidade),
    );
    const empresaId = empresaDa.get(evidencia.cobrancaId) ?? 0;
    const tetoCentavos = tetoDoPlano(c.plano);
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
      cobrancaAnteriorId: antes.cobrancaAnteriorId,
      contratoAnteriorId: null,
      planoAnterior: null,
      atualCentavos: c.valorAtualCentavos,
      reajusteEm: c.reajusteEm,
      reajustePct: c.reajustePct,
      diferencaCentavos,
      comissaoCentavos,
      tetoCentavos,
      tetoAplicado: diferencaCentavos > tetoCentavos,
      cobrancaId: evidencia.cobrancaId,
      pagaEm: evidencia.pagaEm,
      pagoSemVenda: !pagamento.pagou,
      pagoPorNegociacao: !pagamento.pagou && !!porValor?.porNegociacao,
      empresaId,
    });
  }

  linhas.sort((a, b) => a.pagaEm.localeCompare(b.pagaEm) || a.clienteId - b.clienteId || a.contratoId - b.contratoId);
  const porLeva = (a: ContratoPendente, b: ContratoPendente) =>
    (a.fidelidade ?? "").localeCompare(b.fidelidade ?? "") || a.clienteId - b.clienteId;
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
