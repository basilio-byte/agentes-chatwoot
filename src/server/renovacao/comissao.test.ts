import { describe, expect, it } from "vitest";

import {
  apurarComissao,
  dividir,
  vendasGravadas,
  levasDaComissao,
  mesesDaComissao,
  reajusteDoCiclo,
  TETO_PADRAO_CENTAVOS,
  valorDeAntes,
  type CobrancaDaComissao,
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
  it("o retrato congelado no lote é o valor de antes", () => {
    expect(valorDeAntes(contrato())).toEqual({ centavos: 10_000, origem: "retrato" });
  });

  it("com o lote antes do retrato, calcula do percentual quando fecha no centavo", () => {
    const c = contrato({ valorCentavos: 10_463, reajusteDoRetrato: "2026-11-24" });
    expect(valorDeAntes(c)).toEqual({ centavos: 10_000, origem: "deduzido" });
  });

  it("calcula mesmo quando a volta erra um centavo (o Conexa arredonda diferente)", () => {
    const c = contrato({ valorCentavos: 10_474, valorAtualCentavos: 10_474, reajusteDoRetrato: "2026-11-24" });
    expect(valorDeAntes(c)).toEqual({ centavos: 10_011, origem: "deduzido" });
  });

  it("sem retrato de antes do lote e sem percentual, não há valor de antes", () => {
    const c = contrato({ valorCentavos: 10_463, reajusteDoRetrato: "2026-11-24", reajustePct: null });
    expect(valorDeAntes(c)).toHaveProperty("motivo");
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

  it("a fatura antiga paga depois do lote vai para conferência, não conta", () => {
    const antiga = cobranca({
      id: 4000,
      valorPagoCentavos: 10_000,
      vendas: [{ id: 800, contratoId: 100, valorCentavos: 10_000 }],
    });
    const r = apurarComissao({ mes: "2026-12", contratos: [contrato()], cobrancas: [antiga] });
    expect(r.linhas).toHaveLength(0);
    expect(r.conferir).toHaveLength(1);
    expect(r.conferir[0].motivo).toContain("4000");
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

  it("dois centavos abaixo já não cobre", () => {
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
      { id: 1, contratoId: 7, valorCentavos: 100 },
      { id: 2, contratoId: null, valorCentavos: null },
    ]);
  });

  it("o que não é lista vira lista vazia", () => {
    expect(vendasGravadas(null)).toEqual([]);
  });
});
