"use client";

import { useActionState } from "react";
import { salvarConfigExtras, type EstadoExtras } from "@/server/actions/extras";
import { Aviso, Button, Field, Input, Select, Textarea } from "@/components/ui";

export type ValoresExtras = {
  modo: "sombra" | "ligado";
  listaId: string;
  etiqueta: string;
  prestadores: string;
  feriadosLocais: string;
  produtosDeTaxa: string;
  diasParaTras: string;
  manutencaoModo: "desligado" | "sombra" | "ligado";
  manutencaoSolicitantes: string;
};

export function ExtrasConfigForm({
  valores,
  habilitada,
  somenteLeitura,
}: {
  valores: ValoresExtras;
  habilitada: boolean;
  somenteLeitura: boolean;
}) {
  const [estado, salvar, salvando] = useActionState<EstadoExtras, FormData>(salvarConfigExtras, {});

  return (
    <form action={salvar} className="space-y-5">
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          name="enabled"
          defaultChecked={habilitada}
          disabled={somenteLeitura}
          className="size-4 accent-accent"
        />
        Pré-verificação ligada
      </label>

      <Field
        label="Modo"
        hint="Em sombra, a rodada confere tudo e registra o que faria, sem mexer nas tarefas. Ligado põe a etiqueta e comenta."
      >
        <Select name="modo" defaultValue={valores.modo} disabled={somenteLeitura}>
          <option value="sombra">Sombra — só registra</option>
          <option value="ligado">Ligado — etiqueta e comentário na tarefa</option>
        </Select>
      </Field>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Etiqueta do pedido que passou" hint="Precisa existir no espaço do ClickUp antes de ligar.">
          <Input name="etiqueta" defaultValue={valores.etiqueta} disabled={somenteLeitura} />
        </Field>
        <Field label="Lista do ClickUp" hint="💳 Atividades financeiro, onde o formulário cria os pedidos.">
          <Input name="listaId" inputMode="numeric" defaultValue={valores.listaId} disabled={somenteLeitura} />
        </Field>
        <Field label="Dias para trás" hint="Até onde a rodada olha nas tarefas da lista.">
          <Input name="diasParaTras" inputMode="numeric" defaultValue={valores.diasParaTras} disabled={somenteLeitura} />
        </Field>
        <Field label="Produtos de taxa no Conexa" hint="Os ids, separados por vírgula: noite e sábado, e domingo, nas duas empresas.">
          <Input name="produtosDeTaxa" defaultValue={valores.produtosDeTaxa} disabled={somenteLeitura} />
        </Field>
      </div>

      <Field
        label="Quem pode fazer extra"
        hint="Um nome por linha. Vazia, ninguém é recusado por não estar nela. O pedido é casado pelo primeiro nome (e pelo sobrenome, se dois tiverem o mesmo)."
      >
        <Textarea name="prestadores" rows={6} defaultValue={valores.prestadores} disabled={somenteLeitura} />
      </Field>

      <Field
        label="Feriados de Natal e do RN (e outros)"
        hint='Os nacionais já contam. Um por linha: dd/mm (todo ano), dd/mm/aaaa (só naquele ano), "carnaval" ou "corpus christi". Feriado paga como domingo.'
      >
        <Textarea name="feriadosLocais" rows={4} defaultValue={valores.feriadosLocais} disabled={somenteLeitura} />
      </Field>

      <div className="space-y-4 border-t border-line pt-5">
        <h3 className="text-sm font-medium">Extras da manutenção</h3>
        <p className="text-sm text-muted">
          O pedido que quem cuida da manutenção cria para a equipe dele (título com o nome de quem
          fez, “Extra dia …” na descrição) é conferido depois que ele põe a etiqueta “verificado”: a
          data, o serviço descrito, os anexos e o mesmo trabalhador pedido duas vezes para o mesmo
          dia. Sem Conexa.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Modo"
            hint="Separado do extra de reserva. Em sombra, registra o que faria sem mexer nas tarefas."
          >
            <Select name="manutencaoModo" defaultValue={valores.manutencaoModo} disabled={somenteLeitura}>
              <option value="desligado">Desligado — fica fora do escopo, como antes</option>
              <option value="sombra">Sombra — só registra</option>
              <option value="ligado">Ligado — etiqueta e comentário na tarefa</option>
            </Select>
          </Field>
          <Field
            label="Quem pede os extras da manutenção"
            hint="Um nome por linha, como está no ClickUp. Vale quem criou a tarefa ou é responsável por ela."
          >
            <Textarea
              name="manutencaoSolicitantes"
              rows={2}
              defaultValue={valores.manutencaoSolicitantes}
              disabled={somenteLeitura}
            />
          </Field>
        </div>
      </div>

      {estado.erro ? <Aviso tone="danger">{estado.erro}</Aviso> : null}
      {estado.ok ? <Aviso tone="success">{estado.ok}</Aviso> : null}

      {!somenteLeitura ? (
        <Button size="sm" disabled={salvando}>
          {salvando ? "Salvando…" : "Salvar"}
        </Button>
      ) : null}
    </form>
  );
}
