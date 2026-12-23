import { comCanalDeAuditoria } from "../../src/db/canal-auditoria.ts";
import { obterCofre } from "../../src/db/chaves.ts";
import { criarMudancasConfig, type ResultadoAplicar } from "../../src/db/mudancas-config.ts";
import { criarRespostas, type Respostas } from "../../src/db/respostas.ts";
import { criarSecretariaConversas, type Vez } from "../../src/db/secretaria-conversas.ts";
import { ATOR_SECRETARIA } from "../../src/dominio/atores.ts";
import type { ContaId } from "../../src/dominio/conta-id.ts";
import type { EmpresaId } from "../../src/dominio/empresa-id.ts";
import type { ItemMudanca, TipoMudanca } from "../../src/dominio/mudancas.ts";
import type { ContextoConversa } from "../../src/dominio/secretaria.ts";
import {
  type Ambiente,
  cifradoDeTeste,
  comoDonoAtor,
  decifradoDeTeste,
  prepararCifra,
} from "./agenda.ts";
import { modoDonoDe } from "./modo-dono.ts";
import { CONTEXTO_TESTE, lerComoDono, MODELO_HAIKU, VERSAO_PROMPT_TESTE } from "./secretaria.ts";

/**
 * Ferramentas das respostas guardadas (PR A, etapa 1). Semeiam linhas como dono do banco, com a
 * conta dada como ator (o gatilho de ator de pessoa vale), e aplicam mudanças pelo caminho do
 * `mudancas-config` (uma ação de origem em `executando`, como `mudancas.ts` faz).
 */

export interface OpcoesResposta {
  readonly pergunta: string;
  readonly texto: string;
  readonly ativa?: boolean;
}

/** Semeia uma resposta guardada, criada pela conta. Devolve o id. */
export async function semearResposta(
  a: Ambiente,
  empresa: EmpresaId,
  conta: ContaId,
  o: OpcoesResposta,
): Promise<string> {
  return comoDonoAtor(a.dono, empresa, conta, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO public.respostas_guardadas (empresa_id, pergunta, texto, ativa, criada_por)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [empresa, o.pergunta, o.texto, o.ativa ?? true, conta],
    );
    return String(rows[0]?.id);
  });
}

