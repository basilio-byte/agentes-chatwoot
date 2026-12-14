import { describe, expect, it } from "vitest";
import { configDoFormulario, FERIADOS_LOCAIS_PADRAO, lerConfigExtras, PRODUTOS_DE_TAXA_PADRAO } from "./config";

const formulario = (campos: Record<string, string>) => (campo: string) => campos[campo] ?? null;

const BASE = {
  modo: "sombra",
  listaId: "211131380",
  etiqueta: "pré verificado",
  prestadores: "",
  feriadosLocais: FERIADOS_LOCAIS_PADRAO.join("\n"),
  produtosDeTaxa: PRODUTOS_DE_TAXA_PADRAO.join(", "),
  diasParaTras: "60",
};

describe("config dos extras", () => {
  it("nasce em sombra, com a lista do financeiro e os produtos de taxa", () => {
    const c = lerConfigExtras(null);
    expect(c.modo).toBe("sombra");
    expect(c.listaId).toBe("211131380");
    expect(c.produtosDeTaxa).toEqual([2805, 3100, 2804, 3101]);
    expect(c.prestadores).toEqual([]);
  });

  it("config torta cai nos padrões, nunca em ligado", () => {
    expect(lerConfigExtras({ modo: "talvez" }).modo).toBe("sombra");
  });

  it("lê o formulário: um prestador por linha, sem repetir, e quebra do Windows", () => {
    const lido = configDoFormulario(formulario({ ...BASE, prestadores: "Ana Teste\r\nBeto Teste\r\n\r\nAna Teste" }));
    expect("config" in lido && lido.config.prestadores).toEqual(["Ana Teste", "Beto Teste"]);
  });

  it("recusa feriado que não é data, e diz qual", () => {
    const lido = configDoFormulario(formulario({ ...BASE, feriadosLocais: "06/01 Santos Reis\nnatal da firma" }));
    expect(lido).toEqual({ erro: expect.stringContaining('"natal da firma"') });
  });

  it("recusa produto de taxa que não é número, e lista vazia", () => {
    expect(configDoFormulario(formulario({ ...BASE, produtosDeTaxa: "2805, taxa" }))).toHaveProperty("erro");
    expect(configDoFormulario(formulario({ ...BASE, produtosDeTaxa: "" }))).toHaveProperty("erro");
  });

  it("recusa lista do ClickUp que não é número e janela fora de 7 a 120 dias", () => {
    expect(configDoFormulario(formulario({ ...BASE, listaId: "Atividades financeiro" }))).toEqual({
      erro: expect.stringContaining("Lista do ClickUp"),
    });
    expect(configDoFormulario(formulario({ ...BASE, diasParaTras: "365" }))).toEqual({
      erro: expect.stringContaining("Dias para trás"),
    });
  });

  describe("extras da manutenção", () => {
    it("nascem em sombra, com o Fúlvio como quem pede — inclusive na config que já estava gravada", () => {
      expect(lerConfigExtras(null).manutencao).toEqual({ modo: "sombra", solicitantes: ["Fúlvio Fernandes Valle"] });
      const gravada = lerConfigExtras({ modo: "ligado", prestadores: ["Ana Teste"], etiqueta: "pré verificado" });
      expect(gravada.modo).toBe("ligado");
      expect(gravada.prestadores).toEqual(["Ana Teste"]);
      expect(gravada.manutencao.modo).toBe("sombra");
    });

    it("lê o modo e quem pede do formulário", () => {
      const lido = configDoFormulario(
        formulario({ ...BASE, manutencaoModo: "ligado", manutencaoSolicitantes: "Fúlvio Teste\r\nOutra Pessoa\r\n" }),
      );
      expect("config" in lido && lido.config.manutencao).toEqual({
        modo: "ligado",
        solicitantes: ["Fúlvio Teste", "Outra Pessoa"],
      });
    });

    it("⚠ o formulário aberto antes dos campos novos não volta a manutenção para o padrão", () => {
      const atual = lerConfigExtras({ manutencao: { modo: "ligado", solicitantes: ["Fúlvio Teste"] } });
      const lido = configDoFormulario(formulario(BASE), atual);
      expect("config" in lido && lido.config.manutencao).toEqual({ modo: "ligado", solicitantes: ["Fúlvio Teste"] });
    });

    it("modo que não existe é recusado, dizendo qual campo", () => {
      expect(configDoFormulario(formulario({ ...BASE, manutencaoModo: "talvez" }))).toEqual({
        erro: expect.stringContaining("Extras da manutenção: modo"),
      });
    });
  });

  it("modo ligado só vem do formulário, por escolha", () => {
    const lido = configDoFormulario(formulario({ ...BASE, modo: "ligado" }));
    expect("config" in lido && lido.config.modo).toBe("ligado");
  });
});
