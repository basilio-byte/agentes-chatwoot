"use server";

import { revalidatePath } from "next/cache";

import { IntegrationProvider, UserRole } from "@/generated/prisma/enums";
import { cifrar } from "@/lib/crypto";
import { db } from "@/lib/db";
import { exigirPapel } from "@/server/auth-guard";
import { hashDoToken } from "@/server/boas-vindas/regras";
import { gerarToken } from "@/server/gatilho/token";
import { enviarAoGoogleChat, recusaDoWebhook } from "@/server/integrations/google-chat/client";
import {
  lerConfigRenovacao,
  lerWebhookDoChat,
  type ModoDasDatas,
  type ModoDeParte,
} from "@/server/renovacao/config";
import { dadosDoFormulario } from "@/server/renovacao/whatsapp";

export type EstadoRenovacao = { ok?: string; erro?: string };

/**
 * Gera (ou troca) o endereço das datas e o devolve inteiro UMA vez, no mesmo
 * modelo do token do gatilho, do aviso do Conexa e da macro de boas-vindas: o
 * segredo nasce do nosso lado e só o hash fica guardado. Só Proprietário — quem
 * tem o endereço faz o sistema avançar a fidelidade de um contrato no Conexa, e
 * trocá-lo derruba o que já está cadastrado na automação do ClickUp.
 */
export async function gerarEnderecoDasDatas(): Promise<{ erro?: string; token?: string }> {
  const sessao = await exigirPapel(UserRole.OWNER);

  const atual = await db.integration.findUnique({
    where: { provider: IntegrationProvider.RENOVACAO },
    select: { config: true },
  });
  const gravada = (atual?.config && typeof atual.config === "object" ? atual.config : {}) as Record<
    string,
    unknown
  >;

  const token = gerarToken();
  const config = {
    ...gravada,
    tokenHash: hashDoToken(token),
    tokenGeradoEm: new Date().toISOString(),
  };
  await db.integration.upsert({
    where: { provider: IntegrationProvider.RENOVACAO },
    update: { config },
    create: { provider: IntegrationProvider.RENOVACAO, label: "Renovação de contratos", config, enabled: false },
  });

  await db.auditLog.create({
    data: {
      userId: sessao.user.id,
      action: "integration.renovacao.endereco_gerado",
      entity: "Integration",
      entityId: IntegrationProvider.RENOVACAO,
    },
  });
  revalidatePath("/integracoes");
  return { token };
}

const MODOS: readonly ModoDasDatas[] = ["desligado", "sombra", "ligado"];

/**
 * Liga e desliga o que a renovação faz sozinha.
 *
 * ⚠ **Ligar faz o ClickUp mandar e-mail AO CLIENTE** (mover para `notificação
 * renovação` e para `ongoing`) e, nas datas, escreve no Conexa. Por isso exige
 * ADMIN e a auditoria guarda quem ligou cada parte: é o único registro de quem
 * autorizou o sistema a notificar cliente sem uma pessoa apertar o botão.
 */
