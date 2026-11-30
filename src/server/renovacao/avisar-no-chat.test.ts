import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A rodada do aviso no Google Chat de ponta a ponta, com banco, ClickUp e o
 * Google simulados: o que vai no resumo, quando vai de novo e quando NÃO vai.
 */

// Segunda-feira, 10h em São Paulo.
const AGORA = new Date("2026-11-30T13:00:00Z");
const HORA = 3_600_000;
const ENDERECO = "https://chat.googleapis.com/v1/spaces/AAA/messages?key=k&token=t";
const CAMPO_VALOR = "0dad1007-feb0-437a-9051-87bbac539d4c";
const CAMPO_DATA = "0231d769-5063-439d-8b03-ad660c6bada5";

type Linha = {
  id: string;
  provider: string;
  externalId: string;
  eventType: string;
  resultado: string | null;
  detalhe: string | null;
  createdAt: Date;
};

let eventos: Linha[] = [];
let config: Record<string, unknown> = {};
let endereco: string | null = ENDERECO;
let listagem: Array<Record<string, unknown>> = [];
let desde: Record<string, { status: string | null; desde: number | null }> = {};
let clickupAberto = 0;
let posts: string[] = [];
let respostaDoGoogle: () => Response | Promise<Response> = () => new Response("{}", { status: 200 });

function nova(data: Omit<Linha, "id" | "createdAt">): Linha {
  const linha = { id: `e${eventos.length + 1}-${Math.random()}`, createdAt: new Date(), ...data } as Linha;
  eventos.push(linha);
  return linha;
}

vi.mock("@/lib/db", () => ({
  db: {
    webhookEvent: {
      findMany: async ({ where }: { where: { externalId: { in: string[] } } }) =>
        eventos.filter((e) => where.externalId.in.includes(e.externalId)),
      createMany: async ({ data }: { data: Array<Omit<Linha, "id" | "createdAt">> }) => {
        for (const d of data) if (!eventos.some((e) => e.externalId === d.externalId)) nova(d);
        return { count: data.length };
      },
      createManyAndReturn: async ({ data }: { data: Array<Omit<Linha, "id" | "createdAt">> }) =>
        data
          .filter((d) => !eventos.some((e) => e.externalId === d.externalId))
          .map((d) => {
            const l = nova(d);
            return { id: l.id, externalId: l.externalId };
          }),
      updateMany: async ({ where, data }: { where: { id: { in: string[] } }; data: Partial<Linha> }) => {
        for (const e of eventos) if (where.id.in.includes(e.id)) Object.assign(e, data);
        return { count: where.id.in.length };
      },
      deleteMany: async ({ where }: { where: { id: { in: string[] } } }) => {
        eventos = eventos.filter((e) => !where.id.in.includes(e.id));
        return { count: where.id.in.length };
      },
      findUnique: async ({ where }: { where: { provider_externalId: { externalId: string } } }) =>
        eventos.find((e) => e.externalId === where.provider_externalId.externalId) ?? null,
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { provider_externalId: { externalId: string } };
        create: Omit<Linha, "id" | "createdAt">;
        update: Partial<Linha>;
      }) => {
        const existente = eventos.find((e) => e.externalId === where.provider_externalId.externalId);
        return existente ? Object.assign(existente, update) : nova(create);
      },
    },
  },
}));

vi.mock("./config", () => ({
  configDaRenovacao: async () => config,
  lerWebhookDoChat: async () => endereco,
  hostDoConexaDaSeahub: async () => "seahubcoworking.conexa.app",
}));

vi.mock("@/server/integrations/clickup/sistema", () => ({
  abrirClickUp: async () => {
    clickupAberto += 1;
    return {
      cliente: {
        listarTarefasDaLista: async () => ({ tasks: listagem }),
        tempoNoStatus: async () => desde,
      },
      config: {},
      executar: async () => undefined,
    };
  },
}));

const { avisarNoChat } = await import("./avisar-no-chat");

function tarefa(id: string, status: string) {
  return {
    id,
    name: `(5${id.length}0) CLIENTE ${id.toUpperCase()}`,
    url: `https://app.clickup.com/t/${id}`,
    status: { status },
    custom_fields: [
      { id: CAMPO_VALOR, name: "VALOR CONTRATO", type: "currency", value: "99.9" },
      { id: CAMPO_DATA, name: "DATA DE REAJUSTE", type: "date", value: String(Date.UTC(2026, 11, 4, 15)) },
    ],
  };
}

