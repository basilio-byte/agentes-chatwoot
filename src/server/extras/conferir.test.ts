import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A rodada da pré-verificação dos extras de ponta a ponta, com banco, ClickUp e
 * Conexa simulados. O que importa aqui é o que as regras puras não alcançam:
 * sombra não escreve, ligado escreve uma vez por conclusão, leitura do Conexa
 * que falha não vira conclusão, e o resumo do dia soma as rodadas.
 */

const AGORA = new Date("2026-11-30T15:00:00Z"); // segunda, 12h em São Paulo
const CRIADA = new Date("2026-11-29T13:00:00Z");

type TarefaCrua = {
  id: string;
  name: string;
  text_content: string;
  date_created: string;
  status: { status: string };
  tags: { name: string }[];
  url: string;
  creator: { id: number; username: string };
  assignees?: { id: number; username: string }[];
  campos: Record<string, string>;
  parent?: string;
};

type Linha = Record<string, unknown> & { tarefaId: string };

let config: { enabled: boolean; config: Record<string, unknown> };
let tarefas: TarefaCrua[];
let pedidos: Map<string, Linha>;
let resumos: Map<string, { detalhe: string | null; resultado: string | null }>;
let reservasPorCliente: Record<number, Record<string, unknown>[]>;
let vendasPorCliente: Record<number, Record<string, unknown>[]>;
let conexaFalha: boolean;
let idasAoConexa: number;
let escritas: string[];
let opcoesDaListagem: Record<string, unknown>[];
let anexosPorTarefa: Record<string, { mimetype: string; title?: string; size?: number }[]>;
let leiturasDeTarefa: string[];

vi.mock("@/lib/db", () => ({
  db: {
    integration: { findUnique: async () => config },
    pedidoDeExtra: {
      findMany: async ({ where }: { where: Record<string, unknown> }) => {
        const todas = [...pedidos.values()];
        const ids = (where.tarefaId as { in?: string[]; not?: string } | undefined) ?? {};
        if (ids.in) return todas.filter((l) => ids.in!.includes(l.tarefaId));
        const situacao = where.situacao as { not?: string } | undefined;
        return todas.filter(
          (l) =>
            (where.tipo === undefined || (l.tipo ?? "reserva") === where.tipo) &&
            (where.data === undefined || l.data === where.data) &&
            (situacao?.not === undefined || l.situacao !== situacao.not) &&
            (ids.not === undefined || l.tarefaId !== ids.not),
        );
      },
      upsert: async ({ where, create, update }: { where: { tarefaId: string }; create: Linha; update: Linha }) => {
        const antes = pedidos.get(where.tarefaId);
        pedidos.set(where.tarefaId, antes ? { ...antes, ...update } : { aplicadoChave: null, ...create });
      },
      update: async ({ where, data }: { where: { tarefaId: string }; data: Record<string, unknown> }) => {
        const antes = pedidos.get(where.tarefaId)!;
        pedidos.set(where.tarefaId, { ...antes, ...data });
      },
    },
    webhookEvent: {
      findUnique: async ({ where }: { where: { provider_externalId: { externalId: string } } }) =>
        resumos.get(where.provider_externalId.externalId) ?? null,
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { provider_externalId: { externalId: string } };
        create: { detalhe: string; resultado: string };
        update: { detalhe: string; resultado: string };
      }) => {
        const chave = where.provider_externalId.externalId;
        resumos.set(chave, resumos.has(chave) ? update : create);
      },
    },
  },
}));

vi.mock("@/server/integrations/clickup/campos-da-tarefa", () => ({
  camposDaTarefa: (t: TarefaCrua) => t.campos,
}));

vi.mock("@/server/integrations/clickup/sistema", () => ({
  abrirClickUp: async () => ({
    cliente: {
      listarTarefasDaLista: async (_lista: string, opcoes: { page: number }) => {
        opcoesDaListagem.push(opcoes);
        return { tasks: opcoes.page === 0 ? tarefas : [] };
      },
      adicionarTag: async (id: string, tag: string) => {
        escritas.push(`tag+ ${id} ${tag}`);
      },
      removerTag: async (id: string, tag: string) => {
        escritas.push(`tag- ${id} ${tag}`);
      },
      comentarTarefa: async (id: string) => {
        escritas.push(`comentário ${id}`);
      },
      obterTarefa: async (id: string) => {
        leiturasDeTarefa.push(id);
        return { id, attachments: anexosPorTarefa[id] ?? [] };
      },
    },
  }),
}));

