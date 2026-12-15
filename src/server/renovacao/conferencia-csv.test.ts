import { describe, expect, it } from "vitest";

import type { LinhaDaConferencia } from "./conferencia";
import { conferenciaParaCsv, nomeDaPlanilha } from "./conferencia-csv";

const LINHA: LinhaDaConferencia = {
  situacao: "diferente",
  contratoId: 13284,
  clienteId: 6207,
  unidade: 3,
  plano: "EV - Endereço Fiscal Litoral Mensal",
  fidelidade: "2027-11-30",
  valor: 119,
  tarefaId: "abc",
  tarefaNome: "(6207) EMPRESA; FILIAL \"CENTRO\"",
  tarefaUrl: "https://app.clickup.com/t/abc",
  tarefaStatus: "ongoing",
  dataDeReajuste: "2027-11-29",
  diferencaDias: -1,
  motivo: null,
};

describe("conferenciaParaCsv", () => {
  it("BOM, separador ; e CRLF, para o Excel em português", () => {
    const csv = conferenciaParaCsv([LINHA]);
    expect(csv.startsWith("﻿Situação;Cliente (Conexa);")).toBe(true);
    expect(csv.split("\r\n")).toHaveLength(3);
  });

  it("valor com vírgula decimal, rótulo da situação e campo com ; entre aspas", () => {
    const [, linha] = conferenciaParaCsv([LINHA]).split("\r\n");
    expect(linha).toContain("Datas diferentes;6207;");
    expect(linha).toContain('"(6207) EMPRESA; FILIAL ""CENTRO"""');
    expect(linha).toContain(";2027-11-29;2027-11-30;-1;13284;");
    expect(linha).toContain(";119,00;");
  });

  it("a unidade vai na ÚLTIMA coluna, pelo nome curto: quem usa a planilha não perde a posição das outras", () => {
    const [cabecalho, seahub] = conferenciaParaCsv([LINHA]).split("\r\n");
    expect(cabecalho.endsWith(";Observação;Unidade")).toBe(true);
    expect(seahub.endsWith(";Seahub")).toBe(true);
    const [, one] = conferenciaParaCsv([{ ...LINHA, unidade: 5 }]).split("\r\n");
    expect(one.endsWith(";One")).toBe(true);
    const [, semContrato] = conferenciaParaCsv([{ ...LINHA, unidade: null }]).split("\r\n");
    expect(semContrato.endsWith(";")).toBe(true);
  });

  it("nome do arquivo com o dia da foto", () => {
    expect(nomeDaPlanilha("2026-11-30")).toBe("conferencia-de-datas-2026-11-30.csv");
  });
});
