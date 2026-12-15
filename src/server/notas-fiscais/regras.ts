import { somarDias } from "@/lib/tempo";
import { regraDoCliente, regraDoProduto, type NotasFiscaisConfig } from "./config";

/**
 * Notas fiscais de serviço a partir das cobranças do Conexa — as regras puras.
 *
 * Substitui os dois fluxos de emissão do n8n ("antes" e "após a quitação"),
 * que mandavam TODA nota com o mesmo produto genérico, sem código de serviço.
 * O código certo sai da CATEGORIA DE SERVIÇO que cada produto e cada plano têm
 * no Conexa: cobrança → vendas → produto → categoria → código (tabela da tela).
 *
 * Doutrina: código não é chutado. Item cobrado sem código deixa a cobrança
 * inteira aguardando classificação, e o que precisa de olho humano (retenção de
 * ISS, vendas que não somam a cobrança) vai para conferência.
 */

/** De quanto em quanto tempo o Conexa é conferido. */
export const CONFERIR_A_CADA_MS = 30 * 60_000;

/**
 * Quantos dias para trás a rodada procura cobranças pagas. Também é o teto do
 * início configurado: voltar um mês leria ~850 cobranças de uma vez, e o
 * Conexa limita a 60 requisições por minuto, que os agentes também usam.
 */
export const DIAS_PARA_TRAS = 7;

/** Cobranças novas processadas por rodada; o resto fica para a seguinte. */
export const TETO_POR_RODADA = 40;

/** "quitada": a nota sai no pagamento (o padrão). "gerada": cliente com nota antes. */
export type Evento = "quitada" | "gerada";

const numero = (v: unknown): number | null => {
  const n =
    typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? n : null;
};
const inteiro = (v: unknown): number | null => {
  const n = numero(v);
  return n !== null && Number.isInteger(n) ? n : null;
};
const texto = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;
/** `2026-10-05`, de `2026-10-05` ou de `2026-10-05T09:12:00-03:00`. */
const dia = (v: unknown): string | null => {
  const t = texto(v);
  return t && /^\d{4}-\d{2}-\d{2}/.test(t) ? t.slice(0, 10) : null;
};

/** Reais em centavos, sem o erro de ponto flutuante de somar `0.1 + 0.2`. */
export function centavos(valor: number): number {
  return Math.round(valor * 100);
}

const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
export function formatarReais(valorCentavos: number): string {
  return BRL.format(valorCentavos / 100);
}

/** O que importa de uma cobrança do Conexa (`GET /charge/:id` ou `/charges`). */
export type CobrancaLida = {
  id: number;
  empresaId: number;
  clienteId: number;
  /** contractual, loose… */
  tipo: string | null;
  /** unpaid, paid, cancelled… */
  status: string | null;
  valorCentavos: number;
  /** Com juros e multa, quando houver. */
  valorAtualCentavos: number | null;
  valorPagoCentavos: number | null;
  /**
   * Desconto dado NA cobrança (`discountAmount`). As vendas somam
   * `valor + desconto`: sem ler isto a cobrança com desconto parecia "não somar"
   * e ficava parada em conferência (4 de 7 em 07/10/2026). Zero quando não há.
   */
  descontoCentavos: number;
  quitadaEm: string | null;
  competencia: string | null;
  criadaEm: string | null;
  retemIss: boolean;
  valorIssCentavos: number;
  /** Número da NFS-e que o PRÓPRIO Conexa registra, quando registra. */
  notaNoConexa: number | null;
  vendasIds: number[];
  /**
   * O que a cobrança de NEGOCIAÇÃO paga, lido da observação que o Conexa
   * escreve (`lerNegociacao`); `null` quando ela não é negociação. Ausente nas
   * linhas gravadas antes de 15/12/2026, até a rodada completá-las
   * (`oQueFaltaLer`).
   */
  negociacao?: Negociacao | null;
  /**
   * As vendas foram lidas com a cobrança FORA da nota, só para consulta (a
   * comissão de renovação). ⚠ `reclassificar` as trata como não lidas: com elas,
   * o cliente que deixasse de ser "nunca" teria a nota de pagamentos antigos
   * planejada direto, e o comportamento das notas não muda por causa da comissão.
   */
  itensLidosFora?: boolean;
};

