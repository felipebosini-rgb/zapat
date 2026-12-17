import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ArmazenamentoFotos,
  criarArmazenamentoDeDisco,
} from "../../src/armazenamento/fotos.ts";
import { type Cofre, obterCofre } from "../../src/db/chaves.ts";
import { criarOrcamentosPainel, type OrcamentosPainel } from "../../src/db/orcamentos-painel.ts";
import type { Conversa, EntradaConversa } from "../../src/db/secretaria-conversas.ts";
import {
  criarSecretariaOrcamentos,
  type SecretariaOrcamentos,
} from "../../src/db/secretaria-orcamentos.ts";
import { ATOR_SECRETARIA } from "../../src/dominio/atores.ts";
import { type ContaId, parseContaId } from "../../src/dominio/conta-id.ts";
import type { EmpresaId } from "../../src/dominio/empresa-id.ts";
import type { TipoPreco } from "../../src/dominio/orcamentos.ts";
import type { Canal } from "../../src/dominio/secretaria.ts";
import {
  type Ambiente,
  cifradoDeTeste,
  comoDonoAtor,
  decifradoDeTeste,
  semearProfissional,
  semearServico,
} from "./agenda.ts";
import { criarConta } from "./banco.ts";
import type { MundoLink } from "./link-marcacao.ts";
import {
  CONTEXTO_TESTE,
  lerComoDono,
  MODELO_HAIKU,
  mundoSecretaria,
  type Secretaria,
  telefoneReal,
  telefoneTeste,
  VERSAO_PROMPT_TESTE,
} from "./secretaria.ts";

/** Ferramentas dos testes de orçamentos (fatia 2.1a, banco e regras). */

// ---------------------------------------------------------------------------------------------
// Os dois módulos sobre o pool do ambiente e uma pasta de fotos temporária
// ---------------------------------------------------------------------------------------------

export interface Orcamentos {
  readonly sec: SecretariaOrcamentos;
  readonly painel: OrcamentosPainel;
  readonly armazenamento: ArmazenamentoFotos;
  readonly pasta: string;
}

/** Os módulos de orçamento (secretária e painel) com uma pasta temporária para as fotos. */
export async function orcamentosDe(
  a: Ambiente,
  cofre: Cofre = obterCofre(),
  armazenamento?: ArmazenamentoFotos | null,
): Promise<Orcamentos> {
  const pasta = await mkdtemp(join(tmpdir(), "zapat-fotos-"));
  const disco = criarArmazenamentoDeDisco(pasta);
  const usado = armazenamento === undefined ? disco : armazenamento;
  return {
    sec: criarSecretariaOrcamentos({ comEmpresa: a.comEmpresa, cofre, armazenamento: usado }),
    painel: criarOrcamentosPainel({ comEmpresa: a.comEmpresa, cofre, armazenamento: usado }),
    armazenamento: disco,
    pasta,
  };
}

export async function apagarPasta(o: Orcamentos): Promise<void> {
  await rm(o.pasta, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------------------------
// Fotos de exemplo (o tipo é conferido pelo CONTEÚDO)
// ---------------------------------------------------------------------------------------------

const PNG_ASSINATURA = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

/** PNG de `n` bytes (assinatura mais enchimento reconhecível, para varrer o disco depois). */
export function pngDe(n = 64, enchimento = 0x5a): Uint8Array {
  const b = new Uint8Array(Math.max(n, PNG_ASSINATURA.length + 1)).fill(enchimento);
  b.set(PNG_ASSINATURA, 0);
  return b;
}

export function jpegDe(n = 64): Uint8Array {
  const b = new Uint8Array(Math.max(n, 4)).fill(0x33);
  b.set([0xff, 0xd8, 0xff, 0xe0], 0);
  return b;
}

export function webpDe(n = 64): Uint8Array {
  const b = new Uint8Array(Math.max(n, 12)).fill(0x44);
  b.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50], 0);
  return b;
}

// ---------------------------------------------------------------------------------------------
// Serviços, regras, contas e conversas
// ---------------------------------------------------------------------------------------------

