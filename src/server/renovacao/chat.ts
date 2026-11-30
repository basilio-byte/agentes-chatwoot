import { STATUS_NOTIFICACAO, STATUS_RENOVACAO } from "./regras";

/**
 * O aviso no Google Chat do financeiro quando a tarefa de um cliente entra em
 * `renovação` e em `notificação renovação` — as regras, puras.
 *
 * Pedido da Duda em 30/11/2026: *"Notificação para Pedro e Laércio no gchat do
 * financeiro: quando cliente vai para renovação; quando cliente vai para
 * notificação renovação → para Pedro fazer reajuste"*. O usuário escolheu UM
 * resumo por rodada, e não uma mensagem por cliente: entram de 60 a 80 clientes
 * por mês, e mensagem demais num espaço é mensagem que ninguém lê.
 *
 * ⚠ **O gatilho é o ESTADO, não o evento** — a mesma lição do WhatsApp ao
 * cliente ONE. Quem põe a tarefa em `renovação` é uma automação do ClickUp (o
 * D-30), e em `notificação` às vezes é o sistema, às vezes uma pessoa. A rodada
 * olha quem está em cada status e DESDE QUANDO ("Total time in Status"), e
 * avisa uma vez por ENTRADA. Voltar ao status e entrar de novo é outra entrada.
 *
 * ⚠ **Só entradas recentes** (`JANELA_MS`, 4 dias). Sem ela, ligar a função
 * mandaria ao espaço as tarefas paradas há semanas em `notificação`. Quatro dias
 * cobrem o fim de semana com feriado: a rodada só roda em horário comercial.
 */

export const JANELA_MS = 96 * 60 * 60_000;

/**
 * O Google Chat aceita mais que isso, mas uma mensagem acima de ~4 mil caracteres
 * já não se lê no celular. O que passa vira "e mais N".
 */
export const TETO_DA_MENSAGEM = 3_800;

export type EtapaDoAviso = "renovacao" | "notificacao";

export function etapaDoStatus(status: string | null | undefined): EtapaDoAviso | null {
  const s = (status ?? "").trim().toLowerCase();
  if (s === STATUS_RENOVACAO) return "renovacao";
  if (s === STATUS_NOTIFICACAO) return "notificacao";
  return null;
}

export function dentroDaJanela(entrouEmMs: number | null, agoraMs: number, janela = JANELA_MS) {
  return entrouEmMs != null && entrouEmMs <= agoraMs && agoraMs - entrouEmMs <= janela;
}

/**
 * A chave de cada aviso em `WebhookEvent`. Sombra e ligado têm prefixos
 * diferentes: o ensaio não pode impedir o aviso de verdade depois.
 *
 * ⚠ NÃO é o prefixo do resumo do dia (`avisos-chat:`): a reserva apareceria na
 * lista dos resumos — a colisão que `pagamento:` já teve.
 */
export function chaveDoAvisoNoChat(
  modo: "sombra" | "ligado",
  etapa: EtapaDoAviso,
  tarefaId: string,
  entrouEmMs: number,
) {
  return `${modo === "sombra" ? "gchat-sombra" : "gchat"}:${etapa}:${tarefaId}:${entrouEmMs}`;
}

export type ItemDoAviso = {
  nome: string;
  url: string | null;
  /** `DATA DE REAJUSTE` da tarefa, AAAA-MM-DD. */
  dataDeReajuste: string | null;
  valor: number | null;
  produto: string | null;
  /** Tarefa de outra empresa da Base (ONE Empreendimentos, outro Conexa). */
  outraEmpresa: boolean;
};

function dia(iso: string) {
  const [a, m, d] = iso.split("-");
  return `${d}/${m}/${a}`;
}

function reais(valor: number) {
  return valor.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

/**
 * O texto do link no formato do Google Chat (`<url|texto>`): `|`, `<` e `>`
 * dentro do nome quebrariam a marcação.
 */
function semMarcacao(texto: string) {
  return texto.replace(/[<>|*_~`]/g, " ").replace(/\s+/g, " ").trim();
}

export function linhaDoItem(item: ItemDoAviso) {
  const nome = semMarcacao(item.nome) || "(tarefa sem nome)";
  const partes = [item.url ? `<${item.url}|${nome}>` : nome];
  const extras = [
    item.dataDeReajuste ? `reajuste ${dia(item.dataDeReajuste)}` : "sem data de reajuste",
    item.valor != null ? reais(item.valor) : null,
    item.produto ? semMarcacao(item.produto) : null,
    item.outraEmpresa ? "ONE Empreendimentos" : null,
  ].filter(Boolean);
  return `• ${partes[0]} — ${extras.join(" · ")}`;
}

const TITULO = {
  renovacao: (n: number) =>
    `*Entraram em renovação (${n})* — começa o prazo de 30 dias até o reajuste:`,
  notificacao: (n: number) =>
    `*Entraram em notificação renovação (${n})* — reajuste a aplicar no Conexa:`,
};

function secao(etapa: EtapaDoAviso, itens: ItemDoAviso[], maximo: number) {
  if (!itens.length) return [];
  const mostrados = itens.slice(0, maximo);
  const resto = itens.length - mostrados.length;
  return [
    TITULO[etapa](itens.length),
    ...mostrados.map(linhaDoItem),
    ...(resto > 0 ? [`… e mais ${resto} — a lista inteira está em Renovações, no painel dos agentes.`] : []),
  ];
}

export function montarAvisoNoChat(
  entrada: { renovacao: ItemDoAviso[]; notificacao: ItemDoAviso[]; mencionarTodos: boolean },
  teto = TETO_DA_MENSAGEM,
): string {
  const maior = Math.max(entrada.renovacao.length, entrada.notificacao.length, 1);

  // Corta as DUAS seções juntas até caber: o texto nunca é partido no meio de
  // um link, e a contagem do título continua dizendo quantos entraram.
  for (let maximo = maior; maximo >= 1; maximo = maximo > 10 ? Math.floor(maximo * 0.8) : maximo - 1) {
    const texto = montar(entrada, maximo);
    if (texto.length <= teto) return texto;
  }
  return montar(entrada, 0);
}

function montar(
  entrada: { renovacao: ItemDoAviso[]; notificacao: ItemDoAviso[]; mencionarTodos: boolean },
  maximo: number,
) {
  const blocos = [
    secao("renovacao", entrada.renovacao, maximo),
    secao("notificacao", entrada.notificacao, maximo),
  ].filter((b) => b.length);

  return [
    // `<users/all>` é a menção a todos do espaço no formato do webhook.
    ...(entrada.mencionarTodos ? ["<users/all>"] : []),
    "🔄 *Renovação de contratos*",
    ...blocos.flatMap((b) => ["", ...b]),
  ].join("\n");
}