/** Uma cobrança que a negociação paga, como a observação do Conexa a lista. */
export type CobrancaNegociada = {
  id: number | null;
  /** `AAAA-MM-DD`. */
  vencimento: string | null;
  valorCentavos: number | null;
};

export type Negociacao = {
  parcela: number | null;
  deParcelas: number | null;
  cobrancas: CobrancaNegociada[];
};

/**
 * A cobrança de NEGOCIAÇÃO de atrasados, pela observação que o próprio Conexa
 * escreve ao negociar (conferida em 15/12/2026 nas ~50 negociações pagas desde
 * outubro):
 *
 *     Parcela 1 de 1 da negociação das seguintes cobranças:
 *     # ID: 22158 | Vencimento: 22/01/2026 | Valor: 113,86
 *     # ID: 25648 | Vencimento: 22/04/2026 | Valor: 1.149,06
 *
 * A cobrança da negociação é avulsa e não tem venda nenhuma: a observação é o
 * único lugar que diz o que ela paga. Sem isto, a comissão de renovação lia o
 * pagamento de atrasados como possível renovação (o 3971 em dezembro/2026).
 *
 * As outras observações automáticas ("Cobrança parcelada ( 2 de 3 )", "Cobrança
 * gerada devido a quitação parcial…") não são negociação: `null`. Cabeçalho
 * reconhecido sem nenhuma linha legível devolve a lista vazia, que quem usa
 * trata como "não sei o que ela paga".
 */
export function lerNegociacao(notas: unknown): Negociacao | null {
  if (typeof notas !== "string") return null;
  const cabecalho =
    /parcela\s+(\d+)\s+de\s+(\d+)\s+da\s+negocia[çc][ãa]o\s+das\s+seguintes\s+cobran[çc]as/i.exec(notas);
  if (!cabecalho) return null;

  const cobrancas: CobrancaNegociada[] = [];
  for (const linha of notas.split(/\r?\n/)) {
    const id = /\bID:\s*(\d+)/i.exec(linha);
    if (!id) continue;
    const vencimento = /Vencimento:\s*(\d{2})\/(\d{2})\/(\d{4})/i.exec(linha);
    const valor = /Valor:\s*(\d[\d.]*(?:,\d{1,2})?)/i.exec(linha);
    const reais = valor ? Number(valor[1].replace(/\./g, "").replace(",", ".")) : Number.NaN;
    cobrancas.push({
      id: Number(id[1]),
      vencimento: vencimento ? `${vencimento[3]}-${vencimento[2]}-${vencimento[1]}` : null,
      valorCentavos: Number.isFinite(reais) ? centavos(reais) : null,
    });
  }
  return { parcela: Number(cabecalho[1]), deParcelas: Number(cabecalho[2]), cobrancas };
}

/**
 * A cobrança paga que fica FORA da nota ainda tem as vendas lidas: a comissão de
 * renovação acha o pagamento do ciclo novo pela venda do contrato dentro da
 * cobrança (`renovacao/comissao.ts`), e sem as vendas o cliente marcado "sem
 * nota automática" ia sempre para "a conferir" (a Casa 3 em dezembro/2026).
 * São poucas (10 de outubro a dezembro/2026). Cobrança de R$ 0, não paga ou sem
 * venda continua sem leitura: não há o que provar com ela.
 */
export function leVendasMesmoFora(
  cobranca: Pick<CobrancaLida, "status" | "valorCentavos" | "vendasIds">,
  evento: Evento,
): boolean {
  return (
    evento === "quitada" &&
    cobranca.status === "paid" &&
    cobranca.valorCentavos > 0 &&
    cobranca.vendasIds.length > 0
  );
}