export interface OpcoesServicoOrc {
  readonly nome?: string;
  readonly precoCentavos?: number;
  readonly tipoPreco?: TipoPreco;
  readonly descontoMaximoPct?: number | null;
  readonly perguntas?: readonly string[];
  readonly ativo?: boolean;
}

/** Serviço com as colunas novas (como dono). */
export async function semearServicoOrc(
  a: Ambiente,
  empresa: EmpresaId,
  o: OpcoesServicoOrc = {},
): Promise<string> {
  const id = await semearServico(a, empresa, {
    nome: o.nome ?? "Serviço",
    precoCentavos: o.precoCentavos ?? 5000,
    ativo: o.ativo ?? true,
  });
  await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
    c.query(
      `UPDATE public.servicos
          SET tipo_preco = $3, desconto_maximo_pct = $4, perguntas_orcamento = $5::text[]
        WHERE empresa_id = $1 AND id = $2`,
      [empresa, id, o.tipoPreco ?? "fixo", o.descontoMaximoPct ?? null, [...(o.perguntas ?? [])]],
    ),
  );
  return id;
}

export interface OpcoesRegras {
  readonly desconto?: number;
  readonly limite?: number | null;
  readonly validade?: number;
}

/** Grava (ou troca) as regras de orçamento da empresa (como dono). */
export async function definirRegras(
  a: Ambiente,
  empresa: EmpresaId,
  o: OpcoesRegras = {},
): Promise<void> {
  await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
    c.query(
      `INSERT INTO public.regras_orcamento
         (empresa_id, desconto_maximo_pct, limite_dono_centavos, validade_dias)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (empresa_id) DO UPDATE
         SET desconto_maximo_pct = EXCLUDED.desconto_maximo_pct,
             limite_dono_centavos = EXCLUDED.limite_dono_centavos,
             validade_dias = EXCLUDED.validade_dias`,
      [empresa, o.desconto ?? 0, o.limite ?? null, o.validade ?? 7],
    ),
  );
}

/** Define tom e "informar preços" da secretária (como dono). */
export async function definirConfig(
  a: Ambiente,
  empresa: EmpresaId,
  o: { tom?: "formal" | "informal"; informarPrecos?: boolean },
): Promise<void> {
  await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
    c.query(
      `INSERT INTO public.secretaria_config (empresa_id, tom, informar_precos)
       VALUES ($1, $2, $3)
       ON CONFLICT (empresa_id) DO UPDATE
         SET tom = EXCLUDED.tom, informar_precos = EXCLUDED.informar_precos`,
      [empresa, o.tom ?? "informal", o.informarPrecos ?? true],
    ),
  );
}

let contadorDeContas = 0;

/** Uma conta de dono da empresa (o ator "pessoa" das aprovações). */
export async function contaDeDono(a: Ambiente, empresa: EmpresaId): Promise<ContaId> {
  contadorDeContas += 1;
  const id = await criarConta(a.dono, {
    email: `dono${contadorDeContas}-${Date.now()}@teste.example`,
    empresaId: empresa,
  });
  return parseContaId(id);
}

export interface MundoOrc extends MundoLink {
  readonly mechas: string;
  readonly progressiva: string;
  /** O serviço fixo do mundo base ("Corte", R$ 50,00). */
  readonly corte: string;
}

/**
 * O mundo de orçamentos sobre `mundoSecretaria`: "Corte" fixo (R$ 50,00), "Mechas" sob orçamento
 * (duas perguntas), "Progressiva" a partir de R$ 180,00 (uma pergunta); desconto máximo da empresa
 * de 10 % e valor que exige o dono de R$ 300,00.
 */
export async function mundoOrcamentos(
  a: Ambiente,
  m: MundoLink,
  o: OpcoesRegras = { desconto: 10, limite: 30_000 },
): Promise<MundoOrc> {
  const mechas = await semearServicoOrc(a, m.empresa, {
    nome: "Mechas",
    precoCentavos: 123_400,
    tipoPreco: "sob_orcamento",
    perguntas: ["Qual a cor desejada?", "Já tem química no cabelo?"],
  });
  const progressiva = await semearServicoOrc(a, m.empresa, {
    nome: "Progressiva",
    precoCentavos: 18_000,
    tipoPreco: "a_partir_de",
    perguntas: ["Qual o comprimento do cabelo?"],
  });
  await definirRegras(a, m.empresa, o);
  return { ...m, mechas, progressiva, corte: m.servico };
}