export async function salvarConfigRenovacao(
  _estado: EstadoRenovacao,
  formData: FormData,
): Promise<EstadoRenovacao> {
  const sessao = await exigirPapel(UserRole.ADMIN);

  const geral = formData.get("enabled") === "on";
  const moverParaNotificacao = formData.get("moverParaNotificacao") === "on";
  const fecharNoPagamento = formData.get("fecharNoPagamento") === "on";

  const atual = await db.integration.findUnique({
    where: { provider: IntegrationProvider.RENOVACAO },
    select: { config: true },
  });
  const gravada = (atual?.config && typeof atual.config === "object" ? atual.config : {}) as Record<
    string,
    unknown
  >;

  // O modo das datas pode nem vir no formulário (a parte só aparece depois que o
  // endereço existe): ausente, fica como estava.
  const lida = lerConfigRenovacao(gravada, true);
  const enviado = formData.get("avancarDatas");
  const avancarDatas =
    typeof enviado === "string" && MODOS.includes(enviado as ModoDasDatas)
      ? (enviado as ModoDasDatas)
      : lida.avancarDatas;

  // O WhatsApp ao cliente ONE tem modo (desligado | sombra | ligado), quem recebe
  // a conversa e o texto. Ausente do formulário, fica como estava.
  const modoEnviado = formData.get("avisarPorWhatsapp");
  const avisarPorWhatsapp =
    typeof modoEnviado === "string" && MODOS.includes(modoEnviado as ModoDeParte)
      ? (modoEnviado as ModoDeParte)
      : lida.avisarPorWhatsapp;
  const textos = dadosDoFormulario(
    (campo) => {
      const v = formData.get(campo);
      return typeof v === "string" ? v : null;
    },
    { whatsappAtribuirA: lida.whatsappAtribuirA, whatsappTexto: lida.whatsappTexto },
  );
  if ("erro" in textos) return { erro: textos.erro };

  // O aviso no Google Chat do financeiro. Ausente do formulário, fica como estava.
  const chatEnviado = formData.get("avisoNoChat");
  const avisoNoChat =
    typeof chatEnviado === "string" && MODOS.includes(chatEnviado as ModoDeParte)
      ? (chatEnviado as ModoDeParte)
      : lida.avisoNoChat;
  const chatMencionarTodos =
    formData.get("avisoNoChat") === null
      ? lida.chatMencionarTodos
      : formData.get("chatMencionarTodos") === "on";
  if (geral && avisoNoChat === "ligado" && !lida.chatWebhookDica) {
    return {
      erro: "Para ligar o aviso no Google Chat, o Proprietário precisa cadastrar antes o endereço do webhook do espaço (logo abaixo). Em Sombra ele funciona sem endereço.",
    };
  }

  // `tokenHash` e qualquer outra chave gravada ficam: o formulário não as conhece.
  const config = {
    ...gravada,
    moverParaNotificacao,
    fecharNoPagamento,
    avancarDatas,
    avisarPorWhatsapp,
    whatsappAtribuirA: textos.atribuirA,
    whatsappTexto: textos.texto,
    avisoNoChat,
    chatMencionarTodos,
  };

  await db.integration.upsert({
    where: { provider: IntegrationProvider.RENOVACAO },
    update: { enabled: geral, config },
    create: {
      provider: IntegrationProvider.RENOVACAO,
      label: "Renovação de contratos",
      config,
      enabled: geral,
    },
  });

  await db.auditLog.create({
    data: {
      userId: sessao.user.id,
      action: "integration.renovacao.updated",
      entity: "Integration",
      entityId: IntegrationProvider.RENOVACAO,
      // O texto da mensagem fica de fora: quem o editou é visível pelo `updatedAt`,
      // e o conteúdo é do cliente, não da auditoria.
      diff: {
        enabled: geral,
        moverParaNotificacao,
        fecharNoPagamento,
        avancarDatas,
        avisarPorWhatsapp,
        whatsappAtribuirA: textos.atribuirA,
        whatsappTextoPersonalizado: textos.texto !== null,
        avisoNoChat,
        chatMencionarTodos,
      },
    },
  });

  revalidatePath("/integracoes");

  const ligadas = [
    moverParaNotificacao && "mover para notificação",
    fecharNoPagamento && "fechar o ciclo no pagamento",
    avancarDatas !== "desligado" && `datas (${avancarDatas})`,
    avisarPorWhatsapp !== "desligado" && `WhatsApp ao cliente ONE (${avisarPorWhatsapp})`,
    avisoNoChat !== "desligado" && `aviso no Google Chat (${avisoNoChat})`,
  ].filter(Boolean);

  if (!geral) {
    return { ok: "Desligado. Nada do que está nesta aba roda — a propagação do reajuste segue como sempre." };
  }
  return {
    ok: ligadas.length
      ? `Salvo. Ligado: ${ligadas.join(", ")}. A próxima conferência acontece em até 30 minutos, em horário comercial.`
      : "Salvo, mas nenhuma parte está ligada — o interruptor geral sozinho não faz nada.",
  };
}

