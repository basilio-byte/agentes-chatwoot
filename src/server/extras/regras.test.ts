import { describe, expect, it } from "vitest";
import { feriadoEm, linhaDeFeriadoValida, pascoa } from "./feriados";
import {
  CAMPOS,
  comentarioDaConferencia,
  conferirPedido,
  dataDoPedido,
  foraDoEscopo,
  lerCliente,
  lerPedido,
  lerTurno,
  lerValor,
  prestadorDoPedido,
  tipoDoDia,
  type OutroPedido,
  type Pedido,
  type ReservaDoDia,
  type TarefaDoPedido,
} from "./regras";

/** 30/11/2026 (segunda), meio-dia em São Paulo. */
const CRIADA = new Date("2026-11-30T15:00:00Z");

const tarefa = (sobre: Partial<TarefaDoPedido> = {}, campos: Record<string, string> = {}): TarefaDoPedido => ({
  id: "t1",
  nome: "Maria Exemplo - sábado tarde 65,00",
  texto: "",
  criadaEm: CRIADA,
  status: "solicitado",
  tags: [],
  url: "https://app.clickup.com/t/t1",
  criador: { id: 111, nome: "Maria Exemplo" },
  campos: {
    [CAMPOS.cliente]: "4321",
    [CAMPOS.data]: "28/11/2026",
    [CAMPOS.valor]: "65",
    [CAMPOS.centroDeCusto]: "SEAHUB",
    ...campos,
  },
  ...sobre,
});

/** Uma reserva das H às H em São Paulo, no dia. */
const reserva = (dia: string, ini: number, fim: number, status = "notBilled", id = 30000): ReservaDoDia => ({
  id,
  sala: "[SEAWAY] - AUDITÓRIO",
  status,
  inicio: new Date(`${dia}T${String(ini).padStart(2, "0")}:00:00-03:00`),
  fim: new Date(`${dia}T${String(fim).padStart(2, "0")}:00:00-03:00`),
});

describe("feriados", () => {
  it("Páscoa e Sexta-feira Santa andam com o ano", () => {
    expect(pascoa(2026)).toBe("2026-04-05");
    expect(pascoa(2027)).toBe("2027-03-28");
    expect(feriadoEm("2026-04-03")).toBe("Sexta-feira Santa");
  });

  it("os nacionais de data fixa, inclusive a Consciência Negra", () => {
    expect(feriadoEm("2026-11-02")).toBe("Finados");
    expect(feriadoEm("2026-11-20")).toBe("Consciência Negra");
    expect(feriadoEm("2026-11-19")).toBeNull();
  });

  it("os da tela: todo ano, só naquele ano, carnaval e corpus christi", () => {
    const locais = ["21/11 Nossa Senhora da Apresentação", "24/12/2026", "carnaval", "corpus christi"];
    expect(feriadoEm("2026-11-21", locais)).toBe("21/11 Nossa Senhora da Apresentação");
    expect(feriadoEm("2027-11-21", locais)).toBe("21/11 Nossa Senhora da Apresentação");
    expect(feriadoEm("2026-12-24", locais)).toBe("24/12/2026");
    expect(feriadoEm("2027-12-24", locais)).toBeNull();
    expect(feriadoEm("2026-02-17", locais)).toBe("Carnaval");
    expect(feriadoEm("2026-06-04", locais)).toBe("Corpus Christi");
    // Sem a palavra na tela, não é feriado.
    expect(feriadoEm("2026-06-04", [])).toBeNull();
  });

  it("linha da tela que não é data é recusada", () => {
    expect(linhaDeFeriadoValida("06/01 Santos Reis")).toBe(true);
    expect(linhaDeFeriadoValida("Santos Reis")).toBe(false);
    expect(linhaDeFeriadoValida("32/01")).toBe(false);
  });
});

