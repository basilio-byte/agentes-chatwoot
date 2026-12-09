import { z } from "zod";
import { IntegrationProvider } from "@/generated/prisma/enums";
import type { IntegrationDefinition, ToolContext } from "../types";
import {
  conexaConfigSchema,
  resolverUnidade,
  salaOuErro,
  type ConexaConfig,
} from "./config";
import { ConexaApiError, ConexaClient, juntarPaginas } from "./client";
import {
  corpoDeAtualizacao,
  corpoDeClienteNovo,
  periodoDaAgenda,
} from "./entrada";
import { conferirHorario, instanteEmSaoPaulo } from "./agenda";
import { linksDoContrato } from "./cobranca-do-contrato";
import { escolherSolicitante, pessoaDaApi, pessoaParaCadastrar } from "./solicitante";
import {
  cadastroExistente,
  contratoExistente,
  linkDoClienteNoConexa,
} from "./duplicidade";
import { acharCobrancaDaVenda, situacaoDeFaturamento } from "./faturamento";
import {
  exigenciaDeIdentidade,
  provarIdentidade,
  RECUSA_SEM_CLIENTE,
  RECUSA_SEM_DOCUMENTO,
} from "./identidade";
import {
  acrescentarAnotacao,
  carimboDaAnotacao,
  formatarCliente,
  formatarClienteResumo,
  formatarCobranca,
  formatarContrato,
  formatarPlano,
  formatarReserva,
  semVazios,
  STATUS_PENDENTE,
} from "./formatacao";
// ⚠ O container roda em UTC. Carimbar a anotação com `new Date()` cru poria
// três horas a menos no que uma pessoa vai ler no ERP.
import { agoraEmSaoPaulo } from "@/lib/tempo";

/** Teto por resposta: lista longa só gasta token sem ajudar o modelo. */
const LIMITE = 25;

/**
 * A agenda é a exceção ao `LIMITE`: ela é lida para concluir que um horário está
 * LIVRE, e para isso não pode faltar reserva nenhuma. Percorre as páginas até o
 * teto e, acima dele, diz que a lista não veio inteira.
 */
const POR_PAGINA_DA_AGENDA = 50;
export const TETO_DA_AGENDA = 100;

/**
 * A API recusou ANTES de aplicar? Só um 4xx garante isso.
 *
 * ⚠ 5xx, timeout e queda de rede não dizem se a escrita entrou, e o runner
 * entrega a exceção ao modelo como resultado de tool comum — o que o ensina a
 * corrigir e chamar de novo. Numa reserva, é a mesma sala reservada duas vezes;
 * num cadastro, o cliente duplicado. Mesma doutrina das escritas do Google
 * Sheets: na dúvida, "indeterminado" e mandar conferir.
 */
function ehRecusaDaApi(erro: unknown) {
  return erro instanceof ConexaApiError && erro.status >= 400 && erro.status < 500;
}

function escritaIndeterminada(erro: unknown, comoConferir: string) {
  const motivo = erro instanceof Error ? erro.message : String(erro);
  return {
    resultado: "indeterminado",
    erro: `O Conexa não confirmou a gravação (${motivo.slice(0, 200)}). Ela PODE ter entrado.`,
    comoSeguir: `NÃO repita a chamada. ${comoConferir}`,
  };
}

function contexto(ctx: ToolContext): {
  cliente: ConexaClient;
  config: ConexaConfig;
} {
  if (!ctx.credential) {
    throw new Error("Token de API do Conexa não configurado.");
  }
  const config = conexaConfigSchema.parse(ctx.config);
  return { cliente: new ConexaClient(config, ctx.credential), config };
}

export type Identidade =
  | { ok: true; pessoaId?: number }
  | { ok: false; recusa: { erro: string; comoSeguir: string } };

/**
 * Antes de agir na conta de um cliente: quem pede provou ser ele? (`identidade.ts`)
 *
 * Primeiro o documento do próprio cadastro; só sem ele lê as pessoas
 * vinculadas, para quem reserva pela empresa com o próprio CPF. Nas origens sem
 * cliente do outro lado (mesa, gatilho, agendamento) não consulta nada.
 */
export async function conferirIdentidade(
  cliente: ConexaClient,
  clienteId: number | undefined,
  ctx: ToolContext,
): Promise<Identidade> {
  const exigencia = exigenciaDeIdentidade(ctx);
  if (exigencia.tipo === "livre") return { ok: true };
  if (exigencia.tipo === "semCliente") return { ok: false, recusa: RECUSA_SEM_CLIENTE };
  if (!clienteId) return { ok: false, recusa: RECUSA_SEM_DOCUMENTO };

  const naoConsegui = {
    ok: false as const,
    recusa: {
      erro: "Não consegui ler o cadastro do cliente para conferir o documento, então não fiz nada.",
      comoSeguir: "Tente de novo em instantes. Se persistir, encaminhe para a equipe.",
    },
  };

  let doCliente: Array<string | undefined>;
  try {
    const dados = formatarCliente(await cliente.obterCliente(clienteId));
    doCliente = [dados.cpf, dados.cnpj];
  } catch {
    return naoConsegui;
  }
  if (provarIdentidade({ doCliente }, exigencia.falasDoCliente).comprovado) {
    return { ok: true };
  }

  let pessoas: Awaited<ReturnType<typeof cliente.listarPessoas>>;
  try {
    pessoas = await cliente.listarPessoas({ customerId: clienteId, limit: LIMITE });
  } catch {
    return naoConsegui;
  }
  const prova = provarIdentidade(
    {
      doCliente,
      // Pessoa inativa (ex-sócio, ex-funcionário) não fala mais pela empresa.
      pessoas: pessoas.itens
        .filter((p) => pessoaDaApi(p).ativa !== false)
        .map((p) => ({ id: pessoaDaApi(p).id, cpf: p.cpf == null ? undefined : String(p.cpf) })),
    },
    exigencia.falasDoCliente,
  );
  return prova.comprovado
    ? { ok: true, pessoaId: prova.pessoaId }
    : { ok: false, recusa: RECUSA_SEM_DOCUMENTO };
}

/** O cliente dono de uma reserva, cobrança ou venda, como a API devolve. */
function donoDe(bruto: Record<string, unknown>): number | undefined {
  return typeof bruto.customerId === "number" ? bruto.customerId : undefined;
}

/**
 * A mesma conferência, partindo de uma cobrança. Nas origens sem cliente a
 * provar, nem lê a cobrança — o caminho de antes fica igual.
 */
async function conferirIdentidadeDaCobranca(
  cliente: ConexaClient,
  cobrancaId: number,
  ctx: ToolContext,
): Promise<Identidade> {
  if (exigenciaDeIdentidade(ctx).tipo === "livre") return { ok: true };
  let dono: number | undefined;
  try {
    dono = donoDe(await cliente.obterCobranca(cobrancaId));
  } catch {
    return {
      ok: false,
      recusa: {
        erro: "Não consegui ler a cobrança para conferir de quem ela é, então não mostrei nada.",
        comoSeguir: "Tente de novo em instantes. Se persistir, encaminhe para a equipe.",
      },
    };
  }
  return conferirIdentidade(cliente, dono, ctx);
}

/**
 * A mesma conferência, partindo de uma reserva: o cliente é o dono dela. Nas
 * origens sem cliente a provar, nem lê a reserva — o caminho de antes fica igual.
 */
async function conferirIdentidadeDaReserva(
  cliente: ConexaClient,
  reservaId: number,
  ctx: ToolContext,
): Promise<Identidade> {
  if (exigenciaDeIdentidade(ctx).tipo === "livre") return { ok: true };
  let dono: number | undefined;
  try {
    dono = formatarReserva(await cliente.obterReserva(reservaId)).cliente;
  } catch {
    return {
      ok: false,
      recusa: {
        erro: "Não consegui ler a reserva para conferir de quem ela é, então não fiz nada.",
        comoSeguir: "Tente de novo em instantes. Se persistir, encaminhe para a equipe.",
      },
    };
  }
  return conferirIdentidade(cliente, dono, ctx);
}

/**
 * Traduz o nome da unidade para `companyId`, ou explica o que existe.
 *
 * A Seahub tem mais de uma unidade e `companyId` aparece em quase todo endpoint
 * — deixá-lo implícito faria o agente vender para a unidade errada em silêncio.
 */
