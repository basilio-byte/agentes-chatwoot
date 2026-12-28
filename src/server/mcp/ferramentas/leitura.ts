import { z } from "zod";
import { db } from "@/lib/db";
import {
  IntegrationProvider,
  PrazoTipo,
  RunSource,
  RunStatus,
  SituacaoDaLacuna,
  TipoDeLacuna,
  UserRole,
} from "@/generated/prisma/enums";
import { ROTULO_DA_FONTE } from "@/lib/origens";
import { diaEmSaoPaulo } from "@/lib/tempo";
import { prepararContexto } from "@/server/agents/contexto";
import { lerCron } from "@/server/agenda/cron";
import { agregar, SEM_MODELO, type Fatia } from "@/server/consumo/agregacao";
import {
  montarWhere,
  TETO_DE_LINHAS,
  varrerPeriodo,
} from "@/server/consumo/consulta";
import {
  diasDoIntervalo,
  intervaloDoPeriodo,
  PERIODOS,
  type Periodo,
} from "@/server/consumo/periodo";
import { lerDetalheDaExecucao } from "@/server/execucoes/detalhe";
import { lerLacunas } from "@/server/lacunas/consulta";
import { lerLeva, levaPadrao } from "@/server/renovacao/consulta";
import { automatizaUnidade, diaDeEntrarEmRenovacao } from "@/server/renovacao/regras";
import { ultimasRodadas } from "@/server/renovacao/retrato";
import { CHAVE_DA_RODADA, ultimasPropagacoes } from "@/server/renovacao/propagar";
import { configDaRenovacao } from "@/server/renovacao/config";
import { ultimasRodadasDa } from "@/server/renovacao/rodadas";
import { CHAVE_DO_RESUMO as CHAVE_DO_AVISO_NO_CHAT } from "@/server/renovacao/avisar-no-chat";
import {
  ORDEM_DAS_SITUACOES,
  ROTULO_DA_SITUACAO,
  type SituacaoDaConferencia,
} from "@/server/renovacao/conferencia";
import { lerConferenciaDeDatas } from "@/server/renovacao/conferir-datas";
import { mesesDaComissao } from "@/server/renovacao/comissao";
import { lerComissao } from "@/server/renovacao/comissao-consulta";
import { ultimasRodadasDoAcompanhamento } from "@/server/acompanhamento/conferir";
import { lerConfigFollowup } from "@/server/followup-reserva/config";
import { candidatosAoFollowup } from "@/server/followup-reserva/conferir";
import { PROVIDER_FOLLOWUP } from "@/server/followup-reserva/regras";
import { lerConfigNps } from "@/server/nps/config";
import { lerConfigExtras } from "@/server/extras/config";
import { lerPedidosDeExtra } from "@/server/extras/consulta";
import { lerConfigDaLimpeza, PROVIDER_LIMPEZA } from "@/server/limpeza-do-contato/regras";
import { lerConfigDoLead, PROVIDER_LEAD } from "@/server/lead-no-crm/regras";
import {
  CHAVE_DA_RODADA as CHAVE_DA_RODADA_DA_RECONFERENCIA,
  ultimasReconferencias,
  ultimasRodadasDaReconferencia,
} from "@/server/validacao-de-contratos/conferir";
import { O_QUE_FORNECER, ROTULO_DO_TIPO } from "@/server/lacunas/regras";
import {
  listarIntegracoes,
  obterIntegracao,
} from "@/server/integrations/registry";
import {
  tokensAproximadosDaTool,
  toolsLiberadas,
} from "@/server/integrations/resolve";
import { conferirCitacoes } from "../citacoes";
import { contarMudancas, diffPorLinha, formatarDiff } from "../diff";
import { ferramenta, type FerramentaMcp } from "../executor";
import {
  arredondarUsd,
  quando,
  recortarTexto,
  recusar,
  responder,
  semSegredos,
  tokensAproximados,
} from "../formato";
import { carimbo, normalizarQuebras } from "../prompt";
import {
  acharAgente,
  agenteNaoEncontrado,
  campoAgente,
  localizarFerramenta,
  nomesDoCatalogo,
} from "./comum";

/**
 * Ferramentas de consulta. Nenhuma altera nada, e todas valem para Leitura.
 *
 * ⚠ Nada aqui devolve credencial, máscara de token ou secret — nem para o
 * Proprietário. O que o painel mostra só a quem pode ver fica no painel.
 */

/** Períodos que cabem num parâmetro só: `custom` exigiria duas datas. */
const PERIODOS_DO_MCP = PERIODOS.filter((p) => p !== "custom") as [
  Periodo,
  ...Periodo[],
];

const CONSULTA = { readOnlyHint: true } as const;

function contarEfetivas(
  vinculos: {
    enabled: boolean;
    allowedTools: string[];
    integration: { provider: IntegrationProvider; enabled: boolean };
  }[],
): number {
  let total = 0;
  for (const v of vinculos) {
    if (!v.enabled || !v.integration.enabled) continue;
    const definicao = obterIntegracao(v.integration.provider);
    if (definicao) total += toolsLiberadas(definicao, v.allowedTools).length;
  }
  return total;
}

const listarAgentes = ferramenta({
  name: "listar_agentes",
  title: "Listar agentes",
  description:
    "Lista os agentes com o estado de cada um: ligado, agente de entrada, arquivado, modelo, versão do prompt e quantas ferramentas ele enxerga de fato (ligadas nos dois níveis, depois da restrição). Comece por aqui: as outras ferramentas pedem a chave (key) do agente.",
  papel: UserRole.VIEWER,
  anotacoes: CONSULTA,
  entrada: z.strictObject({
    incluirArquivados: z.boolean().optional().describe("Padrão: falso."),
  }),
  async executar({ incluirArquivados }) {
    const agentes = await db.agent.findMany({
      where: incluirArquivados ? {} : { archivedAt: null },
      orderBy: [{ isEntry: "desc" }, { name: "asc" }],
      include: {
        versions: {
          orderBy: { version: "desc" },
          take: 1,
          select: { version: true },
        },
        trigger: { select: { enabled: true } },
        schedules: { select: { enabled: true } },
        integrations: {
          select: {
            enabled: true,
            allowedTools: true,
            integration: { select: { provider: true, enabled: true } },
          },
        },
      },
    });

    return responder({
      total: agentes.length,
      agentes: agentes.map((a) => ({
        key: a.key,
        id: a.id,
        nome: a.name,
        descricao: a.description,
        setor: a.setor,
        ligado: a.active,
        entrada: a.isEntry,
        arquivadoEm: quando(a.archivedAt),
        modelo: a.model,
        effort: a.effort,
        versaoDoPrompt: a.versions[0]?.version ?? null,
        caracteresDoPrompt: a.systemPrompt.length,
        // Sem descrição de roteamento o agente some do roster: nenhum colega
        // transfere para ele.
        colegasPodemTransferir: Boolean(a.routingDescription?.trim()),
        ferramentasEfetivas: contarEfetivas(a.integrations),
        gatilhoHttp: a.trigger
          ? a.trigger.enabled
            ? "ligado"
            : "desligado"
          : "não gerado",
        agendamentosLigados: a.schedules.filter((s) => s.enabled).length,
        atualizadoEm: quando(a.updatedAt),
      })),
    });
  },
});

const verAgente = ferramenta({
  name: "ver_agente",
  title: "Ver agente",
  description:
    "Tudo sobre um agente: prompt completo (com baseHash para alterar), modelo, ferramentas que ele enxerga de fato, integrações nos dois níveis, escopo de caixas, responsável padrão, gatilho, agendamentos e alertas do prompt (ferramentas citadas que não estão ligadas, nomes de parâmetro de outro sistema). Leia antes de propor qualquer alteração.",
  papel: UserRole.VIEWER,
  anotacoes: CONSULTA,
  entrada: z.strictObject({ agente: campoAgente }),
  async executar({ agente: termo }, ctx) {
    const agente = await acharAgente(termo);
    if (!agente) return agenteNaoEncontrado(termo);

    const [detalhes, configuradas, contexto] = await Promise.all([
      db.agent.findUniqueOrThrow({
        where: { id: agente.id },
        select: {
          owner: { select: { name: true } },
          updatedBy: { select: { name: true } },
          chatwootBot: { select: { botName: true, botId: true, accountId: true } },
          trigger: {
            select: {
              enabled: true,
              pausadoAutomaticamenteEm: true,
              pausadoAutomaticamenteMotivo: true,
            },
          },
          schedules: {
            orderBy: { createdAt: "asc" },
            select: { id: true, nome: true, cron: true, enabled: true },
          },
          versions: {
            orderBy: { version: "desc" },
            take: 1,
            select: { version: true },
          },
          integrations: {
            select: {
              enabled: true,
              allowedTools: true,
              integration: { select: { provider: true } },
            },
          },
        },
      }),
      db.integration.findMany({ select: { provider: true, enabled: true } }),
      // A mesma conta que o turno faz — ferramentas e modelo de verdade.
      prepararContexto(agente, RunSource.CHATWOOT),
    ]);

    const efetivas = new Set(contexto.resolvidas.keys());
    const citacoes = conferirCitacoes(
      normalizarQuebras(agente.systemPrompt),
      nomesDoCatalogo(),
      efetivas,
    );
    const temAlerta =
      citacoes.naoLigadas.length > 0 || citacoes.parametrosSuspeitos.length > 0;

    return responder({
      key: agente.key,
      id: agente.id,
      nome: agente.name,
      descricao: agente.description,
      setor: agente.setor,
      estado: {
        ligado: agente.active,
        entrada: agente.isEntry,
        arquivadoEm: quando(agente.archivedAt),
      },
      modelo: {
        slug: agente.model,
        noCatalogoDaOpenRouter: Boolean(contexto.modelo),
        aceitaFerramentas: contexto.modelo?.suportaTools ?? null,
        effort: agente.effort,
        maxTokens: agente.maxTokens,
        maxToolIterations: agente.maxToolIterations,
      },
      descricaoDeRoteamento: agente.routingDescription,
      // Nulo aqui quer dizer identidade institucional, nao "faltou configurar".
      persona: agente.persona ?? "(agente de atendimento da Seahub)",
      prompt: {
        versao: detalhes.versions[0]?.version ?? null,
        baseHash: carimbo(agente.systemPrompt),
        caracteres: agente.systemPrompt.length,
        texto: agente.systemPrompt,
      },
      ferramentasEfetivas: {
        vaoNaRequisicao: contexto.enviarFerramentas,
        ...(efetivas.size > 0 && !contexto.enviarFerramentas
          ? {
              motivo:
                "O modelo não aceita ferramentas: nenhuma vai na requisição, apesar de ligadas.",
            }
          : {}),
        nomes: [...efetivas].sort(),
      },
      alertasDoPrompt: temAlerta
        ? {
            ferramentasCitadasNaoLigadas: citacoes.naoLigadas,
            parametrosDeOutroSistema: citacoes.parametrosSuspeitos,
          }
        : null,
      integracoes: listarIntegracoes().map((definicao) => {
        const registro = configuradas.find(
          (i) => i.provider === definicao.provider,
        );
        const vinculo = detalhes.integrations.find(
          (v) => v.integration.provider === definicao.provider,
        );
        return {
          provider: definicao.provider,
          nome: definicao.label,
          ligadaGlobalmente: registro?.enabled ?? false,
          ligadaNoAgente: vinculo?.enabled ?? false,
          liberadas:
            vinculo && vinculo.allowedTools.length > 0
              ? vinculo.allowedTools
              : "todas",
          ferramentasNaIntegracao: definicao.tools.length,
        };
      }),
      escopo: {
        modoDeCaixa: agente.inboxMode,
        caixas: agente.inboxIds,
        contaChatwoot: detalhes.chatwootBot?.accountId ?? "herda a de Integrações",
        minutosDeEspera: agente.fallbackMinutos,
        responsavelPadrao: agente.fallbackAtendente,
      },
      canal: detalhes.chatwootBot
        ? { bot: detalhes.chatwootBot.botName, botId: detalhes.chatwootBot.botId }
        : "sem bot próprio (atende por transferência)",
      transferenciaParaPessoa: {
        habilitada: agente.handoffEnabled,
        timeDoChatwoot: agente.handoffTeamId,
      },
      gatilhoHttp: detalhes.trigger
        ? {
            ligado: detalhes.trigger.enabled,
            pausadoAutomaticamente: detalhes.trigger.pausadoAutomaticamenteMotivo
              ? {
                  em: quando(detalhes.trigger.pausadoAutomaticamenteEm),
                  motivo: detalhes.trigger.pausadoAutomaticamenteMotivo,
                }
              : null,
          }
        : "não gerado",
      agendamentos: detalhes.schedules.map((s) => ({
        id: s.id,
        nome: s.nome,
        cron: s.cron,
        ligado: s.enabled,
      })),
      dono: detalhes.owner?.name ?? null,
      ultimaAlteracao: {
        por: detalhes.updatedBy?.name ?? null,
        em: quando(agente.updatedAt),
      },
      links: {
        painel: `${ctx.baseUrl}/agentes/${agente.id}`,
        mesa: `${ctx.baseUrl}/mesa/${agente.key}`,
      },
    });
  },
});

