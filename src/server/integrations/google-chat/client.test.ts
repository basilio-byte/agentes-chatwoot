import { describe, expect, it } from "vitest";

import { enviarAoGoogleChat, recusaDoWebhook } from "./client";

const ENDERECO =
  "https://chat.googleapis.com/v1/spaces/AAAAexemplo/messages?key=CHAVE-SECRETA&token=TOKEN-SECRETO";

function resposta(status: number, corpo: unknown = {}) {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("recusaDoWebhook", () => {
  it("aceita o endereço de webhook de espaço do Google Chat", () => {
    expect(recusaDoWebhook(ENDERECO)).toBeNull();
    expect(recusaDoWebhook(`  ${ENDERECO}  `)).toBeNull();
  });

  it("⚠ recusa qualquer outro servidor: o endereço vem de um formulário", () => {
    expect(recusaDoWebhook("https://exemplo.com/v1/spaces/A/messages?key=a&token=b")).toMatch(/Google Chat/);
    expect(recusaDoWebhook("http://chat.googleapis.com/v1/spaces/A/messages?key=a&token=b")).toMatch(/Google Chat/);
  });

  it("recusa o endereço cortado ou que não é de espaço", () => {
    expect(recusaDoWebhook("https://chat.googleapis.com/v1/spaces/A/messages?key=a")).toMatch(/cortado/);
    expect(recusaDoWebhook("https://chat.googleapis.com/v1/outra/coisa?key=a&token=b")).toMatch(/spaces/);
    expect(recusaDoWebhook("não é url")).toMatch(/não é um endereço/);
  });
});

describe("enviarAoGoogleChat", () => {
  it("manda POST com { text } e devolve ok no 200", async () => {
    let corpo = "";
    const envio = await enviarAoGoogleChat(ENDERECO, "olá", async (_url, init) => {
      corpo = String(init.body);
      expect(init.method).toBe("POST");
      return resposta(200, { name: "spaces/A/messages/1" });
    });
    expect(envio).toEqual({ ok: true });
    expect(JSON.parse(corpo)).toEqual({ text: "olá" });
  });

  it("4xx é recusa: nada saiu", async () => {
    const envio = await enviarAoGoogleChat(ENDERECO, "x", async () =>
      resposta(400, { error: { message: "Invalid JSON payload" } }),
    );
    expect(envio).toMatchObject({ ok: false, tipo: "recusa", status: 400 });
  });

  it("429 é 'tente depois': nada saiu, mas não é defeito do endereço", async () => {
    const envio = await enviarAoGoogleChat(ENDERECO, "x", async () => resposta(429));
    expect(envio).toMatchObject({ ok: false, tipo: "tente depois" });
  });

  it("⚠ 5xx e falha de rede são INCERTOS: pode ter postado", async () => {
    expect(await enviarAoGoogleChat(ENDERECO, "x", async () => resposta(503))).toMatchObject({
      tipo: "incerto",
    });
    expect(
      await enviarAoGoogleChat(ENDERECO, "x", async () => {
        throw new TypeError("fetch failed");
      }),
    ).toMatchObject({ tipo: "incerto" });
  });

  it("⚠ o detalhe nunca repete o endereço, que é a credencial do espaço", async () => {
    const envios = [
      await enviarAoGoogleChat(ENDERECO, "x", async () => resposta(403, { error: { message: "Forbidden" } })),
      await enviarAoGoogleChat(ENDERECO, "x", async () => {
        throw new Error(`falhou ${ENDERECO}`);
      }),
    ];
    for (const e of envios) {
      expect(JSON.stringify(e)).not.toContain("CHAVE-SECRETA");
      expect(JSON.stringify(e)).not.toContain("TOKEN-SECRETO");
    }
  });

  it("endereço inválido não chega a sair", async () => {
    let chamou = false;
    const envio = await enviarAoGoogleChat("https://exemplo.com/x", "x", async () => {
      chamou = true;
      return resposta(200);
    });
    expect(chamou).toBe(false);
    expect(envio).toMatchObject({ ok: false, tipo: "recusa" });
  });
});
