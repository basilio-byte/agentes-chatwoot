import { conversaParaAviso, type ClienteDeAviso } from "@/server/alerta-de-saldo/conversa";
import { normalizarTelefone } from "@/server/alerta-de-saldo/regras";
import { CAIXA_DO_WHATSAPP } from "./whatsapp";

/**
 * O link "Conversa" da lista "Reajustados aguardando pagamento" (pedido do
 * Laércio, 17/12/2026): um clique leva a quem cobra até a conversa do cliente no
 * Chatwoot, já pronta para receber mensagem.
 *
 * É o MESMO caminho do aviso de cobrança e do WhatsApp da renovação ONE
 * (`conversaParaAviso`, caixa 31): reaproveita o contato e a conversa aberta
 * que já existem e só cria o que falta. ⚠ Não manda nada, não atribui, não
 * reabre e não resolve: abrir a conversa não pode tirar o cliente de quem está
 * com ele. Quem escreve é a pessoa, no Chatwoot.
 *
 * Regras puras e as dependências injetadas, para o teste não precisar de rede;
 * a ligação com o Conexa e o Chatwoot de verdade está em
 * `conversa-do-cliente-sistema.ts`.
 */

/** O que importa do cliente do Conexa (`formatarCliente`). */
export type ClienteParaConversa = {
  nome?: string | null;
  celular?: string | null;
  telefones?: string[] | null;
};

/**
 * Os telefones do cliente que podem ter WhatsApp, em E.164 e sem repetição, o
 * celular do cadastro primeiro. Fixo (DDD + 8 dígitos começando em 2 a 5) não
 * vai: abriria um contato que nunca responde.
 *
 * ⚠ O nono dígito fica como o Conexa guarda: `normalizarTelefone` não o
 * acrescenta (há conta de WhatsApp sem ele, e inventar o número mandaria a
 * mensagem para ninguém).
 */
export function telefonesDoCliente(cliente: ClienteParaConversa): string[] {
  const vistos = new Set<string>();
  for (const bruto of [cliente.celular, ...(cliente.telefones ?? [])]) {
    if (!bruto) continue;
    const e164 = normalizarTelefone(bruto);
    if (!e164) continue;
    if (e164.startsWith("+55")) {
      // O número depois do DDD: celular começa em 6 a 9; fixo, em 2 a 5.
      const local = e164.slice(5);
      if (!/^[6-9]/.test(local)) continue;
    }
    vistos.add(e164);
  }
  return [...vistos];
}

export type ResultadoDaConversa =
  | { ok: true; url: string; nova: boolean }
  | { ok: false; motivo: string };

export type DependenciasDaConversa = {
  /** O cliente do Conexa; `null` quando o Conexa não o devolve. */
  lerCliente: (clienteId: number) => Promise<ClienteParaConversa | null>;
  chatwoot: ClienteDeAviso;
  urlDaConversa: (conversaId: number) => string;
};

export async function abrirConversaDoCliente(
  clienteId: number,
  deps: DependenciasDaConversa,
): Promise<ResultadoDaConversa> {
  if (!Number.isInteger(clienteId) || clienteId <= 0) {
    return { ok: false, motivo: "cliente inválido" };
  }

  let cliente: ClienteParaConversa | null;
  try {
    cliente = await deps.lerCliente(clienteId);
  } catch {
    return { ok: false, motivo: "não consegui ler o cliente no Conexa agora; tente de novo em instantes" };
  }
  if (!cliente) return { ok: false, motivo: `o Conexa não tem o cliente ${clienteId}` };

  const [telefone] = telefonesDoCliente(cliente);
  if (!telefone) {
    return { ok: false, motivo: "o cadastro do cliente no Conexa não tem celular para o WhatsApp" };
  }

  try {
    const conversa = await conversaParaAviso(deps.chatwoot, CAIXA_DO_WHATSAPP, {
      nome: cliente.nome?.trim() || `Cliente ${clienteId}`,
      telefone,
    });
    return { ok: true, url: deps.urlDaConversa(conversa.conversaId), nova: conversa.nova };
  } catch (erro) {
    // O erro do Chatwoot pode repetir o número do cliente: não vai para a tela.
    const detalhe = erro instanceof Error ? erro.message : String(erro);
    console.error(`[renovacao] conversa do cliente ${clienteId}:`, detalhe.slice(0, 300));
    return { ok: false, motivo: "o Chatwoot não abriu a conversa; confira o celular no Conexa e tente de novo" };
  }
}
