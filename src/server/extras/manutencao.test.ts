import { describe, expect, it } from "vitest";
import {
  conferirExtraDeManutencao,
  contarAnexos,
  ehExtraDeManutencao,
  lerExtraDeManutencao,
  mesmaPessoa,
  servicosDaDescricao,
  trabalhadorDoTitulo,
  type ExtraDeManutencao,
  type OutroDaManutencao,
} from "./manutencao";
import { CAMPOS, comentarioDaConferencia, type TarefaDoPedido } from "./regras";

/** 10/12/2026 (quinta), 16h52 em São Paulo — como os pedidos reais do Fúlvio. */
const CRIADA = new Date("2026-12-10T19:52:00Z");
const SOLICITANTES = ["Fúlvio Fernandes Valle"];

const tarefa = (sobre: Partial<TarefaDoPedido> = {}, campos: Record<string, string> = {}): TarefaDoPedido => ({
  id: "m1",
  nome: "Fábio Teste",
  texto: "Extra dia 08/12/2026\nFechamento do teto da sala 01;\nAuxiliando a instalar os leds da sala 01.",
  criadaEm: CRIADA,
  status: "solicitado",
  tags: ["verificado"],
  url: "https://app.clickup.com/t/m1",
  criador: { id: 82003659, nome: "Fúlvio Fernandes Valle" },
  responsaveis: ["Laercio Teste", "Fúlvio Fernandes Valle"],
  campos: {
    [CAMPOS.data]: "08/12/2026",
    [CAMPOS.valor]: "150",
    [CAMPOS.centroDeCusto]: "SEAHUB",
    [CAMPOS.categoriaDeDespesa]: "Investimento",
    ...campos,
  },
  ...sobre,
});

const outro = (sobre: Partial<OutroDaManutencao>): OutroDaManutencao => ({
  tarefaId: "m0",
  url: "https://app.clickup.com/t/m0",
  criadaEm: new Date("2026-12-09T12:00:00Z"),
  status: "solicitado",
  trabalhador: "Fábio Teste",
  data: "2026-12-08",
  servicos: "outro serviço",
  anexos: [],
  ...sobre,
});

const comFotos = { total: 3, fotos: 2, videos: 1, documentos: 0, chaves: ["a.jpg|100", "b.jpg|200", "c.mp4|300"] };
const semAnexo = { total: 0, fotos: 0, videos: 0, documentos: 0, chaves: [] };

describe("a mesma pessoa, escrita de jeitos diferentes", () => {
  it("o sobrenome a mais, fora de ordem, sem acento e em caixa alta é a mesma pessoa", () => {
    expect(mesmaPessoa("Fábio Teste", "Fábio Teste Felipe")).toBe(true);
    expect(mesmaPessoa("Fábio Felipe Teste", "Fábio Teste Felipe")).toBe(true);
    expect(mesmaPessoa("Fabricio Teste", "Fabrício Teste Felipe ")).toBe(true);
    expect(mesmaPessoa("RICARDO EXEMPLO DO NASCIMENTO", "Ricardo Exemplo do Nascimento ")).toBe(true);
    expect(mesmaPessoa("Leonardo Exemplo ", "Leonardo Exemplo da Silva")).toBe(true);
  });

  it("⚠ o Fábio e o Fabrício, com os mesmos sobrenomes, NÃO são a mesma pessoa", () => {
    expect(mesmaPessoa("Fábio Teste Felipe", "Fabrício Teste Felipe")).toBe(false);
  });

  it("sobrenome diferente não casa, e nome vazio nunca casa", () => {
    expect(mesmaPessoa("Fábio Teste", "Fábio Outro")).toBe(false);
    expect(mesmaPessoa(null, "Fábio Teste")).toBe(false);
    expect(mesmaPessoa("", "")).toBe(false);
  });
});

describe("quem fez, pelo título", () => {
  it("o título é o nome, arrumado", () => {
    expect(trabalhadorDoTitulo("Fábio Teste")).toBe("Fábio Teste");
    expect(trabalhadorDoTitulo("RICARDO EXEMPLO DO NASCIMENTO")).toBe("Ricardo Exemplo do Nascimento");
    expect(trabalhadorDoTitulo("Leonardo Exemplo ")).toBe("Leonardo Exemplo");
  });

  it("tira a palavra extra e a data, e acha o nome no pedaço que sobra", () => {
    expect(trabalhadorDoTitulo("Extra - Fábio Teste")).toBe("Fábio Teste");
    expect(trabalhadorDoTitulo("Fábio Teste (extra 08/12)")).toBe("Fábio Teste");
    expect(trabalhadorDoTitulo("Extra de Fábio Teste dia 08/12")).toBe("Fábio Teste");
  });

  it("sem nome, nada", () => {
    expect(trabalhadorDoTitulo("Extra dia 08/12")).toBeNull();
    expect(trabalhadorDoTitulo("   ")).toBeNull();
  });
});

