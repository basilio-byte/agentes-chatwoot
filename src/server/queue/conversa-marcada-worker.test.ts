import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "bullmq";
import type { JobConversaMarcada } from "./conversa-marcada";
import type { EntradaExecucao } from "@/server/agents/runner";
import { ExecucaoInterrompida } from "@/server/agents/cancelamento";

/**
 * O que este worker não pode errar: criar task em dobro, registrar sem saber
 * quem atendeu, e deixar o checkbox marcado ou a equipe sem saber o que houve.
 */

type Msg = {
  id: number;
  content: string | null;
  message_type: number;
  private?: boolean;
  created_at: number;
  sender?: { type?: string; name?: string } | null;
};

/** 15/09/2026 13:28 em São Paulo. */
const MARCADO_EM = 1_789_489_687.25;

let gatilho: {
  id: string;
  agentId: string;
  enabled: boolean;
  atributos: string[];
  exigeAtendimentoHumano: boolean;
  contasDeAutomacao: string[];
  agent: { name: string; active: boolean; archivedAt: Date | null };
} | null;
let leituraConfigurada: boolean;
let estado: {
  status: string | null;
  assigneeId: number | null;
  assigneeTipo: string | null;
  assigneeNome: string | null;
};
let atributosGravados: { conversa: number; atributos: Record<string, unknown> }[];
let falhaAoDesmarcar: Error | null;
let paginas: Map<number | undefined, Msg[]>;
let porta: string | null;
let notas: { portaId: string; conversa: number; texto: string; privado?: boolean }[];
let chamadasDeCriar: { output: unknown; createdAt: Date }[];
let consultaDeRegistro: { where?: Record<string, unknown> } | null;
let desfechos: { resultado: string; detalhe: string }[];
let toolCallCount: number;
/** O ClickUp do sistema: por padrão indisponível (a trava barra); os testes de vigência o ligam. */
let clickupDoSistema: { erro: string } | { cliente: { obterTarefa: (id: string) => Promise<unknown> } };
let entrada: EntradaExecucao | null;
let execucao: {
  resultado?: { runId: string; toolCalls: unknown[]; iteracoes: number };
  erro?: Error & { runId?: string };
};
/** O Redis da trava: chave → valor. `null` = fora do ar. */
let redis: Map<string, string> | null;
let reagendados: { dados: JobConversaMarcada; espera?: number }[];
/** A trava como estava no instante em que o agente rodou. */
let travaDuranteOTurno: string | undefined;
const TRAVA = "checkbox:rodando:crm-comercial:12345";

vi.mock("./conexao", () => ({
  getRedis: () => ({
    set: async (chave: string, valor: string, ..._opcoes: unknown[]) => {
      if (!redis) throw new Error("Redis fora do ar");
      if (redis.has(chave)) return null;
      redis.set(chave, valor);
      return "OK";
    },
    get: async (chave: string) => {
      if (!redis) throw new Error("Redis fora do ar");
      return redis.get(chave) ?? null;
    },
    del: async (chave: string) => {
      if (!redis) throw new Error("Redis fora do ar");
      return redis.delete(chave) ? 1 : 0;
    },
  }),
}));

vi.mock("./conversa-marcada", () => ({
  agendarConversaMarcada: async (dados: JobConversaMarcada, espera?: number) => {
    reagendados.push({ dados, espera });
  },
}));

vi.mock("@/lib/db", () => ({
  db: {
    gatilhoDeConversa: {
      findUnique: async () => gatilho,
      update: async () => ({}),
    },
    webhookEvent: {
      update: async ({ data }: { data: { resultado: string; detalhe: string } }) => {
        desfechos.push({ resultado: data.resultado, detalhe: data.detalhe });
      },
    },
    conversation: {
      findUnique: async () => ({ id: "conversa-local", portaAgentId: porta }),
    },
    toolCall: {
      count: async () => toolCallCount,
      findMany: async (args: { where?: Record<string, unknown> }) => {
        consultaDeRegistro = args;
        return chamadasDeCriar;
      },
    },
  },
}));

vi.mock("@/server/integrations/clickup/sistema", () => ({
  abrirClickUp: async () => clickupDoSistema,
}));

