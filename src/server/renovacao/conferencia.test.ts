import { describe, expect, it } from "vitest";

import type { TarefaDoFluxo } from "./clickup";
import {
  contarPorSituacao,
  conferirDatas,
  diferencaEmDias,
  ORDEM_DAS_SITUACOES,
  statusDeClienteAtivo,
} from "./conferencia";
import type { ContratoDaLeva } from "./regras";

/**
 * A conferência das datas da base inteira (aba "Conferência de datas" de
 * /renovacoes): DATA DE REAJUSTE do ClickUp contra a fidelidade do Conexa.
 * Os casos com nome são os que a base real tem.
 */

function contrato(id: number, clienteId: number, extra: Partial<ContratoDaLeva> = {}): ContratoDaLeva {
  return {
    id,
    clienteId,
    fidelidade: "2026-12-04",
    valor: 99.9,
    periodicidade: "monthly",
    inicio: "2025-12-04",
    fim: null,
    ativo: true,
    reajusteEm: null,
    reajustePct: null,
    reajusteIndice: null,
    resumo: "EV - Endereço Fiscal Litoral Mensal",
    ...extra,
  };
}

function tarefa(id: string, clienteId: number | null, extra: Partial<TarefaDoFluxo> = {}): TarefaDoFluxo {
  return {
    id,
    nome: clienteId ? `(${clienteId}) CLIENTE ${clienteId}` : "SEM NÚMERO NO NOME",
    status: "ongoing",
    url: `https://app.clickup.com/t/${id}`,
    clienteId,
    atualizadaEm: null,
    valor: 99.9,
    dataDeReajuste: "2026-12-04",
    ...extra,
  };
}

describe("diferencaEmDias", () => {
  it("é a data da tarefa menos a fidelidade; negativo = a tarefa está antes", () => {
    expect(diferencaEmDias("2026-12-04", "2026-12-04")).toBe(0);
    expect(diferencaEmDias("2026-12-04", "2026-12-03")).toBe(-1);
    expect(diferencaEmDias("2026-12-01", "2027-12-01")).toBe(365);
    expect(diferencaEmDias(null, "2026-12-01")).toBeNull();
    expect(diferencaEmDias("2026-12-01", null)).toBeNull();
  });
});

