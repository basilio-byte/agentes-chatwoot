import Link from "next/link";
import { AlertTriangle, CalendarCheck, Download, ExternalLink } from "lucide-react";

import { Recolhivel } from "@/components/recolhivel";
import { Aviso, Badge, Card, EmptyState, Stat, Tabela } from "@/components/ui";
import { formatarData } from "@/lib/utils";
import {
  ROTULO_DA_SITUACAO,
  type LinhaDaConferencia,
  type SituacaoDaConferencia,
} from "@/server/renovacao/conferencia";
import type { FotoDaConferencia } from "@/server/renovacao/conferir-datas";

/**
 * A aba "Conferência de datas" de `/renovacoes`: a `DATA DE REAJUSTE` do ClickUp
 * contra a fidelidade do Conexa, na base inteira. Pedido da Duda em 30/11/2026.
 *
 * Uma linha por grupo, que abre — o padrão de `<Recolhivel>`: são centenas de
 * linhas, e quem abre a aba quer primeiro saber QUANTAS estão erradas, e de que
 * jeito.
 */

function dia(iso: string | null) {
  if (!iso) return "—";
  const [a, m, d] = iso.split("-");
  return `${d}/${m}/${a}`;
}

function dias(n: number | null) {
  if (n == null) return "—";
  if (n === 0) return "igual";
  const abs = Math.abs(n);
  return `${abs} dia${abs > 1 ? "s" : ""} ${n < 0 ? "antes" : "depois"}`;
}

function plural(n: number, palavra: string) {
  return `${n} ${palavra}${n === 1 ? "" : "s"}`;
}

function TabelaDaConferencia({ linhas }: { linhas: LinhaDaConferencia[] }) {
  return (
    <Tabela
      cabecalho={
        <>
          <th>Cliente / tarefa</th>
          <th>Status no ClickUp</th>
          <th>Data de reajuste (ClickUp)</th>
          <th>Fidelidade (Conexa)</th>
          <th>Diferença</th>
          <th>Observação</th>
        </>
      }
    >
      {linhas.map((l, i) => (
        <tr key={`${l.contratoId ?? "t"}-${l.tarefaId ?? "c"}-${i}`} className="align-top">
          <td>
            {l.tarefaUrl ? (
              <a
                className="inline-flex items-center gap-1 font-medium hover:underline"
                href={l.tarefaUrl}
                target="_blank"
                rel="noreferrer"
              >
                {l.tarefaNome ?? l.tarefaId}
                <ExternalLink className="size-3 text-muted" />
              </a>
            ) : (
              <span className="font-medium">
                {l.tarefaNome ?? (l.clienteId ? `Cliente ${l.clienteId}` : "—")}
              </span>
            )}
            {l.contratoId ? (
              <div className="text-xs text-muted">
                Contrato {l.contratoId}
                {l.plano ? ` · ${l.plano}` : ""}
              </div>
            ) : null}
          </td>
          <td className="whitespace-nowrap">
            {l.tarefaStatus ? <Badge tone="neutral">{l.tarefaStatus}</Badge> : <span className="text-muted">—</span>}
          </td>
          <td className="whitespace-nowrap tabular-nums">{dia(l.dataDeReajuste)}</td>
          <td className="whitespace-nowrap tabular-nums">{dia(l.fidelidade)}</td>
          <td className="whitespace-nowrap tabular-nums">{dias(l.diferencaDias)}</td>
          <td className="text-xs text-muted">{l.motivo ?? ""}</td>
        </tr>
      ))}
    </Tabela>
  );
}

type Grupo = {
  id: string;
  titulo: string;
  resumo: string;
  linhas: LinhaDaConferencia[];
  tom: "danger" | "warning" | "neutral";
  aberto?: boolean;
};