/** Abre uma conversa COM orçamentos ligados (a decisão é congelada na abertura). */
export async function abrirConversaOrc(
  s: Secretaria,
  empresa: EmpresaId,
  o: {
    readonly canal?: Canal;
    readonly telefone?: string;
    readonly ligados?: boolean;
    readonly iniciadaPor?: ContaId;
  } = {},
): Promise<Conversa> {
  const canal = o.canal ?? "simulador";
  const entrada: EntradaConversa = {
    empresaId: empresa,
    canal,
    telefone: o.telefone ?? (canal === "simulador" ? telefoneTeste(1) : telefoneReal(1)),
    ...(o.iniciadaPor === undefined ? {} : { iniciadaPor: o.iniciadaPor }),
    modeloInicial: MODELO_HAIKU,
    contextoEmpresa: CONTEXTO_TESTE,
    versaoPrompt: VERSAO_PROMPT_TESTE,
    orcamentosLigados: o.ligados ?? true,
  };
  const r = await s.conversas.abrirOuAcharConversa(entrada);
  if (!r.ok) {
    throw new Error(`abertura recusada: ${r.motivo}`);
  }
  return r.conversa;
}

// ---------------------------------------------------------------------------------------------
// Lendo e preparando o banco como dono
// ---------------------------------------------------------------------------------------------

export interface LinhaOrcamento {
  readonly id: string;
  readonly conversa_id: string;
  readonly origem: string;
  readonly servico_id: string | null;
  readonly tipo_preco: string | null;
  readonly preco_tabela_centavos: number | null;
  readonly percentual_pedido: number | null;
  readonly estado: string;
  readonly valor_centavos: number | null;
  readonly valido_ate: Date | null;
  readonly enviado_em: Date | null;
  readonly aprovado_por: string | null;
  readonly entregue_conversa_id: string | null;
  readonly entregue_em: Date | null;
  readonly respondido_em: Date | null;
  readonly cancelado_por: string | null;
  readonly cancelado_em: Date | null;
  readonly descricao: Buffer | null;
  readonly respostas: Buffer | null;
  readonly motivo_cancelamento: Buffer | null;
  readonly teste: boolean;
  readonly telefone_indice: Buffer;
  readonly criado_em: Date;
}

export async function orcamentosDoBanco(
  a: Ambiente,
  empresa: EmpresaId,
): Promise<LinhaOrcamento[]> {
  return lerComoDono<LinhaOrcamento & Record<string, unknown>>(
    a,
    empresa,
    `SELECT id, conversa_id, origem, servico_id, tipo_preco, preco_tabela_centavos,
            percentual_pedido::int AS percentual_pedido, estado, valor_centavos, valido_ate,
            enviado_em, aprovado_por, entregue_conversa_id, entregue_em, respondido_em,
            cancelado_por, cancelado_em, descricao, respostas, motivo_cancelamento, teste,
            telefone_indice, criado_em
       FROM public.orcamentos ORDER BY criado_em, id`,
  );
}

export async function orcamentoDoBanco(
  a: Ambiente,
  empresa: EmpresaId,
  id: string,
): Promise<LinhaOrcamento> {
  const todos = await orcamentosDoBanco(a, empresa);
  const l = todos.find((x) => x.id === id);
  if (l === undefined) {
    throw new Error("orçamento não encontrado no banco de teste");
  }
  return l;
}

/** O índice cego do telefone da conversa (para semear orçamentos direto no banco). */
export function indiceDe(c: Conversa): Buffer {
  return c.telefoneIndice;
}

export interface OpcoesPedidoDireto {
  readonly servicoId?: string | null;
  readonly tipoPreco?: TipoPreco | null;
  readonly precoTabela?: number | null;
  readonly descricao?: string;
  readonly teste?: boolean;
}