vi.mock("@/server/integrations/conexa/sistema", () => ({
  abrirConexa: async () => ({
    cliente: {
      listarReservas: async ({ customerId }: { customerId: number }) => {
        idasAoConexa++;
        if (conexaFalha) throw new Error("Conexa fora do ar");
        return { itens: reservasPorCliente[customerId] ?? [] };
      },
      listarVendas: async ({ customerId }: { customerId: number }) => {
        idasAoConexa++;
        return { itens: vendasPorCliente[customerId] ?? [] };
      },
    },
  }),
}));

const { conferirPedidosDeExtra, reiniciarRelogioDosExtras, tarefaDoPedido, assinaturaDaTarefa, versaoDasRegras } =
  await import("./conferir");
const { lerConfigExtras } = await import("./config");

function tarefa(id: string, campos: Record<string, string>, extra: Partial<TarefaCrua> = {}): TarefaCrua {
  return {
    id,
    name: "Extra noite",
    text_content: "19h às 22h",
    date_created: String(CRIADA.getTime()),
    status: { status: "solicitado" },
    tags: [],
    url: `https://app.clickup.com/t/${id}`,
    creator: { id: 7, username: "Fulano Teste" },
    campos,
    ...extra,
  };
}

const rodar = () => conferirPedidosDeExtra(AGORA, { esperar: true, forcar: true, pausa: 0 });

beforeEach(() => {
  reiniciarRelogioDosExtras();
  config = { enabled: true, config: { modo: "sombra" } };
  pedidos = new Map();
  resumos = new Map();
  escritas = [];
  opcoesDaListagem = [];
  anexosPorTarefa = {};
  leiturasDeTarefa = [];
  idasAoConexa = 0;
  conexaFalha = false;
  // Sábado 28/11/2026: R$ 65 por turno.
  tarefas = [
    tarefa("bom", { "ID CLIENTE": "(1001) EMPRESA TESTE", "Data da Tarefa": "28/11/2026", "VALOR [FINANCEIRO]": "65" }),
    tarefa("obra", { "Data da Tarefa": "28/11/2026", "VALOR [FINANCEIRO]": "300" }, { name: "Obra - pintura" }),
    tarefa(
      "caro",
      { "ID CLIENTE": "1002", "Data da Tarefa": "28/11/2026", "VALOR [FINANCEIRO]": "100" },
      { creator: { id: 8, username: "Ciclano Teste" } },
    ),
  ];
  reservasPorCliente = {
    1001: [{ bookingId: 11, status: "billed", place: { name: "Sala 1" }, startTime: "2026-11-28T19:00:00-03:00", finalTime: "2026-11-28T22:00:00-03:00" }],
    1002: [{ bookingId: 12, status: "billed", place: { name: "Sala 2" }, startTime: "2026-11-28T19:00:00-03:00", finalTime: "2026-11-28T22:00:00-03:00" }],
  };
  vendasPorCliente = {
    1001: [{ saleId: 21, amount: 65, status: "paid", product: { id: 2805 } }],
    1002: [{ saleId: 22, amount: 65, status: "paid", product: { id: 2805 } }],
  };
});