export function ConferenciaDeDatas({ foto }: { foto: FotoDaConferencia }) {
  const de = (s: SituacaoDaConferencia) => foto.linhas.filter((l) => l.situacao === s);
  const diferentes = de("diferente");
  const umDia = diferentes.filter((l) => Math.abs(l.diferencaDias ?? 0) === 1);
  const maisDeUm = diferentes.filter((l) => Math.abs(l.diferencaDias ?? 0) > 1);

  const grupos: Grupo[] = [
    {
      id: "mais-de-um-dia",
      titulo: "Datas diferentes em mais de 1 dia",
      resumo: "a data de reajuste da tarefa não é a fidelidade do contrato",
      linhas: maisDeUm,
      tom: "danger",
      aberto: true,
    },
    {
      id: "um-dia",
      titulo: "Datas diferentes em 1 dia",
      resumo: "na maioria, herança do fluxo antigo do n8n, que gravava um dia a menos",
      linhas: umDia,
      tom: "warning",
    },
    {
      id: "nao-casou",
      titulo: ROTULO_DA_SITUACAO.nao_casou,
      resumo: "o cliente tem tarefa, mas nenhuma tem o valor nem a data do contrato",
      linhas: de("nao_casou"),
      tom: "warning",
    },
    {
      id: "sem-data",
      titulo: ROTULO_DA_SITUACAO.tarefa_sem_data,
      resumo: "o campo DATA DE REAJUSTE está vazio — o aviso de 30 dias não dispara",
      linhas: de("tarefa_sem_data"),
      tom: "warning",
    },
    {
      id: "sem-fidelidade",
      titulo: ROTULO_DA_SITUACAO.sem_fidelidade,
      resumo: "o contrato no Conexa não tem data de fidelidade",
      linhas: de("sem_fidelidade"),
      tom: "warning",
    },
    {
      id: "sem-tarefa",
      titulo: ROTULO_DA_SITUACAO.sem_tarefa,
      resumo: "contrato ativo no Conexa sem tarefa de cliente ativo no ClickUp",
      linhas: de("sem_tarefa"),
      tom: "neutral",
    },
    {
      id: "sem-contrato",
      titulo: ROTULO_DA_SITUACAO.tarefa_sem_contrato,
      resumo: "tarefa de cliente ativo sem contrato ativo no Conexa (inclui cortesias)",
      linhas: de("tarefa_sem_contrato"),
      tom: "neutral",
    },
  ];

  const rodadaVelha =
    foto.ultimaRodada && foto.ultimaRodada.resultado !== "conferido" ? foto.ultimaRodada : null;
  const motivoDaRodada = (() => {
    try {
      return rodadaVelha?.detalhe ? (JSON.parse(rodadaVelha.detalhe) as { motivo?: string }).motivo : null;
    } catch {
      return null;
    }
  })();

  if (!foto.lidoEm) {
    return (
      <Card>
        <EmptyState
          icone={<CalendarCheck className="size-5" />}
          titulo="A conferência ainda não rodou"
          descricao={
            motivoDaRodada
              ? `A última tentativa não terminou: ${motivoDaRodada}.`
              : "Ela roda uma vez por dia, junto com a leitura dos contratos do Conexa."
          }
        />
      </Card>
    );
  }

  const comparados = foto.porSituacao.bate + diferentes.length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-2xl text-sm text-muted">
          A <strong>data de reajuste</strong> de cada tarefa da Base de clientes contra a{" "}
          <strong>fidelidade</strong> do contrato dela no Conexa, na <strong>base inteira</strong>{" "}
          de clientes ativos — não depende da leva escolhida acima. A tarefa é ligada ao
          contrato pelo número do cliente e, dentro dele, pelo valor e pela data. Atualizada uma
          vez por dia; esta é de <strong>{formatarData(foto.lidoEm)}</strong>.
        </p>
        <Link
          href="/api/renovacoes/conferencia-de-datas"
          prefetch={false}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-xs font-medium transition hover:border-accent/40 hover:bg-accent-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <Download size={13} aria-hidden />
          Baixar planilha
        </Link>
      </div>

      {rodadaVelha ? (
        <Aviso tone="warning">
          <span className="inline-flex items-start gap-2">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            A conferência de {rodadaVelha.em ? formatarData(rodadaVelha.em) : "hoje"} não trocou a
            foto{motivoDaRodada ? `: ${motivoDaRodada}` : ""}. O que aparece aqui é a anterior.
          </span>
        </Aviso>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          rotulo="Datas batem"
          valor={foto.porSituacao.bate}
          detalhe={`de ${plural(comparados, "contrato")} com as duas datas`}
          destaque
        />
        <Stat
          rotulo="Datas diferentes"
          valor={diferentes.length}
          detalhe={`${maisDeUm.length} em mais de 1 dia · ${umDia.length} em 1 dia`}
        />
        <Stat
          rotulo="Sem como comparar"
          valor={
            foto.porSituacao.nao_casou + foto.porSituacao.tarefa_sem_data + foto.porSituacao.sem_fidelidade
          }
          detalhe="não deu para ligar, tarefa sem data ou contrato sem fidelidade"
        />
        <Stat
          rotulo="Sem par do outro lado"
          valor={foto.porSituacao.sem_tarefa + foto.porSituacao.tarefa_sem_contrato}
          detalhe={`${plural(foto.porSituacao.sem_tarefa, "contrato")} sem tarefa · ${plural(foto.porSituacao.tarefa_sem_contrato, "tarefa")} sem contrato`}
        />
      </div>

      <div className="space-y-3">
        {grupos
          .filter((g) => g.linhas.length)
          .map((g) => (
            <Recolhivel
              key={g.id}
              titulo={g.titulo}
              estado={<Badge tone={g.tom}>{g.linhas.length}</Badge>}
              resumo={g.resumo}
              padraoAberto={g.aberto}
            >
              <p className="text-xs text-muted">{g.resumo}.</p>
              <TabelaDaConferencia linhas={g.linhas} />
            </Recolhivel>
          ))}
      </div>
    </div>
  );
}
