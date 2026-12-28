import { describe, expect, it } from "vitest";

import {
  apurarComissao,
  dividir,
  ehPlanoDaOne,
  vendasGravadas,
  levasDaComissao,
  mesesDaComissao,
  negociacaoDeUmaParcela,
  negociacaoGravada,
  periodicidadeDoNome,
  reajusteDoCiclo,
  TETO_DA_ONE_CENTAVOS,
  TETO_PADRAO_CENTAVOS,
  tetoDoPlano,
  valorDeAntes,
  type CobrancaDaComissao,
  type ContratoAtivo,
  type ContratoDaComissao,
} from "./comissao";

/** Contrato mensal da leva de dezembro, reajustado no lote de 24/11 (4,63%). */
function contrato(extra: Partial<ContratoDaComissao> = {}): ContratoDaComissao {
  return {
    contratoId: 100,
    clienteId: 10,
    leva: "2026-12",
    fidelidade: "2026-12-15",
    plano: "Endereço Fiscal",
    periodicidade: "monthly",
    valorCentavos: 10_000,
    valorAtualCentavos: 10_463,
    reajusteDoRetrato: "2025-11-20",
    reajusteEm: "2026-11-24",
    reajustePct: 4.63,
    reajusteIndice: "IPCA",
    ...extra,
  };
}

function cobranca(extra: Partial<CobrancaDaComissao> = {}): CobrancaDaComissao {
  return {
    id: 5000,
    empresaId: 3,
    clienteId: 10,
    tipo: "contractual",
    pagaEm: "2026-12-10",
    valorPagoCentavos: 10_463,
    vendas: [{ id: 900, contratoId: 100, valorCentavos: 10_463 }],
    ...extra,
  };
}

describe("janela e meses", () => {
  it("as levas vão de M−3 a M+1", () => {
    expect(levasDaComissao("2026-12")).toEqual(["2026-09", "2026-10", "2026-11", "2026-12", "2027-01"]);
  });

  it("os meses começam em novembro/2026 e vão até o de hoje, o mais recente primeiro", () => {
    expect(mesesDaComissao("2027-01-15")).toEqual(["2027-01", "2026-12", "2026-11"]);
    expect(mesesDaComissao("2026-10-01")).toEqual(["2026-11"]);
  });
});

describe("reajuste do ciclo", () => {
  it("o lote de ~30 dias antes da fidelidade é deste ciclo", () => {
    expect(reajusteDoCiclo({ reajusteEm: "2026-11-24", fidelidade: "2026-12-15" })).toBe(true);
  });

  it("o reajuste do ano passado não é", () => {
    expect(reajusteDoCiclo({ reajusteEm: "2025-11-20", fidelidade: "2026-12-15" })).toBe(false);
  });

  it("sem reajuste não há ciclo", () => {
    expect(reajusteDoCiclo({ reajusteEm: null, fidelidade: "2026-12-15" })).toBe(false);
  });
});

describe("valor de antes", () => {
  it("sem fatura anterior guardada, o retrato congelado no lote é o valor de antes", () => {
    expect(valorDeAntes(contrato())).toEqual({ centavos: 10_000, origem: "retrato", cobrancaAnteriorId: null });
  });

  it("com o lote antes do retrato, calcula do percentual quando fecha no centavo", () => {
    const c = contrato({ valorCentavos: 10_463, reajusteDoRetrato: "2026-11-24" });
    expect(valorDeAntes(c)).toEqual({ centavos: 10_000, origem: "deduzido", cobrancaAnteriorId: null });
  });

  it("calcula mesmo quando a volta erra um centavo (o Conexa arredonda diferente)", () => {
    const c = contrato({ valorCentavos: 10_474, valorAtualCentavos: 10_474, reajusteDoRetrato: "2026-11-24" });
    expect(valorDeAntes(c)).toEqual({ centavos: 10_011, origem: "deduzido", cobrancaAnteriorId: null });
  });

  it("sem retrato de antes do lote e sem percentual, não há valor de antes", () => {
    const c = contrato({ valorCentavos: 10_463, reajusteDoRetrato: "2026-11-24", reajustePct: null });
    expect(valorDeAntes(c)).toHaveProperty("motivo");
  });
});

describe("a fatura anterior (o 1858: \"a diferença entre o valor de fatura anterior e o atual\")", () => {
  /**
   * O caso real: a sala foi faturada a R$ 4.000 em outubro, o contrato passou a
   * R$ 5.800 antes do lote de 23/10 e a R$ 6.065,64 com o IPCA. O lote veio
   * antes do retrato, então a véspera é a calculada do percentual (R$ 5.800).
   */
  const sala = contrato({
    contratoId: 10378,
    clienteId: 1858,
    leva: "2026-11",
    fidelidade: "2026-11-04",
    valorCentavos: 606_564,
    valorAtualCentavos: 606_564,
    reajusteDoRetrato: "2026-10-23",
    reajusteEm: "2026-10-23",
    reajustePct: 4.58,
  });
  const outubro = cobranca({
    id: 31275,
    clienteId: 1858,
    pagaEm: "2026-10-05",
    valorPagoCentavos: 408_900,
    vendas: [
      { id: 1, contratoId: 10378, valorCentavos: 400_000 },
      { id: 2, contratoId: 10441, valorCentavos: 8_900 },
    ],
  });
  const novembro = cobranca({
    id: 32378,
    clienteId: 1858,
    pagaEm: "2026-11-01",
    valorPagoCentavos: 615_872,
    vendas: [
      { id: 3, contratoId: 10378, valorCentavos: 606_564 },
      { id: 4, contratoId: 10441, valorCentavos: 9_308 },
    ],
  });

  it("o valor de antes é o da venda do contrato na última fatura paga antes do lote", () => {
    expect(valorDeAntes(sala, [outubro, novembro])).toEqual({
      centavos: 400_000,
      origem: "fatura",
      cobrancaAnteriorId: 31275,
    });
  });

  it("a comissão é sobre a diferença para a fatura anterior, não para a véspera do lote", () => {
    const r = apurarComissao({ mes: "2026-11", contratos: [sala], cobrancas: [outubro, novembro] });
    expect(r.linhas[0]).toMatchObject({
      anteriorCentavos: 400_000,
      origemDoAnterior: "fatura",
      cobrancaAnteriorId: 31275,
      diferencaCentavos: 206_564,
      comissaoCentavos: TETO_PADRAO_CENTAVOS,
    });
  });

  it("a fatura paga depois do lote não é a anterior: vale a última paga ANTES dele", () => {
    const setembro = cobranca({
      id: 30000,
      clienteId: 1858,
      pagaEm: "2026-09-05",
      vendas: [{ id: 5, contratoId: 10378, valorCentavos: 390_000 }],
    });
    const atrasada = { ...outubro, id: 31999, pagaEm: "2026-10-28" };
    expect(valorDeAntes(sala, [setembro, atrasada, novembro])).toMatchObject({
      centavos: 390_000,
      cobrancaAnteriorId: 30000,
    });
  });

  it("entre as anteriores ao lote, vale a mais recente", () => {
    const setembro = cobranca({
      id: 30000,
      clienteId: 1858,
      pagaEm: "2026-09-05",
      vendas: [{ id: 5, contratoId: 10378, valorCentavos: 390_000 }],
    });
    expect(valorDeAntes(sala, [outubro, setembro])).toMatchObject({ centavos: 400_000, cobrancaAnteriorId: 31275 });
  });

  it("cobrança de outro cliente, ou sem venda deste contrato, não é a fatura anterior", () => {
    const deOutro = { ...outubro, clienteId: 77 };
    const semEste = { ...outubro, vendas: [{ id: 2, contratoId: 10441, valorCentavos: 8_900 }] };
    expect(valorDeAntes(sala, [deOutro, semEste])).toMatchObject({ origem: "deduzido", centavos: 580_000 });
  });

  it("a mais recente sem um valor só e legível não vira palpite: volta à véspera do lote", () => {
    const duasVendas = {
      ...outubro,
      vendas: [
        { id: 1, contratoId: 10378, valorCentavos: 400_000 },
        { id: 9, contratoId: 10378, valorCentavos: 200_000 },
      ],
    };
    const semValor = { ...outubro, vendas: [{ id: 1, contratoId: 10378, valorCentavos: null }] };
    const zerada = { ...outubro, vendas: [{ id: 1, contratoId: 10378, valorCentavos: 0 }] };
    for (const cob of [duasVendas, semValor, zerada]) {
      expect(valorDeAntes(sala, [cob])).toMatchObject({ origem: "deduzido", cobrancaAnteriorId: null });
    }
  });

  it("duas vendas do contrato no MESMO valor na fatura anterior valem esse valor", () => {
    const doisMeses = {
      ...outubro,
      vendas: [
        { id: 1, contratoId: 10378, valorCentavos: 400_000 },
        { id: 9, contratoId: 10378, valorCentavos: 400_000 },
      ],
    };
    expect(valorDeAntes(sala, [doisMeses])).toMatchObject({ centavos: 400_000, origem: "fatura" });
  });

  it("a fatura antiga paga depois do lote, no valor da fatura anterior, continua aguardando", () => {
    const antigaAtrasada = { ...outubro, id: 31999, pagaEm: "2026-11-10" };
    const r = apurarComissao({ mes: "2026-11", contratos: [sala], cobrancas: [outubro, antigaAtrasada] });
    expect(r.linhas).toHaveLength(0);
    expect(r.conferir).toHaveLength(0);
    expect(r.aguardando).toHaveLength(1);
  });
});

