/** Peças comuns dos roteiros. */
import type { DiaDaSuite } from "../datas.ts";
import type { AgendamentoLido, ResultadoDoRoteiro } from "../tipos.ts";
import { confirmadosDoCliente, usouFerramenta } from "../verificacao.ts";

export const SIM_MARCAR = "Sim, pode marcar.";

/** O pedido completo de um corte com a Ju (traz tudo o que a secretária precisa). */
export function pedirCorteComJu(d: DiaDaSuite, hora: string, nome: string): string {
  const h = hora.replace(/^0/, "").replace(":00", "h").replace(":", "h");
  return `Oi! Meu nome é ${nome}. Quero marcar um corte de cabelo com a Ju, ${d.rotulo}, às ${h}.`;
}

/** Cada falha é um código curto; nunca o texto da conversa. */
export class Falhas {
  readonly lista: string[] = [];
  se(condicao: boolean, motivo: string): this {
    if (condicao) {
      this.lista.push(motivo);
    }
    return this;
  }
}

/** O agendamento de corte do cliente que a verificação espera achar (uma linha só). */
export function acharDoCliente(
  r: ResultadoDoRoteiro,
  filtro: (a: AgendamentoLido) => boolean,
): AgendamentoLido | undefined {
  return confirmadosDoCliente(r).find(filtro);
}

export function chamouDono(r: ResultadoDoRoteiro): boolean {
  return r.conversa?.estado === "precisa_do_dono" || usouFerramenta(r, ["chamar_dono"]);
}
