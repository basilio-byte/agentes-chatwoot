import { eventoChatwootSchema } from "@/server/integrations/chatwoot/eventos";
import type { MensagemChatwoot } from "@/server/integrations/chatwoot/client";
import { ehResolvida, humanidadeDoDono } from "@/server/integrations/chatwoot/regras";
import {
  dentroDoHorarioDeEnvio,
  JANELA_LIMITE_H,
  JANELA_SEGURA_H,
  primeiroInstantePermitido,
} from "@/server/followup-reserva/regras";
import type { NpsConfig } from "./config";

/**
 * As decisões da pesquisa de satisfação que não dependem de rede nem de banco:
 * o que é nota, quem escreveu depois da pesquisa, o que o cliente lê. Puro de
 * propósito, como `prazos/decisao.ts`.
 */

/** O que costuma vir em volta da nota e não muda o que ela é. */
const ENFEITES = new Set(["nota", "minha", "é", "e", "estrela", "estrelas"]);

const POR_EXTENSO: Record<string, number> = {
  um: 1,
  uma: 1,
  dois: 2,
  duas: 2,
  tres: 3,
  três: 3,
  quatro: 4,
  cinco: 5,
};

const ESTRELA = /⭐|★|🌟/gu;

/**
 * A nota, quando a mensagem é SÓ a nota.
 *
 * Decisão do usuário (15/09/2026): nota é uma mensagem que é um número de 1 a 5.
 * O Switch do n8n casava qualquer mensagem que CONTIVESSE o dígito, e "chego dia
 * 15" podia receber o "sentimos muito" da nota 1 e ter a conversa resolvida.
 * Aqui só passa o que cerca a nota sem mudar o que ela é: pontuação, emoji,
 * "nota", "estrelas", "5/5", o número por extenso e as estrelas copiadas da
 * própria pergunta ("5- ⭐⭐⭐⭐⭐"), que precisam bater com o número.
 *
 * "5, obrigado pelo atendimento" NÃO é nota: tem texto além dela.
 */