const rodar = () => avisarNoChat({ forcar: true }, AGORA);

beforeEach(() => {
  eventos = [];
  config = { avisoNoChat: "ligado", chatMencionarTodos: false };
  endereco = ENDERECO;
  clickupAberto = 0;
  posts = [];
  respostaDoGoogle = () => new Response("{}", { status: 200 });
  listagem = [
    tarefa("ren", "renovação"),
    tarefa("not", "notificação renovação"),
    tarefa("velha", "notificação renovação"),
    tarefa("mudou", "renovação"),
  ];
  desde = {
    ren: { status: "renovação", desde: AGORA.getTime() - 1 * HORA },
    not: { status: "notificação renovação", desde: AGORA.getTime() - 2 * HORA },
    // Parada há dez dias: fora da janela, não é novidade.
    velha: { status: "notificação renovação", desde: AGORA.getTime() - 240 * HORA },
    // O tempo lido é de outro status: mudou entre as leituras, fica para depois.
    mudou: { status: "notificação renovação", desde: AGORA.getTime() - HORA },
  };
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    posts.push(JSON.parse(String(init.body)).text);
    return respostaDoGoogle();
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("aviso de renovação no Google Chat", () => {
  it("desligado não abre o ClickUp nem fala com o Google", async () => {
    config = { avisoNoChat: "desligado" };
    expect((await rodar()).acao).toBe("desligado");
    expect(clickupAberto).toBe(0);
    expect(posts).toHaveLength(0);
  });

  it("manda UM resumo com quem entrou agora em cada status, e não repete", async () => {
    const r = await rodar();
    expect(r.avisadas).toHaveLength(2);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toContain("*Entraram em renovação (1)*");
    expect(posts[0]).toContain("CLIENTE REN");
    expect(posts[0]).toContain("*Entraram em notificação renovação (1)*");
    expect(posts[0]).toContain("CLIENTE NOT");
    expect(posts[0]).not.toContain("VELHA");
    expect(posts[0]).not.toContain("MUDOU");
    expect(eventos.filter((e) => e.externalId.startsWith("gchat:")).map((e) => e.resultado)).toEqual([
      "enviado",
      "enviado",
    ]);

    await rodar();
    expect(posts).toHaveLength(1);
  });

  it("⚠ recusa do Google desfaz a reserva: a próxima rodada tenta de novo", async () => {
    respostaDoGoogle = () => new Response('{"error":{"message":"bad"}}', { status: 400 });
    const r = await rodar();
    expect(r.falha).toMatch(/400/);
    expect(eventos.some((e) => e.externalId.startsWith("gchat:"))).toBe(false);

    respostaDoGoogle = () => new Response("{}", { status: 200 });
    await rodar();
    expect(posts).toHaveLength(2);
  });

  it("⚠ sem resposta do Google (5xx) é incerto: não manda de novo", async () => {
    respostaDoGoogle = () => new Response("{}", { status: 502 });
    const r = await rodar();
    expect(r.incertas).toBe(2);
    expect(eventos.filter((e) => e.externalId.startsWith("gchat:")).every((e) => e.resultado === "incerto")).toBe(
      true,
    );

    respostaDoGoogle = () => new Response("{}", { status: 200 });
    await rodar();
    expect(posts).toHaveLength(1);
  });

  it("sombra registra o que iria e não fala com o Google — e não bloqueia o ligado depois", async () => {
    config = { avisoNoChat: "sombra" };
    const r = await rodar();
    expect(r.planejadas).toHaveLength(2);
    expect(posts).toHaveLength(0);
    expect(eventos.filter((e) => e.externalId.startsWith("gchat-sombra:"))).toHaveLength(2);

    config = { avisoNoChat: "ligado" };
    await rodar();
    expect(posts).toHaveLength(1);
  });

  it("ligado sem endereço cadastrado diz isso e não abre o ClickUp", async () => {
    endereco = null;
    const r = await rodar();
    expect(r.acao).toBe("sem endereço");
    expect(clickupAberto).toBe(0);
    expect(posts).toHaveLength(0);
  });

  it("com a menção ligada, o resumo começa com <users/all>", async () => {
    config = { avisoNoChat: "ligado", chatMencionarTodos: true };
    await rodar();
    expect(posts[0].startsWith("<users/all>")).toBe(true);
  });
});