vi.mock("@/server/agents/runner", () => ({
  executarAgente: async (recebida: EntradaExecucao) => {
    entrada = recebida;
    travaDuranteOTurno = redis?.get(TRAVA);
    if (execucao.erro) throw execucao.erro;
    return execucao.resultado;
  },
}));

vi.mock("@/server/integrations/chatwoot/credenciais", () => ({
  clienteDeLeitura: async () =>
    leituraConfigurada
      ? {
          config: { baseUrl: "https://chatwoot.test", accountId: 1 },
          cliente: {
            definirAtributosDaConversa: async (
              conversa: number,
              atributos: Record<string, unknown>,
            ) => {
              if (falhaAoDesmarcar) throw falhaAoDesmarcar;
              atributosGravados.push({ conversa, atributos });
            },
            obterConversa: async () => estado,
            listarMensagensAntes: async (_conversa: number, antesDe?: number) =>
              paginas.get(antesDe) ?? [],
          },
        }
      : null,
  clienteDoAgente: async (portaId: string) => ({
    enviarMensagem: async (
      conversa: number,
      texto: string,
      opcoes?: { privado?: boolean },
    ) => {
      notas.push({ portaId, conversa, texto, privado: opcoes?.privado });
    },
  }),
}));

const { processarConversaMarcada } = await import("./conversa-marcada-worker");

const job = () =>
  ({
    data: {
      gatilhoId: "gatilho-1",
      agentId: "crm-comercial",
      webhookEventId: "entrega-1",
      chatwootConversationId: 12345,
      inboxId: 29,
      atributo: "passar_para_crm",
      marcadoEm: MARCADO_EM,
      contatoNome: "Maria",
      telefone: "+558487654321",
    },
  }) as Job<JobConversaMarcada>;

const cliente = (id: number, texto: string, created_at = MARCADO_EM - 900): Msg => ({
  id,
  content: texto,
  message_type: 0,
  created_at,
  sender: { type: "contact", name: "Maria" },
});
const pessoa = (id: number, nome: string, texto: string, created_at = MARCADO_EM - 600): Msg => ({
  id,
  content: texto,
  message_type: 1,
  created_at,
  sender: { type: "user", name: nome },
});
const atividade = (id: number, texto: string, created_at: number): Msg => ({
  id,
  content: texto,
  message_type: 2,
  created_at,
  sender: null,
});

beforeEach(() => {
  gatilho = {
    id: "gatilho-1",
    agentId: "crm-comercial",
    enabled: true,
    atributos: ["passar_para_crm"],
    exigeAtendimentoHumano: false,
    contasDeAutomacao: [],
    agent: { name: "Agente CRM Comercial", active: true, archivedAt: null },
  };
  leituraConfigurada = true;
  estado = { status: "open", assigneeId: 21, assigneeTipo: "User", assigneeNome: "Regis Costa" };
  atributosGravados = [];
  falhaAoDesmarcar = null;
  // Página mais nova: o atendimento de hoje. Página anterior: a resolução de
  // agosto, que marca o começo, e o atendimento de agosto antes dela.
  paginas = new Map<number | undefined, Msg[]>([
    [
      undefined,
      [
        cliente(101, "quero reservar o auditório"),
        pessoa(102, "Regis Costa", "Oi, aqui é o Regis. Qual dia?"),
        atividade(103, "Sistema de Automação adicionou crm_clickup", MARCADO_EM),
      ],
    ],
    [
      101,
      [
        cliente(90, "assunto de agosto", MARCADO_EM - 3_000_000),
        atividade(92, "Conversa foi marcada como resolvida por Socorro", MARCADO_EM - 2_999_000),
      ],
    ],
  ]);
  porta = "porta";
  notas = [];
  chamadasDeCriar = [];
  consultaDeRegistro = null;
  desfechos = [];
  toolCallCount = 0;
  clickupDoSistema = { erro: "o ClickUp está desligado" };
  entrada = null;
  execucao = { resultado: { runId: "run-1", toolCalls: [{}, {}], iteracoes: 3 } };
  redis = new Map();
  reagendados = [];
  travaDuranteOTurno = undefined;
});