describe("escopo: obra, comissão, DL e evento interno ficam de fora (resposta 5 do Pedro)", () => {
  it("sem cliente é obra, DL, benefício ou compra", () => {
    expect(foraDoEscopo(tarefa({}, { [CAMPOS.cliente]: "" }))).toContain("sem cliente");
  });

  it("com categoria de despesa é despesa", () => {
    expect(foraDoEscopo(tarefa({}, { [CAMPOS.categoriaDeDespesa]: "Investimento" }))).toContain("despesa");
  });

  it("cliente 190 é evento interno da Seahub", () => {
    expect(foraDoEscopo(tarefa({}, { [CAMPOS.cliente]: "190" }))).toContain("cliente 190");
  });

  it("comissão, premiação, DL e benefício", () => {
    expect(foraDoEscopo(tarefa({ nome: "Comissão Endereço Fiscal" }))).not.toBeNull();
    expect(foraDoEscopo(tarefa({ texto: "PREMIAÇÃO TOURO, NA FESTA" }))).not.toBeNull();
    expect(foraDoEscopo(tarefa({ nome: "DL FULANA - ONE" }))).not.toBeNull();
  });

  it("extra de reserva fica dentro", () => {
    expect(foraDoEscopo(tarefa())).toBeNull();
  });
});

describe("extra sem o ID CLIENTE não fica calado (Pedro, 07/12/2026)", () => {
  const LISTA = ["Italo Goncalves da Silva", "Regis Willey Costa Pereira", "Arthur George Silva Bezerra"];
  const semCliente = (sobre: Partial<TarefaDoPedido> = {}, campos: Record<string, string> = {}) =>
    tarefa(sobre, { [CAMPOS.cliente]: "", ...campos });

  it("extra de quem está na lista, sem o cliente: fica DENTRO, para a conferência dizer o que faltou", () => {
    // Os 4 do Ítalo em novembro: "Extra - ÍTALO GONÇALVES - …", criados por ele.
    const italo = semCliente({ nome: "EXTRA - ÍTALO GONÇALVES - NOITE", criador: { id: 9, nome: "Italo Goncalves" } });
    expect(foraDoEscopo(italo, LISTA)).toBeNull();
  });

  it("o teste da Duda: criado por outra pessoa, título só com o apelido, a Data da Tarefa preenchida", () => {
    const teste = semCliente(
      { nome: "Regis", texto: "", criador: { id: 5, nome: "Maria Eduarda De Medeiros Oliveira" } },
      { [CAMPOS.data]: "03/12/2026 18h as 22h" },
    );
    expect(foraDoEscopo(teste, LISTA)).toBeNull();
    expect(lerPedido(teste, LISTA).prestador).toBe("Regis Willey Costa Pereira");
  });

  it("sem a lista de prestadores não há como saber: continua de fora, como sempre", () => {
    const italo = semCliente({ nome: "EXTRA - ÍTALO GONÇALVES - NOITE", criador: { id: 9, nome: "Italo Goncalves" } });
    expect(foraDoEscopo(italo, [])).toContain("sem cliente");
  });

  it("sem sinal de extra (bônus, reembolso, diferença salarial com o nome de quem faz extra): de fora", () => {
    const bonus = semCliente(
      { nome: "bonus trimestral arthur e regis - salas privativas", texto: "300 reais para cada", criador: { id: 5, nome: "Maria Eduarda" } },
      { [CAMPOS.data]: "" },
    );
    expect(foraDoEscopo(bonus, LISTA)).toContain("sem cliente");
  });

  it("a agrupadora ('Extras - Arthur', com as subtarefas) fica de fora: os pedidos são as subtarefas", () => {
    const agrupadora = semCliente(
      { nome: "Extras - Arthur", texto: "", criador: { id: 3, nome: "Laercio Melo" }, temSubtarefas: true },
      { [CAMPOS.data]: "" },
    );
    expect(foraDoEscopo(agrupadora, LISTA)).toContain("sem cliente");
    // A mesma tarefa sem subtarefas seria um pedido do Arthur.
    expect(foraDoEscopo({ ...agrupadora, temSubtarefas: false }, LISTA)).toBeNull();
  });

  it("extra de quem NÃO está na lista (obra, manutenção): de fora", () => {
    const obra = semCliente({ nome: "Fabricio Silva", texto: "extra pintura do corredor", criador: { id: -1, nome: "ClickBot" } });
    expect(foraDoEscopo(obra, LISTA)).toContain("sem cliente");
  });

  it("benefício e despesa continuam de fora, mesmo com a palavra extra", () => {
    const beneficio = semCliente({ nome: "Extra benefício Italo", criador: { id: 9, nome: "Italo Goncalves" } });
    expect(foraDoEscopo(beneficio, LISTA)).not.toBeNull();
    const despesa = semCliente(
      { nome: "Extra Italo", criador: { id: 9, nome: "Italo Goncalves" } },
      { [CAMPOS.categoriaDeDespesa]: "Marketing" },
    );
    expect(foraDoEscopo(despesa, LISTA)).toContain("despesa");
  });

  it("a conferência diz que o ID CLIENTE está vazio e aponta a repetição, sem ir atrás de reserva", () => {
    const original: OutroPedido = {
      tarefaId: "t0",
      url: "https://app.clickup.com/t/t0",
      criadaEm: new Date(CRIADA.getTime() - 3 * 86_400_000),
      prestador: "Regis Willey Costa Pereira",
      turno: "noite",
      clienteId: 685,
      valor: 65,
    };
    // Como o formulário escreve a observação: o horário vem no texto.
    const teste = semCliente(
      {
        nome: "Regis",
        texto: "Extra feito no seahub seaway\nQuando ocorreu a tarefa?: 28/11/2026 18h as 22h",
        criador: { id: 5, nome: "Maria Eduarda De Medeiros Oliveira" },
      },
      { [CAMPOS.data]: "28/11/2026 18h as 22h", [CAMPOS.valor]: "" },
    );
    const c = conferirPedido({ pedido: lerPedido(teste, LISTA), reservas: [], taxas: [], outros: [original], feriadosLocais: [] });
    expect(c.situacao).toBe("conferir");
    const texto = c.problemas.join(" | ");
    expect(texto).toContain("ID CLIENTE está vazio");
    expect(texto).toContain("valor do extra não está preenchido");
    expect(texto).toContain("pedido repetido");
    expect(texto).toContain("t/t0");
    expect(texto).not.toContain("não achei reserva");
  });

  it("ID CLIENTE preenchido e ilegível continua com a mensagem de leitura", () => {
    const p = lerPedido(tarefa({}, { [CAMPOS.cliente]: "cliente novo" }), []);
    expect(p.problemasDeLeitura.join(" ")).toContain("não deu para ler o número do cliente");
  });
});

