import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConexaApiError } from "@/server/integrations/conexa/client";

/**
 * A rodada das notas fiscais em modo sombra, com banco e Conexa simulados: o
 * que é lido, o que é gravado, e o que NÃO é lido de novo.
 */

// Segunda-feira, 05/10/2026, 10h em São Paulo.
const AGORA = new Date("2026-10-05T13:00:00Z");

type Linha = Record<string, unknown> & { id: string; cobrancaId: number; criadaEm: Date };

let linhas: Linha[] = [];
let ligada = true;
let config: Record<string, unknown> = {};
let conexaAberto = true;
let pagas: Array<Record<string, unknown>> = [];
let emAberto: Array<Record<string, unknown>> = [];
let vendas: Record<number, Record<string, unknown>> = {};
let produtos: Record<number, Record<string, unknown>> = {};
let chamadas: string[] = [];
let vendaQueFalha: number | null = null;
let estadoDaIntegracao: Record<string, unknown> = {};
/** As notas que a Spedy já recebeu (a tabela `NotaFiscalEmitida`), só o que `reclassificar` lê. */
let notasEmitidas: Array<{ cobrancaId: number; situacao: string; tentativas?: number; enviadaEm?: Date | null }> = [];

vi.mock("@/lib/db", () => ({
  db: {
    integration: {
      findUnique: async () => ({ enabled: ligada, config }),
      update: async ({ data }: { data: Record<string, unknown> }) => {
        estadoDaIntegracao = data;
        return {};
      },
    },
    notaFiscalEmitida: {
      // Interpreta o `OR` do código: situações vivas, ou reservada que já foi tentada/enviada.
      findMany: async ({
        where,
      }: {
        where: {
          cobrancaId: { in: number[] };
          OR: Array<{ situacao: string | { in: string[] }; OR?: Array<Record<string, unknown>> }>;
        };
      }) =>
        notasEmitidas.filter(
          (n) =>
            where.cobrancaId.in.includes(n.cobrancaId) &&
            where.OR.some((c) => {
              if (typeof c.situacao === "string") return c.situacao === n.situacao && ((n.tentativas ?? 0) > 0 || n.enviadaEm != null);
              return c.situacao.in.includes(n.situacao);
            }),
        ),
    },
    cobrancaFiscal: {
      findMany: async ({
        where,
      }: {
        where: { cobrancaId?: { in: number[] }; modo?: string; evento?: string; valorCentavos?: { gt: number } };
      }) => {
        if (where.cobrancaId) return linhas.filter((l) => where.cobrancaId!.in.includes(l.cobrancaId));
        // A varredura de `completarLeituras`: pagas, com valor.
        if (where.evento) {
          return linhas.filter(
            (l) => l.evento === where.evento && (l.valorCentavos as number) > (where.valorCentavos?.gt ?? -1),
          );
        }
        return linhas.filter((l) => l.modo === where.modo);
      },
      create: async ({ data }: { data: Omit<Linha, "id" | "criadaEm"> }) => {
        if (linhas.some((l) => l.cobrancaId === data.cobrancaId)) {
          throw Object.assign(new Error("Unique constraint"), { code: "P2002" });
        }
        const linha = { id: `l${linhas.length + 1}`, criadaEm: AGORA, ...data } as Linha;
        linhas.push(linha);
        return linha;
      },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        Object.assign(linhas.find((l) => l.id === where.id)!, data);
        return {};
      },
      delete: async ({ where }: { where: { id: string } }) => {
        linhas = linhas.filter((l) => l.id !== where.id);
        return {};
      },
    },
  },
}));

vi.mock("@/server/integrations/conexa/sistema", () => ({
  abrirConexa: async () =>
    conexaAberto
      ? {
          cliente: {
            listarCobrancas: async (f: Record<string, unknown>) => {
              chamadas.push(`listar:${f.status}:${f.paymentDateFrom ?? ""}:${f.customerId ?? ""}`);
              return { itens: f.status === "paid" ? pagas : emAberto, temMais: false };
            },
            obterCobranca: async (id: number) => {
              chamadas.push(`cobranca:${id}`);
              const achada = [...pagas, ...emAberto].find((c) => c.chargeId === id);
              if (!achada) throw new ConexaApiError(404, "This Charge does not exist");
              return achada;
            },
            obterVenda: async (id: number) => {
              chamadas.push(`venda:${id}`);
              if (id === vendaQueFalha) throw new Error("Conexa respondeu 500");
              return vendas[id];
            },
            obterProduto: async (id: number) => {
              chamadas.push(`produto:${id}`);
              if (!produtos[id]) throw new ConexaApiError(404, "This Product does not exist");
              return produtos[id];
            },
          },
        }
      : { erro: "a integração do Conexa está desligada" },
}));

