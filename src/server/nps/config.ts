import { z } from "zod";
import { CHAVE_DE_CHECKBOX } from "@/server/conversa-marcada/evento";

/**
 * Configuração da pesquisa de satisfação: a linha `NPS` de `Integration`.
 *
 * Os padrões são os do fluxo "NPS SEAHUB" do n8n que esta função substitui
 * (15/09/2026) — o checkbox, a caixa, as duas listas do CRM e os textos, letra
 * por letra —, então ligar sem mexer em nada reproduz o que a equipe conhece. O
 * que mudou de propósito está em `regras.ts` e na seção do AGENTS.md.
 */

export const TEXTOS_PADRAO = {
  agradecimento:
    "Muito obrigado pelo seu contato! 😊\n\nA conversa será encerrada automaticamente após alguns minutos de inatividade.",
  convite:
    "Vou te encaminhar uma pesquisa de satisfação com uma pergunta sobre o nosso atendimento e serviço.:",
  pergunta:
    "De 1 à 5, o quanto você indicaria o Seahub?\n\n1- ⭐\n2- ⭐⭐\n3- ⭐⭐⭐\n4- ⭐⭐⭐⭐\n5- ⭐⭐⭐⭐⭐",
  // O 1º lembrete NÃO promete encerrar: outro vem depois (pedido do Régis,
  // 30/11/2026). Quem avisa que a conversa vai ser encerrada é o último.
  lembrete:
    "Olá! 👋 Consegue responder nossa pesquisa do último atendimento? É só mandar um número de 1 a 5. Sua opinião nos ajuda a melhorar sempre. 💙",
  // "2 horas" é o `horasAteEncerrar` padrão: mudou um, mude o outro.
  ultimoLembrete:
    "Oi! Passando só mais uma vez 😊 Sua nota de 1 a 5 para o nosso atendimento leva um segundinho e faz muita diferença para a gente. 💙\n\nEste atendimento será encerrado automaticamente após 2 horas.\nSe precisar falar conosco novamente, basta enviar uma nova mensagem.",
  notaBaixa:
    "Agradecemos sua avaliação e sentimos muito que sua experiência não tenha sido ideal.🙏 Queremos melhorar.\n\nPode nos contar o que aconteceu para ajustarmos rapidamente?",
  notaAlta:
    "Muito obrigado pela sua avaliação!💙\n\nFicamos felizes em saber que teve uma boa experiência. Conte sempre com o Seahub!",
};

const texto = (padrao: string) => z.string().trim().min(1).default(padrao);

export const npsConfigSchema = z.object({
  /** A chave do checkbox da conversa que manda a pesquisa. */
  checkbox: z.string().regex(CHAVE_DE_CHECKBOX).default("nps_perdido"),
  /** Caixas em que a pesquisa vale. Marcar o checkbox noutra caixa não faz nada. */
  caixas: z.array(z.number().int().positive()).min(1).default([29]),
  /** Onde gravar a nota: apelido cadastrado no ClickUp ou id da lista. */
  listasDaNota: z
    .array(z.string().trim().min(1))
    .max(5)
    .default(["901306195904", "901302419821"]),
  campoDaNota: z.string().trim().min(1).default("NPS"),
  campoDoTelefone: z.string().trim().min(1).default("CELULAR"),
  horasAteLembrete: z.number().min(0.25).max(48).default(3),
  /**
   * Do 1º lembrete ao último: o terceiro pedido de resposta, contando a própria
   * pesquisa (pedido do Régis, 30/11/2026: poucas respostas no chat). O mesmo
   * intervalo da pesquisa ao 1º. 0 = um lembrete só, como era antes; aí ele sai
   * com o texto do último, que é o que avisa do encerramento.
   */
  horasAteSegundoLembrete: z
    .number()
    .min(0)
    .max(48)
    .refine((h) => h === 0 || h >= 0.25)
    .default(3),
  /**
   * O último lembrete só sai neste horário (São Paulo), de `horaDeInicio` até
   * antes de `horaDeFim`. Mais de um terço das pesquisas sai depois das 15 h, e
   * 6 h depois já é noite. Fora do horário, ele fica para a abertura seguinte se
   * ainda couber na janela de 24 h do WhatsApp; senão, a conversa só é resolvida.
   */
  horaDeInicio: z.number().int().min(0).max(23).default(8),
  horaDeFim: z.number().int().min(1).max(24).default(20),
  /** Depois do ÚLTIMO lembrete, sem nota, a conversa é resolvida. */
  horasAteEncerrar: z.number().min(0.25).max(48).default(2),
  /**
   * Depois da nota, a conversa é resolvida quando o cliente fica este tempo sem
   * escrever. Era 1 minuto no n8n; o usuário pediu 5 ou 10 (15/09/2026), para
   * quem responde "o que aconteceu?" ter tempo de contar.
   */
  minutosAposNota: z.number().int().min(1).max(120).default(10),
  /** O mesmo telefone não recebe a pesquisa de novo dentro deste intervalo. 0 = sem limite. */
  horasEntrePesquisas: z.number().int().min(0).max(720).default(24),
  /**
   * A pesquisa no fim de um atendimento feito só pelo robô (pedido do Régis,
   * 17/11/2026): quem decide QUANDO é o agente, registrando o prazo do cliente
   * com acao "pesquisa" depois de concluir o pedido. Desligada, esse prazo só
   * resolve a conversa, como a acao "resolver". Ligada por padrão porque nada
   * muda até um prompt usar a ação.
   */
  automatica: z.boolean().default(true),
  textos: z
    .object({
      agradecimento: texto(TEXTOS_PADRAO.agradecimento),
      convite: texto(TEXTOS_PADRAO.convite),
      pergunta: texto(TEXTOS_PADRAO.pergunta),
      lembrete: texto(TEXTOS_PADRAO.lembrete),
      ultimoLembrete: texto(TEXTOS_PADRAO.ultimoLembrete),
      notaBaixa: texto(TEXTOS_PADRAO.notaBaixa),
      notaAlta: texto(TEXTOS_PADRAO.notaAlta),
    })
    .default(TEXTOS_PADRAO),
}).refine((c) => c.horaDeFim > c.horaDeInicio, { path: ["horaDeFim"] });

