import { headers } from "next/headers";
import { db } from "@/lib/db";
import { exigirSessao, podeEditar } from "@/server/auth-guard";
import { obterIntegracao } from "@/server/integrations/registry";
import { chatwootConfigSchema } from "@/server/integrations/chatwoot/config";
import { obterSegredosDaConta } from "@/server/integrations/chatwoot/credenciais";
import { clickupConfigSchema } from "@/server/integrations/clickup/config";
import { conexaConfigSchema } from "@/server/integrations/conexa/config";
import { lerConfigZapSign } from "@/server/integrations/zapsign/config";
import { lerConfigOpenAI } from "@/server/integrations/openai/config";
import { lerConfigGoogle } from "@/server/integrations/google/config";
import { leiturasRecentes } from "@/server/actions/openai";
import {
  catalogoOpenAIDoPainel,
  categoriasFiscaisDoPainel,
  materiaisDoPainel,
  organizarModelos,
} from "@/server/painel/leituras-remotas";
import { dadosDaContaGoogle } from "@/server/actions/google";
import {
  IntegrationProvider,
  IntegrationStatus,
  type PresenteStatus,
  type SituacaoCobrancaFiscal,
  UserRole,
} from "@/generated/prisma/enums";
import {
  NotasFiscaisConfigForm,
  type LinhaDeCategoria,
} from "@/components/notas-fiscais-config";
import { AvisoDoConexa } from "@/components/aviso-do-conexa";
import {
  clientesEmTexto,
  lerConfigNotasFiscais,
  produtosEmTexto,
} from "@/server/notas-fiscais/config";
import {
  chavesDaSpedyNoServidor,
  contarRetidas,
  emailNoServidor,
  resumoDasCobrancas,
  resumoDasNotas,
} from "@/server/notas-fiscais/resumo";
import type { NotaDaTela } from "@/server/notas-fiscais/resumo";
import { formatarReais, type NotaPlanejada } from "@/server/notas-fiscais/regras";
import { oQueImpedeASaida } from "@/server/notas-fiscais/emissao/regras";
import { versaoDaConfig } from "@/server/notas-fiscais/versao";
import { BotaoTentarDeNovo } from "@/components/botao-tentar-de-novo";
import { ChatwootConfigForm } from "@/components/chatwoot-config";
import { AusenciasDaEquipeForm } from "@/components/ausencias-da-equipe";
import { LimpezaDoContatoForm } from "@/components/limpeza-do-contato";
import { LeadNoCrmForm } from "@/components/lead-no-crm";
import { lerConfigDoLead, PROVIDER_LEAD } from "@/server/lead-no-crm/regras";
import {
  lerConfigDaLimpeza,
  NUNCA_LIMPAR,
  PROVIDER_LIMPEZA,
} from "@/server/limpeza-do-contato/regras";
import {
  ausenciasDaConfig,
  ausenciasEmTexto,
  ausenciaVigente,
  dataBR,
} from "@/server/integrations/chatwoot/ausencias";
import { agoraEmSaoPaulo } from "@/lib/tempo";
import { ClickUpConfigForm } from "@/components/clickup-config";
import { ConexaConfigForm } from "@/components/conexa-config";
import { ZapSignConfigForm } from "@/components/zapsign-config";
import { OpenAIConfigForm } from "@/components/openai-config";
import { LeiturasDeMidia } from "@/components/leituras-de-midia";
import { DocumentosConfigForm } from "@/components/documentos-config";
import { PrazosConfigForm } from "@/components/prazos-config";
import { MateriaisConfigForm } from "@/components/materiais-config";
import { CobrancaConfigForm } from "@/components/cobranca-config";
import { AniversarioConfigForm } from "@/components/aniversario-config";
import { AvisosConfigForm } from "@/components/avisos-config";
import { lerConfigAvisos } from "@/server/avisos/regras";
import { lerConfigAniversario } from "@/server/aniversario/regras";
import { formatarTelefone } from "@/server/alerta-de-saldo/regras";
import { lerConfigCobranca, PROVIDER_DA_COBRANCA } from "@/server/cobranca/regras";
import { PROVIDER_ACOMPANHAMENTO } from "@/server/acompanhamento/regras";
import { EnderecoDasDatas, RenovacaoConfigForm, WebhookDoChat } from "@/components/renovacao-config";
import { lerConfigRenovacao } from "@/server/renovacao/config";
import { PROVIDER_RENOVACAO } from "@/server/renovacao/regras";
import { TEXTO_PADRAO_ONE } from "@/server/renovacao/whatsapp";
import { AcompanhamentoConfigForm } from "@/components/acompanhamento-config";
import { configMateriaisSchema } from "@/server/integrations/materiais";
import { GoogleConfigForm } from "@/components/google-config";
import { NpsConfigForm } from "@/components/nps-config";
import { FollowupConfigForm } from "@/components/followup-config";
import { ExtrasConfigForm } from "@/components/extras-config";
import { lerConfigExtras } from "@/server/extras/config";
import { ROTULO_DO_TURNO, type Turno } from "@/server/extras/regras";
import { lerPedidosDeExtra } from "@/server/extras/consulta";
import { lerConfigFollowup } from "@/server/followup-reserva/config";
import { candidatosAoFollowup } from "@/server/followup-reserva/conferir";
import { PROVIDER_FOLLOWUP } from "@/server/followup-reserva/regras";
import { lerConfigNps } from "@/server/nps/config";
import { SITUACAO_DA_PESQUISA } from "@/server/nps/rotulos";
import { JanelaConfigForm } from "@/components/janela-config";
import { lerConfigJanela } from "@/server/janela/config";
import { PROVIDER_DA_JANELA } from "@/server/janela/conferir";
import {
  ETIQUETA_ABERTA,
  ETIQUETA_FECHADA,
  textoDaNota,
} from "@/server/janela/regras";
import {
  BoasVindasConfigForm,
  EnderecoDaMacro,
  TestarBoasVindas,
  TokenDaNotificaMe,
} from "@/components/boas-vindas-config";
import { EntregasDoWebhook } from "@/components/entregas-do-webhook";
import {
  lerConfigBoasVindas,
  NOME_DA_MACRO,
  PROVIDER_DO_BOAS_VINDAS,
} from "@/server/boas-vindas/regras";
import {
  BellRing,
  Building2,
  CalendarCheck,
  Cake,
  ClipboardCheck,
  Ear,
  FileSignature,
  FileText,
  Handshake,
  Hourglass,
  RefreshCcw,
  IdCard,
  Images,
  ListChecks,
  MessagesSquare,
  Receipt,
  Star,
  Table2,
  Timer,
} from "lucide-react";
import { Abas } from "@/components/abas";
import { Aviso, Badge, Card, PageHeader, Tabela } from "@/components/ui";
import { formatarData } from "@/lib/utils";

export const dynamic = "force-dynamic";

const SITUACAO_DO_PRESENTE: Record<PresenteStatus, string> = {
  AGUARDANDO: "esperando o pacote",
  PROCESSANDO: "reservando",
  RESERVADO: "reservado",
  ENTREGUE: "com a equipe",
  CANCELADO: "cancelado",
  FALHOU: "falhou",
};

const SITUACAO_FISCAL: Record<SituacaoCobrancaFiscal, string> = {
  PRONTA: "emitiria",
  AGUARDANDO_CLASSIFICACAO: "aguardando código",
  CONFERIR: "conferir",
  FORA_DA_REGRA: "sem nota",
};

const TOM_FISCAL: Record<SituacaoCobrancaFiscal, "success" | "warning" | "accent" | "neutral"> = {
  PRONTA: "success",
  AGUARDANDO_CLASSIFICACAO: "warning",
  CONFERIR: "accent",
  FORA_DA_REGRA: "neutral",
};

const TOM_DO_PRESENTE: Record<PresenteStatus, "success" | "danger" | "warning" | "neutral"> = {
  AGUARDANDO: "neutral",
  PROCESSANDO: "neutral",
  RESERVADO: "success",
  ENTREGUE: "warning",
  CANCELADO: "neutral",
  FALHOU: "danger",
};

