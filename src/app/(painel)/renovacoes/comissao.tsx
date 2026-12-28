import Link from "next/link";
import { Download, HandCoins, MessageSquare } from "lucide-react";

import { Filtros, type Campo } from "@/components/filtros";
import { Recolhivel } from "@/components/recolhivel";
import { Aviso, Badge, Card, EmptyState, Stat, Tabela } from "@/components/ui";
import { formatarData } from "@/lib/utils";
import {
  LEVAS_ANTES,
  LEVAS_DEPOIS,
  TETO_PADRAO_CENTAVOS,
  type ContratoPendente,
} from "@/server/renovacao/comissao";
import type { ComissaoDaTela } from "@/server/renovacao/comissao-consulta";
import { ROTULO_DA_PERIODICIDADE } from "@/server/renovacao/comissao-csv";

/**
 * A aba "Comissão" de `/renovacoes`: quanto o financeiro ganha pelas renovações
 * pagas no mês. Regras do Laércio (02/12/2026) em `comissao.ts`.
 *
 * Só Administrador vê: é quanto cada pessoa recebe.
 */

const MESES = [
  "janeiro",
  "fevereiro",
  "março",
  "abril",
  "maio",
  "junho",
  "julho",
  "agosto",
  "setembro",
  "outubro",
  "novembro",
  "dezembro",
];

export function rotuloDoMes(mes: string) {
  const [ano, m] = mes.split("-");
  return `${MESES[Number(m) - 1]} de ${ano}`;
}

function dia(iso: string | null) {
  if (!iso) return "—";
  const [a, m, d] = iso.split("-");
  return `${d}/${m}/${a}`;
}

