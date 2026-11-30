import type {
  ClickUpCampoPersonalizado,
  ClickUpChecklist,
  ClickUpComentario,
  ClickUpFolder,
  ClickUpList,
  ClickUpRegistroDeTempo,
  ClickUpSpace,
  ClickUpTag,
  ClickUpTarefa,
  ClickUpWorkspace,
} from "./tipos";
import { hostDeAnexoPermitido } from "./fotos";
import { lerTempoNoStatus } from "./tempo-no-status";

const BASE = "https://api.clickup.com/api/v2";

/**
 * ⚠ A v3 existe aqui por UM motivo: campo personalizado do tipo `attachment`
 * não se escreve pela v2. O `POST /task/{id}/attachment` da v2 anexa na TASK, e
 * o campo continua vazio — foi exatamente isso que fez a trava do ClickBot
 * devolver a contratação de 11/11/2026 de `ongoing` para `onboarding` com o
 * contrato e a cobrança prontos. Não use a v3 para mais nada sem necessidade:
 * o resto do cliente é v2 e é o que está provado em produção.
 */
const BASE_V3 = "https://api.clickup.com/api/v3";

export class AnexoGrandeDemaisError extends Error {
  constructor(tamanho: number, limite: number) {
    super(
      `o arquivo tem ${(tamanho / 1_048_576).toFixed(1)} MB e o limite configurado para leitura é ${(limite / 1_048_576).toFixed(0)} MB`,
    );
    this.name = "AnexoGrandeDemaisError";
  }
}

export class ClickUpApiError extends Error {
  constructor(
    readonly status: number,
    readonly corpo: string,
  ) {
    super(`ClickUp respondeu ${status}: ${corpo}`);
    this.name = "ClickUpApiError";
  }
}

export type OpcoesBusca = {
  listIds?: string[];
  spaceIds?: string[];
  statuses?: string[];
  assignees?: number[];
  incluirFechadas?: boolean;
  vencimentoAntesDe?: number;
  vencimentoDepoisDe?: number;
  page?: number;
  /** Tasks com QUALQUER uma destas etiquetas (a API faz OU entre elas). */
  tags?: string[];
  /**
   * Filtro por valor de campo personalizado. A API compara o valor EXATO — é
   * por isso que a busca por telefone testa as variações de formato.
   */
  camposPersonalizados?: { field_id: string; operator: "="; value: string }[];
  /** Só as tarefas criadas depois deste instante (ms). */
  criadasDepoisDe?: number;
  /**
   * ⚠ Sem isto a listagem NÃO traz subtarefa (`subtasks=true`), sem erro nenhum.
   * Os pedidos de extra do Sebrae e do Seahub são subtarefas de "EXTRAS - …" e
   * ficavam invisíveis (achado em 30/11/2026, na primeira rodada real).
   */
  incluirSubtarefas?: boolean;
};

/**
 * Cliente da API v2 do ClickUp.
 *
 * Token pessoal vai cru no header `Authorization` — sem `Bearer`, que é o que a
 * documentação deles especifica e engana quem vem de outras APIs.
 */
export class ClickUpClient {
  constructor(private readonly token: string) {}

  private async requisitar<T>(
    caminho: string,
    init: RequestInit = {},
    tentativa = 0,
  ): Promise<T> {
    const resposta = await fetch(`${BASE}${caminho}`, {
      ...init,
      headers: {
        Authorization: this.token,
        "Content-Type": "application/json",
        ...(init.headers ?? {}),
      },
      signal: AbortSignal.timeout(20_000),
    });

    // 429: o ClickUp limita por minuto. Uma re-tentativa respeitando o header
    // resolve o caso comum sem derrubar o atendimento.
    if (resposta.status === 429 && tentativa < 2) {
      const espera = Number(resposta.headers.get("retry-after") ?? "5");
      await new Promise((r) => setTimeout(r, Math.min(espera, 30) * 1000));
      return this.requisitar<T>(caminho, init, tentativa + 1);
    }

    if (!resposta.ok) {
      const corpo = await resposta.text().catch(() => "");
      throw new ClickUpApiError(resposta.status, corpo.slice(0, 300));
    }

    if (resposta.status === 204) return undefined as T;
    return (await resposta.json()) as T;
  }

  // --- diagnóstico ---------------------------------------------------------

