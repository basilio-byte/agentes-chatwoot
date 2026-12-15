import {
  casarContratosComTarefas,
  LIMITE_DE_CONTRATOS,
  LIMITE_DE_TAREFAS,
} from "./casamento";
import type { TarefaDoFluxo } from "./clickup";
import type { ContratoDaLeva } from "./regras";

/**
 * A conferência das DATAS da base inteira: a `DATA DE REAJUSTE` de cada tarefa
 * da Base de clientes contra a fidelidade do contrato dela no Conexa.
 *
 * Pedido da Duda em 30/11/2026 (*"baixar relatório das duas bases e verificar
 * que as datas de fidelidade e data de reajuste estão batendo"*). A leva do mês
 * só mostra quem está renovando; aqui entra todo cliente ativo, porque a data
 * errada de hoje é o aviso de 30 dias que não dispara daqui a um ano.
 *
 * ⚠ **O que liga a tarefa ao contrato é o MESMO casamento da propagação**
 * (`casamento.ts`): cliente pelo número no nome da tarefa, e dentro do cliente
 * por valor e data. Não se inventa outra régua — a tela diria que um contrato é
 * de uma tarefa e a propagação escreveria em outra.
 *
 * ⚠ **A data errada não impede o casamento quando o VALOR explica a tarefa**:
 * é justamente o caso que a conferência existe para mostrar (a data de 2027 que
 * uma edição em lote gravou em 24/11/2026, a deriva de um dia do n8n). Sem valor
 * nem data perto, o par não é feito, e a linha diz por quê.
 *
 * É puro: quem chama lê o Conexa e o ClickUp, e grava o resultado.
 */

export type SituacaoDaConferencia =
  | "bate"
  | "diferente"
  | "tarefa_sem_data"
  | "sem_fidelidade"
  | "sem_tarefa"
  | "nao_casou"
  | "tarefa_sem_contrato";

/** A ordem em que a tela e a planilha mostram: o que pede ação primeiro. */
export const ORDEM_DAS_SITUACOES: readonly SituacaoDaConferencia[] = [
  "diferente",
  "nao_casou",
  "tarefa_sem_data",
  "sem_fidelidade",
  "sem_tarefa",
  "tarefa_sem_contrato",
  "bate",
];

export const ROTULO_DA_SITUACAO: Record<SituacaoDaConferencia, string> = {
  bate: "Datas batem",
  diferente: "Datas diferentes",
  tarefa_sem_data: "Tarefa sem data de reajuste",
  sem_fidelidade: "Contrato sem fidelidade",
  sem_tarefa: "Contrato sem tarefa ativa",
  nao_casou: "Não deu para ligar contrato e tarefa",
  tarefa_sem_contrato: "Tarefa ativa sem contrato",
};

export type LinhaDaConferencia = {
  situacao: SituacaoDaConferencia;
  contratoId: number | null;
  clienteId: number | null;
  /** A unidade do contrato no Conexa (3 Seahub, 4 Seatech, 5 One). Nula sem contrato. */
  unidade: number | null;
  plano: string | null;
  fidelidade: string | null;
  valor: number | null;
  tarefaId: string | null;
  tarefaNome: string | null;
  tarefaUrl: string | null;
  tarefaStatus: string | null;
  dataDeReajuste: string | null;
  /** Data de reajuste menos fidelidade, em dias: negativo = a tarefa está antes. */
  diferencaDias: number | null;
  motivo: string | null;
};

function emDias(iso: string) {
  const [a, m, d] = iso.split("-").map(Number);
  return Date.UTC(a, m - 1, d) / 86_400_000;
}

/** `dataDeReajuste − fidelidade`, em dias. Nulo se faltar uma das duas. */
export function diferencaEmDias(fidelidade: string | null, dataDeReajuste: string | null) {
  if (!fidelidade || !dataDeReajuste) return null;
  return Math.round(emDias(dataDeReajuste) - emDias(fidelidade));
}

function daTarefa(t: TarefaDoFluxo | null) {
  return {
    tarefaId: t?.id ?? null,
    tarefaNome: t?.nome ?? null,
    tarefaUrl: t?.url ?? null,
    tarefaStatus: t?.status ?? null,
    dataDeReajuste: t?.dataDeReajuste ?? null,
  };
}

