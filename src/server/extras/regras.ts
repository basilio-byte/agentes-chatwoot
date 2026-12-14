import { feriadoEm } from "./feriados";

/**
 * Pré-verificação dos pedidos de extra — as regras, puras.
 *
 * Pedido do Pedro Olinto (task "AUTOMAÇÃO - SOLICITAÇÃO DE EXTRAS", estudo de
 * 30/11/2026). "Extra" é o pagamento a quem fica no prédio acompanhando a
 * reserva de um cliente fora do expediente. O formulário do ClickUp cria a
 * tarefa em 💳 Atividades financeiro, e o analista confere à mão.
 *
 * ⭐ O valor do extra é o preço da TAXA que o cliente paga no Conexa ("Taxa
 * Reserva noite e Sábado" R$ 65, "Taxa de reserva Domingo" R$ 85), lançada com
 * data de referência igual ao dia do evento. Por isso dá para conferir sozinho.
 *
 * Respostas do Pedro (30/11/2026), e onde cada uma mora:
 * 1. A etiqueta vai SÓ no pedido que passou em todas as conferências
 *    (`situacao: "pre_verificado"`).
 * 2. Extra sem taxa lançada ao cliente NÃO bloqueia: vira aviso para
 *    investigação (`avisos`, que não mudam a situação).
 * 3. Todo feriado paga como domingo (`feriados.ts`).
 * 4. A lista de quem pode fazer extra vem dele (`config.prestadores`); vazia,
 *    ninguém é recusado por não estar nela.
 * 5. Obra, comissão e DL ficam de fora (`foraDoEscopo`).
 *
 * E uma de 07/12/2026: pedido de extra que veio SEM o ID CLIENTE não fica mais
 * calado — vai para conferência dizendo o que faltou (`extraSemCliente`).
 */

export type Turno = "manha" | "tarde" | "noite";

export const ROTULO_DO_TURNO: Record<Turno, string> = {
  manha: "manhã",
  tarde: "tarde",
  noite: "noite",
};

/** O que a rodada lê de cada tarefa da lista, já traduzido. */
export type TarefaDoPedido = {
  id: string;
  nome: string;
  /** A descrição em texto (onde o formulário põe as observações). */
  texto: string;
  criadaEm: Date;
  status: string | null;
  tags: string[];
  url: string | null;
  criador: { id: number | null; nome: string | null };
  /** Os responsáveis da tarefa (nome de cada um). O formulário cria como ClickBot. */
  responsaveis?: string[];
  /** Nome do campo → valor legível (lista já traduzida para o nome da opção). */
  campos: Record<string, string>;
  /**
   * Tarefa agrupadora ("EXTRAS - SEBRAE", "Extras - Arthur"): os pedidos são as
   * subtarefas dela. Quem lê a lista inteira é que sabe (pelo `parent` delas).
   */
  temSubtarefas?: boolean;
};

export const CAMPOS = {
  cliente: "ID CLIENTE",
  data: "Data da Tarefa",
  valor: "VALOR [FINANCEIRO]",
  centroDeCusto: "CENTRO DE CUSTO [FINANCEIRO]",
  linkConexa: "CONEXA LINK",
  categoriaDeDespesa: "CATEGORIA DESPESAS [CADASTRO]",
} as const;

/** Cliente 190 do Conexa é o "Time Seahub": evento interno, sem taxa de cliente. */
export const CLIENTE_DA_SEAHUB = 190;

/** A data do extra pode estar até tantos dias antes do pedido, ou depois dele. */
export const DIAS_ANTES_DO_PEDIDO = 45;
export const DIAS_DEPOIS_DO_PEDIDO = 7;

/** O que paga cada turno no Conexa. */
export const VALOR_NOITE_E_SABADO = 65;
export const VALOR_DOMINGO_E_FERIADO = 85;

const STATUS_CANCELADOS = new Set(["cancelled", "billedcancelled"]);