/**
 * O que uma linha gravada antes de 15/12/2026 ainda precisa ler do Conexa:
 * as vendas da cobrança paga que ficou fora sem lê-las, e a observação da
 * cobrança sem venda (que pode ser negociação). `null` = nada.
 */
export function oQueFaltaLer(
  cobranca: CobrancaLida,
  itens: unknown,
): { vendas: boolean; negociacao: boolean } | null {
  const semItens = !Array.isArray(itens) || itens.length === 0;
  const vendas = semItens && leVendasMesmoFora(cobranca, "quitada");
  const negociacao = cobranca.vendasIds.length === 0 && !("negociacao" in cobranca);
  return vendas || negociacao ? { vendas, negociacao } : null;
}

export function lerCobranca(bruto: Record<string, unknown>): CobrancaLida | null {
  const id = inteiro(bruto.chargeId ?? bruto.id);
  const empresaId = inteiro(bruto.companyId);
  const clienteId = inteiro(bruto.customerId);
  const valor = numero(bruto.amount);
  if (id === null || empresaId === null || clienteId === null || valor === null) return null;

  const emCentavos = (v: unknown) => {
    const n = numero(v);
    return n === null ? null : centavos(n);
  };
  return {
    id,
    empresaId,
    clienteId,
    tipo: texto(bruto.type),
    status: texto(bruto.status),
    valorCentavos: centavos(valor),
    valorAtualCentavos: emCentavos(bruto.currentAmount),
    valorPagoCentavos: emCentavos(bruto.paidAmount),
    // Visto no corpo do aviso do Conexa (execução do n8n de 07/10/2026):
    // `rawAmount` 5080, `discountAmount` 2920, `amount` 2160.
    descontoCentavos: emCentavos(bruto.discountAmount) ?? 0,
    quitadaEm: dia(bruto.paymentDate),
    competencia: dia(bruto.competenceDate),
    criadaEm: dia(bruto.createdAt),
    retemIss: bruto.hasISSRetention === true,
    valorIssCentavos: emCentavos(bruto.ISSAmount) ?? 0,
    notaNoConexa: inteiro(bruto.taxInvoiceNumber),
    vendasIds: Array.isArray(bruto.salesIds)
      ? bruto.salesIds.map(inteiro).filter((n): n is number => n !== null)
      : [],
    // A listagem (`GET /charges`) também traz `notes`: conferido em 15/12/2026.
    negociacao: lerNegociacao(bruto.notes),
  };
}

/** Uma venda da cobrança (`GET /sale/:id`). */
export type VendaLida = {
  id: number;
  /** Id do produto — ou da SALA, quando a venda é reserva. */
  produtoId: number | null;
  nome: string;
  quantidade: number;
  valorCentavos: number;
  status: string | null;
  contratoId: number | null;
};

export function lerVenda(bruto: Record<string, unknown>): VendaLida | null {
  const id = inteiro(bruto.saleId ?? bruto.id);
  if (id === null) return null;
  const produto =
    bruto.product && typeof bruto.product === "object"
      ? (bruto.product as Record<string, unknown>)
      : {};
  return {
    id,
    produtoId: inteiro(produto.id ?? bruto.productId),
    nome: texto(produto.name) ?? `venda ${id}`,
    quantidade: inteiro(bruto.quantity) ?? 1,
    valorCentavos: centavos(numero(bruto.amount) ?? 0),
    status: texto(bruto.status),
    contratoId: inteiro(bruto.contractId),
  };
}

/** A categoria de serviço de um produto (`GET /product/:id`). */
export function categoriaDoProduto(bruto: Record<string, unknown>): number | null {
  return inteiro(bruto.categoryId ?? bruto.serviceCategoryId);
}

/**
 * Nome no padrão das salas do Conexa: `[SEAWAY] - SALA DE ATENDIMENTO 02`,
 * `[SEBRAE] - AUDITÓRIO EMPREENDA`. Só vale para item que NÃO existe no
 * cadastro de produtos — é assim que a reserva aparece na venda.
 */