/** Insere, como dono e com o ator da secretária, um pedido `esperando_dono`. Devolve o id. */
export async function semearPedido(
  a: Ambiente,
  empresa: EmpresaId,
  c: Conversa,
  o: OpcoesPedidoDireto = {},
): Promise<string> {
  const comServico = o.servicoId !== undefined && o.servicoId !== null;
  const rows = await lerComoDono<{ id: string }>(
    a,
    empresa,
    `INSERT INTO public.orcamentos
       (empresa_id, conversa_id, telefone_indice, teste, origem, servico_id, tipo_preco,
        preco_tabela_centavos, descricao, estado)
     VALUES ($1, $2, $3, $4, 'pedido', $5, $6, $7, $8, 'esperando_dono') RETURNING id`,
    [
      empresa,
      c.id,
      c.telefoneIndice,
      o.teste ?? c.teste,
      comServico ? o.servicoId : null,
      comServico ? (o.tipoPreco ?? "sob_orcamento") : null,
      comServico ? (o.precoTabela ?? 100_000) : null,
      cifradoDeTeste(empresa, "orcamentos.descricao", o.descricao ?? "Quero um orçamento"),
    ],
  );
  return rows[0]?.id ?? "";
}

/**
 * Aprova direto no banco (como a pessoa `conta`): `esperando_dono` para `enviado` com o valor e
 * `dias` dias de validade (contados do instante, sem fuso: serve a testes que não olham o rótulo).
 */
export async function aprovarComoDono(
  a: Ambiente,
  empresa: EmpresaId,
  id: string,
  conta: ContaId,
  o: { valor?: number; dias?: number; entregueEm?: string | null } = {},
): Promise<void> {
  await comoDonoAtor(a.dono, empresa, conta, (c) =>
    c.query(
      `UPDATE public.orcamentos
          SET estado = 'enviado', valor_centavos = $3,
              valido_ate = clock_timestamp() + make_interval(days => $4::int), aprovado_por = $5,
              entregue_conversa_id = $6
        WHERE empresa_id = $1 AND id = $2`,
      [empresa, id, o.valor ?? 35_000, o.dias ?? 7, conta, o.entregueEm ?? null],
    ),
  );
}

/**
 * Faz o orçamento parecer ter nascido `minutos` minutos antes (como dono; suspende o trigger de
 * transição só para esta correção): `enviado_em`, `valido_ate`, `criado_em` e as horas de entrega,
 * resposta e cancelamento andam juntos.
 */
export async function envelhecerOrcamento(
  a: Ambiente,
  empresa: EmpresaId,
  id: string,
  minutos: number,
): Promise<void> {
  await comoDonoAtor(a.dono, empresa, ATOR_SECRETARIA, async (c) => {
    await c.query("ALTER TABLE public.orcamentos DISABLE TRIGGER orcamentos_1_transicao");
    await c.query(
      `UPDATE public.orcamentos
          SET criado_em = criado_em - make_interval(mins => $2::int),
              enviado_em = enviado_em - make_interval(mins => $2::int),
              valido_ate = valido_ate - make_interval(mins => $2::int),
              entregue_em = entregue_em - make_interval(mins => $2::int),
              respondido_em = respondido_em - make_interval(mins => $2::int)
        WHERE id = $1`,
      [id, minutos],
    );
    await c.query("ALTER TABLE public.orcamentos ENABLE TRIGGER orcamentos_1_transicao");
  });
}

/** Faz só o prazo (`valido_ate`) passar `minutos` minutos para o passado (`enviado_em` acompanha). */
export async function vencerPrazo(
  a: Ambiente,
  empresa: EmpresaId,
  id: string,
  minutosPassados = 1,
): Promise<void> {
  await comoDonoAtor(a.dono, empresa, ATOR_SECRETARIA, async (c) => {
    await c.query("ALTER TABLE public.orcamentos DISABLE TRIGGER orcamentos_1_transicao");
    await c.query(
      `UPDATE public.orcamentos
          SET enviado_em = clock_timestamp() - interval '2 days',
              valido_ate = clock_timestamp() - make_interval(mins => $2::int)
        WHERE id = $1`,
      [id, minutosPassados],
    );
    await c.query("ALTER TABLE public.orcamentos ENABLE TRIGGER orcamentos_1_transicao");
  });
}