const verRegrasInjetadas = ferramenta({
  name: "ver_regras_injetadas",
  title: "Ver regras injetadas",
  description:
    "Mostra o que o sistema soma ao prompt do agente em todo turno — os documentos de apoio vinculados a ele, as Regras da Casa (que vencem o prompt em conflito) e a lista de colegas para quem ele pode transferir — exatamente como o agente recebe, calculado pela mesma função do turno. A cauda das regras muda com a origem do turno. Use antes de reescrever um prompt, para não escrever nada que as contradiga nem repetir o que um documento já diz.",
  papel: UserRole.VIEWER,
  anotacoes: CONSULTA,
  entrada: z.strictObject({
    agente: campoAgente,
    origem: z
      .enum(RunSource)
      .optional()
      .describe(
        "De onde vem o turno: CHATWOOT (padrão), PLAYGROUND, TRIGGER, SCHEDULE ou MESA.",
      ),
    caixa: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        "Id da caixa de entrada do Chatwoot. Filtra os colegas como no atendimento real; sem ela, aparecem todos.",
      ),
    incluirPromptCompleto: z
      .boolean()
      .optional()
      .describe("Padrão falso. Verdadeiro devolve também o texto final concatenado."),
  }),
  async executar({ agente: termo, origem, caixa, incluirPromptCompleto }) {
    const agente = await acharAgente(termo);
    if (!agente) return agenteNaoEncontrado(termo);

    const fonte = origem ?? RunSource.CHATWOOT;
    const contexto = await prepararContexto(agente, fonte, caixa ?? null);

    return responder({
      agente: agente.key,
      origem: `${fonte} (${ROTULO_DA_FONTE[fonte]})`,
      ordem:
        "prompt do operador → documentos de apoio → Regras da Casa → colegas. As regras falam das 'instruções acima', que são o prompt do operador e os documentos.",
      observacao:
        "Repetir uma regra no prompt não quebra nada — manter as regras visíveis no campo de prompt é decisão da casa. Contradizê-las, sim: em conflito, o bloco injetado vence. Os documentos de apoio são escritos pela equipe na tela Documentos e valem como instrução do operador.",
      tokensAproximados: {
        promptDoOperador: tokensAproximados(contexto.partes.operador),
        documentosDeApoio: tokensAproximados(contexto.partes.documentos),
        regrasDaCasa: tokensAproximados(contexto.partes.conduta),
        colegas: tokensAproximados(contexto.partes.colegas),
      },
      // O texto pode passar de cem mil caracteres: aqui só se diz que existe, e
      // ele inteiro vem em `promptCompleto`, no lugar exato em que o agente o lê.
      documentosDeApoio: contexto.partes.documentos
        ? {
            caracteres: contexto.partes.documentos.length,
            texto: incluirPromptCompleto
              ? "dentro de promptCompleto, entre '--- DOCUMENTOS DE APOIO ---' e '--- FIM DOS DOCUMENTOS ---'"
              : "não incluído — peça incluirPromptCompleto: true para ler",
          }
        : null,
      regrasDaCasa: contexto.partes.conduta.trim(),
      colegas: contexto.partes.colegas.trim() || null,
      ...(incluirPromptCompleto ? { promptCompleto: contexto.systemPrompt } : {}),
    });
  },
});

const verFerramenta = ferramenta({
  name: "ver_ferramenta",
  title: "Ver ferramenta",
  description:
    "Descrição e parâmetros exatos (JSON Schema) de uma ferramenta que os agentes usam, se ela escreve em sistema externo, quanto pesa no prompt e quais agentes a têm liberada. Use para escrever prompt com os nomes de parâmetro certos: nome diferente é descartado em silêncio quando o agente chama a ferramenta.",
  papel: UserRole.VIEWER,
  anotacoes: CONSULTA,
  entrada: z.strictObject({
    nome: z
      .string()
      .trim()
      .min(1)
      .describe("Nome exato, ex.: clickup_criar_tarefa."),
  }),
  async executar({ nome }) {
    const achada = localizarFerramenta(nome);
    if (!achada) {
      const todas = [...nomesDoCatalogo()].sort();
      const prefixo = `${nome.split("_")[0]}_`;
      const parecidas = todas.filter((n) => n.startsWith(prefixo));
      return recusar(`Não existe ferramenta "${nome}".`, {
        ferramentas: parecidas.length > 0 ? parecidas : todas,
      });
    }

    const { definicao, integracao } = achada;
    const parametros = z.toJSONSchema(definicao.inputSchema, {
      io: "input",
    }) as Record<string, unknown>;
    delete parametros.$schema;

    const [registro, vinculos] = await Promise.all([
      db.integration.findUnique({
        where: { provider: integracao.provider },
        select: { enabled: true },
      }),
      db.agentIntegration.findMany({
        where: {
          enabled: true,
          integration: { provider: integracao.provider },
          agent: { archivedAt: null },
        },
        select: {
          allowedTools: true,
          agent: { select: { key: true, name: true, active: true } },
        },
      }),
    ]);

    return responder({
      nome: definicao.name,
      integracao: integracao.provider,
      categoria: definicao.categoria ?? null,
      escreveEmSistemaExterno: Boolean(definicao.requiresConfirmation),
      tokensPorMensagem: tokensAproximadosDaTool(definicao),
      descricao: definicao.description,
      parametros,
      atencao:
        "Parâmetro com nome fora de 'parametros' é descartado em silêncio quando o agente chama a ferramenta: a chamada 'dá certo' sem aplicar aquilo. No prompt, use exatamente estes nomes.",
      integracaoLigadaGlobalmente: registro?.enabled ?? false,
      agentesComElaLiberada: vinculos
        .filter(
          (v) =>
            v.allowedTools.length === 0 ||
            v.allowedTools.includes(definicao.name),
        )
        .map((v) => ({
          key: v.agent.key,
          nome: v.agent.name,
          agenteLigado: v.agent.active,
        })),
    });
  },
});

const listarIntegracoesMcp = ferramenta({
  name: "listar_integracoes",
  title: "Listar integrações",
  description:
    "Lista as integrações (Chatwoot, ClickUp, Conexa, ZapSign, OpenAI/leitura de mídia, Documentos, Google) com o toggle global, se há credencial cadastrada (sim ou não — o conteúdo nunca), o último teste de conexão e quais agentes as têm ligadas.",
  papel: UserRole.VIEWER,
  anotacoes: CONSULTA,
  entrada: z.strictObject({}),
  async executar() {
    const registros = await db.integration.findMany({
      select: {
        provider: true,
        enabled: true,
        status: true,
        lastCheckedAt: true,
        lastError: true,
        credential: { select: { rotatedAt: true } },
        agents: {
          where: { enabled: true, agent: { archivedAt: null } },
          select: { agent: { select: { key: true } } },
        },
      },
    });

    return responder({
      integracoes: listarIntegracoes().map((definicao) => {
        const r = registros.find((x) => x.provider === definicao.provider);
        return {
          provider: definicao.provider,
          nome: definicao.label,
          descricao: definicao.descricao,
          configurada: Boolean(r),
          ligadaGlobalmente: r?.enabled ?? false,
          credencial: definicao.credentialLabel
            ? r?.credential
              ? "cadastrada"
              : "falta cadastrar (só o Proprietário, pelo painel)"
            : "não usa",
          ultimoTeste: r?.lastCheckedAt
            ? { em: quando(r.lastCheckedAt), status: r.status, erro: r.lastError }
            : null,
          ferramentas: definicao.tools.length,
          agentesComElaLigada: r?.agents.map((v) => v.agent.key) ?? [],
        };
      }),
    });
  },
});