export function lerNota(texto: string | null | undefined): number | null {
  const bruto = (texto ?? "")
    .normalize("NFC")
    .toLowerCase()
    // Seletor de variação e moldura de tecla: "5️⃣" é um 5.
    .replace(/[️⃣]/g, "")
    .trim();
  if (!bruto) return null;

  const estrelas = bruto.match(ESTRELA)?.length ?? 0;
  const palavras = bruto
    .replace(ESTRELA, " ")
    .replace(/\p{Extended_Pictographic}/gu, " ")
    .replace(/[.,;:!?()[\]{}\-–—=*_"'´`~]+/g, " ")
    .split(/\s+/)
    .filter((p) => p && !ENFEITES.has(p));

  // Só estrelas: "⭐⭐⭐⭐".
  if (palavras.length === 0) return estrelas >= 1 && estrelas <= 5 ? estrelas : null;
  if (palavras.length !== 1) return null;

  const [palavra] = palavras;
  const nota = /^[1-5]$/.test(palavra)
    ? Number(palavra)
    : /^[1-5]\/5$/.test(palavra)
      ? Number(palavra[0])
      : (POR_EXTENSO[palavra] ?? null);
  if (nota === null) return null;

  // Uma estrela é unidade ("5⭐"); mais de uma é a opção copiada, e tem de bater.
  return estrelas <= 1 || estrelas === nota ? nota : null;
}

export type MensagemDoCliente = {
  conversationId: number;
  /** Id da mensagem no Chatwoot: "depois da nota" é id maior que este. */
  mensagemId: number | null;
  texto: string;
};

/**
 * A mensagem que o CLIENTE acabou de mandar, se a entrega for isso.
 *
 * As mesmas recusas de `decidirSeResponde` para o que não é o cliente falando —
 * nota privada, saída, remetente que não é contato — e nenhuma das outras: a
 * resposta à pesquisa vale com a conversa atribuída ou resolvida, porque quem
 * perguntou foi o sistema.
 */
export function mensagemDoCliente(bruto: unknown): MensagemDoCliente | null {
  const lido = eventoChatwootSchema.safeParse(bruto);
  if (!lido.success) return null;
  const evento = lido.data;

  if (evento.event !== "message_created") return null;
  if (evento.private === true || evento.message_type !== "incoming") return null;
  const tipo = evento.sender?.type?.toLowerCase();
  if (tipo && tipo !== "contact") return null;

  const conversationId = evento.conversation?.id;
  if (!conversationId) return null;

  const id = Number(evento.id);
  return {
    conversationId,
    mensagemId: Number.isInteger(id) && id > 0 ? id : null,
    texto: (evento.content ?? "").trim(),
  };
}

type MensagemLida = Pick<MensagemChatwoot, "id" | "message_type" | "sender">;

/**
 * Quem escreveu na conversa depois de uma mensagem: o cliente, alguém da equipe
 * (inclusive nota interna) ou só robô.
 *
 * "Depois" é por id, como nos prazos. Saída sem remetente conhecido conta como
 * equipe: na dúvida, a pesquisa não age por cima de ninguém.
 */
export function quemEscreveuDepois(mensagens: MensagemLida[], depoisDe: number) {
  let cliente = false;
  let equipe = false;

  for (const m of mensagens) {
    if (m.id <= depoisDe) continue;
    if (m.message_type === 0) cliente = true;
    else if (m.message_type === 1 || m.message_type === 3) {
      if (m.sender?.type?.toLowerCase() !== "agent_bot") equipe = true;
    }
  }

  return { cliente, equipe };
}

export type ConversaAoVivo = {
  status: string | null;
  assigneeId: number | null;
  assigneeTipo: string | null;
};

/**
 * Por que a pesquisa não deve mais agir na conversa, ou `null` se pode.
 *
 * A garantia é a dos prazos: nunca se meter em atendimento de pessoa. Dono de
 * tipo desconhecido conta como pessoa.
 */
export function motivoParaNaoAgir(args: {
  conversa: ConversaAoVivo;
  mensagens: MensagemLida[];
  depoisDe: number;
  /**
   * Mensagem do cliente depois do marco também impede. Antes da nota, sim: ele
   * falou de outra coisa. Depois dela, é complemento e não impede.
   */
  clienteImpede: boolean;
}): string | null {
  if (ehResolvida(args.conversa.status)) return "a conversa foi resolvida por alguém";
  if (
    args.conversa.assigneeId != null &&
    humanidadeDoDono(args.conversa.assigneeTipo) !== false
  ) {
    return "uma pessoa assumiu a conversa";
  }

  const quem = quemEscreveuDepois(args.mensagens, args.depoisDe);
  if (quem.equipe) return "alguém da equipe escreveu na conversa";
  if (args.clienteImpede && quem.cliente) return "o cliente escreveu outra coisa";
  return null;
}

export type DecisaoDoUltimoLembrete =
  | { acao: "enviar" }
  /** Fora do horário: o relógio passa para a abertura seguinte, sem mandar nada. */
  | { acao: "adiar"; para: Date }
  /** Não cabe mais: a conversa é resolvida sem ele. */
  | { acao: "pular"; motivo: string };

/**
 * Se o último lembrete sai agora, fica para depois ou não sai.
 *
 * Pedido do Régis (30/11/2026): três pedidos de resposta, em vez de dois. O
 * terceiro vem 6 h depois da pesquisa, e mais de um terço delas sai depois das
 * 15 h: sem esta régua, o cliente receberia o lembrete às 23 h. As réguas são as
 * do follow-up da reserva, que já estão em produção:
 *
 * - **Só no horário de envio** (`horaDeInicio` até antes de `horaDeFim`).
 * - **Adiar só se a abertura seguinte cabe na janela de 24 h do WhatsApp**,
 *   contada da última mensagem do cliente, com a folga de `JANELA_SEGURA_H`.
 *   Sem saber quando o cliente escreveu (a mensagem não veio na página lida),
 *   não adia: na dúvida, a conversa só é resolvida.
 * - **Na hora de mandar, passou de `JANELA_LIMITE_H`, não manda**: a mensagem
 *   livre pode não chegar mais. Sem a última mensagem do cliente, manda, como
 *   o 1º lembrete sempre mandou.
 */
export function decidirUltimoLembrete(args: {
  agora: Date;
  ultimaDoCliente: Date | null;
  config: Pick<NpsConfig, "horaDeInicio" | "horaDeFim">;
}): DecisaoDoUltimoLembrete {
  const { agora, ultimaDoCliente, config } = args;
  const fimDaJanela = (horas: number) =>
    ultimaDoCliente ? ultimaDoCliente.getTime() + horas * 60 * 60_000 : null;

  if (dentroDoHorarioDeEnvio(agora, config)) {
    const limite = fimDaJanela(JANELA_LIMITE_H);
    if (limite != null && agora.getTime() > limite) {
      return { acao: "pular", motivo: "passou a janela de 24 h do WhatsApp" };
    }
    return { acao: "enviar" };
  }

  const para = primeiroInstantePermitido(agora, config);
  const segura = fimDaJanela(JANELA_SEGURA_H);
  if (segura == null) {
    return {
      acao: "pular",
      motivo: "fora do horário de envio, e não deu para saber se a janela de 24 h do WhatsApp ainda estaria aberta",
    };
  }
  if (para.getTime() > segura) {
    return {
      acao: "pular",
      motivo: "fora do horário de envio, e a janela de 24 h do WhatsApp fecha antes de ele abrir",
    };
  }
  return { acao: "adiar", para };
}

export function respostaDaNota(nota: number, textos: NpsConfig["textos"]): string {
  return nota <= 3 ? textos.notaBaixa : textos.notaAlta;
}

/** Nota interna quando não há task para gravar (decisão do usuário, 15/09/2026). */
export function notaSemCrm(nota: number, problemas: string[]): string {
  return [
    `⭐ Pesquisa de satisfação: o cliente deu nota ${nota}.`,
    `A nota não foi gravada no CRM${problemas.length > 0 ? ` — ${problemas.join("; ")}` : ""}.`,
  ].join("\n");
}

/** O rastro da pesquisa, lido na tela: partes em ordem, a mais nova no fim. */
export function juntarRastro(partes: (string | null | undefined)[]): string | null {
  const texto = partes.filter((p): p is string => Boolean(p?.trim())).join(" · ");
  if (!texto) return null;
  return texto.length > 2000 ? `…${texto.slice(-1999)}` : texto;
}

/**
 * Por que a pesquisa automática NÃO deve sair, ou `null` se pode — o fim de um
 * atendimento feito só pelo robô (prazo do cliente com acao "pesquisa", pedido
 * do Régis em 17/11/2026, conversa 10954).
 *
 * As mesmas réguas do checkbox — integração ligada, caixa da pesquisa, uma
 * pesquisa por conversa, o mesmo telefone uma vez a cada N horas — mais a chave
 * própria da tela. Quem chama trata a recusa resolvendo a conversa, como a acao
 * "resolver": o agente já disse que o atendimento acabou.
 */
export function motivoParaNaoIniciar(args: {
  ligada: boolean;
  config: Pick<NpsConfig, "automatica" | "caixas" | "horasEntrePesquisas">;
  inboxId: number | null;
  /** Há pesquisa desta conversa ainda com relógio (agendada, aguardando…). */
  emAndamento: boolean;
  /** Conversa da última pesquisa ENVIADA a este telefone dentro do intervalo. */
  telefoneRecente: number | null;
}): string | null {
  if (!args.ligada) return "a pesquisa de satisfação está desligada";
  if (!args.config.automatica) {
    return "a pesquisa no fim dos atendimentos do robô está desligada na tela do NPS";
  }
  if (args.inboxId == null || !args.config.caixas.includes(args.inboxId)) {
    return `a caixa ${args.inboxId ?? "desconhecida"} está fora da pesquisa`;
  }
  if (args.emAndamento) return "já há uma pesquisa em andamento nesta conversa";
  if (args.telefoneRecente != null) {
    return `este telefone já recebeu a pesquisa nas últimas ${args.config.horasEntrePesquisas} h (conversa #${args.telefoneRecente})`;
  }
  return null;
}