export function ehNomeDeSala(nome: string): boolean {
  return /^\s*\[[^\]]+\]\s*-\s*\S/.test(nome);
}

export type OrigemDoItem = "categoria" | "reserva de sala" | "sem categoria";

export type ItemClassificado = VendaLida & {
  categoriaId: number | null;
  origem: OrigemDoItem;
};

/**
 * De onde o código do item vai sair. `produto` é o que o cadastro devolveu:
 * `null` quando ele respondeu 404.
 */
export function classificarItem(
  venda: VendaLida,
  produto: { categoriaId: number | null } | null,
): ItemClassificado {
  if (produto?.categoriaId != null) {
    return { ...venda, categoriaId: produto.categoriaId, origem: "categoria" };
  }
  if (!produto && ehNomeDeSala(venda.nome)) {
    return { ...venda, categoriaId: null, origem: "reserva de sala" };
  }
  return { ...venda, categoriaId: null, origem: "sem categoria" };
}

/** O código do item pela tabela da tela, ou `null` — nunca um palpite. */
export function codigoDoItem(
  item: Pick<ItemClassificado, "origem" | "categoriaId">,
  config: Pick<NotasFiscaisConfig, "codigos" | "codigoReservaDeSala">,
): string | null {
  if (item.origem === "categoria" && item.categoriaId != null) {
    return config.codigos[String(item.categoriaId)] ?? null;
  }
  if (item.origem === "reserva de sala") return config.codigoReservaDeSala || null;
  return null;
}

export type Destino =
  | { tipo: "codigo"; codigo: string }
  | { tipo: "fora" }
  | { tipo: "conferir" };

/**
 * O que acontece com um item cobrado: a exceção do PRODUTO vence a categoria
 * (a categoria 5 mistura taxa de reserva, bebida e multa), e depois vale a
 * tabela da categoria. `null` = ninguém definiu: a cobrança fica aguardando.
 *
 * ⚠ A exceção só vale para item que existe no cadastro de produtos. O "produto"
 * de uma reserva de sala é o id da SALA, e um id de sala pode coincidir com um
 * id de produto — a regra do produto 2880 não pode pegar a sala 2880.
 */
export function destinoDoItem(
  item: Pick<ItemClassificado, "origem" | "categoriaId" | "produtoId">,
  config: Pick<NotasFiscaisConfig, "codigos" | "codigoReservaDeSala" | "produtos">,
): Destino | null {
  if (item.origem === "categoria") {
    const regra = regraDoProduto(config, item.produtoId);
    if (regra === "sem nota") return { tipo: "fora" };
    if (regra === "conferir") return { tipo: "conferir" };
    if (regra) return { tipo: "codigo", codigo: regra };
  }
  const codigo = codigoDoItem(item, config);
  return codigo ? { tipo: "codigo", codigo } : null;
}

function porQueSemCodigo(item: ItemClassificado): string {
  if (item.origem === "categoria") return `"${item.nome}" (categoria ${item.categoriaId} sem código)`;
  if (item.origem === "reserva de sala") return `"${item.nome}" (reserva de sala, sem código configurado)`;
  return `"${item.nome}" (produto ${item.produtoId ?? "?"} sem categoria no Conexa)`;
}

/**
 * A chave da nota: é o `integrationId` que vai à Spedy, idempotente por
 * empresa. A mesma cobrança e o mesmo código dão sempre a mesma chave, e a
 * Spedy não cria segunda nota com ela. Até 36 caracteres.
 */
export function chaveDaNota(cobrancaId: number, codigo: string): string {
  return `conexa-${cobrancaId}-${codigo.replace(/\D/g, "")}`;
}

const TETO_DA_DESCRICAO = 1000;