const verIntegracao = ferramenta({
  name: "ver_integracao",
  title: "Ver integração",
  description:
    "Detalhe de uma integração: configuração não sensível, ferramentas (nome, categoria, se escreve, peso no prompt) e o estado dela em cada agente — ligada ou não e quais ferramentas liberadas. Credenciais nunca aparecem.",
  papel: UserRole.VIEWER,
  anotacoes: CONSULTA,
  entrada: z.strictObject({ provider: z.enum(IntegrationProvider) }),
  async executar({ provider }) {
    const definicao = obterIntegracao(provider);
    if (!definicao) return recusar("Esta integração não tem implementação no sistema.");

    const [registro, agentes] = await Promise.all([
      db.integration.findUnique({
        where: { provider },
        select: {
          enabled: true,
          config: true,
          status: true,
          lastCheckedAt: true,
          lastError: true,
          credential: { select: { rotatedAt: true } },
        },
      }),
      db.agent.findMany({
        where: { archivedAt: null },
        orderBy: { name: "asc" },
        select: {
          key: true,
          name: true,
          active: true,
          integrations: {
            where: { integration: { provider } },
            select: { enabled: true, allowedTools: true },
          },
        },
      }),
    ]);

    return responder({
      provider,
      nome: definicao.label,
      descricao: definicao.descricao,
      configurada: Boolean(registro),
      ligadaGlobalmente: registro?.enabled ?? false,
      credencial: definicao.credentialLabel
        ? registro?.credential
          ? `cadastrada (trocada em ${quando(registro.credential.rotatedAt)})`
          : "falta cadastrar (só o Proprietário, pelo painel)"
        : "não usa",
      configuracao: registro ? semSegredos(registro.config) : null,
      ultimoTeste: registro?.lastCheckedAt
        ? {
            em: quando(registro.lastCheckedAt),
            status: registro.status,
            erro: registro.lastError,
          }
        : null,
      ferramentas: definicao.tools.map((t) => ({
        nome: t.name,
        categoria: t.categoria ?? null,
        escreve: Boolean(t.requiresConfirmation),
        tokens: tokensAproximadosDaTool(t),
      })),
      porAgente: agentes.map((a) => {
        const vinculo = a.integrations[0];
        return {
          key: a.key,
          nome: a.name,
          agenteLigado: a.active,
          ligadaNoAgente: vinculo?.enabled ?? false,
          liberadas:
            vinculo && vinculo.allowedTools.length > 0
              ? vinculo.allowedTools
              : "todas",
        };
      }),
    });
  },
});

