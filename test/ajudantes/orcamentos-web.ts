import type { LightMyRequestResponse } from "fastify";
import { lerConfigSecretaria } from "../../src/config.ts";
import { obterCofre } from "../../src/db/chaves.ts";
import { criarComEmpresa } from "../../src/db/com-empresa.ts";
import { criarPlataforma } from "../../src/db/plataforma.ts";
import { criarPool } from "../../src/db/pool.ts";
import type { Conversa } from "../../src/db/secretaria-conversas.ts";
import { type ContaId, parseContaId } from "../../src/dominio/conta-id.ts";
import type { EmpresaId } from "../../src/dominio/empresa-id.ts";
import { criarSecretaria } from "../../src/secretaria/canal.ts";
import type { ModeloConversa } from "../../src/secretaria/modelo.ts";
import { csrfDaSessao } from "../../src/seguranca/csrf.ts";
import { tokenDeSessao } from "./acesso.ts";
import type { Ambiente as AmbienteDb } from "./agenda.ts";
import { comoDonoAtor } from "./agenda.ts";
import { abrirDono, conferirPapelApp, reiniciarDados, urlAppTeste } from "./banco.ts";
import type { LinhaDeLog } from "./laco.ts";
import { criarModeloFalso } from "./modelo-falso.ts";
import {
  abrirConversaOrc,
  apagarPasta,
  type MundoOrc,
  mundoOrcamentos,
  type Orcamentos,
  orcamentosDe,
  semearPedido,
  semearServicoOrc,
} from "./orcamentos.ts";
import { ctxDe, secretariaDe, vezDe } from "./secretaria.ts";
import {
  type AmbienteSecretariaWeb,
  EMAIL_DONO_A,
  entrarComo,
  type MundoWeb,
  montarMundoWeb,
} from "./secretaria-web.ts";
import type { ServidorDeTeste } from "./web.ts";
import { criarServidorDeTeste } from "./web.ts";

/**
 * Ambiente dos testes das telas de orçamento (fatia 2.1a, PR C): o servidor do painel com a
 * secretária montada sobre o MODELO FALSO e o módulo de orçamentos (com as fotos numa pasta
 * temporária), mais o armazenamento ligado ao painel. É `abrirAmbienteSecretariaWeb` com os
 * orçamentos ligados (aquele ajudante continua como está, sem orçamentos).
 */

export interface AmbienteOrcWeb {
  /** O ambiente da secretária (servidor, banco, modelo falso, saídas, logs). */
  readonly w: AmbienteSecretariaWeb;
  /** Módulos de orçamento e a pasta das fotos. */
  readonly orc: Orcamentos;
}

export async function abrirAmbienteOrcWeb(): Promise<AmbienteOrcWeb> {
  const dono = await abrirDono();
  const pool = criarPool(urlAppTeste(), 6);
  await conferirPapelApp(pool);
  const plat = criarPlataforma(pool);
  const { rows } = await dono.query<{ id: string }>("SELECT uuidv7() AS id");
  const db: AmbienteDb = {
    dono,
    pool,
    comEmpresa: criarComEmpresa(pool),
    ator: parseContaId(rows[0]?.id),
  };
  const s = secretariaDe(db, obterCofre());
  const orc = await orcamentosDe(db);
  const config = lerConfigSecretaria({});

  const atual = { modelo: criarModeloFalso([]) };
  const modeloDelegado: ModeloConversa = { responder: (p) => atual.modelo.responder(p) };
  const saidas: AmbienteSecretariaWeb["saidas"] = [];
  const logsDoLaco: LinhaDeLog[] = [];
  const registrar =
    (nivel: LinhaDeLog["nivel"]) =>
    (campos: Record<string, string | number | boolean>, msg: string) => {
      logsDoLaco.push({ nivel, campos: { ...campos }, msg });
    };
  const secretaria = criarSecretaria({
    modelo: modeloDelegado,
    saida: {
      entregar: async (conversaId, texto) => {
        saidas.push({ conversaId, texto });
      },
    },
    config,
    conversas: s.conversas,
    agenda: s.agenda,
    configEmpresa: s.config,
    orcamentos: orc.sec,
    log: { info: registrar("info"), warn: registrar("warn"), error: registrar("error") },
  });
  const servidor = await criarServidorDeTeste({
    plataforma: plat,
    secretaria,
    configSecretaria: config,
    armazenamentoFotos: orc.armazenamento,
    orcamentosPainel: orc.painel,
  });
  const w: AmbienteSecretariaWeb = {
    web: { s: servidor, dono, pool, plat },
    db,
    s,
    servidor,
    saidas,
    logsDoLaco,
    usar(roteiro) {
      atual.modelo = criarModeloFalso(roteiro);
      return atual.modelo;
    },
    modelo: () => atual.modelo,
  };
  return { w, orc };
}

