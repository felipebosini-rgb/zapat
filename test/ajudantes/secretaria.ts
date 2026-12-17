import { type Cofre, obterCofre } from "../../src/db/chaves.ts";
import { acharOuCriarCliente } from "../../src/db/clientes.ts";
import {
  criarSecretariaAgenda,
  type ResultadoConfirmacao,
  type ResultadoProposta,
  type SecretariaAgenda,
} from "../../src/db/secretaria-agenda.ts";
import { criarSecretariaConfig, type SecretariaConfig } from "../../src/db/secretaria-config.ts";
import {
  type Conversa,
  contextoDe,
  criarSecretariaConversas,
  type EntradaConversa,
  type SecretariaConversas,
  type Vez,
} from "../../src/db/secretaria-conversas.ts";
import { ATOR_SECRETARIA } from "../../src/dominio/atores.ts";
import type { ContaId } from "../../src/dominio/conta-id.ts";
import type { EmpresaId } from "../../src/dominio/empresa-id.ts";
import type { Canal, ContextoConversa } from "../../src/dominio/secretaria.ts";
import { normalizarTelefone } from "../../src/dominio/telefone.ts";
import { type Ambiente, comoDonoAtor, prepararCifra, sp } from "./agenda.ts";
import { comoDono } from "./banco.ts";
import { fone, type MundoLink, mundoLink } from "./link-marcacao.ts";

/** Ferramentas dos testes da secretária (fatia 1.5a, banco e regras). */

export const MODELO_HAIKU = "claude-haiku-5-5";
export const MODELO_SONNET = "claude-sonnet-5-5";
export const CONTEXTO_TESTE = "Salão da Ju. Atendemos de segunda a sábado.";
export const VERSAO_PROMPT_TESTE = "prompt-teste-v1";

export interface Secretaria {
  readonly agenda: SecretariaAgenda;
  readonly conversas: SecretariaConversas;
  readonly config: SecretariaConfig;
}

/** Os três módulos sobre o pool do ambiente (o caminho da aplicação) e o cofre da aplicação. */
export function secretariaDe(a: Ambiente, cofre: Cofre = obterCofre()): Secretaria {
  return {
    agenda: criarSecretariaAgenda({ comEmpresa: a.comEmpresa, cofre }),
    conversas: criarSecretariaConversas({ comEmpresa: a.comEmpresa, cofre }),
    config: criarSecretariaConfig({ comEmpresa: a.comEmpresa }),
  };
}

/** Telefone de teste do simulador (`+99900` e 8 dígitos), diferente para cada `n`. */
export const telefoneTeste = (n: number): string => `+99900${String(10_000_000 + n)}`;

/** Telefone de cliente real (formato nacional digitado), diferente para cada `n`. */
export const telefoneReal = (n: number): string => fone(n);

/** Empresa de São Paulo com link marcável, serviço "Corte" (30 min, R$ 50,00) e a profissional "Ju". */
export async function mundoSecretaria(
  a: Ambiente,
  o: { nome?: string; antecedenciaMin?: number; fuso?: string } = {},
): Promise<MundoLink> {
  return mundoLink(a, o);
}

export interface OpcoesConversa {
  readonly canal?: Canal;
  readonly telefone?: string;
  readonly iniciadaPor?: ContaId | null;
  readonly contexto?: string;
  readonly modelo?: string;
}

/** Abre (ou acha) uma conversa pela aplicação; falha se for recusada. */
export async function abrirConversa(
  s: Secretaria,
  empresa: EmpresaId,
  o: OpcoesConversa = {},
): Promise<Conversa> {
  const canal = o.canal ?? "simulador";
  const entrada: EntradaConversa = {
    empresaId: empresa,
    canal,
    telefone: o.telefone ?? (canal === "simulador" ? telefoneTeste(1) : telefoneReal(1)),
    ...(o.iniciadaPor === undefined ? {} : { iniciadaPor: o.iniciadaPor }),
    modeloInicial: o.modelo ?? MODELO_HAIKU,
    contextoEmpresa: o.contexto ?? CONTEXTO_TESTE,
    versaoPrompt: VERSAO_PROMPT_TESTE,
  };
  const r = await s.conversas.abrirOuAcharConversa(entrada);
  if (!r.ok) {
    throw new Error(`abertura recusada: ${r.motivo}`);
  }
  return r.conversa;
}

export const ctxDe = (c: Conversa): ContextoConversa => contextoDe(c);