  async testar(): Promise<{ ok: boolean; mensagem: string }> {
    try {
      const { teams } = await this.listarWorkspaces();
      return {
        ok: true,
        mensagem:
          teams.length === 1
            ? `Conectado ao workspace "${teams[0].name}".`
            : `Conectado. ${teams.length} workspaces disponíveis.`,
      };
    } catch (erro) {
      if (erro instanceof ClickUpApiError) {
        if (erro.status === 401) {
          return {
            ok: false,
            mensagem:
              "Token recusado. Confira se copiou o token pessoal inteiro (começa com pk_).",
          };
        }
        return { ok: false, mensagem: `ClickUp respondeu ${erro.status}.` };
      }
      return {
        ok: false,
        mensagem:
          erro instanceof Error ? `Falha de rede: ${erro.message}` : "Falha desconhecida.",
      };
    }
  }

  // --- hierarquia ----------------------------------------------------------

  listarWorkspaces() {
    return this.requisitar<{ teams: ClickUpWorkspace[] }>("/team");
  }

  listarSpaces(teamId: string) {
    return this.requisitar<{ spaces: ClickUpSpace[] }>(`/team/${teamId}/space`);
  }

  listarFolders(spaceId: string) {
    return this.requisitar<{ folders: ClickUpFolder[] }>(
      `/space/${spaceId}/folder`,
    );
  }

  listarListasDaFolder(folderId: string) {
    return this.requisitar<{ lists: ClickUpList[] }>(`/folder/${folderId}/list`);
  }

  /** Listas soltas no espaço, fora de qualquer pasta. */
  listarListasSemFolder(spaceId: string) {
    return this.requisitar<{ lists: ClickUpList[] }>(`/space/${spaceId}/list`);
  }

  /** Traz os `statuses` válidos da lista — necessário para atualizar status. */
  obterLista(listId: string) {
    return this.requisitar<ClickUpList>(`/list/${listId}`);
  }

  // --- tarefas -------------------------------------------------------------

  obterTarefa(taskId: string) {
    return this.requisitar<ClickUpTarefa>(`/task/${taskId}`);
  }

  /**
   * Desde quando cada tarefa está no status de agora — até 100 por chamada. Ver
   * `tempo-no-status.ts`. Exige o ClickApp "Total time in Status" ligado.
   */
  async tempoNoStatus(taskIds: string[]) {
    if (!taskIds.length) return {};
    const q = new URLSearchParams();
    taskIds.slice(0, 100).forEach((id) => q.append("task_ids", id));
    const bruto = await this.requisitar<unknown>(`/task/bulk_time_in_status/task_ids?${q}`);
    return lerTempoNoStatus(bruto);
  }

  listarTarefasDaLista(listId: string, opcoes: OpcoesBusca = {}) {
    const q = new URLSearchParams();
    q.set("page", String(opcoes.page ?? 0));
    if (opcoes.incluirFechadas) q.set("include_closed", "true");
    opcoes.statuses?.forEach((s) => q.append("statuses[]", s));
    opcoes.assignees?.forEach((a) => q.append("assignees[]", String(a)));
    opcoes.tags?.forEach((t) => q.append("tags[]", t));
    if (opcoes.criadasDepoisDe) q.set("date_created_gt", String(opcoes.criadasDepoisDe));
    if (opcoes.incluirSubtarefas) q.set("subtasks", "true");

    return this.requisitar<{ tasks: ClickUpTarefa[] }>(
      `/list/${listId}/task?${q}`,
    );
  }

  /**
   * Busca no workspace inteiro, com filtros estruturados.
   *
   * A API **não tem busca textual** — quem precisa casar por nome filtra o
   * resultado no cliente.
   */
  buscarTarefas(teamId: string, opcoes: OpcoesBusca = {}) {
    const q = new URLSearchParams();
    q.set("page", String(opcoes.page ?? 0));
    if (opcoes.incluirFechadas) q.set("include_closed", "true");
    opcoes.listIds?.forEach((l) => q.append("list_ids[]", l));
    opcoes.spaceIds?.forEach((s) => q.append("space_ids[]", s));
    opcoes.statuses?.forEach((s) => q.append("statuses[]", s));
    opcoes.assignees?.forEach((a) => q.append("assignees[]", String(a)));
    if (opcoes.vencimentoAntesDe)
      q.set("due_date_lt", String(opcoes.vencimentoAntesDe));
    if (opcoes.vencimentoDepoisDe)
      q.set("due_date_gt", String(opcoes.vencimentoDepoisDe));
    if (opcoes.camposPersonalizados?.length)
      q.set("custom_fields", JSON.stringify(opcoes.camposPersonalizados));

    return this.requisitar<{ tasks: ClickUpTarefa[] }>(
      `/team/${teamId}/task?${q}`,
    );
  }

