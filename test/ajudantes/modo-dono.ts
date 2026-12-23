import { type ConfigAmbienteSecretaria, lerConfigSecretaria } from "../../src/config.ts";
import type { Cofre } from "../../src/db/chaves.ts";
import { obterCofre } from "../../src/db/chaves.ts";
import type { EntrevistaConfig } from "../../src/db/entrevista.ts";
import {
  criarModoDonoAcoes,
  type ModoDonoAcoes,
  type Preparo,
  type ResultadoPreparo,
} from "../../src/db/modo-dono-acoes.ts";
import {
  type ConversaDono,
  contextoDonoDe,
  criarModoDonoConversas,
  type ModoDonoConversas,
  type VezDono,
} from "../../src/db/modo-dono-conversas.ts";
import {
  criarModoDonoTelefones,
  type ModoDonoTelefones,
} from "../../src/db/modo-dono-telefones.ts";
import { type ContaId, parseContaId } from "../../src/dominio/conta-id.ts";
import type { EmpresaId } from "../../src/dominio/empresa-id.ts";
import type { ContextoDono, TipoReferencia } from "../../src/dominio/modo-dono.ts";
import type { Canal } from "../../src/dominio/secretaria.ts";
import { normalizarTelefone } from "../../src/dominio/telefone.ts";
import {
  criarLacoDono,
  type LacoDono,
  type MensagemDono,
  type ResultadoReceberDono,
} from "../../src/modo-dono/laco-dono.ts";
import { montarContextoDoDono, VERSAO_DO_PROMPT_DONO } from "../../src/modo-dono/prompt-dono.ts";
import type { LogSecretaria } from "../../src/secretaria/canal.ts";
import { modeloInicial } from "../../src/secretaria/roteamento.ts";
import { type Ambiente, comoDonoAtor, prepararCifra, semearEmpresa } from "./agenda.ts";
import { criarConta } from "./banco.ts";
import type { LinhaDeLog } from "./laco.ts";
import { fone, type MundoLink, mundoLink } from "./link-marcacao.ts";
import { criarModeloFalso, type ModeloFalso, type Passo } from "./modelo-falso.ts";
import { type CenaOrc, cenaOrcamentos } from "./orcamentos.ts";
import {
  CONTEXTO_TESTE,
  MODELO_HAIKU,
  type Secretaria,
  secretariaDe,
  VERSAO_PROMPT_TESTE,
} from "./secretaria.ts";

/** Ferramentas dos testes do Modo Dono (fatia 2.1b, PR A: banco e regras). */

export interface ModoDono {
  readonly conversas: ModoDonoConversas;
  readonly acoes: ModoDonoAcoes;
  readonly telefones: ModoDonoTelefones;
}

/** Os três módulos sobre o pool do ambiente (o caminho da aplicação) e o cofre da aplicação. */
export function modoDonoDe(a: Ambiente, cofre: Cofre = obterCofre()): ModoDono {
  return {
    conversas: criarModoDonoConversas({ comEmpresa: a.comEmpresa, cofre }),
    acoes: criarModoDonoAcoes({ comEmpresa: a.comEmpresa, cofre }),
    telefones: criarModoDonoTelefones({ comEmpresa: a.comEmpresa, cofre }),
  };
}

let sequencia = 0;
const emailNovo = (papel: string): string => `${papel}-${Date.now()}-${++sequencia}@teste.local`;

export interface OpcoesContaDono {
  readonly papel?: "admin_axiordos" | "dono" | "funcionario";
  readonly ativo?: boolean;
}

/** Cria uma conta na empresa (dono por padrão) e devolve o id. `admin_axiordos` não tem empresa. */
export async function semearConta(
  a: Ambiente,
  empresa: EmpresaId,
  o: OpcoesContaDono = {},
): Promise<ContaId> {
  const papel = o.papel ?? "dono";
  const id = await criarConta(a.dono, {
    email: emailNovo(papel),
    papel,
    ...(papel === "admin_axiordos" ? {} : { empresaId: empresa }),
    ...(o.ativo === undefined ? {} : { ativo: o.ativo }),
  });
  return parseContaId(id);
}