describe("pago por cobrança sem venda ligada (o 2125)", () => {
  /** Anual da leva de novembro, reajustado em 23/10; pago por cobrança avulsa, sem produto. */
  const anual = contrato({
    contratoId: 3008,
    clienteId: 2125,
    leva: "2026-11",
    fidelidade: "2026-11-29",
    periodicidade: "yearly",
    valorCentavos: 109_877,
    valorAtualCentavos: 109_877,
    reajusteDoRetrato: "2026-10-23",
    reajusteEm: "2026-10-23",
    reajustePct: 4.58,
  });
  const avulsa = cobranca({
    id: 33539,
    clienteId: 2125,
    tipo: "loose",
    pagaEm: "2026-12-08",
    valorCentavos: 109_877,
    valorPagoCentavos: 109_877,
    semVendaLigada: true,
    vendas: [],
  });

  it("no valor exato do contrato renovado, é o pagamento", () => {
    const r = apurarComissao({ mes: "2026-12", contratos: [anual], cobrancas: [avulsa] });
    expect(r.linhas).toHaveLength(1);
    // 1.098,77 − 1.050,65 = 48,12 ÷ 12 = 4,01 — a linha da planilha de dezembro.
    expect(r.linhas[0]).toMatchObject({ cobrancaId: 33539, pagoSemVenda: true, comissaoCentavos: 401 });
  });

  it("com juros, vale o valor da cobrança, não o pago", () => {
    const comJuros = { ...avulsa, valorPagoCentavos: 112_000 };
    const r = apurarComissao({ mes: "2026-12", contratos: [anual], cobrancas: [comJuros] });
    expect(r.linhas).toHaveLength(1);
  });

  it("paga em outro mês conta lá", () => {
    const r = apurarComissao({ mes: "2026-11", contratos: [anual], cobrancas: [avulsa] });
    expect(r.linhas).toHaveLength(0);
    expect(r.pagosEmOutroMes).toBe(1);
  });

  it("em outro valor não é o pagamento: uma pessoa confere", () => {
    const outroValor = { ...avulsa, valorCentavos: 30_000, valorPagoCentavos: 30_000 };
    const r = apurarComissao({ mes: "2026-12", contratos: [anual], cobrancas: [outroValor] });
    expect(r.linhas).toHaveLength(0);
    expect(r.conferir).toHaveLength(1);
    expect(r.conferir[0].motivo).toContain("33539");
  });

  it("antes do lote não é o pagamento do ciclo novo", () => {
    const antes = { ...avulsa, pagaEm: "2026-10-20" };
    const r = apurarComissao({ mes: "2026-10", contratos: [anual], cobrancas: [antes] });
    expect(r.linhas).toHaveLength(0);
  });

  it("com vendas que não foram lidas (não é 'sem venda'), não conta pelo valor", () => {
    const naoLidas = { ...avulsa, semVendaLigada: false };
    const r = apurarComissao({ mes: "2026-12", contratos: [anual], cobrancas: [naoLidas] });
    expect(r.linhas).toHaveLength(0);
  });

  it("dois contratos do cliente no mesmo valor: a cobrança não diz qual é, uma pessoa confere", () => {
    const outro = { ...anual, contratoId: 3009 };
    const r = apurarComissao({ mes: "2026-12", contratos: [anual, outro], cobrancas: [avulsa] });
    expect(r.linhas).toHaveLength(0);
    expect(r.conferir).toHaveLength(2);
  });

  it("o contrato do mesmo valor que JÁ pagou pela venda não disputa a cobrança", () => {
    const outro = { ...anual, contratoId: 3009 };
    const pelaVenda = cobranca({
      id: 33000,
      clienteId: 2125,
      pagaEm: "2026-12-01",
      valorPagoCentavos: 109_877,
      vendas: [{ id: 7, contratoId: 3009, valorCentavos: 109_877 }],
    });
    const r = apurarComissao({ mes: "2026-12", contratos: [anual, outro], cobrancas: [avulsa, pelaVenda] });
    expect(r.linhas.map((l) => [l.contratoId, l.pagoSemVenda])).toEqual([
      [3009, false],
      [3008, true],
    ]);
  });

  it("a cobrança usada por um contrato não é pista do outro contrato do cliente", () => {
    const mensal = contrato({ contratoId: 4000, clienteId: 2125 });
    const r = apurarComissao({ mes: "2026-12", contratos: [anual, mensal], cobrancas: [avulsa] });
    expect(r.linhas).toHaveLength(1);
    expect(r.conferir).toHaveLength(0);
    expect(r.aguardando.map((a) => a.contratoId)).toEqual([4000]);
  });

  it("cobrança de R$ 0 não é pista de pagamento (o 2252)", () => {
    const zerada = cobranca({ valorCentavos: 0, valorPagoCentavos: null, vendas: [] });
    const r = apurarComissao({ mes: "2026-12", contratos: [contrato()], cobrancas: [zerada] });
    expect(r.conferir).toHaveLength(0);
    expect(r.aguardando).toHaveLength(1);
  });
});

