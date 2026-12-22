import { comCanalDeAuditoria } from "../../src/db/canal-auditoria.ts";
import { criarMudancasConfig } from "../../src/db/mudancas-config.ts";
import type { ContaId } from "../../src/dominio/conta-id.ts";
import type { EmpresaId } from "../../src/dominio/empresa-id.ts";
import type { ItemMudanca, TipoMudanca } from "../../src/dominio/mudancas.ts";
import { type Ambiente, cifradoDeTeste, comoDonoAtor, prepararCifra } from "./agenda.ts";
import { comoDono } from "./banco.ts";
import { modoDonoDe } from "./modo-dono.ts";
import { CONTEXTO_TESTE, MODELO_HAIKU, VERSAO_PROMPT_TESTE } from "./secretaria.ts";

/**
 * Ferramentas dos testes de avisos e do histórico (fatia 2.1c-1, PR B). Semeiam mudanças pelo
 * caminho dos testes da PR A (4.0): a ação de origem gravada direto em `acoes_dono` e `aplicar` no
 * canal `modo_dono`, como `aplicarNa` em `mudancas-config.test.ts`.
 */

export interface OpcoesSemearMudanca {
  readonly empresa: EmpresaId;
  readonly conta: ContaId;
  readonly tipo: TipoMudanca;
  readonly itens: readonly ItemMudanca[];
  readonly resumo?: string;
}

let sequencia = 0;

/** Item padrão de dinheiro: o preço do serviço, de 5000 para 5500 centavos. */
export function precoItem(id: string, antes = 5000, depois = 5500, nome = "Corte"): ItemMudanca {
  return {
    alvo: "servico",
    id,
    nome,
    antes: { precoCentavos: antes },
    depois: { precoCentavos: depois },
  };
}

/** Uma conversa do dono no simulador, criada ou achada pelos módulos (como `abrirConversaDono`). */
async function conversaDo(a: Ambiente, empresa: EmpresaId, conta: ContaId): Promise<string> {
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

/** Ação de origem em `executando` (o "sim" de D17), gravada direto no formato de `prepararMudanca`. */
async function acaoDeOrigem(
  a: Ambiente,
  empresa: EmpresaId,
  conta: ContaId,
  tipo: TipoMudanca,
  conversa: string,
): Promise<string> {
  sequencia += 1;
  const seq = sequencia;
  return comoDonoAtor(a.dono, empresa, conta, async (c) => {
    await c.query(
      `UPDATE public.acoes_dono SET estado = 'descartada', resolvida_em = now()
        WHERE conversa_dono_id = $1 AND estado = 'aberta'`,
      [conversa],
    );
    await c.query(
      `UPDATE public.acoes_dono SET estado = 'interrompida', resolvida_em = now()
        WHERE conversa_dono_id = $1 AND estado = 'executando'`,
      [conversa],
    );
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO public.acoes_dono
         (empresa_id, conversa_dono_id, conta_id, tipo, dados, resumo, seq_resumo)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [
        empresa,
        conversa,
        conta,
        tipo,
        cifradoDeTeste(empresa, "acoes_dono.dados", `{"tipo":"${tipo}"}`),
        cifradoDeTeste(empresa, "acoes_dono.resumo", "resumo de teste da ação"),
        seq,
      ],
    );
    const id = String(rows[0]?.id);
    await c.query("UPDATE public.acoes_dono SET estado = 'executando' WHERE id = $1", [id]);
    return id;
  });
}

/**
 * Semeia uma mudança pelo caminho do Modo Dono (ação `executando`, `aplicar` no canal `modo_dono`).
 * Devolve o id da mudança; lança se `aplicar` recusar. Mudança de dinheiro cria um aviso por dono.
 */