describe("antes de gastar modelo", () => {
  it("gatilho desligado não toca no checkbox nem roda", async () => {
    gatilho!.enabled = false;
    await processarConversaMarcada(job());

    expect(atributosGravados).toEqual([]);
    expect(entrada).toBeNull();
    expect(desfechos[0]?.resultado).toBe("ignorado");
  });

  it("checkbox tirado da configuração depois da marcação também não roda", async () => {
    gatilho!.atributos = ["atendimento"];
    await processarConversaMarcada(job());

    expect(atributosGravados).toEqual([]);
    expect(entrada).toBeNull();
  });

  it("sem token de leitura falha sem tentar de novo — é configuração", async () => {
    leituraConfigurada = false;
    await expect(processarConversaMarcada(job())).resolves.toBeUndefined();

    expect(entrada).toBeNull();
    expect(desfechos[0]).toMatchObject({ resultado: "falhou" });
    expect(desfechos[0].detalhe).toContain("token de leitura");
  });

  it("desmarca antes de tudo, só o checkbox que disparou", async () => {
    await processarConversaMarcada(job());
    expect(atributosGravados).toEqual([
      { conversa: 12345, atributos: { passar_para_crm: null } },
    ]);
  });

  it("⚠ conversa sem pessoa responsável: não roda e deixa nota", async () => {
    estado = { status: "open", assigneeId: null, assigneeTipo: null, assigneeNome: null };
    await processarConversaMarcada(job());

    expect(entrada).toBeNull();
    expect(notas).toHaveLength(1);
    expect(notas[0]).toMatchObject({ portaId: "porta", conversa: 12345, privado: true });
    expect(notas[0].texto).toContain("Atribua a conversa");
    expect(desfechos[0].resultado).toBe("ignorado");
    expect(desfechos[0].detalhe).toContain("sem pessoa responsável");
    expect(desfechos[0].detalhe).toContain("nota interna deixada");
  });

  it("o nosso robô como dono conta como ninguém", async () => {
    estado = { status: "pending", assigneeId: 4, assigneeTipo: "AgentBot", assigneeNome: "Seahub Coworking" };
    await processarConversaMarcada(job());

    expect(entrada).toBeNull();
    expect(notas[0]?.texto).toContain("Atribua a conversa");
  });

  it("caixa sem o nosso robô: não há por onde deixar nota, e o detalhe diz isso", async () => {
    estado = { status: "open", assigneeId: null, assigneeTipo: null, assigneeNome: null };
    porta = null;
    await processarConversaMarcada(job());

    expect(notas).toEqual([]);
    expect(desfechos[0].detalhe).toContain("sem robô nesta caixa");
  });

  it("⚠ task já criada por este agente nesta conversa: não cria outra", async () => {
    // O caso real da 10912: o CRM criou a task às 09:19 e o checkbox das 13:28
    // tentou outra.
    chamadasDeCriar = [
      {
        output: { criada: true, url: "https://app.clickup.com/t/abc", nome: "CW — Maria" },
        createdAt: new Date("2026-09-15T12:19:00Z"),
      },
    ];
    await processarConversaMarcada(job());

    expect(entrada).toBeNull();
    expect(notas[0].texto).toContain("https://app.clickup.com/t/abc");
    expect(desfechos[0].resultado).toBe("ignorado");
    expect(desfechos[0].detalhe).toContain("task já registrada");

    // A conferência é deste agente, nesta conversa, e só de criação.
    expect(consultaDeRegistro?.where).toMatchObject({
      toolName: "clickup_criar_tarefa",
      isError: false,
      run: { agentId: "crm-comercial", conversationId: "conversa-local" },
    });
  });

  it("⚠ task anterior já GANHA não barra: a reserva nova da cliente avulsa sobe (conversa 14342)", async () => {
    chamadasDeCriar = [
      {
        output: { criada: true, id: "86akqat2f", url: "https://app.clickup.com/t/86akqat2f", nome: "CW — Duda" },
        createdAt: new Date("2026-09-28T15:08:00Z"),
      },
    ];
    clickupDoSistema = {
      cliente: { obterTarefa: async () => ({ status: { type: "custom" }, tags: [{ name: "ganho" }] }) },
    };
    await processarConversaMarcada(job());

    expect(entrada).not.toBeNull();
    expect(notas.some((n) => n.texto.includes("não criou task nova"))).toBe(false);
  });

  it("⚠ task anterior ainda em andamento continua barrando, mesmo com o ClickUp lido", async () => {
    chamadasDeCriar = [
      {
        output: { criada: true, id: "86akt378p", url: "https://app.clickup.com/t/86akt378p", nome: "CW — Maria" },
        createdAt: new Date("2026-09-28T15:08:00Z"),
      },
    ];
    clickupDoSistema = {
      cliente: { obterTarefa: async () => ({ status: { type: "open" }, tags: [{ name: "venda autonoma" }] }) },
    };
    await processarConversaMarcada(job());

    expect(entrada).toBeNull();
    expect(desfechos[0].detalhe).toContain("task já registrada");
  });

  it("⚠ ClickUp que falha ao conferir: na dúvida, barra", async () => {
    chamadasDeCriar = [
      { output: { criada: true, id: "x1", url: "https://app.clickup.com/t/x1" }, createdAt: new Date() },
    ];
    clickupDoSistema = {
      cliente: {
        obterTarefa: async () => {
          throw new Error("queda de rede");
        },
      },
    };
    await processarConversaMarcada(job());

    expect(entrada).toBeNull();
    expect(desfechos[0].resultado).toBe("ignorado");
  });

  it("tentativa que não criou nada não conta como registro", async () => {
    chamadasDeCriar = [
      { output: "Não consegui identificar o responsável.", createdAt: new Date() },
      { output: { criada: false }, createdAt: new Date() },
    ];
    await processarConversaMarcada(job());
    expect(entrada).not.toBeNull();
  });
});

