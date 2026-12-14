"use server";

import { revalidatePath } from "next/cache";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { exigirPapel } from "@/server/auth-guard";
import { IntegrationProvider, UserRole } from "@/generated/prisma/enums";
import { configDoFormulario, lerConfigExtras } from "@/server/extras/config";

export type EstadoExtras = { ok?: string; erro?: string };

/**
 * Config e liga/desliga da pré-verificação dos extras, gravados juntos. Em
 * `ligado` o sistema escreve nas tarefas do financeiro (etiqueta e comentário):
 * fica na auditoria quem ligou e em que modo. A auditoria guarda QUANTOS
 * prestadores, não a lista.
 */
export async function salvarConfigExtras(
  _estado: EstadoExtras,
  formData: FormData,
): Promise<EstadoExtras> {
  const sessao = await exigirPapel(UserRole.ADMIN);

  const gravada = await db.integration.findUnique({
    where: { provider: IntegrationProvider.EXTRAS },
    select: { config: true },
  });
  const lido = configDoFormulario((campo) => {
    const valor = formData.get(campo);
    return typeof valor === "string" ? valor : null;
  }, lerConfigExtras(gravada?.config));
  if ("erro" in lido) return { erro: lido.erro };

  const ligada = formData.get("enabled") === "on";
  const config = lido.config as unknown as Prisma.InputJsonValue;

  await db.integration.upsert({
    where: { provider: IntegrationProvider.EXTRAS },
    update: { enabled: ligada, config },
    create: {
      provider: IntegrationProvider.EXTRAS,
      label: "Pré-verificação de extras",
      config,
      enabled: ligada,
    },
  });

  await db.auditLog.create({
    data: {
      userId: sessao.user.id,
      action: "integration.extras.updated",
      entity: "Integration",
      entityId: IntegrationProvider.EXTRAS,
      diff: {
        enabled: ligada,
        modo: lido.config.modo,
        prestadores: lido.config.prestadores.length,
        feriadosLocais: lido.config.feriadosLocais,
        manutencao: lido.config.manutencao,
      },
    },
  });

  revalidatePath("/integracoes");
  if (!ligada) return { ok: "Desligada. Nenhum pedido é conferido." };
  const manutencao =
    lido.config.manutencao.modo === "ligado"
      ? " Extras da manutenção: ligados, com etiqueta e comentário."
      : lido.config.manutencao.modo === "sombra"
        ? " Extras da manutenção: em sombra, só registra."
        : " Extras da manutenção: desligados.";
  return {
    ok:
      (lido.config.modo === "ligado"
        ? `Ligada. O pedido que passar ganha a etiqueta "${lido.config.etiqueta}" e um comentário com as provas.`
        : "Ligada em modo sombra: a rodada confere e registra o que faria, sem mexer nas tarefas.") + manutencao,
  };
}