export interface MundoDono extends MundoLink {
  /** A conta do dono da empresa. */
  readonly conta: ContaId;
  readonly m: ModoDono;
}

/**
 * Empresa de São Paulo (semana padrão), serviço "Corte" (30 min, R$ 50,00), profissional "Ju" que o
 * faz, uma conta de dono e a chave de cifra pronta. Não apaga nada (use `limparTudo` antes).
 */
export async function mundoDono(
  a: Ambiente,
  o: { nome?: string; antecedenciaMin?: number } = {},
): Promise<MundoDono> {
  const base = await mundoLink(a, o);
  await prepararCifra(base.empresa);
  const conta = await semearConta(a, base.empresa);
  return { ...base, conta, m: modoDonoDe(a) };
}

/** O telefone pessoal de teste `n` em E.164. */
export function telefonePessoal(n: number): string {
  const e164 = normalizarTelefone(fone(n));
  if (e164 === null) {
    throw new Error("telefone de teste inválido");
  }
  return e164;
}

/** O índice cego do telefone, como o módulo o calcula. */
export async function indiceDe(empresa: EmpresaId, telefoneE164: string): Promise<Buffer> {
  return (await obterCofre().daEmpresa(empresa)).indiceTelefone(telefoneE164);
}

/**
 * Autoriza um telefone como o dono do banco, com a CONTA da pessoa como ator (nesta fatia a
 * aplicação só lê `telefones_dono`; a tela de cadastro é da 1.4). Devolve o id da linha.
 */
export async function autorizarTelefone(
  a: Ambiente,
  empresa: EmpresaId,
  conta: ContaId,
  telefoneE164: string,
  posicao: 1 | 2 = 1,
): Promise<string> {
  const cifrador = await prepararCifra(empresa);
  const cifrado = cifrador.cifrar("telefones_dono.telefone", telefoneE164);
  const indice = cifrador.indiceTelefone(telefoneE164);
  return comoDonoAtor(a.dono, empresa, conta, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO public.telefones_dono (empresa_id, conta_id, posicao, telefone, telefone_indice)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [empresa, conta, posicao, cifrado, indice],
    );
    return rows[0]?.id ?? "";
  });
}

/** Desliga o telefone (como o dono do banco, com a conta como ator). */
export async function desligarTelefone(
  a: Ambiente,
  empresa: EmpresaId,
  conta: ContaId,
  telefoneId: string,
): Promise<void> {
  await comoDonoAtor(a.dono, empresa, conta, async (c) => {
    await c.query(
      "UPDATE public.telefones_dono SET ativo = false, desligado_em = now() WHERE id = $1",
      [telefoneId],
    );
  });
}

export interface OpcoesConversaDono {
  readonly conta?: ContaId;
  readonly canal?: Canal;
  /** WhatsApp: o telefone pessoal em E.164 (o índice cego sai dele). */
  readonly telefone?: string;
  readonly modelo?: string;
  readonly contexto?: string;
}

/** Abre (ou acha) a conversa do dono pelos módulos; falha se for recusada. */
export async function abrirConversaDono(
  mundo: MundoDono,
  o: OpcoesConversaDono = {},
): Promise<ConversaDono> {
  const canal = o.canal ?? "simulador";
  const telefone = o.telefone ?? telefonePessoal(1);
  const r = await mundo.m.conversas.abrirOuAcharConversaDono({
    empresaId: mundo.empresa,
    contaId: o.conta ?? mundo.conta,
    canal,
    ...(canal === "whatsapp" ? { telefoneIndice: await indiceDe(mundo.empresa, telefone) } : {}),
    modeloInicial: o.modelo ?? MODELO_HAIKU,
    contextoEmpresa: o.contexto ?? CONTEXTO_TESTE,
    versaoPrompt: VERSAO_PROMPT_TESTE,
  });
  if (!r.ok) {
    throw new Error(`abertura recusada: ${r.motivo}`);
  }
  return r.conversa;
}

export const ctxDono = (c: ConversaDono): ContextoDono => contextoDonoDe(c);