export type NpsConfig = z.infer<typeof npsConfigSchema>;

/**
 * A config gravada, com os padrões no que faltar. Só o formulário grava, e ele
 * valida antes: config inválida aqui é linha mexida à mão, e cai nos padrões.
 */
export function lerConfigNps(bruto: unknown): NpsConfig {
  const lido = npsConfigSchema.safeParse(bruto ?? {});
  return lido.success ? lido.data : npsConfigSchema.parse({});
}

const ROTULOS: Record<string, string> = {
  checkbox: "Checkbox (minúsculas, números e _)",
  caixas: "Caixas",
  listasDaNota: "Listas onde gravar a nota (até 5)",
  campoDaNota: "Campo da nota",
  campoDoTelefone: "Campo do telefone",
  horasAteLembrete: "Horas até o 1º lembrete (de 0,25 a 48)",
  horasAteSegundoLembrete: "Horas do 1º ao último lembrete (0, ou de 0,25 a 48)",
  horaDeInicio: "Hora em que o último lembrete começa a poder sair (inteiro, de 0 a 23)",
  horaDeFim: "Hora em que o último lembrete deixa de sair (inteiro, de 1 a 24, depois do início)",
  horasAteEncerrar: "Horas até encerrar sem nota (de 0,25 a 48)",
  minutosAposNota: "Minutos até encerrar depois da nota (inteiro, de 1 a 120)",
  horasEntrePesquisas: "Intervalo por telefone (inteiro, de 0 a 720 horas)",
  automatica: "Pesquisa no fim dos atendimentos do robô",
  agradecimento: "Texto de agradecimento",
  convite: "Texto de convite",
  pergunta: "Texto da pergunta",
  lembrete: "Texto do 1º lembrete",
  ultimoLembrete: "Texto do último lembrete",
  notaBaixa: "Resposta à nota de 1 a 3",
  notaAlta: "Resposta à nota 4 ou 5",
};

/**
 * O formulário da tela de Integrações vira config — ou a primeira recusa, em
 * texto para quem preencheu. Número em branco é recusa, não zero: `Number("")`
 * é 0, e "sem intervalo por telefone" não pode nascer de um campo esquecido.
 */
export function configDoFormulario(
  ler: (campo: string) => string | null,
): { config: NpsConfig } | { erro: string } {
  const valor = (campo: string) => (ler(campo) ?? "").replace(/\r\n/g, "\n").trim();
  const itens = (campo: string) =>
    valor(campo)
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  const numero = (campo: string) => {
    const bruto = valor(campo).replace(",", ".");
    return bruto === "" ? Number.NaN : Number(bruto);
  };

  const caixas = itens("caixas").map(Number);
  if (caixas.length === 0 || caixas.some((n) => !Number.isInteger(n) || n <= 0)) {
    return {
      erro: "Caixas: informe o número de cada caixa do Chatwoot (ex.: 29), separados por vírgula.",
    };
  }

  const candidato = {
    checkbox: valor("checkbox"),
    caixas: [...new Set(caixas)],
    listasDaNota: [...new Set(itens("listasDaNota"))],
    campoDaNota: valor("campoDaNota"),
    campoDoTelefone: valor("campoDoTelefone"),
    horasAteLembrete: numero("horasAteLembrete"),
    horasAteSegundoLembrete: numero("horasAteSegundoLembrete"),
    horaDeInicio: numero("horaDeInicio"),
    horaDeFim: numero("horaDeFim"),
    horasAteEncerrar: numero("horasAteEncerrar"),
    minutosAposNota: numero("minutosAposNota"),
    horasEntrePesquisas: numero("horasEntrePesquisas"),
    // Formulário de versão antiga, sem o campo, não desliga nada: a caixa
    // desmarcada só vale quando a tela diz que mostrou a caixa.
    automatica: ler("automaticaNaTela") === "1" ? ler("automatica") === "on" : true,
    textos: {
      agradecimento: valor("textoAgradecimento"),
      convite: valor("textoConvite"),
      pergunta: valor("textoPergunta"),
      lembrete: valor("textoLembrete"),
      ultimoLembrete: valor("textoUltimoLembrete"),
      notaBaixa: valor("textoNotaBaixa"),
      notaAlta: valor("textoNotaAlta"),
    },
  };

  const lido = npsConfigSchema.safeParse(candidato);
  if (!lido.success) {
    const caminho = (lido.error.issues[0]?.path ?? []).map(String);
    const chave = caminho.at(-1) ?? "";
    return { erro: `${ROTULOS[chave] ?? caminho.join(".")}: valor inválido ou em branco.` };
  }
  return { config: lido.data };
}