const vezes = new Map<string, Promise<Vez>>();

/**
 * A vez do turno da conversa, pega uma vez e guardada (os ids das conversas são únicos entre os
 * testes; chamadas simultâneas dividem a mesma): as gravações da agenda exigem a vez. Falha se
 * outro já a tem e ela não foi guardada; nesse caso, use `guardarVez`.
 */
export function vezDe(
  s: Secretaria,
  c: { readonly id: string; readonly empresaId: EmpresaId },
): Promise<Vez> {
  const guardada = vezes.get(c.id);
  if (guardada !== undefined) {
    return guardada;
  }
  const nova = s.conversas.pegarVez(c.empresaId, c.id).then((vez) => {
    if (vez === null) {
      throw new Error("a vez da conversa já está com outro: guarde-a com guardarVez");
    }
    return vez;
  });
  vezes.set(c.id, nova);
  nova.catch(() => vezes.delete(c.id));
  return nova;
}

/** Guarda a vez que o teste pegou por conta própria, para `vezDe` devolvê-la. */
export function guardarVez(vez: Vez): void {
  vezes.set(vez.conversaId, Promise.resolve(vez));
}

/** Esquece a vez guardada (depois de soltá-la ou de trocá-la). */
export function esquecerVez(conversaId: string): void {
  vezes.delete(conversaId);
}

export interface OpcoesProposta {
  readonly nome?: string;
  readonly seq?: number;
  readonly servico?: string;
  readonly profissional?: string;
}

/** Propõe marcar `dia` `hora` (São Paulo) pela agenda da secretária. */
export async function propor(
  s: Secretaria,
  m: MundoLink,
  c: Conversa,
  dia: string,
  hora: string,
  o: OpcoesProposta = {},
): Promise<ResultadoProposta> {
  return s.agenda.proporMarcacao(
    ctxDe(c),
    await vezDe(s, c),
    {
      servicoId: o.servico ?? m.servico,
      profissionalId: o.profissional ?? m.profissional,
      inicio: sp(dia, hora),
      nomeCliente: o.nome ?? "Maria da Silva",
    },
    o.seq ?? 1,
  );
}

/** Propõe e devolve o id da proposta; falha se for recusada. */
export async function proporOk(
  s: Secretaria,
  m: MundoLink,
  c: Conversa,
  dia: string,
  hora: string,
  o: OpcoesProposta = {},
): Promise<{ propostaId: string; resumo: string }> {
  const r = await propor(s, m, c, dia, hora, o);
  if (!r.ok) {
    throw new Error(`proposta recusada em ${dia} ${hora}: ${r.motivo}`);
  }
  return { propostaId: r.propostaId, resumo: r.resumo };
}

/** Confirma a proposta com a vez da conversa. */
export async function confirmar(
  s: Secretaria,
  c: Conversa,
  propostaId: string,
): Promise<ResultadoConfirmacao> {
  return s.agenda.confirmarProposta(ctxDe(c), await vezDe(s, c), propostaId);
}

/** Propõe e confirma; devolve o resultado da confirmação. */
export async function proporEConfirmar(
  s: Secretaria,
  m: MundoLink,
  c: Conversa,
  dia: string,
  hora: string,
  o: OpcoesProposta = {},
): Promise<ResultadoConfirmacao> {
  const { propostaId } = await proporOk(s, m, c, dia, hora, o);
  return confirmar(s, c, propostaId);
}

/** Propõe, confirma e devolve o id do agendamento; falha se algo for recusado. */
export async function marcarPelaSecretaria(
  s: Secretaria,
  m: MundoLink,
  c: Conversa,
  dia: string,
  hora: string,
  o: OpcoesProposta = {},
): Promise<string> {
  const r = await proporEConfirmar(s, m, c, dia, hora, o);
  if (!r.ok) {
    throw new Error(`confirmação recusada em ${dia} ${hora}: ${r.motivo}`);
  }
  return r.agendamentoId;
}

// ---------------------------------------------------------------------------------------------
// Lendo e preparando o banco como dono (sem passar pela camada TS)
// ---------------------------------------------------------------------------------------------

/** Linhas de uma consulta como dono, com empresa e o ator da secretária definidos. */
export async function lerComoDono<T extends Record<string, unknown>>(
  a: Ambiente,
  empresa: EmpresaId,
  sql: string,
  valores: unknown[] = [],
): Promise<T[]> {
  return comoDonoAtor(a.dono, empresa, ATOR_SECRETARIA, async (c) => {
    const { rows } = await c.query<T>(sql, valores);
    return rows;
  });
}