describe("os dois 'a conferir' de dezembro/2026, confirmados pelo Laércio (15/12)", () => {
  /** (3756) Casa 3: Batial mensal da leva de novembro, R$ 141,98 → R$ 148,48 no lote de 23/10. */
  const casa3 = contrato({
    contratoId: 7184,
    clienteId: 3756,
    leva: "2026-11",
    fidelidade: "2026-11-25",
    valorCentavos: 14_848,
    valorAtualCentavos: 14_848,
    reajusteDoRetrato: "2026-10-23",
    reajusteEm: "2026-10-23",
    reajustePct: 4.58,
  });
  /** As três pagas em 10/12, cada uma com a venda do contrato e uma de R$ 0 de outro. */
  const mensalidade = (id: number, venda: number, valor: number) =>
    cobranca({
      id,
      empresaId: 4,
      clienteId: 3756,
      pagaEm: "2026-12-10",
      valorCentavos: valor,
      valorPagoCentavos: valor,
      vendas: [
        { id: venda, contratoId: 7184, valorCentavos: valor },
        { id: venda + 1, contratoId: 9406, valorCentavos: 0 },
      ],
    });

  it("Casa 3: com as vendas lidas, a mensalidade de novembro no valor novo é a renovação — R$ 6,50", () => {
    const r = apurarComissao({
      mes: "2026-12",
      contratos: [casa3],
      cobrancas: [
        mensalidade(30713, 85248, 14_198),
        mensalidade(31956, 88909, 14_198),
        mensalidade(33195, 91892, 14_848),
      ],
    });
    expect(r.conferir).toHaveLength(0);
    expect(r.linhas).toHaveLength(1);
    expect(r.linhas[0]).toMatchObject({
      contratoId: 7184,
      cobrancaId: 33195,
      anteriorCentavos: 14_198,
      origemDoAnterior: "deduzido",
      comissaoCentavos: 650,
    });
  });

  it("Casa 3 sem as vendas lidas (como era até 15/12): vai para 'a conferir'", () => {
    const semItens = [30713, 31956, 33195].map((id) =>
      cobranca({ id, clienteId: 3756, pagaEm: "2026-12-10", valorCentavos: 14_198, vendas: [] }),
    );
    const r = apurarComissao({ mes: "2026-12", contratos: [casa3], cobrancas: semItens });
    expect(r.linhas).toHaveLength(0);
    expect(r.conferir).toHaveLength(1);
  });

  /** (3971): Litoral mensal da leva de janeiro, R$ 113,86 → R$ 119,13 no lote de 24/11. */
  const c3971 = contrato({
    contratoId: 7754,
    clienteId: 3971,
    leva: "2027-01",
    fidelidade: "2027-01-21",
    valorCentavos: 11_386,
    valorAtualCentavos: 11_913,
    reajusteDoRetrato: "2025-12-19",
    reajusteEm: "2026-11-24",
    reajustePct: 4.63,
  });
  /** Pagou em 02/12 a fatura de fevereiro, no valor antigo. */
  const atrasada = cobranca({
    id: 22158,
    empresaId: 4,
    clienteId: 3971,
    pagaEm: "2026-12-02",
    valorCentavos: 11_386,
    valorPagoCentavos: 11_386,
    vendas: [{ id: 65773, contratoId: 7754, valorCentavos: 11_386 }],
  });
  /** E em 03/12 a negociação 34902: quatro mensalidades de R$ 113,86, a última vencida em 22/11. */
  const negociacao = cobranca({
    id: 34902,
    empresaId: 4,
    clienteId: 3971,
    tipo: "loose",
    pagaEm: "2026-12-03",
    valorCentavos: 49_137,
    valorPagoCentavos: 49_137,
    semVendaLigada: true,
    vendas: [],
    negociacao: ["2026-01-22", "2026-04-22", "2026-06-22", "2026-11-22"].map((vencimento) => ({
      vencimento,
      valorCentavos: 11_386,
    })),
  });

  it("3971: a negociação de atrasados do ciclo anterior não é pista — 'aguardando', dizendo por quê", () => {
    const r = apurarComissao({ mes: "2026-12", contratos: [c3971], cobrancas: [atrasada, negociacao] });
    expect(r.linhas).toHaveLength(0);
    expect(r.conferir).toHaveLength(0);
    expect(r.aguardando).toHaveLength(1);
    expect(r.aguardando[0].motivo).toContain("ciclo anterior");
    expect(r.aguardando[0].motivo).toContain("a negociação 34902 paga só cobranças vencidas antes do reajuste");
  });

  it("3971 sem a observação lida (como era até 15/12): vai para 'a conferir'", () => {
    const semObservacao = { ...negociacao, negociacao: undefined };
    const r = apurarComissao({ mes: "2026-12", contratos: [c3971], cobrancas: [atrasada, semObservacao] });
    expect(r.conferir).toHaveLength(1);
    expect(r.conferir[0].motivo).toContain("34902");
  });

  it("negociação que inclui uma cobrança vencida DEPOIS do reajuste continua indo para uma pessoa quando não se sabe que foi à vista", () => {
    const comNova = {
      ...negociacao,
      negociacao: [...negociacao.negociacao!, { vencimento: "2026-12-22", valorCentavos: 11_913 }],
    };
    const r = apurarComissao({ mes: "2026-12", contratos: [c3971], cobrancas: [atrasada, comNova] });
    expect(r.conferir).toHaveLength(1);
  });

  it("negociação com uma cobrança no valor reajustado continua indo para uma pessoa, mesmo vencida antes", () => {
    const comValorNovo = {
      ...negociacao,
      negociacao: [{ vencimento: "2026-11-20", valorCentavos: 11_913 }],
    };
    const r = apurarComissao({ mes: "2026-12", contratos: [c3971], cobrancas: [atrasada, comValorNovo] });
    expect(r.conferir).toHaveLength(1);
  });

  it("negociação sem nenhuma cobrança legível, ou com uma sem vencimento: na dúvida, continua pista", () => {
    for (const lista of [[], [{ vencimento: null, valorCentavos: 11_386 }]]) {
      const r = apurarComissao({
        mes: "2026-12",
        contratos: [c3971],
        cobrancas: [atrasada, { ...negociacao, negociacao: lista }],
      });
      expect(r.conferir).toHaveLength(1);
    }
  });

  it("⚠ negociação de atrasados com o total, por acaso, no valor do contrato não é o pagamento pelo valor", () => {
    const noValor = { ...negociacao, valorCentavos: 11_913, valorPagoCentavos: 11_913 };
    const r = apurarComissao({ mes: "2026-12", contratos: [c3971], cobrancas: [atrasada, noValor] });
    expect(r.linhas).toHaveLength(0);
    expect(r.aguardando).toHaveLength(1);
  });

  it("a negociação de UMA cobrança no valor reajustado, sem juros, é o pagamento pelo valor", () => {
    const daRenovacao = {
      ...negociacao,
      valorCentavos: 11_913,
      valorPagoCentavos: 11_913,
      negociacao: [{ vencimento: "2026-12-22", valorCentavos: 11_913 }],
    };
    const r = apurarComissao({ mes: "2026-12", contratos: [c3971], cobrancas: [atrasada, daRenovacao] });
    expect(r.linhas).toHaveLength(1);
    expect(r.linhas[0]).toMatchObject({ cobrancaId: 34902, pagoSemVenda: true });
  });
});