export default async function IntegracoesPage({
  searchParams,
}: {
  searchParams: Promise<{ aba?: string }>;
}) {
  const { aba } = await searchParams;
  const sessao = await exigirSessao();
  const editavel = podeEditar(sessao.user.role);

  const registros = await db.integration.findMany({
    include: { credential: true },
  });
  const chatwoot = registros.find(
    (i) => i.provider === IntegrationProvider.CHATWOOT,
  );
  const clickup = registros.find(
    (i) => i.provider === IntegrationProvider.CLICKUP,
  );
  const configChatwoot = chatwootConfigSchema.safeParse(chatwoot?.config ?? {});
  const ausenciasDaEquipe = ausenciasDaConfig(chatwoot?.config);
  const hojeEmSaoPaulo = agoraEmSaoPaulo().iso;
  const conexa = registros.find(
    (i) => i.provider === IntegrationProvider.CONEXA,
  );
  const configClickUp = clickupConfigSchema.safeParse(clickup?.config ?? {});
  const configConexa = conexaConfigSchema.safeParse(conexa?.config ?? {});
  const toolsConexa =
    obterIntegracao(IntegrationProvider.CONEXA)?.tools.length ?? 0;
  const zapsign = registros.find(
    (i) => i.provider === IntegrationProvider.ZAPSIGN,
  );
  const configZapSign = lerConfigZapSign(zapsign?.config ?? {});
  const toolsZapSign =
    obterIntegracao(IntegrationProvider.ZAPSIGN)?.tools.length ?? 0;
  const toolsClickUp =
    obterIntegracao(IntegrationProvider.CLICKUP)?.tools.length ?? 0;
  const openai = registros.find(
    (i) => i.provider === IntegrationProvider.OPENAI,
  );
  const configOpenAI = lerConfigOpenAI(openai?.config);
  // Quantos agentes já têm a leitura ligada. Zero com a integração ligada é o
  // estado que engana: parece funcionando e nenhum atendimento lê nada.
  const documentos = registros.find(
    (i) => i.provider === IntegrationProvider.DOCUMENTOS,
  );
  const toolsDocumentos =
    obterIntegracao(IntegrationProvider.DOCUMENTOS)?.tools.length ?? 0;
  const prazos = registros.find(
    (i) => i.provider === IntegrationProvider.PRAZOS,
  );
  const toolsPrazos =
    obterIntegracao(IntegrationProvider.PRAZOS)?.tools.length ?? 0;
  const materiais = registros.find(
    (i) => i.provider === IntegrationProvider.MATERIAIS,
  );
  const configMateriais = configMateriaisSchema.parse(materiais?.config ?? {});
  const aniversario = registros.find((i) => i.provider === IntegrationProvider.ANIVERSARIO);
  const configAniversario = lerConfigAniversario(aniversario?.config);
  const avisos = registros.find((i) => i.provider === IntegrationProvider.AVISOS);
  const configAvisos = lerConfigAvisos(avisos?.config);
  const cobranca = registros.find((i) => i.provider === IntegrationProvider.COBRANCA);
  const acompanhamento = registros.find(
    (i) => i.provider === IntegrationProvider.ACOMPANHAMENTO,
  );
  const renovacao = registros.find((i) => i.provider === IntegrationProvider.RENOVACAO);
  const configRenovacao = lerConfigRenovacao(renovacao?.config, renovacao?.enabled ?? false);
  // O desfecho de cada rodada da renovação automática (uma linha por dia e por
  // parte): é o que mostra se ela está rodando e o que decidiu NÃO fazer.
  const rodadasDaRenovacao = await db.webhookEvent.findMany({
    where: { provider: PROVIDER_RENOVACAO, eventType: { endsWith: "-rodada" } },
    orderBy: { processedAt: "desc" },
    take: 12,
    select: { id: true, externalId: true, resultado: true, detalhe: true, processedAt: true },
  });
  const configCobranca = lerConfigCobranca(cobranca?.config);
  const notasFiscais = registros.find((i) => i.provider === IntegrationProvider.NOTAS_FISCAIS);
  const configNotas = lerConfigNotasFiscais(notasFiscais?.config);
  const chavesDaSpedy = chavesDaSpedyNoServidor();
  const emitindo = !!notasFiscais?.enabled && configNotas.emissao.ligada;
  /** O que segura, agora, uma nota liberada para tentar de novo (a rodada confere as mesmas coisas). */
  const impedimentosDaReservada = (n: { codigo: string; empresa: string; cobranca?: NotaDaTela["cobranca"] }) =>
    oQueImpedeASaida({
      integracaoLigada: !!notasFiscais?.enabled,
      config: configNotas,
      nota: n,
      chaveDaEmpresaNoServidor: chavesDaSpedy[n.empresa as keyof typeof chavesDaSpedy] ?? false,
      cobranca: n.cobranca,
    });
  const nps = registros.find((i) => i.provider === IntegrationProvider.NPS);
  const configNps = lerConfigNps(nps?.config);
  const janela = registros.find((i) => i.provider === IntegrationProvider.JANELA);
  const configJanela = lerConfigJanela(janela?.config);
  // A prévia usa uma janela de verdade — a que fecharia daqui a
  // `minutosDeAviso` —, para a hora sair no fuso e no formato que a equipe lê.
  const previaDaNota = textoDaNota(
    Math.floor(Date.now() / 1000) + configJanela.minutosDeAviso * 60,
    configJanela.instrucao,
  );
  const boasVindas = registros.find((i) => i.provider === IntegrationProvider.BOAS_VINDAS);
  const configBoasVindas = lerConfigBoasVindas(boasVindas?.config);
  const linkDaConversa = (id: number) =>
    configChatwoot.success
      ? `${configChatwoot.data.baseUrl}/app/accounts/${configChatwoot.data.accountId}/conversations/${id}`
      : null;

  const google = registros.find(
    (i) => i.provider === IntegrationProvider.GOOGLE,
  );
  const configGoogle = lerConfigGoogle(google?.config);
  const toolsGoogle =
    obterIntegracao(IntegrationProvider.GOOGLE)?.tools.length ?? 0;

  // ⚠ TUDO o que a tela espera, ao mesmo tempo. Eram ~20 esperas em fila, três
  // delas idas a serviços de fora (macros do Chatwoot ~2,7 s, modelos da OpenAI
  // ~1,2 s, categorias do Conexa ~1,2 s): a primeira abertura depois de um
  // deploy levou 15 s (03/11/2026). Nenhuma depende da outra — todas dependem só
  // dos `registros` já lidos —, então o custo passa de soma para o da mais lenta.
  // As três de fora ainda vêm de `lerComReserva`: a tela recebe o último valor lido
  // na hora, e o worker as mantém quentes (`painel/aquecer.ts`).
  //
  // Comentários que explicam o porquê de cada leitura ficam ao lado dela.
  const [
    leituras,
    catalogoOpenAI,
    materiaisDisponiveis,
    agentesComMateriais,
    agentesComAniversario,
    agentesComAvisos,
    presentes,
    avisosDeCobranca,
    envosDoAcompanhamento,
    categoriasFiscais,
    cobrancasFiscais,
    resumoFiscal,
    notasEmitidas,
    cobrancasRetidas,
    entregasDoAvisoDoConexa,
    pesquisasNps,
    acoesDaJanela,
    entregasDeBoasVindas,
    agentesComMidia,
    contaGoogle,
    comBot,
    segredosDaConta,
    cabecalhos,
  ] = await Promise.all([
    leiturasRecentes(),
    // Lista viva da conta, guardada por `lerComReserva`: assim que a chave existe, os
    // campos de modelo já vêm como seletor, sem ninguém precisar clicar em "buscar".
    catalogoOpenAIDoPainel(),
    // A lista de verdade, lida dos macros do Chatwoot: é o que os agentes conseguem
    // mandar agora. Falhar aqui não derruba a página (`materiaisDoPainel` não lança).
    materiaisDoPainel(configMateriais.prefixos),
    materiais
      ? db.agentIntegration.count({
          where: { integrationId: materiais.id, enabled: true },
        })
      : 0,
    aniversario
      ? db.agentIntegration.count({
          where: { integrationId: aniversario.id, enabled: true },
        })
      : 0,
    avisos
      ? db.agentIntegration.count({
          where: { integrationId: avisos.id, enabled: true },
        })
      : 0,
    // Sem nome nem telefone do cliente: a tela é aberta pela equipe inteira.
    db.presenteDeAniversario.findMany({
      orderBy: { criadoEm: "desc" },
      take: 15,
      select: {
        id: true,
        chatwootConversationId: true,
        salaNome: true,
        salaId: true,
        data: true,
        inicio: true,
        fim: true,
        status: true,
        resultado: true,
        criadoEm: true,
      },
    }),
    // "reservado" é envio a caminho (ou que caiu no meio e vira "incerto"): não é rastro.
    db.webhookEvent.findMany({
      where: { provider: PROVIDER_DA_COBRANCA, resultado: { not: "reservado" } },
      orderBy: { createdAt: "desc" },
      take: 15,
      select: { id: true, eventType: true, resultado: true, detalhe: true, createdAt: true, payload: true },
    }),
    // O acompanhamento de contratos: o que saiu, e o desfecho de cada rodada.
    db.webhookEvent.findMany({
      where: { provider: PROVIDER_ACOMPANHAMENTO, resultado: { not: "reservado" } },
      orderBy: { createdAt: "desc" },
      take: 15,
      select: { id: true, externalId: true, resultado: true, detalhe: true, createdAt: true },
    }),
    // Guardadas por `lerComReserva` e com prazo curto na leitura: um Conexa lento não segura a página.
    categoriasFiscaisDoPainel(),
    db.cobrancaFiscal.findMany({
      orderBy: { criadaEm: "desc" },
      take: 40,
      select: {
        id: true,
        cobrancaId: true,
        empresaId: true,
        clienteId: true,
        evento: true,
        quitadaEm: true,
        valorCentavos: true,
        situacao: true,
        motivo: true,
        notas: true,
        observacoes: true,
      },
    }),
    resumoDasCobrancas(),
    resumoDasNotas(),
    contarRetidas(configNotas),
    db.webhookEvent.findMany({
      where: { provider: "CONEXA_AVISO" },
      orderBy: { createdAt: "desc" },
      take: 15,
      select: { id: true, eventType: true, resultado: true, detalhe: true, createdAt: true },
    }),
    // Sem telefone nem nome: a tela é aberta pela equipe inteira.
    db.pesquisaNps.findMany({
      orderBy: { criadaEm: "desc" },
      take: 15,
      select: {
        id: true,
        chatwootConversationId: true,
        status: true,
        nota: true,
        marcadaEm: true,
        resultado: true,
        agentId: true,
      },
    }),
    // "reservado" é a nota a caminho (ou que falhou e será desfeita): não é rastro.
    db.webhookEvent.findMany({
      where: { provider: PROVIDER_DA_JANELA, resultado: { not: "reservado" } },
      orderBy: { createdAt: "desc" },
      take: 15,
      select: { id: true, resultado: true, detalhe: true, createdAt: true, payload: true },
    }),
    // "reservado" é o envio a caminho (ou que falhou e será liberado): não é rastro.
    // Sem nome nem telefone: a tela é aberta pela equipe inteira.
    db.webhookEvent.findMany({
      where: { provider: PROVIDER_DO_BOAS_VINDAS, resultado: { not: "reservado" } },
      orderBy: { createdAt: "desc" },
      take: 15,
      select: { id: true, eventType: true, resultado: true, detalhe: true, createdAt: true },
    }),
    openai
      ? db.agentIntegration.count({
          where: { integrationId: openai.id, enabled: true },
        })
      : 0,
    // O e-mail da conta de serviço é lido do JSON decifrado a cada abertura, e
    // não sai da config: a config é substituída inteira a cada save, e o
    // primeiro "Salvar configuração" de um ADMIN apagaria o que o OWNER gravou.
    //
    // ⚠ Só para quem pode: `dadosDaContaGoogle` exige ADMIN e **lança** se não
    // tiver. Chamar sem a guarda derrubaria a página inteira de Integrações para
    // o papel Leitura, que hoje a abre sem problema.
    editavel ? dadosDaContaGoogle() : null,
    db.agentChatwootBot.count(),
    obterSegredosDaConta(),
    headers(),
  ]);

  // Os grupos dos seletores dependem do que está GRAVADO em cada campo, e por isso são
  // montados aqui, a cada abertura, sobre a lista guardada — nunca guardados prontos.
  const modelosOpenAI = organizarModelos(catalogoOpenAI, {
    modeloAudio: configOpenAI.modeloAudio,
    modeloVisao: configOpenAI.modeloVisao,
    modeloDocumento: configOpenAI.modeloDocumento,
  });

  // Limpeza dos campos do contato: a config mora na linha do Chatwoot, e o resumo
  // dos últimos 7 dias sai das linhas de `WebhookEvent` (sem nome nem valor).
  const configDaLimpeza = lerConfigDaLimpeza(chatwoot?.config);
  const desfechosDaLimpeza = await db.webhookEvent.groupBy({
    by: ["resultado"],
    where: {
      provider: PROVIDER_LIMPEZA,
      createdAt: { gte: new Date(Date.now() - 7 * 24 * 60 * 60_000) },
    },
    _count: { _all: true },
  });
  const resumoDaLimpeza = desfechosDaLimpeza.length
    ? `Últimos 7 dias: ${desfechosDaLimpeza
        .map((d) => `${d._count._all} ${d.resultado ?? "sem resultado"}`)
        .join(" · ")}.`
    : null;

  // Registro automático do lead no CRM: mesma linha do Chatwoot, mesmo resumo.
  const configDoLead = lerConfigDoLead(chatwoot?.config);
  const desfechosDoLead = await db.webhookEvent.groupBy({
    by: ["resultado"],
    where: {
      provider: PROVIDER_LEAD,
      createdAt: { gte: new Date(Date.now() - 7 * 24 * 60 * 60_000) },
    },
    _count: { _all: true },
  });
  const resumoDoLead = desfechosDoLead.length
    ? `Últimos 7 dias: ${desfechosDoLead
        .map((d) => `${d._count._all} ${d.resultado ?? "sem resultado"}`)
        .join(" · ")}.`
    : null;

  // Follow-up de reserva: a config, o rastro de cada reserva e as próximas — só
  // banco (`candidatosAoFollowup` não abre Conexa nem Chatwoot).
  const followup = registros.find((i) => i.provider === IntegrationProvider.FOLLOWUP_RESERVA);
  const configFollowup = lerConfigFollowup(followup?.config);
  const [desfechosDoFollowup, proximosFollowups] = await Promise.all([
    // "reservado" é a mensagem a caminho: não é rastro. Sem nome nem telefone.
    db.webhookEvent.findMany({
      where: { provider: PROVIDER_FOLLOWUP, resultado: { not: "reservado" } },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: { id: true, externalId: true, resultado: true, detalhe: true, createdAt: true, payload: true },
    }),
    followup?.enabled
      ? candidatosAoFollowup(new Date(), configFollowup).catch(() => [])
      : Promise.resolve([]),
  ]);

  // Pré-verificação dos extras: a config e o que a rodada concluiu. Só banco.
  const extras = registros.find((i) => i.provider === IntegrationProvider.EXTRAS);
  const configExtras = lerConfigExtras(extras?.config);
  const leituraDosExtras = await lerPedidosDeExtra({ limite: 40 });
  const ultimaRodadaDosExtras = leituraDosExtras.rodadas[0] ?? null;

  // O agente que concluiu cada pesquisa automática, para a coluna "Origem".
  // Só os da lista: são 15 pesquisas, e a maioria nasce do botão (sem agente).
  const idsDeAgentesDoNps = [
    ...new Set(pesquisasNps.map((p) => p.agentId).filter((id): id is string => !!id)),
  ];
  const nomeDoAgente = new Map(
    idsDeAgentesDoNps.length
      ? (
          await db.agent.findMany({
            where: { id: { in: idsDeAgentesDoNps } },
            select: { id: true, name: true },
          })
        ).map((a) => [a.id, a.name] as const)
      : [],
  );

  const nomesDasEmpresas = new Map(
    categoriasFiscais.categorias.flatMap((c) => c.empresas.map((e) => [e.id, e.nome] as const)),
  );
  const linhasDeCategoria: LinhaDeCategoria[] = [
    ...categoriasFiscais.categorias.map((c) => ({
      id: c.id,
      nome: c.nome,
      empresas: c.empresas.map((e) => e.nome).join(", "),
      ativa: c.ativa,
      codigo: configNotas.codigos[String(c.id)] ?? "",
    })),
    // Código gravado para categoria que o Conexa não devolveu agora: continua na
    // tela, senão salvar o formulário apagaria o código em silêncio.
    ...Object.entries(configNotas.codigos)
      .filter(([id]) => !categoriasFiscais.categorias.some((c) => String(c.id) === id))
      .map(([id, codigo]) => ({
        id: Number(id),
        nome: `Categoria ${id}`,
        empresas: "",
        ativa: true,
        codigo,
        sumiu: true,
      })),
  ];

  const origem = `${cabecalhos.get("x-forwarded-proto") ?? "https"}://${
    cabecalhos.get("host") ?? "localhost:3000"
  }`;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader
        titulo="Integrações"
        descricao={
          <>
            O liga/desliga aqui é <strong>global</strong>: desligou, nenhum
            agente enxerga as tools. Cada agente ainda tem o próprio toggle na
            tela dele.
          </>
        }
        semBorda
      />
      <Abas
        inicial={aba}
        itens={[
          {
            id: "chatwoot",
            rotulo: "Chatwoot",
            icone: <MessagesSquare size={14} aria-hidden />,
            alerta: !chatwoot?.enabled,
            conteudo: (
              <Card className="space-y-4">
                <div className="flex items-center gap-2">
                  <h2 className="font-medium">Chatwoot</h2>
                  {chatwoot?.enabled ? (
                    <Badge tone="success">ligada</Badge>
                  ) : (
                    <Badge>desligada</Badge>
                  )}
                  {chatwoot?.status === IntegrationStatus.OK ? (
                    <Badge tone="success">conexão ok</Badge>
                  ) : chatwoot?.status === IntegrationStatus.ERROR ? (
                    <Badge tone="danger">falha na conexão</Badge>
                  ) : null}
                </div>

                <p className="text-sm text-muted">
                  Canal de atendimento. Esta tela guarda só a instância — o{" "}
                  <strong>bot é por agente</strong>, com token próprio, na tela
                  de cada um.
                  {comBot > 0
                    ? ` ${comBot} agente(s) com bot configurado.`
                    : ""}
                </p>

                <ChatwootConfigForm
                  baseUrl={
                    configChatwoot.success ? configChatwoot.data.baseUrl : ""
                  }
                  accountId={
                    configChatwoot.success
                      ? String(configChatwoot.data.accountId)
                      : "1"
                  }
                  habilitada={chatwoot?.enabled ?? false}
                  somenteLeitura={!editavel}
                  temSecretDaConta={segredosDaConta.secretDaConta.length > 0}
                  temTokenDeLeitura={segredosDaConta.tokenDeLeitura.length > 0}
                  urlWebhookConta={`${origem}/api/webhooks/chatwoot/conta`}
                />

                <AusenciasDaEquipeForm
                  texto={ausenciasEmTexto(ausenciasDaEquipe)}
                  vigentes={ausenciasDaEquipe
                    .filter((a) => ausenciaVigente(a, hojeEmSaoPaulo))
                    .map((a) => `${a.nome} → ${a.substituto} até ${dataBR(a.ate)}`)}
                  somenteLeitura={!editavel}
                />

                <LimpezaDoContatoForm
                  ligada={configDaLimpeza.ligada}
                  campos={configDaLimpeza.campos.join("\n")}
                  nuncaLimpa={NUNCA_LIMPAR.join(", ")}
                  resumo={resumoDaLimpeza}
                  somenteLeitura={!editavel}
                />

                <LeadNoCrmForm
                  modo={configDoLead.modo}
                  agentes={configDoLead.agentes.join("\n")}
                  agenteDoCrm={configDoLead.agenteDoCrm}
                  resumo={resumoDoLead}
                  somenteLeitura={!editavel}
                />

                {chatwoot?.lastError ? (
                  <Aviso tone="danger">
                    Último teste falhou: {chatwoot.lastError}
                    {chatwoot.lastCheckedAt
                      ? ` (${formatarData(chatwoot.lastCheckedAt)})`
                      : ""}
                  </Aviso>
                ) : null}
              </Card>
            ),
          },
          {
            id: "clickup",
            rotulo: "ClickUp",
            icone: <ListChecks size={14} aria-hidden />,
            contador: toolsClickUp,
            alerta: !clickup?.enabled,
            conteudo: (
              <Card className="space-y-4">
                <div className="flex items-center gap-2">
                  <h2 className="font-medium">ClickUp</h2>
                  {clickup?.enabled ? (
                    <Badge tone="success">ligada</Badge>
                  ) : (
                    <Badge>desligada</Badge>
                  )}
                  {clickup?.status === IntegrationStatus.OK ? (
                    <Badge tone="success">conexão ok</Badge>
                  ) : clickup?.status === IntegrationStatus.ERROR ? (
                    <Badge tone="danger">falha na conexão</Badge>
                  ) : null}
                </div>

                <p className="text-sm text-muted">
                  Criar e administrar tarefas, mudar status, comentar e atribuir
                  responsáveis. O agente recebe {toolsClickUp} ferramenta(s)
                  quando esta integração está ligada para ele.
                </p>

                <ClickUpConfigForm
                  teamId={
                    configClickUp.success ? configClickUp.data.teamId : ""
                  }
                  defaultListId={
                    configClickUp.success
                      ? (configClickUp.data.defaultListId ?? "")
                      : ""
                  }
                  spaceIds={
                    configClickUp.success
                      ? configClickUp.data.spaceIdsPermitidos.join(", ")
                      : ""
                  }
                  listasNomeadas={
                    configClickUp.success
                      ? configClickUp.data.listasNomeadas
                          .map((l) => `${l.nome} = ${l.listId}`)
                          .join("\n")
                      : ""
                  }
                  habilitada={clickup?.enabled ?? false}
                  temToken={Boolean(clickup?.credential)}
                  hintToken={clickup?.credential?.hint ?? null}
                  somenteLeitura={!editavel}
                  podeEditarCredencial={sessao.user.role === UserRole.OWNER}
                />

                {clickup?.lastError ? (
                  <Aviso tone="danger">
                    Último teste falhou: {clickup.lastError}
                    {clickup.lastCheckedAt
                      ? ` (${formatarData(clickup.lastCheckedAt)})`
                      : ""}
                  </Aviso>
                ) : null}
              </Card>
            ),
          },
          {
            id: "conexa",
            rotulo: "ERP Conexa",
            icone: <Building2 size={14} aria-hidden />,
            conteudo: (
              <Card className="space-y-3">
                <div className="flex items-center gap-2">
                  <h2 className="font-medium">ERP Conexa</h2>
                  {conexa?.enabled ? (
                    <Badge tone="success">ligada</Badge>
                  ) : (
                    <Badge>desligada</Badge>
                  )}
                  {conexa?.status === IntegrationStatus.OK ? (
                    <Badge tone="success">conexão ok</Badge>
                  ) : conexa?.status === IntegrationStatus.ERROR ? (
                    <Badge tone="danger">falha na conexão</Badge>
                  ) : null}
                </div>

                <p className="text-sm text-muted">
                  Clientes, planos, contratos com assinatura eletrônica,
                  cobranças com Pix e reservas de sala. O agente recebe{" "}
                  {toolsConexa} ferramenta(s) quando esta integração está ligada
                  para ele.
                </p>

                <ConexaConfigForm
                  baseUrl={configConexa.success ? configConexa.data.baseUrl : ""}
                  unidades={
                    configConexa.success
                      ? configConexa.data.unidades
                          .map((u) => `${u.nome} = ${u.companyId}`)
                          .join("\n")
                      : ""
                  }
                  salas={
                    configConexa.success
                      ? configConexa.data.salas
                          .map((s) => `${s.nome} = ${s.roomId}`)
                          .join("\n")
                      : ""
                  }
                  sellerId={String(
                    (configConexa.success && configConexa.data.sellerId) || "",
                  )}
                  contractTemplateId={String(
                    (configConexa.success && configConexa.data.contractTemplateId) ||
                      "",
                  )}
                  crmPartnerId={String(
                    (configConexa.success && configConexa.data.crmPartnerId) || "",
                  )}
                  crmStatusId={String(
                    (configConexa.success && configConexa.data.crmStatusId) || "",
                  )}
                  habilitada={conexa?.enabled ?? false}
                  temToken={Boolean(conexa?.credential)}
                  hintToken={conexa?.credential?.hint ?? null}
                  somenteLeitura={!editavel}
                  podeEditarCredencial={sessao.user.role === UserRole.OWNER}
                />

                {conexa?.lastError ? (
                  <Aviso tone="danger">
                    Último teste falhou: {conexa.lastError}
                    {conexa.lastCheckedAt
                      ? ` (${formatarData(conexa.lastCheckedAt)})`
                      : ""}
                  </Aviso>
                ) : null}
              </Card>
            ),
          },
          {
            id: "zapsign",
            rotulo: "ZapSign",
            icone: <FileSignature size={14} aria-hidden />,
            conteudo: (
              <Card className="space-y-3">
                <div className="flex items-center gap-2">
                  <h2 className="font-medium">ZapSign</h2>
                  {zapsign?.enabled ? (
                    <Badge tone="success">ligada</Badge>
                  ) : (
                    <Badge>desligada</Badge>
                  )}
                  {zapsign?.status === IntegrationStatus.OK ? (
                    <Badge tone="success">conexão ok</Badge>
                  ) : zapsign?.status === IntegrationStatus.ERROR ? (
                    <Badge tone="danger">falha na conexão</Badge>
                  ) : null}
                </div>

                <p className="text-sm text-muted">
                  Assinatura eletrônica: o agente escolhe o modelo, preenche os
                  campos, gera o contrato e devolve o link de assinatura. O
                  agente recebe {toolsZapSign} ferramenta(s) quando esta
                  integração está ligada para ele.
                </p>

                <ZapSignConfigForm
                  ambiente={
                    configZapSign.success
                      ? configZapSign.data.ambiente
                      : "producao"
                  }
                  modelos={
                    configZapSign.success
                      ? configZapSign.data.modelos
                          .map((m) => `${m.nome} = ${m.templateId}`)
                          .join("\n")
                      : ""
                  }
                  authModePadrao={
                    configZapSign.success
                      ? configZapSign.data.authModePadrao
                      : "assinaturaTela-tokenEmail"
                  }
                  whatsappAutomatico={
                    configZapSign.success
                      ? configZapSign.data.whatsappAutomatico
                      : false
                  }
                  lang={configZapSign.success ? configZapSign.data.lang : "pt-br"}
                  habilitada={zapsign?.enabled ?? false}
                  temToken={Boolean(zapsign?.credential)}
                  hintToken={zapsign?.credential?.hint ?? null}
                  somenteLeitura={!editavel}
                  podeEditarCredencial={sessao.user.role === UserRole.OWNER}
                />

                {zapsign?.lastError ? (
                  <Aviso tone="danger">
                    Último teste falhou: {zapsign.lastError}
                    {zapsign.lastCheckedAt
                      ? ` (${formatarData(zapsign.lastCheckedAt)})`
                      : ""}
                  </Aviso>
                ) : null}
              </Card>
            ),
          },
          {
            id: "documentos",
            rotulo: "Documentos",
            icone: <IdCard size={14} aria-hidden />,
            contador: toolsDocumentos,
            conteudo: (
              <Card className="space-y-3">
                <div className="flex items-center gap-2">
                  <h2 className="font-medium">Documentos (CPF, CNH, CNPJ)</h2>
                  {documentos?.enabled ? (
                    <Badge tone="success">ligada</Badge>
                  ) : (
                    <Badge>desligada</Badge>
                  )}
                </div>

                <p className="text-sm text-muted">
                  Confere se o número de um documento é bem formado e consulta
                  CNPJ na base pública da Receita. O agente recebe{" "}
                  {toolsDocumentos} ferramenta(s) quando esta integração está
                  ligada para ele.
                </p>

                <Aviso tone="danger">
                  <strong>Isto não detecta falsificação.</strong> Prova que um
                  número é bem formado e que uma empresa existe — não que o
                  documento é autêntico nem que pertence a quem o enviou. Para
                  CPF e CNH não existe consulta oficial gratuita. Antifraude de
                  verdade exige serviço contratado.
                </Aviso>

                <DocumentosConfigForm
                  habilitada={documentos?.enabled ?? false}
                  somenteLeitura={!editavel}
                />

                {documentos?.lastError ? (
                  <Aviso tone="danger">
                    Último teste: {documentos.lastError}
                    {documentos.lastCheckedAt
                      ? ` (${formatarData(documentos.lastCheckedAt)})`
                      : ""}
                  </Aviso>
                ) : null}
              </Card>
            ),
          },
          {
            id: "prazos",
            rotulo: "Prazos",
            icone: <Timer size={14} aria-hidden />,
            contador: toolsPrazos,
            conteudo: (
              <Card className="space-y-3">
                <div className="flex items-center gap-2">
                  <h2 className="font-medium">Prazos da conversa</h2>
                  {prazos?.enabled ? (
                    <Badge tone="success">ligada</Badge>
                  ) : (
                    <Badge>desligada</Badge>
                  )}
                </div>

                <p className="text-sm text-muted">
                  O agente registra um prazo numa conversa do Chatwoot — “se
                  ninguém da equipe responder em 10 minutos, passe para outra
                  pessoa”, “se o cliente não responder em 1 hora, pergunte se
                  ainda precisa de ajuda” — e o worker confere os prazos de
                  minuto em minuto. O agente recebe {toolsPrazos} ferramenta(s)
                  quando esta integração está ligada para ele.
                </p>

                <Aviso>
                  Antes de agir, o sistema confere a conversa{" "}
                  <strong>ao vivo</strong> no Chatwoot. O prazo cai sozinho se
                  alguém da equipe escrever (inclusive nota interna), se outra
                  pessoa assumir, se o cliente responder ou se a conversa for
                  resolvida. Desligar aqui faz os prazos pendentes não agirem
                  mais.
                </Aviso>

                <PrazosConfigForm
                  habilitada={prazos?.enabled ?? false}
                  somenteLeitura={!editavel}
                />
              </Card>
            ),
          },
          {
            id: "materiais",
            rotulo: "Materiais",
            icone: <Images size={14} aria-hidden />,
            contador: materiaisDisponiveis.lista.length,
            conteudo: (
              <Card className="space-y-3">
                <div className="flex items-center gap-2">
                  <h2 className="font-medium">Fotos e materiais prontos</h2>
                  {materiais?.enabled ? (
                    <Badge tone="success">ligada</Badge>
                  ) : (
                    <Badge>desligada</Badge>
                  )}
                </div>

                <p className="text-sm text-muted">
                  O agente manda ao cliente as imagens dos macros do Chatwoot —
                  capa e fotos das salas, formatos do auditório, catálogos —
                  quando o cliente pede. A equipe continua mantendo as imagens
                  nos macros: trocou lá, o agente passa a mandar a nova. Agentes
                  com a integração ligada: <strong>{agentesComMateriais}</strong>.
                </p>

                <Aviso>
                  Só os <strong>arquivos</strong> do macro saem, pelo robô da
                  conversa — o macro não é executado, então nenhum texto,
                  atribuição ou etiqueta dele acontece. Antes de mandar, o
                  sistema confere ao vivo que a conversa ainda é do robô.
                </Aviso>

                {materiaisDisponiveis.erro ? (
                  <Aviso tone="danger">
                    Não consegui ler os macros: {materiaisDisponiveis.erro}
                  </Aviso>
                ) : materiaisDisponiveis.lista.length === 0 ? (
                  <Aviso>
                    Nenhum macro global com imagem começa pelos prefixos abaixo.
                  </Aviso>
                ) : (
                  <Tabela
                    cabecalho={
                      <>
                        <th>Material (nome do macro)</th>
                        <th className="text-right">Imagens</th>
                      </>
                    }
                  >
                    {materiaisDisponiveis.lista.map((m) => (
                      <tr key={m.id}>
                        <td>{m.nome}</td>
                        <td className="text-right tabular-nums">{m.arquivos.length}</td>
                      </tr>
                    ))}
                  </Tabela>
                )}

                <MateriaisConfigForm
                  habilitada={materiais?.enabled ?? false}
                  prefixos={configMateriais.prefixos.join("\n")}
                  somenteLeitura={!editavel}
                />
              </Card>
            ),
          },
          {
            id: "aniversario",
            rotulo: "Aniversário",
            icone: <Cake size={14} aria-hidden />,
            conteudo: (
              <div className="space-y-6">
                <Card className="space-y-3">
                  <div className="flex items-center gap-2">
                    <h2 className="font-medium">Presente de aniversário</h2>
                    {aniversario?.enabled ? (
                      <Badge tone="success">ligada</Badge>
                    ) : (
                      <Badge>desligada</Badge>
                    )}
                  </div>

                  <p className="text-sm text-muted">
                    O cliente que recebeu o e-mail de aniversário pede as{" "}
                    {configAniversario.horas} h de sala na conversa. O agente
                    combina sala, dia e horário, confere o CPF ou CNPJ, o
                    aniversário no cadastro do Conexa (até{" "}
                    {configAniversario.diasDepois} dias depois) e a agenda, e
                    registra o pedido. Quem está abaixo recebe um WhatsApp para{" "}
                    <strong>lançar e faturar o pacote</strong> no Conexa (Pré-Venda
                    Pacote de Horas, R$ 0). Assim que a venda aparece paga, o
                    sistema reserva e confirma ao cliente — ninguém precisa
                    reservar. Agentes com a integração ligada:{" "}
                    <strong>{agentesComAniversario}</strong>.
                  </p>

                  <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
                    <li>
                      O agente <strong>nunca oferece</strong> o presente: só
                      registra quando o cliente diz que recebeu o e-mail.
                    </li>
                    <li>
                      O Conexa é conferido a cada 5 minutos, só enquanto houver
                      pedido esperando. Sem o pacote pago em{" "}
                      {configAniversario.prazoHoras} h (ou até 30 min antes da
                      reserva), a conversa vai para{" "}
                      <strong>{configAniversario.atendente}</strong>.
                    </li>
                    <li>
                      A reserva só é confirmada ao cliente se sair{" "}
                      <strong>descontada do pacote</strong>. Se sair como
                      cobrança, a conversa vai para a equipe conferir.
                    </li>
                    <li>
                      Um presente por cliente a cada 300 dias, pelos registros
                      daqui.
                    </li>
                  </ul>

                  <Aviso>
                    Ao faturar a cobrança de R$ 0, o fluxo do n8n que manda o
                    template de &ldquo;fatura disponível&rdquo; manda o link de
                    pagamento ao cliente. Isso é ajuste do lado do n8n.
                  </Aviso>

                  {aniversario?.lastCheckedAt ? (
                    <p className="text-xs text-muted">
                      Última conferência com pedido: {formatarData(aniversario.lastCheckedAt)}
                      {aniversario.lastError ? ` — ${aniversario.lastError}` : ""}
                    </p>
                  ) : null}

                  {editavel ? (
                    <AniversarioConfigForm
                      habilitada={aniversario?.enabled ?? false}
                      avisar={configAniversario.avisar.map((d) => ({
                        nome: d.nome,
                        telefone: formatarTelefone(d.telefone),
                      }))}
                      caixaDoAviso={String(configAniversario.caixaDoAviso)}
                      atendente={configAniversario.atendente}
                      prazoHoras={String(configAniversario.prazoHoras)}
                      diasDepois={String(configAniversario.diasDepois)}
                      confirmacao={configAniversario.confirmacao}
                      entrega={configAniversario.entrega}
                    />
                  ) : (
                    <p className="text-sm text-muted">
                      {configAniversario.avisar.length
                        ? `Avisa ${configAniversario.avisar.length} pessoa(s) por WhatsApp.`
                        : "Ninguém cadastrado para receber o aviso."}
                    </p>
                  )}
                </Card>

                <Card className="space-y-3">
                  <h3 className="font-medium">Últimos pedidos</h3>
                  {presentes.length === 0 ? (
                    <p className="text-sm text-muted">Nenhum pedido ainda.</p>
                  ) : (
                    <Tabela
                      cabecalho={
                        <>
                          <th>Conversa</th>
                          <th>Reserva pedida</th>
                          <th>Situação</th>
                          <th>Quando</th>
                        </>
                      }
                    >
                      {presentes.map((p) => {
                        const link = linkDaConversa(p.chatwootConversationId);
                        return (
                          <tr key={p.id}>
                            <td className="whitespace-nowrap">
                              {link ? (
                                <a href={link} target="_blank" rel="noreferrer" className="text-accent hover:underline">
                                  #{p.chatwootConversationId}
                                </a>
                              ) : (
                                `#${p.chatwootConversationId}`
                              )}
                            </td>
                            <td className="whitespace-nowrap">
                              {p.salaNome ?? `sala ${p.salaId}`}, {p.data.split("-").reverse().slice(0, 2).join("/")}, {p.inicio}–{p.fim}
                            </td>
                            <td>
                              <Badge tone={TOM_DO_PRESENTE[p.status]}>
                                {SITUACAO_DO_PRESENTE[p.status]}
                              </Badge>
                              {p.resultado ? <p className="mt-1 text-xs text-muted">{p.resultado}</p> : null}
                            </td>
                            <td className="whitespace-nowrap tabular-nums">{formatarData(p.criadoEm)}</td>
                          </tr>
                        );
                      })}
                    </Tabela>
                  )}
                </Card>
              </div>
            ),
          },
          {
            id: "avisos",
            rotulo: "Aviso à equipe",
            icone: <BellRing size={14} aria-hidden />,
            conteudo: (
              <Card className="space-y-3">
                <div className="flex items-center gap-2">
                  <h2 className="font-medium">Aviso à equipe por WhatsApp</h2>
                  {avisos?.enabled ? (
                    <Badge tone="success">ligada</Badge>
                  ) : (
                    <Badge>desligada</Badge>
                  )}
                </div>

                <p className="text-sm text-muted">
                  O agente manda um recado curto por WhatsApp a quem está
                  cadastrado abaixo, pela caixa {configAvisos.caixaId} — por
                  exemplo, o resultado da avaliação semanal do jardim. Agentes
                  com a integração ligada: <strong>{agentesComAvisos}</strong>.
                </p>

                <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
                  <li>
                    O agente <strong>escolhe entre os nomes</strong> do cadastro:
                    número que não está aqui não recebe nada, e nome que casa com
                    duas pessoas é recusado.
                  </li>
                  <li>
                    O recado sai com a marca &ldquo;🤖 Aviso automático&rdquo; e o
                    nome do agente, em nome de quem é dono do token de
                    Integrações → Chatwoot.
                  </li>
                  <li>
                    O mesmo recado não sai duas vezes para a mesma pessoa em 12
                    h. No playground, o envio é só simulado.
                  </li>
                </ul>

                {editavel ? (
                  <AvisosConfigForm
                    habilitada={avisos?.enabled ?? false}
                    destinatarios={configAvisos.destinatarios.map((d) => ({
                      nome: d.nome,
                      telefone: formatarTelefone(d.telefone),
                    }))}
                    caixaId={String(configAvisos.caixaId)}
                  />
                ) : (
                  <p className="text-sm text-muted">
                    {configAvisos.destinatarios.length
                      ? `Pode avisar ${configAvisos.destinatarios.length} pessoa(s) por WhatsApp.`
                      : "Ninguém cadastrado para receber o aviso."}
                  </p>
                )}
              </Card>
            ),
          },
          {
            id: "nps",
            rotulo: "NPS",
            icone: <Star size={14} aria-hidden />,
            conteudo: (
              <div className="space-y-6">
                <Card className="space-y-3">
                  <div className="flex items-center gap-2">
                    <h2 className="font-medium">Pesquisa de satisfação (NPS)</h2>
                    {nps?.enabled ? (
                      <Badge tone="success">ligada</Badge>
                    ) : (
                      <Badge>desligada</Badge>
                    )}
                  </div>

                  <p className="text-sm text-muted">
                    Quando alguém da equipe marca o checkbox numa conversa, o
                    robô da caixa desatribui a conversa e manda a pesquisa.{" "}
                    <strong>Sem modelo</strong>: as mensagens são as fixas
                    abaixo, e a nota é lida pelo sistema antes de chegar a
                    qualquer agente.
                  </p>

                  <ul className="list-disc space-y-1 pl-5 text-sm leading-relaxed text-muted">
                    <li>
                      <strong>Nota é a mensagem que é só o número de 1 a 5</strong>{" "}
                      — com estrelas, “nota” ou pontuação em volta. Qualquer
                      outra resposta encerra a pesquisa, sem lembrete, e o agente
                      atende.
                    </li>
                    <li>
                      Sem nota: lembrete depois de{" "}
                      {configNps.horasAteLembrete.toLocaleString("pt-BR")} h
                      {configNps.horasAteSegundoLembrete > 0 ? (
                        <>
                          , o último{" "}
                          {configNps.horasAteSegundoLembrete.toLocaleString("pt-BR")} h
                          depois (só entre {configNps.horaDeInicio}h e{" "}
                          {configNps.horaDeFim}h)
                        </>
                      ) : null}
                      , e a conversa é resolvida{" "}
                      {configNps.horasAteEncerrar.toLocaleString("pt-BR")} h
                      depois do último. Se uma pessoa assumir ou escrever antes,
                      a pesquisa não faz mais nada.
                    </li>
                    <li>
                      Com nota: a resposta sai na hora, e a conversa é resolvida
                      quando o cliente fica {configNps.minutosAposNota} min sem
                      escrever. O que ele escrever nesse meio é complemento e{" "}
                      <strong>não aciona o agente</strong>.
                    </li>
                    <li>
                      A nota vai para a task que um agente criou nesta conversa;
                      sem ela, para a mais recente do telefone nos últimos 30
                      dias, em cada lista. Sem nenhuma, fica numa nota interna.{" "}
                      <strong>O status da task não é alterado.</strong>
                    </li>
                    <li>
                      O mesmo telefone não recebe a pesquisa de novo em{" "}
                      {configNps.horasEntrePesquisas} h.
                    </li>
                    <li>
                      <strong>Atendimento feito só pelo robô</strong>: ninguém
                      clica no botão, então quem marca o fim é o agente. Depois
                      de concluir o pedido (2ª via enviada, reserva confirmada),
                      ele registra o prazo do cliente com a ação “pesquisa”; se o
                      cliente ficar em silêncio, a mesma pesquisa sai sozinha. Se
                      ela não puder sair (telefone que respondeu há pouco, caixa
                      de fora), a conversa só é resolvida.{" "}
                      {configNps.automatica ? "Ligada." : "Desligada nesta tela."}
                    </li>
                  </ul>

                  <Aviso tone="danger">
                    Com o fluxo “NPS SEAHUB” publicado no n8n, ligar aqui faz o
                    cliente receber a pesquisa <strong>em dobro</strong>.
                  </Aviso>

                  <NpsConfigForm
                    valores={{
                      checkbox: configNps.checkbox,
                      caixas: configNps.caixas.join(", "),
                      listasDaNota: configNps.listasDaNota.join("\n"),
                      campoDaNota: configNps.campoDaNota,
                      campoDoTelefone: configNps.campoDoTelefone,
                      horasAteLembrete: String(configNps.horasAteLembrete).replace(".", ","),
                      horasAteSegundoLembrete: String(configNps.horasAteSegundoLembrete).replace(".", ","),
                      horaDeInicio: String(configNps.horaDeInicio),
                      horaDeFim: String(configNps.horaDeFim),
                      horasAteEncerrar: String(configNps.horasAteEncerrar).replace(".", ","),
                      minutosAposNota: String(configNps.minutosAposNota),
                      horasEntrePesquisas: String(configNps.horasEntrePesquisas),
                      textoAgradecimento: configNps.textos.agradecimento,
                      textoConvite: configNps.textos.convite,
                      textoPergunta: configNps.textos.pergunta,
                      textoLembrete: configNps.textos.lembrete,
                      textoUltimoLembrete: configNps.textos.ultimoLembrete,
                      textoNotaBaixa: configNps.textos.notaBaixa,
                      textoNotaAlta: configNps.textos.notaAlta,
                      automatica: configNps.automatica,
                    }}
                    habilitada={nps?.enabled ?? false}
                    somenteLeitura={!editavel}
                  />
                </Card>

                <Card className="space-y-3">
                  <h2 className="text-sm font-semibold">Últimas pesquisas</h2>
                  {pesquisasNps.length === 0 ? (
                    <p className="text-sm text-muted">Nenhuma pesquisa ainda.</p>
                  ) : (
                    <Tabela
                      cabecalho={
                        <>
                          <th>Conversa</th>
                          <th>Situação</th>
                          <th>Nota</th>
                          <th>Marcada em</th>
                          <th>Origem</th>
                          <th>O que aconteceu</th>
                        </>
                      }
                    >
                      {pesquisasNps.map((p) => {
                        const situacao = SITUACAO_DA_PESQUISA[p.status];
                        const link = linkDaConversa(p.chatwootConversationId);
                        return (
                          <tr key={p.id}>
                            <td className="whitespace-nowrap">
                              {link ? (
                                <a
                                  href={link}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-accent hover:underline"
                                >
                                  #{p.chatwootConversationId}
                                </a>
                              ) : (
                                `#${p.chatwootConversationId}`
                              )}
                            </td>
                            <td>
                              <Badge tone={situacao.tom}>{situacao.rotulo}</Badge>
                            </td>
                            <td>{p.nota ?? "—"}</td>
                            <td className="whitespace-nowrap text-muted">
                              {formatarData(p.marcadaEm)}
                            </td>
                            <td className="whitespace-nowrap text-xs text-muted">
                              {p.agentId
                                ? `fim do atendimento · ${nomeDoAgente.get(p.agentId) ?? "agente"}`
                                : "botão NPS"}
                            </td>
                            <td className="min-w-64 text-xs leading-relaxed text-muted">
                              {p.resultado ?? "—"}
                            </td>
                          </tr>
                        );
                      })}
                    </Tabela>
                  )}
                </Card>
              </div>
            ),
          },
          {
            id: "followup",
            rotulo: "Follow-up de reserva",
            icone: <CalendarCheck size={14} aria-hidden />,
            conteudo: (
              <div className="space-y-6">
                <Card className="space-y-3">
                  <div className="flex items-center gap-2">
                    <h2 className="font-medium">Follow-up de reserva</h2>
                    {followup?.enabled ? (
                      <Badge tone={configFollowup.modo === "ligado" ? "success" : "warning"}>
                        {configFollowup.modo === "ligado" ? "ligado" : "ligado em sombra"}
                      </Badge>
                    ) : (
                      <Badge>desligado</Badge>
                    )}
                  </div>

                  <p className="text-sm text-muted">
                    A reserva que um <strong>agente</strong> criou e faturou, e que
                    ainda não aparece paga no Conexa, ganha uma mensagem ao cliente
                    perto do horário, pelo robô da caixa: sala, dia, horário, valor
                    e o link da cobrança, perguntando se está tudo certo.{" "}
                    <strong>Sem modelo</strong>: o texto é o de baixo.
                  </p>

                  <ul className="list-disc space-y-1 pl-5 text-sm leading-relaxed text-muted">
                    <li>
                      Sai {configFollowup.horasAntesDoInicio.toLocaleString("pt-BR")} h
                      antes do início — antes disso, se a janela de 24 h do
                      WhatsApp fosse fechar, porque depois dela a mensagem não
                      chega —, só entre {configFollowup.horaDeInicio}h e{" "}
                      {configFollowup.horaDeFim}h, e nunca antes de{" "}
                      {configFollowup.minutosAposReserva} min depois de reservar.
                    </li>
                    <li>
                      <strong>Paga, do pacote de horas ou cancelada não recebe nada.</strong>{" "}
                      O Conexa é lido na hora do envio.
                    </li>
                    <li>
                      Com uma pessoa da equipe dona da conversa, o cliente não
                      recebe nada: quem atende ganha uma nota interna. Conversa em
                      andamento espera a rodada seguinte.
                    </li>
                    <li>
                      Uma mensagem por reserva. Se o cliente responder, o
                      atendimento segue normalmente; reserva feita pela equipe não
                      entra.
                    </li>
                  </ul>

                  <FollowupConfigForm
                    valores={{
                      modo: configFollowup.modo,
                      horasAntesDoInicio: String(configFollowup.horasAntesDoInicio).replace(".", ","),
                      minutosAposReserva: String(configFollowup.minutosAposReserva),
                      horaDeInicio: String(configFollowup.horaDeInicio),
                      horaDeFim: String(configFollowup.horaDeFim),
                      texto: configFollowup.texto,
                    }}
                    habilitada={followup?.enabled ?? false}
                    somenteLeitura={!editavel}
                  />
                </Card>

                {followup?.enabled ? (
                  <Card className="space-y-3">
                    <h2 className="text-sm font-semibold">Próximas reservas</h2>
                    {proximosFollowups.length === 0 ? (
                      <p className="text-sm text-muted">
                        Nenhuma reserva futura de agente esperando o follow-up.
                      </p>
                    ) : (
                      <Tabela
                        cabecalho={
                          <>
                            <th>Reserva</th>
                            <th>Conversa</th>
                            <th>Começa</th>
                            <th>Follow-up previsto</th>
                          </>
                        }
                      >
                        {proximosFollowups.map((c) => {
                          const link = linkDaConversa(c.chatwootConversationId);
                          return (
                            <tr key={c.reservaId}>
                              <td>{c.reservaId}</td>
                              <td className="whitespace-nowrap">
                                {link ? (
                                  <a
                                    href={link}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="text-accent hover:underline"
                                  >
                                    #{c.chatwootConversationId}
                                  </a>
                                ) : (
                                  `#${c.chatwootConversationId}`
                                )}
                              </td>
                              <td className="whitespace-nowrap text-muted">
                                {formatarData(c.inicio)}
                              </td>
                              <td className="whitespace-nowrap text-muted">
                                {c.previsto ? formatarData(c.previsto) : "sem horário possível"}
                              </td>
                            </tr>
                          );
                        })}
                      </Tabela>
                    )}
                    <p className="text-xs text-muted">
                      A previsão conta a janela do WhatsApp a partir da reserva; se
                      o cliente escreveu depois, o follow-up pode sair mais perto
                      do horário.
                    </p>
                  </Card>
                ) : null}

                <Card className="space-y-3">
                  <h2 className="text-sm font-semibold">O que aconteceu com cada reserva</h2>
                  {desfechosDoFollowup.length === 0 ? (
                    <p className="text-sm text-muted">Nenhuma reserva conferida ainda.</p>
                  ) : (
                    <Tabela
                      cabecalho={
                        <>
                          <th>Reserva</th>
                          <th>Conversa</th>
                          <th>Desfecho</th>
                          <th>Quando</th>
                          <th>Detalhe</th>
                        </>
                      }
                    >
                      {desfechosDoFollowup.map((e) => {
                        const dados = (e.payload ?? {}) as { reservaId?: number; conversa?: number };
                        const link = dados.conversa ? linkDaConversa(dados.conversa) : null;
                        const tom =
                          e.resultado === "enviado"
                            ? "success"
                            : e.resultado === "incerto" || e.resultado === "falhou"
                              ? "danger"
                              : e.resultado === "nota"
                                ? "warning"
                                : undefined;
                        return (
                          <tr key={e.id}>
                            <td>{dados.reservaId ?? "—"}</td>
                            <td className="whitespace-nowrap">
                              {link ? (
                                <a
                                  href={link}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-accent hover:underline"
                                >
                                  #{dados.conversa}
                                </a>
                              ) : dados.conversa ? (
                                `#${dados.conversa}`
                              ) : (
                                "—"
                              )}
                            </td>
                            <td>
                              <Badge tone={tom}>{e.resultado ?? "—"}</Badge>
                            </td>
                            <td className="whitespace-nowrap text-muted">
                              {formatarData(e.createdAt)}
                            </td>
                            <td className="min-w-64 text-xs leading-relaxed text-muted">
                              {e.detalhe ?? "—"}
                            </td>
                          </tr>
                        );
                      })}
                    </Tabela>
                  )}
                </Card>
              </div>
            ),
          },
          {
            id: "extras",
            rotulo: "Extras",
            icone: <ClipboardCheck size={14} aria-hidden />,
            conteudo: (
              <div className="space-y-6">
                <Card className="space-y-3">
                  <div className="flex items-center gap-2">
                    <h2 className="font-medium">Pré-verificação dos extras</h2>
                    {extras?.enabled ? (
                      <Badge tone={configExtras.modo === "ligado" ? "success" : "warning"}>
                        {configExtras.modo === "ligado" ? "ligada" : "ligada em sombra"}
                      </Badge>
                    ) : (
                      <Badge>desligada</Badge>
                    )}
                  </div>

                  <p className="text-sm text-muted">
                    O pedido de extra que o formulário cria em 💳 Atividades
                    financeiro é conferido contra o Conexa: a reserva do cliente
                    naquele dia e turno, o valor pela tabela da taxa (R$ 65 noite e
                    sábado, R$ 85 domingo e feriado), a taxa lançada ao cliente e o
                    mesmo pedido feito duas vezes. <strong>Sem modelo.</strong>
                  </p>

                  <ul className="list-disc space-y-1 pl-5 text-sm leading-relaxed text-muted">
                    <li>
                      Passou em tudo: a tarefa ganha a etiqueta “{configExtras.etiqueta}”
                      e um comentário com as provas. O analista troca para
                      “verificado”, como já faz.
                    </li>
                    <li>
                      Não passou: só o comentário, dizendo o que conferir.
                    </li>
                    <li>
                      <strong>Taxa não lançada ao cliente não segura o pedido</strong>:
                      vira aviso para investigar.
                    </li>
                    <li>
                      Obra, comissão, DL, benefício e evento interno (cliente 190)
                      ficam de fora.
                    </li>
                    <li>
                      Extra de quem está na lista que veio sem o ID CLIENTE vai para
                      conferência, com o comentário dizendo que faltou o cliente.
                    </li>
                    <li>
                      Só mexe em tarefa “solicitado” que ainda não foi marcada como
                      “verificado”. Em sombra, não mexe em nada.
                    </li>
                    <li>
                      <strong>Extras da manutenção</strong> (modo próprio,{" "}
                      {configExtras.manutencao.modo === "ligado"
                        ? "ligado"
                        : configExtras.manutencao.modo === "sombra"
                          ? "em sombra"
                          : "desligado"}
                      ): conferidos quando quem pede põe “verificado”. A data da
                      descrição bate com a Data da Tarefa e não está no futuro, a
                      descrição diz o serviço, há foto, vídeo ou documento anexado, e
                      o mesmo trabalhador não tem outro pedido para o mesmo dia.
                    </li>
                  </ul>

                  <ExtrasConfigForm
                    valores={{
                      modo: configExtras.modo,
                      listaId: configExtras.listaId,
                      etiqueta: configExtras.etiqueta,
                      prestadores: configExtras.prestadores.join("\n"),
                      feriadosLocais: configExtras.feriadosLocais.join("\n"),
                      produtosDeTaxa: configExtras.produtosDeTaxa.join(", "),
                      diasParaTras: String(configExtras.diasParaTras),
                      manutencaoModo: configExtras.manutencao.modo,
                      manutencaoSolicitantes: configExtras.manutencao.solicitantes.join("\n"),
                    }}
                    habilitada={extras?.enabled ?? false}
                    somenteLeitura={!editavel}
                  />
                </Card>

                <Card className="space-y-3">
                  <h2 className="text-sm font-semibold">O que a conferência concluiu</h2>
                  <p className="text-sm text-muted">
                    {leituraDosExtras.porSituacao.pre_verificado} pré-verificados ·{" "}
                    {leituraDosExtras.porSituacao.conferir} para conferir ·{" "}
                    {leituraDosExtras.porSituacao.fora} fora do escopo
                    {leituraDosExtras.porTipo.manutencao.pre_verificado + leituraDosExtras.porTipo.manutencao.conferir > 0
                      ? ` (da manutenção: ${leituraDosExtras.porTipo.manutencao.pre_verificado} pré-verificados, ${leituraDosExtras.porTipo.manutencao.conferir} para conferir)`
                      : ""}
                    .
                    {ultimaRodadaDosExtras?.ultimaEm
                      ? ` Última rodada: ${formatarData(ultimaRodadaDosExtras.ultimaEm)} (${ultimaRodadaDosExtras.resultado ?? "?"}).`
                      : " Nenhuma rodada ainda."}
                  </p>
                  {ultimaRodadaDosExtras?.resultado === "falhou" &&
                  typeof ultimaRodadaDosExtras.resumo?.erro === "string" ? (
                    <Aviso tone="danger">A última rodada falhou: {ultimaRodadaDosExtras.resumo.erro}</Aviso>
                  ) : null}
                  {leituraDosExtras.pedidos.length === 0 ? (
                    <p className="text-sm text-muted">Nenhum pedido conferido ainda.</p>
                  ) : (
                    <Tabela
                      cabecalho={
                        <>
                          <th>Dia</th>
                          <th>Quem fez</th>
                          <th>Cliente</th>
                          <th>Valor</th>
                          <th>Situação</th>
                          <th>Detalhe</th>
                        </>
                      }
                    >
                      {leituraDosExtras.pedidos.map((p) => {
                        return (
                          <tr key={p.tarefaId}>
                            <td className="whitespace-nowrap">
                              {p.tarefaUrl ? (
                                <a
                                  href={p.tarefaUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-accent hover:underline"
                                >
                                  {p.data ? p.data.split("-").reverse().join("/") : "sem data"}
                                </a>
                              ) : p.data ? (
                                p.data.split("-").reverse().join("/")
                              ) : (
                                "sem data"
                              )}
                              {p.turno ? (
                                <span className="text-muted"> · {ROTULO_DO_TURNO[p.turno as Turno] ?? p.turno}</span>
                              ) : null}
                            </td>
                            <td>{p.prestador ?? "—"}</td>
                            <td className="tabular-nums">
                              {p.tipo === "manutencao" ? <span className="text-muted">manutenção</span> : (p.clienteId ?? "—")}
                            </td>
                            <td className="whitespace-nowrap tabular-nums">
                              {p.valor !== null
                                ? p.valor.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })
                                : "—"}
                            </td>
                            <td>
                              <Badge tone={p.situacao === "pre_verificado" ? "success" : "warning"}>
                                {p.situacao === "pre_verificado" ? "pré-verificado" : "conferir"}
                              </Badge>
                            </td>
                            <td className="min-w-64 text-xs leading-relaxed text-muted">
                              {[...p.problemas, ...p.avisos.map((a) => `⚠ ${a}`)].join(" · ") || "confere"}
                              {p.noClickUp ? <span className="block">ClickUp: {p.noClickUp}</span> : null}
                            </td>
                          </tr>
                        );
                      })}
                    </Tabela>
                  )}
                </Card>
              </div>
            ),
          },
          {
            id: "janela",
            rotulo: "Janela",
            icone: <Hourglass size={14} aria-hidden />,
            conteudo: (
              <div className="space-y-6">
                <Card className="space-y-3">
                  <div className="flex items-center gap-2">
                    <h2 className="font-medium">Janela de 24 h do WhatsApp</h2>
                    {janela?.enabled ? (
                      <Badge tone="success">ligada</Badge>
                    ) : (
                      <Badge>desligada</Badge>
                    )}
                    {janela?.enabled && janela.status === IntegrationStatus.ERROR ? (
                      <Badge tone="danger">última conferência falhou</Badge>
                    ) : null}
                  </div>

                  <p className="text-sm text-muted">
                    No WhatsApp oficial, a mensagem escrita só chega ao cliente
                    até 24 h depois da última mensagem <strong>dele</strong>. O
                    Chatwoot não sabe disso nesta caixa, e quem avisa a equipe
                    são as etiquetas. <strong>Sem modelo</strong>: a cada 5
                    minutos o sistema confere as conversas abertas e pendentes.
                  </p>

                  <ul className="list-disc space-y-1 pl-5 text-sm leading-relaxed text-muted">
                    <li>
                      <strong>{configJanela.minutosDeAviso} min antes de fechar</strong>,
                      deixa uma nota interna para quem atende, uma vez por
                      janela. A nota sai pelo robô da caixa.
                    </li>
                    <li>
                      <strong>Quando fecha</strong>, troca{" "}
                      <code>{ETIQUETA_ABERTA}</code> por{" "}
                      <code>{ETIQUETA_FECHADA}</code> e mantém as outras
                      etiquetas.
                    </li>
                    <li>
                      A etiqueta de aberta continua sendo posta pela automação
                      do próprio Chatwoot, a cada mensagem do cliente.
                    </li>
                  </ul>

                  <Aviso tone="warning">
                    Enquanto o fluxo “Follow - UPs Janela de Conversas” estiver
                    publicado no n8n, a conversa que ele pegar ganha as duas
                    notas. Ele também manda o e-mail de “1 mês grátis de Seabox”
                    e o follow-up das 8h ao cliente: desligar o fluxo desliga
                    essas duas coisas, que este sistema não faz.
                  </Aviso>

                  <div className="space-y-1.5">
                    <p className="text-[13px] font-medium">Como a nota sai</p>
                    <p className="rounded-lg border border-line bg-surface-2 p-3 text-sm whitespace-pre-line">
                      {previaDaNota}
                    </p>
                  </div>

                  <JanelaConfigForm
                    habilitada={janela?.enabled ?? false}
                    caixas={configJanela.caixas.join(", ")}
                    minutosDeAviso={String(configJanela.minutosDeAviso)}
                    instrucao={configJanela.instrucao}
                    somenteLeitura={!editavel}
                  />

                  {janela?.lastCheckedAt ? (
                    <p className="text-xs text-muted">
                      Última conferência: {formatarData(janela.lastCheckedAt)}
                      {janela.status === IntegrationStatus.ERROR && janela.lastError
                        ? ` — falhou: ${janela.lastError}`
                        : ""}
                    </p>
                  ) : null}
                </Card>

                <Card className="space-y-3">
                  <h2 className="text-sm font-semibold">Últimas ações</h2>
                  {acoesDaJanela.length === 0 ? (
                    <p className="text-sm text-muted">Nenhuma ainda.</p>
                  ) : (
                    <Tabela
                      cabecalho={
                        <>
                          <th>Conversa</th>
                          <th>O que fez</th>
                          <th>Quando</th>
                        </>
                      }
                    >
                      {acoesDaJanela.map((a) => {
                        const conversa = Number(
                          (a.payload as { conversationId?: unknown } | null)?.conversationId,
                        );
                        const link = Number.isInteger(conversa) ? linkDaConversa(conversa) : null;
                        return (
                          <tr key={a.id}>
                            <td className="whitespace-nowrap">
                              {link ? (
                                <a
                                  href={link}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-accent hover:underline"
                                >
                                  #{conversa}
                                </a>
                              ) : Number.isInteger(conversa) ? (
                                `#${conversa}`
                              ) : (
                                "—"
                              )}
                            </td>
                            <td>
                              <Badge tone={a.resultado === "nota deixada" ? "accent" : "neutral"}>
                                {a.resultado ?? "—"}
                              </Badge>
                              {a.detalhe ? (
                                <span className="ml-2 text-xs text-muted">{a.detalhe}</span>
                              ) : null}
                            </td>
                            <td className="whitespace-nowrap text-muted">
                              {formatarData(a.createdAt)}
                            </td>
                          </tr>
                        );
                      })}
                    </Tabela>
                  )}
                </Card>
              </div>
            ),
          },
          {
            id: "boas-vindas",
            rotulo: "Boas-vindas",
            icone: <Handshake size={14} aria-hidden />,
            conteudo: (
              <div className="space-y-6">
                <Card className="space-y-4">
                  <div className="flex items-center gap-2">
                    <h2 className="font-medium">Template de boas-vindas (WhatsApp oficial)</h2>
                    {boasVindas?.enabled ? (
                      <Badge tone="success">ligado</Badge>
                    ) : (
                      <Badge>desligado</Badge>
                    )}
                    {boasVindas?.enabled && boasVindas.status === IntegrationStatus.ERROR ? (
                      <Badge tone="danger">último envio falhou</Badge>
                    ) : null}
                  </div>

                  <p className="text-sm text-muted">
                    Quem atende roda a macro <strong>{NOME_DA_MACRO}</strong> (Chatwoot →
                    Configurações → Macros) numa conversa. O sistema manda o template pela
                    NotificaMe, deixa uma nota interna com o texto que o cliente recebeu e, se a
                    conversa dele na caixa {configBoasVindas.caixaDoCliente} não tem dono, reabre
                    e atribui a quem clicou. <strong>Sem modelo.</strong> Substitui o fluxo
                    “Template Boas Vindas” do n8n.
                  </p>

                  <ul className="list-disc space-y-1 pl-5 text-sm leading-relaxed text-muted">
                    <li>
                      <strong>Um clique, um envio.</strong> O mesmo número só recebe de novo depois
                      de {configBoasVindas.minutosSemReenvio} min, e há um teto de{" "}
                      {configBoasVindas.tetoPorHora} envios por hora.
                    </li>
                    <li>
                      <strong>Falha não passa em silêncio:</strong> se o template não sair, quem
                      clicou lê o motivo numa nota interna da conversa.
                    </li>
                    <li>
                      <strong>Nunca tira a conversa de quem já está com ela.</strong> Só reabre e
                      atribui o que está sem dono (ou com o robô).
                    </li>
                  </ul>

                  <Aviso tone="warning">
                    <strong>Para passar o envio do n8n para cá:</strong> gere o endereço abaixo, vá em{" "}
                    Chatwoot → Configurações → Macros → “{NOME_DA_MACRO}”, e na ação “Enviar evento de
                    webhook” troque o endereço do n8n por este. Só essa troca muda quem envia; depois
                    de provar com um clique, despublique o fluxo “Template Boas Vindas” no n8n.
                    Enquanto a macro apontar para o n8n, ele continua mandando — e pode mandar em
                    dobro.
                  </Aviso>

                  <BoasVindasConfigForm
                    habilitada={boasVindas?.enabled ?? false}
                    canalId={configBoasVindas.canalId}
                    template={configBoasVindas.template}
                    parametro={configBoasVindas.parametro}
                    idioma={configBoasVindas.idioma}
                    caixaDoCliente={String(configBoasVindas.caixaDoCliente)}
                    minutosSemReenvio={String(configBoasVindas.minutosSemReenvio)}
                    tetoPorHora={String(configBoasVindas.tetoPorHora)}
                    somenteLeitura={!editavel}
                  />

                  <div className="space-y-4 border-t border-line pt-4">
                    <TokenDaNotificaMe
                      hint={boasVindas?.credential?.hint ?? null}
                      podeSalvar={sessao.user.role === UserRole.OWNER}
                    />
                    <EnderecoDaMacro
                      urlBase={`${origem}/api/webhooks/boas-vindas`}
                      geradoEm={configBoasVindas.tokenGeradoEm}
                      podeGerar={sessao.user.role === UserRole.OWNER}
                    />
                    <TestarBoasVindas podeTestar={editavel} />
                  </div>

                  {boasVindas?.lastCheckedAt ? (
                    <p className="text-xs text-muted">
                      Último envio: {formatarData(boasVindas.lastCheckedAt)}
                      {boasVindas.status === IntegrationStatus.ERROR && boasVindas.lastError
                        ? ` — falhou: ${boasVindas.lastError}`
                        : ""}
                    </p>
                  ) : null}
                </Card>

                <Card className="space-y-3">
                  <h2 className="text-sm font-semibold">Últimos envios</h2>
                  <EntregasDoWebhook
                    entregas={entregasDeBoasVindas}
                    semMoldura
                    textoVazio={
                      <>
                        Nenhum clique chegou ainda. Depois de trocar o endereço na macro, o próximo
                        clique aparece aqui.
                      </>
                    }
                    textoSegredoQuebrado={
                      <>
                        A última chamada foi recusada: o endereço cadastrado na macro não confere
                        com o atual. Gere outro e cole na macro de novo.
                      </>
                    }
                  />
                </Card>
              </div>
            ),
          },
          {
            id: "cobranca",
            rotulo: "Cobrança",
            icone: <Receipt size={14} aria-hidden />,
            conteudo: (
              <div className="space-y-6">
                <Card className="space-y-3">
                  <div className="flex items-center gap-2">
                    <h2 className="font-medium">Aviso de cobrança (ClickUp)</h2>
                    {cobranca?.enabled ? (
                      <Badge tone="success">ligado</Badge>
                    ) : (
                      <Badge>desligado</Badge>
                    )}
                  </div>

                  <p className="text-sm text-muted">
                    Ponha a etiqueta <strong>cobranca-1</strong> ou{" "}
                    <strong>cobranca-2</strong> numa task da{" "}
                    <strong>Base de clientes</strong> no ClickUp, e o cliente
                    recebe a mensagem da etiqueta pelo WhatsApp, no número do campo{" "}
                    <strong>CELULAR</strong>. Depois do envio a etiqueta sai e a
                    task ganha um comentário. Sem modelo: as mensagens são as de
                    baixo, letra por letra.
                  </p>

                  <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
                    <li>
                      Confere a cada <strong>30 minutos</strong>, de segunda a
                      sexta, das 8h às 18h. Etiqueta posta fora disso espera.
                    </li>
                    <li>
                      Um envio a cada {configCobranca.intervaloSegundos} segundos, no
                      máximo {configCobranca.tetoPorHora} por hora: a caixa{" "}
                      {configCobranca.caixaId} é conexão não oficial do WhatsApp, e
                      lote disparado de uma vez é como o número é bloqueado.
                    </li>
                    <li>
                      Sem CELULAR válido, ou número recusado, nada sai: a etiqueta{" "}
                      <strong>fica</strong> e a task ganha um comentário dizendo
                      por quê, uma vez só.
                    </li>
                    <li>
                      A mensagem aparece no Chatwoot em nome da pessoa dona do
                      token de Integrações → Chatwoot, com uma nota interna
                      dizendo de qual task veio.
                    </li>
                  </ul>

                  {cobranca?.lastCheckedAt ? (
                    <p className="text-xs text-muted">
                      Última conferência: {formatarData(cobranca.lastCheckedAt)}
                      {cobranca.lastError ? ` — ${cobranca.lastError}` : ""}
                    </p>
                  ) : null}

                  <CobrancaConfigForm
                    habilitada={cobranca?.enabled ?? false}
                    caixaId={String(configCobranca.caixaId)}
                    aposEnviar={configCobranca.aposEnviar}
                    atribuirA={configCobranca.atribuirA}
                    mensagem1={configCobranca.mensagens["cobranca-1"]}
                    mensagem2={configCobranca.mensagens["cobranca-2"]}
                    somenteLeitura={!editavel}
                  />
                </Card>

                <Card className="space-y-3">
                  <h3 className="font-medium">Últimos envios</h3>
                  {avisosDeCobranca.length === 0 ? (
                    <p className="text-sm text-muted">Nenhum envio ainda.</p>
                  ) : (
                    <Tabela
                      cabecalho={
                        <>
                          <th>Task</th>
                          <th>Aviso</th>
                          <th>O que aconteceu</th>
                          <th>Conversa</th>
                          <th>Quando</th>
                        </>
                      }
                    >
                      {avisosDeCobranca.map((a) => {
                        const p = (a.payload ?? {}) as {
                          taskUrl?: string | null;
                          taskId?: string;
                          conversaId?: number;
                        };
                        const link = p.conversaId ? linkDaConversa(p.conversaId) : null;
                        return (
                          <tr key={a.id}>
                            <td className="whitespace-nowrap">
                              {p.taskUrl ? (
                                <a href={p.taskUrl} target="_blank" rel="noreferrer" className="text-accent hover:underline">
                                  {p.taskId ?? "task"}
                                </a>
                              ) : (
                                (p.taskId ?? "—")
                              )}
                            </td>
                            <td className="whitespace-nowrap">{a.eventType}</td>
                            <td>
                              <Badge tone={a.resultado === "enviado" ? "success" : a.resultado === "falhou" ? "danger" : "neutral"}>
                                {a.resultado ?? "—"}
                              </Badge>
                              {a.detalhe ? <span className="ml-2 text-xs text-muted">{a.detalhe}</span> : null}
                            </td>
                            <td className="whitespace-nowrap">
                              {link ? (
                                <a href={link} target="_blank" rel="noreferrer" className="text-accent hover:underline">
                                  #{p.conversaId}
                                </a>
                              ) : (
                                "—"
                              )}
                            </td>
                            <td className="whitespace-nowrap tabular-nums">{formatarData(a.createdAt)}</td>
                          </tr>
                        );
                      })}
                    </Tabela>
                  )}
                </Card>
              </div>
            ),
          },
          {
            id: "acompanhamento",
            rotulo: "Acompanhamento",
            icone: <Receipt size={14} aria-hidden />,
            conteudo: (
              <div className="space-y-6">
                <Card className="space-y-3">
                  <div className="flex items-center gap-2">
                    <h2 className="font-medium">Acompanhamento de contratos</h2>
                    {acompanhamento?.enabled ? (
                      <Badge tone="success">ligado</Badge>
                    ) : (
                      <Badge>desligado</Badge>
                    )}
                  </div>

                  <p className="text-sm text-muted">
                    Depois que o agente gera o contrato no Conexa e o documento na
                    ZapSign, o sistema manda ao cliente os <strong>dois links</strong>{" "}
                    pela conversa do WhatsApp, confere pagamento e assinatura de{" "}
                    <strong>10 em 10 minutos</strong>, avisa a cada confirmação e,
                    quando as duas fecham, move a task para <strong>ongoing</strong>.
                    Sem modelo: os textos são fixos.
                  </p>

                  <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
                    <li>
                      A fila são as etiquetas <strong>pagamento pendente</strong> e{" "}
                      <strong>falta assinatura</strong> nas tasks em{" "}
                      <strong>onboarding</strong>. Cada uma sai quando o que ela
                      cobra é confirmado.
                    </li>
                    <li>
                      O link de pagamento é o da <strong>fatura</strong> daquele
                      contrato — o que o cliente abre —, e o de assinatura é o do
                      documento daquela task.
                    </li>
                    <li>
                      ⚠ <strong>Ele fala numa conversa que está com o vendedor</strong>,
                      que é exceção no sistema. Por isso espera quando a equipe
                      acabou de escrever, espera quando o cliente perguntou e
                      ninguém respondeu, e não fala em conversa resolvida.
                    </li>
                    <li>
                      Toda mensagem deixa uma <strong>nota interna</strong> na mesma
                      conversa, dizendo que foi o sistema e que a conversa continua
                      com quem está atendendo.
                    </li>
                    <li>
                      Conversa fechada é <strong>reaberta e devolvida</strong> a quem
                      atendeu por último, antes de qualquer mensagem.
                    </li>
                  </ul>

                  <AcompanhamentoConfigForm
                    habilitada={acompanhamento?.enabled ?? false}
                    documentos={
                      typeof (acompanhamento?.config as { documentos?: unknown } | null)
                        ?.documentos === "string"
                        ? ((acompanhamento?.config as { documentos: string }).documentos ?? "")
                        : ""
                    }
                    somenteLeitura={!editavel}
                  />
                </Card>

                <Card className="space-y-3">
                  <h3 className="font-medium">Últimos envios e rodadas</h3>
                  {envosDoAcompanhamento.length === 0 ? (
                    <p className="text-sm text-muted">
                      Nada ainda. Com a integração ligada, cada conferência aparece
                      aqui — inclusive as tasks em que o sistema decidiu NÃO falar, e
                      por quê.
                    </p>
                  ) : (
                    <Tabela
                      cabecalho={
                        <>
                          <th>O quê</th>
                          <th>Resultado</th>
                          <th>Detalhe</th>
                          <th>Quando</th>
                        </>
                      }
                    >
                      {envosDoAcompanhamento.map((e) => (
                        <tr key={e.id}>
                          <td className="whitespace-nowrap">{e.externalId}</td>
                          <td className="whitespace-nowrap">
                            <Badge
                              tone={
                                e.resultado === "enviado"
                                  ? "success"
                                  : e.resultado === "falhou"
                                    ? "danger"
                                    : "neutral"
                              }
                            >
                              {e.resultado ?? "—"}
                            </Badge>
                          </td>
                          <td className="text-xs text-muted">{e.detalhe ?? "—"}</td>
                          <td className="whitespace-nowrap tabular-nums">
                            {formatarData(e.createdAt)}
                          </td>
                        </tr>
                      ))}
                    </Tabela>
                  )}
                </Card>
              </div>
            ),
          },
          {
            id: "renovacao",
            rotulo: "Renovação",
            icone: <RefreshCcw size={14} aria-hidden />,
            conteudo: (
              <div className="space-y-6">
                <Card className="space-y-3">
                  <div className="flex items-center gap-2">
                    <h2 className="font-medium">Renovação de contratos</h2>
                    {renovacao?.enabled &&
                    (configRenovacao.moverParaNotificacao ||
                      configRenovacao.fecharNoPagamento ||
                      configRenovacao.avancarDatas === "ligado" ||
                      configRenovacao.avisarPorWhatsapp === "ligado" ||
                      configRenovacao.avisoNoChat === "ligado") ? (
                      <Badge tone="success">ligada</Badge>
                    ) : (
                      <Badge>desligada</Badge>
                    )}
                  </div>

                  <p className="text-sm text-muted">
                    O que o sistema faz <strong>sozinho</strong> depois que a equipe
                    aplica o reajuste no Conexa. A leitura da leva e a propagação do
                    reajuste para a tarefa (valor, percentual e o status até “pg
                    pendente”) <strong>já rodam sem chave</strong> — não escrevem
                    nada que chegue ao cliente. As partes abaixo chegam, por isso
                    nascem desligadas e cada uma se liga separada.
                  </p>

                  <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
                    <li>
                      A contagem dos 2 dias vem do próprio ClickUp (desde quando a
                      tarefa entrou no status), não de um relógio nosso.
                    </li>
                    <li>
                      Sala privativa <strong>não</strong> é movida sozinha: a equipe
                      conversa com o cliente durante a renovação.
                    </li>
                    <li>
                      Tarefa sem data de reajuste, ou com a data já vencida, fica
                      parada e aparece abaixo com o motivo — nenhum e-mail sai por ela.
                    </li>
                    <li>
                      Roda de 30 em 30 minutos, em horário comercial, com teto de 10
                      tarefas por conferência.
                    </li>
                  </ul>

                  <RenovacaoConfigForm
                    geral={renovacao?.enabled ?? false}
                    moverParaNotificacao={configRenovacao.moverParaNotificacao}
                    fecharNoPagamento={configRenovacao.fecharNoPagamento}
                    avancarDatas={configRenovacao.avancarDatas}
                    avisarPorWhatsapp={configRenovacao.avisarPorWhatsapp}
                    whatsappAtribuirA={configRenovacao.whatsappAtribuirA}
                    whatsappTexto={configRenovacao.whatsappTexto}
                    textoPadrao={TEXTO_PADRAO_ONE}
                    temEndereco={!!configRenovacao.tokenHash}
                    avisoNoChat={configRenovacao.avisoNoChat}
                    chatMencionarTodos={configRenovacao.chatMencionarTodos}
                    temWebhookDoChat={!!configRenovacao.chatWebhookDica}
                    somenteLeitura={!editavel}
                  />

                  <WebhookDoChat
                    dica={configRenovacao.chatWebhookDica}
                    podeEditar={sessao.user.role === UserRole.OWNER}
                    podeTestar={editavel}
                  />

                  <EnderecoDasDatas
                    urlBase={`${origem}/api/webhooks/renovacao`}
                    geradoEm={configRenovacao.tokenGeradoEm}
                    podeGerar={sessao.user.role === UserRole.OWNER}
                  />
                </Card>

                <Card className="space-y-3">
                  <h3 className="font-medium">Últimas conferências</h3>
                  {rodadasDaRenovacao.length === 0 ? (
                    <p className="text-sm text-muted">
                      Nada ainda. Com uma parte ligada, cada conferência aparece aqui —
                      inclusive o que o sistema decidiu NÃO fazer, e por quê.
                    </p>
                  ) : (
                    <Tabela
                      cabecalho={
                        <>
                          <th>O quê</th>
                          <th>Resultado</th>
                          <th>Detalhe</th>
                          <th>Quando</th>
                        </>
                      }
                    >
                      {rodadasDaRenovacao.map((e) => (
                        <tr key={e.id}>
                          <td className="whitespace-nowrap">{e.externalId}</td>
                          <td className="whitespace-nowrap">
                            <Badge tone="neutral">{e.resultado ?? "—"}</Badge>
                          </td>
                          <td className="text-xs text-muted">{e.detalhe ?? "—"}</td>
                          <td className="whitespace-nowrap tabular-nums">
                            {e.processedAt ? formatarData(e.processedAt) : "—"}
                          </td>
                        </tr>
                      ))}
                    </Tabela>
                  )}
                </Card>
              </div>
            ),
          },
          {
            id: "notas-fiscais",
            rotulo: "Notas fiscais",
            icone: <FileText size={14} aria-hidden />,
            conteudo: (
              <div className="space-y-6">
                <Card className="space-y-3">
                  <div className="flex items-center gap-2">
                    <h2 className="font-medium">Notas fiscais (Spedy)</h2>
                    {emitindo ? (
                      <Badge tone="warning">emitindo</Badge>
                    ) : notasFiscais?.enabled ? (
                      <Badge tone="accent">modo sombra</Badge>
                    ) : (
                      <Badge>desligado</Badge>
                    )}
                  </div>

                  <p className="text-sm text-muted">
                    Vai substituir os dois fluxos de emissão do n8n, agora com o{" "}
                    <strong>código de serviço certo</strong> em cada nota. O código sai
                    da <strong>categoria de serviço</strong> que cada produto e cada
                    plano têm no Conexa, pela tabela de baixo.
                  </p>

                  {emitindo ? (
                    <Aviso tone="warning">
                      <strong>A emissão está ligada.</strong> As cobranças prontas e liberadas
                      (abaixo) viram nota fiscal real na Spedy. A nota sai pelo valor{" "}
                      <strong>pago</strong>, com o código de tributação da tabela e a competência no{" "}
                      <strong>dia da quitação</strong> (na nota da geração da cobrança, o dia da
                      emissão). Nada é cancelado ou apagado por aqui: isso é feito na tela da Spedy.
                    </Aviso>
                  ) : (
                    <Aviso tone="warning">
                      O sistema lê as cobranças pagas no Conexa e registra a nota que emitiria
                      (<strong>modo sombra</strong>). <strong>Nenhuma nota é emitida</strong>, a
                      Spedy não é chamada, e o n8n continua emitindo como sempre. Serve para
                      conferir, cobrança por cobrança, se o código e o valor estão certos antes de
                      trocar. A emissão tem chave própria, mais abaixo, e nasce desligada.
                    </Aviso>
                  )}

                  <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
                    <li>
                      Confere a cada <strong>30 minutos</strong>, a qualquer hora (Pix
                      cai de madrugada também).
                    </li>
                    <li>
                      Cobrança com dois códigos vira <strong>duas notas</strong>: uma
                      NFS-e carrega um código só.
                    </li>
                    <li>
                      Item cobrado sem código deixa a cobrança inteira{" "}
                      <strong>aguardando código</strong>. Retenção de ISS e vendas que
                      não somam o valor da cobrança vão para <strong>conferir</strong>.
                    </li>
                    <li>
                      Itens de R$ 0 (reserva descontada do pacote) ficam fora da nota.
                    </li>
                  </ul>

                  {notasFiscais?.lastCheckedAt ? (
                    <p className="text-xs text-muted">
                      Última conferência: {formatarData(notasFiscais.lastCheckedAt)}
                      {notasFiscais.lastError ? ` — ${notasFiscais.lastError}` : ""}
                    </p>
                  ) : null}
                  {categoriasFiscais.erro ? (
                    <Aviso tone="danger">
                      Não consegui ler as categorias do Conexa agora (
                      {categoriasFiscais.erro}). Os códigos já gravados continuam
                      valendo.
                    </Aviso>
                  ) : null}

                  <NotasFiscaisConfigForm
                    versao={versaoDaConfig(notasFiscais?.config, notasFiscais?.enabled)}
                    habilitada={notasFiscais?.enabled ?? false}
                    inicio={configNotas.inicio ?? ""}
                    categorias={linhasDeCategoria}
                    codigoReservaDeSala={configNotas.codigoReservaDeSala}
                    codigoSemVenda={configNotas.codigoSemVenda}
                    clientes={clientesEmTexto(configNotas)}
                    produtos={produtosEmTexto(configNotas)}
                    emissao={{
                      ligada: configNotas.emissao.ligada,
                      soCobrancas: configNotas.emissao.soCobrancas.join(" "),
                      aPartirDe: configNotas.emissao.aPartirDe ?? "",
                      enviarEmailAoCliente: configNotas.emissao.enviarEmailAoCliente,
                      emailsDeAviso: configNotas.emissao.emailsDeAviso.join(" "),
                      cautela: String(configNotas.emissao.cautela),
                      pausadaMotivo: configNotas.emissao.pausadaMotivo,
                      codigosEmEspera: configNotas.emissao.codigosEmEspera.join(" "),
                      retidas: cobrancasRetidas,
                      tipoQuitacao: configNotas.emissao.tipoDeOperacao.quitacao,
                      tipoGeracao: configNotas.emissao.tipoDeOperacao.geracao,
                    }}
                    chaves={chavesDaSpedy}
                    emailNoServidor={emailNoServidor()}
                    somenteLeitura={!editavel}
                  />
                </Card>

                <AvisoDoConexa
                  urlBase={`${origem}/api/webhooks/conexa`}
                  geradoEm={configNotas.aviso.geradoEm}
                  entregas={entregasDoAvisoDoConexa}
                  podeGerar={sessao.user.role === UserRole.OWNER}
                />

                <Card className="space-y-3">
                  <h3 className="font-medium">Notas emitidas na Spedy</h3>
                  <p className="text-sm text-muted">
                    {notasEmitidas.contagem.AUTORIZADA} autorizada(s) · {notasEmitidas.contagem.ENVIADA}{" "}
                    na fila da prefeitura · {notasEmitidas.contagem.REJEITADA} rejeitada(s) ·{" "}
                    {notasEmitidas.contagem.FALHOU} com falha · {notasEmitidas.contagem.INCERTA} sem
                    resposta
                    {notasEmitidas.contagem.RESERVADA > 0
                      ? ` · ${notasEmitidas.contagem.RESERVADA} esperando a próxima rodada`
                      : ""}
                    .
                  </p>
                  {notasEmitidas.contagem.REJEITADA + notasEmitidas.contagem.FALHOU > 0 ? (
                    <Aviso tone="danger">
                      Há nota que precisa de uma pessoa: rejeitada pela prefeitura ou parada por
                      cadastro do cliente. O motivo está na linha, e a equipe recebe por e-mail
                      (se a Resend e os destinatários estiverem configurados). A nota fica
                      guardada: corrigida a causa, use <strong>Tentar de novo</strong> na linha e
                      a mesma nota é reenviada, sem gastar outro número. Passada a cautela isso{" "}
                      <strong>não para</strong> a emissão das outras notas (na cautela, qualquer
                      problema a desliga).
                    </Aviso>
                  ) : null}
                  {notasEmitidas.ultimas.length === 0 ? (
                    <p className="text-sm text-muted">Nenhuma nota enviada ainda.</p>
                  ) : (
                    <Tabela
                      cabecalho={
                        <>
                          <th>Cobrança</th>
                          <th>Empresa</th>
                          <th>Código</th>
                          <th className="text-right">Valor</th>
                          <th>Situação</th>
                          <th>
                            <span className="sr-only">Ação</span>
                          </th>
                        </>
                      }
                    >
                      {notasEmitidas.ultimas.map((n) => (
                        <tr key={n.id} className="align-top">
                          <td className="whitespace-nowrap tabular-nums">#{n.cobrancaId}</td>
                          <td className="whitespace-nowrap">{n.empresa}</td>
                          <td className="whitespace-nowrap tabular-nums">{n.codigo}</td>
                          <td className="whitespace-nowrap text-right tabular-nums">
                            {formatarReais(n.valorCentavos)}
                          </td>
                          <td>
                            <Badge
                              tone={
                                n.situacao === "AUTORIZADA"
                                  ? "success"
                                  : n.situacao === "REJEITADA" || n.situacao === "FALHOU"
                                    ? "danger"
                                    : "accent"
                              }
                            >
                              {n.situacao === "AUTORIZADA" && n.numero ? `nº ${n.numero}` : n.situacao.toLowerCase()}
                            </Badge>
                            {n.motivo ? (
                              <span className="mt-1 block max-w-md text-xs text-muted">{n.motivo}</span>
                            ) : null}
                          </td>
                          <td>
                            {editavel && (n.situacao === "REJEITADA" || n.situacao === "FALHOU") ? (
                              <BotaoTentarDeNovo chave={n.chave} />
                            ) : n.situacao === "RESERVADA" ? (
                              // A resposta do botão some com ele (a linha muda de situação ao ser liberada):
                              // o que ela dizia fica aqui, no estado da nota.
                              <span className="block max-w-xs text-xs text-muted">
                                {impedimentosDaReservada(n).length
                                  ? `Na fila, mas não sai agora: ${impedimentosDaReservada(n).join("; ")}.`
                                  : "Na fila: sai na próxima rodada (até 5 minutos), sem gastar outro número."}
                              </span>
                            ) : null}
                          </td>
                        </tr>
                      ))}
                    </Tabela>
                  )}
                </Card>

                <Card className="space-y-3">
                  <h3 className="font-medium">Últimas cobranças conferidas</h3>
                  <p className="text-sm text-muted">
                    Nos últimos 7 dias: {resumoFiscal.PRONTA} emitiria(m) ·{" "}
                    {resumoFiscal.AGUARDANDO_CLASSIFICACAO} aguardando código ·{" "}
                    {resumoFiscal.CONFERIR} para conferir ·{" "}
                    {resumoFiscal.FORA_DA_REGRA} sem nota.
                  </p>
                  {cobrancasFiscais.length === 0 ? (
                    <p className="text-sm text-muted">Nenhuma cobrança conferida ainda.</p>
                  ) : (
                    <Tabela
                      cabecalho={
                        <>
                          <th>Paga em</th>
                          <th>Cobrança</th>
                          <th className="text-right">Valor</th>
                          <th>Nota que emitiria</th>
                          <th>Situação</th>
                        </>
                      }
                    >
                      {cobrancasFiscais.map((c) => {
                        const notas = (c.notas ?? []) as unknown as NotaPlanejada[];
                        const observacoes = (c.observacoes ?? []) as unknown as string[];
                        return (
                          <tr key={c.id} className="align-top">
                            <td className="whitespace-nowrap tabular-nums">
                              {c.quitadaEm
                                ? `${c.quitadaEm.slice(8, 10)}/${c.quitadaEm.slice(5, 7)}`
                                : "gerada"}
                            </td>
                            <td className="whitespace-nowrap">
                              <span className="tabular-nums">#{c.cobrancaId}</span>
                              <span className="block text-xs text-muted">
                                {nomesDasEmpresas.get(c.empresaId) ?? `unidade ${c.empresaId}`}
                              </span>
                              <span className="block text-xs text-muted tabular-nums">
                                cliente {c.clienteId}
                              </span>
                            </td>
                            <td className="whitespace-nowrap text-right tabular-nums">
                              {formatarReais(c.valorCentavos)}
                            </td>
                            <td className="min-w-44">
                              {notas.length === 0
                                ? "—"
                                : notas.map((n) => (
                                    <span key={n.chave} className="block">
                                      <strong className="tabular-nums">{n.codigo}</strong>{" "}
                                      <span className="tabular-nums">{formatarReais(n.valorCentavos)}</span>
                                      <span className="block whitespace-pre-line text-xs text-muted">
                                        {n.descricao}
                                      </span>
                                    </span>
                                  ))}
                            </td>
                            <td className="min-w-44">
                              <Badge tone={TOM_FISCAL[c.situacao]}>{SITUACAO_FISCAL[c.situacao]}</Badge>
                              {c.motivo ? (
                                <span className="mt-1 block text-xs text-muted">{c.motivo}</span>
                              ) : null}
                              {observacoes.map((o) => (
                                <span key={o} className="block text-xs text-muted">
                                  · {o}
                                </span>
                              ))}
                            </td>
                          </tr>
                        );
                      })}
                    </Tabela>
                  )}
                </Card>
              </div>
            ),
          },
          {
            id: "google",
            // "Google" e não "Google Workspace": é o rótulo mais longo da tira, e
            // com sete abas ele empurrava "Leitura de mídia" para fora da tela.
            // O nome completo está no título do cartão, logo abaixo.
            rotulo: "Google",
            icone: <Table2 size={14} aria-hidden />,
            contador: toolsGoogle,
            alerta: !google?.enabled,
            conteudo: (
              <Card className="space-y-3">
                <div className="flex items-center gap-2">
                  <h2 className="font-medium">Google Workspace</h2>
                  {google?.enabled ? (
                    <Badge tone="success">ligada</Badge>
                  ) : (
                    <Badge>desligada</Badge>
                  )}
                  {google?.status === IntegrationStatus.OK ? (
                    <Badge tone="success">conexão ok</Badge>
                  ) : google?.status === IntegrationStatus.ERROR ? (
                    <Badge tone="danger">falha na conexão</Badge>
                  ) : null}
                </div>

                {/* "Nunca vê um id" era falso: a listagem de pasta devolve o
                    id de cada arquivo. O que sustenta a allowlist é outra
                    afirmação, essa verdadeira — nenhuma tool aceita id de
                    volta; ele aparece no retorno para uma pessoa cadastrar o
                    arquivo. */}
                <p className="text-sm text-muted">
                  Planilhas do Sheets, documentos do Docs e pastas do Drive, por
                  uma conta de serviço. Os arquivos são cadastrados{" "}
                  <strong>por nome</strong>: o agente pede pelo nome,{" "}
                  <strong>nenhuma ferramenta aceita id</strong>, e ele não
                  alcança nada que esteja fora da lista. O agente recebe{" "}
                  {toolsGoogle} ferramenta(s) quando esta integração está ligada
                  para ele.
                </p>

                <GoogleConfigForm
                  contaEmail={contaGoogle?.contaEmail ?? null}
                  projectId={contaGoogle?.projectId ?? null}
                  planilhas={configGoogle.planilhas
                    .map((p) => `${p.nome} = ${p.id}`)
                    .join("\n")}
                  documentos={configGoogle.documentos
                    .map((d) => `${d.nome} = ${d.id}`)
                    .join("\n")}
                  modelos={configGoogle.modelos
                    .map((m) => `${m.nome} = ${m.id}`)
                    .join("\n")}
                  pastas={configGoogle.pastas
                    .map((p) => `${p.nome} = ${p.id}`)
                    .join("\n")}
                  driveCompartilhadoId={configGoogle.driveCompartilhadoId}
                  limiteDeLinhas={configGoogle.limiteDeLinhas}
                  personificar={configGoogle.personificar}
                  habilitada={google?.enabled ?? false}
                  temChave={Boolean(google?.credential)}
                  hintChave={google?.credential?.hint ?? null}
                  somenteLeitura={!editavel}
                  podeEditarCredencial={sessao.user.role === UserRole.OWNER}
                />

                {/* ⚠ Sob a MESMA condição do e-mail da conta de serviço, e não
                    é excesso de zelo: as mensagens de erro de `google/client.ts`
                    interpolam `client_email` e `project_id`. O papel Leitura
                    acabou de ler, poucos blocos acima, que o endereço da conta
                    não aparece para ele — mostrá-lo aqui, dentro do erro,
                    desmentiria a barreira que a própria tela anuncia. Segredo
                    não é, mas tela que contradiz o que promete ensina a não
                    acreditar no resto. */}
                {editavel && google?.lastError ? (
                  <Aviso tone="danger">
                    Último teste falhou: {google.lastError}
                    {google.lastCheckedAt
                      ? ` (${formatarData(google.lastCheckedAt)})`
                      : ""}
                  </Aviso>
                ) : null}
              </Card>
            ),
          },
          {
            id: "midia",
            rotulo: "Leitura de mídia",
            icone: <Ear size={14} aria-hidden />,
            // Ligada globalmente e nenhum agente ligado é o estado que engana:
            // parece funcionando e nenhum atendimento lê nada.
            alerta: Boolean(openai?.enabled) && agentesComMidia === 0,
            conteudo: (
              <div className="space-y-6">
                <Card className="space-y-3">
                  <div className="flex items-center gap-2">
                    <h2 className="font-medium">OpenAI — leitura de mídia</h2>
                    {openai?.enabled ? (
                      <Badge tone="success">ligada</Badge>
                    ) : (
                      <Badge>desligada</Badge>
                    )}
                    {openai?.status === IntegrationStatus.OK ? (
                      <Badge tone="success">conexão ok</Badge>
                    ) : openai?.status === IntegrationStatus.ERROR ? (
                      <Badge tone="danger">falha na conexão</Badge>
                    ) : null}
                  </div>

                  <p className="text-sm text-muted">
                    Áudio, foto e documento que o cliente manda viram texto{" "}
                    <strong>antes</strong> de o agente responder. Não é uma
                    ferramenta que ele escolhe usar: o anexo simplesmente passa a
                    aparecer na mensagem. É a única integração que{" "}
                    <strong>não usa a OpenRouter</strong> — a transcrição é
                    endpoint da OpenAI, e a conta vem separada.
                  </p>

                  {openai?.enabled && agentesComMidia === 0 ? (
                    <Aviso tone="danger">
                      Ligada aqui, mas <strong>nenhum agente</strong> tem a
                      leitura ligada — nenhum anexo será lido. Abra a tela do
                      agente que é dono do bot e ligue em Integrações.
                    </Aviso>
                  ) : null}

                  <OpenAIConfigForm
                    baseUrl={configOpenAI.baseUrl}
                    modeloVisao={configOpenAI.modeloVisao}
                    modeloAudio={configOpenAI.modeloAudio}
                    modeloDocumento={configOpenAI.modeloDocumento}
                    idiomaAudio={configOpenAI.idiomaAudio}
                    lerImagem={configOpenAI.lerImagem}
                    lerAudio={configOpenAI.lerAudio}
                    lerDocumento={configOpenAI.lerDocumento}
                    instrucaoImagem={configOpenAI.instrucaoImagem}
                    instrucaoDocumento={configOpenAI.instrucaoDocumento}
                    tamanhoMaximoMb={configOpenAI.tamanhoMaximoMb}
                    maxAnexosPorTurno={configOpenAI.maxAnexosPorTurno}
                    habilitada={openai?.enabled ?? false}
                    temChave={Boolean(openai?.credential)}
                    hintChave={openai?.credential?.hint ?? null}
                    somenteLeitura={!editavel}
                    podeEditarCredencial={sessao.user.role === UserRole.OWNER}
                    modelos={modelosOpenAI}
                  />

                  {openai?.lastError ? (
                    <Aviso tone="danger">
                      Último teste falhou: {openai.lastError}
                      {openai.lastCheckedAt
                        ? ` (${formatarData(openai.lastCheckedAt)})`
                        : ""}
                    </Aviso>
                  ) : null}
                </Card>

                <Card className="space-y-3">
                  <div>
                    <h2 className="text-sm font-semibold">Últimas leituras</h2>
                    <p className="text-xs text-muted">
                      Cada arquivo é lido <strong>uma vez</strong> e reaproveitado
                      nos turnos seguintes — o worker relê a conversa inteira a
                      cada mensagem, e sem esse reaproveitamento o mesmo áudio
                      seria transcrito de novo toda vez.
                    </p>
                  </div>
                  <LeiturasDeMidia leituras={leituras} />
                </Card>
              </div>
            ),
          },
        ]}
      />
    </div>
  );
}