/** A discriminação do serviço: um item cobrado por linha. */
export function descricaoDaNota(itens: Pick<VendaLida, "nome" | "quantidade">[]): string {
  const texto = itens
    .map((i) => (i.quantidade > 1 ? `${i.quantidade}x ${i.nome}` : i.nome))
    .join("\n");
  return texto.length > TETO_DA_DESCRICAO ? `${texto.slice(0, TETO_DA_DESCRICAO - 1)}…` : texto;
}

export type NotaPlanejada = {
  codigo: string;
  valorCentavos: number;
  descricao: string;
  chave: string;
  vendas: number[];
  /**
   * O mês a que a cobrança se refere (AAAA-MM). É REGISTRO, e não vai à nota: a
   * competência da NFS-e é o dia da quitação (Laércio, 11/12/2026, revendo a resposta
   * de 06/10) — ver `dataDaQuitacao`, em `emissao/regras.ts`.
   */
  competencia: string | null;
};

export type Situacao = "PRONTA" | "AGUARDANDO_CLASSIFICACAO" | "CONFERIR" | "FORA_DA_REGRA";

export type Decisao = {
  situacao: Situacao;
  motivo: string | null;
  /** Montadas sempre que todo item cobrado tem código — inclusive em CONFERIR. */
  notas: NotaPlanejada[];
  observacoes: string[];
};

/** Uma nota por código de serviço: uma NFS-e carrega um código só. */
export function montarNotas(
  cobrancaId: number,
  itens: (ItemClassificado & { codigo: string })[],
  competencia: string | null = null,
): NotaPlanejada[] {
  const porCodigo = new Map<string, (ItemClassificado & { codigo: string })[]>();
  for (const item of itens) {
    const grupo = porCodigo.get(item.codigo) ?? [];
    grupo.push(item);
    porCodigo.set(item.codigo, grupo);
  }
  return [...porCodigo.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([codigo, grupo]) => ({
      codigo,
      valorCentavos: grupo.reduce((s, i) => s + i.valorCentavos, 0),
      descricao: descricaoDaNota(grupo),
      chave: chaveDaNota(cobrancaId, codigo),
      vendas: grupo.map((i) => i.id),
      competencia,
    }));
}

type ConfigDaDecisao = Pick<
  NotasFiscaisConfig,
  "codigos" | "codigoReservaDeSala" | "codigoSemVenda" | "clientes" | "inicio" | "produtos" | "empresas"
>;

/**
 * As perguntas que NÃO dependem dos itens: regra do cliente, estado da
 * cobrança, valor, nota já registrada. Devolve o motivo de ficar fora, ou
 * `null`. Separada para a rodada não ler as vendas de quem não terá nota.
 */
export function motivoParaFicarFora(
  cobranca: CobrancaLida,
  config: Pick<ConfigDaDecisao, "clientes" | "inicio" | "empresas">,
  evento: Evento,
): string | null {
  // ⚠ Unidade sem empresa na Spedy não tem nota pelo sistema — hoje, a One (5),
  // que o token passou a ver em 15/12/2026. Sem esta linha a cobrança dela cairia
  // em "aguardando código" (os produtos dela não têm categoria na tabela) e
  // encheria a tela do financeiro; a emissão e o aviso já a pulavam. Fora da
  // nota, as vendas da paga continuam lidas (`leVendasMesmoFora`): é delas que a
  // comissão de renovação tira o pagamento.
  if (!config.empresas[String(cobranca.empresaId)]) {
    return `a unidade ${cobranca.empresaId} do Conexa não tem empresa na Spedy: o sistema não emite nota dela`;
  }
  const regra = regraDoCliente(config, cobranca.clienteId);
  if (regra === "nunca") return "cliente marcado sem nota automática na tela";
  if (evento === "gerada" && regra !== "antes") {
    return "só cliente marcado \"antes\" tem nota na geração da cobrança";
  }
  // ⚠ Cliente "antes" cuja cobrança só aparece já paga (gerada e paga entre
  // duas rodadas) continua precisando da nota — e ela sai aqui. A exceção é a
  // cobrança gerada ANTES do início: aquela teve a nota na geração pelo fluxo
  // antigo, e emitir de novo no pagamento seria nota em dobro no corte.
  if (
    evento === "quitada" &&
    regra === "antes" &&
    config.inicio &&
    cobranca.criadaEm &&
    cobranca.criadaEm < config.inicio
  ) {
    return "cliente com nota na geração, e a cobrança foi gerada antes do início";
  }

  const statusEsperado = evento === "quitada" ? "paid" : "unpaid";
  if (cobranca.status !== statusEsperado) {
    return `a cobrança está "${cobranca.status ?? "sem status"}"`;
  }
  if (cobranca.valorCentavos <= 0) return "cobrança sem valor";
  if (cobranca.notaNoConexa) {
    return `o próprio Conexa já registra a nota nº ${cobranca.notaNoConexa}`;
  }
  return null;
}