function unidadeOuErro(termo: string | undefined, config: ConexaConfig) {
  const { companyId, nomes } = resolverUnidade(termo, config);
  if (companyId) return { companyId };
  return {
    erro: termo
      ? `"${termo}" não é uma unidade cadastrada.`
      : "Nenhuma unidade cadastrada na configuração do Conexa.",
    unidadesDisponiveis: nomes,
  };
}

/** O nome cadastrado de uma unidade, para o modelo e para quem lê o retorno. */
function nomeDaUnidade(companyId: number, config: ConexaConfig) {
  return config.unidades.find((u) => u.companyId === companyId)?.nome ?? `unidade ${companyId}`;
}

const unidadeSchema = z
  .string()
  .optional()
  .describe(
    "Empresa cadastrada na configuração do Conexa — NÃO é o endereço: Seaway, Sebrae e Ayrton Senna não são unidades aqui. Omita para usar a primeira empresa cadastrada.",
  );

export const conexaIntegration: IntegrationDefinition = {
  provider: IntegrationProvider.CONEXA,
  label: "Conexa (ERP)",
  descricao:
    "ERP do coworking: clientes, planos, contratos com assinatura eletrônica, cobranças com Pix e reservas de sala.",
  configSchema: conexaConfigSchema,
  credentialLabel: "Token de API (criado por um administrador no Conexa)",

  async testarConexao(ctx) {
    const { cliente } = contexto(ctx);
    return cliente.testar();
  },

  tools: [
    // ─── Clientes ─────────────────────────────────────────────────────────
    {
      name: "conexa_buscar_cliente",
      categoria: "Clientes",
      description:
        "Procura um cliente no ERP por CPF, CNPJ ou nome. Use ANTES de criar contrato, cobrança ou reserva — quase tudo no Conexa precisa do id do cliente. Devolve id, nome e a unidade de cada cliente; documento e contato ficam em conexa_ver_cliente.",
      inputSchema: z.object({
        cpf: z.string().optional().describe("Só os números."),
        cnpj: z.string().optional().describe("Só os números."),
        nome: z.string().optional().describe("Parte do nome ou razão social."),
        unidade: z
          .string()
          .optional()
          .describe(
            "Empresa cadastrada na configuração do Conexa — NÃO é o endereço: Seaway, Sebrae e Ayrton Senna não são unidades aqui. Omita para procurar primeiro na principal e, sem resultado, nas outras.",
          ),
      }),
      async execute(entrada, ctx) {
        const args = entrada as {
          cpf?: string;
          cnpj?: string;
          nome?: string;
          unidade?: string;
        };
        const { cliente, config } = contexto(ctx);
        const unidade = unidadeOuErro(args.unidade, config);
        if ("erro" in unidade) return unidade;

        if (!args.cpf && !args.cnpj && !args.nome) {
          return { erro: "Informe CPF, CNPJ ou nome para procurar." };
        }

        const filtros = {
          cpf: args.cpf?.replace(/\D/g, ""),
          cnpj: args.cnpj?.replace(/\D/g, ""),
          name: args.nome,
          limit: LIMITE,
        };
        let { itens, temMais } = await cliente.buscarClientes({
          companyId: unidade.companyId,
          ...filtros,
        });

        // ⚠ Sem unidade, a busca olhava SÓ a primeira empresa cadastrada, e um
        // cliente da outra voltava como "não encontrado" — que o agente lê como
        // "não existe". Em 07 e 09/12/2026 o agente de Salas Privativas deixou
        // de criar três contratos assim: os três clientes eram da SEATECH.
        // Procurar nas outras SÓ quando a principal volta vazia mantém igual
        // todo caso que já achava alguém. Unidade pedida explicitamente vale
        // como pedida: quem a informou quer aquela empresa.
        const principal = nomeDaUnidade(unidade.companyId, config);
        const outras = args.unidade
          ? []
          : config.unidades.filter((u) => u.companyId !== unidade.companyId);
        let emOutraUnidade = false;
        if (!itens.length && outras.length) {
          ({ itens, temMais } = await cliente.buscarClientes({
            companyId: outras.map((u) => u.companyId),
            ...filtros,
          }));
          emOutraUnidade = itens.length > 0;
        }

        if (!itens.length) {
          return {
            encontrados: 0,
            aviso: outras.length
              ? `Nenhum cliente com esses dados em nenhuma unidade (procurei em ${[principal, ...outras.map((u) => u.nome)].join(" e ")}).`
              : "Nenhum cliente com esses dados.",
          };
        }
        return {
          encontrados: itens.length,
          temMais,
          clientes: itens.map((c) => semVazios(formatarClienteResumo(c))),
          ...(emOutraUnidade && {
            aviso: `Nada em ${principal}: o cliente acima é de OUTRA unidade, a que vem em "unidade". Use essa unidade nos passos seguintes — os planos se repetem por unidade, com preço diferente, e o contrato precisa ser num plano da unidade do cliente (conexa_listar_planos com unidade igual a esse número).`,
          }),
        };
      },
    },
    {
      name: "conexa_ver_cliente",
      categoria: "Clientes",
      description:
        "Dados completos de um cliente pelo id, incluindo documento e contato — numa conversa, só depois que o cliente informar o CPF ou o CNPJ do cadastro. Use depois de conexa_buscar_cliente, quando precisar de mais do que a lista mostra.",
      inputSchema: z.object({ clienteId: z.number().int().positive() }),
      async execute(entrada, ctx) {
        const { clienteId } = entrada as { clienteId: number };
        const { cliente } = contexto(ctx);
        const bruto = await cliente.obterCliente(clienteId);
        const completo = formatarCliente(bruto);

        // ⚠ Com um cliente na conversa, documento e contato só aparecem depois
        // que ele provou ser do cadastro (`identidade.ts`). Senão, achar pelo
        // NOME e ler a ficha entregaria ao modelo o CPF que ele poderia contar a
        // um impostor — que o digitaria de volta e passaria na trava da reserva.
        const exigencia = exigenciaDeIdentidade(ctx);
        const podeVer =
          exigencia.tipo === "livre" ||
          (exigencia.tipo === "provar" &&
            (provarIdentidade(
              { doCliente: [completo.cpf, completo.cnpj] },
              exigencia.falasDoCliente,
            ).comprovado ||
              (await conferirIdentidade(cliente, clienteId, ctx)).ok));
        if (podeVer) return semVazios(completo);

        return {
          ...semVazios({ ...formatarClienteResumo(bruto), bloqueado: completo.bloqueado }),
          ocultos: "documento, e-mails e telefones",
          aviso:
            "O cliente ainda não informou nesta conversa o CPF ou o CNPJ deste cadastro, então documento e contato ficam ocultos. Peça o documento a ele. NÃO confirme dados de um cadastro achado só pelo nome.",
        };
      },
    },
    {
      name: "conexa_criar_cliente",
      categoria: "Clientes",
      description:
        "Cadastra um cliente novo no ERP. Use só depois de conferir com conexa_buscar_cliente que ele ainda não existe — cadastro duplicado bagunça cobrança e contrato. Se o CPF ou CNPJ já tiver cadastro na unidade, não cria outro: devolve o clienteId que já existe.",
      requiresConfirmation: true,
      inputSchema: z.object({
        nome: z
          .string()
          .min(3)
          .describe("Nome da pessoa; numa empresa, o nome fantasia."),
        razaoSocial: z.string().optional().describe("Só para empresa (CNPJ)."),
        cpf: z.string().optional().describe("Pessoa física. Só os números."),
        cnpj: z.string().optional().describe("Empresa. Só os números."),
        email: z.string().optional(),
        telefone: z.string().optional().describe("Com DDD."),
        unidade: unidadeSchema,
      }),
      async execute(entrada, ctx) {
        const args = entrada as Record<string, string | undefined>;
        const { cliente, config } = contexto(ctx);
        const unidade = unidadeOuErro(args.unidade, config);
        if ("erro" in unidade) return unidade;

        const montado = corpoDeClienteNovo({
          companyId: unidade.companyId,
          nome: args.nome ?? "",
          razaoSocial: args.razaoSocial,
          cpf: args.cpf,
          cnpj: args.cnpj,
          email: args.email,
          telefone: args.telefone,
        });
        if ("erro" in montado) return montado;

        // A trava contra o cadastro em dobro é do código (`duplicidade.ts`): o
        // modelo não vê, no turno seguinte, que já cadastrou.
        const cpf = args.cpf?.replace(/\D/g, "") || undefined;
        const cnpj = args.cnpj?.replace(/\D/g, "") || undefined;
        let existentes: Array<Record<string, unknown>>;
        try {
          ({ itens: existentes } = await cliente.buscarClientes(
            cpf ? { cpf, limit: 50 } : { cnpj, limit: 50 },
          ));
        } catch {
          return {
            criado: false,
            erro: "Não consegui conferir se este CPF/CNPJ já tem cadastro, então não cadastrei — para não duplicar.",
            comoSeguir: "Procure com conexa_buscar_cliente pelo documento; se não achar, tente cadastrar de novo.",
          };
        }
        const existente = cadastroExistente(existentes, unidade.companyId);
        if (existente) {
          return {
            criado: false,
            jaExistia: true,
            clienteId: existente.id,
            ...(existente.ativo ? {} : { inativo: true }),
            observacao: existente.ativo
              ? "Este CPF/CNPJ já tem cadastro nesta unidade: use este clienteId e NÃO cadastre de novo."
              : "Este CPF/CNPJ já tem cadastro nesta unidade, mas está INATIVO: não cadastre de novo; passe para a equipe reativar.",
          };
        }

        let id: number;
        try {
          ({ id } = await cliente.criarCliente(montado.corpo));
        } catch (erro) {
          if (ehRecusaDaApi(erro)) throw erro;
          return escritaIndeterminada(
            erro,
            "Procure antes com conexa_buscar_cliente pelo CPF ou CNPJ: cadastrar de novo às cegas pode duplicar o cliente.",
          );
        }

        return {
          criado: true,
          clienteId: id,
          ...(montado.avisos.length ? { avisos: montado.avisos } : {}),
        };
      },
    },
    {
      name: "conexa_atualizar_cliente",
      categoria: "Clientes",
      description:
        "Corrige dados de um cliente que já existe. E-mail e telefone são ACRESCENTADOS aos que o cadastro já tem — nada é apagado.",
      requiresConfirmation: true,
      inputSchema: z.object({
        clienteId: z.number().int().positive(),
        nome: z.string().optional(),
        email: z.string().optional(),
        telefone: z.string().optional().describe("Com DDD."),
      }),
      async execute(entrada, ctx) {
        const args = entrada as {
          clienteId: number;
          nome?: string;
          email?: string;
          telefone?: string;
        };
        const { cliente } = contexto(ctx);

        // ⚠ Ler IMEDIATAMENTE antes de escrever: `emailsMessage` e `phones` são
        // listas que o PATCH substitui inteiras, e a equipe cadastra ali à mão.
        const atual: Record<string, unknown> =
          args.email || args.telefone ? await cliente.obterCliente(args.clienteId) : {};
        const { corpo, avisos } = corpoDeAtualizacao(atual, args);

        if (!Object.keys(corpo).length) {
          return {
            atualizado: false,
            erro: "Nada para gravar: informe nome, e-mail ou um telefone válido.",
            ...(avisos.length ? { avisos } : {}),
          };
        }

        await cliente.atualizarCliente(args.clienteId, corpo);
        return { atualizado: true, ...(avisos.length ? { avisos } : {}) };
      },
    },

    {
      name: "conexa_anotar_no_cliente",
      categoria: "Clientes",
      description:
        "Acrescenta uma anotação ao campo de observações do cliente no ERP, sem apagar o que já estiver escrito lá. Use para registrar o que a equipe precisa saber depois — combinado feito, restrição do cliente, motivo de um pedido. A anotação fica marcada com a data e com a origem, e NÃO tem desfazer: escreva a versão final de uma vez, e não repita para confirmar. Não use para o que já tem campo próprio (nome, e-mail, telefone) nem para o que é só desta conversa.",
      requiresConfirmation: true,
      inputSchema: z.object({
        clienteId: z.number().int().positive(),
        anotacao: z
          .string()
          .trim()
          .min(3)
          .max(1000)
          .describe(
            "O que registrar, em uma ou duas frases. Escreva para uma pessoa da equipe ler daqui a meses, sem o contexto da conversa.",
          ),
      }),
      async execute(entrada, ctx) {
        const { clienteId, anotacao } = entrada as {
          clienteId: number;
          anotacao: string;
        };
        const { cliente } = contexto(ctx);

        // ⚠ Ler IMEDIATAMENTE antes de escrever. `notes` é um campo único e o
        // PATCH substitui: sem esta leitura, a primeira anotação apagaria tudo
        // que a equipe comercial escreveu à mão, sem erro e sem desfazer.
        //
        // O intervalo entre ler e gravar é uma corrida conhecida e aceita: o
        // Conexa não tem ETag nem `If-Match`, então duas anotações simultâneas
        // no mesmo cliente perdem uma. Mantê-lo curto é tudo que dá para fazer,
        // e o caso é raro — dois atendimentos do MESMO cliente no mesmo
        // segundo. Mesma escolha já feita nos `custom_attributes` do Chatwoot.
        const atual = await cliente.obterCliente(clienteId);
        const agora = agoraEmSaoPaulo();

        const resultado = acrescentarAnotacao(
          (atual as Record<string, unknown>).notes,
          anotacao,
          carimboDaAnotacao(agora, ctx),
        );

        if (resultado.excedeu) {
          // Recusa em vez de cortar: cortar destruiria exatamente o texto
          // humano que este caminho existe para preservar.
          return {
            anotado: false,
            nadaFoiAlterado: true,
            erro: `O campo de observações deste cliente já está cheio demais para receber mais texto sem virar ilegível. Avise que uma pessoa precisa revisar e limpar as observações dele no ERP — não é algo que você possa resolver.`,
          };
        }

        await cliente.atualizarCliente(clienteId, { notes: resultado.texto });

        return {
          anotado: true,
          clienteId,
          observacao:
            "A anotação foi ACRESCENTADA ao que já existia; nada foi apagado.",
        };
      },
    },

    // ─── Pessoas ──────────────────────────────────────────────────────────
    {
      name: "conexa_listar_pessoas",
      categoria: "Pessoas",
      description:
        "Lista as pessoas vinculadas a um cliente. É delas que sai o solicitante de uma reserva e o signatário de um contrato.",
      inputSchema: z.object({
        clienteId: z.number().int().positive(),
        nome: z.string().optional(),
      }),
      async execute(entrada, ctx) {
        const args = entrada as { clienteId: number; nome?: string };
        const { cliente } = contexto(ctx);
        const { itens } = await cliente.listarPessoas({
          customerId: args.clienteId,
          name: args.nome,
          limit: LIMITE,
        });
        return itens.map((p) =>
          semVazios({
            id: p.personId ?? p.id,
            nome: p.name,
            email: p.email,
            cpf: p.cpf,
          }),
        );
      },
    },
    {
      name: "conexa_criar_pessoa",
      categoria: "Pessoas",
      description: "Cadastra uma pessoa vinculada a um cliente.",
      requiresConfirmation: true,
      inputSchema: z.object({
        clienteId: z.number().int().positive(),
        nome: z.string().min(3),
        email: z.string().optional(),
        cpf: z.string().optional(),
      }),
      async execute(entrada, ctx) {
        const args = entrada as {
          clienteId: number;
          nome: string;
          email?: string;
          cpf?: string;
        };
        const { cliente } = contexto(ctx);
        // ⚠ O CPF de uma pessoa vinculada PROVA a identidade do cliente
        // (`identidade.ts`): cadastrar pessoa num cliente que a conversa não
        // provou deixaria qualquer um se vincular a uma empresa e falar por ela.
        const identidade = await conferirIdentidade(cliente, args.clienteId, ctx);
        if (!identidade.ok) return { criado: false, ...identidade.recusa };
        const { id } = await cliente.criarPessoa(
          semVazios({
            customerId: args.clienteId,
            name: args.nome,
            // A API quer LISTA (`emails`): `email` solto seria campo que não existe.
            emails: args.email ? [args.email] : undefined,
            cpf: args.cpf?.replace(/\D/g, ""),
          }),
        );
        return { criado: true, pessoaId: id };
      },
    },

    // ─── Planos e produtos ────────────────────────────────────────────────
    {
      name: "conexa_listar_planos",
      categoria: "Planos e produtos",
      description:
        "Lista os planos ativos com os valores ATUAIS. Use isto em vez de recitar preço de memória: preço muda, e o do ERP é o que vale. Os planos se repetem por unidade, com o mesmo nome e preço diferente: para um contrato, passe em unidade o número da unidade do cliente (o que veio em conexa_buscar_cliente, ex.: \"4\").",
      inputSchema: z.object({
        nome: z.string().optional().describe("Parte do nome do plano."),
        unidade: unidadeSchema,
      }),
      async execute(entrada, ctx) {
        const args = entrada as { nome?: string; unidade?: string };
        const { cliente, config } = contexto(ctx);
        const unidade = unidadeOuErro(args.unidade, config);
        if ("erro" in unidade) return unidade;

        const { itens } = await cliente.listarPlanos({
          companyId: unidade.companyId,
          name: args.nome,
          isActive: 1,
          limit: LIMITE,
        });
        return itens.map((p) => semVazios(formatarPlano(p)));
      },
    },
    {
      name: "conexa_ver_plano",
      categoria: "Planos e produtos",
      description:
        "Detalhes de um plano pelo id, com o valor vigente. Use quando o cliente já escolheu e você precisa confirmar o preço antes de criar o contrato.",
      inputSchema: z.object({ planoId: z.number().int().positive() }),
      async execute(entrada, ctx) {
        const { planoId } = entrada as { planoId: number };
        const { cliente } = contexto(ctx);
        return semVazios(formatarPlano(await cliente.obterPlano(planoId)));
      },
    },
    {
      name: "conexa_listar_produtos",
      categoria: "Planos e produtos",
      description: "Lista produtos e serviços avulsos, com preço atual.",
      inputSchema: z.object({
        nome: z.string().optional(),
        unidade: unidadeSchema,
      }),
      async execute(entrada, ctx) {
        const args = entrada as { nome?: string; unidade?: string };
        const { cliente, config } = contexto(ctx);
        const unidade = unidadeOuErro(args.unidade, config);
        if ("erro" in unidade) return unidade;

        const { itens } = await cliente.listarProdutos({
          companyId: unidade.companyId,
          name: args.nome,
          isActive: 1,
          limit: LIMITE,
        });
        return itens.map((p) =>
          semVazios({ id: p.productId ?? p.id, nome: p.name, valor: p.price }),
        );
      },
    },

    // ─── Contratos ────────────────────────────────────────────────────────
    {
      name: "conexa_criar_contrato",
      categoria: "Contratos",
      description:
        "Cria o contrato do cliente num plano, E JÁ GERA a primeira cobrança dele — o Conexa cria a venda do contrato sozinho, mas não a fatura, e sem ela o cliente não tem como pagar. É o passo que efetiva a venda no ERP e começa a cobrança recorrente. Confirme plano, periodicidade e data de início ANTES de chamar. Se o cliente já tiver contrato ativo NESSE plano, não cria outro: devolve o que já existe. Devolve DOIS endereços, e eles não são a mesma coisa: `linkDePagamentoDoCliente` é o que o cliente abre para pagar, e `telaDoContratoNoErp` é painel interno da equipe — nunca mande o segundo ao cliente. Use os links que vierem; não monte endereço.",
      requiresConfirmation: true,
      inputSchema: z.object({
        clienteId: z.number().int().positive(),
        planoId: z.number().int().positive(),
        // "biennial" (os 24 meses pagos de uma vez) não está na documentação da
        // API, mas é o nome que o próprio Conexa usa no preço dos planos bianuais
        // (Diego, 08/12/2026: o bianual à vista é lançado como "bienal"). Se a API
        // recusar, é 4xx antes de aplicar: nada é criado, e o agente registra.
        periodicidade: z
          .enum(["monthly", "bimonthly", "quarterly", "semester", "yearly", "biennial"])
          .describe(
            "Periodicidade do pagamento, conforme o plano. biennial = os 24 meses de uma vez, só em plano que tenha preço bienal.",
          ),
        inicio: z.string().describe("Data de início, formato AAAA-MM-DD."),
        diaDeVencimento: z
          .number()
          .int()
          .min(1)
          .max(31)
          .optional()
          .describe("Obrigatório no primeiro contrato do cliente."),
        valor: z.number().optional().describe("Só se for diferente do plano."),
        observacoes: z.string().optional(),
      }),
      async execute(entrada, ctx) {
        const args = entrada as {
          clienteId: number;
          planoId: number;
          periodicidade: string;
          inicio: string;
          diaDeVencimento?: number;
          valor?: number;
          observacoes?: string;
        };
        const { cliente, config } = contexto(ctx);

        // ⚠ Contrato duplicado é SEGUNDA COBRANÇA RECORRENTE no cliente, não um
        // cadastro órfão. E o prompt dos agentes de contrato manda repetir o
        // acionamento quando algo falha ("atualize o status para Onboarding"),
        // então a repetição é esperada. Quem confere é o código.
        let jaExiste;
        try {
          const { itens } = await cliente.listarContratos({
            customerId: args.clienteId,
            isActive: 1,
            limit: LIMITE,
          });
          jaExiste = contratoExistente(itens, args.planoId);
        } catch {
          return {
            criado: false,
            erro: "não consegui conferir os contratos que o cliente já tem.",
            comoResolver:
              "Sem essa conferência eu não crio: o risco é o cliente ficar com dois contratos do mesmo plano e ser cobrado duas vezes. Tente de novo; se persistir, peça para alguém criar o contrato no Conexa.",
          };
        }

        if (jaExiste) {
          return {
            criado: false,
            jaExistia: true,
            contratoId: jaExiste.id,
            inicio: jaExiste.inicio,
            ...(await linksDoContrato(cliente, config.baseUrl, args.clienteId, jaExiste.id)),
            observacao:
              "O cliente JÁ tem um contrato ativo neste plano — nenhum contrato novo foi criado, para não gerar cobrança em dobro. Use o contrato acima. Se a contratação for mesmo outra (outro endereço, por exemplo), peça para alguém da equipe criar no Conexa.",
          };
        }

        // ⚠ Plano de OUTRA unidade que a do cliente: os planos se repetem por
        // unidade, com o mesmo nome ("Contrato: Sala 05 - Loja 24" é o 78 na
        // SEAHUB e o 240 na SEATECH, com preços diferentes), e a lista de planos
        // sem unidade só mostra a primeira. Em 09/12/2026 o agente de Salas
        // Privativas apontou o 78 para um cliente da SEATECH; se o tivesse
        // achado, o contrato sairia no plano e no preço da empresa errada. Na
        // dúvida (leitura que falha), não cria, como a conferência acima. Sem a
        // unidade num dos dois (campo ausente), não há o que comparar.
        let unidades: { doCliente?: number; doPlano?: number };
        try {
          const [doCliente, doPlano] = await Promise.all([
            cliente.obterCliente(args.clienteId),
            cliente.obterPlano(args.planoId),
          ]);
          unidades = {
            doCliente: formatarClienteResumo(doCliente).unidade,
            doPlano: formatarPlano(doPlano).unidade,
          };
        } catch {
          return {
            criado: false,
            erro: "não consegui conferir se o plano é da mesma unidade do cliente.",
            comoResolver:
              "Sem essa conferência eu não crio: um contrato no plano de outra unidade sai com o preço e a empresa errados. Tente de novo; se persistir, peça para alguém criar o contrato no Conexa.",
          };
        }
        if (
          unidades.doCliente !== undefined &&
          unidades.doPlano !== undefined &&
          unidades.doCliente !== unidades.doPlano
        ) {
          return {
            criado: false,
            erro: `O plano ${args.planoId} é da unidade ${unidades.doPlano} (${nomeDaUnidade(unidades.doPlano, config)}), e o cliente ${args.clienteId} é da unidade ${unidades.doCliente} (${nomeDaUnidade(unidades.doCliente, config)}). Nenhum contrato foi criado.`,
            comoResolver: `Os planos se repetem por unidade, com o mesmo nome e preço diferente. Procure o plano equivalente com conexa_listar_planos e unidade "${unidades.doCliente}", e crie o contrato com ele.`,
          };
        }

        const { id } = await cliente.criarContrato(
          semVazios({
            customerId: args.clienteId,
            planId: args.planoId,
            paymentFrequency: args.periodicidade,
            startDate: args.inicio,
            dueDay: args.diaDeVencimento,
            amount: args.valor,
            notes: args.observacoes,
          }),
        );
        return {
          criado: true,
          contratoId: id,
          ...(await linksDoContrato(cliente, config.baseUrl, args.clienteId, id)),
          proximoPasso:
            "Para o cliente assinar, chame conexa_enviar_contrato_para_assinatura.",
        };
      },
    },
    {
      name: "conexa_ver_contrato",
      categoria: "Contratos",
      description:
        "Situação de um contrato pelo id: plano, periodicidade, valor e vigência. Use para conferir o que o cliente já tem antes de mudar qualquer coisa.",
      inputSchema: z.object({ contratoId: z.number().int().positive() }),
      async execute(entrada, ctx) {
        const { contratoId } = entrada as { contratoId: number };
        const { cliente } = contexto(ctx);
        return semVazios(formatarContrato(await cliente.obterContrato(contratoId)));
      },
    },
    {
      name: "conexa_listar_contratos",
      categoria: "Contratos",
      description: "Contratos de um cliente. Use para saber o que ele já tem.",
      inputSchema: z.object({
        clienteId: z.number().int().positive(),
        somenteAtivos: z.boolean().optional(),
      }),
      async execute(entrada, ctx) {
        const args = entrada as { clienteId: number; somenteAtivos?: boolean };
        const { cliente } = contexto(ctx);
        const { itens } = await cliente.listarContratos({
          customerId: args.clienteId,
          isActive: args.somenteAtivos === false ? undefined : 1,
          limit: LIMITE,
        });
        return itens.map((c) => semVazios(formatarContrato(c)));
      },
    },
    {
      name: "conexa_enviar_contrato_para_assinatura",
      categoria: "Contratos",
      description:
        "Manda o contrato para assinatura eletrônica. Com entrega por WhatsApp, o cliente assina sem sair da conversa. Chame depois de conexa_criar_contrato.",
      requiresConfirmation: true,
      inputSchema: z.object({
        contratoId: z.number().int().positive(),
        nomeDoSignatario: z.string().min(3),
        entregarPor: z
          .enum(["whatsapp", "email"])
          .describe("Por onde o cliente recebe o link de assinatura."),
        destino: z
          .string()
          .min(5)
          .describe(
            "O e-mail, ou o WhatsApp com DDI e DDD e só números (ex.: 5584999998888).",
          ),
      }),
      async execute(entrada, ctx) {
        const args = entrada as {
          contratoId: number;
          nomeDoSignatario: string;
          entregarPor: "whatsapp" | "email";
          destino: string;
        };
        const { cliente, config } = contexto(ctx);

        // O modelo de contrato é do Conexa e não tem endpoint de listagem — sem
        // ele cadastrado, não há como gerar o PDF para assinar.
        if (!config.contractTemplateId) {
          return {
            erro: "Nenhum modelo de contrato cadastrado na configuração do Conexa.",
            comoResolver:
              "Cadastre o id do modelo em Integrações → Conexa antes de enviar contratos.",
          };
        }

        await cliente.solicitarAssinatura(args.contratoId, {
          contractTemplateId: config.contractTemplateId,
          customerSigners: [
            {
              name: args.nomeDoSignatario,
              deliveryMethod: args.entregarPor,
              deliveryValue:
                args.entregarPor === "whatsapp"
                  ? args.destino.replace(/\D/g, "")
                  : args.destino,
              role: "sign",
            },
          ],
        });
        return {
          enviado: true,
          observacao: `O cliente recebe o link por ${args.entregarPor}. Avise-o e diga que a assinatura é digital.`,
        };
      },
    },
    {
      name: "conexa_encerrar_contrato",
      categoria: "Contratos",
      description:
        "Encerra um contrato com data de término. Cancelamento é decisão comercial — só use se a equipe já autorizou.",
      requiresConfirmation: true,
      inputSchema: z.object({
        contratoId: z.number().int().positive(),
        fim: z.string().describe("Data de encerramento, AAAA-MM-DD."),
        motivo: z.string().optional(),
      }),
      async execute(entrada, ctx) {
        const args = entrada as { contratoId: number; fim: string; motivo?: string };
        const { cliente } = contexto(ctx);
        await cliente.encerrarContrato(
          args.contratoId,
          semVazios({ endDate: args.fim, notes: args.motivo }),
        );
        return { encerrado: true };
      },
    },

    // ─── Cobrança ─────────────────────────────────────────────────────────
    {
      name: "conexa_listar_cobrancas",
      categoria: "Cobrança",
      description:
        "Cobranças de um cliente. Por padrão traz só as PENDENTES, que é o que interessa a quem pede segunda via.",
      inputSchema: z.object({
        clienteId: z.number().int().positive(),
        todas: z
          .boolean()
          .optional()
          .describe("true traz também as pagas e negociadas."),
      }),
      async execute(entrada, ctx) {
        const args = entrada as { clienteId: number; todas?: boolean };
        const { cliente } = contexto(ctx);

        // Boleto, valor e vencimento são do cliente: só para quem provou ser
        // ele (`identidade.ts`). Pedido do usuário em 22/09/2026.
        const identidade = await conferirIdentidade(cliente, args.clienteId, ctx);
        if (!identidade.ok) return identidade.recusa;

        const { itens } = await cliente.listarCobrancas({
          customerId: args.clienteId,
          // `unpaid`, não `open`: filtrar pelo nome errado devolve lista vazia
          // e faria o agente dizer que não há débito a quem está devendo.
          status: args.todas ? undefined : STATUS_PENDENTE,
          limit: LIMITE,
        });

        const cobrancas = itens.map((c) => semVazios(formatarCobranca(c)));
        return cobrancas.length
          ? { total: cobrancas.length, cobrancas }
          : { total: 0, aviso: "Nenhuma cobrança pendente para este cliente." };
      },
    },
    {
      name: "conexa_ver_cobranca",
      categoria: "Cobrança",
      description:
        "Detalhes de uma cobrança, com linha digitável e link do boleto.",
      inputSchema: z.object({ cobrancaId: z.number().int().positive() }),
      async execute(entrada, ctx) {
        const { cobrancaId } = entrada as { cobrancaId: number };
        const { cliente } = contexto(ctx);
        const bruta = await cliente.obterCobranca(cobrancaId);
        const identidade = await conferirIdentidade(cliente, donoDe(bruta), ctx);
        if (!identidade.ok) return identidade.recusa;
        return semVazios(formatarCobranca(bruta));
      },
    },
    {
      name: "conexa_pix_da_cobranca",
      categoria: "Cobrança",
      description:
        "Código Pix copia-e-cola de uma cobrança. Consulte SEMPRE na hora de mandar: depois do vencimento o Conexa gera um Pix novo, com juros e multa.",
      inputSchema: z.object({ cobrancaId: z.number().int().positive() }),
      async execute(entrada, ctx) {
        const { cobrancaId } = entrada as { cobrancaId: number };
        const { cliente } = contexto(ctx);
        const identidade = await conferirIdentidadeDaCobranca(cliente, cobrancaId, ctx);
        if (!identidade.ok) return identidade.recusa;
        const pix = await cliente.obterPix(cobrancaId);
        if (!pix.copyPasteCode) {
          return { erro: "Esta cobrança não tem Pix disponível." };
        }
        // O QR vem em base64 e não serve para o modelo — só pesaria o contexto.
        return { copiaECola: pix.copyPasteCode };
      },
    },
    {
      name: "conexa_criar_cobranca",
      categoria: "Cobrança",
      description:
        "Fatura vendas já lançadas, gerando uma cobrança. Todas as vendas precisam ser do mesmo cliente.",
      requiresConfirmation: true,
      inputSchema: z.object({
        vendaIds: z.array(z.number().int().positive()).min(1),
        vencimento: z.string().optional().describe("AAAA-MM-DD."),
        observacoes: z.string().optional(),
      }),
      async execute(entrada, ctx) {
        const args = entrada as {
          vendaIds: number[];
          vencimento?: string;
          observacoes?: string;
        };
        const { cliente } = contexto(ctx);

        // Cobrança no nome de alguém só para quem provou ser esse alguém. Nas
        // origens sem cliente a provar, nem lê as vendas.
        if (exigenciaDeIdentidade(ctx).tipo !== "livre") {
          for (const vendaId of args.vendaIds) {
            let dono: number | undefined;
            try {
              dono = donoDe(await cliente.obterVenda(vendaId));
            } catch {
              return {
                criada: false,
                erro: `Não consegui ler a venda ${vendaId} para conferir de quem ela é, então não cobrei.`,
                comoSeguir: "Tente de novo em instantes. Se persistir, encaminhe para a equipe.",
              };
            }
            const identidade = await conferirIdentidade(cliente, dono, ctx);
            if (!identidade.ok) return { criada: false, ...identidade.recusa };
          }
        }

        const { id } = await cliente.criarCobranca({
          salesIds: args.vendaIds,
          dueDate: args.vencimento,
          notes: args.observacoes,
        });
        return { criada: true, cobrancaId: id };
      },
    },

    // ─── Reservas de sala ─────────────────────────────────────────────────
    {
      name: "conexa_listar_reservas",
      categoria: "Reservas de sala",
      description:
        "Reservas já feitas. Serve também para ver DISPONIBILIDADE: o Conexa não tem consulta de horário livre, então liste o que já está ocupado na sala e no dia. Só conclua que um horário está livre se a resposta vier com completa: true. Reserva com status cancelled ou billedCancelled não ocupa mais o horário.",
      inputSchema: z.object({
        sala: z
          .string()
          .optional()
          .describe(
            "O salaId de uma reserva listada (ex.: 2107) ou o nome cadastrado na configuração. NÃO use o número do nome da sala: \"Sala 03\" não é 3.",
          ),
        clienteId: z.number().int().positive().optional(),
        de: z
          .string()
          .optional()
          .describe("Início do período: o dia, AAAA-MM-DD (vale o dia inteiro, horário de São Paulo)."),
        ate: z
          .string()
          .optional()
          .describe("Fim do período: o dia, AAAA-MM-DD (inclui o dia inteiro)."),
      }),
      async execute(entrada, ctx) {
        const args = entrada as {
          sala?: string;
          clienteId?: number;
          de?: string;
          ate?: string;
        };
        const { cliente, config } = contexto(ctx);

        const sala = salaOuErro(args.sala, config);
        if ("erro" in sala) return sala;
        const periodo = periodoDaAgenda(args.de, args.ate);
        if ("erro" in periodo) return periodo;

        const { itens, completo } = await juntarPaginas(
          ({ offset, limit }) =>
            cliente.listarReservas({
              roomId: sala.roomId,
              customerId: args.clienteId,
              bookingDateTimeFrom: periodo.de,
              bookingDateTimeTo: periodo.ate,
              limit,
              offset,
            }),
          { porPagina: POR_PAGINA_DA_AGENDA, teto: TETO_DA_AGENDA },
        );
        const reservas = itens.map((r) => semVazios(formatarReserva(r)));

        if (!completo) {
          return {
            total: reservas.length,
            completa: false,
            aviso: `Há mais reservas no período do que as ${reservas.length} mostradas. NÃO conclua que um horário está livre por esta lista: consulte de novo filtrando pela sala (salaId) e por um período menor.`,
            reservas,
          };
        }
        if (sala.roomId && !reservas.length) {
          return {
            total: 0,
            completa: true,
            aviso: `Nenhuma reserva na sala ${sala.roomId} no período. Isso só quer dizer "livre" se ${sala.roomId} for um salaId que apareceu na agenda — um número de sala errado também volta vazio.`,
            reservas,
          };
        }
        return { total: reservas.length, completa: true, reservas };
      },
    },
    {
      name: "conexa_criar_reserva",
      categoria: "Reservas de sala",
      description:
        "Reserva uma sala. A ferramenta confere a agenda do dia e RECUSA se o horário estiver ocupado, devolvendo o que ocupa — o Conexa não avisa sobre conflito de forma clara, então a trava é aqui. Ainda assim consulte a agenda antes com conexa_listar_reservas: é dela que saem as alternativas para oferecer ao cliente. O retorno traz a sala e o horário que o Conexa gravou: é isso que se confirma ao cliente.",
      requiresConfirmation: true,
      inputSchema: z.object({
        clienteId: z.number().int().positive(),
        sala: z
          .string()
          .describe(
            "O salaId de uma reserva listada (ex.: 2107) ou o nome cadastrado na configuração. NÃO use o número do nome da sala: \"Sala 03\" não é 3.",
          ),
        data: z.string().describe("AAAA-MM-DD."),
        inicio: z.string().describe("HH:MM."),
        fim: z.string().describe("HH:MM."),
        solicitanteId: z
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            "Id da pessoa que vai usar a sala. Sem ele, se o cliente tiver uma pessoa só, é ela; com mais de uma, a ferramenta devolve a lista para você escolher.",
          ),
        nomeDeQuemUsa: z
          .string()
          .optional()
          .describe(
            "Só quando a ferramenta disser que o cliente não tem nenhuma pessoa cadastrada: nome completo de quem vai usar a sala. A ferramenta cadastra a pessoa e reserva.",
          ),
        cpfDeQuemUsa: z
          .string()
          .optional()
          .describe("Junto com nomeDeQuemUsa: o CPF dessa pessoa, como o cliente escreveu."),
        observacoes: z.string().optional(),
      }),
      async execute(entrada, ctx) {
        const args = entrada as {
          clienteId: number;
          sala: string;
          data: string;
          inicio: string;
          fim: string;
          solicitanteId?: number;
          nomeDeQuemUsa?: string;
          cpfDeQuemUsa?: string;
          observacoes?: string;
        };
        const { cliente, config } = contexto(ctx);

        const sala = salaOuErro(args.sala, config);
        if ("erro" in sala) return sala;
        if (!sala.roomId) return { erro: "Informe a sala da reserva." };

        const inicioMs = instanteEmSaoPaulo(args.data, args.inicio);
        const fimMs = instanteEmSaoPaulo(args.data, args.fim);
        if (inicioMs === null || fimMs === null) {
          return {
            erro: `Data ou horário fora do formato: data "${args.data}" (AAAA-MM-DD), início "${args.inicio}" e fim "${args.fim}" (HH:MM).`,
          };
        }
        if (fimMs <= inicioMs) {
          return { erro: `O fim (${args.fim}) não é depois do início (${args.inicio}).` };
        }

        // ⚠ Quem pede provou ser o cliente? Antes de tudo: a reserva desconta do
        // pacote de horas dele ou vira cobrança no nome dele (`identidade.ts`).
        const identidade = await conferirIdentidade(cliente, args.clienteId, ctx);
        if (!identidade.ok) return { criada: false, ...identidade.recusa };

        // ⚠ A conferência de conflito é feita AQUI, e não deixada para o modelo.
        // O Conexa não recusa sobreposição de forma clara, e até 16/09/2026 o
        // único freio era a instrução de consultar a agenda antes — que o modelo
        // pode pular, e que ninguém confere numa reserva feita de madrugada.
        const diaDaReserva = periodoDaAgenda(args.data, args.data);
        if ("erro" in diaDaReserva) return diaDaReserva;

        let agenda: { itens: Awaited<ReturnType<typeof cliente.listarReservas>>["itens"]; completo: boolean };
        try {
          agenda = await juntarPaginas(
            ({ offset, limit }) =>
              cliente.listarReservas({
                roomId: sala.roomId,
                bookingDateTimeFrom: diaDaReserva.de,
                bookingDateTimeTo: diaDaReserva.ate,
                limit,
                offset,
              }),
            { porPagina: POR_PAGINA_DA_AGENDA, teto: TETO_DA_AGENDA },
          );
        } catch {
          // Recusa, e não segue às cegas: entre uma reserva que não sai por
          // soluço do ERP e duas reservas na mesma sala, a primeira se conserta.
          return {
            criada: false,
            erro: "Não consegui ler a agenda da sala para conferir se o horário está livre, então não reservei.",
            comoSeguir:
              "Tente de novo em instantes. Se persistir, encaminhe para a equipe conferir a agenda à mão.",
          };
        }

        if (!agenda.completo) {
          return {
            criada: false,
            erro: `A agenda da sala neste dia não veio inteira (mais de ${TETO_DA_AGENDA} reservas), então não dá para afirmar que o horário está livre — e não reservei.`,
            comoSeguir: "Encaminhe para a equipe conferir a agenda à mão.",
          };
        }

        const conferencia = conferirHorario(
          agenda.itens.map((r) => formatarReserva(r)),
          { inicioMs, fimMs },
        );
        if (!conferencia.livre) {
          return {
            criada: false,
            erro: `O horário pedido não está livre nesta sala em ${args.data}.`,
            // Só as pontas do que ocupa: é o que o agente precisa para oferecer
            // outro horário, sem carregar dado de outro cliente para a conversa.
            ocupado: conferencia.conflitam.map((r) => ({ inicio: r.inicio, fim: r.fim })),
            ...(conferencia.ilegiveis.length
              ? {
                  aviso: `${conferencia.ilegiveis.length} reserva(s) desta sala no dia estão sem horário legível; por isso não dá para garantir que o horário está livre.`,
                }
              : {}),
            comoSeguir:
              "Ofereça outro horário livre do dia ao cliente, ou encaminhe para a equipe. NÃO tente reservar de novo o mesmo horário.",
          };
        }

        // ⚠ O Conexa EXIGE a pessoa que vai usar a sala ("Person Id cannot be
        // blank"), apesar de a documentação não marcar o campo como obrigatório.
        // Sem ela informada, uma pessoa ativa só é a escolha; o resto volta para
        // o agente decidir (`solicitante.ts`). Quem provou a identidade com o
        // PRÓPRIO CPF de pessoa vinculada é quem vai usar a sala.
        let solicitanteId = args.solicitanteId ?? identidade.pessoaId;
        let pessoaCadastrada: { id: number; nome: string } | undefined;
        if (!solicitanteId) {
          let pessoas: Awaited<ReturnType<typeof cliente.listarPessoas>>;
          try {
            pessoas = await cliente.listarPessoas({ customerId: args.clienteId, limit: LIMITE });
          } catch {
            return {
              criada: false,
              erro: "Não consegui ler as pessoas vinculadas ao cliente, e o Conexa exige uma na reserva — não reservei.",
              comoSeguir: "Tente de novo em instantes. Se persistir, encaminhe para a equipe.",
            };
          }
          const escolha = escolherSolicitante(
            pessoas.itens.map(pessoaDaApi),
            !pessoas.temMais,
          );
          if (escolha.tipo === "nenhuma") {
            // ⚠ É o cadastro de EMPRESA novo: nasce sem pessoa no Conexa
            // (`pessoaParaCadastrar`). Com nome e CPF de quem usa a sala,
            // escritos pelo cliente, a pessoa é cadastrada aqui mesmo.
            if (!args.nomeDeQuemUsa && !args.cpfDeQuemUsa) {
              return {
                criada: false,
                erro: "Este cliente ainda não tem nenhuma pessoa cadastrada no Conexa (acontece com cadastro de empresa novo), e a reserva exige uma — não reservei.",
                comoSeguir:
                  "Peça ao cliente o nome completo e o CPF de quem vai usar a sala e chame de novo com nomeDeQuemUsa e cpfDeQuemUsa: a ferramenta cadastra a pessoa e faz a reserva. Não passe para a equipe só por isso.",
              };
            }
            const nova = pessoaParaCadastrar({
              nome: args.nomeDeQuemUsa,
              cpf: args.cpfDeQuemUsa,
              exigencia: exigenciaDeIdentidade(ctx),
            });
            if (!nova.ok) {
              return {
                criada: false,
                erro: `Não cadastrei a pessoa nem reservei: ${nova.motivo}.`,
                comoSeguir:
                  "Corrija com o cliente e chame de novo com nomeDeQuemUsa e cpfDeQuemUsa.",
              };
            }
            try {
              const { id } = await cliente.criarPessoa({
                customerId: args.clienteId,
                ...nova.corpo,
              });
              pessoaCadastrada = { id, nome: nova.corpo.name };
            } catch (erro) {
              const motivo = erro instanceof Error ? erro.message : String(erro);
              if (ehRecusaDaApi(erro)) {
                return {
                  criada: false,
                  erro: `O Conexa recusou cadastrar a pessoa (${motivo.slice(0, 200)}) — não reservei.`,
                  comoSeguir: "Encaminhe para a equipe cadastrar no Conexa a pessoa que vai usar a sala.",
                };
              }
              // Chamar de novo é seguro: a ferramenta relê as pessoas antes de
              // cadastrar, e a que entrou é usada em vez de virar outra.
              return {
                criada: false,
                resultado: "indeterminado",
                erro: `O Conexa não confirmou o cadastro da pessoa (${motivo.slice(0, 200)}) — não reservei.`,
                comoSeguir:
                  "Chame de novo do mesmo jeito em instantes: antes de cadastrar, a ferramenta confere se a pessoa já entrou.",
              };
            }
            solicitanteId = pessoaCadastrada.id;
          }
          if (escolha.tipo === "varias") {
            return {
              criada: false,
              erro: "O cliente tem mais de uma pessoa vinculada no Conexa, e a reserva precisa dizer qual vai usar a sala — não reservei.",
              pessoas: escolha.opcoes,
              ...(escolha.listaCompleta
                ? {}
                : { aviso: `A lista mostra só as ${escolha.opcoes.length} primeiras.` }),
              comoSeguir:
                "Chame de novo com solicitanteId. Se o nome de uma delas for o da pessoa com quem você está falando, use essa; senão, pergunte ao cliente quem vai usar a sala.",
            };
          }
          if (escolha.tipo === "uma") solicitanteId = escolha.id;
        }
        if (!solicitanteId) throw new Error("reserva sem a pessoa que vai usar a sala");
        const cadastroDaPessoa = pessoaCadastrada
          ? {
              pessoaCadastrada,
              observacaoDaPessoa:
                "A pessoa que vai usar a sala foi cadastrada no Conexa junto com a reserva.",
            }
          : {};

        let id: number;
        try {
          ({ id } = await cliente.criarReserva({
            customerId: args.clienteId,
            roomId: sala.roomId,
            date: args.data,
            startTime: args.inicio,
            finalTime: args.fim,
            personId: solicitanteId,
            notes: args.observacoes,
          }));
        } catch (erro) {
          if (ehRecusaDaApi(erro)) throw erro;
          return escritaIndeterminada(
            erro,
            "Confira antes com conexa_listar_reservas, filtrando pela sala e pelo dia: reservar de novo às cegas pode ocupar a mesma sala duas vezes.",
          );
        }

        // Quem diz o que foi gravado é o Conexa, não o pedido: é daqui que saem
        // a sala e o horário da confirmação ao cliente.
        try {
          const reserva = semVazios(formatarReserva(await cliente.obterReserva(id)));
          return { criada: true, reserva, ...cadastroDaPessoa };
        } catch {
          return {
            criada: true,
            reservaId: id,
            ...cadastroDaPessoa,
            aviso:
              "A reserva foi criada, mas não consegui ler de volta o que o Conexa gravou. Confira com conexa_ver_reserva antes de dizer sala e horário ao cliente.",
          };
        }
      },
    },
    {
      name: "conexa_faturar_reserva",
      categoria: "Reservas de sala",
      description:
        "Gera a cobrança de uma reserva e devolve valor, vencimento e link de pagamento. A cobrança vence HOJE (ou amanhã, se o cliente pedir), e a reserva só fica confirmada com o pagamento. Confere antes de cobrar: reserva descontada do pacote de horas não é cobrada, reserva cancelada é recusada, e reserva que já tem cobrança devolve a existente em vez de criar outra. Chame UMA vez, logo depois de conexa_criar_reserva.",
      requiresConfirmation: true,
      inputSchema: z.object({
        reservaId: z
          .number()
          .int()
          .positive()
          .describe("O id da reserva, devolvido por conexa_criar_reserva."),
        vencimentoNoDiaSeguinte: z
          .boolean()
          .optional()
          .describe(
            "true SÓ se o cliente pediu para pagar no dia seguinte. Sem isso, a cobrança vence hoje.",
          ),
      }),
      async execute(entrada, ctx) {
        const { reservaId, vencimentoNoDiaSeguinte } = entrada as {
          reservaId: number;
          vencimentoNoDiaSeguinte?: boolean;
        };
        const { cliente } = contexto(ctx);

        const semCobrar =
          "Não informe valor nem link ao cliente: encaminhe para a equipe cobrar.";
        // Pedido do Diego (24/11/2026): a reserva só se confirma com o pagamento,
        // e é o retorno da ferramenta que garante que o cliente ouve isso.
        const comoMandarOLink =
          "Mande ao cliente o valorAtual, o vencimento (em dd/mm) e o faturaUrl, que é a página de pagamento; sem faturaUrl, o boletoUrl. Diga que a reserva fica confirmada com o pagamento. Não invente valor nem link.";

        const reserva = await cliente.obterReserva(reservaId);

        // Cobrar, e devolver valor e link de pagamento, só para quem provou ser
        // o dono da reserva (`identidade.ts`).
        const identidade = await conferirIdentidade(cliente, formatarReserva(reserva).cliente, ctx);
        if (!identidade.ok) return { faturada: false, ...identidade.recusa };

        // A decisão de SE cobrar é do código (`faturamento.ts`), não do modelo.
        const situacao = situacaoDeFaturamento(reserva, {
          agora: new Date(),
          noDiaSeguinte: vencimentoNoDiaSeguinte === true,
        });

        if (situacao.tipo === "recusar") {
          return { faturada: false, erro: situacao.motivo, comoSeguir: semCobrar };
        }
        if (situacao.tipo === "pacoteDeHoras") {
          return {
            faturada: false,
            descontadaDoPacoteDeHoras: true,
            observacao:
              'Nada a cobrar: a reserva foi descontada do pacote de horas do cliente. Na confirmação, o valor é "Descontado do seu pacote de horas".',
          };
        }

        const { vendaId, clienteId } = situacao;
        const existente =
          vendaId && clienteId
            ? await acharCobrancaDaVenda(cliente, vendaId, clienteId)
            : undefined;

        if (existente?.cobranca) {
          return {
            faturada: true,
            jaExistia: true,
            cobranca: semVazios(formatarCobranca(existente.cobranca)),
            observacao: comoMandarOLink,
          };
        }
        if (situacao.tipo === "jaFaturada") {
          return {
            faturada: false,
            jaFaturada: true,
            observacao:
              "A reserva já foi faturada, mas não achei cobrança pendente dela. NÃO gere outra: diga que o link de pagamento chega pela equipe.",
          };
        }
        if (!existente?.conferido) {
          // Sem cliente na reserva, ou lista de pendentes que não veio inteira:
          // não dá para afirmar que a cobrança ainda não existe.
          return {
            faturada: false,
            erro: "Não consegui conferir as cobranças pendentes do cliente, então não dá para garantir que esta reserva ainda não foi cobrada.",
            comoSeguir: semCobrar,
          };
        }

        let id: number;
        try {
          ({ id } = await cliente.criarCobranca({
            salesIds: [situacao.vendaId],
            dueDate: situacao.vencimento,
          }));
        } catch (erro) {
          if (ehRecusaDaApi(erro)) throw erro;
          return escritaIndeterminada(
            erro,
            "A cobrança pode ter sido criada: não chame conexa_faturar_reserva de novo. Diga ao cliente que o link de pagamento chega pela equipe e encaminhe.",
          );
        }

        // O cliente pediu amanhã, mas a reserva é hoje: venceu hoje, e ele precisa
        // saber disso pela boca do agente.
        const avisoDoVencimento = situacao.diaSeguinteNegado
          ? "O cliente pediu para pagar amanhã, mas a reserva é antes disso: a cobrança vence hoje. Explique isso a ele."
          : undefined;

        try {
          const cobranca = semVazios(formatarCobranca(await cliente.obterCobranca(id)));
          return {
            faturada: true,
            cobranca,
            observacao: comoMandarOLink,
            ...(avisoDoVencimento ? { avisoDoVencimento } : {}),
          };
        } catch {
          return {
            faturada: true,
            cobrancaId: id,
            aviso:
              "A cobrança foi criada, mas não consegui ler valor e link. Não invente nenhum dos dois: diga que o link de pagamento chega pela equipe.",
          };
        }
      },
    },
    {
      name: "conexa_ver_reserva",
      categoria: "Reservas de sala",
      description:
        "Detalhes de uma reserva pelo id: sala, horário e situação. Use para confirmar com o cliente antes de alterar ou cancelar.",
      inputSchema: z.object({ reservaId: z.number().int().positive() }),
      async execute(entrada, ctx) {
        const { reservaId } = entrada as { reservaId: number };
        const { cliente } = contexto(ctx);
        return semVazios(formatarReserva(await cliente.obterReserva(reservaId)));
      },
    },
    {
      name: "conexa_alterar_reserva",
      categoria: "Reservas de sala",
      description: "Muda data, horário ou sala de uma reserva.",
      requiresConfirmation: true,
      inputSchema: z.object({
        reservaId: z.number().int().positive(),
        sala: z
          .string()
          .optional()
          .describe(
            "O salaId de uma reserva listada (ex.: 2107) ou o nome cadastrado na configuração. NÃO use o número do nome da sala: \"Sala 03\" não é 3.",
          ),
        data: z.string().optional().describe("AAAA-MM-DD."),
        inicio: z.string().optional().describe("HH:MM."),
        fim: z.string().optional().describe("HH:MM."),
      }),
      async execute(entrada, ctx) {
        const args = entrada as {
          reservaId: number;
          sala?: string;
          data?: string;
          inicio?: string;
          fim?: string;
        };
        const { cliente, config } = contexto(ctx);

        const sala = salaOuErro(args.sala, config);
        if ("erro" in sala) return sala;

        const identidade = await conferirIdentidadeDaReserva(cliente, args.reservaId, ctx);
        if (!identidade.ok) return { alterada: false, ...identidade.recusa };

        await cliente.alterarReserva(
          args.reservaId,
          semVazios({
            roomId: sala.roomId,
            date: args.data,
            startTime: args.inicio,
            finalTime: args.fim,
          }),
        );
        return { alterada: true };
      },
    },
    {
      name: "conexa_cancelar_reserva",
      categoria: "Reservas de sala",
      description: "Cancela uma reserva. Confirme com o cliente antes.",
      requiresConfirmation: true,
      inputSchema: z.object({
        reservaId: z.number().int().positive(),
        motivo: z.string().optional(),
      }),
      async execute(entrada, ctx) {
        const args = entrada as { reservaId: number; motivo?: string };
        const { cliente } = contexto(ctx);

        const identidade = await conferirIdentidadeDaReserva(cliente, args.reservaId, ctx);
        if (!identidade.ok) return { cancelada: false, ...identidade.recusa };

        await cliente.cancelarReserva(
          args.reservaId,
          semVazios({ cancellationReason: args.motivo }),
        );
        return { cancelada: true };
      },
    },

    // ─── CRM ──────────────────────────────────────────────────────────────
    {
      name: "conexa_registrar_lead",
      categoria: "CRM",
      description:
        "Registra um cliente potencial no CRM do Conexa. Use quando alguém demonstra interesse mas ainda não fecha.",
      requiresConfirmation: true,
      inputSchema: z.object({
        contato: z.string().min(3).describe("Nome de quem falou com você."),
        empresa: z.string().optional(),
        telefone: z.string().optional(),
        email: z.string().optional(),
        observacoes: z.string().optional(),
        unidade: unidadeSchema,
      }),
      async execute(entrada, ctx) {
        const args = entrada as Record<string, string | undefined>;
        const { cliente, config } = contexto(ctx);
        const unidade = unidadeOuErro(args.unidade, config);
        if ("erro" in unidade) return unidade;

        // `partnerId` é obrigatório e não tem endpoint de listagem — vem do
        // cadastro do painel, como as salas.
        if (!config.crmPartnerId) {
          return {
            erro: "Origem do CRM não cadastrada na configuração do Conexa.",
            comoResolver: "Cadastre a origem em Integrações → Conexa.",
          };
        }

        const { id } = await cliente.registrarLead(
          semVazios({
            companyId: unidade.companyId,
            partnerId: config.crmPartnerId,
            statusId: config.crmStatusId,
            contactNames: args.contato,
            name: args.empresa,
            phones: args.telefone ? [args.telefone] : undefined,
            emails: args.email ? [args.email] : undefined,
            notes: args.observacoes,
          }),
        );
        return { registrado: true, leadId: id };
      },
    },

    // ─── Apoio ────────────────────────────────────────────────────────────
    {
      name: "conexa_listar_unidades",
      categoria: "Apoio",
      description:
        "Unidades da Seahub no ERP. Use se ficar em dúvida sobre onde o cliente é atendido.",
      inputSchema: z.object({}),
      async execute(_entrada, ctx) {
        const { cliente } = contexto(ctx);
        const { itens } = await cliente.listarUnidades({ limit: LIMITE });
        return itens.map((u) =>
          semVazios({ id: u.companyId ?? u.id, nome: u.tradeName ?? u.legalName }),
        );
      },
    },
  ],
};