describe("leitura do pedido", () => {
  it("o cliente: número puro, entre parênteses, parêntese quebrado ou pelo link", () => {
    expect(lerCliente("4321", null)).toBe(4321);
    expect(lerCliente("(4321) EMPRESA EXEMPLO LTDA", null)).toBe(4321);
    expect(lerCliente("4321) EMPRESA EXEMPLO LTDA", null)).toBe(4321);
    expect(lerCliente("Fulano", "https://x.conexa.app/index.php?r=vendaRecorrente/gerenciarContratos&idCliente=987")).toBe(987);
    expect(lerCliente("Fulano", "https://x.conexa.app/index.php?r=cobranca/fatura&id=abc")).toBeNull();
  });

  it("o valor em reais", () => {
    expect(lerValor("65")).toBe(65);
    expect(lerValor("65,00")).toBe(65);
    expect(lerValor("1.750,00")).toBe(1750);
    expect(lerValor("")).toBeNull();
  });

  it("⚠ a data do campo que não confere com o pedido não é consertada por palpite", () => {
    // Pedido de 26/11/2026 com "25/11/2027" no campo e "25/12/2026" na observação.
    const r = dataDoPedido(
      tarefa(
        { criadaEm: new Date("2026-11-26T20:00:00Z"), texto: "Extra feito no Seaway, dia 25/12/2026, das 18h as 22" },
        { [CAMPOS.data]: "25/11/2027" },
      ),
    );
    expect(r.data).toBeNull();
    expect(r.problema).toContain("25/11/2027");
    expect(r.problema).toContain("não confere");
  });

  it("data com traço, ano curto, e a do título quando o campo está vazio", () => {
    expect(dataDoPedido(tarefa({}, { [CAMPOS.data]: "24-11-2026" })).data).toBe("2026-11-24");
    expect(dataDoPedido(tarefa({}, { [CAMPOS.data]: "28/11/26" })).data).toBe("2026-11-28");
    expect(dataDoPedido(tarefa({ nome: "EXTRA - FULANO - SEBRAE 27/11/26" }, { [CAMPOS.data]: "" })).data).toBe("2026-11-27");
  });

  it("o turno pela palavra ou pelo horário", () => {
    expect(lerTurno("Maria - sabado manhã- 65,00").turno).toBe("manha");
    expect(lerTurno("EXTRA NOITE SEBRAE ( 19H -- 22H )")).toEqual({ turno: "noite", inicio: 19, fim: 22 });
    expect(lerTurno("EXTRA TARDE ( 15H - 17H )")).toEqual({ turno: "tarde", inicio: 15, fim: 17 });
    expect(lerTurno("Extra feito no Seaway, dia 21/10/2026, das 18h as 22h.")).toEqual({ turno: "noite", inicio: 18, fim: 22 });
    expect(lerTurno("29/09/2026 - turno noite 19:00").turno).toBe("noite");
    expect(lerTurno("das 8h30 às 12h")).toEqual({ turno: "manha", inicio: 8.5, fim: 12 });
    expect(lerTurno("EXTRA RECEPÇÃO").turno).toBeNull();
  });

  it("quem fez: o criador, ou o começo do título no envio anônimo", () => {
    expect(prestadorDoPedido(tarefa(), [])).toEqual({ nome: "Maria Exemplo", naLista: null });
    expect(
      prestadorDoPedido(tarefa({ criador: { id: -1, nome: null }, nome: "EXTRA - JOÃO TESTE - SEBRAE 01/10/26" }), []),
    ).toEqual({ nome: "JOÃO TESTE", naLista: null });
  });

  it("com a lista: casa pelo primeiro nome, e pelo sobrenome quando dois têm o mesmo", () => {
    const lista = ["Maria Exemplo", "Maria Silva", "João Teste"];
    expect(prestadorDoPedido(tarefa(), lista)).toEqual({ nome: "Maria Exemplo", naLista: true });
    expect(
      prestadorDoPedido(tarefa({ criador: { id: -1, nome: null }, nome: "JOAO TESTE (28/11)" }), lista),
    ).toEqual({ nome: "João Teste", naLista: true });
    expect(prestadorDoPedido(tarefa({ criador: { id: 9, nome: "Pedro Fora" }, nome: "Pedro Fora - noite" }), lista).naLista).toBe(
      false,
    );
  });

  it("apelido: casa por dois sobrenomes quando o primeiro nome não está na lista", () => {
    const lista = ["Reginaldo Teste Costa Pereira", "Maria Exemplo"];
    expect(
      prestadorDoPedido(tarefa({ criador: { id: 9, nome: "Regis Teste Costa Pereira" }, nome: "Extra noite" }), lista),
    ).toEqual({ nome: "Reginaldo Teste Costa Pereira", naLista: true });
  });

  it("um sobrenome só, ou só conectivos, não casa", () => {
    const lista = ["Reginaldo da Silva"];
    const pedido = tarefa({ criador: { id: 9, nome: "Fulano da Silva" }, nome: "Extra noite" });
    expect(prestadorDoPedido(pedido, lista).naLista).toBe(false);
  });

  it("dois da lista com os mesmos dois sobrenomes: não escolhe", () => {
    const lista = ["Ana Costa Pereira", "Bia Costa Pereira"];
    const pedido = tarefa({ criador: { id: 9, nome: "Cris Costa Pereira" }, nome: "Extra noite" });
    expect(prestadorDoPedido(pedido, lista).naLista).toBe(false);
  });
});

