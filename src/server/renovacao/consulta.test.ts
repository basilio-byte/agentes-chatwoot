import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A aba "Fidelidade vencida" de /renovacoes (e o `fidelidadeVencida` do MCP):
 * só o contrato que a última leitura COMPLETA do Conexa releu ativo e vencido.
 * Caso real de 15/12/2026: 158 na aba, 19 de verdade — o resto era a linha da
 * leva velha de quem já tinha renovado ou acabado.
 */

type Linha = {
  leva: string;
  contratoId: number;
  clienteId: number;
  unidade: number | null;
  valorCentavos: number;
  reajusteDoRetrato: string | null;
  valorAtualCentavos: number;
  fidelidade: string;
  periodicidade: string | null;
  plano: string | null;
  reajusteEm: string | null;
  reajustePct: number | null;
  reajusteIndice: string | null;
  lidoEm: Date;
};

let linhas: Linha[] = [];
let rodadaCompleta: Date | null = null;

type Onde = { leva?: string; fidelidade?: { lt: string }; lidoEm?: { gte: Date } };

vi.mock("@/lib/db", () => ({
  db: {
    webhookEvent: {
      findFirst: async ({ where }: { where: { resultado: string } }) =>
        where.resultado === "conferido" && rodadaCompleta ? { processedAt: rodadaCompleta } : null,
    },
    retratoDeRenovacao: {
      findMany: async ({ where }: { where: Onde }) =>
        linhas.filter(
          (l) =>
            (where.leva === undefined || l.leva === where.leva) &&
            (where.fidelidade === undefined || l.fidelidade < where.fidelidade.lt) &&
            (where.lidoEm === undefined || l.lidoEm >= where.lidoEm.gte),
        ),
    },
  },
}));

// As tarefas do ClickUp não importam aqui: o contrato vencido aparece com ou sem tarefa.
vi.mock("@/lib/leitura-remota", () => ({
  lerComReserva: async () => ({ tarefas: [], completa: true }),
}));
vi.mock("@/server/integrations/clickup/sistema", () => ({ abrirClickUp: async () => ({ erro: "não usado" }) }));
vi.mock("./config", () => ({ hostDoConexaDaSeahub: async () => "seahubcoworking.conexa.app" }));

const { filtroDosVencidos, lerLeva, FOLGA_DO_CORTE_MS } = await import("./consulta");

const HOJE_16H = new Date("2026-12-15T19:19:23.000Z");
const ONTEM = new Date("2026-12-14T19:43:00.000Z");

function linha(contratoId: number, fidelidade: string, lidoEm: Date): Linha {
  return {
    leva: fidelidade.slice(0, 7),
    contratoId,
    clienteId: contratoId,
    unidade: 3,
    valorCentavos: 11_943,
    reajusteDoRetrato: null,
    valorAtualCentavos: 11_943,
    fidelidade,
    periodicidade: "Monthly",
    plano: "Endereço Fiscal Litoral Mensal",
    reajusteEm: null,
    reajustePct: null,
    reajusteIndice: null,
    lidoEm,
  };
}

beforeEach(() => {
  rodadaCompleta = HOJE_16H;
  linhas = [
    // Ativo e vencido: a rodada de hoje o releu.
    linha(6594, "2026-10-03", HOJE_16H),
    // Renovou: a linha da leva de junho ficou para trás, e a de 2027 é a que vale.
    linha(9513, "2026-06-25", new Date("2026-11-10T12:00:00Z")),
    linha(9513, "2027-06-25", HOJE_16H),
    // Acabou: a última leitura que o viu foi ontem.
    linha(7000, "2026-11-30", ONTEM),
  ];
});

describe("filtroDosVencidos", () => {
  it("fidelidade no passado e relido a partir da última leitura completa, com a folga", () => {
    expect(filtroDosVencidos("2026-12-15", HOJE_16H)).toEqual({
      fidelidade: { lt: "2026-12-15" },
      lidoEm: { gte: new Date(HOJE_16H.getTime() - FOLGA_DO_CORTE_MS) },
    });
  });

  it("sem rodada completa nenhuma (banco novo), não corta", () => {
    expect(filtroDosVencidos("2026-12-15", null)).toEqual({ fidelidade: { lt: "2026-12-15" } });
  });
});

describe("lerLeva: a aba Fidelidade vencida", () => {
  it("⚠⚠ só o contrato que a última leitura releu: a linha velha de quem renovou ou acabou some", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-15T20:00:00Z") });
    const leva = await lerLeva("2027-01");
    vi.useRealTimers();
    expect(leva.atrasados.map((l) => l.contratoId)).toEqual([6594]);
  });

  it("leitura de hoje que parou no meio: vale a anterior completa, e o que ela viu continua", async () => {
    // A de hoje não terminou (o desfecho do dia é "incompleto"): o corte volta para ontem.
    rodadaCompleta = ONTEM;
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-15T20:00:00Z") });
    const leva = await lerLeva("2027-01");
    vi.useRealTimers();
    expect(leva.atrasados.map((l) => l.contratoId).sort()).toEqual([6594, 7000]);
  });
});