export async function fecharAmbienteOrcWeb(a: AmbienteOrcWeb): Promise<void> {
  await a.w.servidor.fechar();
  await a.w.db.pool.end();
  await a.w.db.dono.end();
  await apagarPasta(a.orc);
}

/** O mundo de cada teste: empresa A (salão com orçamentos), empresa B (oficina) e as contas. */
export interface CenaOrcWeb {
  readonly mundo: MundoWeb;
  readonly emp: EmpresaId;
  readonly empB: EmpresaId;
  readonly orcMundo: MundoOrc;
  /** A conversa de teste da empresa A, com orçamentos ligados. */
  readonly conv: Conversa;
  readonly contaDono: ContaId;
  /** Um serviço "sob orçamento" da empresa B e uma conversa de teste dela. */
  readonly servicoB: string;
  readonly convB: Conversa;
}

/**
 * Limpa o banco e monta a cena: o salão da Ju com Corte, Mechas e Progressiva (10 % de desconto,
 * limite de R$ 300,00), a secretária configurada ("Ana") e a oficina do Beto com um serviço sob
 * orçamento. Chame em `beforeEach`.
 */
export async function recomecarOrcWeb(
  a: AmbienteOrcWeb,
  opcoes: { semOrcamentos?: boolean } = {},
): Promise<CenaOrcWeb> {
  const { w } = a;
  await reiniciarDados(w.db.dono);
  w.servidor.enviador.limpar();
  w.servidor.logs.linhas.length = 0;
  w.saidas.length = 0;
  w.logsDoLaco.length = 0;
  w.usar([]);
  const mundo = await montarMundoWeb(w);
  const orcMundo =
    opcoes.semOrcamentos === true
      ? ({ ...mundo.m, mechas: "", progressiva: "", corte: mundo.m.servico } as MundoOrc)
      : await mundoOrcamentos(w.db, mundo.m);
  for (const empresa of [mundo.empA, mundo.empB]) {
    const r = await w.s.config.salvarConfigSecretaria(empresa, w.db.ator, {
      nomeAtendente: "Ana",
      tom: "informal",
      informarPrecos: true,
      informacoesNegocio: "Atendemos de segunda a sábado.",
    });
    if (!r.ok) {
      throw new Error("não salvou a configuração da secretária no teste");
    }
  }
  const servicoB = await semearServicoOrc(w.db, mundo.empB, {
    nome: "Funilaria",
    precoCentavos: 90_000,
    tipoPreco: "sob_orcamento",
    perguntas: ["Qual o carro?"],
  });
  const conv = await abrirConversaOrc(w.s, mundo.empA, { iniciadaPor: mundo.contaDonoA });
  const convB = await abrirConversaOrc(w.s, mundo.empB, { iniciadaPor: mundo.contaDonoB });
  return {
    mundo,
    emp: mundo.empA,
    empB: mundo.empB,
    orcMundo,
    conv,
    contaDono: mundo.contaDonoA,
    servicoB,
    convB,
  };
}

/** Navegador entrado como o dono da empresa A. */
export function comoDonoDaA(a: AmbienteOrcWeb): Promise<ServidorDeTeste> {
  return entrarComo(a.w, EMAIL_DONO_A);
}

/** Pedido de orçamento de Mechas da empresa A (esperando o dono), direto no banco. */
export async function pedidoDeMechas(
  a: AmbienteOrcWeb,
  c: CenaOrcWeb,
  descricao = "Quero mechas californianas",
): Promise<string> {
  return semearPedido(a.w.db, c.emp, c.conv, {
    servicoId: c.orcMundo.mechas,
    tipoPreco: "sob_orcamento",
    precoTabela: 123_400,
    descricao,
  });
}

/** Pedido de Mechas feito pela porta da secretária, com as fotos soltas da conversa já ligadas. */
export async function pedidoComFoto(
  a: AmbienteOrcWeb,
  c: CenaOrcWeb,
  bytes: Uint8Array,
  descricao = "Quero mechas californianas",
): Promise<{ orcamentoId: string; fotoId: string }> {
  const g = await a.orc.sec.gravarMensagemComFoto(c.emp, c.conv.id, "(foto)", { bytes });
  if (!g.ok) {
    throw new Error(`foto recusada no teste: ${g.motivo}`);
  }
  const r = await a.orc.sec.pedirOrcamento(ctxDe(c.conv), await vezDe(a.w.s, c.conv), {
    servicoId: c.orcMundo.mechas,
    descricao,
    respostas: ["Loiro mel", "Nunca fiz química"],
  });
  if (!r.ok) {
    throw new Error(`pedido recusado no teste: ${r.motivo}`);
  }
  return { orcamentoId: r.orcamentoId, fotoId: g.fotoId };
}

