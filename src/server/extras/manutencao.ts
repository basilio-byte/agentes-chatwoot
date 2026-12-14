import {
  CAMPOS,
  datasNoTexto,
  diaBr,
  lerValor,
  palavras,
  reais,
  semAcento,
  type Conferencia,
  type TarefaDoPedido,
} from "./regras";

/**
 * Pré-verificação dos extras da MANUTENÇÃO — as regras, puras.
 *
 * Pedido do Pedro Olinto (task "AUTOMAÇÃO - SOLICITAÇÃO DE EXTRAS
 * (manutenção)", 14/12/2026). O Fúlvio, que cuida da manutenção, cria na lista
 * 💳 Atividades financeiro uma tarefa por trabalhador e por dia: o título é o
 * nome de quem fez ("Fábio Silva"), a descrição começa com "Extra dia 08/12" e
 * lista os serviços, e às vezes vêm fotos e vídeos anexados. Depois põe a
 * etiqueta "verificado". É ali que o sistema entra.
 *
 * O que se confere, nas palavras da task: "se aquela data já foi paga
 * anteriormente, a descrição dos serviços e sua data, e se possuem anexos na
 * atividade" — e tudo fica guardado em `PedidoDeExtra` para evitar duplicidade.
 *
 * ⚠ Não é o extra de reserva (`regras.ts`): não há cliente nem taxa no Conexa.
 * O valor (R$ 150 a diária, até aqui) não é conferido: ninguém deu a régua.
 */

/** A etiqueta que o Fúlvio põe ao conferir o trabalho: sem ela, só se registra. */
export const ETIQUETA_DO_SOLICITANTE = "verificado";

/** A data do extra pode estar até tantos dias antes do pedido (e nunca depois). */
export const DIAS_ANTES_DO_PEDIDO_MANUTENCAO = 45;

/** Status da lista em que o pedido foi recusado: não foi pago, não conta como repetição. */
const STATUS_QUE_NAO_PAGAM = new Set(["suspenso"]);

const LIGACOES = new Set(["da", "de", "do", "das", "dos", "e"]);

const DIA_DA_SEMANA = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];

/** As partes que identificam um nome: o primeiro e os sobrenomes, sem "da", "de"… */
function partesDoNome(nome: string): string[] {
  return palavras(nome).filter((p) => !LIGACOES.has(p) && !/^\d+$/.test(p));
}

/**
 * A mesma pessoa, escrita de jeitos diferentes. O Fúlvio escreve "Fábio Silva",
 * "Fábio Silva Felipe" e "Fábio Felipe Silva" para o mesmo trabalhador, e
 * "Fabricio" com e sem acento.
 *
 * ⚠ O PRIMEIRO nome tem de ser igual, e os sobrenomes do nome mais curto têm de
 * estar todos no mais longo. Casar só por sobrenome juntaria o Fábio e o
 * Fabrício, que são "Silva Felipe" os dois — e a repetição de um apontaria o
 * pedido do outro.
 */
export function mesmaPessoa(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const pa = partesDoNome(a);
  const pb = partesDoNome(b);
  if (!pa.length || !pb.length || pa[0] !== pb[0]) return false;
  const [menor, maior] = pa.length <= pb.length ? [pa, pb] : [pb, pa];
  const resto = new Set(maior.slice(1));
  return menor.slice(1).every((p) => resto.has(p));
}

function nomeProprio(texto: string): string {
  return texto
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => (LIGACOES.has(p) ? p : p.charAt(0).toUpperCase() + p.slice(1)))
    .join(" ");
}

/**
 * Quem fez o extra: o título da tarefa ("Fábio Silva", "RICARDO SANTOS DO
 * NASCIMENTO", "Leonardo Campelo "). Datas e a palavra "extra" saem; com o
 * título partido por " - " ou parêntese, vale o primeiro pedaço que sobra com
 * letras ("Extra - Fábio Silva" → "Fábio Silva").
 */
