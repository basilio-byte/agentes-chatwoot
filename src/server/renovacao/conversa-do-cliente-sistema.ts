import { clienteDeLeitura } from "@/server/integrations/chatwoot/credenciais";
import { formatarCliente } from "@/server/integrations/conexa/formatacao";
import { abrirConexa } from "@/server/integrations/conexa/sistema";
import { abrirConversaDoCliente, type ResultadoDaConversa } from "./conversa-do-cliente";

/**
 * `abrirConversaDoCliente` ligada ao Conexa e ao Chatwoot de verdade. A regra
 * está em `conversa-do-cliente.ts`; aqui só se abrem as duas credenciais.
 *
 * O Chatwoot é o cliente com o token de usuário (o mesmo do aviso de cobrança):
 * contato e conversa novos saem em nome da pessoa dona do token, e é por ele que
 * quem clica consegue responder. Conexa ou Chatwoot desligado no painel vale
 * aqui também.
 */
export async function abrirConversaDoClienteDoSistema(clienteId: number): Promise<ResultadoDaConversa> {
  const conexa = await abrirConexa("renovacao-conversa");
  if ("erro" in conexa) return { ok: false, motivo: `Conexa: ${conexa.erro}` };

  const chatwoot = await clienteDeLeitura();
  if (!chatwoot) {
    return { ok: false, motivo: "Chatwoot: falta a URL, a conta ou o token de usuário em Integrações" };
  }
  const { baseUrl, accountId } = chatwoot.config;

  return abrirConversaDoCliente(clienteId, {
    async lerCliente(id) {
      const bruto = await conexa.cliente.obterCliente(id);
      const cliente = formatarCliente(bruto);
      return { nome: cliente.nome, celular: cliente.celular, telefones: cliente.telefones };
    },
    chatwoot: chatwoot.cliente,
    urlDaConversa: (conversaId) => `${baseUrl}/app/accounts/${accountId}/conversations/${conversaId}`,
  });
}