const { conferirNotasFiscais, conferirUmaCobranca, reiniciarRelogioDasNotas, reclassificar } = await import("./conferir");
const { lerConfigNotasFiscais } = await import("./config");

const rodar = () => conferirNotasFiscais(AGORA, { esperar: true, forcar: true });

const cobranca = (id: number, salesIds: number[], extra: Record<string, unknown> = {}) => ({
  chargeId: id,
  companyId: 3,
  customerId: 70 + id,
  type: "contractual",
  status: "paid",
  amount: 149,
  paidAmount: 149,
  paymentDate: "2026-10-05",
  competenceDate: "2026-10-01",
  createdAt: "2026-09-24T09:00:00-03:00",
  hasISSRetention: false,
  taxInvoiceNumber: null,
  salesIds,
  ...extra,
});

beforeEach(() => {
  reiniciarRelogioDasNotas();
  linhas = [];
  notasEmitidas = [];
  ligada = true;
  config = { codigos: { "10": "03.03.02", "3": "10.05.01" }, codigoReservaDeSala: "03.03.02" };
  conexaAberto = true;
  pagas = [];
  emAberto = [];
  chamadas = [];
  vendaQueFalha = null;
  estadoDaIntegracao = {};
  vendas = {
    1: { saleId: 1, product: { id: 2970, name: "EV - Endereço Fiscal Batial Mensal" }, amount: 149, quantity: 1 },
    2: { saleId: 2, product: { id: 2880, name: "[SEAWAY] - SALA DE ATENDIMENTO 02 - 3 pessoas" }, amount: 0, quantity: 1 },
    3: { saleId: 3, product: { id: 2970, name: "EV - Endereço Fiscal Batial Mensal" }, amount: 149, quantity: 1 },
    4: { saleId: 4, product: { id: 35, name: "Contrato: Sala 01 - Nações" }, amount: 1200, quantity: 1 },
  };
  produtos = {
    2970: { productId: 2970, categoryId: 10 },
    35: { productId: 35, categoryId: 8 },
  };
});