const listarExecucoes = ferramenta({
  name: "listar_execucoes",
  title: "Listar execuções",
  description:
    "Execuções recentes (cada turno de um agente), da mais nova para a mais antiga: status, origem, modelo, custo, tokens, ferramentas chamadas e o começo da entrada, da resposta e do erro. Para o conteúdo inteiro de uma, use ver_execucao.",
  papel: UserRole.VIEWER,
  anotacoes: CONSULTA,
  entrada: z.strictObject({
    agente: campoAgente.optional(),
    status: z.enum(RunStatus).optional(),
    origem: z.enum(RunSource).optional(),
    periodo: z.enum(PERIODOS_DO_MCP).optional().describe("Padrão: qualquer data."),
    limite: z
      .number()
      .int()
      .min(1)
      .max(100)
      .optional()
      .describe("Padrão 20, máximo 100."),
  }),
  async executar({ agente: termo, status, origem, periodo, limite }) {
    let agentId: string | null = null;
    if (termo) {
      const agente = await acharAgente(termo);
      if (!agente) return agenteNaoEncontrado(termo);
      agentId = agente.id;
    }

    const execucoes = await db.agentRun.findMany({
      where: {
        ...montarWhere({
          intervalo: intervaloDoPeriodo(periodo ?? "tudo"),
          agentId,
          model: null,
          source: origem ?? null,
        }),
        ...(status ? { status } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: limite ?? 20,
      // ⚠ Select explícito: sem ele viria `messages`, a conversa inteira
      // mandada ao modelo — megabytes por linha.
      select: {
        id: true,
        status: true,
        source: true,
        model: true,
        createdAt: true,
        latencyMs: true,
        costUsd: true,
        inputTokens: true,
        outputTokens: true,
        input: true,
        output: true,
        error: true,
        agent: { select: { key: true } },
        conversation: { select: { chatwootConversationId: true } },
        toolCalls: {
          orderBy: { createdAt: "asc" },
          select: { toolName: true, isError: true },
        },
      },
    });

    return responder({
      quantidade: execucoes.length,
      execucoes: execucoes.map((e) => ({
        id: e.id,
        agente: e.agent.key,
        status: e.status,
        origem: e.source,
        modelo: e.model,
        em: quando(e.createdAt),
        latenciaMs: e.latencyMs,
        custoUsd: arredondarUsd(Number(e.costUsd ?? 0)),
        tokens: { entrada: e.inputTokens, saida: e.outputTokens },
        conversaNoChatwoot: e.conversation?.chatwootConversationId ?? null,
        entrada: recortarTexto(e.input, 280),
        resposta: recortarTexto(e.output, 280),
        erro: recortarTexto(e.error, 400),
        ferramentas: e.toolCalls.map((t) =>
          t.isError ? `${t.toolName} (erro)` : t.toolName,
        ),
      })),
    });
  },
});

const verExecucao = ferramenta({
  name: "ver_execucao",
  title: "Ver execução",
  description:
    "Uma execução inteira: entrada, resposta, erro, e cada ferramenta chamada com os parâmetros que recebeu e o que devolveu — é o que responde 'por que o agente fez isso?'. Blocos muito grandes vêm cortados, e o corte é dito.",
  papel: UserRole.VIEWER,
  anotacoes: CONSULTA,
  entrada: z.strictObject({
    id: z.string().trim().min(1),
    incluirTranscricao: z
      .boolean()
      .optional()
      .describe(
        "Padrão falso. A transcrição enviada ao modelo repete o system prompt inteiro e costuma ser longa.",
      ),
  }),
  async executar({ id, incluirTranscricao }) {
    const [resumo, detalhe] = await Promise.all([
      db.agentRun.findUnique({
        where: { id },
        select: {
          status: true,
          source: true,
          model: true,
          createdAt: true,
          latencyMs: true,
          costUsd: true,
          agent: { select: { key: true, name: true } },
        },
      }),
      lerDetalheDaExecucao(id),
    ]);
    if (!resumo || !detalhe) return recusar("Execução não encontrada.");

    const houveCorte =
      detalhe.transcricaoCortada ||
      detalhe.omitidas.toolCalls > 0 ||
      detalhe.omitidas.mensagens > 0;

    return responder({
      id,
      agente: { key: resumo.agent.key, nome: resumo.agent.name },
      status: resumo.status,
      origem: resumo.source,
      modelo: resumo.model,
      em: quando(resumo.createdAt),
      terminouEm: quando(detalhe.finishedAt),
      latenciaMs: resumo.latencyMs,
      custoUsd: arredondarUsd(Number(resumo.costUsd ?? 0)),
      iteracoes: detalhe.iterations,
      tokens: {
        entrada: detalhe.inputTokens,
        saida: detalhe.outputTokens,
        lidosDoCache: detalhe.cacheReadTokens,
      },
      conversa: detalhe.conversa
        ? {
            noChatwoot: detalhe.conversa.chatwootConversationId,
            contato: detalhe.conversa.contactName,
          }
        : null,
      entrada: detalhe.input,
      resposta: detalhe.output,
      erro: detalhe.error,
      ferramentas: detalhe.toolCalls.map((t) => ({
        nome: t.toolName,
        erro: t.isError,
        duracaoMs: t.durationMs,
        parametros: t.input,
        retorno: t.output,
      })),
      ...(incluirTranscricao ? { transcricao: detalhe.mensagens } : {}),
      cortes: houveCorte
        ? {
            algumBlocoCortado: detalhe.transcricaoCortada,
            deixadasDeFora: detalhe.omitidas,
          }
        : null,
    });
  },
});

const listarVersoes = ferramenta({
  name: "listar_versoes",
  title: "Listar versões do prompt",
  description:
    "Histórico de versões de um agente (uma nova a cada mudança de prompt, modelo ou effort), da mais nova para a mais antiga, com quem fez, quando, a nota e qual está vigente.",
  papel: UserRole.VIEWER,
  anotacoes: CONSULTA,
  entrada: z.strictObject({
    agente: campoAgente,
    limite: z.number().int().min(1).max(50).optional().describe("Padrão 20."),
  }),
  async executar({ agente: termo, limite }) {
    const agente = await acharAgente(termo);
    if (!agente) return agenteNaoEncontrado(termo);

    const versoes = await db.agentVersion.findMany({
      where: { agentId: agente.id },
      orderBy: { version: "desc" },
      take: limite ?? 20,
      select: {
        version: true,
        model: true,
        effort: true,
        note: true,
        createdAt: true,
        systemPrompt: true,
        createdBy: { select: { name: true } },
      },
    });

    return responder({
      agente: agente.key,
      versoes: versoes.map((v) => ({
        versao: v.version,
        modelo: v.model,
        effort: v.effort,
        nota: v.note,
        por: v.createdBy?.name ?? null,
        em: quando(v.createdAt),
        caracteres: v.systemPrompt.length,
        vigente:
          v.systemPrompt === agente.systemPrompt &&
          v.model === agente.model &&
          v.effort === agente.effort,
      })),
    });
  },
});

const verVersao = ferramenta({
  name: "ver_versao",
  title: "Ver versão do prompt",
  description:
    'O prompt de uma versão antiga, e opcionalmente o diff dela contra outra versão ou contra o prompt atual. Para voltar a uma versão, use propor_alteracao_de_prompt com novoPrompt igual ao texto dela — com compararCom "atual", o diff aqui já é o que mudaria.',
  papel: UserRole.VIEWER,
  anotacoes: CONSULTA,
  entrada: z.strictObject({
    agente: campoAgente,
    versao: z.number().int().min(1),
    compararCom: z
      .union([z.number().int().min(1), z.literal("atual")])
      .optional()
      .describe(
        'Outra versão, ou "atual". O diff vai de compararCom (antes) para versao (depois).',
      ),
  }),
  async executar({ agente: termo, versao, compararCom }) {
    const agente = await acharAgente(termo);
    if (!agente) return agenteNaoEncontrado(termo);

    const buscar = (numero: number) =>
      db.agentVersion.findUnique({
        where: { agentId_version: { agentId: agente.id, version: numero } },
        select: {
          version: true,
          model: true,
          effort: true,
          note: true,
          createdAt: true,
          systemPrompt: true,
          createdBy: { select: { name: true } },
        },
      });

    const alvo = await buscar(versao);
    if (!alvo) return recusar(`O agente ${agente.key} não tem a versão ${versao}.`);

    let comparacao = null;
    if (compararCom !== undefined) {
      let antes: string;
      let rotulo: string;
      if (compararCom === "atual") {
        antes = agente.systemPrompt;
        rotulo = "prompt atual";
      } else {
        const outra = await buscar(compararCom);
        if (!outra) {
          return recusar(`O agente ${agente.key} não tem a versão ${compararCom}.`);
        }
        antes = outra.systemPrompt;
        rotulo = `versão ${compararCom}`;
      }
      const linhas = diffPorLinha(
        normalizarQuebras(antes),
        normalizarQuebras(alvo.systemPrompt),
      );
      comparacao = {
        de: rotulo,
        para: `versão ${versao}`,
        ...contarMudancas(linhas),
        diff: formatarDiff(linhas) || "(nenhuma diferença)",
      };
    }

    return responder({
      agente: agente.key,
      versao: alvo.version,
      modelo: alvo.model,
      effort: alvo.effort,
      nota: alvo.note,
      por: alvo.createdBy?.name ?? null,
      em: quando(alvo.createdAt),
      comparacao,
      prompt: alvo.systemPrompt,
    });
  },
});

const listarAgendamentos = ferramenta({
  name: "listar_agendamentos",
  title: "Listar agendamentos",
  description:
    "Agendamentos (o agente roda sozinho na hora marcada, sem cliente): frequência, instrução, se está ligado, as próximas execuções no horário de São Paulo, o último resultado e pausas automáticas por falha. Agendamento não fala no WhatsApp — só age pelas ferramentas do agente.",
  papel: UserRole.VIEWER,
  anotacoes: CONSULTA,
  entrada: z.strictObject({ agente: campoAgente.optional() }),
  async executar({ agente: termo }) {
    let agentId: string | undefined;
    if (termo) {
      const agente = await acharAgente(termo);
      if (!agente) return agenteNaoEncontrado(termo);
      agentId = agente.id;
    }

    const linhas = await db.agentSchedule.findMany({
      where: agentId ? { agentId } : {},
      orderBy: [{ agentId: "asc" }, { createdAt: "asc" }],
      include: {
        agent: { select: { key: true, active: true, archivedAt: true } },
      },
    });

    return responder({
      quantidade: linhas.length,
      agendamentos: linhas.map((l) => {
        const leitura = lerCron(l.cron, 3);
        return {
          id: l.id,
          agente: l.agent.key,
          agenteAtivo: l.agent.active && !l.agent.archivedAt,
          nome: l.nome,
          cron: l.cron,
          instrucao: l.instrucao,
          ligado: l.enabled,
          toleranciaMinutos: l.toleranciaMinutos,
          proximas:
            leitura.valida && l.enabled ? leitura.proximas.map((d) => quando(d)) : [],
          erroNaFrequencia: leitura.valida ? null : leitura.erro,
          ultimaExecucao: l.ultimaExecucaoEm
            ? {
                em: quando(l.ultimaExecucaoEm),
                resultado: l.ultimoResultado,
                detalhe: l.ultimoDetalhe,
              }
            : null,
          falhasConsecutivas: l.falhasConsecutivas,
          pausadoAutomaticamente: l.pausadoAutomaticamenteMotivo
            ? {
                em: quando(l.pausadoAutomaticamenteEm),
                motivo: l.pausadoAutomaticamenteMotivo,
              }
            : null,
        };
      }),
    });
  },
});

const resumoDeConsumo = ferramenta({
  name: "resumo_de_consumo",
  title: "Resumo de consumo",
  description:
    "Quanto os agentes custaram num período, por agente, por modelo e por origem — o custo real cobrado pela OpenRouter, em dólar, conferível com a fatura. Não inclui a leitura de mídia (OpenAI, fatura separada). Execuções com erro continuam no custo.",
  papel: UserRole.VIEWER,
  anotacoes: CONSULTA,
  entrada: z.strictObject({
    periodo: z.enum(PERIODOS_DO_MCP).optional().describe("Padrão 30d."),
    agente: campoAgente.optional(),
    origem: z.enum(RunSource).optional(),
    porDia: z
      .boolean()
      .optional()
      .describe("Padrão falso. Verdadeiro inclui a série diária."),
  }),
  async executar({ periodo, agente: termo, origem, porDia }) {
    let agentId: string | null = null;
    if (termo) {
      const agente = await acharAgente(termo);
      if (!agente) return agenteNaoEncontrado(termo);
      agentId = agente.id;
    }

    const intervalo = intervaloDoPeriodo(periodo ?? "30d");
    const resultado = await varrerPeriodo({
      intervalo,
      agentId,
      model: null,
      source: origem ?? null,
    });

    // Total pela metade que parece certo é o pior desfecho numa apuração.
    if (resultado.excedeu) {
      return recusar(
        `O período tem ${resultado.total} execuções, acima do teto de ${TETO_DE_LINHAS} que a apuração soma de uma vez. Escolha um período menor ou filtre por agente.`,
      );
    }

    const { linhas } = resultado;
    const primeiroDia = linhas[0] ? diaEmSaoPaulo(linhas[0].createdAt) : null;
    const apuracao = agregar(
      linhas,
      porDia ? diasDoIntervalo(intervalo, primeiroDia) : [],
    );

    const chaves = new Map(
      (await db.agent.findMany({ select: { id: true, key: true } })).map((a) => [
        a.id,
        a.key,
      ]),
    );

    const fatia = (rotular: (chave: string) => string) => (f: Fatia) => ({
      nome: rotular(f.chave),
      custoUsd: arredondarUsd(f.custoUsd),
      parcela: `${(f.parcela * 100).toFixed(1)}%`,
      execucoes: f.execucoes,
      erros: f.erros,
      tokens: f.tokens,
    });

    const t = apuracao.totais;
    return responder({
      periodo: intervalo.rotulo,
      totais: {
        custoUsd: arredondarUsd(t.custoUsd),
        execucoes: t.execucoes,
        erros: t.erros,
        atendimentos: t.conversas,
        custoPorAtendimentoUsd:
          t.custoPorConversa == null ? null : arredondarUsd(t.custoPorConversa),
        custoMedioPorExecucaoUsd: arredondarUsd(t.custoMedioPorExecucao),
        tokens: {
          entrada: t.tokensEntrada,
          saida: t.tokensSaida,
          lidosDoCache: t.tokensCache,
        },
        latenciaMediaMs: t.latenciaMediaMs,
      },
      porAgente: apuracao.porAgente.map(
        fatia((chave) => chaves.get(chave) ?? "agente excluído"),
      ),
      porModelo: apuracao.porModelo.map(
        fatia((chave) => (chave === SEM_MODELO ? "sem modelo registrado" : chave)),
      ),
      porOrigem: apuracao.porFonte.map(
        fatia((chave) => ROTULO_DA_FONTE[chave as RunSource] ?? chave),
      ),
      ...(porDia ? { porDia: apuracao.porDia } : {}),
    });
  },
});

const listarLacunasDosAgentes = ferramenta({
  name: "listar_lacunas_dos_agentes",
  title: "Listar lacunas dos agentes",
  description:
    "O relatório de lacunas: cada vez que um agente passou o atendimento a uma pessoa por NÃO conseguir resolver sozinho — por falta de instrução, de ferramenta ou por não ter entendido o pedido —, com o que o agente diz que faltou. É o insumo para melhorar prompts e ferramentas. Devolve os totais por tipo, por agente e por situação. Por padrão traz as ABERTAS (a fila), da mais recente para a mais antiga; `situacao: resolvidas` traz o Histórico — o que foi feito (`resolucao`), quem resolveu e as duas datas —, e `todas` traz as duas. Não existe exclusão: lacuna tratada é resolvida, e resolver e reabrir são do painel. Passagens a pedido do cliente ou por regra do negócio não entram. Para a conversa completa, use ver_execucao com a execução da lacuna.",
  papel: UserRole.VIEWER,
  anotacoes: CONSULTA,
  entrada: z.strictObject({
    agente: campoAgente.optional(),
    tipo: z.enum(TipoDeLacuna).optional(),
    situacao: z
      .enum(["abertas", "resolvidas", "todas"])
      .optional()
      .describe("Padrão: abertas (a fila). `resolvidas` é o Histórico."),
    periodo: z.enum(PERIODOS_DO_MCP).optional().describe("Padrão: qualquer data."),
    limite: z
      .number()
      .int()
      .min(1)
      .max(100)
      .optional()
      .describe("Padrão 30, máximo 100."),
  }),
  async executar({ agente: termo, tipo, situacao, periodo, limite }) {
    let agentId: string | null = null;
    if (termo) {
      const agente = await acharAgente(termo);
      if (!agente) return agenteNaoEncontrado(termo);
      agentId = agente.id;
    }

    const intervalo = intervaloDoPeriodo(periodo ?? "tudo");
    const quais = situacao ?? "abertas";
    const resumo = await lerLacunas(
      {
        intervalo,
        agentId,
        tipo: tipo ?? null,
        situacao:
          quais === "todas"
            ? null
            : quais === "resolvidas"
              ? SituacaoDaLacuna.RESOLVIDA
              : SituacaoDaLacuna.ABERTA,
      },
      limite ?? 30,
    );

    return responder({
      periodo: intervalo.rotulo,
      situacao: quais,
      total: resumo.total,
      mostrando: resumo.itens.length,
      // Sem o filtro de situação, para saber o tamanho da outra lista sem outra chamada.
      porSituacao: {
        abertas: resumo.porSituacao[SituacaoDaLacuna.ABERTA],
        resolvidas: resumo.porSituacao[SituacaoDaLacuna.RESOLVIDA],
      },
      porTipo: Object.fromEntries(
        Object.values(TipoDeLacuna).map((t) => [
          t,
          { rotulo: ROTULO_DO_TIPO[t], quantidade: resumo.porTipo[t], oQueFornecer: O_QUE_FORNECER[t] },
        ]),
      ),
      porAgente: resumo.porAgente.map((a) => ({ agente: a.chave, quantidade: a.total })),
      lacunas: resumo.itens.map((l) => ({
        id: l.id,
        agente: l.agente.chave,
        tipo: l.tipo,
        situacao: l.situacao === SituacaoDaLacuna.RESOLVIDA ? "resolvida" : "aberta",
        abertaEm: quando(l.criadaEm),
        oQueFaltou: l.oQueFaltou,
        motivoDaPassagem: l.motivo,
        conversaNoChatwoot: l.chatwootConversationId,
        execucao: l.runId,
        ...(l.situacao === SituacaoDaLacuna.RESOLVIDA
          ? {
              resolvidaEm: l.resolvidaEm ? quando(l.resolvidaEm) : null,
              resolvidaPor: l.resolvidaPor,
              resolucao: l.resolucao,
            }
          : {}),
      })),
    });
  },
});

const verLevaDeRenovacao = ferramenta({
  name: "ver_leva_de_renovacao",
  title: "Ver a leva de renovação do mês",
  description:
    "Os contratos cuja FIDELIDADE no Conexa vence no mês pedido — a leva que a equipe renova —, com valor anterior, valor de agora, diferença por mês, último reajuste (índice e percentual) e o status da tarefa no ClickUp. Traz também os que já venceram e continuam ativos, e as tarefas que estão num status de renovação sem contrato correspondente. Os contratos vêm da leitura diária gravada no banco, não do Conexa ao vivo: `lidoEm` diz de quando é o retrato. É a mesma leitura da tela /renovacoes. `rodadas` é o desfecho da leitura do Conexa e `propagacoes`, o da escrita no ClickUp depois do lote de reajuste (com o que foi olhado e não escrito, e por quê). `automacao` diz o que da renovação automática está ligado (mover para notificação, fechar no pagamento, avançar datas, WhatsApp ao cliente ONE, aviso no Google Chat do financeiro) e `notificacoes`, `avancosDeStatus`, `pagamentos`, `datas`, `whatsappAoClienteOne` e `avisosNoChat` trazem o desfecho de cada parte. Cada contrato traz a `unidade` do Conexa (3 Seahub, 4 Seatech, 5 One); a One é só leitura — fica fora das escritas automáticas e de `deviamEstarNoFluxo` (contada em `foraDaAutomacaoSemTarefa`). A conferência das datas da base inteira está em ver_conferencia_de_datas.",
  papel: UserRole.VIEWER,
  anotacoes: CONSULTA,
  entrada: z.strictObject({
    mes: z
      .string()
      .regex(/^\d{4}-\d{2}$/, "Use AAAA-MM.")
      .optional()
      .describe("Padrão: o mês que vem, que é a leva em jogo."),
    limite: z
      .number()
      .int()
      .min(1)
      .max(200)
      .optional()
      .describe("Quantas linhas de cada bloco devolver. Padrão 50."),
  }),
  async executar({ mes, limite }) {
    const [leva, rodadas, propagacoes, automacao, notificacoes, avancos, pagamentos, datas, mensagens, avisosNoChat] =
      await Promise.all([
        lerLeva(mes ?? levaPadrao()),
        ultimasRodadas(3),
        ultimasPropagacoes(3),
        configDaRenovacao(),
        ultimasRodadasDa("notificacao"),
        ultimasRodadasDa("avanco"),
        ultimasRodadasDa("pagamento"),
        ultimasRodadasDa("datas"),
        ultimasRodadasDa("mensagens"),
        ultimasRodadasDa(CHAVE_DO_AVISO_NO_CHAT),
      ]);
    const rodadaDe = (r: {
      externalId: string;
      resultado: string | null;
      detalhe: string | null;
      processedAt: Date | null;
    }) => ({
      dia: r.externalId.slice(r.externalId.indexOf(":") + 1),
      resultado: r.resultado,
      detalhe: r.detalhe,
      em: r.processedAt ? quando(r.processedAt) : null,
    });
    const teto = limite ?? 50;
    const hojeEmSP = diaEmSaoPaulo(new Date());

    // Dinheiro arredondado: a divisão por 12 do plano anual devolve dízima
    // (3.980000000000004), e número assim na saída se lê como precisão falsa.
    const dinheiro = (n: number | null) => (n == null ? null : Math.round(n * 100) / 100);

    const linha = (l: (typeof leva.linhas)[number]) => ({
      contrato: l.contratoId,
      cliente: l.clienteId,
      nome: l.nome,
      unidade: l.unidade,
      plano: l.plano,
      fidelidade: l.fidelidade,
      valorAnterior: dinheiro(l.anterior?.valor ?? null),
      origemDoValorAnterior: l.anterior?.origem ?? null,
      valor: dinheiro(l.valor),
      diferencaPorMes: dinheiro(l.diferenca),
      reajuste: l.reajusteEm
        ? { em: l.reajusteEm, indice: l.reajusteIndice, percentual: l.reajustePct }
        : null,
      statusNoClickUp: l.tarefa?.status ?? null,
      tarefa: l.tarefa?.id ?? null,
      // Tarefas do cliente que não ficaram com este contrato nem com outro da
      // leva (cada tarefa é o contrato de um produto, e o casamento é por
      // valor e data de reajuste).
      outrasTarefasDoMesmoCliente: l.outrasTarefas || undefined,
      semTarefaPorque: l.motivoSemTarefa ?? undefined,
    });

    return responder({
      leva: leva.mes,
      lidoEm: leva.lidoEm ? quando(leva.lidoEm) : null,
      aviso: leva.lidoEm
        ? undefined
        : "A rodada diária ainda não leu os contratos do Conexa — por isso a leva está vazia.",
      totais: {
        naLeva: leva.linhas.length,
        jaReajustados: leva.linhas.filter((l) => l.reajusteEm).length,
        // Quem já passou do D-30 e não tem tarefa: é o que pede ação. Quem
        // ainda não chegou ao D-30 não devia mesmo estar no fluxo.
        // A One (5) fica fora das duas contas: as tarefas dela ainda levam o
        // número do Conexa antigo, e contá-las seria alarme falso todo mês.
        deviamEstarNoFluxo: leva.linhas.filter(
          (l) =>
            !l.tarefa &&
            automatizaUnidade(l.unidade) &&
            l.fidelidade &&
            diaDeEntrarEmRenovacao(l.fidelidade) <= hojeEmSP,
        ).length,
        aindaNaoChegaramAoD30: leva.linhas.filter(
          (l) =>
            !l.tarefa &&
            automatizaUnidade(l.unidade) &&
            l.fidelidade &&
            diaDeEntrarEmRenovacao(l.fidelidade) > hojeEmSP,
        ).length,
        foraDaAutomacaoSemTarefa: leva.linhas.filter((l) => !l.tarefa && !automatizaUnidade(l.unidade))
          .length,
        fidelidadeVencida: leva.atrasados.length,
        tarefasSemContratoNaLeva: leva.orfas.length,
      },
      erros: leva.erros.length ? leva.erros : undefined,
      // O desfecho das últimas rodadas: é por aqui que se descobre POR QUE a
      // leva está vazia, sem precisar do log do contêiner.
      rodadas: rodadas.map((r) => ({
        dia: r.externalId.replace("rodada:", ""),
        resultado: r.resultado,
        detalhe: r.detalhe,
        em: r.processedAt ? quando(r.processedAt) : null,
      })),
      // A fase 2: o que o sistema levou do Conexa para a tarefa do ClickUp
      // depois do lote de reajuste. `pendentes` é o que ele olhou e NÃO
      // escreveu, com o motivo — é aí que aparecem as duplicatas de tarefa e os
      // valores negociados fora do reajuste.
      propagacoes: propagacoes.map((p) => ({
        dia: p.externalId.replace(`${CHAVE_DA_RODADA}:`, ""),
        resultado: p.resultado,
        detalhe: p.detalhe,
        em: p.processedAt ? quando(p.processedAt) : null,
      })),
      // A renovação automática (chaves em Integrações → Renovação): o que está
      // ligado e o desfecho de cada parte. `pendentes` de cada rodada é o que ela
      // olhou, quis mexer e NÃO mexeu, com o motivo.
      automacao: {
        moverParaNotificacao: automacao.moverParaNotificacao,
        fecharNoPagamento: automacao.fecharNoPagamento,
        avancarDatas: automacao.avancarDatas,
        // O WhatsApp ao cliente ONE. O texto fica de fora (é longo e é do cliente).
        avisarPorWhatsapp: automacao.avisarPorWhatsapp,
        whatsappAtribuirA: automacao.whatsappAtribuirA,
        whatsappComTextoProprio: automacao.whatsappTexto !== null,
        // O resumo no Google Chat do financeiro. O endereço é credencial e não sai.
        avisoNoChat: automacao.avisoNoChat,
        avisoNoChatComEndereco: automacao.chatWebhookDica !== null,
        avisoNoChatMencionaTodos: automacao.chatMencionarTodos,
      },
      notificacoes: notificacoes.map(rodadaDe),
      avancosDeStatus: avancos.map(rodadaDe),
      pagamentos: pagamentos.map(rodadaDe),
      datas: datas.map(rodadaDe),
      // O desfecho do dia: quem recebeu (enviadas), para quem iria no modo sombra
      // (planejadas), o que pode ter saído e não se sabe (incertas) e o que ficou
      // de fora com o motivo (pendentes). Telefone nunca aparece.
      whatsappAoClienteOne: mensagens.map(rodadaDe),
      // O resumo no Google Chat: quem foi avisado (avisadas), quem iria no modo
      // sombra (planejadas) e a falha do Google, quando houve.
      avisosNoChat: avisosNoChat.map(rodadaDe),
      contratos: leva.linhas.slice(0, teto).map(linha),
      fidelidadeVencida: leva.atrasados.slice(0, teto).map(linha),
      tarefasSemContratoNaLeva: leva.orfas
        .slice(0, teto)
        .map((t) => ({ tarefa: t.id, nome: t.nome, status: t.status, cliente: t.clienteId })),
    });
  },
});

/**
 * A conferência das datas da base inteira — a MESMA foto da aba "Conferência de
 * datas" de `/renovacoes` e da planilha que ela baixa.
 */
const SITUACOES_DA_CONFERENCIA = [...ORDEM_DAS_SITUACOES] as [
  SituacaoDaConferencia,
  ...SituacaoDaConferencia[],
];

const verConferenciaDeDatas = ferramenta({
  name: "ver_conferencia_de_datas",
  title: "Ver a conferência das datas de renovação",
  description:
    "A DATA DE REAJUSTE de cada tarefa da Base de clientes (ClickUp) contra a fidelidade do contrato dela no Conexa, na base inteira de clientes ativos — a mesma foto da aba \"Conferência de datas\" de /renovacoes, refeita uma vez por dia junto com a leitura dos contratos. `porSituacao` conta todas as linhas; `linhas` traz as do filtro, das que pedem ação primeiro. `diferencaDias` é data de reajuste menos fidelidade (negativo: a tarefa está antes). Diferença de 1 dia a menos é, na maioria, herança do fluxo antigo do n8n. `ultimaRodada` diz se a conferência de hoje trocou a foto e, se não, por quê.",
  papel: UserRole.VIEWER,
  anotacoes: CONSULTA,
  entrada: z.strictObject({
    situacao: z
      .enum(["problemas", "todas", ...SITUACOES_DA_CONFERENCIA])
      .optional()
      .describe(
        "Padrão `problemas` (tudo menos `bate`). Situações: bate, diferente, tarefa_sem_data, sem_fidelidade, sem_tarefa, nao_casou, tarefa_sem_contrato.",
      ),
    limite: z.number().int().min(1).max(500).optional().describe("Padrão 100."),
  }),
  async executar({ situacao, limite }) {
    const foto = await lerConferenciaDeDatas();
    const filtro = situacao ?? "problemas";
    const linhas = foto.linhas.filter((l) =>
      filtro === "todas" ? true : filtro === "problemas" ? l.situacao !== "bate" : l.situacao === filtro,
    );
    return responder({
      lidoEm: foto.lidoEm ? quando(foto.lidoEm) : null,
      aviso: foto.lidoEm
        ? undefined
        : "A conferência ainda não rodou: ela roda uma vez por dia, junto com a leitura dos contratos do Conexa.",
      ultimaRodada: foto.ultimaRodada
        ? {
            resultado: foto.ultimaRodada.resultado,
            detalhe: foto.ultimaRodada.detalhe,
            em: foto.ultimaRodada.em ? quando(foto.ultimaRodada.em) : null,
          }
        : null,
      porSituacao: Object.fromEntries(
        ORDEM_DAS_SITUACOES.map((s) => [s, { rotulo: ROTULO_DA_SITUACAO[s], total: foto.porSituacao[s] }]),
      ),
      filtro,
      totalNoFiltro: linhas.length,
      linhas: linhas.slice(0, limite ?? 100).map((l) => ({
        situacao: l.situacao,
        cliente: l.clienteId,
        contrato: l.contratoId,
        plano: l.plano,
        fidelidade: l.fidelidade,
        tarefa: l.tarefaId,
        nomeDaTarefa: l.tarefaNome,
        statusNoClickUp: l.tarefaStatus,
        dataDeReajuste: l.dataDeReajuste,
        diferencaDias: l.diferencaDias,
        motivo: l.motivo ?? undefined,
      })),
    });
  },
});

/**
 * A comissão de renovação do mês — a MESMA apuração da aba "Comissão" de
 * `/renovacoes` e da planilha que ela baixa. Administrador, como a aba: é quanto
 * cada pessoa recebe.
 */
const reaisDeCentavos = (c: number) => Math.round(c) / 100;

const verComissaoDeRenovacao = ferramenta({
  name: "ver_comissao_de_renovacao",
  title: "Ver a comissão de renovação do mês",
  description:
    "A comissão do financeiro pelas renovações com reajuste PAGAS no mês pedido (padrão: o mês corrente), a mesma apuração da aba \"Comissão\" de /renovacoes. Regras do Laércio (02 e 10/12/2026): base = valor renovado menos o da FATURA ANTERIOR ao reajuste (`origemDoValorAnterior: \"fatura\"`, com `cobrancaAnterior`; sem ela guardada, o da véspera do lote: \"retrato\" ou \"deduzido\" do percentual), POR MÊS (anual ÷ 12, semestral ÷ 6); teto de R$ 500 por contrato (R$ 1.000 no plano da One, o que traz \"(ONE Empreendimentos)\" no nome; as salas privativas da Seahub que passaram para a unidade 5 seguem em R$ 500); só conta o que foi pago, no mês do pagamento; levas de M−3 a M+1 (a renovação paga antes do mês da leva conta no mês do pagamento); divisão 50% Pedro e 50% Laércio. \"Pago\" é a primeira cobrança depois do lote com a venda deste contrato no valor reajustado, ou a cobrança SEM venda ligada no valor exato do contrato renovado, quando só um contrato do cliente bate (`pagoSemVenda: true`), ou a NEGOCIAÇÃO à vista que lista a fatura do contrato no valor renovado, vencida a partir do reajuste, junto com atrasados (`pagoPorNegociacao: true`); a fatura ANTIGA paga depois do lote não é renovação, nem a NEGOCIAÇÃO de atrasados cujas cobranças venceram todas antes do reajuste (o contrato fica em `aguardando`, com a negociação no motivo). A TROCA de contrato na renovação conta: o contrato da leva acabou e o cliente pagou um novo na janela da renovação dele (`origemDoValorAnterior: \"troca\"`, com `contratoAnterior`); a diferença é entre o novo e o de antes do lote do que acabou. `linhas` são os contratos que contam; `conferir`, o que a regra não decide sozinha (cobrança sem venda ligada, sem valor de antes, troca ambígua ou que o sistema não prova ter sido na renovação); `aguardando`, reajustados ainda sem o pagamento do ciclo novo (o motivo diz quando o contrato já não está ativo). Valores em reais. Tudo vem do banco (retrato dos contratos e cobranças registradas pelas notas fiscais), não do Conexa ao vivo. Novembro/2026 foi fechado à mão. A One (unidade 5) só é lida desde o token de 15/12/2026, e só entram os reajustes lançados no Conexa da Seahub depois da migração de 25/11/2026.",
  papel: UserRole.ADMIN,
  anotacoes: CONSULTA,
  entrada: z.strictObject({
    mes: z
      .string()
      .regex(/^\d{4}-\d{2}$/)
      .optional()
      .describe("Mês do pagamento, AAAA-MM. Padrão: o mês corrente. O primeiro apurado é 2026-11."),
    limite: z.number().int().min(1).max(500).optional().describe("Padrão 200 por lista."),
  }),
  async executar({ mes, limite }) {
    const meses = mesesDaComissao(diaEmSaoPaulo(new Date()));
    if (mes && !meses.includes(mes)) {
      return recusar(`Mês fora do que o sistema apura. Escolha um destes: ${meses.join(", ")}.`);
    }
    const apuracao = await lerComissao(mes ?? meses[0]);
    const teto = limite ?? 200;
    const pendente = (p: (typeof apuracao.conferir)[number]) => ({
      cliente: p.clienteId,
      nome: apuracao.nomes[p.contratoId] ?? null,
      contrato: p.contratoId,
      plano: p.plano,
      leva: p.leva,
      fidelidade: p.fidelidade,
      valorRenovado: reaisDeCentavos(p.atualCentavos),
      reajusteEm: p.reajusteEm,
      motivo: p.motivo,
    });
    return responder({
      mes: apuracao.mes,
      levas: apuracao.levas,
      contratosLidosEm: apuracao.lidoEm ? quando(apuracao.lidoEm) : null,
      contratosAtivosLidosEm: apuracao.ativosLidosEm ? quando(apuracao.ativosLidosEm) : null,
      total: reaisDeCentavos(apuracao.totalCentavos),
      divisao: apuracao.divisao.map((p) => ({ nome: p.nome, valor: reaisDeCentavos(p.centavos) })),
      contratosQueContam: apuracao.linhas.length,
      aConferir: apuracao.conferir.length,
      aguardandoPagamento: apuracao.aguardando.length,
      pagosEmOutroMes: apuracao.pagosEmOutroMes,
      semReajusteDoCiclo: apuracao.semReajusteDoCiclo,
      linhas: apuracao.linhas.slice(0, teto).map((l) => ({
        cliente: l.clienteId,
        nome: apuracao.nomes[l.contratoId] ?? null,
        contrato: l.contratoId,
        plano: l.plano,
        leva: l.leva,
        periodicidade: l.periodicidade,
        valorAnterior: reaisDeCentavos(l.anteriorCentavos),
        origemDoValorAnterior: l.origemDoAnterior,
        cobrancaAnterior: l.cobrancaAnteriorId ?? undefined,
        contratoAnterior: l.contratoAnteriorId ?? undefined,
        planoAnterior: l.planoAnterior ?? undefined,
        valorRenovado: reaisDeCentavos(l.atualCentavos),
        diferencaPorMes: reaisDeCentavos(l.diferencaCentavos),
        comissao: reaisDeCentavos(l.comissaoCentavos),
        tetoAplicado: l.tetoAplicado || undefined,
        cobranca: l.cobrancaId,
        pagaEm: l.pagaEm,
        pagoSemVenda: l.pagoSemVenda || undefined,
        pagoPorNegociacao: l.pagoPorNegociacao || undefined,
        unidade: l.empresaId,
      })),
      conferir: apuracao.conferir.slice(0, teto).map(pendente),
      aguardando: apuracao.aguardando.slice(0, teto).map(pendente),
    });
  },
});

/**
 * O acompanhamento de contratos visto de fora: o que cada rodada fez e, quando
 * não falou com o cliente, por quê.
 *
 * ⚠ Esta capacidade MANDA MENSAGEM A CLIENTE numa conversa que está com um
 * vendedor — é a exceção consciente do projeto. Poder ler o desfecho sem abrir
 * o Chatwoot é o que torna a exceção vigiável.
 */
const verAcompanhamentoDeContratos = ferramenta({
  name: "ver_acompanhamento_de_contratos",
  title: "Ver o acompanhamento de contratos",
  description:
    "As últimas rodadas do acompanhamento de contratos (o que acontece depois que o agente gera o contrato no Conexa e o documento na ZapSign): a quem o sistema mandou os links, o que confirmou de pagamento e assinatura, e o motivo de cada task em que ele NÃO falou — conversa resolvida sem dono anterior, vendedor escrevendo no momento, cliente esperando resposta, cobrança ainda não gerada. Diz também se a integração está ligada.",
  papel: UserRole.VIEWER,
  anotacoes: CONSULTA,
  entrada: z.strictObject({
    limite: z
      .number()
      .int()
      .min(1)
      .max(30)
      .optional()
      .describe("Quantas rodadas devolver. Padrão 5."),
  }),
  async executar({ limite }) {
    const [integracao, rodadas] = await Promise.all([
      db.integration.findUnique({
        where: { provider: IntegrationProvider.ACOMPANHAMENTO },
        select: { enabled: true },
      }),
      ultimasRodadasDoAcompanhamento(limite ?? 5),
    ]);

    return responder({
      ligada: integracao?.enabled ?? false,
      aviso: integracao?.enabled
        ? undefined
        : "A integração está DESLIGADA: a rodada não confere nada e não fala com cliente nenhum.",
      rodadas: rodadas.map((r) => ({
        dia: r.externalId.replace("rodada:", ""),
        resultado: r.resultado,
        detalhe: r.detalhe,
        em: r.processedAt ? quando(r.processedAt) : null,
      })),
    });
  },
});

/**
 * As últimas pesquisas de satisfação, de onde veio cada uma (botão NPS ou fim de
 * atendimento do robô) e o rastro do que a pesquisa fez. É por aqui que se
 * confere a primeira pesquisa automática sem pedir print. Sem telefone: a tela
 * também não o mostra.
 */
const verPesquisasDeSatisfacao = ferramenta({
  name: "ver_pesquisas_de_satisfacao",
  title: "Ver as pesquisas de satisfação (NPS)",
  description:
    "As últimas pesquisas de satisfação: conversa, situação (agendada, aguardando nota, respondida, expirada…), nota, de onde veio (o botão NPS, marcado por alguém da equipe, ou o fim de um atendimento feito só pelo robô, com o agente que concluiu) e o rastro do que a pesquisa fez. Diz também se o NPS e a pesquisa automática estão ligados.",
  papel: UserRole.VIEWER,
  anotacoes: CONSULTA,
  entrada: z.strictObject({
    limite: z.number().int().min(1).max(50).optional().describe("Quantas devolver. Padrão 15."),
    origem: z
      .enum(["todas", "automatica", "botao"])
      .optional()
      .describe('"automatica": só as do fim de atendimento do robô; "botao": só as do checkbox. Padrão "todas".'),
  }),
  async executar({ limite, origem }) {
    const [integracao, pesquisas] = await Promise.all([
      db.integration.findUnique({
        where: { provider: IntegrationProvider.NPS },
        select: { enabled: true, config: true },
      }),
      db.pesquisaNps.findMany({
        where:
          origem === "automatica"
            ? { agentId: { not: null } }
            : origem === "botao"
              ? { agentId: null }
              : {},
        orderBy: { criadaEm: "desc" },
        take: limite ?? 15,
        select: {
          chatwootConversationId: true,
          status: true,
          nota: true,
          marcadaEm: true,
          enviadaEm: true,
          agentId: true,
          resultado: true,
        },
      }),
    ]);
    const ids = [...new Set(pesquisas.map((p) => p.agentId).filter((id): id is string => !!id))];
    const agentes = new Map(
      ids.length
        ? (await db.agent.findMany({ where: { id: { in: ids } }, select: { id: true, key: true } })).map(
            (a) => [a.id, a.key] as const,
          )
        : [],
    );
    const config = lerConfigNps(integracao?.config);

    return responder({
      ligada: integracao?.enabled ?? false,
      automaticaLigada: config.automatica,
      pesquisas: pesquisas.map((p) => ({
        conversa: p.chatwootConversationId,
        situacao: p.status,
        nota: p.nota,
        origem: p.agentId ? `fim do atendimento do robô (${agentes.get(p.agentId) ?? p.agentId})` : "botão NPS",
        marcadaEm: quando(p.marcadaEm),
        enviadaEm: p.enviadaEm ? quando(p.enviadaEm) : null,
        rastro: p.resultado,
      })),
    });
  },
});

/**
 * O follow-up de reserva: o que já aconteceu com cada reserva e as próximas, com
 * a hora prevista. A MESMA consulta da tela (`candidatosAoFollowup`), só banco.
 */
const verFollowupsDeReserva = ferramenta({
  name: "ver_followups_de_reserva",
  title: "Ver o follow-up de reserva",
  description:
    "O follow-up da reserva que um agente criou e não foi paga: se está ligado e em que modo (sombra só registra; ligado manda ao cliente), as próximas reservas futuras dos agentes com a hora prevista do follow-up, e o desfecho de cada reserva já conferida — mensagem enviada, ensaio da sombra, nota para quem atende, ou sem follow-up e por quê (paga, pacote, cancelada, janela do WhatsApp…).",
  papel: UserRole.VIEWER,
  anotacoes: CONSULTA,
  entrada: z.strictObject({
    limite: z.number().int().min(1).max(50).optional().describe("Quantos desfechos devolver. Padrão 20."),
  }),
  async executar({ limite }) {
    const integracao = await db.integration.findUnique({
      where: { provider: IntegrationProvider.FOLLOWUP_RESERVA },
      select: { enabled: true, config: true },
    });
    const config = lerConfigFollowup(integracao?.config);
    const [desfechos, proximos] = await Promise.all([
      db.webhookEvent.findMany({
        where: { provider: PROVIDER_FOLLOWUP },
        orderBy: { createdAt: "desc" },
        take: limite ?? 20,
        select: { externalId: true, resultado: true, detalhe: true, createdAt: true, payload: true },
      }),
      integracao?.enabled ? candidatosAoFollowup(new Date(), config) : Promise.resolve([]),
    ]);

    return responder({
      ligado: integracao?.enabled ?? false,
      modo: config.modo,
      aviso: !integracao?.enabled
        ? "DESLIGADO: nenhuma reserva é conferida."
        : config.modo === "sombra"
          ? "Modo SOMBRA: a rodada confere e registra o que faria, sem mandar nada a ninguém."
          : undefined,
      regras: {
        horasAntesDoInicio: config.horasAntesDoInicio,
        minutosAposReserva: config.minutosAposReserva,
        horarioDeEnvio: `${config.horaDeInicio}h às ${config.horaDeFim}h`,
      },
      proximos: proximos.map((c) => ({
        reserva: c.reservaId,
        conversa: c.chatwootConversationId,
        cobranca: c.cobrancaId,
        comeca: quando(c.inicio),
        followUpPrevisto: c.previsto ? quando(c.previsto) : "sem horário possível",
      })),
      desfechos: desfechos.map((e) => {
        const dados = (e.payload ?? {}) as { reservaId?: number; conversa?: number };
        return {
          reserva: dados.reservaId ?? null,
          conversa: dados.conversa ?? null,
          sombra: e.externalId.startsWith("sombra:"),
          resultado: e.resultado,
          detalhe: e.detalhe,
          em: quando(e.createdAt),
        };
      }),
    });
  },
});

/**
 * A limpeza dos campos do contato depois da resolução: se está ligada, quais
 * campos, e o desfecho de cada resolução (quais campos saíram, nunca os valores).
 */
const verLimpezaDeContatos = ferramenta({
  name: "ver_limpeza_ao_resolver",
  title: "Ver a limpeza dos campos do contato",
  description:
    "A limpeza dos campos do contato no Chatwoot 15 minutos depois de a conversa ser resolvida: se está ligada, quais atributos ela limpa e o desfecho de cada resolução — limpa (com os campos que saíram), nada a limpar, pulada (conversa reaberta, outra conversa do contato em andamento) ou pendente. Nunca mostra os valores dos campos.",
  papel: UserRole.VIEWER,
  anotacoes: CONSULTA,
  entrada: z.strictObject({
    limite: z.number().int().min(1).max(50).optional().describe("Quantos desfechos devolver. Padrão 20."),
  }),
  async executar({ limite }) {
    const [chatwoot, linhas] = await Promise.all([
      db.integration.findUnique({
        where: { provider: IntegrationProvider.CHATWOOT },
        select: { config: true },
      }),
      db.webhookEvent.findMany({
        where: { provider: PROVIDER_LIMPEZA },
        orderBy: { createdAt: "desc" },
        take: limite ?? 20,
        select: { resultado: true, detalhe: true, createdAt: true, processedAt: true, payload: true },
      }),
    ]);
    const config = lerConfigDaLimpeza(chatwoot?.config);
    return responder({
      ligada: config.ligada,
      campos: config.campos,
      desfechos: linhas.map((l) => ({
        conversa: (l.payload as { conversa?: number } | null)?.conversa ?? null,
        resultado: l.resultado,
        detalhe: l.detalhe,
        resolvidaEm: quando(l.createdAt),
        tratadaEm: l.processedAt ? quando(l.processedAt) : null,
      })),
    });
  },
});

/**
 * O registro automático do lead no CRM Comercial: a configuração e o desfecho de
 * cada lead (pendente, registrada, sombra, já registrada, suporte...). Sem nome
 * nem telefone: só a conversa e o motivo.
 */
const verRegistroDeLeads = ferramenta({
  name: "ver_registro_de_leads",
  title: "Ver o registro automático de leads no CRM",
  description:
    "O registro automático do lead no CRM Comercial: quando o robô passa a conversa a um agente comercial, o sistema aciona o agente de CRM assim que ela estiver com uma pessoa da equipe e sem task. Mostra o modo (desligado, sombra, ligado), os agentes comerciais e o desfecho de cada lead — pendente (o robô ainda conduz), registrada (com a execução do CRM), sombra (registraria), já registrada, suporte, não é lead, sem pessoa, expirada ou falhou.",
  papel: UserRole.VIEWER,
  anotacoes: CONSULTA,
  entrada: z.strictObject({
    limite: z.number().int().min(1).max(50).optional().describe("Quantos leads devolver. Padrão 20."),
  }),
  async executar({ limite }) {
    const [chatwoot, linhas] = await Promise.all([
      db.integration.findUnique({
        where: { provider: IntegrationProvider.CHATWOOT },
        select: { config: true },
      }),
      db.webhookEvent.findMany({
        where: { provider: PROVIDER_LEAD },
        orderBy: { createdAt: "desc" },
        take: limite ?? 20,
        select: { resultado: true, detalhe: true, createdAt: true, processedAt: true, payload: true },
      }),
    ]);
    const config = lerConfigDoLead(chatwoot?.config);
    return responder({
      modo: config.modo,
      agentesComerciais: config.agentes,
      agenteDoCrm: config.agenteDoCrm,
      leads: linhas.map((l) => {
        const dados = (l.payload ?? {}) as { conversa?: number; agente?: string };
        return {
          conversa: dados.conversa ?? null,
          agente: dados.agente ?? null,
          resultado: l.resultado,
          detalhe: l.detalhe,
          passouEm: quando(l.createdAt),
          olhadoEm: l.processedAt ? quando(l.processedAt) : null,
        };
      }),
    });
  },
});

/**
 * A varredura que devolve à fila a task corrigida à mão.
 *
 * ⚠ Ela é a única rodada do vigia cujo trabalho normal é NÃO fazer nada: task
 * parada não muda, e não muda = não aciona. Por isso a leitura mostra as duas
 * coisas — o desfecho da rodada e o que ela fez em cada task —, senão
 * "0 acionadas" seria indistinguível de "nunca rodou".
 */
const verReconferenciaDeContratos = ferramenta({
  name: "ver_reconferencia_de_contratos",
  title: "Ver a re-conferência de contratos",
  description:
    "A varredura que devolve o agente validador à task em que faltava dado, quando alguém corrige à mão. Mostra as últimas rodadas (quantas tasks estavam na fila do status Contrato, quantas foram acionadas e quantas só anotadas) e, por task, o que foi feito. ⚠ Rodada com 0 acionadas é o normal: ela só aciona quando a task MUDOU desde a última olhada, e nunca na primeira vez que a vê.",
  papel: UserRole.VIEWER,
  anotacoes: CONSULTA,
  entrada: z.strictObject({
    limite: z
      .number()
      .int()
      .min(1)
      .max(30)
      .optional()
      .describe("Quantas rodadas devolver. Padrão 5."),
    tarefas: z
      .number()
      .int()
      .min(1)
      .max(50)
      .optional()
      .describe("Quantas tasks olhadas devolver. Padrão 15."),
  }),
  async executar({ limite, tarefas }) {
    const [rodadas, olhadas] = await Promise.all([
      ultimasRodadasDaReconferencia(limite ?? 5),
      ultimasReconferencias(tarefas ?? 15),
    ]);

    // `WebhookEvent` guarda só o id do agente; a chave é o que serve a quem lê.
    const ids = [...new Set(olhadas.map((e) => e.agentId).filter((v): v is string => !!v))];
    const agentes = ids.length
      ? await db.agent.findMany({ where: { id: { in: ids } }, select: { id: true, key: true } })
      : [];
    const chaveDoAgente = new Map(agentes.map((a) => [a.id, a.key]));

    return responder({
      rodadas: rodadas.map((r) => ({
        dia: r.externalId.replace(`${CHAVE_DA_RODADA_DA_RECONFERENCIA}:`, ""),
        resultado: r.resultado,
        detalhe: r.detalhe,
        em: r.processedAt ? quando(r.processedAt) : null,
      })),
      tarefas: olhadas.map((e) => {
        const partes = e.externalId.split(":");
        return {
          tarefa: partes[1] ?? null,
          oQueAconteceu:
            e.eventType === "reconferencia" ? "agente acionado" : "só anotada",
          agente: e.agentId ? (chaveDoAgente.get(e.agentId) ?? e.agentId) : null,
          detalhe: e.detalhe,
          em: quando(e.createdAt),
        };
      }),
    });
  },
});

/**
 * Os prazos do CLIENTE e o que cada um fez — é por aqui que se confere o
 * follow-up do lead (task 17twvjx1037) sem abrir conversa por conversa.
 *
 * ⚠ Só os do CLIENTE, de propósito: os da EQUIPE medem quem atende e são lidos
 * na tela `/prazos`, que é só do Proprietário. Por isso também não sai nome de
 * pessoa da equipe.
 */
const verPrazosDoCliente = ferramenta({
  name: "ver_prazos_do_cliente",
  title: "Ver os prazos do cliente",
  description:
    "Os prazos que os agentes registraram para o CLIENTE responder e o que aconteceu com cada um: pendente (com a hora em que vence), executado (mensagem de retomada, atribuída, conversa resolvida, pesquisa, ou a etapa do follow-up — 1ª e 2ª mensagem, e por fim lead perdido no CRM e conversa resolvida), cancelado (o cliente respondeu, alguém da equipe escreveu, substituído por um novo) ou descartado. Filtre por conversa, agente ou ação. Devolve também os totais por ação e situação.",
  papel: UserRole.VIEWER,
  anotacoes: CONSULTA,
  entrada: z.strictObject({
    conversa: z.number().int().positive().optional().describe("Número da conversa no Chatwoot."),
    agente: campoAgente.optional(),
    acao: z
      .enum(["mensagem", "atribuir", "resolver", "pesquisa", "follow_up"])
      .optional(),
    dias: z.number().int().min(1).max(60).optional().describe("Quantos dias para trás. Padrão 7."),
    limite: z.number().int().min(1).max(100).optional().describe("Padrão 30, máximo 100."),
  }),
  async executar({ conversa, agente: termo, acao, dias, limite }) {
    let agentId: string | undefined;
    if (termo) {
      const agente = await acharAgente(termo);
      if (!agente) return agenteNaoEncontrado(termo);
      agentId = agente.id;
    }

    const where = {
      tipo: PrazoTipo.CLIENTE,
      criadoEm: { gte: new Date(Date.now() - (dias ?? 7) * 24 * 60 * 60 * 1000) },
      ...(conversa ? { chatwootConversationId: conversa } : {}),
      ...(agentId ? { agentId } : {}),
      ...(acao ? { acao: { path: ["tipo"], equals: acao } } : {}),
    };
    const [prazos, totais] = await Promise.all([
      db.prazoDeConversa.findMany({
        where,
        orderBy: { criadoEm: "desc" },
        take: limite ?? 30,
        select: {
          chatwootConversationId: true,
          status: true,
          minutos: true,
          venceEm: true,
          acao: true,
          motivo: true,
          resultado: true,
          criadoEm: true,
          finalizadoEm: true,
          agent: { select: { key: true } },
        },
      }),
      db.prazoDeConversa.findMany({ where, select: { status: true, acao: true } }),
    ]);

    const contagem: Record<string, number> = {};
    for (const p of totais) {
      const tipo = (p.acao as { tipo?: string } | null)?.tipo ?? "?";
      const chave = `${tipo} · ${p.status}`;
      contagem[chave] = (contagem[chave] ?? 0) + 1;
    }

    return responder({
      periodo: `últimos ${dias ?? 7} dias`,
      total: totais.length,
      porAcaoESituacao: contagem,
      prazos: prazos.map((p) => {
        const a = (p.acao ?? {}) as Record<string, unknown>;
        return {
          conversa: p.chatwootConversationId,
          agente: p.agent.key,
          acao: a.tipo ?? null,
          ...(a.tipo === "follow_up"
            ? { etapa: a.etapa ?? null, produto: a.produto ?? null, mensagens: a.mensagens ?? null }
            : a.tipo === "mensagem"
              ? { texto: a.texto ?? null }
              : {}),
          minutos: p.minutos,
          situacao: p.status,
          registradoEm: quando(p.criadoEm),
          venceEm: quando(p.venceEm),
          finalizadoEm: quando(p.finalizadoEm),
          motivoDoAgente: p.motivo,
          resultado: p.resultado,
        };
      }),
    });
  },
});

/**
 * A pré-verificação dos pedidos de extra do financeiro. A MESMA leitura da aba
 * Extras de Integrações (`lerPedidosDeExtra`), só banco.
 */
const verPedidosDeExtra = ferramenta({
  name: "ver_pedidos_de_extra",
  title: "Ver a pré-verificação dos extras",
  description:
    "A pré-verificação dos pedidos de extra (freela) da lista 💳 Atividades financeiro do ClickUp, nos dois tipos: o extra de RESERVA de cliente (conferido contra o Conexa) e o extra da MANUTENÇÃO (o que o Fúlvio pede para a equipe dele, conferido depois da etiqueta 'verificado': data, serviço descrito, anexos e o mesmo trabalhador no mesmo dia). Diz se está ligada e em que modo cada tipo está (sombra só registra; ligado põe a etiqueta e comenta na tarefa), quantos pedidos passaram, ficaram para conferir ou estão fora do escopo (obra, comissão, DL, evento interno, manutenção ainda sem 'verificado'), as últimas rodadas e, por pedido, tipo, dia, turno, quem fez, cliente do Conexa, valor, serviço, anexos, o que não bateu e os avisos.",
  papel: UserRole.VIEWER,
  anotacoes: CONSULTA,
  entrada: z.strictObject({
    situacao: z
      .enum(["todas", "pre_verificado", "conferir", "fora"])
      .optional()
      .describe('Quais pedidos devolver. Padrão "todas" (sem os de fora do escopo).'),
    tipo: z
      .enum(["todos", "reserva", "manutencao"])
      .optional()
      .describe('Extra de reserva de cliente, da manutenção, ou os dois. Padrão "todos".'),
    limite: z.number().int().min(1).max(100).optional().describe("Quantos pedidos devolver. Padrão 30."),
  }),
  async executar({ situacao, tipo, limite }) {
    const integracao = await db.integration.findUnique({
      where: { provider: IntegrationProvider.EXTRAS },
      select: { enabled: true, config: true },
    });
    const config = lerConfigExtras(integracao?.config);
    const leitura = await lerPedidosDeExtra({ situacao: situacao ?? "todas", tipo: tipo ?? "todos", limite: limite ?? 30 });

    return responder({
      ligado: integracao?.enabled ?? false,
      modo: config.modo,
      aviso: !integracao?.enabled
        ? "DESLIGADA: nenhum pedido é conferido."
        : config.modo === "sombra"
          ? "Modo SOMBRA: a rodada confere e registra o que faria, sem mexer nas tarefas."
          : undefined,
      etiqueta: config.etiqueta,
      prestadoresCadastrados: config.prestadores.length,
      feriadosLocais: config.feriadosLocais,
      manutencao: {
        modo: config.manutencao.modo,
        aviso:
          config.manutencao.modo === "desligado"
            ? "DESLIGADA: os extras da manutenção ficam fora do escopo, como antes."
            : config.manutencao.modo === "sombra"
              ? "Modo SOMBRA: confere e registra os extras da manutenção, sem mexer nas tarefas."
              : undefined,
        solicitantes: config.manutencao.solicitantes,
      },
      porSituacao: leitura.porSituacao,
      porTipo: leitura.porTipo,
      rodadas: leitura.rodadas.map((r) => ({ ...r, ultimaEm: r.ultimaEm ? quando(r.ultimaEm) : null })),
      pedidos: leitura.pedidos.map((p) => ({
        ...p,
        pedidoEm: quando(p.pedidoEm),
        conferidoEm: quando(p.conferidoEm),
        aplicadoEm: p.aplicadoEm ? quando(p.aplicadoEm) : null,
      })),
    });
  },
});

export const FERRAMENTAS_DE_LEITURA: FerramentaMcp[] = [
  listarAgentes,
  verAgente,
  verRegrasInjetadas,
  verFerramenta,
  listarIntegracoesMcp,
  verIntegracao,
  listarExecucoes,
  verExecucao,
  listarVersoes,
  verVersao,
  listarAgendamentos,
  resumoDeConsumo,
  listarLacunasDosAgentes,
  verLevaDeRenovacao,
  verConferenciaDeDatas,
  verComissaoDeRenovacao,
  verAcompanhamentoDeContratos,
  verReconferenciaDeContratos,
  verPesquisasDeSatisfacao,
  verFollowupsDeReserva,
  verLimpezaDeContatos,
  verRegistroDeLeads,
  verPrazosDoCliente,
  verPedidosDeExtra,
];