describe("rodada dos extras", () => {
  it("em sombra confere e registra, sem escrever nada no ClickUp", async () => {
    const r = await rodar();
    expect(r).toMatchObject({ acao: "conferido", modo: "sombra", lidas: 3, conferidas: 2, preVerificadas: 1, emConferencia: 1, foraDoEscopo: 1 });
    expect(pedidos.get("bom")?.situacao).toBe("pre_verificado");
    expect(pedidos.get("caro")?.situacao).toBe("conferir");
    expect(pedidos.get("obra")?.situacao).toBe("fora");
    expect(escritas).toEqual([]);
  });

  it("lê as subtarefas e as fechadas: os extras do Sebrae e do Seahub são subtarefas", async () => {
    await rodar();
    expect(opcoesDaListagem[0]).toMatchObject({ incluirSubtarefas: true, incluirFechadas: true });
  });

  it("sem mudança na tarefa, a rodada seguinte não volta ao Conexa", async () => {
    await rodar();
    const idas = idasAoConexa;
    expect(idas).toBeGreaterThan(0);
    reiniciarRelogioDosExtras();
    const r = await rodar();
    expect(r.conferidas).toBe(0);
    expect(idasAoConexa).toBe(idas);
  });

  it("tarefa editada é conferida de novo", async () => {
    await rodar();
    tarefas[2].campos["VALOR [FINANCEIRO]"] = "65";
    reiniciarRelogioDosExtras();
    const r = await rodar();
    expect(r.conferidas).toBe(1);
    expect(pedidos.get("caro")?.situacao).toBe("pre_verificado");
  });

  it("mudar a lista de quem faz extra reconfere os pedidos já vistos", async () => {
    await rodar();
    expect(pedidos.get("bom")?.situacao).toBe("pre_verificado");
    config = { enabled: true, config: { modo: "sombra", prestadores: ["Ciclano Teste"] } };
    reiniciarRelogioDosExtras();
    const r = await rodar();
    expect(r.conferidas).toBe(2);
    // "Fulano Teste" não está na lista nova: o pedido dele vai para conferência.
    expect(pedidos.get("bom")?.situacao).toBe("conferir");
  });

  it("leitura do Conexa que falha não vira conclusão", async () => {
    conexaFalha = true;
    const r = await rodar();
    expect(r.conferidas).toBe(0);
    expect(r.falhas).toHaveLength(2);
    expect(pedidos.has("bom")).toBe(false);
    expect(pedidos.get("obra")?.situacao).toBe("fora");
  });

  it("ligado: etiqueta só no que passou, comentário nos dois, uma vez por conclusão", async () => {
    config = { enabled: true, config: { modo: "ligado" } };
    await rodar();
    expect(escritas).toEqual(["tag+ bom pré verificado", "comentário bom", "comentário caro"]);

    reiniciarRelogioDosExtras();
    escritas = [];
    await rodar();
    expect(escritas).toEqual([]);
  });

  it("ligado: não mexe no que o analista já marcou como verificado, nem fora de 'solicitado'", async () => {
    config = { enabled: true, config: { modo: "ligado" } };
    tarefas[0].tags = [{ name: "verificado" }];
    tarefas[2].status = { status: "pago" };
    await rodar();
    expect(escritas).toEqual([]);
    expect(pedidos.get("bom")?.aplicacao).toMatch(/verificado/);
    expect(pedidos.get("caro")?.aplicacao).toMatch(/pago/);
  });

  it("ligado: a conclusão que muda tira a etiqueta e comenta de novo", async () => {
    config = { enabled: true, config: { modo: "ligado" } };
    await rodar();
    tarefas[0].tags = [{ name: "pré verificado" }];
    tarefas[0].campos["VALOR [FINANCEIRO]"] = "70";
    reiniciarRelogioDosExtras();
    escritas = [];
    await rodar();
    expect(escritas).toEqual(["tag- bom pré verificado", "comentário bom"]);
  });

  it("o resumo do dia soma as rodadas", async () => {
    await rodar();
    tarefas[2].campos["VALOR [FINANCEIRO]"] = "65";
    reiniciarRelogioDosExtras();
    await rodar();
    const resumo = JSON.parse(resumos.get("rodada:2026-11-30")!.detalhe!);
    expect(resumo.rodadas).toBe(2);
    expect(resumo.conferidas).toBe(3);
    expect(resumo.preVerificadas).toBe(2);
  });

  describe("extra sem o ID CLIENTE (Pedro, 07/12/2026)", () => {
    const agrupadora = () =>
      tarefa("agrup", {}, { name: "EXTRAS - SEAHUB", text_content: "", creator: { id: 7, username: "Fulano Teste" } });
    const semCliente = () =>
      tarefa("semcliente", { "Data da Tarefa": "28/11/2026", "VALOR [FINANCEIRO]": "65" }, { name: "Extra - Fulano - noite", parent: "agrup" });

    it("ligado: o pedido vai para conferência com comentário, sem etiqueta e sem ir ao Conexa; a agrupadora fica de fora", async () => {
      config = { enabled: true, config: { modo: "ligado", prestadores: ["Fulano Teste", "Ciclano Teste"] } };
      // A obra é de quem não faz extra (a do formulário de manutenção).
      tarefas[1].creator = { id: 9, username: "Beltrano Obra" };
      tarefas.push(agrupadora(), semCliente());
      const r = await rodar();
      expect(pedidos.get("semcliente")?.situacao).toBe("conferir");
      expect((pedidos.get("semcliente")?.problemas as string[]).join(" ")).toContain("ID CLIENTE está vazio");
      expect(pedidos.get("agrup")?.situacao).toBe("fora");
      expect(escritas).toContain("comentário semcliente");
      expect(escritas).not.toContain("tag+ semcliente pré verificado");
      // Só os dois pedidos com cliente foram ao Conexa (reservas + vendas de cada).
      expect(idasAoConexa).toBe(4);
      expect(r.foraDoEscopo).toBe(2);
    });

    it("o que a regra de antes deixou 'fora' é conferido de novo, sem a tarefa ter mudado", async () => {
      config = { enabled: true, config: { modo: "sombra", prestadores: ["Fulano Teste"] } };
      tarefas = [semCliente()];
      const regras = versaoDasRegras(lerConfigExtras(config.config));
      pedidos.set("semcliente", {
        tarefaId: "semcliente",
        situacao: "fora",
        motivoFora: "sem cliente informado (obra, DL, benefício ou compra)",
        assinatura: `${assinaturaDaTarefa(tarefaDoPedido(tarefas[0] as never))}:${regras}`,
        aplicadoChave: null,
      });
      const r = await rodar();
      expect(r.conferidas).toBe(1);
      expect(pedidos.get("semcliente")?.situacao).toBe("conferir");
    });
  });

  describe("extras da manutenção (Pedro, 14/12/2026)", () => {
    const FULVIO = { id: 82003659, username: "Fúlvio Fernandes Valle" };
    // Pedidos de 10/12 (quinta, 16h52 em São Paulo) para os dias 08 e 09.
    const PEDIDO = new Date("2026-12-10T19:52:00Z");
    const AGORA_M = new Date("2026-12-10T20:30:00Z");
    const rodarM = () => conferirPedidosDeExtra(AGORA_M, { esperar: true, forcar: true, pausa: 0 });

    const manut = (id: string, sobre: Partial<TarefaCrua> = {}, campos: Record<string, string> = {}) =>
      tarefa(
        id,
        {
          "Data da Tarefa": "08/12/2026",
          "VALOR [FINANCEIRO]": "150",
          "CENTRO DE CUSTO [FINANCEIRO]": "SEAHUB",
          "CATEGORIA DESPESAS [CADASTRO]": "Investimento",
          ...campos,
        },
        {
          name: "Fábio Teste",
          text_content: "Extra dia 08/12/2026\nFechamento do teto da sala 01;",
          date_created: String(PEDIDO.getTime()),
          tags: [{ name: "verificado" }],
          creator: FULVIO,
          assignees: [{ id: 1, username: "Laercio Teste" }, FULVIO],
          ...sobre,
        },
      );

    beforeEach(() => {
      tarefas = [];
      anexosPorTarefa = {};
    });

    it("em sombra (o padrão, mesmo com o extra de reserva ligado): confere e registra, sem escrever e sem Conexa", async () => {
      config = { enabled: true, config: { modo: "ligado" } };
      tarefas = [manut("m1")];
      anexosPorTarefa.m1 = [{ mimetype: "image/jpeg" }];
      const r = await rodarM();
      expect(r).toMatchObject({ conferidas: 1, manutencao: 1, preVerificadas: 1, foraDoEscopo: 0 });
      expect(pedidos.get("m1")).toMatchObject({
        tipo: "manutencao",
        situacao: "pre_verificado",
        prestador: "Fábio Teste",
        data: "2026-12-08",
        anexos: 1,
        servicos: "Fechamento do teto da sala 01",
      });
      expect(leiturasDeTarefa).toEqual(["m1"]);
      expect(escritas).toEqual([]);
      expect(idasAoConexa).toBe(0);
    });

    it("sem a etiqueta verificado, só registra (fora), sem ler a tarefa", async () => {
      tarefas = [manut("m1", { tags: [] })];
      const r = await rodarM();
      expect(r).toMatchObject({ conferidas: 0, aguardandoVerificado: 1 });
      expect(pedidos.get("m1")).toMatchObject({ tipo: "manutencao", situacao: "fora", prestador: "Fábio Teste" });
      expect(leiturasDeTarefa).toEqual([]);
    });

    it("ligado: o 'verificado' do Fúlvio é o gatilho, não o freio — etiqueta e comentário uma vez", async () => {
      config = { enabled: true, config: { modo: "sombra", manutencao: { modo: "ligado" } } };
      tarefas = [
        manut("m1"),
        manut("m2", { name: "Ricardo Exemplo", text_content: "Extra dia 08/12/2026\nEmassamento da loja 06." }),
      ];
      anexosPorTarefa.m1 = [{ mimetype: "video/mp4" }];
      await rodarM();
      expect(escritas).toEqual(["tag+ m1 pré verificado", "comentário m1", "comentário m2"]);
      expect(pedidos.get("m2")?.situacao).toBe("conferir");

      reiniciarRelogioDosExtras();
      escritas = [];
      leiturasDeTarefa = [];
      await rodarM();
      expect(escritas).toEqual([]);
      // m2 está para conferir, mas foi conferido agora: não relê a tarefa.
      expect(leiturasDeTarefa).toEqual([]);
    });

    it("ligado: fora de 'solicitado' (o financeiro já aprovou) não escreve", async () => {
      config = { enabled: true, config: { manutencao: { modo: "ligado" } } };
      tarefas = [manut("m1", { status: { status: "aprovado" } })];
      anexosPorTarefa.m1 = [{ mimetype: "image/jpeg" }];
      await rodarM();
      expect(escritas).toEqual([]);
      expect(pedidos.get("m1")?.aplicacao).toMatch(/aprovado/);
    });

    it("o mesmo trabalhador para o mesmo dia, em outra tarefa: o segundo pedido é o repetido", async () => {
      tarefas = [
        manut("m1", { date_created: String(PEDIDO.getTime() - 3600_000) }),
        manut("m2", { name: "FÁBIO TESTE FELIPE" }),
        manut("m3", { name: "Fabrício Teste Felipe" }),
      ];
      for (const id of ["m1", "m2", "m3"]) anexosPorTarefa[id] = [{ mimetype: "image/jpeg" }];
      await rodarM();
      expect(pedidos.get("m1")?.situacao).toBe("pre_verificado");
      expect(pedidos.get("m2")?.situacao).toBe("conferir");
      expect((pedidos.get("m2")?.problemas as string[])[0]).toMatch(/^pedido repetido: .*\/t\/m1/);
      // O Fabrício não é o Fábio.
      expect(pedidos.get("m3")?.situacao).toBe("pre_verificado");
    });

    it("⚠ data divergente entre o campo e a descrição não vira 'repetido', nem dele nem contra ele", async () => {
      tarefas = [
        // O mais antigo diz 07/12 na descrição e 08/12 no campo: não se sabe o dia.
        manut("m1", { date_created: String(PEDIDO.getTime() - 7200_000), text_content: "Extra dia 07/12/2026\nPintura." }),
        // O do meio é o 08/12 certo: o incerto antes dele não o acusa.
        manut("m2", { date_created: String(PEDIDO.getTime() - 3600_000) }),
        // O mais novo, incerto de novo, depois do 08/12 certo: também não é acusado.
        manut("m3", { text_content: "Extra dia 09/12/2026\nEmassamento." }),
      ];
      for (const id of ["m1", "m2", "m3"]) anexosPorTarefa[id] = [{ mimetype: "image/jpeg" }];
      await rodarM();
      expect(pedidos.get("m1")).toMatchObject({
        situacao: "conferir",
        problemas: ["a data da descrição (07/12/2026) não confere com a Data da Tarefa (08/12/2026)"],
      });
      expect(pedidos.get("m2")).toMatchObject({ situacao: "pre_verificado", problemas: [] });
      expect(pedidos.get("m3")).toMatchObject({
        situacao: "conferir",
        problemas: ["a data da descrição (09/12/2026) não confere com a Data da Tarefa (08/12/2026)"],
      });
    });

    it("o 'repetido' gravado antes da regra é reconferido só quando a data diverge, e uma vez só", async () => {
      tarefas = [manut("m1", { date_created: String(PEDIDO.getTime() - 3600_000) }), manut("m2")];
      for (const id of ["m1", "m2"]) anexosPorTarefa[id] = [{ mimetype: "image/jpeg" }];
      await rodarM();
      expect(pedidos.get("m2")?.situacao).toBe("conferir");

      // Sem mudança, nada é relido: o repetido de verdade não entra em laço.
      leiturasDeTarefa = [];
      reiniciarRelogioDosExtras();
      await rodarM();
      expect(leiturasDeTarefa).toEqual([]);

      // A descrição do m1 passa a dizer outro dia: o m2, que não mudou, é relido e deixa de ser repetido.
      tarefas = [
        manut("m1", { date_created: String(PEDIDO.getTime() - 3600_000), text_content: "Extra dia 07/12/2026\nPintura." }),
        manut("m2"),
      ];
      leiturasDeTarefa = [];
      reiniciarRelogioDosExtras();
      await rodarM();
      expect(leiturasDeTarefa.sort()).toEqual(["m1", "m2"]);
      expect(pedidos.get("m2")).toMatchObject({ situacao: "pre_verificado", problemas: [] });

      leiturasDeTarefa = [];
      reiniciarRelogioDosExtras();
      await rodarM();
      expect(leiturasDeTarefa).toEqual([]);
    });

    it("a mesma foto num pedido de outro dia vira aviso, lida do que a rodada guardou", async () => {
      tarefas = [
        manut("m1", { date_created: String(PEDIDO.getTime() - 3600_000) }),
        manut(
          "m2",
          { name: "Leonardo Exemplo", text_content: "Extra dia 09/12/2026\nEmassamento da loja 06." },
          { "Data da Tarefa": "09/12/2026" },
        ),
      ];
      anexosPorTarefa.m1 = [{ mimetype: "image/jpeg", title: "77AB.jpg", size: 1234 }];
      anexosPorTarefa.m2 = [{ mimetype: "image/jpeg", title: "77AB.jpg", size: 1234 }];
      await rodarM();
      expect(pedidos.get("m1")).toMatchObject({ situacao: "pre_verificado", anexosChaves: ["77ab.jpg|1234"] });
      expect(pedidos.get("m2")?.situacao).toBe("pre_verificado");
      expect((pedidos.get("m2")?.avisos as string[])[0]).toMatch(/^anexo repetido de outro dia: 1 arquivo no extra de Fábio Teste em 08\/12\/2026/);
    });

    it("a tarefa apagada não deixa o pedido refeito como repetido", async () => {
      pedidos.set("apagada", {
        tarefaId: "apagada",
        tipo: "manutencao",
        tarefaUrl: "https://app.clickup.com/t/apagada",
        tarefaCriadaEm: new Date(PEDIDO.getTime() - 3600_000),
        status: "solicitado",
        prestador: "Fábio Teste",
        data: "2026-12-08",
        servicos: null,
        situacao: "pre_verificado",
      });
      tarefas = [manut("m1")];
      anexosPorTarefa.m1 = [{ mimetype: "image/jpeg" }];
      await rodarM();
      expect(pedidos.get("m1")?.situacao).toBe("pre_verificado");
    });

    it("lê no máximo 15 tarefas uma a uma por rodada; o resto fica para a seguinte", async () => {
      tarefas = Array.from({ length: 17 }, (_, i) =>
        manut(`m${i}`, { name: `Pessoa${String.fromCharCode(65 + i)} Teste` }),
      );
      const r = await rodarM();
      expect(leiturasDeTarefa).toHaveLength(15);
      expect(r.adiadas).toBe(2);
      reiniciarRelogioDosExtras();
      await rodarM();
      expect(leiturasDeTarefa).toHaveLength(17);
    });

    it("desligado: fica fora do escopo, como antes", async () => {
      config = { enabled: true, config: { manutencao: { modo: "desligado" } } };
      tarefas = [manut("m1")];
      const r = await rodarM();
      expect(r.foraDoEscopo).toBe(1);
      expect(pedidos.get("m1")).toMatchObject({ tipo: "reserva", situacao: "fora" });
      expect(leiturasDeTarefa).toEqual([]);
    });
  });

  it("desligada não abre nada", async () => {
    config = { enabled: false, config: {} };
    expect(await rodar()).toEqual({ acao: "desligada" });
    expect(idasAoConexa).toBe(0);
  });
});
