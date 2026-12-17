/**
 * O gancho `dono` dos passos (conjunto `orcamentos`): o que o dono faria no painel entre duas mensagens
 * do cliente. Passa pelos mesmos módulos que o painel usa (`aprovarOrcamento`, que grava a mensagem
 * com o valor na conversa) e, para o prazo, pelo mesmo ajudante de teste que envelhece o orçamento.
 */
import type { Ambiente } from "../test/ajudantes/agenda.ts";
import { type Orcamentos, orcamentosDoBanco, vencerPrazo } from "../test/ajudantes/orcamentos.ts";
import type { ApoioDoDono, ContextoRoteiro } from "./tipos.ts";

/** O gancho não achou o que mexer ou o módulo recusou: a execução vira "erro_de_execucao:ErroDoGancho:codigo". */
export class ErroDoGancho extends Error {
  readonly codigo: string;
  constructor(codigo: string) {
    super(codigo);
    this.name = "ErroDoGancho";
    this.codigo = codigo;
  }
}

export const VALIDADE_PADRAO_DIAS = 7;

export function criarApoioDoDono(o: {
  readonly a: Ambiente;
  readonly orc: Orcamentos;
  readonly ctx: ContextoRoteiro;
}): ApoioDoDono {
  const { a, orc, ctx } = o;
  const extras = ctx.mundo.orcamentos;
  if (extras === undefined) {
    throw new ErroDoGancho("mundo_sem_orcamentos");
  }
  const empresa = ctx.mundo.empresa;
  const maisRecente = async (estado: string): Promise<string> => {
    const achados = (await orcamentosDoBanco(a, empresa)).filter((x) => x.estado === estado);
    const ultimo = achados.at(-1);
    if (ultimo === undefined) {
      throw new ErroDoGancho(`sem_orcamento_${estado}`);
    }
    return ultimo.id;
  };
  return {
    ctx,
    aprovar: async ({ valorCentavos, validadeDias }) => {
      const id = await maisRecente("esperando_dono");
      const r = await orc.painel.aprovarOrcamento(empresa, id, extras.contaDoDono, {
        valorCentavos,
        validadeDias: validadeDias ?? VALIDADE_PADRAO_DIAS,
      });
      if (!r.ok) {
        throw new ErroDoGancho(`aprovacao_recusada_${r.motivo}`);
      }
    },
    vencer: async () => {
      await vencerPrazo(a, empresa, await maisRecente("enviado"));
    },
  };
}