describe("o que é extra da manutenção", () => {
  it("o pedido do Fúlvio, com 'Extra dia' e sem cliente", () => {
    expect(ehExtraDeManutencao(tarefa(), SOLICITANTES)).toBe(true);
  });

  it("o do formulário nasce como ClickBot, com ele de responsável", () => {
    expect(ehExtraDeManutencao(tarefa({ criador: { id: -1, nome: "ClickBot" } }), SOLICITANTES)).toBe(true);
  });

  it("o nome configurado pode ser só o primeiro", () => {
    expect(ehExtraDeManutencao(tarefa(), ["Fúlvio"])).toBe(true);
  });

  it("fica de fora: com cliente, sem a palavra extra, agrupadora, bônus, de outra pessoa, sem solicitante", () => {
    expect(ehExtraDeManutencao(tarefa({}, { [CAMPOS.cliente]: "(1341) EMPRESA" }), SOLICITANTES)).toBe(false);
    expect(
      ehExtraDeManutencao(tarefa({ nome: "Telhado 12 e 13", texto: "Pagamento do serviço do telhado." }), SOLICITANTES),
    ).toBe(false);
    expect(ehExtraDeManutencao(tarefa({ nome: "Extras Manutenção", temSubtarefas: true }), SOLICITANTES)).toBe(false);
    expect(ehExtraDeManutencao(tarefa({ texto: "Bônus extra do mês" }), SOLICITANTES)).toBe(false);
    expect(
      ehExtraDeManutencao(
        tarefa({ criador: { id: 5, nome: "Outra Pessoa" }, responsaveis: ["Laercio Teste"] }),
        SOLICITANTES,
      ),
    ).toBe(false);
    expect(ehExtraDeManutencao(tarefa(), [])).toBe(false);
  });
});

describe("os serviços da descrição", () => {
  it("sem a linha 'Extra dia' e sem os marcadores de lista", () => {
    expect(
      servicosDaDescricao("Extra dia 08/12/2026\n*   Fechamento do teto da sala 01;\n*   Auxiliando nos leds."),
    ).toEqual(["Fechamento do teto da sala 01", "Auxiliando nos leds"]);
  });

  it("o serviço escrito na mesma linha da data fica", () => {
    expect(servicosDaDescricao("Extra dia 08/12: pintura da sala 03")).toEqual(["pintura da sala 03"]);
  });

  it("só a linha da data: nenhum serviço", () => {
    expect(servicosDaDescricao("Extra dia 09/12")).toEqual([]);
  });
});