function reais(centavos: number | null | undefined) {
  if (centavos == null) return "—";
  return (centavos / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function plural(n: number, palavra: string) {
  return `${n} ${palavra}${n === 1 ? "" : "s"}`;
}

/**
 * O botão que abre a conversa do cliente no Chatwoot (pedido do Laércio,
 * 17/12/2026). É um formulário POST em outra guia, e não um link: abrir a
 * conversa pode criar contato e conversa, e GET não deve fazer isso.
 */
function BotaoDaConversa({ clienteId }: { clienteId: number }) {
  return (
    <form method="post" action="/api/renovacoes/conversa" target="_blank" rel="noopener">
      <input type="hidden" name="cliente" value={clienteId} />
      <button
        type="submit"
        title="Abre a conversa deste cliente no Chatwoot (cria se não houver). Não envia nada."
        className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 text-xs font-medium transition hover:border-accent/40 hover:bg-accent-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        <MessageSquare size={12} aria-hidden />
        Conversa
      </button>
    </form>
  );
}

function TabelaDePendentes({
  linhas,
  nomes,
  comConversa = false,
}: {
  linhas: ContratoPendente[];
  nomes: Record<number, string>;
  /** Uma coluna com o botão da conversa do cliente no Chatwoot. */
  comConversa?: boolean;
}) {
  return (
    <Tabela
      cabecalho={
        <>
          <th>Cliente / contrato</th>
          <th>Fidelidade</th>
          <th className="text-right">Valor renovado</th>
          <th>Reajuste</th>
          <th>Por quê</th>
          {comConversa && <th>Conversa</th>}
        </>
      }
    >
      {linhas.map((p) => (
        <tr key={p.contratoId} className="align-top">
          <td>
            <div className="font-medium">{nomes[p.contratoId] ?? `Cliente ${p.clienteId}`}</div>
            <div className="text-xs text-muted">
              Contrato {p.contratoId}
              {p.plano ? ` · ${p.plano}` : ""}
            </div>
          </td>
          <td className="whitespace-nowrap tabular-nums">{dia(p.fidelidade)}</td>
          <td className="text-right whitespace-nowrap tabular-nums">{reais(p.atualCentavos)}</td>
          <td className="whitespace-nowrap tabular-nums">{dia(p.reajusteEm)}</td>
          <td className="text-xs text-muted">{p.motivo}</td>
          {comConversa && (
            <td className="whitespace-nowrap">
              <BotaoDaConversa clienteId={p.clienteId} />
            </td>
          )}
        </tr>
      ))}
    </Tabela>
  );
}

export function ComissaoDaRenovacao({
  apuracao,
  meses,
  valores,
}: {
  apuracao: ComissaoDaTela;
  meses: string[];
  /** Os outros parâmetros da URL, para trocar o mês sem perder a leva nem a aba. */
  valores: Record<string, string | undefined>;
}) {
  const { mes, linhas, nomes } = apuracao;
  const primeira = apuracao.levas[0];
  const ultima = apuracao.levas[apuracao.levas.length - 1];
  const comTeto = linhas.filter((l) => l.tetoAplicado).length;
  const deduzidos = linhas.filter((l) => l.origemDoAnterior === "deduzido").length;
  const trocas = linhas.filter((l) => l.origemDoAnterior === "troca").length;
  const semVenda = linhas.filter((l) => l.pagoSemVenda).length;

  const campos: Campo[] = [
    {
      tipo: "select",
      chave: "comissao",
      rotulo: "Mês do pagamento",
      opcoes: meses.map((m) => ({ valor: m, rotulo: rotuloDoMes(m) })),
    },
  ];

  return (
    <div className="space-y-4">
      <Filtros
        campos={campos}
        valores={{ ...valores, aba: "comissao", comissao: mes }}
        acoes={
          <Link
            href={`/api/renovacoes/comissao?mes=${mes}`}
            prefetch={false}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-xs font-medium transition hover:border-accent/40 hover:bg-accent-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <Download size={13} aria-hidden />
            Baixar planilha
          </Link>
        }
      />

      <p className="max-w-3xl text-sm text-muted">
        Renovações com reajuste <strong>pagas em {rotuloDoMes(mes)}</strong>, das levas de{" "}
        {rotuloDoMes(primeira)} a {rotuloDoMes(ultima)} ({LEVAS_ANTES} meses antes e{" "}
        {LEVAS_DEPOIS} depois, para pegar a atrasada e a adiantada). A comissão é a diferença{" "}
        <strong>por mês</strong> entre o valor renovado e o da fatura anterior ao reajuste (no
        anual, dividida por 12), até {reais(TETO_PADRAO_CENTAVOS)} por contrato. Pago é a primeira
        cobrança depois do lote com a venda deste contrato no valor novo — a mesma régua do
        fechamento no pagamento — ou, sem venda ligada, no valor exato do contrato renovado; a
        fatura antiga paga depois do lote não conta. A renovação paga antes do mês da leva entra
        no mês do pagamento, e a troca de contrato na renovação conta como renovação.
        {apuracao.lidoEm && (
          <>
            {" "}
            Contratos lidos em <strong>{formatarData(apuracao.lidoEm)}</strong>.
          </>
        )}
      </p>

      <Aviso tone="warning">
        Novembro de 2026 foi fechado à mão: o retrato dos valores só existe desde 10/11, e o
        número desta tela não é o oficial daquele mês. O teto de R$ 1.000 vale para o plano com
        &quot;(ONE Empreendimentos)&quot; no nome; qualquer outro plano, inclusive as salas
        privativas que passaram para a unidade da One, tem teto de {reais(TETO_PADRAO_CENTAVOS)}. A
        One só é lida desde 15/12/2026: entram os reajustes lançados no Conexa da Seahub depois da
        migração de 25/11, e não os feitos antes, no Conexa da One.
        {!apuracao.ativosLidosEm && (
          <>
            {" "}
            A foto dos contratos ativos ainda não existe: a troca de contrato não foi procurada.
          </>
        )}
      </Aviso>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          rotulo={`Comissão de ${rotuloDoMes(mes)}`}
          valor={reais(apuracao.totalCentavos)}
          detalhe={`${plural(linhas.length, "contrato")} pago${linhas.length === 1 ? "" : "s"} no mês`}
          destaque
        />
        {apuracao.divisao.map((p) => (
          <Stat key={p.nome} rotulo={p.nome} valor={reais(p.centavos)} detalhe="50% do total" />
        ))}
        <Stat
          rotulo="Fora da conta"
          valor={apuracao.conferir.length + apuracao.aguardando.length}
          detalhe={`${apuracao.conferir.length} a conferir · ${apuracao.aguardando.length} aguardando pagamento · ${apuracao.pagosEmOutroMes} pagos em outro mês`}
        />
      </div>

      {linhas.length ? (
        <Tabela
          cabecalho={
            <>
              <th>Cliente / contrato</th>
              <th>Leva</th>
              <th className="text-right">Valor anterior</th>
              <th className="text-right">Valor renovado</th>
              <th className="text-right">Dif./mês</th>
              <th className="text-right">Comissão</th>
              <th>Pago em</th>
            </>
          }
        >
          {linhas.map((l) => (
            <tr key={l.contratoId} className="align-top">
              <td>
                <div className="font-medium">{nomes[l.contratoId] ?? `Cliente ${l.clienteId}`}</div>
                <div className="text-xs text-muted">
                  Contrato {l.contratoId}
                  {l.plano ? ` · ${l.plano}` : ""}
                  {l.periodicidade
                    ? ` · ${ROTULO_DA_PERIODICIDADE[l.periodicidade.toLowerCase()] ?? l.periodicidade}`
                    : ""}
                </div>
                {l.contratoAnteriorId !== null && (
                  <div className="text-xs text-muted">
                    <Badge tone="neutral">troca</Badge> do contrato {l.contratoAnteriorId}
                    {l.planoAnterior ? ` · ${l.planoAnterior}` : ""}
                  </div>
                )}
              </td>
              <td className="whitespace-nowrap">{rotuloDoMes(l.leva)}</td>
              <td className="text-right whitespace-nowrap tabular-nums">
                {reais(l.anteriorCentavos)}
                {l.origemDoAnterior === "deduzido" && (
                  <div className="text-[11px] text-muted">calculado do %</div>
                )}
                {l.origemDoAnterior === "fatura" && l.cobrancaAnteriorId !== null && (
                  <div className="text-[11px] text-muted">fatura {l.cobrancaAnteriorId}</div>
                )}
              </td>
              <td className="text-right whitespace-nowrap tabular-nums">{reais(l.atualCentavos)}</td>
              <td className="text-right whitespace-nowrap tabular-nums">{reais(l.diferencaCentavos)}</td>
              <td className="text-right whitespace-nowrap tabular-nums font-medium">
                {reais(l.comissaoCentavos)}
                {l.tetoAplicado && (
                  <div>
                    <Badge tone="warning">teto</Badge>
                  </div>
                )}
              </td>
              <td className="whitespace-nowrap tabular-nums">
                {dia(l.pagaEm)}
                <div className="text-xs text-muted">cobrança {l.cobrancaId}</div>
                {l.pagoPorNegociacao ? (
                  <div className="text-[11px] text-muted">dentro de uma negociação</div>
                ) : (
                  l.pagoSemVenda && <div className="text-[11px] text-muted">sem venda, pelo valor</div>
                )}
              </td>
            </tr>
          ))}
        </Tabela>
      ) : (
        <Card>
          <EmptyState
            icone={<HandCoins className="size-5" />}
            titulo={`Nenhuma renovação paga em ${rotuloDoMes(mes)}`}
            descricao="Ainda não há cobrança paga do ciclo novo nas levas deste mês."
          />
        </Card>
      )}

      {(comTeto > 0 || deduzidos > 0 || trocas > 0 || semVenda > 0) && (
        <p className="text-xs text-muted">
          {comTeto > 0 && <>{plural(comTeto, "contrato")} bateu no teto. </>}
          {semVenda > 0 && (
            <>
              {plural(semVenda, "contrato")} pago por cobrança sem venda ligada, reconhecida pelo
              valor exato do contrato renovado.{" "}
            </>
          )}
          {trocas > 0 && (
            <>
              {plural(trocas, "troca")} de contrato na renovação: o valor anterior é o do contrato
              que acabou, antes do lote, e a diferença por mês é entre os dois.{" "}
            </>
          )}
          {deduzidos > 0 && (
            <>
              Em {plural(deduzidos, "contrato")} o valor anterior foi calculado do percentual de
              reajuste: a fatura anterior não está guardada e o lote veio antes de o sistema
              guardar o valor.
            </>
          )}
        </p>
      )}

      <div className="space-y-3">
        {apuracao.conferir.length > 0 && (
          <Recolhivel
            titulo="A conferir"
            estado={<Badge tone="warning">{apuracao.conferir.length}</Badge>}
            resumo="pagamento no mês que a regra não conseguiu provar como a renovação"
            padraoAberto
          >
            <p className="text-xs text-muted">
              O que a regra não decide sozinha: o cliente pagou no mês, mas a cobrança não prova a
              renovação deste contrato (venda sem contrato ligado), falta o valor de antes, ou é
              uma troca de contrato ambígua ou que o sistema não prova ter sido na renovação. Não
              entram no total: uma pessoa decide.
            </p>
            <TabelaDePendentes linhas={apuracao.conferir} nomes={nomes} />
          </Recolhivel>
        )}
        {apuracao.aguardando.length > 0 && (
          <Recolhivel
            titulo="Reajustados aguardando pagamento"
            estado={<Badge tone="neutral">{apuracao.aguardando.length}</Badge>}
            resumo="o lote veio, o ciclo novo ainda não foi pago"
          >
            <p className="text-xs text-muted">
              Contratos das levas da janela já reajustados e sem cobrança paga do ciclo novo até
              agora (a fatura antiga paga depois do lote não conta). Não descontam nada: só entram
              no mês em que forem pagos. O motivo diz quando o contrato já não está ativo. O botão{" "}
              <strong>Conversa</strong> abre a conversa do cliente no Chatwoot (pelo celular do
              cadastro no Conexa, na caixa 31, e cria se não houver), pronta para você escrever:
              não envia nada nem muda quem está com ela.
            </p>
            <TabelaDePendentes linhas={apuracao.aguardando} nomes={nomes} comConversa />
          </Recolhivel>
        )}
      </div>
    </div>
  );
}