/** Quantas linhas a tabela tem na empresa (com filtro opcional em SQL). */
export async function contar(
  a: Ambiente,
  empresa: EmpresaId,
  tabela: string,
  filtro = "true",
  valores: unknown[] = [],
): Promise<number> {
  const rows = await lerComoDono<{ n: number }>(
    a,
    empresa,
    `SELECT count(*)::int AS n FROM public.${tabela} WHERE ${filtro}`,
    valores,
  );
  return rows[0]?.n ?? -1;
}

export interface LinhaProposta {
  readonly id: string;
  readonly conversa_id: string;
  readonly tipo: string;
  readonly estado: string;
  readonly agendamento_id: string | null;
  readonly agendamento_alvo_id: string | null;
  readonly seq_mensagem_cliente: number;
  readonly cliente_nome: Buffer | null;
  readonly preco_centavos: number | null;
  readonly criada_em: Date;
  readonly expira_em: Date;
  readonly resolvida_em: Date | null;
}

export async function propostasDe(a: Ambiente, empresa: EmpresaId): Promise<LinhaProposta[]> {
  return lerComoDono<LinhaProposta & Record<string, unknown>>(
    a,
    empresa,
    `SELECT id, conversa_id, tipo, estado, agendamento_id, agendamento_alvo_id,
            seq_mensagem_cliente, cliente_nome, preco_centavos, criada_em, expira_em, resolvida_em
       FROM public.propostas_agendamento ORDER BY criada_em, id`,
  );
}

/** O cliente (cadastro) do telefone, pela camada de clientes. */
export async function clienteDoTelefone(
  a: Ambiente,
  empresa: EmpresaId,
  telefone: string,
): Promise<string> {
  const c = await acharOuCriarCliente(empresa, a.ator, { nome: "Cliente de Teste", telefone });
  return c.id;
}

/**
 * Insere, como dono e com o ator da secretária, um agendamento de origem "secretaria" (sem passar
 * pelo laço): serve a limites, horários passados e datas explícitas. `telefone` é o do cliente.
 */