describe("a leitura do pedido", () => {
  it("lê o trabalhador, a data, os serviços, o valor e a etiqueta", () => {
    const p = lerExtraDeManutencao(tarefa());
    expect(p).toMatchObject({
      trabalhador: "Fábio Teste",
      data: "2026-12-08",
      servicos: "Fechamento do teto da sala 01; Auxiliando a instalar os leds da sala 01",
      valor: 150,
      verificado: true,
      problemasDeLeitura: [],
    });
  });

  it("sem ano na descrição, vale o ano do pedido", () => {
    const p = lerExtraDeManutencao(tarefa({ texto: "Extra dia 09/12\nEmassamento da loja 06." }, { [CAMPOS.data]: "" }));
    expect(p.data).toBe("2026-12-09");
    expect(p.problemasDeLeitura).toEqual([]);
  });

  it("a data da descrição que não bate com a Data da Tarefa vai para conferência", () => {
    const p = lerExtraDeManutencao(tarefa({}, { [CAMPOS.data]: "07/12/2026" }));
    expect(p.problemasDeLeitura).toEqual([
      "a data da descrição (08/12/2026) não confere com a Data da Tarefa (07/12/2026)",
    ]);
    expect(p.dataIncerta).toBe(true);
    expect(lerExtraDeManutencao(tarefa()).dataIncerta).toBe(false);
    expect(lerExtraDeManutencao(tarefa({ texto: "Pintura da sala 02" })).dataIncerta).toBe(false);
  });

  it("extra no futuro, ou de mais de 45 dias antes, vai para conferência", () => {
    expect(
      lerExtraDeManutencao(tarefa({ texto: "Extra dia 12/12/2026\nPintura." }, { [CAMPOS.data]: "12/12/2026" }))
        .problemasDeLeitura[0],
    ).toMatch(/depois do dia em que o pedido foi feito/);
    expect(
      lerExtraDeManutencao(tarefa({ texto: "Extra dia 01/09/2026\nPintura." }, { [CAMPOS.data]: "01/09/2026" }))
        .problemasDeLeitura[0],
    ).toMatch(/mais de 45 dias antes/);
  });

  it("⚠ o dia do pedido é o de São Paulo: o pedido das 22h43 do dia 09 para o próprio dia 09 não é 'futuro'", () => {
    const p = lerExtraDeManutencao(
      tarefa({ criadaEm: new Date("2026-12-10T01:43:00Z"), texto: "Extra dia 09/12\nEmassamento." }, { [CAMPOS.data]: "" }),
    );
    expect(p.problemasDeLeitura).toEqual([]);
  });

  it("sem serviço, sem valor, sem data e sem nome, diz o que falta", () => {
    const p = lerExtraDeManutencao(
      tarefa({ nome: "Extra", texto: "Extra" }, { [CAMPOS.data]: "", [CAMPOS.valor]: "" }),
    );
    expect(p.problemasDeLeitura).toEqual([
      "o título da tarefa não diz quem fez o extra",
      "a data do extra não está escrita (nem na Data da Tarefa, nem na descrição)",
      "a descrição não diz qual serviço foi feito",
      "o valor do extra não está preenchido",
    ]);
  });

  it("sem a etiqueta verificado, verificado é falso", () => {
    expect(lerExtraDeManutencao(tarefa({ tags: ["pagamento pendente"] })).verificado).toBe(false);
  });
});

describe("os anexos", () => {
  it("conta fotos, vídeos e documentos, sem os apagados, e guarda nome e tamanho", () => {
    expect(
      contarAnexos([
        { title: "A1B2.jpg", size: 100, mimetype: "image/jpeg", extension: "jpg" },
        { title: "WhatsApp Video.mp4", size: 5000, mimetype: "video/mp4", extension: "mp4" },
        { title: "nf.pdf", size: 80, mimetype: "application/pdf", extension: "pdf" },
        { title: "x.png", size: 9, mimetype: "image/png", extension: "png", deleted: true },
      ]),
    ).toEqual({
      total: 3,
      fotos: 1,
      videos: 1,
      documentos: 1,
      chaves: ["a1b2.jpg|100", "whatsapp video.mp4|5000", "nf.pdf|80"],
    });
    expect(contarAnexos(undefined)).toEqual(semAnexo);
  });
});

