import { lerConfigSecretaria } from "../../src/config.ts";
import { obterCofre } from "../../src/db/chaves.ts";
import { criarComEmpresa } from "../../src/db/com-empresa.ts";
import { criarPlataforma } from "../../src/db/plataforma.ts";
import { criarPool } from "../../src/db/pool.ts";
import type { Respostas } from "../../src/db/respostas.ts";
import { type ContaId, parseContaId } from "../../src/dominio/conta-id.ts";
import type { EmpresaId } from "../../src/dominio/empresa-id.ts";
import {
  criarSecretaria,
  type Secretaria as SecretariaDoCanal,
} from "../../src/secretaria/canal.ts";
import type { ModeloConversa } from "../../src/secretaria/modelo.ts";
import {
  type Ambiente as AmbienteWeb,
  contaComSenha,
  entrarComSucesso,
  novoNavegador,
  postarLogado,
} from "./acesso.ts";
import type { Ambiente as AmbienteDb } from "./agenda.ts";
import { abrirDono, conferirPapelApp, criarEmpresa, reiniciarDados, urlAppTeste } from "./banco.ts";
import type { LinhaDeLog } from "./laco.ts";
import type { MundoLink } from "./link-marcacao.ts";
import { criarModeloFalso, type ModeloFalso, type Passo } from "./modelo-falso.ts";
import { mundoSecretaria, type Secretaria, secretariaDe } from "./secretaria.ts";
import { criarServidorDeTeste, type ServidorDeTeste } from "./web.ts";

/**
 * Ambiente dos testes das telas da secretária (fatia 1.5a, PR C): servidor do painel com a
 * secretária montada sobre o MODELO FALSO (nunca a API real), mais os módulos de banco da
 * secretária para semear e conferir. `usar(roteiro)` troca o roteiro do modelo falso (o servidor
 * continua o mesmo).
 */

export interface OpcoesAmbienteSecretariaWeb {
  /** `false` = secretária desligada (como sem `ANTHROPIC_API_KEY`). Padrão: ligada. */
  readonly ligada?: boolean;
  /** Variáveis SECRETARIA_* da configuração. */
  readonly env?: Record<string, string>;
  /** As respostas do negócio injetadas na secretária (fatia 2.1c-3). Padrão: sem respostas. */
  readonly respostas?: Respostas;
}

export interface AmbienteSecretariaWeb {
  /** Servidor + banco, no formato dos testes de acesso (entrar, postarLogado...). */
  readonly web: AmbienteWeb;
  /** Banco, no formato dos testes de agenda. */
  readonly db: AmbienteDb;
  /** Módulos de banco da secretária (semear conversas, avisos, propostas). */
  readonly s: Secretaria;
  readonly servidor: ServidorDeTeste;
  /** O que a secretária entregou ao canal (a saída do simulador não faz nada: só registra). */
  readonly saidas: Array<{ conversaId: string; texto: string }>;
  /** Linhas de log do laço da secretária (só ids e códigos). */
  readonly logsDoLaco: LinhaDeLog[];
  /** Troca o roteiro do modelo falso. */
  usar(roteiro: readonly Passo[]): ModeloFalso;
  /** O modelo falso atual (pedidos recebidos). */
  modelo(): ModeloFalso;
}

