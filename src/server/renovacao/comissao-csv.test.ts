import { describe, expect, it } from "vitest";

import { apurarComissao, type ContratoDaComissao } from "./comissao";
import { comissaoParaCsv, nomeDaPlanilhaDaComissao } from "./comissao-csv";

const contrato: ContratoDaComissao = {
  contratoId: 100,
  clienteId: 10,
  leva: "2026-12",
  fidelidade: "2026-12-15",
  plano: "Endereço Fiscal",
  periodicidade: "yearly",
  valorCentavos: 130_800,
  valorAtualCentavos: 136_372,
  reajusteDoRetrato: "2025-11-20",
  reajusteEm: "2026-11-24",
  reajustePct: 4.26,
  reajusteIndice: "IPCA",
};

const apuracao = apurarComissao({
  mes: "2026-12",
  contratos: [contrato, { ...contrato, contratoId: 101, clienteId: 11 }],
  cobrancas: [
    {
      id: 5000,
      empresaId: 3,
      clienteId: 10,
      tipo: "contractual",
      pagaEm: "2026-12-10",
      valorPagoCentavos: 136_372,
      vendas: [{ id: 900, contratoId: 100, valorCentavos: 136_372 }],
    },
  ],
});

describe("planilha da comissão", () => {
  const csv = comissaoParaCsv(apuracao, { 100: "(10) EMPRESA; TESTE" });
  const linhas = csv.replace(/^﻿/, "").split("\r\n");

  it("abre com BOM e fecha com CRLF, para o Excel em português", () => {
    expect(csv.startsWith("﻿")).toBe(true);
    expect(csv.endsWith("\r\n")).toBe(true);
  });

  it("a linha que conta traz vírgula no decimal e escapa o ponto e vírgula do nome", () => {
    expect(linhas[1]).toContain('Conta;"(10) EMPRESA; TESTE";10;100');
    expect(linhas[1]).toContain(";1308,00;");
    expect(linhas[1]).toContain(";Anual;");
    expect(linhas[1]).toContain(";4,64;");
  });

  it("o que não foi pago aparece como aguardando, sem comissão", () => {
    expect(linhas.some((l) => l.startsWith("Aguardando pagamento;;11;101"))).toBe(true);
  });

  it("o total e a divisão ficam no fim", () => {
    expect(linhas.find((l) => l.startsWith("Total;"))).toContain(";4,64;");
    expect(linhas.find((l) => l.startsWith("Pedro;"))).toContain(";2,32;");
    expect(linhas.find((l) => l.startsWith("Laércio;"))).toContain(";2,32;");
  });

  it("a troca de contrato diz qual contrato acabou", () => {
    const troca = apurarComissao({
      mes: "2026-12",
      contratos: [{ ...contrato, contratoId: 50, periodicidade: "monthly", valorCentavos: 10_000, valorAtualCentavos: 10_000, reajusteEm: "2025-11-20" }],
      cobrancas: [
        {
          id: 6000,
          empresaId: 3,
          clienteId: 10,
          tipo: "contractual",
          pagaEm: "2026-12-10",
          valorPagoCentavos: 12_000,
          vendas: [{ id: 990, contratoId: 200, valorCentavos: 12_000 }],
        },
      ],
      ativos: [{ contratoId: 200, clienteId: 10, plano: "Sala 02 Mensal", valorCentavos: 12_000, fidelidade: null }],
    });
    const linha = comissaoParaCsv(troca).split("\r\n")[1];
    expect(linha).toContain(";10;200;50;Sala 02 Mensal;2026-12;Mensal;100,00;Contrato anterior (troca de contrato);120,00;20,00;20,00;");
  });

  it("diz de qual fatura saiu o valor anterior, e quando o pagamento veio sem venda", () => {
    const r = apurarComissao({
      mes: "2026-12",
      contratos: [{ ...contrato, periodicidade: "monthly", valorCentavos: 10_000, valorAtualCentavos: 10_463 }],
      cobrancas: [
        {
          id: 4000,
          empresaId: 3,
          clienteId: 10,
          tipo: "contractual",
          pagaEm: "2026-10-05",
          valorPagoCentavos: 9_000,
          vendas: [{ id: 800, contratoId: 100, valorCentavos: 9_000 }],
        },
        {
          id: 5100,
          empresaId: 3,
          clienteId: 10,
          tipo: "loose",
          pagaEm: "2026-12-08",
          valorPagoCentavos: 10_463,
          valorCentavos: 10_463,
          semVendaLigada: true,
          vendas: [],
        },
      ],
    });
    const linha = comissaoParaCsv(r).split("\r\n")[1];
    expect(linha).toContain(";90,00;Fatura anterior ao reajuste (cobrança 4000);104,63;14,63;14,63;");
    expect(linha).toContain(";5100;2026-12-08;Paga por cobrança sem venda ligada, no valor exato do contrato renovado");
  });

  it("o arquivo leva o mês no nome", () => {
    expect(nomeDaPlanilhaDaComissao("2026-12")).toBe("comissao-de-renovacao-2026-12.csv");
  });
});
