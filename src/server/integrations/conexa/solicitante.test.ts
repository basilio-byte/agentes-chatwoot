import { describe, expect, it } from "vitest";
import { escolherSolicitante, pessoaDaApi, pessoaParaCadastrar } from "./solicitante";

describe("pessoaDaApi", () => {
  it("o id vem de personId ou de id", () => {
    expect(pessoaDaApi({ personId: 3, name: "A" })).toEqual({ id: 3, nome: "A" });
    expect(pessoaDaApi({ id: 4 })).toEqual({ id: 4 });
  });

  it("lê a marca de inativa em booleano ou número", () => {
    expect(pessoaDaApi({ id: 1, isActive: false }).ativa).toBe(false);
    expect(pessoaDaApi({ id: 1, isActive: 0 }).ativa).toBe(false);
    expect(pessoaDaApi({ id: 1 }).ativa).toBeUndefined();
  });
});

describe("escolherSolicitante", () => {
  it("uma ativa, lista inteira: é ela", () => {
    expect(escolherSolicitante([{ id: 7 }], true)).toEqual({ tipo: "uma", id: 7 });
  });

  it("sem a marca de ativa conta como ativa — recusar por falta do campo travaria toda reserva", () => {
    expect(escolherSolicitante([{ id: 7, ativa: false }, { id: 8 }], true)).toEqual({ tipo: "uma", id: 8 });
  });

  it("nenhuma ativa com lista inteira: nenhuma", () => {
    expect(escolherSolicitante([{ id: 7, ativa: false }], true)).toEqual({ tipo: "nenhuma" });
  });

  it("⚠ mais de uma, ou lista cortada: devolve as opções em vez de escolher", () => {
    expect(escolherSolicitante([{ id: 7, nome: "A" }, { id: 8 }], true)).toEqual({
      tipo: "varias",
      opcoes: [{ id: 7, nome: "A" }, { id: 8 }],
      listaCompleta: true,
    });
    expect(escolherSolicitante([{ id: 7 }], false)).toMatchObject({ tipo: "varias", listaCompleta: false });
    expect(escolherSolicitante([], false)).toMatchObject({ tipo: "varias", opcoes: [] });
  });

  it("id que não é inteiro positivo não é pessoa", () => {
    expect(escolherSolicitante([{ id: Number.NaN }, { id: 9 }], true)).toEqual({ tipo: "uma", id: 9 });
  });
});

describe("pessoaParaCadastrar — a empresa nova que não tem ninguém para usar a sala", () => {
  // CPF público com dígito válido (o mesmo dos testes de identidade).
  const CPF = "792.221.104-04";
  const livre = { tipo: "livre" } as const;
  const naConversa = (...falas: string[]) => ({ tipo: "provar", falasDoCliente: falas }) as const;

  it("nome completo e CPF escrito pelo cliente: cadastra, com o CPF só em dígitos", () => {
    expect(
      pessoaParaCadastrar({
        nome: "  Maria   Exemplo ",
        cpf: CPF,
        exigencia: naConversa("CNPJ 00.394.460/0058-87", `cpf: ${CPF}`),
      }),
    ).toEqual({ ok: true, corpo: { name: "Maria Exemplo", cpf: "79222110404" } });
  });

  it("só o primeiro nome não basta: é quem entra no prédio", () => {
    const r = pessoaParaCadastrar({ nome: "Maria", cpf: CPF, exigencia: livre });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.motivo).toContain("nome completo");
  });

  it("CPF com dígito errado é recusado, mesmo escrito pelo cliente", () => {
    const r = pessoaParaCadastrar({
      nome: "Maria Exemplo",
      cpf: "792.221.104-05",
      exigencia: naConversa("792.221.104-05"),
    });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.motivo).toContain("não é válido");
  });

  it("⚠ CPF que o cliente não escreveu não vira pessoa — ela passaria a provar a identidade da empresa", () => {
    const r = pessoaParaCadastrar({
      nome: "Maria Exemplo",
      cpf: CPF,
      exigencia: naConversa("CNPJ 00.394.460/0058-87"),
    });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.motivo).toContain("não escreveu");
  });

  it("na mesa, no gatilho e no agendamento quem pede é a equipe: basta ser válido", () => {
    expect(pessoaParaCadastrar({ nome: "Maria Exemplo", cpf: CPF, exigencia: livre }).ok).toBe(true);
  });

  it("turno em segundo plano não cadastra ninguém", () => {
    expect(
      pessoaParaCadastrar({ nome: "Maria Exemplo", cpf: CPF, exigencia: { tipo: "semCliente" } }).ok,
    ).toBe(false);
  });
});