/** Pega a vez do turno da conversa (`preparar*` grava a mensagem do resumo e exige a vez). */
export async function vezDono(mundo: MundoDono, c: ConversaDono): Promise<VezDono> {
  const vez = await mundo.m.conversas.pegarVez(contextoDonoDe(c));
  if (vez === null) {
    throw new Error("a vez do turno já estava com outro");
  }
  return vez;
}

/** Linhas de uma consulta como dono do banco, com empresa e a conta dada como ator. */
export async function lerComoConta<T extends Record<string, unknown>>(
  a: Ambiente,
  empresa: EmpresaId,
  conta: ContaId,
  sql: string,
  valores: unknown[] = [],
): Promise<T[]> {
  return comoDonoAtor(a.dono, empresa, conta, async (c) => {
    const { rows } = await c.query<T>(sql, valores);
    return rows;
  });
}

/**
 * Registra os códigos de `ids` e devolve o código de cada um, na ordem. Falha se algo for recusado.
 */
export async function codigosDe(
  mundo: MundoDono,
  ctx: ContextoDono,
  tipo: TipoReferencia,
  ids: readonly string[],
): Promise<string[]> {
  const r = await mundo.m.acoes.registrarCodigos(ctx, tipo, ids);
  if (!r.ok) {
    throw new Error(`códigos recusados: ${r.motivo}`);
  }
  return ids.map((id) => r.codigos.get(id) ?? "");
}

/** O código de um id só. */
export async function codigoDe(
  mundo: MundoDono,
  ctx: ContextoDono,
  tipo: TipoReferencia,
  id: string,
): Promise<string> {
  return (await codigosDe(mundo, ctx, tipo, [id]))[0] ?? "";
}

/** O preparo deve ter dado certo (falha com o motivo se foi recusado). */
export function preparoOk(r: ResultadoPreparo): Preparo {
  if (!r.ok) {
    throw new Error(`preparo recusado: ${r.motivo}`);
  }
  return r;
}

/**
 * Faz a ação parecer criada `minutos` minutos atrás (como dono do banco). A ação é imutável até
 * para o dono, então o gatilho de transição é desligado só dentro desta transação (DDL
 * transacional: volta sozinho no fim, e os testes nunca rodam dois processos ao mesmo tempo).
 */
export async function envelhecerAcao(
  a: Ambiente,
  empresa: EmpresaId,
  conta: ContaId,
  acaoId: string,
  minutos: number,
): Promise<void> {
  await comoDonoAtor(a.dono, empresa, conta, async (c) => {
    await c.query("ALTER TABLE public.acoes_dono DISABLE TRIGGER acoes_dono_2_transicao");
    await c.query(
      `UPDATE public.acoes_dono
          SET criada_em = criada_em - make_interval(mins => $2::int),
              expira_em = expira_em - make_interval(mins => $2::int)
        WHERE id = $1`,
      [acaoId, minutos],
    );
    await c.query("ALTER TABLE public.acoes_dono ENABLE TRIGGER acoes_dono_2_transicao");
  });
}

/** Faz a janela da conversa parecer aberta `horas` horas atrás (como dono; o gatilho é desligado na transação). */
export async function deslocarJanelaDono(
  a: Ambiente,
  empresa: EmpresaId,
  conta: ContaId,
  conversaId: string,
  horas: number,
): Promise<void> {
  await comoDonoAtor(a.dono, empresa, conta, async (c) => {
    await c.query("ALTER TABLE public.conversas_dono DISABLE TRIGGER conversas_dono_3_transicao");
    await c.query(
      `UPDATE public.conversas_dono
          SET aberta_em = aberta_em - make_interval(hours => $2::int),
              janela_fim = janela_fim - make_interval(hours => $2::int)
        WHERE id = $1`,
      [conversaId, horas],
    );
    await c.query("ALTER TABLE public.conversas_dono ENABLE TRIGGER conversas_dono_3_transicao");
  });
}

export interface LinhaAuditoriaComCanal {
  readonly ator_id: string | null;
  readonly tabela: string;
  readonly registro_id: string | null;
  readonly acao: string;
  readonly canal: string | null;
}

