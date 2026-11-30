import { describe, expect, it } from "vitest";
import { configDoFormulario, lerConfigNps, TEXTOS_PADRAO } from "./config";

const formulario = (sobre: Record<string, string> = {}) => {
  const campos: Record<string, string> = {
    checkbox: "nps_perdido",
    caixas: "29",
    listasDaNota: "CRM Atendimentos\nCRM Comercial",
    campoDaNota: "NPS",
    campoDoTelefone: "CELULAR",
    horasAteLembrete: "3",
    horasAteSegundoLembrete: "3",
    horaDeInicio: "8",
    horaDeFim: "20",
    horasAteEncerrar: "2",
    minutosAposNota: "10",
    horasEntrePesquisas: "24",
    textoAgradecimento: TEXTOS_PADRAO.agradecimento,
    textoConvite: TEXTOS_PADRAO.convite,
    textoPergunta: TEXTOS_PADRAO.pergunta,
    textoLembrete: TEXTOS_PADRAO.lembrete,
    textoUltimoLembrete: TEXTOS_PADRAO.ultimoLembrete,
    textoNotaBaixa: TEXTOS_PADRAO.notaBaixa,
    textoNotaAlta: TEXTOS_PADRAO.notaAlta,
    ...sobre,
  };
  return (campo: string) => campos[campo] ?? null;
};

const erroDe = (lido: ReturnType<typeof configDoFormulario>) =>
  "erro" in lido ? lido.erro : null;

describe("lerConfigNps", () => {
  it("sem nada gravado, reproduz o NPS do n8n", () => {
    const config = lerConfigNps({});
    expect(config).toMatchObject({
      checkbox: "nps_perdido",
      caixas: [29],
      listasDaNota: ["901306195904", "901302419821"],
      campoDaNota: "NPS",
      horasAteLembrete: 3,
      horasAteSegundoLembrete: 3,
      horaDeInicio: 8,
      horaDeFim: 20,
      horasAteEncerrar: 2,
      horasEntrePesquisas: 24,
    });
    expect(config.textos).toEqual(TEXTOS_PADRAO);
  });

  it("depois da nota espera 10 minutos, não 1 (pedido do usuário)", () => {
    expect(lerConfigNps(null).minutosAposNota).toBe(10);
  });

  it("config mexida à mão e inválida cai nos padrões", () => {
    expect(lerConfigNps({ caixas: [] }).caixas).toEqual([29]);
  });

  it("os textos padrão são os do n8n", () => {
    expect(TEXTOS_PADRAO.pergunta.startsWith("De 1 à 5, o quanto você indicaria o Seahub?")).toBe(true);
    expect(TEXTOS_PADRAO.notaBaixa).toContain("Pode nos contar o que aconteceu");
  });

  it("três pedidos de resposta (Régis, 30/11/2026): só o último promete encerrar, e no prazo certo", () => {
    // O 1º lembrete prometia "encerrado após 1 hora": com outro lembrete vindo
    // 3 h depois, seria mentira ao cliente.
    expect(TEXTOS_PADRAO.lembrete).not.toContain("encerrado");
    expect(TEXTOS_PADRAO.ultimoLembrete).toContain(
      `encerrado automaticamente após ${lerConfigNps({}).horasAteEncerrar} horas`,
    );
  });

  it("config gravada antes do último lembrete ganha os padrões dele", () => {
    // Produção, como estava em 30/11/2026: sem os campos novos.
    const config = lerConfigNps({
      caixas: [29],
      horasAteLembrete: 3,
      horasAteEncerrar: 2,
      textos: { lembrete: TEXTOS_PADRAO.lembrete },
    });
    expect(config.horasAteSegundoLembrete).toBe(3);
    expect(config.textos.ultimoLembrete).toBe(TEXTOS_PADRAO.ultimoLembrete);
    expect(config.caixas).toEqual([29]);
  });
});

