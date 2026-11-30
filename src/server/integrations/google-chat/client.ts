/**
 * Mensagem num espaço do Google Chat por WEBHOOK DE ENTRADA — o endereço que
 * quem administra o espaço gera em "Apps e integrações → Webhooks".
 *
 * Sem SDK e sem conta de serviço: o webhook é um POST com `{ text }`. O que
 * importa está nos detalhes:
 *
 * ⚠ **O endereço é a credencial.** Ele leva `key` e `token` na query, e quem o
 * tem escreve no espaço. Por isso é guardado cifrado, só o Proprietário troca,
 * e ele NUNCA entra em log nem em mensagem de erro (`detalhe` não o repete).
 *
 * ⚠ **Só `chat.googleapis.com`.** O endereço vem de um formulário; aceitar
 * qualquer URL faria o servidor postar onde alguém quisesse.
 *
 * ⚠ **Recusa libera; incerto segura** — a doutrina da boas-vindas e da
 * cobrança. 4xx é "nada saiu": quem chama pode tentar de novo. Rede, prazo, 408
 * e 5xx podem ter postado: quem chama não repete às cegas. 429 é o Google
 * dizendo "ainda não": nada saiu, e a próxima rodada tenta.
 */

export const PRAZO_MS = 15_000;

/** Devolve o motivo da recusa, ou `null` quando o endereço serve. */
export function recusaDoWebhook(endereco: string): string | null {
  let url: URL;
  try {
    url = new URL(endereco.trim());
  } catch {
    return "Isso não é um endereço. Cole o endereço inteiro do webhook, que começa com https://chat.googleapis.com/.";
  }
  if (url.protocol !== "https:" || url.hostname !== "chat.googleapis.com") {
    return "O endereço tem de ser do Google Chat (https://chat.googleapis.com/…).";
  }
  if (!/^\/v1\/spaces\/[^/]+\/messages$/.test(url.pathname)) {
    return "Não parece um webhook de espaço do Google Chat (falta /v1/spaces/…/messages).";
  }
  if (!url.searchParams.get("key") || !url.searchParams.get("token")) {
    return "O endereço está cortado: faltam a chave e o token do final (key=…&token=…).";
  }
  return null;
}

export type EnvioAoChat =
  | { ok: true }
  | {
      ok: false;
      /** `recusa`: nada saiu. `tente depois`: nada saiu, limite do Google. `incerto`: pode ter saído. */
      tipo: "recusa" | "tente depois" | "incerto";
      status?: number;
      detalhe: string;
    };

type Buscar = (url: string, init: RequestInit) => Promise<Response>;

async function motivoDoGoogle(res: Response) {
  try {
    const corpo = (await res.json()) as { error?: { message?: string } };
    return corpo.error?.message?.slice(0, 200) ?? "";
  } catch {
    return "";
  }
}

export async function enviarAoGoogleChat(
  endereco: string,
  texto: string,
  buscar: Buscar = fetch,
): Promise<EnvioAoChat> {
  const recusa = recusaDoWebhook(endereco);
  if (recusa) return { ok: false, tipo: "recusa", detalhe: recusa };

  let res: Response;
  try {
    res = await buscar(endereco.trim(), {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=UTF-8" },
      body: JSON.stringify({ text: texto }),
      signal: AbortSignal.timeout(PRAZO_MS),
    });
  } catch (erro) {
    // Sem resposta: pode ter chegado ao Google e postado. Não se repete.
    const nome = (erro as Error)?.name;
    return {
      ok: false,
      tipo: "incerto",
      detalhe:
        nome === "TimeoutError" || nome === "AbortError"
          ? "o Google Chat não respondeu a tempo"
          : "falha de rede ao falar com o Google Chat",
    };
  }

  if (res.ok) return { ok: true };

  const motivo = await motivoDoGoogle(res);
  const detalhe = `o Google Chat respondeu ${res.status}${motivo ? ` — ${motivo}` : ""}`;
  if (res.status === 429) return { ok: false, tipo: "tente depois", status: res.status, detalhe };
  if (res.status === 408 || res.status >= 500) {
    return { ok: false, tipo: "incerto", status: res.status, detalhe };
  }
  return { ok: false, tipo: "recusa", status: res.status, detalhe };
}