function doContrato(c: ContratoDaLeva | null) {
  return {
    contratoId: c?.id ?? null,
    clienteId: c?.clienteId ?? null,
    unidade: c?.unidade ?? null,
    plano: c?.resumo ?? null,
    fidelidade: c?.fidelidade ?? null,
    valor: c?.valor ?? null,
  };
}

/** A linha de um contrato que casou com a sua tarefa: compara as datas. */
function comparar(contrato: ContratoDaLeva, tarefa: TarefaDoFluxo): LinhaDaConferencia {
  const base = { ...doContrato(contrato), ...daTarefa(tarefa) };
  if (!contrato.fidelidade) {
    return { ...base, situacao: "sem_fidelidade", diferencaDias: null, motivo: "o contrato no Conexa não tem data de fidelidade" };
  }
  if (!tarefa.dataDeReajuste) {
    return { ...base, situacao: "tarefa_sem_data", diferencaDias: null, motivo: "a tarefa não tem DATA DE REAJUSTE preenchida" };
  }
  const dias = diferencaEmDias(contrato.fidelidade, tarefa.dataDeReajuste) as number;
  return { ...base, situacao: dias === 0 ? "bate" : "diferente", diferencaDias: dias, motivo: null };
}

/**
 * Cruza todos os contratos ativos com todas as tarefas ativas da Base.
 *
 * - `contratos`: os ATIVOS do Conexa da Seahub (a leitura diária do retrato).
 * - `tarefas`: as da Base de clientes nos status de cliente ativo. As de outra
 *   empresa (ONE Empreendimentos, `deOutraConta`) ficam de fora: o "(72)" delas
 *   não é o cliente 72 da Seahub.
 */
export function conferirDatas(
  contratos: ContratoDaLeva[],
  tarefas: TarefaDoFluxo[],
): LinhaDaConferencia[] {
  const linhas: LinhaDaConferencia[] = [];

  const ativos = contratos.filter((c) => c.ativo);
  const contratosPorCliente = new Map<number, ContratoDaLeva[]>();
  for (const c of ativos) {
    const lista = contratosPorCliente.get(c.clienteId) ?? [];
    lista.push(c);
    contratosPorCliente.set(c.clienteId, lista);
  }

  const tarefasPorCliente = new Map<number, TarefaDoFluxo[]>();
  for (const t of tarefas) {
    if (t.deOutraConta) continue;
    if (t.clienteId === null) {
      linhas.push({
        ...doContrato(null),
        ...daTarefa(t),
        situacao: "tarefa_sem_contrato",
        diferencaDias: null,
        motivo: "o nome da tarefa não começa com o número do cliente, (1234), e ela não tem CONEXA LINK",
      });
      continue;
    }
    const lista = tarefasPorCliente.get(t.clienteId) ?? [];
    lista.push(t);
    tarefasPorCliente.set(t.clienteId, lista);
  }

  for (const [clienteId, doCliente] of contratosPorCliente) {
    const dasTarefas = tarefasPorCliente.get(clienteId) ?? [];
    const porId = new Map(dasTarefas.map((t) => [t.id, t]));

    if (!dasTarefas.length) {
      for (const c of doCliente) {
        linhas.push({
          ...doContrato(c),
          ...daTarefa(null),
          situacao: "sem_tarefa",
          diferencaDias: null,
          motivo: "nenhuma tarefa deste cliente num status de cliente ativo na Base de clientes",
        });
      }
      continue;
    }

    const demais = doCliente.length > LIMITE_DE_CONTRATOS || dasTarefas.length > LIMITE_DE_TAREFAS;
    const casamento = casarContratosComTarefas(
      doCliente.map((c) => ({ id: c.id, fidelidade: c.fidelidade, antes: null, atual: c.valor, contrato: c })),
      dasTarefas.map((t) => ({
        id: t.id,
        valor: t.valor ?? null,
        dataDeReajuste: t.dataDeReajuste ?? null,
        status: t.status,
      })),
    );

    for (const par of casamento.pares) {
      const tarefa = porId.get(par.tarefa.id);
      if (tarefa) linhas.push(comparar(par.contrato.contrato, tarefa));
    }

    // Um contrato e uma tarefa que não casaram: quase sempre é a MESMA coisa com
    // a data e o valor desatualizados. A linha mostra a tarefa ao lado, para
    // quem confere não precisar procurar.
    const unica = doCliente.length === 1 && dasTarefas.length === 1 ? dasTarefas[0] : null;

    for (const { contrato, motivo: doCasamento } of [...casamento.semTarefa, ...casamento.ambiguos]) {
      const c = contrato.contrato;
      // O texto do casamento serve, menos o do limite, que fala em "fluxo" — e
      // aqui a base é inteira.
      const motivo = demais
        ? `o cliente tem ${doCliente.length} contratos e ${dasTarefas.length} tarefas — mais do que o sistema separa sozinho`
        : doCasamento;
      linhas.push({
        ...doContrato(c),
        ...daTarefa(unica),
        situacao: "nao_casou",
        diferencaDias: unica ? diferencaEmDias(c.fidelidade, unica.dataDeReajuste ?? null) : null,
        motivo,
      });
    }

    for (const t of casamento.sobram) {
      if (unica && t.id === unica.id) continue;
      const tarefa = porId.get(t.id);
      if (!tarefa) continue;
      linhas.push({
        ...doContrato(null),
        clienteId,
        ...daTarefa(tarefa),
        situacao: "tarefa_sem_contrato",
        diferencaDias: null,
        motivo: "o cliente tem contrato ativo, mas nenhum ficou com esta tarefa (sobra, duplicada ou de um contrato encerrado)",
      });
    }
  }

  // Tarefas de clientes que não têm contrato ativo nenhum.
  for (const [clienteId, dasTarefas] of tarefasPorCliente) {
    if (contratosPorCliente.has(clienteId)) continue;
    for (const t of dasTarefas) {
      linhas.push({
        ...doContrato(null),
        clienteId,
        ...daTarefa(t),
        situacao: "tarefa_sem_contrato",
        diferencaDias: null,
        motivo: "o cliente não tem contrato ativo no Conexa",
      });
    }
  }

  return ordenarConferencia(linhas);
}