/** A decisão de quem ficou fora antes de os itens serem lidos. */
export function decisaoDeFora(cobranca: CobrancaLida, motivo: string): Decisao {
  return { situacao: "FORA_DA_REGRA", motivo, notas: [], observacoes: observar(cobranca, []) };
}

/**
 * O que fazer com a cobrança. A ordem das perguntas é a da responsabilidade:
 * primeiro a regra do cliente, depois se a cobrança está no estado certo, e só
 * então se dá para montar a nota.
 */
export function decidir(
  cobranca: CobrancaLida,
  itens: ItemClassificado[],
  config: ConfigDaDecisao,
  evento: Evento,
): Decisao {
  const observacoes = observar(cobranca, itens);

  const fora = motivoParaFicarFora(cobranca, config, evento);
  if (fora) return { situacao: "FORA_DA_REGRA", motivo: fora, notas: [], observacoes };

  if (evento === "quitada" && regraDoCliente(config, cobranca.clienteId) === "antes") {
    observacoes.push("cliente com nota na geração, mas a cobrança só foi vista já paga");
  }

  // Item de R$ 0 (reserva descontada do pacote) não vai na nota, e por isso
  // não precisa de código: não pode segurar a cobrança.
  const cobrados = itens.filter((i) => i.valorCentavos > 0);

  // Cobrança SEM venda ligada: parcela de venda parcelada (a venda fica na 1ª
  // parcela) ou pagamento de renegociação. O n8n emitia uma nota de "Outros
  // Produtos" sem código; aqui vai o código padrão de "demais serviços", que a
  // task do Laercio define e ele confirmou — só quando a cobrança NÃO tem venda,
  // nunca quando as vendas existem e não deram código.
  if (!cobrados.length && !cobranca.vendasIds.length && config.codigoSemVenda) {
    observacoes.push(
      `sem venda ligada: nota com o código padrão ${config.codigoSemVenda} (demais serviços)`,
    );
    const nota = notaSemVenda(cobranca, config.codigoSemVenda);
    const ajusteSemVenda = pelaValorPago([nota], cobranca, false);
    if (ajusteSemVenda.motivo) {
      return { situacao: "CONFERIR", motivo: ajusteSemVenda.motivo, notas: [nota], observacoes };
    }
    if (cobranca.retemIss) {
      return {
        situacao: "CONFERIR",
        motivo: `o cliente retém ISS (${formatarReais(cobranca.valorIssCentavos)})`,
        notas: [nota],
        observacoes,
      };
    }
    return { situacao: "PRONTA", motivo: null, notas: ajusteSemVenda.notas, observacoes };
  }

  if (!cobrados.length) {
    return {
      situacao: "CONFERIR",
      motivo: cobranca.vendasIds.length
        ? "nenhuma venda da cobrança tem valor"
        : "a cobrança veio sem vendas",
      notas: [],
      observacoes,
    };
  }

  const destinos = cobrados.map((item) => ({ item, destino: destinoDoItem(item, config) }));
  const semCodigo = destinos.filter((d) => d.destino === null).map((d) => d.item);
  if (semCodigo.length) {
    return {
      situacao: "AGUARDANDO_CLASSIFICACAO",
      motivo: `sem código de serviço: ${semCodigo.map(porQueSemCodigo).join("; ")}`,
      notas: [],
      observacoes,
    };
  }

  const comCodigo = destinos.flatMap((d) =>
    d.destino?.tipo === "codigo" ? [{ ...d.item, codigo: d.destino.codigo }] : [],
  );
  const foraDaNota = destinos.filter((d) => d.destino?.tipo === "fora").map((d) => d.item);
  const aConferir = destinos.filter((d) => d.destino?.tipo === "conferir").map((d) => d.item);
  const notas = montarNotas(cobranca.id, comCodigo, mesDaCompetencia(cobranca.competencia));

  for (const item of foraDaNota) {
    observacoes.push(`fora da nota (sem CNAE): ${item.nome}, ${formatarReais(item.valorCentavos)}`);
  }
  if (!notas.length && !aConferir.length) {
    return {
      situacao: "FORA_DA_REGRA",
      motivo: "todos os itens cobrados ficam fora da nota de serviço (sem CNAE)",
      notas,
      observacoes,
    };
  }

  // O que ficou fora da nota continua sendo cobrado: a soma confere com ele.
  const soma = [...notas.map((n) => n.valorCentavos), ...[...foraDaNota, ...aConferir].map((i) => i.valorCentavos)]
    .reduce((s, v) => s + v, 0);
  // As vendas somam o valor cobrado MAIS o desconto da cobrança.
  const desconto = cobranca.descontoCentavos ?? 0;
  if (soma !== cobranca.valorCentavos + desconto) {
    return {
      situacao: "CONFERIR",
      motivo: `as vendas somam ${formatarReais(soma)} e a cobrança é de ${formatarReais(cobranca.valorCentavos)}${desconto ? ` (com desconto de ${formatarReais(desconto)})` : ""}`,
      notas,
      observacoes,
    };
  }
  if (aConferir.length) {
    return {
      situacao: "CONFERIR",
      motivo: `item para decidir à mão: ${aConferir.map((i) => `${i.nome}, ${formatarReais(i.valorCentavos)}`).join("; ")}`,
      notas,
      observacoes,
    };
  }
  const comDesconto = pelosDescontos(notas, desconto, foraDaNota.length > 0);
  if (comDesconto.motivo) {
    return { situacao: "CONFERIR", motivo: comDesconto.motivo, notas, observacoes };
  }
  if (desconto) {
    observacoes.push(`desconto de ${formatarReais(desconto)} na cobrança: a nota sai pelo valor cobrado`);
  }
  const ajuste = pelaValorPago(comDesconto.notas, cobranca, foraDaNota.length > 0);
  if (ajuste.motivo) {
    return { situacao: "CONFERIR", motivo: ajuste.motivo, notas, observacoes };
  }
  if (cobranca.retemIss) {
    return {
      situacao: "CONFERIR",
      motivo: `o cliente retém ISS (${formatarReais(cobranca.valorIssCentavos)})`,
      notas,
      observacoes,
    };
  }
  return { situacao: "PRONTA", motivo: null, notas: ajuste.notas, observacoes };
}

