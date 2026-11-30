/**
 * Feriados que pagam o extra como domingo (resposta do Pedro em 30/11/2026:
 * "todo feriado").
 *
 * Os NACIONAIS são do código: os de data fixa e a Sexta-feira Santa, que anda
 * com a Páscoa. Os de Natal e do RN, e qualquer outro, ficam na tela
 * (`feriadosLocais`), porque quem sabe quais a Seahub paga é o financeiro, e
 * uma data que falta aqui não paga errado: o pedido vai para "conferir" com o
 * valor fora da tabela, e uma pessoa olha.
 *
 * Na tela vale:
 * - `dd/mm` — todo ano;
 * - `dd/mm/aaaa` — só naquele ano (ponto facultativo decretado, por exemplo);
 * - `carnaval` (a terça) e `corpus christi` — andam com a Páscoa.
 */

const NACIONAIS_FIXOS: Array<[mes: number, dia: number, nome: string]> = [
  [1, 1, "Confraternização Universal"],
  [4, 21, "Tiradentes"],
  [5, 1, "Dia do Trabalho"],
  [9, 7, "Independência"],
  [10, 12, "Nossa Senhora Aparecida"],
  [11, 2, "Finados"],
  [11, 15, "Proclamação da República"],
  [11, 20, "Consciência Negra"],
  [12, 25, "Natal"],
];

/** Domingo de Páscoa (algoritmo de Meeus/Jones/Butcher, calendário gregoriano). */
export function pascoa(ano: number): string {
  const a = ano % 19;
  const b = Math.floor(ano / 100);
  const c = ano % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31);
  const dia = ((h + l - 7 * m + 114) % 31) + 1;
  return iso(ano, mes, dia);
}

function iso(ano: number, mes: number, dia: number) {
  return `${ano}-${String(mes).padStart(2, "0")}-${String(dia).padStart(2, "0")}`;
}

function somar(diaIso: string, dias: number) {
  const [a, m, d] = diaIso.split("-").map(Number);
  return new Date(Date.UTC(a, m - 1, d + dias)).toISOString().slice(0, 10);
}

/**
 * O nome do feriado em `dia` (`AAAA-MM-DD`), ou `null`. `locais` são as linhas
 * da tela, já validadas por `linhaDeFeriadoValida`.
 */
export function feriadoEm(dia: string, locais: string[] = []): string | null {
  const [ano, mes, d] = dia.split("-").map(Number);
  const fixo = NACIONAIS_FIXOS.find(([m, dd]) => m === mes && dd === d);
  if (fixo) return fixo[2];

  const domingoDePascoa = pascoa(ano);
  if (dia === somar(domingoDePascoa, -2)) return "Sexta-feira Santa";

  for (const bruto of locais) {
    const linha = bruto.trim().toLowerCase();
    if (linha === "carnaval" && dia === somar(domingoDePascoa, -47)) return "Carnaval";
    if (linha === "corpus christi" && dia === somar(domingoDePascoa, 60)) return "Corpus Christi";
    const casada = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?(?:\s|$)/.exec(linha);
    if (!casada) continue;
    const [, dd, mm, aaaa] = casada;
    if (Number(dd) !== d || Number(mm) !== mes) continue;
    if (aaaa && Number(aaaa) !== ano) continue;
    return bruto.trim();
  }
  return null;
}

/** Uma linha da lista de feriados da tela é legível? */
export function linhaDeFeriadoValida(bruto: string): boolean {
  const linha = bruto.trim().toLowerCase();
  if (linha === "carnaval" || linha === "corpus christi") return true;
  const casada = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?(?:\s.*)?$/.exec(linha);
  if (!casada) return false;
  const [, dd, mm] = casada;
  return Number(dd) >= 1 && Number(dd) <= 31 && Number(mm) >= 1 && Number(mm) <= 12;
}