describe("o (5223): a negociação à vista que lista a fatura do ciclo novo (28/12/2026)", () => {
  /** (5223): Litoral mensal da leva de janeiro, R$ 99,90 → R$ 104,72 no lote de 17/12. */
  const c5223 = contrato({
    contratoId: 10992,
    clienteId: 5223,
    leva: "2027-01",
    fidelidade: "2027-01-27",
    plano: "Seatech - EV - Endereço Fiscal Litoral Mensal",
    valorCentavos: 9_990,
    valorAtualCentavos: 10_472,
    reajusteDoRetrato: "2025-12-17",
    reajusteEm: "2026-12-17",
    reajustePct: 4.82,
  });
  /** A negociação 36061: cinco mensalidades de R$ 99,90 (julho a novembro) e a de R$ 104,72 de 28/12, paga à vista. */
  const negociacao = cobranca({
    id: 36061,
    empresaId: 4,
    clienteId: 5223,
    tipo: "loose",
    pagaEm: "2026-12-28",
    valorCentavos: 56_628,
    valorPagoCentavos: 56_628,
    semVendaLigada: true,
    vendas: [],
    negociacaoAVista: true,
    negociacao: [
      ...["2026-07-28", "2026-08-28", "2026-09-28", "2026-10-28", "2026-11-28"].map((vencimento) => ({
        vencimento,
        valorCentavos: 9_990,
      })),
      { vencimento: "2026-12-28", valorCentavos: 10_472 },
    ],
  });

  it("conta como a renovação: a diferença por mês é o valor novo menos o de antes", () => {
    const r = apurarComissao({ mes: "2026-12", contratos: [c5223], cobrancas: [negociacao] });
    expect(r.conferir).toHaveLength(0);
    expect(r.aguardando).toHaveLength(0);
    expect(r.linhas).toHaveLength(1);
    expect(r.linhas[0]).toMatchObject({
      contratoId: 10992,
      cobrancaId: 36061,
      pagaEm: "2026-12-28",
      pagoSemVenda: true,
      pagoPorNegociacao: true,
      anteriorCentavos: 9_990,
      diferencaCentavos: 482,
      comissaoCentavos: 482,
    });
    expect(r.totalCentavos).toBe(482);
  });

  it("⚠ negociação PARCELADA (ou sem saber) continua indo para uma pessoa: a parcela não diz o que quitou", () => {
    for (const aVista of [false, undefined]) {
      const r = apurarComissao({
        mes: "2026-12",
        contratos: [c5223],
        cobrancas: [{ ...negociacao, negociacaoAVista: aVista }],
      });
      expect(r.linhas).toHaveLength(0);
      expect(r.conferir).toHaveLength(1);
    }
  });

  it("a linha no valor novo, mas vencida ANTES do reajuste, não é a fatura do ciclo novo", () => {
    const antes = {
      ...negociacao,
      negociacao: [{ vencimento: "2026-12-10", valorCentavos: 10_472 }],
    };
    const r = apurarComissao({ mes: "2026-12", contratos: [c5223], cobrancas: [antes] });
    expect(r.linhas).toHaveLength(0);
    expect(r.conferir).toHaveLength(1);
  });

  it("a negociação só de atrasados do ciclo anterior continua sem contar, mesmo à vista", () => {
    const soAtrasados = {
      ...negociacao,
      negociacao: negociacao.negociacao!.slice(0, 5),
    };
    const r = apurarComissao({ mes: "2026-12", contratos: [c5223], cobrancas: [soAtrasados] });
    expect(r.linhas).toHaveLength(0);
    expect(r.aguardando).toHaveLength(1);
  });

  it("a linha sem vencimento ou sem valor não prova nada", () => {
    for (const linha of [
      { vencimento: null, valorCentavos: 10_472 },
      { vencimento: "2026-12-28", valorCentavos: null },
    ]) {
      const r = apurarComissao({
        mes: "2026-12",
        contratos: [c5223],
        cobrancas: [{ ...negociacao, negociacao: [linha] }],
      });
      expect(r.linhas).toHaveLength(0);
      expect(r.conferir).toHaveLength(1);
    }
  });

  it("⚠ dois contratos do cliente no mesmo valor: a negociação não diz de qual é a fatura, uma pessoa decide", () => {
    const gemeo = { ...c5223, contratoId: 10993 };
    const r = apurarComissao({ mes: "2026-12", contratos: [c5223, gemeo], cobrancas: [negociacao] });
    expect(r.linhas).toHaveLength(0);
    expect(r.conferir).toHaveLength(2);
  });

  it("paga em outro mês, conta lá", () => {
    const r = apurarComissao({ mes: "2027-01", contratos: [c5223], cobrancas: [negociacao] });
    expect(r.linhas).toHaveLength(0);
    expect(r.pagosEmOutroMes).toBe(1);
  });

  it("o pagamento pelo valor exato continua sendo 'pelo valor', não 'por negociação'", () => {
    const exata = {
      ...negociacao,
      valorCentavos: 10_472,
      valorPagoCentavos: 10_472,
      negociacao: [{ vencimento: "2026-12-28", valorCentavos: 10_472 }],
    };
    const r = apurarComissao({ mes: "2026-12", contratos: [c5223], cobrancas: [exata] });
    expect(r.linhas[0]).toMatchObject({ pagoSemVenda: true, pagoPorNegociacao: false });
  });

  it("lê 'parcela 1 de 1' do JSON gravado; parcelada, ausente ou torto, não", () => {
    expect(negociacaoDeUmaParcela({ parcela: 1, deParcelas: 1, cobrancas: [] })).toBe(true);
    expect(negociacaoDeUmaParcela({ parcela: 1, deParcelas: 3 })).toBe(false);
    expect(negociacaoDeUmaParcela({ parcela: 2, deParcelas: 2 })).toBe(false);
    expect(negociacaoDeUmaParcela({ cobrancas: [] })).toBe(false);
    expect(negociacaoDeUmaParcela({ parcela: "x", deParcelas: 1 })).toBe(false);
    expect(negociacaoDeUmaParcela(null)).toBe(false);
    expect(negociacaoDeUmaParcela(undefined)).toBe(false);
  });
});

describe("negociação gravada na cobrança", () => {
  it("lê vencimento e valor de cada cobrança negociada; o que não é negociação é nulo", () => {
    expect(
      negociacaoGravada({
        parcela: 1,
        deParcelas: 1,
        cobrancas: [
          { id: 1, vencimento: "2026-01-22", valorCentavos: 11_386 },
          { id: 2, vencimento: "22/01/2026", valorCentavos: "x" },
        ],
      }),
    ).toEqual([
      { vencimento: "2026-01-22", valorCentavos: 11_386 },
      { vencimento: null, valorCentavos: null },
    ]);
    expect(negociacaoGravada(null)).toBeNull();
    expect(negociacaoGravada(undefined)).toBeNull();
    expect(negociacaoGravada({})).toBeNull();
  });
});

