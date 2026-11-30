import { describe, expect, it } from "vitest";

import {
  chaveDoAvisoNoChat,
  dentroDaJanela,
  etapaDoStatus,
  JANELA_MS,
  linhaDoItem,
  montarAvisoNoChat,
  TETO_DA_MENSAGEM,
  type ItemDoAviso,
} from "./chat";

function item(n: number, extra: Partial<ItemDoAviso> = {}): ItemDoAviso {
  return {
    nome: `(${5000 + n}) CLIENTE NÚMERO ${n} LTDA`,
    url: `https://app.clickup.com/t/tarefa${n}`,
    dataDeReajuste: "2026-12-04",
    valor: 99.9,
    produto: "Endereço Fiscal Litoral",
    outraEmpresa: false,
    ...extra,
  };
}

describe("etapaDoStatus", () => {
  it("só os dois status do aviso, sem caixa nem espaço", () => {
    expect(etapaDoStatus("renovação")).toBe("renovacao");
    expect(etapaDoStatus(" Notificação Renovação ")).toBe("notificacao");
    expect(etapaDoStatus("pg pendente - renovação")).toBeNull();
    expect(etapaDoStatus(null)).toBeNull();
  });
});

describe("dentroDaJanela", () => {
  const agora = Date.UTC(2026, 10, 30, 13);
  it("vale a entrada dos últimos 4 dias, e só ela", () => {
    expect(dentroDaJanela(agora - 60_000, agora)).toBe(true);
    expect(dentroDaJanela(agora - JANELA_MS, agora)).toBe(true);
    expect(dentroDaJanela(agora - JANELA_MS - 1, agora)).toBe(false);
    expect(dentroDaJanela(null, agora)).toBe(false);
    expect(dentroDaJanela(agora + 60_000, agora)).toBe(false);
  });
});

describe("chaveDoAvisoNoChat", () => {
  it("⚠ sombra e ligado não se bloqueiam, e nenhum usa o prefixo do resumo do dia", () => {
    const sombra = chaveDoAvisoNoChat("sombra", "renovacao", "abc", 123);
    const ligado = chaveDoAvisoNoChat("ligado", "renovacao", "abc", 123);
    expect(sombra).not.toBe(ligado);
    expect(sombra.startsWith("avisos-chat:")).toBe(false);
    expect(ligado.startsWith("avisos-chat:")).toBe(false);
  });

  it("a mesma tarefa em outra etapa, ou numa nova entrada, é outro aviso", () => {
    const a = chaveDoAvisoNoChat("ligado", "renovacao", "abc", 123);
    expect(chaveDoAvisoNoChat("ligado", "notificacao", "abc", 123)).not.toBe(a);
    expect(chaveDoAvisoNoChat("ligado", "renovacao", "abc", 456)).not.toBe(a);
  });
});

describe("linhaDoItem", () => {
  it("leva o link da tarefa, a data, o valor e o produto", () => {
    const linha = linhaDoItem(item(1));
    expect(linha).toContain("<https://app.clickup.com/t/tarefa1|(5001) CLIENTE NÚMERO 1 LTDA>");
    expect(linha).toContain("reajuste 04/12/2026");
    expect(linha).toMatch(/R\$\s?99,90/);
    expect(linha).toContain("Endereço Fiscal Litoral");
  });

  it("⚠ nome com | < > não quebra o link do Google Chat", () => {
    const linha = linhaDoItem(item(1, { nome: "(5001) A | B <C>" }));
    expect(linha).toContain("|(5001) A B C>");
  });

  it("marca a tarefa da ONE Empreendimentos e a sem data", () => {
    const linha = linhaDoItem(item(1, { outraEmpresa: true, dataDeReajuste: null, url: null }));
    expect(linha).toContain("ONE Empreendimentos");
    expect(linha).toContain("sem data de reajuste");
    expect(linha).not.toContain("<");
  });
});

describe("montarAvisoNoChat", () => {
  it("duas seções, cada uma com a contagem, e o lembrete do reajuste na notificação", () => {
    const texto = montarAvisoNoChat({
      renovacao: [item(1)],
      notificacao: [item(2), item(3)],
      mencionarTodos: false,
    });
    expect(texto).toContain("*Entraram em renovação (1)*");
    expect(texto).toContain("*Entraram em notificação renovação (2)* — reajuste a aplicar no Conexa");
    expect(texto).not.toContain("<users/all>");
  });

  it("sem ninguém numa etapa, a seção dela não aparece", () => {
    const texto = montarAvisoNoChat({ renovacao: [], notificacao: [item(1)], mencionarTodos: false });
    expect(texto).not.toContain("Entraram em renovação");
  });

  it("com a menção ligada, começa com <users/all>", () => {
    const texto = montarAvisoNoChat({ renovacao: [item(1)], notificacao: [], mencionarTodos: true });
    expect(texto.startsWith("<users/all>\n")).toBe(true);
  });

  it("⚠ o lote grande cabe no teto, sem partir link, e diz quantos faltaram", () => {
    const muitos = Array.from({ length: 90 }, (_, i) => item(i));
    const texto = montarAvisoNoChat({ renovacao: muitos, notificacao: muitos, mencionarTodos: false });
    expect(texto.length).toBeLessThanOrEqual(TETO_DA_MENSAGEM);
    expect(texto).toContain("*Entraram em renovação (90)*");
    expect(texto).toMatch(/… e mais \d+ — a lista inteira está em Renovações/);
    // Todo link aberto é fechado.
    expect((texto.match(/<https/g) ?? []).length).toBe((texto.match(/\|\(/g) ?? []).length);
  });
});