/**
 * A nota de uma cobrança sem venda: o valor da cobrança, no código padrão. A
 * discriminação é a mesma coisa que o n8n dizia ("Outros Produtos"), só que com
 * a cobrança que se pode achar no Conexa.
 */
export function notaSemVenda(
  cobranca: Pick<CobrancaLida, "id" | "valorCentavos" | "competencia">,
  codigo: string,
): NotaPlanejada {
  return {
    codigo,
    valorCentavos: cobranca.valorCentavos,
    descricao: `Serviços prestados — cobrança nº ${cobranca.id}`,
    chave: chaveDaNota(cobranca.id, codigo),
    vendas: [],
    competencia: mesDaCompetencia(cobranca.competencia),
  };
}

/**
 * O desconto da cobrança tira da nota o que ele tirou do cliente: a nota sai
 * pelo valor COBRADO, não pela soma das vendas (a de R$ 2.160 do n8n, e não os
 * R$ 5.080 das vendas).
 *
 * ⚠ Só com UMA nota e nenhum item fora dela. Com dois códigos, ou com bebida
 * fora da nota, não existe rateio honesto — o desconto pode ter sido de um item
 * só —, e a cobrança vai para conferência com o motivo escrito.
 */
export function pelosDescontos(
  notas: NotaPlanejada[],
  descontoCentavos: number,
  haItemFora: boolean,
): { notas: NotaPlanejada[]; motivo: string | null } {
  if (descontoCentavos <= 0) return { notas, motivo: null };
  if (notas.length !== 1 || haItemFora) {
    return {
      notas,
      motivo: `desconto de ${formatarReais(descontoCentavos)} em cobrança com ${notas.length > 1 ? "mais de um código" : "itens fora da nota"}: não dá para ratear`,
    };
  }
  return {
    notas: [{ ...notas[0], valorCentavos: notas[0].valorCentavos - descontoCentavos }],
    motivo: null,
  };
}