export function trabalhadorDoTitulo(titulo: string): string | null {
  const pedacos = titulo.split(/\s+[-–—|]\s+|[()[\]]/);
  for (const pedaco of pedacos) {
    const limpo = pedaco
      .replace(/\d{1,2}[/.-]\d{1,2}(?:[/.-]\d{2,4})?/g, " ")
      .replace(/\b(?:extras?|dia)\b/gi, " ")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^(?:de|do|da)\s+/i, "")
      .replace(/\s+(?:de|do|da|no|em)$/i, "")
      .trim();
    if (/\p{L}{2,}/u.test(limpo)) return nomeProprio(limpo);
  }
  return null;
}

/**
 * A tarefa é um pedido de extra da manutenção? Tem de ter as quatro coisas:
 * - **sem o ID CLIENTE** — com ele, é extra de reserva e as regras são outras;
 * - **a palavra "extra"** no título ou na descrição ("Extra dia 08/12");
 * - **um dos solicitantes** (o Fúlvio) como criador ou responsável — pelo
 *   formulário a tarefa nasce como ClickBot, com ele de responsável;
 * - e não ser agrupadora ("Extras Manutenção"), nem comissão, DL, benefício,
 *   bônus ou reembolso.
 * Sem solicitante configurado, nada é tratado como da manutenção.
 */
export function ehExtraDeManutencao(tarefa: TarefaDoPedido, solicitantes: string[]): boolean {
  if (solicitantes.length === 0 || tarefa.temSubtarefas) return false;
  if ((tarefa.campos[CAMPOS.cliente] ?? "").trim()) return false;
  const texto = semAcento(`${tarefa.nome} ${tarefa.texto}`);
  if (!/\bextras?\b/.test(texto)) return false;
  if (/comiss|premia|\bdl\b|benefic|bonus|reembols/.test(texto)) return false;
  const pessoas = [
    tarefa.criador.id && tarefa.criador.id > 0 ? tarefa.criador.nome : null,
    ...(tarefa.responsaveis ?? []),
  ].filter((p): p is string => !!p);
  return pessoas.some((p) => solicitantes.some((s) => mesmaPessoa(s, p)));
}

/** O dia (AAAA-MM-DD) de um instante, em São Paulo. */
function diaEmSaoPaulo(instante: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instante);
}

function diasEntre(de: string, ate: string) {
  const t = (d: string) => {
    const [a, m, dd] = d.split("-").map(Number);
    return Date.UTC(a, m - 1, dd);
  };
  return Math.round((t(ate) - t(de)) / 86_400_000);
}

const CABECALHO = /^\s*(?:[*•-]\s*)?extras?\b(?:\s+(?:do|no))?(?:\s+dia)?\s*\d{1,2}[/.-]\d{1,2}(?:[/.-]\d{2,4})?\s*[:.;–—-]?\s*/i;

/**
 * Os serviços descritos: as linhas da descrição, sem a linha "Extra dia 08/12"
 * e sem os marcadores de lista. Linha que tem serviço depois da data
 * ("Extra dia 08/12: pintura") fica com o serviço.
 */
export function servicosDaDescricao(texto: string): string[] {
  return texto
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((linha) => linha.replace(CABECALHO, "").replace(/^\s*[*•-]\s*/, "").trim())
    .map((linha) => linha.replace(/[;.,]+$/, "").trim())
    // A palavra "Extra" sozinha (sem a data) não é serviço.
    .filter((linha) => /\p{L}{2,}/u.test(linha) && !/^extras?(?:\s+(?:do\s+)?dia)?$/i.test(linha));
}