/** Semeia uma pergunta ao dono sobre a conversa (como a secretária; pergunta cifrada). Devolve o id. */
export async function semearPergunta(
  a: Ambiente,
  conversa: { readonly empresa: EmpresaId; readonly id: string },
  texto: string,
): Promise<string> {
  await prepararCifra(conversa.empresa);
  return comoDonoAtor(a.dono, conversa.empresa, ATOR_SECRETARIA, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO public.perguntas_ao_dono
         (empresa_id, conversa_id, telefone_indice, pergunta)
       SELECT $1, c.id, c.telefone_indice, $3
         FROM public.conversas c WHERE c.empresa_id = $1 AND c.id = $2
       RETURNING id`,
      [
        conversa.empresa,
        conversa.id,
        cifradoDeTeste(conversa.empresa, "perguntas_ao_dono.pergunta", texto),
      ],
    );
    return String(rows[0]?.id);
  });
}

/** Uma conversa do dono (a ação de origem de uma mudança precisa dela). */
async function conversaDoDono(a: Ambiente, empresa: EmpresaId, conta: ContaId): Promise<string> {
  const r = await modoDonoDe(a).conversas.abrirOuAcharConversaDono({
    empresaId: empresa,
    contaId: conta,
    canal: "simulador",
    modeloInicial: MODELO_HAIKU,
    contextoEmpresa: CONTEXTO_TESTE,
    versaoPrompt: VERSAO_PROMPT_TESTE,
  });
  if (!r.ok) {
    throw new Error(`abertura recusada: ${r.motivo}`);
  }
  return r.conversa.id;
}

let sequenciaDeAcao = 0;

/** Aplica uma mudança de respostas como o Modo Dono (canal `modo_dono`) e devolve o resultado. */
export async function aplicarRespostas(
  a: Ambiente,
  o: {
    readonly empresa: EmpresaId;
    readonly conta: ContaId;
    readonly tipo: TipoMudanca;
    readonly itens: readonly ItemMudanca[];
    readonly resumo?: string;
  },
): Promise<ResultadoAplicar> {
  await prepararCifra(o.empresa);
  const conversa = await conversaDoDono(a, o.empresa, o.conta);
  sequenciaDeAcao += 1;
  const seq = 200_000 + sequenciaDeAcao;
  const acao = await comoDonoAtor(a.dono, o.empresa, o.conta, async (c) => {
    await c.query(
      `UPDATE public.acoes_dono SET estado = 'interrompida', resolvida_em = now()
        WHERE conversa_dono_id = $1 AND estado IN ('aberta', 'executando')`,
      [conversa],
    );
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO public.acoes_dono
         (empresa_id, conversa_dono_id, conta_id, tipo, dados, resumo, seq_resumo)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [
        o.empresa,
        conversa,
        o.conta,
        o.tipo,
        cifradoDeTeste(o.empresa, "acoes_dono.dados", `{"tipo":"${o.tipo}"}`),
        cifradoDeTeste(o.empresa, "acoes_dono.resumo", "resumo de teste da ação"),
        seq,
      ],
    );
    const id = String(rows[0]?.id);
    await c.query("UPDATE public.acoes_dono SET estado = 'executando' WHERE id = $1", [id]);
    return id;
  });
  const mudancas = criarMudancasConfig({ comEmpresa: a.comEmpresa });
  return comCanalDeAuditoria("modo_dono", () =>
    a.comEmpresa(
      o.empresa,
      (tx) =>
        mudancas.aplicar(tx, {
          empresaId: o.empresa,
          contaId: o.conta,
          acaoId: acao,
          tipo: o.tipo,
          itens: [...o.itens],
          resumo: o.resumo ?? "Resposta guardada de teste",
        }),
      { atorId: o.conta },
    ),
  );
}

/** Quantas letras a lista de respostas ocupa agora (como o banco conta). */
export async function tamanhoNoBanco(a: Ambiente, empresa: EmpresaId): Promise<number> {
  return comoDonoAtor(a.dono, empresa, ATOR_SECRETARIA, async (c) => {
    const { rows } = await c.query<{ t: number }>("SELECT app.tamanho_das_respostas() AS t");
    return rows[0]?.t ?? -1;
  });
}

/** Lê uma resposta como dono do banco (com a empresa no contexto); `null` se não existe. */
export async function lerResposta(
  a: Ambiente,
  empresa: EmpresaId,
  id: string,
): Promise<{
  pergunta: string;
  texto: string;
  ativa: boolean;
  alterada_por: string | null;
} | null> {
  return comoDonoAtor(a.dono, empresa, ATOR_SECRETARIA, async (c) => {
    const { rows } = await c.query<{
      pergunta: string;
      texto: string;
      ativa: boolean;
      alterada_por: string | null;
    }>(
      "SELECT pergunta, texto, ativa, alterada_por FROM public.respostas_guardadas WHERE id = $1",
      [id],
    );
    return rows[0] ?? null;
  });
}

/** Quantas linhas uma tabela tem na empresa (contagem como dono; `sql` é o SELECT count). */
export async function contarComoDono(
  a: Ambiente,
  empresa: EmpresaId,
  sql: string,
): Promise<number> {
  return comoDonoAtor(a.dono, empresa, ATOR_SECRETARIA, async (c) => {
    const { rows } = await c.query<{ n: number }>(sql);
    return rows[0]?.n ?? 0;
  });
}

// ---------------------------------------------------------------------------------------------
// Etapa 2 (entrega e perguntas): ferramentas do painel e da secretária, e leituras como dono.
// ---------------------------------------------------------------------------------------------

/** Quanto uma entrada da lista ocupa no máximo: pergunta de 200, texto de 600 e 26 de formato. */
export const ENTRADA_MAX_LETRAS = 826;

/** As respostas do módulo, com o cofre de sempre (o mesmo de `prepararCifra`). */
export function respostasDe(a: Ambiente): Respostas {
  return criarRespostas({ comEmpresa: a.comEmpresa, cofre: obterCofre() });
}

/** Pega a vez do turno da conversa, como a secretária pegaria (falha se já está com outro). */
export async function pegarVezDe(
  a: Ambiente,
  empresa: EmpresaId,
  conversaId: string,
): Promise<Vez> {
  const s = criarSecretariaConversas({ comEmpresa: a.comEmpresa, cofre: obterCofre() });
  const vez = await s.pegarVez(empresa, conversaId);
  if (vez === null) {
    throw new Error("a vez não pegou no teste");
  }
  return vez;
}

/** O contexto de uma conversa, com o índice de telefone lido do banco (nunca inventado). */
export async function contextoDe(
  a: Ambiente,
  empresa: EmpresaId,
  conversaId: string,
): Promise<ContextoConversa> {
  const rows = await lerComoDono<{ telefone_indice: Buffer }>(
    a,
    empresa,
    "SELECT telefone_indice FROM public.conversas WHERE empresa_id = $1 AND id = $2",
    [empresa, conversaId],
  );
  const linha = rows[0];
  if (linha === undefined) {
    throw new Error("conversa do teste não existe");
  }
  return {
    empresaId: empresa,
    conversaId,
    telefoneIndice: linha.telefone_indice,
    clienteId: null,
  };
}

export type LinhaDaPergunta = {
  readonly estado: string;
  readonly guardou: boolean | null;
  readonly resposta_id: string | null;
  readonly entregue_conversa_id: string | null;
  readonly entregue_seq: number | null;
  readonly decidida_por: string | null;
  readonly decidida_em: Date | null;
};

/** A pergunta como o dono do banco a vê (sem decifrar), ou `null` se não existe. */
export async function lerPergunta(
  a: Ambiente,
  empresa: EmpresaId,
  id: string,
): Promise<LinhaDaPergunta | null> {
  const rows = await lerComoDono<LinhaDaPergunta>(
    a,
    empresa,
    `SELECT estado, guardou, resposta_id, entregue_conversa_id, entregue_seq, decidida_por,
            decidida_em
       FROM public.perguntas_ao_dono WHERE id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

/** Todas as mensagens de uma conversa, com o texto decifrado (a empresa precisa ter cifra). */
export async function mensagensDe(
  a: Ambiente,
  empresa: EmpresaId,
  conversaId: string,
): Promise<{ seq: number; autor: string; texto: string }[]> {
  return comoDonoAtor(a.dono, empresa, ATOR_SECRETARIA, async (c) => {
    const { rows } = await c.query<{ seq: number; autor: string; texto: Buffer }>(
      "SELECT seq, autor, texto FROM public.mensagens WHERE conversa_id = $1 ORDER BY seq",
      [conversaId],
    );
    return rows.map((r) => ({
      seq: r.seq,
      autor: r.autor,
      texto: decifradoDeTeste(empresa, "mensagens.texto", r.texto),
    }));
  });
}

/** Põe a conversa em `precisa_do_dono` (calada, R8), como o dono faz pela tela. */
export async function calar(a: Ambiente, empresa: EmpresaId, conversaId: string): Promise<void> {
  await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
    c.query(
      "UPDATE public.conversas SET estado = 'precisa_do_dono', motivo_dono = 'outro' WHERE id = $1",
      [conversaId],
    ),
  );
}

/** A hora que o banco gravou na resposta (criação ou última alteração), para medir o corte. */
export async function instanteDaResposta(
  a: Ambiente,
  empresa: EmpresaId,
  id: string,
): Promise<Date> {
  const rows = await lerComoDono<{ t: Date }>(
    a,
    empresa,
    "SELECT coalesce(alterada_em, criada_em) AS t FROM public.respostas_guardadas WHERE id = $1",
    [id],
  );
  return rows[0]?.t ?? new Date(0);
}

/** A hora que o banco gravou na decisão da pergunta. */
export async function instanteDaDecisao(
  a: Ambiente,
  empresa: EmpresaId,
  id: string,
): Promise<Date> {
  const rows = await lerComoDono<{ t: Date }>(
    a,
    empresa,
    "SELECT decidida_em AS t FROM public.perguntas_ao_dono WHERE id = $1",
    [id],
  );
  return rows[0]?.t ?? new Date(0);
}

/**
 * Enche a lista de respostas ativas até exatamente `alvo` letras (como o banco conta), com entradas
 * de até 826 letras. Confere o total no fim.
 */
export async function encherAte(
  a: Ambiente,
  empresa: EmpresaId,
  conta: ContaId,
  alvo: number,
): Promise<void> {
  let restante = alvo;
  while (restante > 0) {
    const f = Math.min(ENTRADA_MAX_LETRAS, restante);
    if (f < 28) {
      throw new Error("sobra que não cabe numa entrada");
    }
    const texto = Math.min(600, f - 27);
    const pergunta = f - 26 - texto;
    await semearResposta(a, empresa, conta, {
      pergunta: "p".repeat(pergunta),
      texto: "t".repeat(texto),
    });
    restante -= f;
  }
  const total = await tamanhoNoBanco(a, empresa);
  if (total !== alvo) {
    throw new Error(`a lista ficou com ${total} letras, e não com ${alvo}`);
  }
}

/**
 * Faz a resposta parecer criada (e, se já foi alterada, alterada) `segundos` antes, para testar o
 * corte por instante. Desliga só o gatilho de validação, como `envelhecerVez` faz na secretária.
 */
export async function envelhecerResposta(
  a: Ambiente,
  empresa: EmpresaId,
  conta: ContaId,
  id: string,
  segundos: number,
): Promise<void> {
  await comoDonoAtor(a.dono, empresa, conta, async (c) => {
    await c.query(
      "ALTER TABLE public.respostas_guardadas DISABLE TRIGGER respostas_guardadas_2_valida",
    );
    await c.query(
      `UPDATE public.respostas_guardadas
          SET criada_em = criada_em - make_interval(secs => $2::int),
              alterada_em = CASE WHEN alterada_em IS NULL THEN NULL
                                 ELSE alterada_em - make_interval(secs => $2::int) END
        WHERE id = $1`,
      [id, segundos],
    );
    await c.query(
      "ALTER TABLE public.respostas_guardadas ENABLE TRIGGER respostas_guardadas_2_valida",
    );
  });
}
