import { comCanalDeAuditoria } from "../../src/db/canal-auditoria.ts";
import { criarMudancasConfig, type ResultadoAplicar } from "../../src/db/mudancas-config.ts";
import { ATOR_SECRETARIA } from "../../src/dominio/atores.ts";
import type { ContaId } from "../../src/dominio/conta-id.ts";
import type { EmpresaId } from "../../src/dominio/empresa-id.ts";
import type { ItemMudanca, TipoMudanca } from "../../src/dominio/mudancas.ts";
import { type Ambiente, cifradoDeTeste, comoDonoAtor, prepararCifra } from "./agenda.ts";
import { modoDonoDe } from "./modo-dono.ts";
import { CONTEXTO_TESTE, MODELO_HAIKU, VERSAO_PROMPT_TESTE } from "./secretaria.ts";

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