  /**
   * `custom_fields` já no create evita a sequência
   * criar → definir campo → definir campo → … , que estoura o limite de
   * iterações de tool do agente antes de preencher tudo.
   */
  criarTarefa(
    listId: string,
    dados: {
      name: string;
      description?: string;
      status?: string;
      priority?: number | null;
      due_date?: number;
      assignees?: number[];
      tags?: string[];
      parent?: string;
      custom_fields?: { id: string; value: unknown }[];
    },
  ) {
    return this.requisitar<ClickUpTarefa>(`/list/${listId}/task`, {
      method: "POST",
      body: JSON.stringify(dados),
    });
  }

  /**
   * `assignees` no update é **objeto** `{ add, rem }`, não array — diferente do
   * create, onde é array. Trocar os dois é o erro clássico desta API.
   */
  atualizarTarefa(
    taskId: string,
    dados: {
      name?: string;
      description?: string;
      status?: string;
      priority?: number | null;
      due_date?: number;
      archived?: boolean;
      assignees?: { add?: number[]; rem?: number[] };
    },
  ) {
    return this.requisitar<ClickUpTarefa>(`/task/${taskId}`, {
      method: "PUT",
      body: JSON.stringify(dados),
    });
  }

  // --- comentários ---------------------------------------------------------

  listarComentarios(taskId: string) {
    return this.requisitar<{ comments: ClickUpComentario[] }>(
      `/task/${taskId}/comment`,
    );
  }

  comentarTarefa(
    taskId: string,
    texto: string,
    opcoes: { notificarTodos?: boolean; responsavelId?: number } = {},
  ) {
    return this.requisitar<{ id: string }>(`/task/${taskId}/comment`, {
      method: "POST",
      body: JSON.stringify({
        comment_text: texto,
        notify_all: opcoes.notificarTodos ?? false,
        ...(opcoes.responsavelId ? { assignee: opcoes.responsavelId } : {}),
      }),
    });
  }

  /** O comentário é endereçado direto, sem a tarefa no caminho. */
  editarComentario(
    commentId: string,
    dados: { comment_text?: string; resolved?: boolean },
  ) {
    return this.requisitar<unknown>(`/comment/${commentId}`, {
      method: "PUT",
      body: JSON.stringify(dados),
    });
  }

  excluirComentario(commentId: string) {
    return this.requisitar<unknown>(`/comment/${commentId}`, {
      method: "DELETE",
    });
  }

  // --- anexos --------------------------------------------------------------

  /**
   * Baixa os bytes de um anexo, pelo `url` que a API devolve.
   *
   * Fora do `requisitar`, como o download do Drive: aquele método existe para
   * JSON e repete a chamada; aqui o corpo é binário e pode ter megabytes.
   *
   * ⚠ A primeira tentativa vai SEM o token. Na conta da Seahub o endereço do
   * anexo abre sem autenticação (conferido em 01/10/2026); o token só vai se o
   * servidor recusar (401/403), e só para servidor do próprio ClickUp. Num
   * redirecionamento para outro domínio, o `fetch` do Node descarta o
   * `Authorization` sozinho.
   *
   * O teto é conferido duas vezes, no `content-length` e nos bytes recebidos:
   * o cabeçalho é opcional e pode mentir.
   */
  async baixarAnexo(
    url: string,
    limiteBytes: number,
  ): Promise<{ bytes: Buffer; mimeType: string | null }> {
    if (!hostDeAnexoPermitido(url)) {
      throw new Error("o endereço do anexo não é de um servidor do ClickUp");
    }

    const baixar = (comToken: boolean) =>
      fetch(url, {
        headers: comToken ? { Authorization: this.token } : {},
        signal: AbortSignal.timeout(60_000),
      });

    let resposta = await baixar(false);
    if (resposta.status === 401 || resposta.status === 403) {
      resposta = await baixar(true);
    }

    if (!resposta.ok) {
      const corpo = await resposta.text().catch(() => "");
      throw new ClickUpApiError(resposta.status, corpo.slice(0, 300));
    }

    const declarado = Number(resposta.headers.get("content-length") ?? "");
    if (Number.isFinite(declarado) && declarado > limiteBytes) {
      throw new AnexoGrandeDemaisError(declarado, limiteBytes);
    }

    const bytes = Buffer.from(await resposta.arrayBuffer());
    if (bytes.length > limiteBytes) {
      throw new AnexoGrandeDemaisError(bytes.length, limiteBytes);
    }

    return { bytes, mimeType: resposta.headers.get("content-type") };
  }