describe("apuração do mês", () => {
  it("conta a diferença por mês do contrato pago no mês", () => {
    const r = apurarComissao({ mes: "2026-12", contratos: [contrato()], cobrancas: [cobranca()] });
    expect(r.linhas).toHaveLength(1);
    expect(r.linhas[0]).toMatchObject({ diferencaCentavos: 463, comissaoCentavos: 463, cobrancaId: 5000 });
    expect(r.totalCentavos).toBe(463);
  });

  it("no plano anual a diferença é dividida por 12", () => {
    const c = contrato({ periodicidade: "yearly", valorCentavos: 130_800, valorAtualCentavos: 136_372 });
    const cob = cobranca({ valorPagoCentavos: 136_372, vendas: [{ id: 900, contratoId: 100, valorCentavos: 136_372 }] });
    const r = apurarComissao({ mes: "2026-12", contratos: [c], cobrancas: [cob] });
    // 1.363,72 − 1.308,00 = 55,72 ÷ 12 = 4,6433 — a conta da planilha.
    expect(r.linhas[0].diferencaCentavos).toBe(464);
  });

  it("o teto é por contrato", () => {
    const c = contrato({ valorCentavos: 1_000_000, valorAtualCentavos: 1_100_000 });
    const cob = cobranca({ valorPagoCentavos: 1_100_000, vendas: [{ id: 900, contratoId: 100, valorCentavos: 1_100_000 }] });
    const r = apurarComissao({ mes: "2026-12", contratos: [c], cobrancas: [cob] });
    expect(r.linhas[0]).toMatchObject({
      diferencaCentavos: 100_000,
      comissaoCentavos: TETO_PADRAO_CENTAVOS,
      tetoAplicado: true,
    });
  });

  describe("⚠ o teto da One é R$ 1.000 pelo NOME DO PLANO, não pela unidade (18/12/2026)", () => {
    const PLANO_DA_ONE = "Loja 29 - Shopping Seaway (ONE Empreendimentos) - mensal";
    const PLANO_DA_SALA = "Contrato: Sala 08 - Loja 14 Mensal";
    const apurarComPlano = (plano: string | null, empresaId: number, novo = 1_200_000) =>
      apurarComissao({
        mes: "2026-12",
        contratos: [contrato({ plano, valorCentavos: 1_000_000, valorAtualCentavos: novo })],
        cobrancas: [cobranca({ empresaId, valorPagoCentavos: novo, vendas: [{ id: 900, contratoId: 100, valorCentavos: novo }] })],
      });

    it("plano da One: teto de R$ 1.000, e abaixo dele conta inteiro (o que na Seahub pararia em R$ 500)", () => {
      expect(apurarComPlano(PLANO_DA_ONE, 5).linhas[0]).toMatchObject({
        diferencaCentavos: 200_000,
        comissaoCentavos: 100_000,
        tetoCentavos: 100_000,
        tetoAplicado: true,
        empresaId: 5,
      });
      expect(apurarComPlano(PLANO_DA_ONE, 5, 1_070_000).linhas[0]).toMatchObject({
        comissaoCentavos: 70_000,
        tetoAplicado: false,
      });
    });

    it("⚠ sala privativa da Seahub que a Duda passou para a unidade 5 e mantém o nome: continua R$ 500", () => {
      expect(apurarComPlano(PLANO_DA_SALA, 5).linhas[0]).toMatchObject({
        diferencaCentavos: 200_000,
        comissaoCentavos: TETO_PADRAO_CENTAVOS,
        tetoAplicado: true,
        empresaId: 5,
      });
    });

    it("a unidade da cobrança não manda nem para o plano da One: vale o nome", () => {
      expect(apurarComPlano(PLANO_DA_ONE, 3).linhas[0].comissaoCentavos).toBe(100_000);
    });

    it("a marca é lida sem acento, caixa nem espaço repetido; sem plano, vale o teto da Seahub", () => {
      expect(ehPlanoDaOne("Garagem - Seaway Center (ONE  EMPREENDIMENTOS) - mensal")).toBe(true);
      expect(ehPlanoDaOne("Garagem - Seaway Center (one empreendimentos)")).toBe(true);
      expect(ehPlanoDaOne("Endereço Fiscal Litoral Mensal")).toBe(false);
      expect(ehPlanoDaOne("ONE EMPREENDIMENTOS - SERVICOS COMBINADOS DE ESCRITORIO")).toBe(false);
      expect(ehPlanoDaOne(null)).toBe(false);
      expect(tetoDoPlano(null)).toBe(TETO_PADRAO_CENTAVOS);
      expect(tetoDoPlano(PLANO_DA_ONE)).toBe(TETO_DA_ONE_CENTAVOS);
    });

    it("na troca de contrato vale o plano do contrato NOVO", () => {
      const pagoDoAntigo = cobranca({
        id: 4100,
        empresaId: 3,
        pagaEm: "2026-10-05",
        valorPagoCentavos: 1_000_000,
        vendas: [{ id: 800, contratoId: 90, valorCentavos: 1_000_000, nome: "Contrato: Sala 08 - Loja 14 Mensal" }],
      });
      const pagoDoNovo = cobranca({
        id: 4200,
        empresaId: 5,
        pagaEm: "2026-12-10",
        valorPagoCentavos: 1_300_000,
        vendas: [{ id: 801, contratoId: 120, valorCentavos: 1_300_000 }],
      });
      const antigo = contrato({
        contratoId: 90,
        leva: "2026-12",
        fidelidade: "2026-12-15",
        plano: "Contrato: Sala 08 - Loja 14 Mensal",
        valorCentavos: 1_000_000,
        valorAtualCentavos: 1_000_000,
        reajusteEm: null,
        reajustePct: null,
        reajusteDoRetrato: null,
        reajusteIndice: null,
      });
      const apurarTroca = (planoDoNovo: string) =>
        apurarComissao({
          mes: "2026-12",
          contratos: [antigo],
          cobrancas: [pagoDoAntigo, pagoDoNovo],
          ativos: [{ contratoId: 120, clienteId: 10, plano: planoDoNovo, valorCentavos: 1_300_000, fidelidade: "2027-12-15" }],
        });
      // Troca por um plano da One: diferença de R$ 3.000, teto de R$ 1.000.
      expect(apurarTroca("Loja 29 - Shopping Seaway (ONE Empreendimentos) - mensal").linhas[0]).toMatchObject({
        origemDoAnterior: "troca",
        diferencaCentavos: 300_000,
        tetoCentavos: 100_000,
        comissaoCentavos: 100_000,
      });
      // Troca por outra sala da Seahub, mesmo na unidade 5: R$ 500.
      expect(apurarTroca("Contrato: Sala 09 - Loja 14 Mensal").linhas[0]).toMatchObject({
        origemDoAnterior: "troca",
        tetoCentavos: TETO_PADRAO_CENTAVOS,
        comissaoCentavos: TETO_PADRAO_CENTAVOS,
      });
    });
  });

  it("valor que caiu não dá comissão negativa", () => {
    const c = contrato({ valorCentavos: 11_000 });
    const r = apurarComissao({ mes: "2026-12", contratos: [c], cobrancas: [cobranca()] });
    expect(r.linhas[0].comissaoCentavos).toBe(0);
  });

  it("pago em outro mês conta lá, não aqui", () => {
    const r = apurarComissao({
      mes: "2027-01",
      contratos: [contrato()],
      cobrancas: [cobranca({ pagaEm: "2026-12-10" })],
    });
    expect(r.linhas).toHaveLength(0);
    expect(r.pagosEmOutroMes).toBe(1);
  });

  it("a fatura antiga paga depois do lote não é renovação: aguarda (o 5010)", () => {
    const antiga = cobranca({
      id: 4000,
      valorPagoCentavos: 10_000,
      vendas: [{ id: 800, contratoId: 100, valorCentavos: 10_000 }],
    });
    const r = apurarComissao({ mes: "2026-12", contratos: [contrato()], cobrancas: [antiga] });
    expect(r.linhas).toHaveLength(0);
    expect(r.conferir).toHaveLength(0);
    expect(r.aguardando).toHaveLength(1);
  });

  it("a venda sem valor legível continua sendo pista", () => {
    const semValor = cobranca({ vendas: [{ id: 800, contratoId: 100, valorCentavos: null }] });
    const r = apurarComissao({ mes: "2026-12", contratos: [contrato()], cobrancas: [semValor] });
    expect(r.conferir).toHaveLength(1);
    expect(r.conferir[0].motivo).toContain("5000");
  });

  it("o contrato que já não está ativo diz isso no motivo", () => {
    const outro: ContratoAtivo = { contratoId: 7, clienteId: 99, plano: null, valorCentavos: 100, fidelidade: null };
    const r = apurarComissao({ mes: "2026-12", contratos: [contrato()], cobrancas: [], ativos: [outro] });
    expect(r.aguardando[0].motivo).toContain("não está mais ativo");
  });

  it("sem pagamento nenhum, aguarda", () => {
    const r = apurarComissao({ mes: "2026-12", contratos: [contrato()], cobrancas: [] });
    expect(r.aguardando).toHaveLength(1);
    expect(r.conferir).toHaveLength(0);
  });

  it("cobrança só de OUTRO contrato do cliente não é pista", () => {
    const outra = cobranca({ vendas: [{ id: 901, contratoId: 999, valorCentavos: 10_463 }] });
    const r = apurarComissao({ mes: "2026-12", contratos: [contrato()], cobrancas: [outra] });
    expect(r.aguardando).toHaveLength(1);
    expect(r.conferir).toHaveLength(0);
  });

  it("cobrança contratual sem venda ligada a contrato vira conferência", () => {
    const semItens = cobranca({ vendas: [] });
    const r = apurarComissao({ mes: "2026-12", contratos: [contrato()], cobrancas: [semItens] });
    expect(r.conferir).toHaveLength(1);
  });

  it("leva fora da janela não entra", () => {
    const c = contrato({ leva: "2027-03", fidelidade: "2027-03-15", reajusteEm: "2027-02-20" });
    const r = apurarComissao({ mes: "2026-12", contratos: [c], cobrancas: [cobranca({ pagaEm: "2027-02-25" })] });
    expect(r.linhas).toHaveLength(0);
    expect(r.aguardando).toHaveLength(0);
  });

  it("reajuste do ano passado não vira renovação paga", () => {
    const c = contrato({ reajusteEm: "2025-11-20", reajusteDoRetrato: "2025-11-20" });
    const r = apurarComissao({ mes: "2026-12", contratos: [c], cobrancas: [cobranca()] });
    expect(r.linhas).toHaveLength(0);
    expect(r.semReajusteDoCiclo).toBe(1);
  });

  it("pago sem como saber o valor de antes vai para conferência", () => {
    const c = contrato({ valorCentavos: 10_463, reajusteDoRetrato: "2026-11-24", reajustePct: null });
    const r = apurarComissao({ mes: "2026-12", contratos: [c], cobrancas: [cobranca()] });
    expect(r.linhas).toHaveLength(0);
    expect(r.conferir).toHaveLength(1);
  });

  it("a venda um centavo abaixo do contrato é o ciclo novo (arredondamento do Conexa)", () => {
    const cob = cobranca({ valorPagoCentavos: 10_462, vendas: [{ id: 900, contratoId: 100, valorCentavos: 10_462 }] });
    const r = apurarComissao({ mes: "2026-12", contratos: [contrato()], cobrancas: [cob] });
    expect(r.linhas).toHaveLength(1);
  });

  it("dois centavos abaixo já não cobre, e não é a fatura antiga: conferência", () => {
    const cob = cobranca({ valorPagoCentavos: 10_461, vendas: [{ id: 900, contratoId: 100, valorCentavos: 10_461 }] });
    const r = apurarComissao({ mes: "2026-12", contratos: [contrato()], cobrancas: [cob] });
    expect(r.linhas).toHaveLength(0);
    expect(r.conferir).toHaveLength(1);
  });

  it("contrato de R$ 0 não entra em lista nenhuma", () => {
    const c = contrato({ valorCentavos: 0, valorAtualCentavos: 0 });
    const r = apurarComissao({ mes: "2026-12", contratos: [c], cobrancas: [cobranca()] });
    expect(r.linhas).toHaveLength(0);
    expect(r.conferir).toHaveLength(0);
    expect(r.aguardando).toHaveLength(0);
  });

  it("quatro contratos numa fatura só contam os quatro", () => {
    const contratos = [1, 2, 3, 4].map((i) => contrato({ contratoId: 100 + i }));
    const cob = cobranca({
      valorPagoCentavos: 4 * 10_463,
      vendas: [1, 2, 3, 4].map((i) => ({ id: 900 + i, contratoId: 100 + i, valorCentavos: 10_463 })),
    });
    const r = apurarComissao({ mes: "2026-12", contratos, cobrancas: [cob] });
    expect(r.linhas).toHaveLength(4);
    expect(r.totalCentavos).toBe(4 * 463);
  });
});