export interface LinhaAuditoria {
  readonly ator_id: string | null;
  readonly acao: string;
  readonly antes: Record<string, unknown> | null;
  readonly depois: Record<string, unknown> | null;
}

/** A auditoria de uma linha, da mais antiga para a mais nova. */
export async function auditoriaDe(
  a: Ambiente,
  empresa: EmpresaId,
  tabela: string,
  registroId: string | null = null,
): Promise<LinhaAuditoria[]> {
  return lerComoDono<LinhaAuditoria & Record<string, unknown>>(
    a,
    empresa,
    `SELECT ator_id, acao, antes, depois FROM public.auditoria
      WHERE tabela = $1 AND ($2::uuid IS NULL OR registro_id = $2::uuid)
      ORDER BY criado_em, id`,
    [tabela, registroId],
  );
}

export interface MensagemDoBanco {
  readonly seq: number;
  readonly autor: string;
  readonly texto: string;
}

/** As mensagens da conversa, decifradas pelo teste (cliente e secretária), em ordem. */
export async function mensagensDe(
  a: Ambiente,
  empresa: EmpresaId,
  conversaId: string,
): Promise<MensagemDoBanco[]> {
  const rows = await lerComoDono<{ seq: number; autor: string; texto: Buffer }>(
    a,
    empresa,
    `SELECT seq, autor, texto FROM public.mensagens WHERE conversa_id = $1 ORDER BY seq`,
    [conversaId],
  );
  return rows.map((r) => ({
    seq: r.seq,
    autor: r.autor,
    texto: decifradoDeTeste(empresa, "mensagens.texto", r.texto),
  }));
}

// ---------------------------------------------------------------------------------------------
// Datas no fuso da empresa (o rótulo "DD/MM" do último dia em que o orçamento vale)
// ---------------------------------------------------------------------------------------------

/** "DD/MM" do dia (hoje no fuso + `dias`), calculado no Node, sem o banco. */
export function rotuloDeHoje(dias: number, fuso = "America/Sao_Paulo", agora = new Date()): string {
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone: fuso,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(agora);
  const [ano, mes, dia] = partes.split("-").map(Number);
  const d = new Date(Date.UTC(ano ?? 1970, (mes ?? 1) - 1, (dia ?? 1) + dias));
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  return `${dd}/${mm}`;
}

/** Os dois rótulos possíveis (antes e depois da chamada), por causa da virada do dia no fuso. */
export async function rotulosPossiveis<T>(
  dias: number,
  fuso: string,
  chamada: () => Promise<T>,
): Promise<{ resultado: T; aceitos: string[] }> {
  const antes = rotuloDeHoje(dias, fuso);
  const resultado = await chamada();
  const depois = rotuloDeHoje(dias, fuso);
  return { resultado, aceitos: [...new Set([antes, depois])] };
}

// ---------------------------------------------------------------------------------------------
// A cena completa dos testes de secretária e painel
// ---------------------------------------------------------------------------------------------

export interface CenaOrc extends MundoOrc {
  readonly conta: ContaId;
  readonly conv: Conversa;
  /** Faz Mechas e Progressiva (o `profissional` do mundo base só faz o Corte). */
  readonly profissionalOrc: string;
}

/**
 * Empresa de São Paulo com Corte (fixo, R$ 50,00), Mechas (sob orçamento) e Progressiva (a partir
 * de R$ 180,00); regras: 10 % de desconto, limite de R$ 300,00; uma conta de dono e uma conversa
 * do simulador com orçamentos ligados.
 */
export async function cenaOrcamentos(
  a: Ambiente,
  s: Secretaria,
  regras: OpcoesRegras = { desconto: 10, limite: 30_000 },
): Promise<CenaOrc> {
  const base = await mundoOrcamentos(a, await mundoSecretaria(a), regras);
  const conta = await contaDeDono(a, base.empresa);
  const conv = await abrirConversaOrc(s, base.empresa);
  const profissionalOrc = await semearProfissional(a, base.empresa, {
    nome: "Bia",
    servicos: [base.mechas, base.progressiva],
  });
  return { ...base, conta, conv, profissionalOrc };
}
