import { z } from "zod";
import { linhaDeFeriadoValida } from "./feriados";

/**
 * Configuração da pré-verificação dos extras: a linha `EXTRAS` de
 * `Integration`. O liga/desliga é o `enabled` da linha; aqui mora o resto.
 *
 * ⚠ Ligada começa em `sombra`: a rodada lê os pedidos no ClickUp e o Conexa,
 * confere e registra o que faria, sem mexer em tarefa nenhuma. É a "uma semana
 * em teste" do estudo aprovado pelo Pedro (30/11/2026). `ligado` põe a etiqueta
 * e comenta na tarefa.
 */

/**
 * Os padrões dos feriados de Natal e do RN. Os nacionais são do código
 * (`feriados.ts`). ⚠ A lista foi montada por nós, e quem confirma é o
 * financeiro: Santos Reis (06/01) e Nossa Senhora da Apresentação (21/11) são
 * de Natal, e os Mártires de Cunhaú e Uruaçu (03/10) são do RN.
 */
export const FERIADOS_LOCAIS_PADRAO = ["06/01 Santos Reis", "03/10 Mártires de Cunhaú e Uruaçu", "21/11 Nossa Senhora da Apresentação"];

/** Os produtos de taxa no Conexa (conferidos em 30/11/2026): noite e sábado R$ 65, domingo R$ 85. */
export const PRODUTOS_DE_TAXA_PADRAO = [2805, 3100, 2804, 3101];

/** Quem pede os extras da manutenção (a task do Pedro, 14/12/2026, nomeia o Fúlvio). */
export const SOLICITANTES_DA_MANUTENCAO_PADRAO = ["Fúlvio Fernandes Valle"];

/**
 * Os extras da manutenção (`manutencao.ts`): modo próprio, porque a regra é
 * nova e escreve em tarefa de outra equipe. ⚠ Nasce em `sombra` mesmo com a
 * pré-verificação dos extras de reserva já ligada: confere e registra, sem
 * mexer nas tarefas, até alguém passar para `ligado` na tela.
 */
export const manutencaoConfigSchema = z.object({
  modo: z.enum(["desligado", "sombra", "ligado"]).default("sombra"),
  /** Quem cria (ou é responsável por) os pedidos, um nome por linha. Vazia, nada é da manutenção. */
  solicitantes: z.array(z.string().trim().min(2).max(80)).max(30).default(SOLICITANTES_DA_MANUTENCAO_PADRAO),
});

export type ManutencaoConfig = z.infer<typeof manutencaoConfigSchema>;

export const extrasConfigSchema = z.object({
  modo: z.enum(["sombra", "ligado"]).default("sombra"),
  /** A lista do ClickUp onde o formulário cria os pedidos (💳 Atividades financeiro). */
  listaId: z.string().trim().regex(/^\d+$/).default("211131380"),
  /** A etiqueta do pedido que passou em todas as conferências. Tem de existir no espaço. */
  etiqueta: z.string().trim().min(2).max(40).default("pré verificado"),
  /**
   * Quem pode fazer extra, um nome por linha (a lista que o Pedro vai mandar).
   * Vazia, ninguém é recusado por não estar nela.
   */
  prestadores: z.array(z.string().trim().min(2).max(80)).max(200).default([]),
  feriadosLocais: z
    .array(z.string().trim().refine(linhaDeFeriadoValida))
    .max(60)
    .default(FERIADOS_LOCAIS_PADRAO),
  produtosDeTaxa: z.array(z.number().int().positive()).min(1).max(20).default(PRODUTOS_DE_TAXA_PADRAO),
  /** Até onde a rodada olha para trás nas tarefas da lista. */
  diasParaTras: z.number().int().min(7).max(120).default(60),
  manutencao: manutencaoConfigSchema.prefault({}),
});

export type ExtrasConfig = z.infer<typeof extrasConfigSchema>;

/** A config gravada, com os padrões no que faltar; inválida cai nos padrões. */
export function lerConfigExtras(bruto: unknown): ExtrasConfig {
  const lido = extrasConfigSchema.safeParse(bruto ?? {});
  return lido.success ? lido.data : extrasConfigSchema.parse({});
}

/**
 * O formulário da aba vira config — ou a primeira recusa, em texto para quem
 * preencheu.
 */
export function configDoFormulario(
  ler: (campo: string) => string | null,
  /**
   * A config gravada agora. ⚠ Formulário aberto antes dos campos da manutenção
   * não os manda: sem isto, salvá-lo voltaria a manutenção para o padrão.
   */
  atual: ExtrasConfig = lerConfigExtras(null),
): { config: ExtrasConfig } | { erro: string } {
  const valor = (campo: string) => (ler(campo) ?? "").replace(/\r\n/g, "\n").trim();
  const linhas = (campo: string) =>
    valor(campo)
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);

  const feriados = linhas("feriadosLocais");
  const ruim = feriados.find((f) => !linhaDeFeriadoValida(f));
  if (ruim) {
    return {
      erro: `Feriados: "${ruim}" não é uma data. Use dd/mm (todo ano), dd/mm/aaaa (só naquele ano), "carnaval" ou "corpus christi", uma por linha.`,
    };
  }

  const produtos = valor("produtosDeTaxa")
    .split(/[\s,;]+/)
    .filter(Boolean)
    .map(Number);
  if (produtos.some((n) => !Number.isInteger(n) || n <= 0)) {
    return { erro: "Produtos de taxa: informe os ids do Conexa, separados por vírgula." };
  }

  const lido = extrasConfigSchema.safeParse({
    modo: valor("modo"),
    listaId: valor("listaId"),
    etiqueta: valor("etiqueta"),
    prestadores: [...new Set(linhas("prestadores"))],
    feriadosLocais: feriados,
    produtosDeTaxa: [...new Set(produtos)],
    diasParaTras: Number(valor("diasParaTras") || Number.NaN),
    manutencao: {
      modo: ler("manutencaoModo") === null ? atual.manutencao.modo : valor("manutencaoModo"),
      solicitantes:
        ler("manutencaoSolicitantes") === null
          ? atual.manutencao.solicitantes
          : [...new Set(linhas("manutencaoSolicitantes"))],
    },
  });
  if (!lido.success) {
    const caminho = lido.error.issues[0]?.path ?? [];
    const campo = caminho[0] === "manutencao" ? `manutencao.${String(caminho[1] ?? "")}` : String(caminho[0] ?? "");
    const rotulo: Record<string, string> = {
      modo: "Modo",
      listaId: "Lista do ClickUp (só o número)",
      etiqueta: "Etiqueta (de 2 a 40 caracteres)",
      prestadores: "Prestadores (um nome por linha, até 200)",
      feriadosLocais: "Feriados",
      produtosDeTaxa: "Produtos de taxa",
      diasParaTras: "Dias para trás (inteiro, de 7 a 120)",
      "manutencao.modo": "Extras da manutenção: modo",
      "manutencao.solicitantes": "Extras da manutenção: quem pede (um nome por linha, até 30)",
    };
    return { erro: `${rotulo[campo] ?? campo}: valor inválido ou em branco.` };
  }
  return { config: lido.data };
}