/** Para comparar duas descrições: sem acento, sem pontuação, sem espaço a mais. */
export function servicoNormalizado(servicos: string | null | undefined): string {
  return semAcento(servicos ?? "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export type ExtraDeManutencao = {
  tarefaId: string;
  url: string | null;
  criadaEm: Date;
  trabalhador: string | null;
  /** `AAAA-MM-DD`. */
  data: string | null;
  /** Os serviços, numa linha só ("pintura da sala 01; limpeza do piso"). */
  servicos: string;
  valor: number | null;
  centroDeCusto: string | null;
  verificado: boolean;
  /**
   * A "Data da Tarefa" e a data da descrição não batem: não se sabe qual é o
   * dia do extra. A repetição não é conferida por ela (ver
   * `conferirExtraDeManutencao`).
   */
  dataIncerta: boolean;
  /** O que não deu para ler, ou não bate entre o campo e a descrição. */
  problemasDeLeitura: string[];
};

/**
 * Lê o pedido. A data vem do campo "Data da Tarefa" e da descrição ("Extra
 * dia 09/12"): as duas existindo, têm de bater. ⚠ Nenhuma é consertada: ano
 * errado não vira o certo por palpite.
 */
export function lerExtraDeManutencao(tarefa: TarefaDoPedido): ExtraDeManutencao {
  const problemas: string[] = [];

  const trabalhador = trabalhadorDoTitulo(tarefa.nome);
  if (!trabalhador) problemas.push("o título da tarefa não diz quem fez o extra");

  const doCampo = datasNoTexto(tarefa.campos[CAMPOS.data] ?? "", tarefa.criadaEm);
  const daDescricao = [...datasNoTexto(tarefa.nome, tarefa.criadaEm), ...datasNoTexto(tarefa.texto, tarefa.criadaEm)];
  const data = doCampo[0] ?? daDescricao[0] ?? null;
  const dataIncerta = Boolean(doCampo[0] && daDescricao.length > 0 && !daDescricao.includes(doCampo[0]));

  if (!data) {
    problemas.push("a data do extra não está escrita (nem na Data da Tarefa, nem na descrição)");
  } else {
    if (dataIncerta) {
      problemas.push(
        `a data da descrição (${diaBr(daDescricao[0])}) não confere com a Data da Tarefa (${diaBr(doCampo[0])})`,
      );
    }
    const diaDoPedido = diaEmSaoPaulo(tarefa.criadaEm);
    const distancia = diasEntre(data, diaDoPedido);
    if (distancia < 0) {
      problemas.push(
        `a data do extra (${diaBr(data)}) é depois do dia em que o pedido foi feito (${diaBr(diaDoPedido)})`,
      );
    } else if (distancia > DIAS_ANTES_DO_PEDIDO_MANUTENCAO) {
      problemas.push(
        `a data do extra (${diaBr(data)}) é de mais de ${DIAS_ANTES_DO_PEDIDO_MANUTENCAO} dias antes do pedido (${diaBr(diaDoPedido)})`,
      );
    }
  }

  const servicos = servicosDaDescricao(tarefa.texto).join("; ");
  if (!servicos) problemas.push("a descrição não diz qual serviço foi feito");

  const valor = lerValor(tarefa.campos[CAMPOS.valor]);
  if (valor === null) problemas.push("o valor do extra não está preenchido");

  return {
    tarefaId: tarefa.id,
    url: tarefa.url,
    criadaEm: tarefa.criadaEm,
    trabalhador,
    data,
    servicos,
    valor,
    centroDeCusto: tarefa.campos[CAMPOS.centroDeCusto] ?? null,
    verificado: tarefa.tags.some((t) => t.trim().toLowerCase() === ETIQUETA_DO_SOLICITANTE),
    dataIncerta,
    problemasDeLeitura: problemas,
  };
}

export type AnexosDaTarefa = {
  total: number;
  fotos: number;
  videos: number;
  documentos: number;
  /**
   * Nome e tamanho de cada arquivo (`nome|bytes`). O mesmo arquivo subido de
   * novo tem o mesmo nome (o do WhatsApp é um código) e o mesmo tamanho.
   */
  chaves: string[];
};

/** Conta os anexos da tarefa (os do comentário também), sem os apagados. */
export function contarAnexos(
  anexos:
    | Array<{
        title?: string | null;
        size?: number | null;
        mimetype?: string | null;
        extension?: string | null;
        deleted?: boolean | null;
        hidden?: boolean | null;
      }>
    | null
    | undefined,
): AnexosDaTarefa {
  const r: AnexosDaTarefa = { total: 0, fotos: 0, videos: 0, documentos: 0, chaves: [] };
  for (const a of anexos ?? []) {
    if (a.deleted || a.hidden) continue;
    r.total++;
    if (a.title && a.size) r.chaves.push(`${a.title.trim().toLowerCase()}|${a.size}`);
    const tipo = `${a.mimetype ?? ""} ${a.extension ?? ""}`.toLowerCase();
    if (/image\/|\b(jpe?g|png|heic|webp|gif)\b/.test(tipo)) r.fotos++;
    else if (/video\/|\b(mp4|mov|avi|3gp|webm)\b/.test(tipo)) r.videos++;
    else r.documentos++;
  }
  return r;
}

/** Outro pedido de extra da manutenção já registrado. */
export type OutroDaManutencao = {
  tarefaId: string;
  url: string | null;
  criadaEm: Date;
  /** O status da tarefa agora (ou o da última leitura). */
  status: string | null;
  trabalhador: string | null;
  data: string | null;
  servicos: string | null;
  /** As `chaves` dos anexos (vazio se não foram lidos). */
  anexos: string[];
  /** A data dele diverge entre o campo e a descrição: não serve de prova de repetição. */
  dataIncerta?: boolean;
};

function plural(n: number, um: string, varios: string) {
  return `${n} ${n === 1 ? um : varios}`;
}

function descreverAnexos(a: AnexosDaTarefa) {
  const partes = [
    a.fotos ? plural(a.fotos, "foto", "fotos") : null,
    a.videos ? plural(a.videos, "vídeo", "vídeos") : null,
    a.documentos ? plural(a.documentos, "documento", "documentos") : null,
  ].filter(Boolean);
  return `${plural(a.total, "anexo", "anexos")} (${partes.join(", ")})`;
}

function curto(texto: string, max = 140) {
  return texto.length > max ? `${texto.slice(0, max - 1).trimEnd()}…` : texto;
}

/**
 * Confere o pedido lido contra os anexos da tarefa e os outros pedidos da
 * manutenção. Problema muda a situação para "conferir"; aviso não.
 *
 * - **Repetido**: o mesmo trabalhador já tem pedido para o mesmo dia, feito
 *   ANTES deste (o primeiro é o legítimo), e que não foi suspenso. ⚠ Não é
 *   conferido quando a data de um dos dois diverge entre o campo e a
 *   descrição (pedido do usuário, 14/12/2026): o pedido de 19/10 com a "Data da
 *   Tarefa" em 17/10 saía "repetido" com o de 17/10, quando o erro era a data.
 *   A divergência já leva o pedido para conferência e o comentário mostra as
 *   duas datas.
 * - **Sem anexo**: nenhuma foto, vídeo ou documento na tarefa.
 * - **Descrição copiada** (aviso): a mesma descrição de serviço num extra do
 *   mesmo trabalhador em outro dia. Pode ser o mesmo serviço em dois dias;
 *   pode ser cópia de um pedido antigo.
 * - **Foto de outro dia** (aviso): o mesmo arquivo num extra de OUTRO dia, de
 *   qualquer trabalhador. ⚠ No MESMO dia é normal: quem trabalhou junto
 *   recebe as mesmas fotos (Fábio e Fabricio, 05, 08 e 09/12/2026).
 */
export function conferirExtraDeManutencao(args: {
  pedido: ExtraDeManutencao;
  anexos: AnexosDaTarefa;
  outros: OutroDaManutencao[];
}): Conferencia {
  const { pedido, anexos, outros } = args;
  const problemas = [...pedido.problemasDeLeitura];
  const avisos: string[] = [];
  const provas: string[] = [];

  const doMesmo = outros.filter(
    (o) =>
      o.tarefaId !== pedido.tarefaId &&
      mesmaPessoa(o.trabalhador, pedido.trabalhador) &&
      !STATUS_QUE_NAO_PAGAM.has((o.status ?? "").trim().toLowerCase()),
  );

  if (pedido.data && pedido.trabalhador) {
    const [a, m, d] = pedido.data.split("-").map(Number);
    const semana = DIA_DA_SEMANA[new Date(Date.UTC(a, m - 1, d)).getUTCDay()];
    provas.push(`extra de ${pedido.trabalhador} em ${diaBr(pedido.data)} (${semana})`);

    const anteriores = doMesmo
      .filter((o) => !pedido.dataIncerta && !o.dataIncerta && o.data === pedido.data)
      .filter(
        (o) =>
          o.criadaEm.getTime() < pedido.criadaEm.getTime() ||
          (o.criadaEm.getTime() === pedido.criadaEm.getTime() && o.tarefaId < pedido.tarefaId),
      )
      .sort((x, y) => x.criadaEm.getTime() - y.criadaEm.getTime());
    if (anteriores.length > 0) {
      const onde = anteriores
        .slice(0, 3)
        .map((o) => `${o.url ?? `#${o.tarefaId}`}${o.status ? ` (${o.status})` : ""}`)
        .join(", ");
      problemas.push(`pedido repetido: ${pedido.trabalhador} já tem extra pedido para ${diaBr(pedido.data)} em ${onde}`);
    } else if (!pedido.dataIncerta && !doMesmo.some((o) => o.dataIncerta && o.data === pedido.data)) {
      provas.push(`nenhum outro pedido de extra de ${pedido.trabalhador} para ${diaBr(pedido.data)}`);
    }

    const servico = servicoNormalizado(pedido.servicos);
    if (servico) {
      const copias = doMesmo.filter(
        (o) => o.data && o.data !== pedido.data && servicoNormalizado(o.servicos) === servico,
      );
      if (copias.length > 0) {
        const onde = copias
          .slice(0, 2)
          .map((o) => `${diaBr(o.data!)} (${o.url ?? `#${o.tarefaId}`})`)
          .join(", ");
        avisos.push(
          `a mesma descrição de serviço já aparece em outro extra de ${pedido.trabalhador}: ${onde}. Confira se é o mesmo serviço em outro dia ou um pedido copiado`,
        );
      }
    }
  }

  if (pedido.data && anexos.chaves.length > 0) {
    const minhas = new Set(anexos.chaves);
    const deOutroDia = outros
      .filter((o) => o.tarefaId !== pedido.tarefaId && o.data && o.data !== pedido.data)
      .map((o) => ({ o, iguais: o.anexos.filter((c) => minhas.has(c)).length }))
      .filter((x) => x.iguais > 0);
    if (deOutroDia.length > 0) {
      const onde = deOutroDia
        .slice(0, 2)
        .map(({ o, iguais }) => `${plural(iguais, "arquivo", "arquivos")} no extra de ${o.trabalhador ?? "?"} em ${diaBr(o.data!)} (${o.url ?? `#${o.tarefaId}`})`)
        .join("; ");
      avisos.push(`anexo repetido de outro dia: ${onde}. Confira se as fotos são deste dia`);
    }
  }

  if (pedido.servicos) provas.push(`serviço descrito: ${curto(pedido.servicos)}`);
  if (pedido.valor !== null) provas.push(`valor ${reais(pedido.valor)}`);

  if (anexos.total === 0) {
    problemas.push("nenhuma foto, vídeo ou documento anexado à tarefa");
  } else {
    provas.push(descreverAnexos(anexos));
  }

  return { situacao: problemas.length ? "conferir" : "pre_verificado", problemas, avisos, provas };
}