describe("conferirDatas", () => {
  it("data igual bate", () => {
    const [linha] = conferirDatas([contrato(1, 10)], [tarefa("a", 10)]);
    expect(linha).toMatchObject({ situacao: "bate", contratoId: 1, tarefaId: "a", diferencaDias: 0 });
  });

  it("⚠ o dia a menos do n8n aparece como diferente, com o sinal", () => {
    const [linha] = conferirDatas([contrato(1, 10)], [tarefa("a", 10, { dataDeReajuste: "2026-12-03" })]);
    expect(linha).toMatchObject({ situacao: "diferente", diferencaDias: -1 });
  });

  it("⚠ a data de 2027 da edição em lote casa PELO VALOR e aparece como diferente", () => {
    // 24/11/2026: uma ação em massa gravou 01/12/2027 em 51 tarefas. Longe da
    // fidelidade, só o valor liga a tarefa ao contrato — e é isso que se quer ver.
    const [linha] = conferirDatas(
      [contrato(1, 10, { fidelidade: "2026-12-04" })],
      [tarefa("a", 10, { dataDeReajuste: "2027-12-01" })],
    );
    expect(linha).toMatchObject({ situacao: "diferente", diferencaDias: 362 });
  });

  it("tarefa sem DATA DE REAJUSTE", () => {
    const [linha] = conferirDatas([contrato(1, 10)], [tarefa("a", 10, { dataDeReajuste: null })]);
    expect(linha.situacao).toBe("tarefa_sem_data");
  });

  it("contrato sem fidelidade", () => {
    const [linha] = conferirDatas([contrato(1, 10, { fidelidade: null })], [tarefa("a", 10)]);
    expect(linha.situacao).toBe("sem_fidelidade");
  });

  it("contrato ativo de cliente sem tarefa ativa", () => {
    const [linha] = conferirDatas([contrato(1, 10)], []);
    expect(linha).toMatchObject({ situacao: "sem_tarefa", contratoId: 1, tarefaId: null });
  });

  it("um contrato e uma tarefa com outra data E outro valor: não casa, mas a tarefa vai ao lado", () => {
    const [linha] = conferirDatas(
      [contrato(1, 10, { fidelidade: "2026-12-04", valor: 119 })],
      [tarefa("a", 10, { dataDeReajuste: "2026-06-01", valor: 89 })],
    );
    expect(linha).toMatchObject({
      situacao: "nao_casou",
      contratoId: 1,
      tarefaId: "a",
      dataDeReajuste: "2026-06-01",
      diferencaDias: -186,
    });
    expect(linha.motivo).toMatch(/outra data e outro valor/);
  });

  it("dois contratos iguais e uma tarefa: um casa, o outro não, e o motivo é dito", () => {
    const linhas = conferirDatas([contrato(1, 10), contrato(2, 10)], [tarefa("a", 10)]);
    expect(linhas.filter((l) => l.situacao === "bate")).toHaveLength(1);
    const sobra = linhas.find((l) => l.situacao === "nao_casou");
    expect(sobra?.motivo).toMatch(/já pertencem a outros contratos iguais/);
  });

  it("dois produtos do mesmo cliente casam cada um com a sua tarefa pelo valor (o 1858)", () => {
    const linhas = conferirDatas(
      [
        contrato(1, 1858, { valor: 89, fidelidade: "2026-12-10" }),
        contrato(2, 1858, { valor: 5800, fidelidade: "2026-12-12" }),
      ],
      [
        tarefa("ev", 1858, { valor: 89, dataDeReajuste: "2026-12-09" }),
        tarefa("sp", 1858, { valor: 5800, dataDeReajuste: "2026-12-12" }),
      ],
    );
    expect(linhas.find((l) => l.contratoId === 1)).toMatchObject({ tarefaId: "ev", situacao: "diferente", diferencaDias: -1 });
    expect(linhas.find((l) => l.contratoId === 2)).toMatchObject({ tarefaId: "sp", situacao: "bate" });
  });

  it("tarefa que sobra num cliente com contrato vira tarefa sem contrato", () => {
    const linhas = conferirDatas(
      [contrato(1, 10)],
      [tarefa("a", 10), tarefa("b", 10, { valor: 50, dataDeReajuste: "2025-01-01" })],
    );
    expect(linhas.find((l) => l.tarefaId === "a")?.situacao).toBe("bate");
    expect(linhas.find((l) => l.tarefaId === "b")).toMatchObject({ situacao: "tarefa_sem_contrato", clienteId: 10 });
  });

  it("tarefa de cliente sem contrato ativo, e tarefa sem número no nome", () => {
    const linhas = conferirDatas([], [tarefa("a", 77), tarefa("b", null)]);
    expect(linhas.map((l) => l.situacao)).toEqual(["tarefa_sem_contrato", "tarefa_sem_contrato"]);
    expect(linhas.find((l) => l.tarefaId === "a")?.motivo).toMatch(/não tem contrato ativo/);
    expect(linhas.find((l) => l.tarefaId === "b")?.motivo).toMatch(/número do cliente/);
  });

  it("⚠ tarefa da ONE Empreendimentos fica de fora: o (72) dela não é o 72 da Seahub", () => {
    const linhas = conferirDatas(
      [contrato(1, 72)],
      [tarefa("one", null, { deOutraConta: true, nome: "(72) BANDEIRANTES" })],
    );
    expect(linhas).toHaveLength(1);
    expect(linhas[0]).toMatchObject({ situacao: "sem_tarefa", contratoId: 1 });
  });

  it("a linha leva a unidade do contrato (a One aparece, marcada); a tarefa sem contrato vai sem", () => {
    const linhas = conferirDatas(
      [contrato(1, 10, { unidade: 3 }), contrato(13199, 6185, { unidade: 5 })],
      [tarefa("a", 10), tarefa("b", 77)],
    );
    expect(linhas.find((l) => l.contratoId === 1)).toMatchObject({ situacao: "bate", unidade: 3 });
    expect(linhas.find((l) => l.contratoId === 13199)).toMatchObject({ situacao: "sem_tarefa", unidade: 5 });
    expect(linhas.find((l) => l.tarefaId === "b")).toMatchObject({ situacao: "tarefa_sem_contrato", unidade: null });
  });

  it("contrato inativo não entra", () => {
    expect(conferirDatas([contrato(1, 10, { ativo: false })], [])).toEqual([]);
  });

  it("o que pede ação vem primeiro, e a maior diferença antes da menor", () => {
    const linhas = conferirDatas(
      [contrato(1, 10), contrato(2, 20), contrato(3, 30)],
      [
        tarefa("a", 10),
        tarefa("b", 20, { dataDeReajuste: "2026-12-03" }),
        tarefa("c", 30, { dataDeReajuste: "2027-12-01" }),
      ],
    );
    expect(linhas.map((l) => l.tarefaId)).toEqual(["c", "b", "a"]);
  });
});

describe("contarPorSituacao", () => {
  it("devolve as sete situações, inclusive as que têm zero", () => {
    const contagem = contarPorSituacao([{ situacao: "bate" }, { situacao: "bate" }, { situacao: "diferente" }]);
    expect(Object.keys(contagem).sort()).toEqual([...ORDEM_DAS_SITUACOES].sort());
    expect(contagem).toMatchObject({ bate: 2, diferente: 1, sem_tarefa: 0 });
  });
});

describe("statusDeClienteAtivo", () => {
  it("⚠ tira os status encerrados pelo TIPO, e mantém os nomes com emoji como vieram", () => {
    // Os status reais da Base de clientes (30/11/2026), resumidos.
    const status = statusDeClienteAtivo([
      { status: "📝 contrato", type: "open" },
      { status: "🏃‍♂️onboarding", type: "custom" },
      { status: "ongoing", type: "custom" },
      { status: "cortesia", type: "custom" },
      { status: "negativado", type: "done" },
      { status: "inativo", type: "done" },
      { status: "black list*", type: "done" },
      { status: "done", type: "closed" },
    ]);
    expect(status).toEqual(["📝 contrato", "🏃‍♂️onboarding", "ongoing", "cortesia"]);
  });
});