describe("divisão", () => {
  it("50% para cada um", () => {
    expect(dividir(179_196)).toEqual([
      { nome: "Pedro", centavos: 89_598 },
      { nome: "Laércio", centavos: 89_598 },
    ]);
  });

  it("o centavo ímpar não some", () => {
    const partes = dividir(179_197);
    expect(partes[0].centavos + partes[1].centavos).toBe(179_197);
  });
});

describe("vendas gravadas na cobrança", () => {
  it("lê id, contrato e valor do item classificado das notas fiscais", () => {
    expect(
      vendasGravadas([
        { id: 1, contratoId: 7, valorCentavos: 100, nome: "x" },
        { id: "2", contratoId: null, valorCentavos: null },
        { nome: "sem id" },
      ]),
    ).toEqual([
      { id: 1, contratoId: 7, valorCentavos: 100, nome: "x" },
      { id: 2, contratoId: null, valorCentavos: null, nome: null },
    ]);
  });

  it("o que não é lista vira lista vazia", () => {
    expect(vendasGravadas(null)).toEqual([]);
  });
});

describe("periodicidade pelo nome do plano", () => {
  it("lê a cobrança do nome", () => {
    expect(periodicidadeDoNome("Contrato: Sala 06  - Loja 14 Mensal")).toBe("monthly");
    expect(periodicidadeDoNome("EV - Endereço Fiscal Litoral Anual")).toBe("yearly");
    expect(periodicidadeDoNome("Plano Semestral")).toBe("semester");
  });

  it("bianual é duração, não cobrança", () => {
    expect(periodicidadeDoNome("Seatech - EV Litoral (Bianual) Mensal")).toBe("monthly");
    expect(periodicidadeDoNome("EV Litoral - Bianual Black")).toBeNull();
  });

  it("nome sem periodicidade, ou com duas, não vira palpite", () => {
    expect(periodicidadeDoNome("Sala Privativa")).toBeNull();
    expect(periodicidadeDoNome("Mensal ou Anual")).toBeNull();
    expect(periodicidadeDoNome(null)).toBeNull();
  });
});

