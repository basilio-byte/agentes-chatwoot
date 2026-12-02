import { UserRole } from "@/generated/prisma/enums";

/**
 * O que cada papel realmente faz — fonte única, para a tela nunca descrever um
 * poder que o código não concede (nem esconder um que ele concede).
 *
 * Os textos abaixo são a leitura de `exigirPapel(...)` espalhado pelas server
 * actions e de `podeEditar(...)` nas telas. Mexeu na permissão de alguma ação?
 * A descrição aqui é parte da mudança, não documentação opcional: é por ela que
 * alguém decide a quem entregar uma conta.
 */

/**
 * A régua dos papéis. Mora aqui, e não em `auth-guard.ts`, porque o MCP precisa
 * da MESMA régua sem arrastar o Auth.js junto — e régua copiada é régua que
 * diverge.
 */
const PESO: Record<UserRole, number> = {
  [UserRole.VIEWER]: 0,
  [UserRole.ADMIN]: 1,
  [UserRole.OWNER]: 2,
};

/** O papel alcança o mínimo exigido? */
export function alcancaPapel(papel: UserRole, minimo: UserRole): boolean {
  return PESO[papel] >= PESO[minimo];
}

export type DescricaoDePapel = {
  rotulo: string;
  /** Uma linha, para a dica embaixo do seletor. */
  resumo: string;
  pode: string[];
  naoPode: string[];
};

export const PAPEIS: Record<UserRole, DescricaoDePapel> = {
  [UserRole.VIEWER]: {
    rotulo: "Leitura",
    resumo: "Acompanha tudo e não altera nada — nem gasta crédito.",
    pode: [
      "Ver agentes, conversas, execuções e consumo",
      "Abrir o detalhe de uma execução e ler a transcrição",
      "Ler as lacunas dos agentes: o que faltou para eles resolverem sozinhos",
      "Ler os documentos de apoio dos agentes (playbook, matriz de qualificação) e filtrar agentes e execuções por setor",
      "Conectar um assistente de I.A. pelo MCP, só para consultar",
      "Trocar a própria senha",
    ],
    naoPode: [
      "Criar ou editar agentes, integrações e gatilhos",
      "Testar no playground — cada teste gasta crédito da OpenRouter",
      "Ver credenciais ou mexer em contas",
      "Ver a contagem de prazos perdidos por pessoa",
      "Ver quanto cada pessoa gasta da cota Claude dos OpenClaws",
      // É quanto cada pessoa do financeiro recebe pelas renovações.
      "Ver a comissão de renovação (aba Comissão de Renovações e a planilha dela)",
      // Vê, no cartão do saldo, SE o alerta está ligado — nunca os telefones.
      "Ver ou mudar quem recebe o alerta de saldo por WhatsApp",
      // A aba do aviso à equipe mostra só QUANTAS pessoas recebem.
      "Ver ou mudar quem recebe o aviso à equipe por WhatsApp",
    ],
  },

  [UserRole.ADMIN]: {
    rotulo: "Administrador",
    resumo: "Cria e opera agentes; não vê credenciais nem mexe em contas.",
    pode: [
      "Criar, editar, arquivar e excluir agentes",
      "Ligar/desligar agente e definir quem é o de entrada",
      "Configurar integrações, testar conexão e escolher as tools de cada agente",
      "Configurar e ligar a leitura de mídia (áudio, imagem, documento)",
      "Ligar e desligar o gatilho HTTP de um agente",
      "Configurar o alerta de saldo por WhatsApp — limite e telefones — e mandar a mensagem de teste",
      "Cadastrar quem recebe o aviso à equipe por WhatsApp, que os agentes mandam",
      "Resolver lacunas dos agentes (escrevendo o que foi feito, com a data) e reabrir uma resolvida — não existe mais exclusão",
      // O texto do documento entra no prompt do agente: mexer nele muda o que o
      // agente diz ao cliente, no mesmo nível de mexer no prompt.
      "Criar, editar e apagar documentos de apoio e escolher quais agentes os recebem",
      "Definir o setor de cada agente",
      "Ver a comissão de renovação do mês e baixar a planilha dela (aba Comissão de Renovações)",
      "Trocar o motor dos agentes entre OpenRouter e Claude MAX, na chave geral ou agente por agente",
      "Testar no playground",
      "Operar os agentes por um assistente de I.A. (MCP), com os limites deste papel",
    ],
    naoPode: [
      "Ver ou trocar as credenciais das integrações",
      "Gerar ou rotacionar o token do gatilho HTTP",
      "Criar contas, mudar papéis ou redefinir a senha de outra pessoa",
      // A tela Prazos conta falta POR PESSOA, e o painel é aberto à equipe
      // inteira — inclusive a quem está sendo contado. Quem decide o que fazer
      // com o número é quem responde pela equipe.
      "Ver a contagem de prazos perdidos por pessoa (tela Prazos)",
      // A tela OpenClaws mostra o consumo POR PESSOA, e o painel é aberto à
      // equipe inteira — inclusive a quem está sendo medido.
      "Ver o consumo de cada pessoa na cota Claude dos OpenClaws (tela OpenClaws)",
    ],
  },

  [UserRole.OWNER]: {
    rotulo: "Proprietário",
    resumo: "Faz tudo, inclusive credenciais e contas.",
    pode: [
      "Tudo o que o Administrador faz",
      // O JSON da conta de serviço do Google entra aqui como qualquer outra
      // credencial: quem o cola é `salvarChaveGoogle`, que exige OWNER. Deixar
      // a frase desatualizada faria alguém entregar uma conta de ADMIN
      // achando que ela não alcança credencial nenhuma.
      "Trocar as credenciais de Chatwoot, ClickUp, Conexa, ZapSign, OpenAI e Google Workspace",
      "Gerar e rotacionar o token do gatilho HTTP",
      "Criar contas, mudar papéis, redefinir senha e desativar pessoas",
      "Ver a tela Prazos: quantas vezes cada pessoa deixou vencer o prazo de resposta da equipe",
      "Ver a tela OpenClaws: quanto cada pessoa gasta da cota Claude, os bloqueios da conta, e gerar o token do coletor",
    ],
    naoPode: [
      "Desativar a própria conta",
      "Deixar o painel sem nenhum proprietário ativo",
      // O token do MCP não herda o que é só de proprietário: credencial, conta
      // e exclusão ficam fora do servidor inteiro, qualquer que seja o dono.
      "Mexer em credenciais, contas ou excluir agentes pelo MCP — isso fica só no painel",
    ],
  },
};

/**
 * Do menor para o maior privilégio.
 *
 * É a ordem em que os papéis aparecem nos seletores, de propósito: quem está
 * liberando acesso lê de cima para baixo e encontra primeiro a opção mais
 * contida.
 */
export const ORDEM_DOS_PAPEIS: UserRole[] = [
  UserRole.VIEWER,
  UserRole.ADMIN,
  UserRole.OWNER,
];

/** Só o rótulo — para onde não cabe a descrição inteira. */
export function rotuloDoPapel(papel: UserRole) {
  return PAPEIS[papel].rotulo;
}