/**
 * Cadastra (ou tira) o endereço do webhook do Google Chat do financeiro.
 *
 * ⚠ **O endereço é a credencial do espaço** (`key` e `token` na query): quem o
 * tem escreve lá. Por isso só o Proprietário mexe, ele é guardado CIFRADO, a tela
 * mostra só o final, e a auditoria registra a troca sem o endereço — a mesma
 * regra de toda credencial do painel.
 */
export async function salvarWebhookDoChat(
  _estado: EstadoRenovacao,
  formData: FormData,
): Promise<EstadoRenovacao> {
  const sessao = await exigirPapel(UserRole.OWNER);

  const atual = await db.integration.findUnique({
    where: { provider: IntegrationProvider.RENOVACAO },
    select: { config: true, enabled: true },
  });
  const gravada = (atual?.config && typeof atual.config === "object" ? atual.config : {}) as Record<
    string,
    unknown
  >;
  const lida = lerConfigRenovacao(gravada, atual?.enabled ?? false);

  const remover = formData.get("remover") === "on";
  const bruto = formData.get("webhook");
  const endereco = typeof bruto === "string" ? bruto.trim() : "";

  let config: Record<string, unknown>;
  let dica: string | null;
  if (remover) {
    if (lida.avisoNoChat === "ligado") {
      return { erro: "Desligue o aviso no Google Chat (acima) antes de tirar o endereço." };
    }
    config = { ...gravada };
    delete config.chatWebhook;
    dica = null;
  } else {
    if (!endereco) return { erro: "Cole o endereço do webhook do espaço." };
    const recusa = recusaDoWebhook(endereco);
    if (recusa) return { erro: recusa };
    const segredo = cifrar(endereco);
    config = { ...gravada, chatWebhook: segredo };
    dica = segredo.hint;
  }

  await db.integration.upsert({
    where: { provider: IntegrationProvider.RENOVACAO },
    update: { config: config as object },
    create: {
      provider: IntegrationProvider.RENOVACAO,
      label: "Renovação de contratos",
      config: config as object,
      enabled: false,
    },
  });

  await db.auditLog.create({
    data: {
      userId: sessao.user.id,
      action: "integration.renovacao.chat_webhook",
      entity: "Integration",
      entityId: IntegrationProvider.RENOVACAO,
      // Nunca o endereço: só se trocou ou tirou, e o final para conferência.
      diff: { acao: remover ? "removido" : "trocado", dica },
    },
  });

  revalidatePath("/integracoes");
  return {
    ok: remover
      ? "Endereço removido."
      : `Endereço salvo (${dica}). Use "Enviar teste" para conferir se a mensagem chega ao espaço.`,
  };
}

let ultimoTeste = 0;

/**
 * Manda uma mensagem de teste ao espaço — é o que prova o endereço de ponta a
 * ponta. No máximo uma por minuto.
 */
export async function testarAvisoNoChat(): Promise<EstadoRenovacao> {
  await exigirPapel(UserRole.ADMIN);

  if (Date.now() - ultimoTeste < 60_000) {
    return { erro: "Um teste por minuto. Espere um pouco e tente de novo." };
  }
  const endereco = await lerWebhookDoChat();
  if (!endereco) return { erro: "Nenhum endereço cadastrado ainda." };

  ultimoTeste = Date.now();
  const envio = await enviarAoGoogleChat(
    endereco,
    "✅ Teste do aviso de renovação do painel dos agentes da Seahub. Se esta mensagem chegou, o endereço está certo.",
  );
  if (envio.ok) return { ok: "Mensagem de teste enviada. Confira no espaço do Google Chat." };
  return {
    erro:
      envio.tipo === "incerto"
        ? `Não deu para confirmar: ${envio.detalhe}. Confira no espaço se a mensagem chegou.`
        : `O Google Chat não aceitou: ${envio.detalhe}.`,
  };
}