export async function semearAgendamentoDaSecretaria(
  a: Ambiente,
  m: { empresa: EmpresaId; servico: string; profissional: string },
  o: { inicio: Date; fim: Date; telefone: string; nome?: string; status?: string },
): Promise<string> {
  const clienteId = await clienteDoTelefone(a, m.empresa, o.telefone);
  const cifrador = await prepararCifra(m.empresa);
  const id = await comoDonoAtor(a.dono, m.empresa, ATOR_SECRETARIA, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO public.agendamentos
         (empresa_id, profissional_id, servico_id, periodo, cliente_nome, preco_centavos, origem,
          cliente_id)
       VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), $6, 5000,
               'secretaria', $7)
       RETURNING id`,
      [
        m.empresa,
        m.profissional,
        m.servico,
        o.inicio,
        o.fim,
        cifrador.cifrar("agendamentos.cliente_nome", o.nome ?? "Cliente Semeado"),
        clienteId,
      ],
    );
    return rows[0]?.id ?? "";
  });
  if (o.status === "cancelado") {
    await comoDonoAtor(a.dono, m.empresa, ATOR_SECRETARIA, (c) =>
      c.query("UPDATE public.agendamentos SET status = 'cancelado' WHERE id = $1", [id]),
    );
  }
  return id;
}

export interface OpcoesConversaDireta {
  readonly telefone: string;
  readonly canal?: Canal;
  /** Deslocamento de `aberta_em` em relação a agora (horas; negativo = no passado). */
  readonly horasAtras?: number;
  /** Instante exato de abertura (prevalece sobre `horasAtras`). */
  readonly abertaEm?: Date;
  readonly contaNaCota?: boolean;
  readonly modelo?: string;
}

/**
 * Insere uma conversa como dono (com o ator da secretária), sem passar por `abrirOuAcharConversa`:
 * janelas já vencidas, várias conversas do mesmo telefone, datas do mês anterior. Devolve o id.
 */
export async function inserirConversaDireta(
  a: Ambiente,
  empresa: EmpresaId,
  o: OpcoesConversaDireta,
): Promise<string> {
  const e164 = normalizarTelefone(o.telefone);
  if (e164 === null) {
    throw new Error("telefone inválido no teste");
  }
  const cifrador = await prepararCifra(empresa);
  const canal = o.canal ?? "simulador";
  const teste = canal === "simulador";
  const rows = await lerComoDono<{ id: string }>(
    a,
    empresa,
    `INSERT INTO public.conversas
       (empresa_id, canal, teste, telefone, telefone_indice, aberta_em, janela_fim, modelo_atual,
        conta_na_cota, contexto_empresa, versao_prompt)
     SELECT $1, $2, $3, $4, $5, t.ini, t.ini + interval '24 hours', $6, $7, $8, $9
       FROM (SELECT COALESCE($10::timestamptz,
                             clock_timestamp() + make_interval(hours => $11::int)) AS ini) t
     RETURNING id`,
    [
      empresa,
      canal,
      teste,
      cifrador.cifrar("conversas.telefone", e164),
      cifrador.indiceTelefone(e164),
      o.modelo ?? MODELO_HAIKU,
      o.contaNaCota ?? !teste,
      CONTEXTO_TESTE,
      VERSAO_PROMPT_TESTE,
      o.abertaEm ?? null,
      o.horasAtras ?? 0,
    ],
  );
  return rows[0]?.id ?? "";
}

/** Define a cota do plano da empresa (como dono: o app não tem UPDATE nessa coluna). */
export async function definirCota(
  a: Ambiente,
  empresa: EmpresaId,
  cota: number | null,
): Promise<void> {
  await comoDono(a.dono, empresa, (c) =>
    c.query("UPDATE public.empresas SET cota_conversas_mes = $2 WHERE id = $1", [empresa, cota]),
  );
}

/** Faz a proposta parecer criada `minutos` minutos atrás (como dono; suspende o trigger de transição). */
export async function envelhecerProposta(
  a: Ambiente,
  empresa: EmpresaId,
  propostaId: string,
  minutos: number,
): Promise<void> {
  await comoDonoAtor(a.dono, empresa, ATOR_SECRETARIA, async (c) => {
    await c.query(
      "ALTER TABLE public.propostas_agendamento DISABLE TRIGGER propostas_agendamento_1_transicao",
    );
    await c.query(
      `UPDATE public.propostas_agendamento
          SET criada_em = criada_em - make_interval(mins => $2::int),
              expira_em = expira_em - make_interval(mins => $2::int)
        WHERE id = $1`,
      [propostaId, minutos],
    );
    await c.query(
      "ALTER TABLE public.propostas_agendamento ENABLE TRIGGER propostas_agendamento_1_transicao",
    );
  });
}

/** Desloca a janela da conversa `horas` horas para o passado (como dono). */
export async function deslocarJanela(
  a: Ambiente,
  empresa: EmpresaId,
  conversaId: string,
  horas: number,
): Promise<void> {
  await lerComoDono(
    a,
    empresa,
    `UPDATE public.conversas
        SET aberta_em = aberta_em - make_interval(hours => $2::int),
            janela_fim = janela_fim - make_interval(hours => $2::int)
      WHERE id = $1`,
    [conversaId, horas],
  );
}

/** Faz a vez da conversa parecer pega `minutos` minutos atrás (como dono). */
export async function envelhecerVez(
  a: Ambiente,
  empresa: EmpresaId,
  conversaId: string,
  minutos: number,
): Promise<void> {
  await lerComoDono(
    a,
    empresa,
    `UPDATE public.conversas SET turno_desde = turno_desde - make_interval(mins => $2::int)
      WHERE id = $1`,
    [conversaId, minutos],
  );
}

export interface LinhaAviso {
  readonly id: string;
  readonly tipo: string;
  readonly conversa_id: string | null;
  readonly motivo: string | null;
  readonly resumo: Buffer | null;
  readonly referencia_mes: string | null;
  readonly resolvido_em: Date | null;
  readonly resolvido_por: string | null;
}

export async function avisosDe(a: Ambiente, empresa: EmpresaId): Promise<LinhaAviso[]> {
  return lerComoDono<LinhaAviso & Record<string, unknown>>(
    a,
    empresa,
    `SELECT id, tipo, conversa_id, motivo, resumo, to_char(referencia_mes, 'YYYY-MM-DD') AS referencia_mes,
            resolvido_em, resolvido_por
       FROM public.avisos_dono ORDER BY criado_em, id`,
  );
}
