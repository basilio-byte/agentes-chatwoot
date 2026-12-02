import { UserRole } from "@/generated/prisma/enums";
import { NextResponse, type NextRequest } from "next/server";
import { auth } from "@/auth";
import { alcancaPapel } from "@/lib/papeis";
import { diaEmSaoPaulo } from "@/lib/tempo";
import { mesesDaComissao } from "@/server/renovacao/comissao";
import { lerComissao } from "@/server/renovacao/comissao-consulta";
import { comissaoParaCsv, nomeDaPlanilhaDaComissao } from "@/server/renovacao/comissao-csv";

export const dynamic = "force-dynamic";

/**
 * A planilha da comissão de renovação do mês (aba "Comissão" de `/renovacoes`).
 *
 * Checa a própria sessão: o `proxy.ts` não cobre `/api/*` de propósito. E exige
 * Administrador, como a aba: é quanto cada pessoa recebe.
 */
export async function GET(req: NextRequest) {
  const sessao = await auth();
  if (!sessao?.user) {
    return NextResponse.json({ erro: "Não autenticado." }, { status: 401 });
  }
  if (!alcancaPapel(sessao.user.role, UserRole.ADMIN)) {
    return NextResponse.json({ erro: "Sem permissão." }, { status: 403 });
  }

  const meses = mesesDaComissao(diaEmSaoPaulo(new Date()));
  const pedido = req.nextUrl.searchParams.get("mes");
  const mes = pedido && meses.includes(pedido) ? pedido : meses[0];

  const apuracao = await lerComissao(mes);
  return new NextResponse(comissaoParaCsv(apuracao, apuracao.nomes), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${nomeDaPlanilhaDaComissao(mes)}"`,
      "Cache-Control": "no-store",
    },
  });
}