describe("o dia e a tabela", () => {
  it("domingo e feriado pagam R$ 85; sábado e noite de dia útil, R$ 65", () => {
    expect(tipoDoDia("2026-11-29", [])).toMatchObject({ tipo: "domingo", valorPorTurno: 85 });
    expect(tipoDoDia("2026-11-28", [])).toMatchObject({ tipo: "sabado", valorPorTurno: 65 });
    expect(tipoDoDia("2026-11-26", [])).toMatchObject({ tipo: "util", valorPorTurno: 65 });
    // Finados de 2026 caiu numa segunda: paga como domingo.
    expect(tipoDoDia("2026-11-02", [])).toMatchObject({ tipo: "domingo", valorPorTurno: 85, feriado: "Finados" });
  });
});

describe("conferirPedido", () => {
  const pedido = (sobre: Partial<TarefaDoPedido> = {}, campos: Record<string, string> = {}, lista: string[] = []): Pedido =>
    lerPedido(tarefa(sobre, campos), lista);
  const taxa = (valor = 65, status = "billed", id = 99000) => ({ id, valor, status });

  it("reserva no turno, valor da tabela e taxa lançada: pré-verificado, com as provas", () => {
    const c = conferirPedido({
      pedido: pedido(),
      reservas: [reserva("2026-11-28", 8, 16)],
      taxas: [taxa()],
      outros: [],
      feriadosLocais: [],
    });
    expect(c.situacao).toBe("pre_verificado");
    expect(c.problemas).toEqual([]);
    expect(c.provas.join(" | ")).toContain("reserva #30000");
    expect(c.provas.join(" | ")).toContain("1 turno");
    expect(c.provas.join(" | ")).toContain("taxa");
  });

  it("⚠ sem taxa lançada: continua pré-verificado, com aviso para investigar (resposta 2 do Pedro)", () => {
    const c = conferirPedido({
      pedido: pedido(),
      reservas: [reserva("2026-11-28", 8, 16)],
      taxas: [],
      outros: [],
      feriadosLocais: [],
    });
    expect(c.situacao).toBe("pre_verificado");
    expect(c.avisos.join(" ")).toContain("taxa não lançada");
  });

  it("dois turnos pedidos e uma taxa só: o segundo ganha o aviso", () => {
    const primeiro: OutroPedido = {
      tarefaId: "t0",
      url: null,
      criadaEm: new Date(CRIADA.getTime() - 60_000),
      prestador: "Maria Exemplo",
      turno: "manha",
      clienteId: 4321,
      valor: 65,
    };
    const c = conferirPedido({
      pedido: pedido(),
      reservas: [reserva("2026-11-28", 8, 16)],
      taxas: [taxa(65)],
      outros: [primeiro],
      feriadosLocais: [],
    });
    expect(c.situacao).toBe("pre_verificado");
    expect(c.avisos.join(" ")).toContain("somam");
  });

  it("sem reserva no turno: conferir", () => {
    const c = conferirPedido({
      pedido: pedido(),
      // Só de manhã, e o pedido é da tarde.
      reservas: [reserva("2026-11-28", 8, 11)],
      taxas: [taxa()],
      outros: [],
      feriadosLocais: [],
    });
    expect(c.situacao).toBe("conferir");
    expect(c.problemas.join(" ")).toContain("não achei reserva");
  });

  it("reserva cancelada não conta", () => {
    const c = conferirPedido({
      pedido: pedido(),
      reservas: [reserva("2026-11-28", 8, 16, "cancelled")],
      taxas: [taxa()],
      outros: [],
      feriadosLocais: [],
    });
    expect(c.situacao).toBe("conferir");
  });

  it("valor fora da tabela: R$ 85 numa noite de dia útil", () => {
    const c = conferirPedido({
      pedido: pedido({ nome: "Maria Exemplo - 24/11/2026 - noite" }, { [CAMPOS.data]: "24/11/2026", [CAMPOS.valor]: "85" }),
      reservas: [reserva("2026-11-24", 18, 22)],
      taxas: [taxa(85)],
      outros: [],
      feriadosLocais: [],
    });
    expect(c.situacao).toBe("conferir");
    expect(c.problemas.join(" ")).toContain("fora da tabela");
  });

  it("dois turnos num pedido só (R$ 130 no sábado) passam", () => {
    const c = conferirPedido({
      pedido: pedido({ nome: "Maria Exemplo - sábado manhã e tarde" }, { [CAMPOS.valor]: "130" }),
      reservas: [reserva("2026-11-28", 8, 16)],
      taxas: [taxa(130)],
      outros: [],
      feriadosLocais: [],
    });
    expect(c.situacao).toBe("pre_verificado");
    expect(c.provas.join(" ")).toContain("2 turnos");
  });

  it("extra de tarde num dia útil é horário da equipe", () => {
    const c = conferirPedido({
      pedido: pedido({ nome: "Maria Exemplo - tarde" }, { [CAMPOS.data]: "26/11/2026" }),
      reservas: [reserva("2026-11-26", 13, 17)],
      taxas: [taxa()],
      outros: [],
      feriadosLocais: [],
    });
    expect(c.problemas.join(" ")).toContain("horário da equipe");
  });

  it("⚠ pedido repetido: mesmo prestador, dia e turno, pedido antes", () => {
    const antes: OutroPedido = {
      tarefaId: "t0",
      url: "https://app.clickup.com/t/t0",
      criadaEm: new Date(CRIADA.getTime() - 3_600_000),
      prestador: "maria exemplo",
      turno: "tarde",
      clienteId: 4321,
      valor: 65,
    };
    const c = conferirPedido({
      pedido: pedido(),
      reservas: [reserva("2026-11-28", 8, 16)],
      taxas: [taxa(130)],
      outros: [antes],
      feriadosLocais: [],
    });
    expect(c.situacao).toBe("conferir");
    expect(c.problemas.join(" ")).toContain("repetido");
    expect(c.problemas.join(" ")).toContain("t/t0");
  });

  it("o mesmo dia em outro turno não é repetido", () => {
    const manha: OutroPedido = {
      tarefaId: "t0",
      url: null,
      criadaEm: new Date(CRIADA.getTime() - 60_000),
      prestador: "Maria Exemplo",
      turno: "manha",
      clienteId: 4321,
      valor: 65,
    };
    const c = conferirPedido({
      pedido: pedido(),
      reservas: [reserva("2026-11-28", 8, 16)],
      taxas: [taxa(130)],
      outros: [manha],
      feriadosLocais: [],
    });
    expect(c.situacao).toBe("pre_verificado");
  });

  it("fora da lista de prestadores: conferir (só com a lista cadastrada)", () => {
    const c = conferirPedido({
      pedido: pedido({}, {}, ["João Teste"]),
      reservas: [reserva("2026-11-28", 8, 16)],
      taxas: [taxa()],
      outros: [],
      feriadosLocais: [],
    });
    expect(c.situacao).toBe("conferir");
    expect(c.problemas.join(" ")).toContain("lista");
  });

  it("feriado da tela paga como domingo", () => {
    const c = conferirPedido({
      pedido: pedido({ nome: "Maria Exemplo - noite" }, { [CAMPOS.data]: "21/11/2026", [CAMPOS.valor]: "85" }),
      reservas: [reserva("2026-11-21", 18, 22)],
      taxas: [taxa(85)],
      outros: [],
      feriadosLocais: ["21/11 Nossa Senhora da Apresentação"],
    });
    expect(c.situacao).toBe("pre_verificado");
  });

  it("data ilegível para tudo: conferir, sem inventar o resto", () => {
    const c = conferirPedido({
      pedido: pedido({}, { [CAMPOS.data]: "25/11/2027" }),
      reservas: [],
      taxas: [],
      outros: [],
      feriadosLocais: [],
    });
    expect(c.situacao).toBe("conferir");
    expect(c.problemas).toHaveLength(1);
  });

  it("o comentário diz o que falhou, o que confere e o que é para investigar", () => {
    const texto = comentarioDaConferencia({
      situacao: "conferir",
      problemas: ["não achei reserva"],
      provas: ["valor R$ 65,00 = 1 turno"],
      avisos: ["taxa não lançada"],
    });
    expect(texto).toContain("precisa de conferência");
    expect(texto).toContain("❌ não achei reserva");
    expect(texto).toContain("✅ valor");
    expect(texto).toContain("Para investigar: taxa não lançada");
  });
});