  /**
   * Sobe um arquivo para um campo personalizado do tipo `attachment`.
   *
   * ⚠ **Só existe na v3** — ver o comentário de `BASE_V3`. O caminho é
   * `/workspaces/{w}/custom_fields/{campo}/attachments`, com o ARQUIVO no
   * corpo multipart.
   *
   * ⚠ **Não defina `Content-Type`**: quem escreve o `boundary` do multipart é
   * o `fetch`, a partir do `FormData`. Pôr o header à mão produz um corpo que
   * o servidor não consegue separar, e o erro não diz isso.
   *
   * ⚠ Fora do `requisitar`, como o download: aquele método manda
   * `Content-Type: application/json` em tudo e repete a chamada em 429 —
   * repetir um upload é arriscar o anexo em dobro.
   *
   * ⚠ **A associação com a task não está provada.** A documentação da ClickUp
   * diz "use Set Custom Field Value para associar o arquivo à tarefa", não
   * mostra exemplo, e se contradiz na descrição do 400. Por isso este método
   * faz o upload e devolve o id, e quem chama decide: `associarAnexoAoCampo`
   * tenta a associação, e os dois passos são conferidos lendo o campo de
   * volta. A primeira execução real é quem ensina.
   */
  async enviarArquivoParaCampo(args: {
    workspaceId: string;
    campoId: string;
    nome: string;
    bytes: Buffer;
    mimeType?: string | null;
  }): Promise<{ id: string; url: string | null }> {
    const form = new FormData();
    form.append(
      "attachment",
      new Blob([new Uint8Array(args.bytes)], {
        type: args.mimeType ?? "application/octet-stream",
      }),
      args.nome,
    );
    form.append("filename", args.nome);

    const resposta = await fetch(
      `${BASE_V3}/workspaces/${args.workspaceId}/custom_fields/${args.campoId}/attachments`,
      {
        method: "POST",
        headers: { Authorization: this.token },
        body: form,
        signal: AbortSignal.timeout(60_000),
      },
    );

    if (!resposta.ok) {
      const corpo = await resposta.text().catch(() => "");
      throw new ClickUpApiError(resposta.status, corpo.slice(0, 300));
    }

    const corpo = (await resposta.json().catch(() => ({}))) as {
      id?: string;
      url?: string;
    };
    if (!corpo.id) {
      throw new Error("a ClickUp aceitou o upload mas não devolveu o id do anexo");
    }
    return { id: corpo.id, url: corpo.url ?? null };
  }

  /**
   * Liga um anexo já enviado ao campo da tarefa (o "Set Custom Field Value" da
   * documentação). Formato não documentado: ver o ⚠ de `enviarArquivoParaCampo`.
   */
  associarAnexoAoCampo(taskId: string, campoId: string, anexoId: string) {
    return this.requisitar<unknown>(`/task/${taskId}/field/${campoId}`, {
      method: "POST",
      body: JSON.stringify({ value: { add: [anexoId] } }),
    });
  }

  // --- tarefas: exclusão ---------------------------------------------------

  excluirTarefa(taskId: string) {
    return this.requisitar<unknown>(`/task/${taskId}`, { method: "DELETE" });
  }

  // --- criação de estrutura ------------------------------------------------

  criarFolder(spaceId: string, name: string) {
    return this.requisitar<ClickUpFolder>(`/space/${spaceId}/folder`, {
      method: "POST",
      body: JSON.stringify({ name }),
    });
  }

  /** Dentro de uma pasta. Para lista solta no espaço use `criarListaEmSpace`. */
  criarListaEmFolder(folderId: string, dados: { name: string; content?: string }) {
    return this.requisitar<ClickUpList>(`/folder/${folderId}/list`, {
      method: "POST",
      body: JSON.stringify(dados),
    });
  }

  criarListaEmSpace(spaceId: string, dados: { name: string; content?: string }) {
    return this.requisitar<ClickUpList>(`/space/${spaceId}/list`, {
      method: "POST",
      body: JSON.stringify(dados),
    });
  }

  // --- tags ----------------------------------------------------------------

  listarTags(spaceId: string) {
    return this.requisitar<{ tags: ClickUpTag[] }>(`/space/${spaceId}/tag`);
  }

  /**
   * A tag vai no **caminho**, não no corpo, e precisa já existir no espaço —
   * a API não cria tag por este endpoint.
   */
  adicionarTag(taskId: string, tag: string) {
    return this.requisitar<unknown>(
      `/task/${taskId}/tag/${encodeURIComponent(tag)}`,
      { method: "POST" },
    );
  }