describe("notas fiscais em modo sombra", () => {
  it("desligada não abre o Conexa", async () => {
    ligada = false;
    expect(await rodar()).toEqual({ acao: "desligada" });
    expect(chamadas).toEqual([]);
  });

  it("lê as pagas do dia, classifica pela categoria e grava a nota que emitiria", async () => {
    pagas = [cobranca(900, [1, 2])];
    const r = await rodar();
    expect(r).toMatchObject({ acao: "conferido", vistas: 1, registradas: 1, falhas: 0, incompleta: false });
    expect(chamadas).toEqual(["listar:paid:2026-10-05:", "venda:1", "produto:2970", "venda:2", "produto:2880"]);
    expect(linhas[0]).toMatchObject({
      cobrancaId: 900,
      modo: "sombra",
      situacao: "PRONTA",
      notas: [expect.objectContaining({ codigo: "03.03.02", valorCentavos: 14900, chave: "conexa-900-030302" })],
    });
    expect(estadoDaIntegracao).toMatchObject({ status: "OK", lastError: null });
  });

  it("⚠ cobrança já vista não é lida de novo — nem as vendas", async () => {
    pagas = [cobranca(900, [1])];
    await rodar();
    chamadas = [];
    reiniciarRelogioDasNotas();
    const r = await rodar();
    expect(r).toMatchObject({ vistas: 1, novas: 0, registradas: 0 });
    expect(chamadas).toEqual(["listar:paid:2026-10-05:"]);
  });

  it("o mesmo produto é lido uma vez por rodada", async () => {
    pagas = [cobranca(900, [1]), cobranca(901, [3])];
    await rodar();
    expect(chamadas.filter((c) => c === "produto:2970")).toHaveLength(1);
  });

  it("⚠ falha ao ler uma venda não grava a cobrança pela metade: fica para a próxima rodada", async () => {
    pagas = [cobranca(900, [1]), cobranca(901, [3])];
    vendaQueFalha = 1;
    const r = await rodar();
    expect(r).toMatchObject({ registradas: 1, falhas: 1 });
    expect(linhas.map((l) => l.cobrancaId)).toEqual([901]);
    expect(estadoDaIntegracao.lastError).toMatch(/1 cobrança\(s\) não lida\(s\)/);

    vendaQueFalha = null;
    reiniciarRelogioDasNotas();
    await rodar();
    expect(linhas.map((l) => l.cobrancaId).sort()).toEqual([900, 901]);
  });

  it("⚠ cliente 'nunca' fica fora da nota, mas a cobrança paga tem as vendas lidas (para a comissão de renovação)", async () => {
    config = { ...config, clientes: [{ clienteId: 970, regra: "nunca" }] };
    pagas = [cobranca(900, [1])];
    await rodar();
    expect(chamadas).toEqual(["listar:paid:2026-10-05:", "venda:1", "produto:2970"]);
    expect(linhas[0]).toMatchObject({
      situacao: "FORA_DA_REGRA",
      motivo: "cliente marcado sem nota automática na tela",
      notas: [],
      itens: [expect.objectContaining({ id: 1, valorCentavos: 14900 })],
      cobranca: expect.objectContaining({ itensLidosFora: true }),
    });
  });

  it("cobrança de R$ 0 fora da nota continua SEM ler as vendas", async () => {
    pagas = [cobranca(900, [1], { amount: 0, paidAmount: 0 })];
    await rodar();
    expect(chamadas).toEqual(["listar:paid:2026-10-05:"]);
    expect(linhas[0]).toMatchObject({ situacao: "FORA_DA_REGRA", itens: [] });
  });

  it("a negociação de atrasados é gravada com o que ela paga, lido da observação", async () => {
    pagas = [
      cobranca(905, [], {
        type: "loose",
        notes: "Parcela 1 de 1 da negociação das seguintes cobranças:\n# ID: 22158 | Vencimento: 22/01/2026 | Valor: 113,86",
      }),
    ];
    await rodar();
    expect(linhas[0].cobranca).toMatchObject({
      negociacao: { parcela: 1, deParcelas: 1, cobrancas: [{ id: 22158, vencimento: "2026-01-22", valorCentavos: 11386 }] },
    });
  });

  it("clientes 'antes': lê as em aberto deles e fica só com as geradas na janela", async () => {
    config = { ...config, inicio: "2026-10-01", clientes: [{ clienteId: 980, regra: "antes" }] };
    emAberto = [
      cobranca(910, [1], { customerId: 980, status: "unpaid", paidAmount: null, paymentDate: null, createdAt: "2026-10-02T10:00:00-03:00" }),
      cobranca(911, [3], { customerId: 980, status: "unpaid", paidAmount: null, paymentDate: null, createdAt: "2026-09-10T10:00:00-03:00" }),
    ];
    await rodar();
    expect(chamadas).toContain("listar:unpaid::980");
    expect(linhas).toHaveLength(1);
    expect(linhas[0]).toMatchObject({ cobrancaId: 910, evento: "gerada", situacao: "PRONTA" });
  });

  it("sem o Conexa a rodada registra o motivo e não grava nada", async () => {
    conexaAberto = false;
    const r = await rodar();
    expect(r.erro).toMatch(/desligada/);
    expect(estadoDaIntegracao).toMatchObject({ status: "ERROR" });
    expect(linhas).toEqual([]);
  });

  describe("completar as linhas gravadas antes de 15/12/2026", () => {
    /** Uma linha como a rodada gravava antes: fora da nota, sem as vendas lidas e sem a chave da negociação. */
    const antiga = (cobrancaId: number, extra: Record<string, unknown> = {}) => {
      const lida = {
        id: cobrancaId,
        empresaId: 3,
        clienteId: 70 + cobrancaId,
        tipo: "contractual",
        status: "paid",
        valorCentavos: 14900,
        valorAtualCentavos: 14900,
        valorPagoCentavos: 14900,
        descontoCentavos: 0,
        quitadaEm: "2026-10-01",
        competencia: "2026-10-01",
        criadaEm: "2026-09-24",
        retemIss: false,
        valorIssCentavos: 0,
        notaNoConexa: null,
        vendasIds: [1],
        ...extra,
      };
      linhas.push({
        id: `a${cobrancaId}`,
        cobrancaId,
        criadaEm: AGORA,
        modo: "sombra",
        evento: "quitada",
        quitadaEm: lida.quitadaEm,
        valorCentavos: lida.valorCentavos,
        situacao: "FORA_DA_REGRA",
        motivo: "cliente marcado sem nota automática na tela",
        cobranca: lida,
        itens: [],
        notas: [],
        observacoes: [],
      });
    };

    it("lê as vendas da paga que ficou fora e a observação da que não tem venda — sem mudar a decisão", async () => {
      antiga(800);
      antiga(801, { vendasIds: [], tipo: "loose" });
      pagas = [
        cobranca(801, [], {
          type: "loose",
          notes: "Parcela 1 de 1 da negociação das seguintes cobranças:\n# ID: 9 | Vencimento: 22/01/2026 | Valor: 113,86",
        }),
      ];
      // A 801 já está gravada: a rodada não a lê como nova, só a completa.
      const r = await rodar();
      expect(r).toMatchObject({ novas: 0, completadas: 2 });
      expect(chamadas).toEqual(["listar:paid:2026-10-05:", "venda:1", "produto:2970", "cobranca:801"]);
      const por = (id: number) => linhas.find((l) => l.cobrancaId === id)!;
      expect(por(800)).toMatchObject({
        situacao: "FORA_DA_REGRA",
        notas: [],
        itens: [expect.objectContaining({ id: 1 })],
        cobranca: expect.objectContaining({ itensLidosFora: true }),
      });
      expect(por(801).cobranca).toMatchObject({ negociacao: { cobrancas: [{ id: 9, valorCentavos: 11386 }] } });

      // Completas, a rodada seguinte não lê nada a mais.
      chamadas = [];
      reiniciarRelogioDasNotas();
      expect(await rodar()).not.toHaveProperty("completadas");
      expect(chamadas).toEqual(["listar:paid:2026-10-05:"]);
    });

    it("a cobrança sem venda que não é negociação fica marcada como lida (nula), e não é relida", async () => {
      antiga(802, { vendasIds: [], tipo: "loose" });
      pagas = [cobranca(802, [], { type: "loose", notes: "Cobrança parcelada ( 2 de 3 )" })];
      await rodar();
      expect(linhas[0].cobranca).toMatchObject({ negociacao: null });
    });

    it("⚠ falha numa não para as outras, e a que falhou não toma a vez delas na rodada seguinte", async () => {
      antiga(803, { vendasIds: [1] });
      antiga(804, { vendasIds: [3] });
      vendaQueFalha = 1;
      const r = await rodar();
      expect(r).toMatchObject({ completadas: 1 });
      const por = (id: number) => linhas.find((l) => l.cobrancaId === id)!;
      expect(por(803).itens).toEqual([]);
      expect(por(804).itens).toEqual([expect.objectContaining({ id: 3 })]);

      chamadas = [];
      reiniciarRelogioDasNotas();
      // O reinício do relógio (de teste) também esquece a falha: é o mesmo que um boot novo.
      vendaQueFalha = null;
      await rodar();
      expect(por(803).itens).toEqual([expect.objectContaining({ id: 1 })]);
    });

    it("cobrança de R$ 0 não é completada", async () => {
      antiga(805, { valorCentavos: 0 });
      pagas = [];
      const r = await rodar();
      expect(r).not.toHaveProperty("completadas");
      expect(chamadas).toEqual(["listar:paid:2026-10-05:"]);
    });
  });

  describe("reclassificar ao salvar a tabela", () => {
    it("a categoria que ganhou código tira a cobrança de 'aguardando'", async () => {
      pagas = [cobranca(900, [4], { amount: 1200, paidAmount: 1200 })];
      await rodar();
      expect(linhas[0]).toMatchObject({ situacao: "AGUARDANDO_CLASSIFICACAO" });

      const r = await reclassificar(
        lerConfigNotasFiscais({ codigos: { "10": "03.03.02", "8": "10.05.01" } }),
        AGORA,
      );
      expect(r).toEqual({ mudadas: 1, apagadas: 0, preservadas: 0 });
      expect(linhas[0]).toMatchObject({
        situacao: "PRONTA",
        notas: [expect.objectContaining({ codigo: "10.05.01", valorCentavos: 120000 })],
      });
    });

    it("⚠ o jsonb devolve as chaves em outra ordem: nada muda, nada é regravado", async () => {
      pagas = [cobranca(900, [1])];
      await rodar();
      // Como o Postgres devolve: chaves ordenadas por tamanho, não pela ordem em que foram gravadas.
      const notas = linhas[0].notas as Array<Record<string, unknown>>;
      linhas[0].notas = notas.map((n) => Object.fromEntries(Object.entries(n).reverse()));
      const r = await reclassificar(lerConfigNotasFiscais(config), AGORA);
      expect(r).toEqual({ mudadas: 0, apagadas: 0, preservadas: 0 });
    });

    describe("⚠ cobrança que já tem nota não tem o plano refeito (senão a rodada emitiria OUTRA nota do mesmo pagamento)", () => {
      /** Cobrança de plano comum (categoria 10 → 03.03.02), já conferida em sombra. */
      const conferida = async () => {
        pagas = [cobranca(900, [1])];
        await rodar();
        expect(linhas[0]).toMatchObject({
          situacao: "PRONTA",
          notas: [expect.objectContaining({ chave: "conexa-900-030302" })],
        });
      };
      // Quem trocou o código da categoria 10 e salvou a tela.
      const comOutroCodigo = () => lerConfigNotasFiscais({ codigos: { "10": "10.05.01" } });

      it.each(["ENVIADA", "INCERTA", "AUTORIZADA"])("com nota %s: o plano fica como estava", async (situacao) => {
        await conferida();
        notasEmitidas = [{ cobrancaId: 900, situacao }];
        const r = await reclassificar(comOutroCodigo(), AGORA);
        expect(r).toEqual({ mudadas: 0, apagadas: 0, preservadas: 1 });
        expect(linhas[0].notas).toEqual([expect.objectContaining({ chave: "conexa-900-030302", codigo: "03.03.02" })]);
      });

      it("com nota RESERVADA que já foi tentada: o plano fica como estava", async () => {
        await conferida();
        notasEmitidas = [{ cobrancaId: 900, situacao: "RESERVADA", tentativas: 1 }];
        const r = await reclassificar(comOutroCodigo(), AGORA);
        expect(r).toEqual({ mudadas: 0, apagadas: 0, preservadas: 1 });
      });

      it("⚠ com nota RESERVADA que NUNCA saiu (a liberada por 'Tentar de novo'): o plano é refeito", async () => {
        await conferida();
        notasEmitidas = [{ cobrancaId: 900, situacao: "RESERVADA", tentativas: 0, enviadaEm: null }];
        const r = await reclassificar(comOutroCodigo(), AGORA);
        expect(r).toEqual({ mudadas: 1, apagadas: 0, preservadas: 0 });
      });

      it.each(["REJEITADA", "FALHOU", "CANCELADA"])(
        "com nota só %s: o plano É refeito (é assim que o código corrigido faz a nota sair)",
        async (situacao) => {
          await conferida();
          notasEmitidas = [{ cobrancaId: 900, situacao }];
          const r = await reclassificar(comOutroCodigo(), AGORA);
          expect(r).toEqual({ mudadas: 1, apagadas: 0, preservadas: 0 });
          expect(linhas[0].notas).toEqual([expect.objectContaining({ chave: "conexa-900-100501", codigo: "10.05.01" })]);
        },
      );

      it("só a cobrança que já tem nota é poupada; as outras seguem refeitas", async () => {
        pagas = [cobranca(900, [1]), cobranca(901, [1])];
        await rodar();
        notasEmitidas = [{ cobrancaId: 900, situacao: "AUTORIZADA" }];
        const r = await reclassificar(comOutroCodigo(), AGORA);
        expect(r).toEqual({ mudadas: 1, apagadas: 0, preservadas: 1 });
        const por = (id: number) => linhas.find((l) => l.cobrancaId === id)!;
        expect(por(900).notas).toEqual([expect.objectContaining({ codigo: "03.03.02" })]);
        expect(por(901).notas).toEqual([expect.objectContaining({ codigo: "10.05.01" })]);
      });
    });

    it("⚠ quem ficou fora (com as vendas lidas só para consulta) e agora entraria é apagado, para a rodada ler de novo", async () => {
      config = { ...config, clientes: [{ clienteId: 970, regra: "nunca" }] };
      pagas = [cobranca(900, [1])];
      await rodar();
      const r = await reclassificar(lerConfigNotasFiscais({ codigos: { "10": "03.03.02" } }), AGORA);
      expect(r).toEqual({ mudadas: 0, apagadas: 1, preservadas: 0 });
      expect(linhas).toEqual([]);

      config = { codigos: { "10": "03.03.02" } };
      reiniciarRelogioDasNotas();
      await rodar();
      expect(linhas[0]).toMatchObject({ cobrancaId: 900, situacao: "PRONTA" });
    });
  });
});

