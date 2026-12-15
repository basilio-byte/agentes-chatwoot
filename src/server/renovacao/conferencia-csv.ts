import { ROTULO_DA_SITUACAO, type LinhaDaConferencia } from "./conferencia";
import { NOME_DA_UNIDADE } from "./regras";

/**
 * A planilha da conferência de datas — o "relatório das duas bases" que a Duda
 * pediu, já cruzado.
 *
 * Mesmas escolhas do CSV de `/consumo`: `;` de separador e vírgula no decimal,
 * porque o destino é o Excel em português; CRLF e BOM, senão o acento abre
 * quebrado. Data em `AAAA-MM-DD`, que o Excel reconhece como data.
 */

const COLUNAS = [
  "Situação",
  "Cliente (Conexa)",
  "Tarefa no ClickUp",
  "Status no ClickUp",
  "Data de reajuste (ClickUp)",
  "Fidelidade (Conexa)",
  "Diferença (dias)",
  "Contrato (Conexa)",
  "Plano",
  "Valor do contrato",
  "Link da tarefa",
  "Observação",
  // No fim, e não ao lado do plano: quem já usa a planilha não perde a posição das colunas.
  "Unidade",
];

function celula(valor: string) {
  return /[;"\n\r]/.test(valor) ? `"${valor.replace(/"/g, '""')}"` : valor;
}

export function conferenciaParaCsv(linhas: LinhaDaConferencia[]): string {
  const corpo = linhas.map((l) =>
    [
      ROTULO_DA_SITUACAO[l.situacao] ?? l.situacao,
      l.clienteId?.toString() ?? "",
      l.tarefaNome ?? "",
      l.tarefaStatus ?? "",
      l.dataDeReajuste ?? "",
      l.fidelidade ?? "",
      l.diferencaDias?.toString() ?? "",
      l.contratoId?.toString() ?? "",
      l.plano ?? "",
      l.valor == null ? "" : l.valor.toFixed(2).replace(".", ","),
      l.tarefaUrl ?? "",
      (l.motivo ?? "").replace(/\s+/g, " ").trim(),
      l.unidade == null ? "" : (NOME_DA_UNIDADE[l.unidade] ?? `unidade ${l.unidade}`),
    ]
      .map(celula)
      .join(";"),
  );
  return `﻿${[COLUNAS.join(";"), ...corpo].join("\r\n")}\r\n`;
}

/** `conferencia-de-datas-2026-11-30.csv`. */
export function nomeDaPlanilha(dia: string) {
  return `conferencia-de-datas-${dia}.csv`;
}