/** AAAA-MM de uma data AAAA-MM-DD, ou `null`. */
export function mesDaCompetencia(data: string | null): string | null {
  return data && /^\d{4}-\d{2}/.test(data) ? data.slice(0, 7) : null;
}

/**
 * A nota sai pelo VALOR PAGO, sempre (Laercio, 06/10/2026): com juros e multa o
 * cliente pagou mais que o serviço, e a nota acompanha o pago.
 *
 * ⚠ A diferença só vai para a nota quando há UMA nota e nenhum item ficou fora
 * dela: com dois códigos, ou com bebida fora da nota, não existe jeito honesto
 * de ratear — qualquer divisão seria palpite sobre o que o juro incidiu. Esses
 * casos vão para conferência, com o motivo escrito.
 */
export function pelaValorPago(
  notas: NotaPlanejada[],
  cobranca: Pick<CobrancaLida, "valorCentavos" | "valorPagoCentavos">,
  haItemFora: boolean,
): { notas: NotaPlanejada[]; motivo: string | null } {
  const pago = cobranca.valorPagoCentavos;
  if (pago === null || pago <= 0 || pago === cobranca.valorCentavos) return { notas, motivo: null };
  if (notas.length !== 1 || haItemFora) {
    return {
      notas,
      motivo: `paga ${formatarReais(pago)} sobre ${formatarReais(cobranca.valorCentavos)}, e a diferença não dá para ratear ${notas.length > 1 ? "entre as notas" : "com itens fora da nota"}`,
    };
  }
  return {
    notas: [{ ...notas[0], valorCentavos: notas[0].valorCentavos + (pago - cobranca.valorCentavos) }],
    motivo: null,
  };
}

/** Avisos que não mudam a decisão, mas que quem confere precisa ver. */
function observar(cobranca: CobrancaLida, itens: ItemClassificado[]): string[] {
  const avisos: string[] = [];
  const pago = cobranca.valorPagoCentavos;
  if (pago !== null && pago !== cobranca.valorCentavos) {
    avisos.push(
      `paga ${formatarReais(pago)} sobre ${formatarReais(cobranca.valorCentavos)} (${pago > cobranca.valorCentavos ? "juros/multa" : "desconto"}) — a nota sai pelo valor pago`,
    );
  }
  const zerados = itens.filter((i) => i.valorCentavos <= 0).length;
  if (zerados) {
    avisos.push(`${zerados} item(ns) de R$ 0 (descontados do pacote) fora da nota`);
  }
  return avisos;
}

/**
 * De que dia a rodada procura cobranças pagas: o início configurado, mas nunca
 * mais que `DIAS_PARA_TRAS` antes de hoje.
 */
export function desdeQuando(hoje: string, inicio: string | null): string {
  const limite = somarDias(hoje, -DIAS_PARA_TRAS);
  const desde = inicio ?? hoje;
  return desde < limite ? limite : desde > hoje ? hoje : desde;
}