describe("troca de contrato (o 2190: \"conta como tal\")", () => {
  /** O contrato da leva de dezembro que acabou: R$ 1.847,78, sem lote no ciclo. */
  const antigo = contrato({
    contratoId: 5025,
    clienteId: 2190,
    plano: "Contrato: Sala 09 - Loja 14 Mensal",
    valorCentavos: 184_778,
    valorAtualCentavos: 184_778,
    reajusteEm: "2025-11-20",
  });
  /** O contrato novo, ativo hoje, sem fidelidade no Conexa. */
  const novo: ContratoAtivo = {
    contratoId: 12926,
    clienteId: 2190,
    plano: "Contrato: Sala 06  - Loja 14 Mensal",
    valorCentavos: 370_000,
    fidelidade: null,
  };
  const pagaNovo = cobranca({
    id: 32930,
    clienteId: 2190,
    valorPagoCentavos: 370_000,
    vendas: [{ id: 950, contratoId: 12926, valorCentavos: 370_000 }],
  });

  it("o contrato novo pago na janela da renovação conta, com a diferença para o que acabou", () => {
    const r = apurarComissao({ mes: "2026-12", contratos: [antigo], cobrancas: [pagaNovo], ativos: [novo] });
    expect(r.linhas).toHaveLength(1);
    expect(r.linhas[0]).toMatchObject({
      contratoId: 12926,
      contratoAnteriorId: 5025,
      origemDoAnterior: "troca",
      leva: "2026-12",
      anteriorCentavos: 184_778,
      diferencaCentavos: 185_222,
      comissaoCentavos: TETO_PADRAO_CENTAVOS,
      tetoAplicado: true,
      cobrancaId: 32930,
    });
    // O que acabou não fica aguardando nem conta como sem reajuste.
    expect(r.aguardando).toHaveLength(0);
    expect(r.semReajusteDoCiclo).toBe(0);
  });

  it("com o lote do ciclo no que acabou, o de antes é o da véspera do lote", () => {
    const reajustado = { ...antigo, valorCentavos: 184_778, valorAtualCentavos: 193_333, reajusteEm: "2026-11-24" };
    const r = apurarComissao({ mes: "2026-12", contratos: [reajustado], cobrancas: [pagaNovo], ativos: [novo] });
    expect(r.linhas[0].anteriorCentavos).toBe(184_778);
  });

  it("no plano novo anual, a diferença é por mês dos dois lados", () => {
    const anual = { ...novo, plano: "Sala 06 Anual", valorCentavos: 2_400_000 };
    const cob = cobranca({ id: 32930, clienteId: 2190, valorPagoCentavos: 2_400_000, vendas: [{ id: 950, contratoId: 12926, valorCentavos: 2_400_000 }] });
    const r = apurarComissao({ mes: "2026-12", contratos: [antigo], cobrancas: [cob], ativos: [anual] });
    expect(r.linhas[0].diferencaCentavos).toBe(200_000 - 184_778);
  });

  it("enquanto o contrato que acabou estiver ativo, não é troca", () => {
    const ativoAinda: ContratoAtivo = { contratoId: 5025, clienteId: 2190, plano: null, valorCentavos: 184_778, fidelidade: "2026-12-15" };
    const r = apurarComissao({ mes: "2026-12", contratos: [antigo], cobrancas: [pagaNovo], ativos: [novo, ativoAinda] });
    expect(r.linhas).toHaveLength(0);
  });

  it("contrato novo pago longe da renovação não é troca", () => {
    const tarde = { ...pagaNovo, pagaEm: "2027-03-10" };
    const r = apurarComissao({ mes: "2027-03", contratos: [antigo], cobrancas: [tarde], ativos: [novo] });
    expect(r.linhas).toHaveLength(0);
  });

  it("contrato MAIS ANTIGO que o que acabou não é a troca dele", () => {
    const velho = { ...novo, contratoId: 4000 };
    const cob = cobranca({ id: 32930, clienteId: 2190, valorPagoCentavos: 370_000, vendas: [{ id: 950, contratoId: 4000, valorCentavos: 370_000 }] });
    const r = apurarComissao({ mes: "2026-12", contratos: [antigo], cobrancas: [cob], ativos: [velho] });
    expect(r.linhas).toHaveLength(0);
  });

  it("dois contratos novos para um que acabou: uma pessoa decide", () => {
    const outro = { ...novo, contratoId: 12927 };
    const cob = cobranca({
      id: 32930,
      clienteId: 2190,
      valorPagoCentavos: 740_000,
      vendas: [
        { id: 950, contratoId: 12926, valorCentavos: 370_000 },
        { id: 951, contratoId: 12927, valorCentavos: 370_000 },
      ],
    });
    const r = apurarComissao({ mes: "2026-12", contratos: [antigo], cobrancas: [cob], ativos: [novo, outro] });
    expect(r.linhas).toHaveLength(0);
    expect(r.conferir).toHaveLength(1);
    expect(r.conferir[0].motivo).toContain("2 contratos novos");
  });

  it("plano novo cujo nome não diz a periodicidade: conferência", () => {
    const semNome = { ...novo, plano: "Sala Privativa 06" };
    const r = apurarComissao({ mes: "2026-12", contratos: [antigo], cobrancas: [pagaNovo], ativos: [semNome] });
    expect(r.linhas).toHaveLength(0);
    expect(r.conferir[0].motivo).toContain("mensal, semestral ou anual");
  });

  it("troca paga em outro mês conta lá", () => {
    const r = apurarComissao({ mes: "2027-01", contratos: [antigo], cobrancas: [pagaNovo], ativos: [novo] });
    expect(r.linhas).toHaveLength(0);
    expect(r.pagosEmOutroMes).toBe(1);
    expect(r.aguardando).toHaveLength(0);
  });

  it("sem a foto dos contratos ativos, a troca não é procurada", () => {
    const r = apurarComissao({ mes: "2026-12", contratos: [antigo], cobrancas: [pagaNovo] });
    expect(r.linhas).toHaveLength(0);
  });

  it("o que acabou FORA do retrato da janela vira conferência, sem contar (novembro/2026)", () => {
    const ultimoDoAntigo = cobranca({
      id: 31572,
      clienteId: 2190,
      pagaEm: "2026-10-20",
      valorPagoCentavos: 184_778,
      vendas: [{ id: 940, contratoId: 5025, valorCentavos: 184_778, nome: "Contrato: Sala 09 - Loja 14 Mensal" }],
    });
    const primeiroDoNovo = { ...pagaNovo, pagaEm: "2026-11-13" };
    const r = apurarComissao({
      mes: "2026-11",
      contratos: [],
      cobrancas: [ultimoDoAntigo, primeiroDoNovo],
      ativos: [novo],
    });
    expect(r.linhas).toHaveLength(0);
    expect(r.conferir).toHaveLength(1);
    expect(r.conferir[0]).toMatchObject({ contratoId: 12926, leva: null });
    expect(r.conferir[0].motivo).toContain("5025");
  });

  describe("o mesmo contrato refeito na One (o 1717: \"esse abaixo não é renovação não\")", () => {
    const PLANO = "Contrato: Sala 03 - Loja 14 Mensal";
    /** 13344 (Seahub) pago em 09/12; 13383 (One) criado em 15/12 com o mesmo início, plano e valor. */
    const antigoPago = cobranca({
      id: 35138,
      empresaId: 3,
      clienteId: 1717,
      pagaEm: "2026-12-09",
      valorPagoCentavos: 180_000,
      vendas: [{ id: 103_603, contratoId: 13_344, valorCentavos: 180_000, nome: PLANO }],
    });
    const novoPago = cobranca({
      id: 35373,
      empresaId: 5,
      clienteId: 1717,
      pagaEm: "2026-12-15",
      valorPagoCentavos: 180_000,
      vendas: [{ id: 103_783, contratoId: 13_383, valorCentavos: 180_000, nome: PLANO }],
    });
    const refeito: ContratoAtivo = {
      contratoId: 13_383,
      clienteId: 1717,
      plano: PLANO,
      valorCentavos: 180_000,
      fidelidade: "2027-12-08",
    };
    const apurar = (novo: ContratoAtivo, antigo = antigoPago) =>
      apurarComissao({ mes: "2026-12", contratos: [], cobrancas: [antigo, novoPago], ativos: [novo] });

    it("mesmo plano e mesmo valor: nada para conferir e nada conta", () => {
      const r = apurar(refeito);
      expect(r.conferir).toHaveLength(0);
      expect(r.linhas).toHaveLength(0);
    });

    it("mesmo plano por um valor MENOR também não tem diferença a comissionar", () => {
      expect(apurar({ ...refeito, valorCentavos: 150_000 }).conferir).toHaveLength(0);
    });

    it("o nome do plano é comparado sem acento, caixa nem espaço repetido", () => {
      const r = apurar({ ...refeito, plano: "CONTRATO:  Sala 03 - Loja 14   Mensal" });
      expect(r.conferir).toHaveLength(0);
    });

    it("mesmo plano por um valor MAIOR continua para conferir: pode ser a renovação", () => {
      const r = apurar({ ...refeito, valorCentavos: 200_000 });
      expect(r.conferir).toHaveLength(1);
      expect(r.conferir[0]).toMatchObject({ contratoId: 13_383, leva: null });
      expect(r.conferir[0].motivo).toContain("13344");
    });

    it("plano com outro nome continua para conferir, mesmo com o valor igual (a periodicidade pode ser outra)", () => {
      const r = apurar({ ...refeito, plano: "Contrato: Sala 03 - Loja 14 Anual" });
      expect(r.conferir).toHaveLength(1);
    });

    describe("outra sala, outro nome, a mesma periodicidade (o 5670: \"Esse não é renovação\")", () => {
      /** 12095 (Seahub) pago a R$ 3.350,00 até 25/11; 13364 (One) pago em 23/12 a R$ 2.700,00. */
      const antigo5670 = cobranca({
        id: 33_460,
        empresaId: 3,
        clienteId: 5670,
        pagaEm: "2026-11-25",
        valorPagoCentavos: 335_000,
        vendas: [{ id: 104_001, contratoId: 12_095, valorCentavos: 335_000, nome: "Contrato: Sala 05 - Loja 24 Mensal" }],
      });
      const novo5670Pago = cobranca({
        id: 35_337,
        empresaId: 5,
        clienteId: 5670,
        pagaEm: "2026-12-23",
        valorPagoCentavos: 270_000,
        vendas: [{ id: 104_002, contratoId: 13_364, valorCentavos: 270_000, nome: "Contrato: Sala 07 - Loja 26 (ONE) Mensal" }],
      });
      const novo5670: ContratoAtivo = {
        contratoId: 13_364,
        clienteId: 5670,
        plano: "Contrato: Sala 07 - Loja 26 (ONE) Mensal",
        valorCentavos: 270_000,
        fidelidade: "2027-12-13",
      };
      const apurar5670 = (novo: ContratoAtivo) =>
        apurarComissao({ mes: "2026-12", contratos: [], cobrancas: [antigo5670, novo5670Pago], ativos: [novo] });

      it("valor menor na mesma periodicidade: nada para conferir e nada conta", () => {
        const r = apurar5670(novo5670);
        expect(r.conferir).toHaveLength(0);
        expect(r.linhas).toHaveLength(0);
      });

      it("valor IGUAL também não tem diferença", () => {
        expect(apurar5670({ ...novo5670, valorCentavos: 335_000 }).conferir).toHaveLength(0);
      });

      it("valor MAIOR continua para conferir, mesmo com a troca de nome", () => {
        const r = apurar5670({ ...novo5670, valorCentavos: 400_000 });
        expect(r.conferir).toHaveLength(1);
        expect(r.conferir[0].motivo).toContain("12095");
      });

      it("periodicidade diferente no nome continua para conferir (o valor cru não se compara)", () => {
        const r = apurar5670({ ...novo5670, plano: "Contrato: Sala 07 - Loja 26 (ONE) Anual" });
        expect(r.conferir).toHaveLength(1);
      });

      it("nome do plano novo sem periodicidade continua para conferir", () => {
        const r = apurar5670({ ...novo5670, plano: "Contrato: Sala 07 - Loja 26 (ONE)" });
        expect(r.conferir).toHaveLength(1);
      });

      it("nome do que acabou sem periodicidade e diferente do novo continua para conferir", () => {
        const semPeriodo = cobranca({
          ...antigo5670,
          vendas: [{ id: 104_001, contratoId: 12_095, valorCentavos: 335_000, nome: "Contrato: Sala 05 - Loja 24" }],
        });
        const r = apurarComissao({
          mes: "2026-12",
          contratos: [],
          cobrancas: [semPeriodo, novo5670Pago],
          ativos: [novo5670],
        });
        expect(r.conferir).toHaveLength(1);
      });
    });

    it("sem valor legível no que acabou, não se conclui nada", () => {
      const semValor = cobranca({
        ...antigoPago,
        vendas: [{ id: 103_603, contratoId: 13_344, valorCentavos: null, nome: PLANO }],
      });
      expect(apurar(refeito, semValor).conferir).toHaveLength(1);
    });

    it("o outro contrato que acabou do mesmo cliente ainda é listado", () => {
      const outro = cobranca({
        id: 35140,
        empresaId: 3,
        clienteId: 1717,
        pagaEm: "2026-12-10",
        valorPagoCentavos: 90_000,
        vendas: [{ id: 103_610, contratoId: 13_350, valorCentavos: 90_000, nome: "Contrato: Sala 04 - Loja 14 Mensal" }],
      });
      const r = apurarComissao({
        mes: "2026-12",
        contratos: [],
        cobrancas: [antigoPago, outro, novoPago],
        ativos: [refeito],
      });
      expect(r.conferir).toHaveLength(1);
      expect(r.conferir[0].motivo).toContain("13350");
      expect(r.conferir[0].motivo).not.toContain("13344");
    });
  });

  it("sem contrato que acabou perto, o contrato novo é só venda nova", () => {
    const r = apurarComissao({ mes: "2026-12", contratos: [], cobrancas: [pagaNovo], ativos: [novo] });
    expect(r.conferir).toHaveLength(0);
  });
});
