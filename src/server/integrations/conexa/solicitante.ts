/**
 * Quem vai usar a sala: a PESSOA vinculada ao cliente que o Conexa exige na
 * reserva.
 *
 * ⚠ A documentação lista `personId` no corpo de `POST /room/booking` sem dizer
 * que é obrigatório, e a ferramenta o tratava como opcional. O Conexa recusa:
 * `400 "Person Id cannot be blank"`. Achado em 21/09/2026 na PRIMEIRA reserva
 * tentada por um agente em produção — o cliente tinha exatamente uma pessoa
 * vinculada, e o agente de salas nem tinha a ferramenta que lista pessoas.
 *
 * Por isso a escolha é do código quando não há o que escolher: uma pessoa
 * ativa só, é ela. Mais de uma, ou uma lista que não veio inteira, não vira
 * palpite — quem usa a sala define o acesso, e a reserva no nome errado é de
 * outra pessoa entrando no prédio.
 */

import { validarCPF } from "@/server/documentos/digitos";
import { documentoNasFalas, type ExigenciaDeIdentidade } from "./identidade";

export type PessoaDoCliente = { id: number; nome?: string; ativa?: boolean };

export type EscolhaDoSolicitante =
  | { tipo: "uma"; id: number }
  | { tipo: "nenhuma" }
  | { tipo: "varias"; opcoes: Array<{ id: number; nome?: string }>; listaCompleta: boolean };

/** Um item de `GET /persons`: o id vem em `personId` ou em `id`. */
export function pessoaDaApi(item: Record<string, unknown>): PessoaDoCliente {
  const id = Number(item.personId ?? item.id);
  const nome = typeof item.name === "string" && item.name.trim() ? item.name.trim() : undefined;
  const ativa =
    typeof item.isActive === "boolean"
      ? item.isActive
      : item.isActive === 0 || item.isActive === "0"
        ? false
        : undefined;
  return { id, ...(nome ? { nome } : {}), ...(ativa === undefined ? {} : { ativa }) };
}

/**
 * Pessoa sem a marca de ativa conta como ativa: a listagem pode não trazer o
 * campo, e recusar por falta dele travaria toda reserva.
 */
export function escolherSolicitante(
  pessoas: PessoaDoCliente[],
  listaCompleta: boolean,
): EscolhaDoSolicitante {
  const ativas = pessoas.filter(
    (p) => Number.isInteger(p.id) && p.id > 0 && p.ativa !== false,
  );
  if (ativas.length === 1 && listaCompleta) return { tipo: "uma", id: ativas[0].id };
  if (ativas.length === 0 && listaCompleta) return { tipo: "nenhuma" };
  return {
    tipo: "varias",
    opcoes: ativas.map((p) => ({ id: p.id, ...(p.nome ? { nome: p.nome } : {}) })),
    listaCompleta,
  };
}

export type PessoaParaCadastrar =
  | { ok: true; corpo: { name: string; cpf: string } }
  | { ok: false; motivo: string };

/**
 * A pessoa que a reserva cadastra quando o cliente não tem NENHUMA.
 *
 * ⚠ Cadastro de EMPRESA nasce sem pessoa no Conexa; o de pessoa física, não
 * (o próprio cliente vira a pessoa). Medido em 30/11/2026: das reservas de
 * clientes cadastrados por agentes em 90 dias, as duas de empresa (conversas
 * 14955 e 15266) falharam com "nenhuma pessoa ativa", e nenhuma de pessoa
 * física. O agente tinha a agenda livre e passava a conversa à equipe só para
 * alguém cadastrar a pessoa (chamado do Diego, 27/11/2026).
 *
 * Só nesse caso, e com o que o cliente escreveu:
 * - **Nome completo** (duas palavras ou mais): é quem entra no prédio.
 * - **CPF com dígito verificador certo**, e — quando há cliente na conversa —
 *   **escrito por ele nesta conversa**. O CPF de uma pessoa vinculada passa a
 *   provar a identidade do cliente (`identidade.ts`): um número que o modelo
 *   leu noutro lugar, ou inventou, não pode virar essa prova.
 */
export function pessoaParaCadastrar(args: {
  nome: string | undefined;
  cpf: string | undefined;
  exigencia: ExigenciaDeIdentidade;
}): PessoaParaCadastrar {
  const nome = (args.nome ?? "").trim().replace(/\s+/g, " ");
  if (nome.split(" ").filter((p) => p.length >= 2).length < 2) {
    return { ok: false, motivo: "informe o nome completo de quem vai usar a sala (nome e sobrenome)" };
  }

  const cpf = validarCPF(args.cpf ?? "");
  if (!cpf.valido) {
    return {
      ok: false,
      motivo: `o CPF de quem vai usar a sala não é válido (${cpf.motivo ?? "número inválido"}); confira com o cliente`,
    };
  }

  if (args.exigencia.tipo === "semCliente") {
    return { ok: false, motivo: "esta execução não está conversando com o cliente" };
  }
  if (
    args.exigencia.tipo === "provar" &&
    !documentoNasFalas(cpf.numero, args.exigencia.falasDoCliente)
  ) {
    return {
      ok: false,
      motivo: "o cliente não escreveu esse CPF nesta conversa; peça a ele o CPF de quem vai usar a sala",
    };
  }

  return { ok: true, corpo: { name: nome, cpf: cpf.numero } };
}
