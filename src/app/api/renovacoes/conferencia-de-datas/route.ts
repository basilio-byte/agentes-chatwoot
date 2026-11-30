import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { diaEmSaoPaulo } from "@/lib/tempo";
import { conferenciaParaCsv, nomeDaPlanilha } from "@/server/renovacao/conferencia-csv";
import { lerConferenciaDeDatas } from "@/server/renovacao/conferir-datas";

export const dynamic = "force-dynamic";

/**
 * A planilha da conferência de datas (aba "Conferência de datas" de
 * `/renovacoes`): a foto inteira, inclusive as linhas que batem.
 *
 * Checa a própria sessão: o `proxy.ts` não cobre `/api/*` de propósito — um
 * redirect devolveria HTML onde o navegador espera um arquivo.
 */
export async function GET() {
  const sessao = await auth();
  if (!sessao?.user) {
    return NextResponse.json({ erro: "Não autenticado." }, { status: 401 });
  }

  const foto = await lerConferenciaDeDatas();
  const dia = diaEmSaoPaulo(foto.lidoEm ?? new Date());

  return new NextResponse(conferenciaParaCsv(foto.linhas), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${nomeDaPlanilha(dia)}"`,
      "Cache-Control": "no-store",
    },
  });
}