describe("configDoFormulario", () => {
  it("lê o formulário inteiro, com vírgula decimal e quebra de linha do Windows", () => {
    const lido = configDoFormulario(
      formulario({ caixas: "29, 31, 29", horasAteLembrete: "2,5", textoLembrete: "Oi\r\nde novo" }),
    );
    expect(erroDe(lido)).toBeNull();
    if (!("config" in lido)) return;

    expect(lido.config.caixas).toEqual([29, 31]);
    expect(lido.config.horasAteLembrete).toBe(2.5);
    expect(lido.config.listasDaNota).toEqual(["CRM Atendimentos", "CRM Comercial"]);
    expect(lido.config.textos.lembrete).toBe("Oi\nde novo");
  });

  it("recusa checkbox fora do formato do Chatwoot", () => {
    expect(erroDe(configDoFormulario(formulario({ checkbox: "Passar CRM" })))).toContain("Checkbox");
  });

  it("recusa caixa que não é número", () => {
    expect(erroDe(configDoFormulario(formulario({ caixas: "vinte e nove" })))).toContain("Caixas");
    expect(erroDe(configDoFormulario(formulario({ caixas: "" })))).toContain("Caixas");
  });

  it("número em branco é recusa, não zero", () => {
    expect(erroDe(configDoFormulario(formulario({ horasEntrePesquisas: "" })))).toContain(
      "Intervalo por telefone",
    );
  });

  it("minutos depois da nota são inteiros, de 1 a 120", () => {
    expect(erroDe(configDoFormulario(formulario({ minutosAposNota: "2,5" })))).toContain("Minutos");
    expect(erroDe(configDoFormulario(formulario({ minutosAposNota: "0" })))).toContain("Minutos");
  });

  it("0 h até o último lembrete é um lembrete só; entre 0 e 0,25 é recusa", () => {
    const zero = configDoFormulario(formulario({ horasAteSegundoLembrete: "0" }));
    expect("config" in zero && zero.config.horasAteSegundoLembrete).toBe(0);
    expect(erroDe(configDoFormulario(formulario({ horasAteSegundoLembrete: "0,1" })))).toContain(
      "último lembrete",
    );
    expect(erroDe(configDoFormulario(formulario({ horasAteSegundoLembrete: "" })))).toContain(
      "último lembrete",
    );
  });

  it("o horário do último lembrete precisa abrir antes de fechar", () => {
    expect(erroDe(configDoFormulario(formulario({ horaDeInicio: "20", horaDeFim: "8" })))).toContain(
      "deixa de sair",
    );
    expect(erroDe(configDoFormulario(formulario({ horaDeInicio: "8,5" })))).toContain("começa");
  });

  it("formulário aberto antes do último lembrete é recusado, não grava pela metade", () => {
    const antigo = formulario({ horasAteSegundoLembrete: "", horaDeInicio: "", horaDeFim: "", textoUltimoLembrete: "" });
    expect(erroDe(configDoFormulario(antigo))).not.toBeNull();
  });

  it("texto em branco é recusado", () => {
    expect(erroDe(configDoFormulario(formulario({ textoNotaAlta: "   " })))).toContain(
      "Resposta à nota 4 ou 5",
    );
  });

  it("não existe configuração de status: a pesquisa não mexe na task", () => {
    const lido = configDoFormulario(formulario());
    expect("config" in lido && Object.keys(lido.config)).not.toContain("statusDeAnalise");
  });
});

describe("pesquisa no fim dos atendimentos do robô", () => {
  it("ligada por padrão: nada muda até um prompt usar a acao \"pesquisa\"", () => {
    expect(lerConfigNps({}).automatica).toBe(true);
  });

  it("a caixa desmarcada na tela desliga", () => {
    const lido = configDoFormulario(formulario({ automaticaNaTela: "1" }));
    expect("config" in lido && lido.config.automatica).toBe(false);
  });

  it("a caixa marcada liga", () => {
    const lido = configDoFormulario(formulario({ automaticaNaTela: "1", automatica: "on" }));
    expect("config" in lido && lido.config.automatica).toBe(true);
  });

  it("formulário de versão antiga, sem o campo, não desliga nada", () => {
    const lido = configDoFormulario(formulario());
    expect("config" in lido && lido.config.automatica).toBe(true);
  });
});