/** O que pede ação primeiro; dentro das datas diferentes, a maior diferença primeiro. */
export function ordenarConferencia(linhas: LinhaDaConferencia[]) {
  const posicao = (s: SituacaoDaConferencia) => ORDEM_DAS_SITUACOES.indexOf(s);
  return [...linhas].sort(
    (a, b) =>
      posicao(a.situacao) - posicao(b.situacao) ||
      Math.abs(b.diferencaDias ?? 0) - Math.abs(a.diferencaDias ?? 0) ||
      (a.clienteId ?? 0) - (b.clienteId ?? 0) ||
      (a.contratoId ?? 0) - (b.contratoId ?? 0),
  );
}

/** Quantas linhas há em cada situação — sempre com as sete chaves. */
export function contarPorSituacao(linhas: Pick<LinhaDaConferencia, "situacao">[]) {
  const contagem = Object.fromEntries(ORDEM_DAS_SITUACOES.map((s) => [s, 0])) as Record<
    SituacaoDaConferencia,
    number
  >;
  for (const l of linhas) contagem[l.situacao] = (contagem[l.situacao] ?? 0) + 1;
  return contagem;
}

/**
 * Os status da Base de clientes que contam como cliente ATIVO: todos, menos os
 * de tipo encerrado do próprio ClickUp (`done`/`closed` — hoje "negativado",
 * "inativo", "black list*" e "done").
 *
 * ⚠ Tirado da configuração da LISTA, e não escrito aqui: os nomes têm emoji
 * ("📝 contrato", "🏃‍♂️onboarding") e o filtro da API é literal. Um nome
 * copiado errado devolveria zero tarefas daquele status, em silêncio.
 */
export function statusDeClienteAtivo(statuses: { status: string; type?: string }[]) {
  return statuses
    .filter((s) => s.type !== "done" && s.type !== "closed")
    .map((s) => s.status);
}
