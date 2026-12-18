import { beforeEach, describe, expect, it } from "vitest";

import type { ClienteDeAviso } from "@/server/alerta-de-saldo/conversa";
import {
  abrirConversaDoCliente,
  telefonesDoCliente,
  type ClienteParaConversa,
  type DependenciasDaConversa,
} from "./conversa-do-cliente";

/**
 * O que não pode errar: abrir a conversa de OUTRA pessoa (a busca do Chatwoot
 * casa trecho), duplicar contato, ou fazer qualquer coisa além de achar/abrir a
 * conversa — nada é enviado, atribuído, reaberto nem resolvido.
 */

type Contato = Awaited<ReturnType<ClienteDeAviso["buscarContatos"]>>[number];

let contatos: Contato[];
let conversas: { id: number; caixaId: number | null; status: string | null }[];
let chamadas: string[];

const chatwoot: ClienteDeAviso = {
  async buscarContatos(termo) {
    chamadas.push(`buscar ${termo}`);
    return contatos;
  },
  async criarContato(dados) {
    chamadas.push(`criarContato ${dados.telefone} caixa ${dados.caixaId}`);
    return { id: 900, sourceId: "src-novo" };
  },
  async vincularContatoACaixa(contatoId, caixaId) {
    chamadas.push(`vincular ${contatoId} caixa ${caixaId}`);
    return "src-vinculado";
  },
  async conversasDoContato(contatoId) {
    chamadas.push(`conversas ${contatoId}`);
    return conversas.map((c) => ({ ...c, ultimaAtividadeEm: null }));
  },
  async criarConversa(dados) {
    chamadas.push(`criarConversa ${dados.contatoId} ${dados.sourceId} caixa ${dados.caixaId}`);
    return 7000;
  },
  async enviarMensagem() {
    chamadas.push("enviarMensagem");
    return { id: 1 };
  },
};

function deps(cliente: ClienteParaConversa | null | Error): DependenciasDaConversa {
  return {
    async lerCliente() {
      if (cliente instanceof Error) throw cliente;
      return cliente;
    },
    chatwoot,
    urlDaConversa: (id) => `https://chat.exemplo/app/accounts/1/conversations/${id}`,
  };
}

const contato = (over: Partial<Contato> = {}): Contato => ({
  id: 10,
  nome: "Cliente",
  telefone: "+5584999991234",
  identificador: null,
  caixas: [{ caixaId: 31, sourceId: "src-31" }],
  ...over,
});

beforeEach(() => {
  contatos = [];
  conversas = [];
  chamadas = [];
});

describe("telefonesDoCliente", () => {
  it("o celular do cadastro vem primeiro, em E.164, sem repetir", () => {
    expect(
      telefonesDoCliente({
        celular: "(84) 99999-1234",
        telefones: ["84 99999-1234", "84988887777"],
      }),
    ).toEqual(["+5584999991234", "+5584988887777"]);
  });

  it("telefone fixo não vai: não tem WhatsApp", () => {
    expect(telefonesDoCliente({ celular: null, telefones: ["(84) 3211-1234", "8432111234"] })).toEqual([]);
    expect(telefonesDoCliente({ telefones: ["8432111234", "84988887777"] })).toEqual(["+5584988887777"]);
  });

  it("o nono dígito fica como o Conexa guarda (celular antigo, 8 dígitos começando em 9)", () => {
    expect(telefonesDoCliente({ celular: "84 9999-1234" })).toEqual(["+558499991234"]);
  });

  it("lixo e vazio viram lista vazia", () => {
    expect(telefonesDoCliente({ celular: "", telefones: ["", "abc", "123"] })).toEqual([]);
    expect(telefonesDoCliente({})).toEqual([]);
  });

  it("número de outro país é aceito com o +", () => {
    expect(telefonesDoCliente({ celular: "+351912345678" })).toEqual(["+351912345678"]);
  });
});