  /** Tira a tag da tarefa; a tag continua existindo no espaço. */
  removerTag(taskId: string, tag: string) {
    return this.requisitar<unknown>(
      `/task/${taskId}/tag/${encodeURIComponent(tag)}`,
      { method: "DELETE" },
    );
  }

  // --- checklists ----------------------------------------------------------

  criarChecklist(taskId: string, name: string) {
    return this.requisitar<{ checklist: ClickUpChecklist }>(
      `/task/${taskId}/checklist`,
      { method: "POST", body: JSON.stringify({ name }) },
    );
  }

  adicionarItemChecklist(
    checklistId: string,
    dados: { name: string; assignee?: number; resolved?: boolean },
  ) {
    return this.requisitar<{ checklist: ClickUpChecklist }>(
      `/checklist/${checklistId}/checklist_item`,
      { method: "POST", body: JSON.stringify(dados) },
    );
  }

  /** O id do checklist entra no caminho junto com o do item. */
  atualizarItemChecklist(
    checklistId: string,
    itemId: string,
    dados: { name?: string; resolved?: boolean },
  ) {
    return this.requisitar<{ checklist: ClickUpChecklist }>(
      `/checklist/${checklistId}/checklist_item/${itemId}`,
      { method: "PUT", body: JSON.stringify(dados) },
    );
  }

  excluirItemChecklist(checklistId: string, itemId: string) {
    return this.requisitar<unknown>(
      `/checklist/${checklistId}/checklist_item/${itemId}`,
      { method: "DELETE" },
    );
  }

  // --- registro de tempo ---------------------------------------------------

  /**
   * O cronômetro é sempre do **dono do token** — a API não permite iniciar
   * tempo em nome de outra pessoa.
   */
  iniciarCronometro(
    teamId: string,
    dados: { tid: string; description?: string; billable?: boolean },
  ) {
    return this.requisitar<{ data: ClickUpRegistroDeTempo }>(
      `/team/${teamId}/time_entries/start`,
      { method: "POST", body: JSON.stringify(dados) },
    );
  }

  pararCronometro(teamId: string) {
    return this.requisitar<{ data: ClickUpRegistroDeTempo }>(
      `/team/${teamId}/time_entries/stop`,
      { method: "POST" },
    );
  }

  /** `start` e `duration` em milissegundos. */
  registrarTempo(
    teamId: string,
    dados: {
      tid: string;
      start: number;
      duration: number;
      description?: string;
      billable?: boolean;
    },
  ) {
    return this.requisitar<{ data: ClickUpRegistroDeTempo }>(
      `/team/${teamId}/time_entries`,
      { method: "POST", body: JSON.stringify(dados) },
    );
  }

  listarRegistrosDeTempo(
    teamId: string,
    opcoes: { taskId?: string; inicio?: number; fim?: number } = {},
  ) {
    const q = new URLSearchParams();
    if (opcoes.taskId) q.set("task_id", opcoes.taskId);
    if (opcoes.inicio) q.set("start_date", String(opcoes.inicio));
    if (opcoes.fim) q.set("end_date", String(opcoes.fim));

    const query = q.toString();
    return this.requisitar<{ data: ClickUpRegistroDeTempo[] }>(
      `/team/${teamId}/time_entries${query ? `?${query}` : ""}`,
    );
  }

  // --- relacionamentos -----------------------------------------------------

  /**
   * `depends_on`: esta tarefa espera a outra.
   * `dependency_of`: a outra espera esta.
   */
  definirDependencia(
    taskId: string,
    dados: { depends_on?: string; dependency_of?: string },
  ) {
    return this.requisitar<unknown>(`/task/${taskId}/dependency`, {
      method: "POST",
      body: JSON.stringify(dados),
    });
  }

  /** Vínculo simples entre duas tarefas — ambos os ids vão no caminho. */
  vincularTarefas(taskId: string, outraTarefaId: string) {
    return this.requisitar<{ task: ClickUpTarefa }>(
      `/task/${taskId}/link/${outraTarefaId}`,
      { method: "POST" },
    );
  }

  // --- campos personalizados -----------------------------------------------

  listarCamposPersonalizados(listId: string) {
    return this.requisitar<{ fields: ClickUpCampoPersonalizado[] }>(
      `/list/${listId}/field`,
    );
  }

  /** O valor vai em `{ value }`; o formato depende do tipo do campo. */
  definirCampoPersonalizado(taskId: string, fieldId: string, value: unknown) {
    return this.requisitar<unknown>(`/task/${taskId}/field/${fieldId}`, {
      method: "POST",
      body: JSON.stringify({ value }),
    });
  }
}