/** Linhas de `public.auditoria` da tabela dada, com o canal, da mais antiga para a mais nova. */
export async function auditoriaComCanal(
  a: Ambiente,
  empresa: EmpresaId,
  tabela: string,
): Promise<LinhaAuditoriaComCanal[]> {
  return lerComoConta<LinhaAuditoriaComCanal & Record<string, unknown>>(
    a,
    empresa,
    a.ator,
    `SELECT ator_id, tabela, registro_id, acao, canal
       FROM public.auditoria WHERE tabela = $1 ORDER BY criado_em, id`,
    [tabela],
  );
}

/**
 * A cena dos testes que mexem em agenda e orçamentos: a `cenaOrcamentos` (Corte, Mechas e
 * Progressiva, regras de 10 % e limite de R$ 300,00, uma conversa de cliente do simulador) com a
 * chave de cifra pronta e os módulos do Modo Dono. `conta` é a conta do dono.
 */
export interface CenaDono extends CenaOrc {
  readonly m: ModoDono;
  readonly s: Secretaria;
}

export async function cenaDono(a: Ambiente): Promise<CenaDono> {
  const s = secretariaDe(a);
  const cena = await cenaOrcamentos(a, s);
  await prepararCifra(cena.empresa);
  return { ...cena, m: modoDonoDe(a), s };
}

// ---------------------------------------------------------------------------------------------
// O laço do dono montado com modelo falso (fatia 2.1b, PR B)
// ---------------------------------------------------------------------------------------------

export interface MundoLacoDono {
  readonly c: CenaDono;
  readonly modelo: ModeloFalso;
  readonly config: ConfigAmbienteSecretaria;
  readonly laco: LacoDono;
  /** Mensagens entregues ao canal (o que o dono recebeu). */
  readonly saidas: Array<{ conversaId: string; texto: string }>;
  readonly logs: LinhaDeLog[];
  /** Relógio injetado (milissegundos). */
  readonly relogio: { ms: number };
  /** Manda uma mensagem do dono (simulador, a conta do dono da cena) e devolve o resultado. */
  enviar(texto: string, o?: Partial<MensagemDono>): Promise<ResultadoReceberDono>;
  /** A conversa do dono no simulador, aberta exatamente como o laço a abre. */
  conversa(): Promise<ConversaDono>;
  /** O código curto de um id nesta conversa. */
  cod(tipo: TipoReferencia, id: string): Promise<string>;
  /** O texto de cada mensagem da conversa, na ordem: [papel, texto]. */
  transcricao(): Promise<Array<[string, string]>>;
}

export interface OpcoesLacoDono {
  /** Variáveis de ambiente da secretária (teto, alerta, câmbio, limites...). */
  readonly env?: Record<string, string>;
  readonly tom?: "formal" | "informal";
  readonly cena?: CenaDono;
  /** Espera do "sim" de uma ação da fila (D75). Sem ela, vale a do laço (3 s). */
  readonly esperaDoResumoDaFilaMs?: number;
  /** A configuração guiada (fatia 2.1c-2 PR C). Sem ela, o laço é o de sempre. */
  readonly entrevista?: EntrevistaConfig;
  /** O link de "quero configurar". Sem ele, o padrão do laço. */
  readonly linkDeComecar?: string;
  /** Não dá nome à atendente (a configuração guiada pergunta). */
  readonly semNome?: boolean;
}

/**
 * Uma empresa vazia (sem horário, serviço nem profissional), com a conta do dono e a chave de cifra,
 * para a configuração guiada. Só tem o que o laço usa (`empresa`, `conta`, `m`, `s`).
 */
export async function cenaVazia(a: Ambiente): Promise<CenaDono> {
  const empresa = await semearEmpresa(a, { semana: {} });
  await prepararCifra(empresa);
  const conta = await semearConta(a, empresa);
  // Sem cena de orçamentos: só o que `montarLacoDono` e o laço leem.
  return { empresa, conta, m: modoDonoDe(a), s: secretariaDe(a) } as unknown as CenaDono;
}