export async function semearMudanca(a: Ambiente, o: OpcoesSemearMudanca): Promise<string> {
  await prepararCifra(o.empresa);
  const conversa = await conversaDo(a, o.empresa, o.conta);
  const acao = await acaoDeOrigem(a, o.empresa, o.conta, o.tipo, conversa);
  const mudancas = criarMudancasConfig({ comEmpresa: a.comEmpresa });
  const r = await comCanalDeAuditoria("modo_dono", () =>
    a.comEmpresa(
      o.empresa,
      (tx) =>
        mudancas.aplicar(tx, {
          empresaId: o.empresa,
          contaId: o.conta,
          acaoId: acao,
          tipo: o.tipo,
          itens: [...o.itens],
          resumo: o.resumo ?? "Corte: preço de R$ 50,00 para R$ 55,00",
        }),
      { atorId: o.conta },
    ),
  );
  if (!r.ok) {
    throw new Error(`aplicar recusado: ${r.motivo}`);
  }
  return r.mudancaId;
}

/**
 * Semeia `quantidade` mudanças no MESMO instante (gravadas como o dono do banco numa transação, com
 * o gatilho de validação desligado, como MP-L1). Para as páginas e o cursor (HW-16, HW-17).
 */
export async function semearMudancasNoMesmoInstante(
  a: Ambiente,
  o: { empresa: EmpresaId; conta: ContaId; quantidade: number; autorNome?: string },
): Promise<string[]> {
  await prepararCifra(o.empresa);
  const conversa = await conversaDo(a, o.empresa, o.conta);
  const ids: string[] = [];
  await comoDonoAtor(a.dono, o.empresa, o.conta, async (c) => {
    await c.query("ALTER TABLE public.mudancas_config DISABLE TRIGGER mudancas_config_2_valida");
    for (let i = 1; i <= o.quantidade; i += 1) {
      await c.query(
        `UPDATE public.acoes_dono SET estado = 'interrompida', resolvida_em = now()
          WHERE conversa_dono_id = $1 AND estado = 'executando'`,
        [conversa],
      );
      sequencia += 1;
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO public.acoes_dono (empresa_id, conversa_dono_id, conta_id, tipo, dados, resumo, seq_resumo)
         VALUES ($1, $2, $3, 'mudar_atendimento', $4, $5, $6) RETURNING id`,
        [
          o.empresa,
          conversa,
          o.conta,
          cifradoDeTeste(o.empresa, "acoes_dono.dados", "{}"),
          cifradoDeTeste(o.empresa, "acoes_dono.resumo", "Endereço"),
          100_000 + sequencia,
        ],
      );
      const acao = String(rows[0]?.id);
      await c.query("UPDATE public.acoes_dono SET estado = 'executando' WHERE id = $1", [acao]);
      const m = await c.query<{ id: string }>(
        `INSERT INTO public.mudancas_config
           (empresa_id, origem, acao_id, conta_id, autor_nome, tipo, itens, dinheiro, resumo, criado_em)
         VALUES ($1, 'modo_dono', $2, $3, $4, 'mudar_atendimento', $5::jsonb, false, $6,
                 date_trunc('milliseconds', now()))
         RETURNING id`,
        [
          o.empresa,
          acao,
          o.conta,
          o.autorNome ?? "Dona Ju",
          JSON.stringify([
            {
              alvo: "empresa",
              antes: { endereco: i === 1 ? null : `Rua ${i - 1}` },
              depois: { endereco: `Rua ${i}` },
            },
          ]),
          `Endereço: Rua ${i}`,
        ],
      );
      ids.push(String(m.rows[0]?.id));
    }
    await c.query("ALTER TABLE public.mudancas_config ENABLE TRIGGER mudancas_config_2_valida");
  });
  return ids;
}

/** Avisos de e-mail de uma empresa, lidos como dono do banco (com a empresa no contexto). */
export async function avisosDe(
  a: Ambiente,
  empresa: EmpresaId,
): Promise<
  Array<{
    id: string;
    mudanca_id: string;
    conta_id: string;
    estado: string;
    tentativas: number;
    proxima_em: Date;
    enviado_em: Date | null;
    erro: string | null;
  }>
> {
  return comoDono(a.dono, empresa, async (c) => {
    const { rows } = await c.query(
      `SELECT id, mudanca_id, conta_id, estado, tentativas, proxima_em, enviado_em, erro
         FROM public.avisos_email ORDER BY criado_em, id`,
    );
    return rows;
  });
}
