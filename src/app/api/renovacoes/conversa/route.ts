import { UserRole } from "@/generated/prisma/enums";
import { NextResponse, type NextRequest } from "next/server";
import { auth } from "@/auth";
import { alcancaPapel } from "@/lib/papeis";
import { abrirConversaDoClienteDoSistema } from "@/server/renovacao/conversa-do-cliente-sistema";

export const dynamic = "force-dynamic";

/**
 * O botão "Conversa" da lista "Reajustados aguardando pagamento" (aba Comissão
 * de `/renovacoes`): acha ou abre a conversa do cliente no Chatwoot e manda a
 * pessoa para lá (303).
 *
 * ⚠ **POST, e não link com GET, porque pode CRIAR contato e conversa.** Um GET
 * é buscado por pré-carregamento, por extensão de navegador e por quem cola o
 * endereço num chat; um clique de formulário, não. O cookie de sessão é
 * `SameSite=Lax`, que o navegador não manda num POST vindo de outro site.
 *
 * Checa a própria sessão (o `proxy.ts` não cobre `/api/*` de propósito) e exige
 * Administrador, como a aba. Abre em outra guia: a resposta de erro é uma página
 * curta com o motivo, e não JSON.
 */
export async function POST(req: NextRequest) {
  const sessao = await auth();
  if (!sessao?.user) return pagina("Entre no painel de novo: a sessão expirou.", 401);
  if (!alcancaPapel(sessao.user.role, UserRole.ADMIN)) {
    return pagina("Só Administrador abre a conversa por aqui.", 403);
  }

  let clienteId = NaN;
  try {
    const corpo = await req.formData();
    clienteId = Number(corpo.get("cliente"));
  } catch {
    // corpo ilegível: cai na recusa abaixo
  }
  if (!Number.isInteger(clienteId) || clienteId <= 0) return pagina("Cliente inválido.", 400);

  const resultado = await abrirConversaDoClienteDoSistema(clienteId);
  if (!resultado.ok) return pagina(`Não abri a conversa: ${resultado.motivo}.`, 422);

  return NextResponse.redirect(resultado.url, 303);
}

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };

function pagina(mensagem: string, status: number) {
  const texto = mensagem.replace(/[&<>"]/g, (c) => ESCAPES[c]);
  return new NextResponse(
    `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>Conversa do cliente</title>` +
      `<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem">` +
      `<p>${texto}</p><p style="color:#666;font-size:.9rem">Pode fechar esta guia e voltar ao painel.</p></body></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
  );
}