describe("o aviso do Conexa lê UMA cobrança", () => {
  it("⚠ cobrança paga hoje: lê só ela e as vendas, e grava como a rodada gravaria", async () => {
    pagas = [cobranca(900, [1, 2]), cobranca(901, [3])];
    const r = await conferirUmaCobranca(900, AGORA);
    expect(r).toMatchObject({ acao: "gravada", situacao: "PRONTA" });
    expect(chamadas).toEqual(["cobranca:900", "venda:1", "produto:2970", "venda:2", "produto:2880"]);
    expect(linhas).toHaveLength(1);
    expect(linhas[0]).toMatchObject({
      cobrancaId: 900,
      evento: "quitada",
      situacao: "PRONTA",
      notas: [expect.objectContaining({ chave: "conexa-900-030302", valorCentavos: 14900 })],
    });
  });

  it("⚠ o resultado é o mesmo que a rodada de 30 min daria para a mesma cobrança", async () => {
    pagas = [cobranca(900, [1, 2])];
    await conferirUmaCobranca(900, AGORA);
    const doAviso = linhas[0];
    linhas = [];
    reiniciarRelogioDasNotas();
    await rodar();
    expect(linhas[0]).toMatchObject({
      evento: doAviso.evento,
      situacao: doAviso.situacao,
      valorCentavos: doAviso.valorCentavos,
      notas: doAviso.notas,
    });
  });

  it("cobrança já registrada não é lida de novo", async () => {
    pagas = [cobranca(900, [1])];
    await conferirUmaCobranca(900, AGORA);
    chamadas = [];
    const r = await conferirUmaCobranca(900, AGORA);
    expect(r.acao).toBe("ja vista");
    expect(chamadas).toEqual([]);
  });

  it("⚠ o aviso pode chegar antes: cobrança ainda em aberto na API não é registrada, e diz que não está paga", async () => {
    emAberto = [cobranca(910, [1], { status: "unpaid", paidAmount: null, paymentDate: null })];
    const r = await conferirUmaCobranca(910, AGORA);
    expect(r).toMatchObject({ acao: "ignorada", naoPaga: true });
    expect(linhas).toHaveLength(0);
    expect(chamadas).toEqual(["cobranca:910"]);
  });

  it("cliente 'antes' com cobrança gerada na janela: grava como 'gerada'", async () => {
    config = { ...config, inicio: "2026-10-01", clientes: [{ clienteId: 980, regra: "antes" }] };
    emAberto = [
      cobranca(920, [1], { customerId: 980, status: "unpaid", paidAmount: null, paymentDate: null, createdAt: "2026-10-05T09:00:00-03:00" }),
    ];
    const r = await conferirUmaCobranca(920, AGORA);
    expect(r).toMatchObject({ acao: "gravada" });
    expect(linhas[0]).toMatchObject({ cobrancaId: 920, evento: "gerada" });
  });

  it("pagamento anterior à janela da conferência é ignorado", async () => {
    pagas = [cobranca(930, [1], { paymentDate: "2026-09-01" })];
    const r = await conferirUmaCobranca(930, AGORA);
    expect(r.acao).toBe("ignorada");
    expect(r.detalhe).toMatch(/anterior à janela/);
    expect(linhas).toHaveLength(0);
  });

  it("número que o Conexa não conhece é ignorado, sem erro", async () => {
    const r = await conferirUmaCobranca(99999, AGORA);
    expect(r).toMatchObject({ acao: "ignorada" });
    expect(r.detalhe).toMatch(/não conhece/);
  });

  it("integração desligada ou Conexa fora: não lê nada", async () => {
    ligada = false;
    expect((await conferirUmaCobranca(900, AGORA)).acao).toBe("desligada");
    ligada = true;
    conexaAberto = false;
    expect((await conferirUmaCobranca(900, AGORA)).acao).toBe("sem conexa");
    expect(chamadas).toEqual([]);
  });

  it("⚠ falha ao ler uma venda não grava a cobrança pela metade", async () => {
    pagas = [cobranca(900, [1, 2])];
    vendaQueFalha = 2;
    const r = await conferirUmaCobranca(900, AGORA);
    expect(r.acao).toBe("falhou");
    expect(linhas).toHaveLength(0);
  });
});