describe("abrirConversaDoCliente", () => {
  it("conversa aberta na caixa 31: leva para ela, sem criar nem enviar nada", async () => {
    contatos = [contato()];
    conversas = [
      { id: 111, caixaId: 31, status: "open" },
      { id: 222, caixaId: 29, status: "open" },
    ];
    const r = await abrirConversaDoCliente(1717, deps({ nome: "Cliente", celular: "84999991234" }));
    expect(r).toEqual({ ok: true, url: "https://chat.exemplo/app/accounts/1/conversations/111", nova: false });
    expect(chamadas.some((c) => /^(criar|vincular|enviar)/.test(c))).toBe(false);
  });

  it("sem conversa aberta, abre uma nova no contato que já existe", async () => {
    contatos = [contato()];
    conversas = [{ id: 111, caixaId: 31, status: "resolved" }];
    const r = await abrirConversaDoCliente(1717, deps({ nome: "Cliente", celular: "84999991234" }));
    expect(r).toEqual({ ok: true, url: "https://chat.exemplo/app/accounts/1/conversations/7000", nova: true });
    expect(chamadas).not.toContain("enviarMensagem");
    expect(chamadas.some((c) => c.startsWith("criarContato"))).toBe(false);
  });

  it("sem contato, cria contato e conversa na caixa 31", async () => {
    const r = await abrirConversaDoCliente(1717, deps({ nome: "Empresa X", telefones: ["84988887777"] }));
    expect(r.ok).toBe(true);
    expect(chamadas).toContain("criarContato +5584988887777 caixa 31");
    expect(chamadas.some((c) => c.startsWith("criarConversa 900 src-novo caixa 31"))).toBe(true);
    expect(chamadas).not.toContain("enviarMensagem");
  });

  it("⚠ não usa o contato de OUTRA pessoa que só tem os mesmos dígitos finais", async () => {
    contatos = [contato({ id: 55, telefone: "+5511999991234" })]; // mesmo final, outro DDD
    await abrirConversaDoCliente(1717, deps({ nome: "Cliente", celular: "84999991234" }));
    expect(chamadas).toContain("criarContato +5584999991234 caixa 31");
    expect(chamadas.some((c) => c.startsWith("conversas 55"))).toBe(false);
  });

  it("cliente sem celular: diz o motivo e não toca no Chatwoot", async () => {
    const r = await abrirConversaDoCliente(1717, deps({ nome: "Cliente", telefones: ["(84) 3211-1234"] }));
    expect(r).toMatchObject({ ok: false });
    expect(r.ok === false && r.motivo).toContain("celular");
    expect(chamadas).toEqual([]);
  });

  it("Conexa sem o cliente, ou fora do ar: motivo claro e nada no Chatwoot", async () => {
    const semCliente = await abrirConversaDoCliente(1717, deps(null));
    expect(semCliente.ok === false && semCliente.motivo).toContain("não tem o cliente 1717");
    const foraDoAr = await abrirConversaDoCliente(1717, deps(new Error("timeout")));
    expect(foraDoAr.ok === false && foraDoAr.motivo).toContain("Conexa");
    expect(chamadas).toEqual([]);
  });

  it("⚠ falha do Chatwoot não devolve o texto do erro (pode trazer o número do cliente)", async () => {
    const quebrado: DependenciasDaConversa = {
      ...deps({ nome: "Cliente", celular: "84999991234" }),
      chatwoot: {
        ...chatwoot,
        async buscarContatos() {
          throw new Error("Chatwoot respondeu 422: phone +5584999991234 invalid");
        },
      },
    };
    const r = await abrirConversaDoCliente(1717, quebrado);
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain("999991234");
  });

  it("id de cliente inválido é recusado sem chamar ninguém", async () => {
    for (const id of [0, -3, 1.5, Number.NaN]) {
      const r = await abrirConversaDoCliente(id, deps({ celular: "84999991234" }));
      expect(r.ok).toBe(false);
    }
    expect(chamadas).toEqual([]);
  });
});