describe("execução", () => {
  it("roda como conversa marcada, pela porta, com o dono e o atendimento de hoje", async () => {
    await processarConversaMarcada(job());

    expect(entrada?.source).toBe("CONVERSA_MARCADA");
    expect(entrada?.agentId).toBe("crm-comercial");
    expect(entrada?.conversationId).toBe("conversa-local");
    expect(entrada?.chatwootConversationId).toBe(12345);
    // Os agentes internos não têm bot: nota e dados do contato saem pela porta.
    expect(entrada?.canalAgentId).toBe("porta");

    const mensagem = entrada?.mensagem ?? "";
    expect(mensagem).toContain("Checkbox marcado: passar_para_crm");
    expect(mensagem).toContain("Dono da conversa no Chatwoot: Regis Costa");
    expect(mensagem).toContain("https://chatwoot.test/app/accounts/1/conversations/12345");
    expect(mensagem).toContain("Atendente (Regis Costa): Oi, aqui é o Regis");
    expect(mensagem).not.toContain("assunto de agosto");

    expect(desfechos[0]?.resultado).toBe("executado");
    expect(desfechos[0]?.detalhe).toContain("run-1");
  });

  it("conversa já resolvida: o atendimento que terminou nela", async () => {
    estado = { ...estado, status: "resolved" };
    paginas.set(undefined, [
      cliente(101, "quero reservar o auditório", MARCADO_EM - 7_200),
      pessoa(102, "Regis Costa", "reservado!", MARCADO_EM - 7_000),
      atividade(103, "Conversa foi marcada como resolvida por Regis Costa", MARCADO_EM - 3_600),
      atividade(104, "Sistema de Automação adicionou crm_clickup", MARCADO_EM),
    ]);

    await processarConversaMarcada(job());

    expect(entrada?.mensagem).toContain("reservado!");
    expect(entrada?.mensagem).not.toContain("assunto de agosto");
  });

  it("falha ao desmarcar não impede o registro, e fica escrita", async () => {
    falhaAoDesmarcar = new Error("Chatwoot respondeu 422");
    await processarConversaMarcada(job());

    expect(entrada).not.toBeNull();
    expect(desfechos[0].resultado).toBe("executado");
    expect(desfechos[0].detalhe).toContain("checkbox não desmarcado");
  });

  it("parada pedida no painel encerra sem tentar de novo", async () => {
    execucao = { erro: new ExecucaoInterrompida("run-1", "Diego") };

    await expect(processarConversaMarcada(job())).resolves.toBeUndefined();
    expect(desfechos[0]?.resultado).toBe("interrompido");
  });

  it("falha antes de qualquer tool relança, para o BullMQ tentar de novo", async () => {
    execucao = { erro: new Error("OpenRouter fora do ar") };

    await expect(processarConversaMarcada(job())).rejects.toThrow("OpenRouter");
    expect(desfechos[0]?.resultado).toBe("falhou");
  });

  it("⚠ falha depois de tool NÃO relança — a task pode já estar no CRM", async () => {
    execucao = { erro: Object.assign(new Error("banco caiu"), { runId: "run-2" }) };
    toolCallCount = 2;

    await expect(processarConversaMarcada(job())).resolves.toBeUndefined();
    expect(desfechos[0]?.resultado).toBe("falhou");
  });
});