/**
 * O laço do dono sobre o banco de verdade e um modelo falso. O roteiro pode ser a lista de passos ou
 * uma função que a monta olhando o mundo (para os passos usarem `w.cod(...)`).
 */
export async function montarLacoDono(
  a: Ambiente,
  roteiro: readonly Passo[] | ((w: MundoLacoDono) => readonly Passo[]),
  o: OpcoesLacoDono = {},
): Promise<MundoLacoDono> {
  const c = o.cena ?? (await cenaDono(a));
  if (o.semNome !== true) {
    const salvou = await c.s.config.salvarConfigSecretaria(c.empresa, a.ator, {
      nomeAtendente: "Ana",
      tom: o.tom ?? "informal",
      informarPrecos: true,
      informacoesNegocio: "Atendemos de segunda a sábado. Aceitamos Pix.",
    });
    if (!salvou.ok) {
      throw new Error("configuração da atendente recusada");
    }
  }
  const config = lerConfigSecretaria(o.env ?? {});
  const saidas: MundoLacoDono["saidas"] = [];
  const logs: LinhaDeLog[] = [];
  const relogio = { ms: 1_000_000 };
  const registrar =
    (nivel: LinhaDeLog["nivel"]): LogSecretaria[typeof nivel] =>
    (campos, msg) => {
      logs.push({ nivel, campos: { ...campos }, msg });
    };
  const conversa = async (): Promise<ConversaDono> => {
    const dados = await c.s.config.lerDadosDaEmpresa(c.empresa);
    if (dados === null) {
      throw new Error("empresa sem dados");
    }
    const r = await c.m.conversas.abrirOuAcharConversaDono({
      empresaId: c.empresa,
      contaId: c.conta,
      canal: "simulador",
      modeloInicial: modeloInicial(config),
      contextoEmpresa: montarContextoDoDono(dados, "Ana"),
      versaoPrompt: VERSAO_DO_PROMPT_DONO,
    });
    if (!r.ok) {
      throw new Error(`abertura recusada: ${r.motivo}`);
    }
    return r.conversa;
  };
  // Os passos do roteiro só rodam durante `enviar`, quando o mundo já está inteiro.
  const mundo = {
    c,
    config,
    saidas,
    logs,
    relogio,
    conversa,
    cod: async (tipo: TipoReferencia, id: string): Promise<string> => {
      const r = await c.m.acoes.registrarCodigos(ctxDono(await conversa()), tipo, [id]);
      if (!r.ok) {
        throw new Error(`códigos recusados: ${r.motivo}`);
      }
      return r.codigos.get(id) ?? "";
    },
    transcricao: async (): Promise<Array<[string, string]>> =>
      (await c.m.conversas.transcricao(ctxDono(await conversa()))).map((m) => [m.autor, m.texto]),
  } as { -readonly [K in keyof MundoLacoDono]: MundoLacoDono[K] };
  mundo.modelo = criarModeloFalso(typeof roteiro === "function" ? roteiro(mundo) : roteiro);
  mundo.laco = criarLacoDono({
    modelo: mundo.modelo,
    saida: {
      entregar: async (conversaId, texto) => {
        saidas.push({ conversaId, texto });
      },
    },
    config,
    conversas: c.m.conversas,
    acoes: c.m.acoes,
    configEmpresa: c.s.config,
    log: { info: registrar("info"), warn: registrar("warn"), error: registrar("error") },
    agora: () => relogio.ms,
    ...(o.esperaDoResumoDaFilaMs === undefined
      ? {}
      : { esperaDoResumoDaFilaMs: o.esperaDoResumoDaFilaMs }),
    ...(o.entrevista === undefined ? {} : { entrevista: o.entrevista }),
    ...(o.linkDeComecar === undefined ? {} : { linkDeComecar: o.linkDeComecar }),
  });
  mundo.enviar = (texto, extra = {}) =>
    mundo.laco.receber({
      empresaId: c.empresa,
      contaId: c.conta,
      canal: "simulador",
      texto,
      ...extra,
    });
  return mundo;
}