// ---------------------------------------------------------------------------------------------
// POST multipart (a foto do simulador)
// ---------------------------------------------------------------------------------------------

export interface ArquivoDeTeste {
  readonly campo: string;
  readonly nome: string;
  readonly tipo: string;
  readonly bytes: Uint8Array;
}

/** Monta um corpo `multipart/form-data` na mão (sem `FormData`, para controlar cada byte). */
export function corpoMultipart(
  campos: Readonly<Record<string, string>>,
  arquivos: readonly ArquivoDeTeste[],
  limite = "----zapat-teste-7d1c",
): { corpo: Buffer; contentType: string } {
  const partes: Buffer[] = [];
  for (const [nome, valor] of Object.entries(campos)) {
    partes.push(
      Buffer.from(
        `--${limite}\r\nContent-Disposition: form-data; name="${nome}"\r\n\r\n${valor}\r\n`,
        "utf8",
      ),
    );
  }
  for (const f of arquivos) {
    partes.push(
      Buffer.from(
        `--${limite}\r\nContent-Disposition: form-data; name="${f.campo}"; filename="${f.nome}"\r\nContent-Type: ${f.tipo}\r\n\r\n`,
        "utf8",
      ),
      Buffer.from(f.bytes),
      Buffer.from("\r\n", "utf8"),
    );
  }
  partes.push(Buffer.from(`--${limite}--\r\n`, "utf8"));
  return { corpo: Buffer.concat(partes), contentType: `multipart/form-data; boundary=${limite}` };
}

export interface OpcoesPostMultipart {
  readonly campos?: Readonly<Record<string, string>>;
  readonly arquivos?: readonly ArquivoDeTeste[];
  /** `false` = sem `_csrf`. Texto = esse valor. Padrão: o da sessão. */
  readonly csrf?: false | string;
  /** Origin enviado. Padrão: a origem do painel. `null` = não envia. */
  readonly origin?: string | null;
  readonly secFetchSite?: string | null;
  readonly contentType?: string;
}

/** POST multipart logado, como o navegador faria (Origin, Sec-Fetch-Site e `_csrf` da sessão). */
export async function postarMultipart(
  s: ServidorDeTeste,
  url: string,
  o: OpcoesPostMultipart = {},
): Promise<LightMyRequestResponse> {
  const csrf = o.csrf === undefined ? csrfDaSessao(tokenDeSessao(s)) : o.csrf;
  const campos = { ...(csrf === false ? {} : { _csrf: csrf }), ...o.campos };
  const { corpo, contentType } = corpoMultipart(campos, o.arquivos ?? []);
  const cookie = s.cookies.cabecalho();
  const origin = o.origin === undefined ? s.config.painelUrlBase : o.origin;
  const site = o.secFetchSite === undefined ? "same-origin" : o.secFetchSite;
  const resposta = await s.app.inject({
    method: "POST",
    url,
    headers: {
      "content-type": o.contentType ?? contentType,
      ...(cookie ? { cookie } : {}),
      ...(origin === null ? {} : { origin }),
      ...(site === null ? {} : { "sec-fetch-site": site }),
    },
    payload: corpo,
  });
  s.cookies.guardar(resposta);
  return resposta;
}

/** Faz a foto parecer ter passado dos 12 meses (como dono; suspende o trigger só para esta correção). */
export async function vencerFoto(
  a: AmbienteOrcWeb,
  empresa: EmpresaId,
  fotoId: string,
): Promise<void> {
  await comoDonoAtor(a.w.db.dono, empresa, a.w.db.ator, async (c) => {
    await c.query("ALTER TABLE public.fotos_orcamento DISABLE TRIGGER fotos_orcamento_1_transicao");
    await c.query(
      `UPDATE public.fotos_orcamento
          SET criado_em = criado_em - interval '13 months',
              expira_em = expira_em - interval '13 months'
        WHERE id = $1`,
      [fotoId],
    );
    await c.query("ALTER TABLE public.fotos_orcamento ENABLE TRIGGER fotos_orcamento_1_transicao");
  });
}