describe("a conferência", () => {
  const pedido = (sobre: Partial<ExtraDeManutencao> = {}): ExtraDeManutencao => ({
    ...lerExtraDeManutencao(tarefa()),
    ...sobre,
  });

  it("com anexo e sem repetição, confere — e as provas dizem o quê", () => {
    const c = conferirExtraDeManutencao({ pedido: pedido(), anexos: comFotos, outros: [] });
    expect(c.situacao).toBe("pre_verificado");
    expect(c.problemas).toEqual([]);
    expect(c.provas).toEqual([
      "extra de Fábio Teste em 08/12/2026 (terça)",
      "nenhum outro pedido de extra de Fábio Teste para 08/12/2026",
      "serviço descrito: Fechamento do teto da sala 01; Auxiliando a instalar os leds da sala 01",
      expect.stringMatching(/^valor R\$\s150,00$/),
      "3 anexos (2 fotos, 1 vídeo)",
    ]);
  });

  it("sem anexo, vai para conferência", () => {
    const c = conferirExtraDeManutencao({ pedido: pedido(), anexos: semAnexo, outros: [] });
    expect(c.situacao).toBe("conferir");
    expect(c.problemas).toEqual(["nenhuma foto, vídeo ou documento anexado à tarefa"]);
  });

  it("o mesmo trabalhador, escrito de outro jeito, já pedido para o mesmo dia: repetido", () => {
    const c = conferirExtraDeManutencao({
      pedido: pedido(),
      anexos: comFotos,
      outros: [outro({ trabalhador: "Fábio Teste Felipe", status: "aprovado" })],
    });
    expect(c.situacao).toBe("conferir");
    expect(c.problemas).toEqual([
      "pedido repetido: Fábio Teste já tem extra pedido para 08/12/2026 em https://app.clickup.com/t/m0 (aprovado)",
    ]);
  });

  it("só o pedido que veio DEPOIS é o repetido; o suspenso não conta; o Fabrício não é o Fábio", () => {
    const depois = outro({ criadaEm: new Date("2026-12-11T12:00:00Z") });
    const suspenso = outro({ tarefaId: "m2", status: "suspenso" });
    const fabricio = outro({ tarefaId: "m3", trabalhador: "Fabrício Teste" });
    const c = conferirExtraDeManutencao({ pedido: pedido(), anexos: comFotos, outros: [depois, suspenso, fabricio] });
    expect(c.situacao).toBe("pre_verificado");
  });

  it("⚠ com a data divergente, a repetição não é acusada (o erro é a data): nem por ele, nem contra ele", () => {
    // O extra de 19/10 com a "Data da Tarefa" em 17/10 saía "repetido" com o de 17/10 (14/12/2026).
    const incerto = lerExtraDeManutencao(
      tarefa({ texto: "Extra dia 09/12/2026\nPintura da sala 02" }, { [CAMPOS.data]: "08/12/2026" }),
    );
    expect(incerto.dataIncerta).toBe(true);
    const doDia = outro({ status: "aprovado" });
    const c = conferirExtraDeManutencao({ pedido: incerto, anexos: comFotos, outros: [doDia] });
    expect(c.situacao).toBe("conferir");
    expect(c.problemas).toEqual([
      "a data da descrição (09/12/2026) não confere com a Data da Tarefa (08/12/2026)",
    ]);
    expect(c.provas.some((x) => x.startsWith("nenhum outro pedido"))).toBe(false);

    // O pedido certo, depois de um com a data divergente no mesmo dia: não é repetido, mas também
    // não se afirma que não há outro.
    const certo = conferirExtraDeManutencao({
      pedido: pedido(),
      anexos: comFotos,
      outros: [outro({ status: "aprovado", dataIncerta: true })],
    });
    expect(certo.situacao).toBe("pre_verificado");
    expect(certo.problemas).toEqual([]);
    expect(certo.provas.some((x) => x.startsWith("nenhum outro pedido"))).toBe(false);
  });

  it("a mesma descrição em outro dia do mesmo trabalhador é aviso, não bloqueia", () => {
    const c = conferirExtraDeManutencao({
      pedido: pedido(),
      anexos: comFotos,
      outros: [
        outro({
          data: "2026-12-05",
          servicos: "fechamento do teto da sala 01 auxiliando a instalar os leds da sala 01",
        }),
      ],
    });
    expect(c.situacao).toBe("pre_verificado");
    expect(c.avisos).toHaveLength(1);
    expect(c.avisos[0]).toContain("05/12/2026");
  });

  it("a mesma foto num extra de OUTRO dia é aviso; no mesmo dia, de quem trabalhou junto, não", () => {
    const mesmoDia = outro({ tarefaId: "m4", trabalhador: "Fabrício Teste", anexos: ["a.jpg|100", "b.jpg|200"] });
    expect(conferirExtraDeManutencao({ pedido: pedido(), anexos: comFotos, outros: [mesmoDia] }).avisos).toEqual([]);

    const outroDia = outro({ tarefaId: "m5", trabalhador: "Fabrício Teste", data: "2026-12-01", anexos: ["b.jpg|200"] });
    const c = conferirExtraDeManutencao({ pedido: pedido(), anexos: comFotos, outros: [outroDia] });
    expect(c.situacao).toBe("pre_verificado");
    expect(c.avisos).toEqual([
      "anexo repetido de outro dia: 1 arquivo no extra de Fabrício Teste em 01/12/2026 (https://app.clickup.com/t/m0). Confira se as fotos são deste dia",
    ]);
  });

  it("o comentário diz que é o extra da manutenção", () => {
    const c = conferirExtraDeManutencao({ pedido: pedido(), anexos: semAnexo, outros: [] });
    expect(comentarioDaConferencia(c, { manutencao: true })).toMatch(
      /^🤖 Pré-verificação automática do extra da manutenção: precisa de conferência\.\n❌ nenhuma foto/,
    );
  });
});