export async function abrirAmbienteSecretariaWeb(
  o: OpcoesAmbienteSecretariaWeb = {},
): Promise<AmbienteSecretariaWeb> {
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
  const config = lerConfigSecretaria(o.env ?? {});

  const atual = { modelo: criarModeloFalso([]) };
  const modeloDelegado: ModeloConversa = { responder: (p) => atual.modelo.responder(p) };
  const saidas: AmbienteSecretariaWeb["saidas"] = [];
  const logsDoLaco: LinhaDeLog[] = [];
  const registrar =
    (nivel: LinhaDeLog["nivel"]) =>
    (campos: Record<string, string | number | boolean>, msg: string) => {
      logsDoLaco.push({ nivel, campos: { ...campos }, msg });
    };
  const secretaria: SecretariaDoCanal | null =
    o.ligada === false
      ? null
      : criarSecretaria({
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
          ...(o.respostas === undefined ? {} : { respostas: o.respostas }),
          log: { info: registrar("info"), warn: registrar("warn"), error: registrar("error") },
        });

  const servidor = await criarServidorDeTeste({
    plataforma: plat,
    secretaria,
    configSecretaria: config,
  });
  return {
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
}

export async function fecharAmbienteSecretariaWeb(w: AmbienteSecretariaWeb): Promise<void> {
  await w.servidor.fechar();
  await w.db.pool.end();
  await w.db.dono.end();
}

export async function limparAmbienteSecretariaWeb(w: AmbienteSecretariaWeb): Promise<void> {
  await reiniciarDados(w.db.dono);
  w.servidor.enviador.limpar();
  w.servidor.logs.linhas.length = 0;
  w.saidas.length = 0;
  w.logsDoLaco.length = 0;
  w.usar([]);
}

/** Duas empresas, o dono de cada uma, um funcionário e um administrador (da Axiordos). */
export interface MundoWeb {
  /** Empresa A: salão com serviço, profissional e link marcável. */
  readonly m: MundoLink;
  readonly empA: EmpresaId;
  readonly empB: EmpresaId;
  readonly contaDonoA: ContaId;
  readonly contaDonoB: ContaId;
}

export const EMAIL_DONO_A = "dono@a.test";
export const EMAIL_DONO_B = "dono@b.test";
export const EMAIL_FUNCIONARIO_A = "func@a.test";
export const EMAIL_ADMIN = "adm@ax.test";

export async function montarMundoWeb(w: AmbienteSecretariaWeb): Promise<MundoWeb> {
  const m = await mundoSecretaria(w.db, { nome: "Salão da Ju" });
  const empB = await criarEmpresa(w.db.dono, "Oficina do Beto");
  const contaDonoA = parseContaId(
    await contaComSenha(w.db.dono, {
      email: EMAIL_DONO_A,
      empresaId: m.empresa,
      papel: "dono",
      nome: "Dona Ju",
    }),
  );
  const contaDonoB = parseContaId(
    await contaComSenha(w.db.dono, {
      email: EMAIL_DONO_B,
      empresaId: empB,
      papel: "dono",
      nome: "Seu Beto",
    }),
  );
  return { m, empA: m.empresa, empB, contaDonoA, contaDonoB };
}

export async function criarFuncionarioA(
  w: AmbienteSecretariaWeb,
  empresa: EmpresaId,
): Promise<void> {
  await contaComSenha(w.db.dono, {
    email: EMAIL_FUNCIONARIO_A,
    empresaId: empresa,
    papel: "funcionario",
    nome: "Funcionária",
  });
}

/** Entra com o e-mail num "navegador" novo. */
export async function entrarComo(
  w: AmbienteSecretariaWeb,
  email: string,
): Promise<ServidorDeTeste> {
  const s = novoNavegador(w.servidor);
  await entrarComSucesso(s, email);
  return s;
}

/** Administrador Axiordos atuando na empresa (como em /admin/atuar). */
export async function entrarComoAdminAtuando(
  w: AmbienteSecretariaWeb,
  empresa: EmpresaId,
): Promise<{ s: ServidorDeTeste; contaId: ContaId }> {
  const contaId = parseContaId(
    await contaComSenha(w.db.dono, {
      email: EMAIL_ADMIN,
      papel: "admin_axiordos",
      nome: "Admin",
    }),
  );
  const s = await entrarComo(w, EMAIL_ADMIN);
  const atuar = await postarLogado(s, "/admin/atuar", { empresa_id: empresa });
  if (atuar.statusCode !== 303) {
    throw new Error(`atuar falhou: ${atuar.statusCode}`);
  }
  return { s, contaId };
}