export function semAcento(texto: string) {
  return texto
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

export function palavras(texto: string): string[] {
  return semAcento(texto)
    .split(/[^a-z0-9]+/)
    .filter((p) => p.length >= 2);
}

// ─── Escopo ────────────────────────────────────────────────────────────────

/**
 * Por que a tarefa NÃO é um pedido de extra de reserva, ou `null` se é.
 *
 * A lista é a do financeiro inteiro: obra, DL, benefício, brinde, comissão e
 * compras chegam ali também. O pedido de extra é o que tem o cliente do Conexa;
 * o que não tem, ou é despesa, ou é do Time Seahub (cliente 190: evento
 * interno, comissão), fica de fora — resposta 5 do Pedro.
 *
 * ⚠ A exceção é o extra de quem está na lista que veio sem o cliente
 * (`extraSemCliente`): fica DENTRO, e a conferência diz que falta o ID CLIENTE.
 */
export function foraDoEscopo(tarefa: TarefaDoPedido, prestadores: string[] = []): string | null {
  const cliente = (tarefa.campos[CAMPOS.cliente] ?? "").trim();
  if (!cliente && !extraSemCliente(tarefa, prestadores)) {
    return "sem cliente informado (obra, DL, benefício ou compra)";
  }
  if (tarefa.campos[CAMPOS.categoriaDeDespesa]) {
    return `despesa (${tarefa.campos[CAMPOS.categoriaDeDespesa]})`;
  }
  const texto = semAcento(`${tarefa.nome} ${tarefa.texto}`);
  if (/comiss|premia|\bdl\b|benefic/.test(texto)) return "comissão, premiação, DL ou benefício";
  if (lerCliente(cliente, null) === CLIENTE_DA_SEAHUB) {
    return "evento interno da Seahub (cliente 190), sem taxa de cliente";
  }
  return null;
}

/**
 * Pedido de extra que veio SEM o ID CLIENTE. Pedido do Pedro (07/12/2026): em
 * vez de ficar calado como obra ou DL, ele vai para conferência dizendo que
 * faltou o cliente. Em novembro, 4 extras do Ítalo chegaram assim e ninguém
 * disse nada; e o teste da Duda (cópia de um pedido já feito) ficou em branco.
 *
 * ⚠ A lista do financeiro tem de TUDO sem cliente: obra, benefício, bônus,
 * reembolso, diferença salarial — várias com o nome de quem também faz extra
 * ("bonus trimestral arthur e regis"). Por isso precisa das duas coisas:
 * - **um sinal de extra**: a palavra "extra" no título ou na observação, ou a
 *   "Data da Tarefa" (campo do formulário de extras) preenchida;
 * - **quem fez está na lista de prestadores** (sem a lista, não há como saber,
 *   e fica como sempre foi: de fora).
 * E nunca a agrupadora ("Extras - Arthur", 13 subtarefas): os pedidos são as
 * subtarefas. Despesa, comissão, DL e benefício continuam de fora mesmo assim.
 * O erro que sobra é para o lado barato: um pedido de quem está na lista com a
 * Data da Tarefa e que não era extra ganha um comentário a mais, sem etiqueta.
 */
export function extraSemCliente(tarefa: TarefaDoPedido, prestadores: string[]): boolean {
  if (prestadores.length === 0 || tarefa.temSubtarefas) return false;
  const sinal =
    /\bextras?\b/.test(semAcento(`${tarefa.nome} ${tarefa.texto}`)) ||
    (tarefa.campos[CAMPOS.data] ?? "").trim() !== "";
  if (!sinal) return false;
  return prestadorDoPedido(tarefa, prestadores).naLista === true;
}

// ─── Leitura do pedido ─────────────────────────────────────────────────────

/** O número do cliente no Conexa: "1341", "(1341) BS EDUCACAO", "1341) BS…" ou o link. */
export function lerCliente(bruto: string, link: string | null): number | null {
  const texto = bruto.trim();
  const so = /^(\d{1,6})$/.exec(texto) ?? /^\(?\s*(\d{1,6})\s*\)/.exec(texto) ?? /^(\d{1,6})\b/.exec(texto);
  if (so) return Number(so[1]);
  const doLink = /[?&]idCliente=(\d{1,6})/.exec(link ?? "") ?? /[?&]idCliente=(\d{1,6})/.exec(texto);
  return doLink ? Number(doLink[1]) : null;
}

/** "65", "65,00", "1.750,00", "130.5" — o número, ou `null`. */
export function lerValor(bruto: string | null | undefined): number | null {
  const texto = (bruto ?? "").trim().replace(/^r\$\s*/i, "");
  if (!texto) return null;
  const normalizado = /,\d{1,2}$/.test(texto) ? texto.replace(/\./g, "").replace(",", ".") : texto.replace(/,/g, "");
  const n = Number(normalizado);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

/** As datas escritas num texto, como `AAAA-MM-DD`, na ordem em que aparecem. */
export function datasNoTexto(texto: string, referencia: Date): string[] {
  const achadas: string[] = [];
  const padrao = /(?<!\d)(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?(?!\d)/g;
  for (const m of texto.matchAll(padrao)) {
    const dia = Number(m[1]);
    const mes = Number(m[2]);
    if (dia < 1 || dia > 31 || mes < 1 || mes > 12) continue;
    let ano: number;
    if (m[3]) {
      ano = Number(m[3]);
      if (m[3].length === 2) ano += 2000;
      else if (m[3].length !== 4) continue;
    } else {
      // Sem ano: o do pedido — ou o anterior, se cairia muito depois dele.
      ano = referencia.getUTCFullYear();
      const tentativa = Date.UTC(ano, mes - 1, dia);
      if (tentativa > referencia.getTime() + DIAS_DEPOIS_DO_PEDIDO * 86_400_000) ano -= 1;
    }
    const d = new Date(Date.UTC(ano, mes - 1, dia));
    if (d.getUTCMonth() !== mes - 1) continue; // 31/11 não existe
    achadas.push(d.toISOString().slice(0, 10));
  }
  return achadas;
}

function dentroDaJanela(dia: string, criadaEm: Date) {
  const [a, m, d] = dia.split("-").map(Number);
  const t = Date.UTC(a, m - 1, d);
  const ref = Date.UTC(criadaEm.getUTCFullYear(), criadaEm.getUTCMonth(), criadaEm.getUTCDate());
  return t >= ref - DIAS_ANTES_DO_PEDIDO * 86_400_000 && t <= ref + DIAS_DEPOIS_DO_PEDIDO * 86_400_000;
}

/** `2026-11-28` → `28/11/2026`. */
export function diaBr(dia: string) {
  const [a, m, d] = dia.split("-");
  return `${d}/${m}/${a}`;
}

/**
 * O dia do extra. O campo "Data da Tarefa" é TEXTO livre e chega torto
 * ("25/11/2027", "24-11-2026", "07/11/26"): vale a primeira data — do campo,
 * do título ou da observação — que caia perto do dia em que o pedido foi feito.
 * ⚠ Nenhuma é "consertada": ano errado não vira o ano certo por palpite. Sem
 * data plausível, o pedido vai para conferência com o que estava escrito.
 */
export function dataDoPedido(tarefa: TarefaDoPedido): { data: string | null; problema?: string } {
  const doCampo = tarefa.campos[CAMPOS.data] ?? "";
  const candidatas = [
    ...datasNoTexto(doCampo, tarefa.criadaEm),
    ...datasNoTexto(tarefa.nome, tarefa.criadaEm),
    ...datasNoTexto(tarefa.texto, tarefa.criadaEm),
  ];
  const boa = candidatas.find((d) => dentroDaJanela(d, tarefa.criadaEm));
  if (boa) return { data: boa };
  if (candidatas.length === 0) {
    return { data: null, problema: "a data do extra não está escrita no pedido" };
  }
  const escritas = [...new Set(candidatas)].map(diaBr).join(", ");
  return {
    data: null,
    problema: `a data escrita no pedido (${escritas}) não confere com o dia em que ele foi feito`,
  };
}

/**
 * O turno do extra, pela palavra (manhã, tarde, noite) ou pelo horário
 * ("19H - 22H", "18h as 22", "19:00"). A palavra vence o horário.
 */
export function lerTurno(texto: string): { turno: Turno | null; inicio: number | null; fim: number | null } {
  const t = semAcento(texto);
  let turno: Turno | null = /\bmanha\b/.test(t)
    ? "manha"
    : /\btarde\b/.test(t)
      ? "tarde"
      : /\b(noite|noturno)\b/.test(t)
        ? "noite"
        : null;

  const hora = (h: string, m?: string) => Number(h) + (m ? Number(m) / 60 : 0);
  const faixa =
    /(?<![\d/])(\d{1,2})(?::(\d{2})|\s*h(?:s|r)?\s*(\d{2})?)\s*(?:-{1,2}|–|—|\bas\b|\ba\b|\bate\b)\s*(\d{1,2})(?::(\d{2})|\s*h\s*(\d{2})?)?/.exec(t);
  let inicio: number | null = null;
  let fim: number | null = null;
  if (faixa) {
    inicio = hora(faixa[1], faixa[2] ?? faixa[3]);
    fim = hora(faixa[4], faixa[5] ?? faixa[6]);
    if (inicio > 24 || fim > 24) inicio = fim = null;
  } else {
    const so = /(?<![\d/])(\d{1,2})(?::(\d{2})|\s*h(?:s|r)?\b)/.exec(t);
    if (so && Number(so[1]) <= 23) inicio = hora(so[1], so[2]);
  }

  if (!turno && inicio !== null) turno = inicio < 12 ? "manha" : inicio < 18 ? "tarde" : "noite";
  return { turno, inicio, fim };
}

// ─── Quem fez ──────────────────────────────────────────────────────────────

/**
 * Quem fez o extra. Com a lista de prestadores, é a pessoa da lista cujo
 * primeiro nome aparece no pedido (no criador, no título ou na observação) —
 * e, se dois da lista têm o mesmo primeiro nome, também o sobrenome. Sem a
 * lista, o criador da tarefa ou, no envio anônimo, o começo do título.
 *
 * ⚠ **Apelido: casa também por DOIS sobrenomes.** Na lista do Pedro
 * (02/12/2026) a pessoa é "Reginaldo Willey Costa Pereira", e no ClickUp ela
 * pede como "Regis Willey Costa Pereira" (12 pedidos): só pelo primeiro nome,
 * todos iriam para conferência por "não estar na lista". Um sobrenome só não
 * basta ("Silva" é de muita gente), e a pessoa tem de ser a única da lista assim.
 */
export function prestadorDoPedido(
  tarefa: TarefaDoPedido,
  lista: string[],
): { nome: string | null; naLista: boolean | null } {
  const doCriador = tarefa.criador.id && tarefa.criador.id > 0 ? tarefa.criador.nome : null;

  if (lista.length > 0) {
    const fontes = [doCriador ?? "", tarefa.nome, tarefa.texto];
    for (const fonte of fontes) {
      const ditas = new Set(palavras(fonte));
      const candidatos = lista.filter((nome) => {
        const p = palavras(nome);
        return p.length > 0 && ditas.has(p[0]);
      });
      const exatos = candidatos.filter((nome) => palavras(nome).slice(1).some((p) => ditas.has(p)));
      const porSobrenome = candidatos.length
        ? []
        : lista.filter((nome) => new Set(sobrenomes(nome).filter((p) => ditas.has(p))).size >= 2);
      const escolhido =
        exatos.length === 1
          ? exatos[0]
          : candidatos.length === 1
            ? candidatos[0]
            : porSobrenome.length === 1
              ? porSobrenome[0]
              : null;
      if (escolhido) return { nome: escolhido, naLista: true };
    }
    return { nome: doCriador ?? comecoDoTitulo(tarefa.nome), naLista: false };
  }

  return { nome: doCriador ?? comecoDoTitulo(tarefa.nome), naLista: null };
}

/** Os sobrenomes de um nome da lista, sem "da", "de", "dos"… */
function sobrenomes(nome: string) {
  return palavras(nome)
    .slice(1)
    .filter((p) => !["da", "de", "do", "das", "dos"].includes(p));
}

function comecoDoTitulo(nome: string): string | null {
  const partes = nome
    .split(/\s+-\s+|\(|\||\[|\]/)
    .map((p) => p.trim())
    .filter((p) => p && !/^extras?$/i.test(p));
  return partes[0] ?? null;
}

function mesmoPrestador(a: string | null, b: string | null) {
  return !!a && !!b && semAcento(a).trim() === semAcento(b).trim();
}

// ─── O dia ─────────────────────────────────────────────────────────────────

export function tipoDoDia(
  dia: string,
  feriadosLocais: string[],
): { tipo: "domingo" | "sabado" | "util"; feriado: string | null; valorPorTurno: number; rotulo: string } {
  const [a, m, d] = dia.split("-").map(Number);
  const semana = new Date(Date.UTC(a, m - 1, d)).getUTCDay();
  const feriado = feriadoEm(dia, feriadosLocais);
  if (feriado) {
    return { tipo: "domingo", feriado, valorPorTurno: VALOR_DOMINGO_E_FERIADO, rotulo: `feriado (${feriado})` };
  }
  if (semana === 0) return { tipo: "domingo", feriado: null, valorPorTurno: VALOR_DOMINGO_E_FERIADO, rotulo: "domingo" };
  if (semana === 6) return { tipo: "sabado", feriado: null, valorPorTurno: VALOR_NOITE_E_SABADO, rotulo: "sábado" };
  return { tipo: "util", feriado: null, valorPorTurno: VALOR_NOITE_E_SABADO, rotulo: "dia útil" };
}

/** A faixa do turno, em horas do dia. */
const JANELA_DO_TURNO: Record<Turno, [number, number]> = {
  manha: [6, 12],
  tarde: [12, 18],
  noite: [18, 24],
};

// ─── A conferência ─────────────────────────────────────────────────────────

export type Pedido = {
  tarefaId: string;
  url: string | null;
  criadaEm: Date;
  prestador: string | null;
  naLista: boolean | null;
  data: string | null;
  turno: Turno | null;
  inicio: number | null;
  fim: number | null;
  clienteId: number | null;
  valor: number | null;
  centroDeCusto: string | null;
  /** O que não deu para ler do pedido: impede as outras conferências. */
  problemasDeLeitura: string[];
};

export function lerPedido(tarefa: TarefaDoPedido, prestadores: string[]): Pedido {
  const problemasDeLeitura: string[] = [];
  const { data, problema } = dataDoPedido(tarefa);
  if (problema) problemasDeLeitura.push(problema);

  const brutoDoCliente = tarefa.campos[CAMPOS.cliente] ?? "";
  const clienteId = lerCliente(brutoDoCliente, tarefa.campos[CAMPOS.linkConexa] ?? null);
  if (clienteId === null) {
    problemasDeLeitura.push(
      brutoDoCliente.trim()
        ? "não deu para ler o número do cliente no campo ID CLIENTE"
        : "o campo ID CLIENTE está vazio: sem o cliente não dá para conferir a reserva nem a taxa",
    );
  }

  const valor = lerValor(tarefa.campos[CAMPOS.valor]);
  if (valor === null) problemasDeLeitura.push("o valor do extra não está preenchido");

  const { turno, inicio, fim } = lerTurno(`${tarefa.nome} ${tarefa.texto}`);
  const prestador = prestadorDoPedido(tarefa, prestadores);

  return {
    tarefaId: tarefa.id,
    url: tarefa.url,
    criadaEm: tarefa.criadaEm,
    prestador: prestador.nome,
    naLista: prestador.naLista,
    data,
    turno,
    inicio,
    fim,
    clienteId,
    valor,
    centroDeCusto: tarefa.campos[CAMPOS.centroDeCusto] ?? null,
    problemasDeLeitura,
  };
}

export type ReservaDoDia = {
  id: number;
  sala: string | null;
  status: string | null;
  inicio: Date | null;
  fim: Date | null;
};

export type TaxaDoDia = { id: number; valor: number; status: string | null };

/** Outro pedido de extra (já conferido) do mesmo dia. */
export type OutroPedido = {
  tarefaId: string;
  url: string | null;
  criadaEm: Date;
  prestador: string | null;
  turno: Turno | null;
  clienteId: number | null;
  valor: number | null;
};

export type Conferencia = {
  situacao: "pre_verificado" | "conferir";
  problemas: string[];
  avisos: string[];
  provas: string[];
};

/** Hora do dia em São Paulo (decimal) de um instante. */
function horaEmSaoPaulo(instante: Date) {
  const partes = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instante);
  const h = Number(partes.find((p) => p.type === "hour")?.value ?? 0);
  const m = Number(partes.find((p) => p.type === "minute")?.value ?? 0);
  return h + m / 60;
}

function horaCurta(h: number) {
  const hh = Math.floor(h);
  const mm = Math.round((h - hh) * 60);
  return mm ? `${hh}h${String(mm).padStart(2, "0")}` : `${hh}h`;
}

export function reais(valor: number) {
  return valor.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

/**
 * Confere um pedido já lido contra as reservas e as taxas do cliente naquele
 * dia e contra os outros pedidos do mesmo dia. Problema muda a situação para
 * "conferir"; aviso não (resposta 2 do Pedro: taxa que falta é para
 * investigar, não bloqueia).
 *
 * ⚠ Quem chama garante que reservas e taxas foram LIDAS: leitura que falhou não
 * chega aqui (vira "tenta na rodada seguinte"), senão uma queda do Conexa
 * mandaria todos os pedidos para conferência.
 */
export function conferirPedido(args: {
  pedido: Pedido;
  reservas: ReservaDoDia[];
  taxas: TaxaDoDia[];
  outros: OutroPedido[];
  feriadosLocais: string[];
}): Conferencia {
  const { pedido, reservas, taxas, outros, feriadosLocais } = args;
  const problemas = [...pedido.problemasDeLeitura];
  const avisos: string[] = [];
  const provas: string[] = [];

  if (pedido.data === null) {
    return { situacao: "conferir", problemas, avisos, provas };
  }
  // ⚠ Sem o cliente, o que NÃO depende dele continua sendo conferido (lista,
  // repetição, tabela, horário da equipe): o pedido sem ID CLIENTE que repete
  // outro precisa dizer as duas coisas. Reserva e taxa ficam para depois.

  if (pedido.naLista === false) {
    problemas.push(`${pedido.prestador ?? "quem fez"} não está na lista de quem pode fazer extra`);
  }

  // Repetido: o mesmo prestador, no mesmo dia e turno, pedido antes.
  const anterior = outros
    .filter((o) => o.criadaEm.getTime() < pedido.criadaEm.getTime() && mesmoPrestador(o.prestador, pedido.prestador))
    .find((o) =>
      pedido.turno && o.turno
        ? o.turno === pedido.turno
        : o.clienteId === pedido.clienteId && o.valor === pedido.valor,
    );
  if (anterior) {
    problemas.push(
      `pedido repetido: o mesmo prestador já pediu esse dia${pedido.turno ? ` e turno (${ROTULO_DO_TURNO[pedido.turno]})` : ""} em ${anterior.url ?? `#${anterior.tarefaId}`}`,
    );
  }

  // O valor pela tabela do dia.
  const dia = tipoDoDia(pedido.data, feriadosLocais);
  if (pedido.valor !== null) {
    const turnos = pedido.valor / dia.valorPorTurno;
    if (Number.isInteger(turnos) && turnos >= 1 && turnos <= 2) {
      provas.push(
        `valor ${reais(pedido.valor)} = ${turnos} turno${turnos > 1 ? "s" : ""} de ${reais(dia.valorPorTurno)} (${dia.rotulo})`,
      );
    } else {
      problemas.push(
        `valor fora da tabela: ${reais(pedido.valor)} num ${dia.rotulo}, em que cada turno paga ${reais(dia.valorPorTurno)}`,
      );
    }
  }

  // Dia útil só tem extra à noite: o resto é horário da equipe.
  if (dia.tipo === "util" && pedido.turno && pedido.turno !== "noite" && !(pedido.fim !== null && pedido.fim > 18)) {
    problemas.push(`extra de ${ROTULO_DO_TURNO[pedido.turno]} num dia útil, que é horário da equipe`);
  }
  if (!pedido.turno) avisos.push("o pedido não diz o turno (manhã, tarde ou noite)");

  // Sem o cliente, para aqui: o problema de leitura já diz o que faltou.
  if (pedido.clienteId === null) {
    return { situacao: "conferir", problemas, avisos, provas };
  }

  // A reserva do cliente naquele dia (e turno, quando dá para saber).
  const ativas = reservas.filter((r) => !STATUS_CANCELADOS.has((r.status ?? "").toLowerCase()));
  const janela: [number, number] | null =
    pedido.inicio !== null
      ? [pedido.inicio, pedido.fim ?? (pedido.turno ? JANELA_DO_TURNO[pedido.turno][1] : 24)]
      : pedido.turno
        ? JANELA_DO_TURNO[pedido.turno]
        : null;
  const casam = janela
    ? ativas.filter((r) => {
        if (!r.inicio || !r.fim) return true;
        const ini = horaEmSaoPaulo(r.inicio);
        const fim = horaEmSaoPaulo(r.fim) || 24;
        return ini < janela[1] && fim > janela[0];
      })
    : ativas;
  if (casam.length === 0) {
    problemas.push(
      `não achei reserva ativa do cliente ${pedido.clienteId} em ${diaBr(pedido.data)}${pedido.turno ? ` no turno da ${ROTULO_DO_TURNO[pedido.turno]}` : ""}`,
    );
  } else {
    const r = casam[0];
    const horario = r.inicio && r.fim ? `, ${horaCurta(horaEmSaoPaulo(r.inicio))}–${horaCurta(horaEmSaoPaulo(r.fim) || 24)}` : "";
    provas.push(`reserva #${r.id}${r.sala ? ` (${r.sala}${horario})` : horario}`);
  }

  // A taxa do cliente no dia: lançada e cobrindo os pedidos.
  const taxasAtivas = taxas.filter((t) => !STATUS_CANCELADOS.has((t.status ?? "").toLowerCase()));
  const totalTaxas = taxasAtivas.reduce((s, t) => s + t.valor, 0);
  const pedidosDoDia =
    outros
      .filter((o) => o.clienteId === pedido.clienteId && o.criadaEm.getTime() < pedido.criadaEm.getTime())
      .reduce((s, o) => s + (o.valor ?? 0), 0) + (pedido.valor ?? 0);
  if (totalTaxas === 0) {
    avisos.push(`taxa não lançada ao cliente ${pedido.clienteId} em ${diaBr(pedido.data)}: investigar`);
  } else {
    provas.push(`taxa ${reais(totalTaxas)} lançada (venda ${taxasAtivas.map((t) => `#${t.id}`).join(", ")})`);
    if (totalTaxas + 0.001 < pedidosDoDia) {
      avisos.push(
        `as taxas do cliente ${pedido.clienteId} no dia somam ${reais(totalTaxas)}, e os pedidos de extra dele somam ${reais(pedidosDoDia)}: investigar`,
      );
    }
  }

  return { situacao: problemas.length ? "conferir" : "pre_verificado", problemas, avisos, provas };
}

/** O comentário que vai na tarefa, no modo ligado. */
export function comentarioDaConferencia(c: Conferencia, opcoes: { manutencao?: boolean } = {}): string {
  const titulo = opcoes.manutencao
    ? "🤖 Pré-verificação automática do extra da manutenção"
    : "🤖 Pré-verificação automática";
  const linhas = [
    c.situacao === "pre_verificado" ? `${titulo}: confere.` : `${titulo}: precisa de conferência.`,
    ...c.problemas.map((p) => `❌ ${p}`),
    ...c.provas.map((p) => `✅ ${p}`),
    ...c.avisos.map((a) => `⚠️ Para investigar: ${a}`),
  ];
  return linhas.join("\n");
}
