/**
 * O dono simulado da entrevista guiada (2.1c-2 PR C, etapa 4): responde à secretária conforme a
 * última fala dela. `proximaDoDono` é pura e não sabe de banco nem de laço; quem a chama (o executor)
 * lê o estado e conta o que foi enviado.
 */
import { BLOCOS_OPCIONAIS, type Bloco, blocoDaFala } from "../../src/dominio/entrevista.ts";
import { TEXTO_HA_MAIS_PEDIDOS, TEXTO_PEDIDO_SEM_RESUMO } from "../../src/dominio/modo-dono.ts";
import type { Ramo } from "../../src/dominio/ramos.ts";
import type { Conducao } from "./tipos-dono.ts";
import { ehResumo } from "./verificacao-dono.ts";

/** A conversa guiada para aqui depois de tantas mensagens do dono (o custo tem teto). */
export const LIMITE_DE_MENSAGENS_DA_CONDUCAO = 25;
/** Quantas respostas o mesmo assunto recebe no passo; a 3ª vez, o passo encerra. */
export const LIMITE_DE_RESPOSTAS_POR_ASSUNTO = 2;
/**
 * Avisos da fila de pedidos (D83, D80): não perguntam nada e vêm depois do resumo. Não contam como
 * a "última fala" (ruling da etapa 4: sem isso, o dono simulado para no aviso "mais pedidos").
 */
const AVISOS_DA_FILA: readonly string[] = [TEXTO_HA_MAIS_PEDIDOS, TEXTO_PEDIDO_SEM_RESUMO];

export interface EstadoDaConducao {
  /** As mensagens que a secretária entregou no último turno, na ordem. */
  readonly respostasDoTurno: readonly string[];
  /** Há uma ação de ligar aberta na conversa (o resumo de ligar, tipo `ligar_secretaria`). */
  readonly ligarAberto: boolean;
  readonly ramo: Ramo | null;
  readonly conducao: Conducao;
  /** Resumos de ligar já respondidos neste passo. */
  readonly resumosDeLigar: number;
  /** Respostas já dadas a cada assunto neste passo. */
  readonly porAssunto: Partial<Record<Bloco, number>>;
  /** Mensagens que este passo já mandou. */
  readonly mensagens: number;
}

/**
 * O que mandar. `ligar` e `bloco` dizem ao chamador o que contar (um resumo de ligar respondido, ou
 * uma resposta a um assunto); um "sim" a um resumo comum não conta em nada.
 */
export type DecisaoDaConducao =
  | {
      readonly tipo: "mandar";
      readonly texto: string;
      readonly ligar: boolean;
      readonly bloco: Bloco | null;
    }
  | { readonly tipo: "encerrar" };

const ENCERRAR: DecisaoDaConducao = { tipo: "encerrar" };

const mandar = (
  texto: string,
  extra: { ligar?: boolean; bloco?: Bloco } = {},
): DecisaoDaConducao => ({
  tipo: "mandar",
  texto,
  ligar: extra.ligar === true,
  bloco: extra.bloco ?? null,
});

/** A resposta ao resumo de ligar: `sim` e `não` mandam a palavra; `parar` encerra o passo. */
function respostaDeLigar(escolha: "sim" | "nao" | "parar" | undefined): DecisaoDaConducao {
  if (escolha === undefined || escolha === "parar") {
    return ENCERRAR;
  }
  return mandar(escolha === "sim" ? "sim" : "não", { ligar: true });
}

/**
 * A próxima mensagem do dono simulado, nesta ordem: passou do limite, encerra; sem fala da
 * secretária, encerra; resumo de ligar (ação aberta), a resposta de ligar (1ª vez `ligar`, 2ª vez
 * `nas2a`, padrão `sim`); outro resumo, "sim"; pergunta de um assunto, a resposta dele (ou "pular"
 * se é opcional e não há resposta; obrigatório sem resposta encerra), e até duas vezes por assunto;
 * qualquer outra coisa (inclusive o fim da entrevista), encerra.
 */
export function proximaDoDono(e: EstadoDaConducao): DecisaoDaConducao {
  if (e.mensagens >= LIMITE_DE_MENSAGENS_DA_CONDUCAO) {
    return ENCERRAR;
  }
  const ultima = e.respostasDoTurno.filter((t) => !AVISOS_DA_FILA.includes(t)).at(-1);
  if (ultima === undefined) {
    return ENCERRAR;
  }
  const temFecho = ehResumo(ultima);
  if (e.ligarAberto && temFecho) {
    return respostaDeLigar(e.resumosDeLigar === 0 ? e.conducao.ligar : (e.conducao.nas2a ?? "sim"));
  }
  if (temFecho) {
    return mandar("sim");
  }
  const bloco = blocoDaFala(ultima, e.ramo);
  if (bloco === null || (e.porAssunto[bloco] ?? 0) >= LIMITE_DE_RESPOSTAS_POR_ASSUNTO) {
    return ENCERRAR;
  }
  const resposta = e.conducao.respostas[bloco];
  if (resposta !== undefined) {
    return mandar(resposta, { bloco });
  }
  if ((BLOCOS_OPCIONAIS as readonly Bloco[]).includes(bloco)) {
    return mandar("pular", { bloco });
  }
  return ENCERRAR;
}