// ⚠ Conversa 15246 (16/11/2026): a Kelly marcou o checkbox três vezes em 50 s,
// as duas primeiras rodaram juntas, e saíram duas tasks no CRM Comercial — a
// conferência do passo 3 só vê a task que o agente JÁ criou.
describe("uma marcação por vez em cada conversa", () => {
  it("roda com a trava da conversa e a solta no fim", async () => {
    await processarConversaMarcada(job());

    expect(travaDuranteOTurno).toBe("entrega-1");
    expect(redis!.has(TRAVA)).toBe(false);
  });

  it("com outra marcação desta conversa rodando: desmarca, espera e NÃO chama o agente", async () => {
    redis!.set(TRAVA, "entrega-anterior");

    await processarConversaMarcada(job());

    expect(atributosGravados).toEqual([{ conversa: 12345, atributos: { passar_para_crm: null } }]);
    expect(entrada).toBeNull();
    expect(notas).toEqual([]);
    expect(reagendados).toEqual([
      { dados: { ...job().data, esperas: 1, jaDesmarcado: true }, espera: 45_000 },
    ]);
    // A trava é da outra marcação: continua lá.
    expect(redis!.get(TRAVA)).toBe("entrega-anterior");
  });

  it("a que esperou não desmarca de novo, e, livre a conversa, confere e roda", async () => {
    await processarConversaMarcada({
      data: { ...job().data, esperas: 1, jaDesmarcado: true },
    } as Job<JobConversaMarcada>);

    expect(atributosGravados).toEqual([]);
    expect(entrada).not.toBeNull();
  });

  it("⚠ depois da espera, a task que a primeira criou barra a segunda", async () => {
    chamadasDeCriar = [
      {
        output: { criada: true, tarefaId: "t1", url: "https://app.clickup.com/t/t1" },
        createdAt: new Date(MARCADO_EM * 1000),
      },
    ];

    await processarConversaMarcada({
      data: { ...job().data, esperas: 1, jaDesmarcado: true },
    } as Job<JobConversaMarcada>);

    expect(entrada).toBeNull();
    expect(desfechos[0]?.resultado).toBe("ignorado");
    expect(redis!.has(TRAVA)).toBe(false);
  });

  it("solta a trava também quando o turno falha", async () => {
    execucao = { erro: new Error("OpenRouter fora do ar") };

    await expect(processarConversaMarcada(job())).rejects.toThrow("OpenRouter");
    expect(redis!.has(TRAVA)).toBe(false);
  });

  it("Redis fora do ar: segue como antes, sem trava", async () => {
    redis = null;

    await processarConversaMarcada(job());

    expect(entrada).not.toBeNull();
    expect(reagendados).toEqual([]);
  });

  it("esperou demais: segue sem trava, em vez de esperar para sempre", async () => {
    redis!.set(TRAVA, "entrega-anterior");

    await processarConversaMarcada({
      data: { ...job().data, esperas: 30, jaDesmarcado: true },
    } as Job<JobConversaMarcada>);

    expect(reagendados).toEqual([]);
    expect(entrada).not.toBeNull();
    expect(redis!.get(TRAVA)).toBe("entrega-anterior");
  });
});
