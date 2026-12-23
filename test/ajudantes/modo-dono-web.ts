import { lerConfigSecretaria } from "../../src/config.ts";
import { obterCofre } from "../../src/db/chaves.ts";
import { criarComEmpresa } from "../../src/db/com-empresa.ts";
import { criarEntrevistaConfig } from "../../src/db/entrevista.ts";
import { criarPlataforma } from "../../src/db/plataforma.ts";
import { criarPool } from "../../src/db/pool.ts";
import { parseContaId } from "../../src/dominio/conta-id.ts";
import { criarLacoDono, type LacoDono } from "../../src/modo-dono/laco-dono.ts";
import {
  criarSecretaria,
  type Secretaria as SecretariaDoCanal,
} from "../../src/secretaria/canal.ts";
import type { ModeloConversa } from "../../src/secretaria/modelo.ts";
import type { Ambiente as AmbienteWeb } from "./acesso.ts";
import type { Ambiente as AmbienteDb } from "./agenda.ts";
import { abrirDono, conferirPapelApp, reiniciarDados, urlAppTeste } from "./banco.ts";
import type { LinhaDeLog } from "./laco.ts";
import { criarModeloFalso, type ModeloFalso, type Passo } from "./modelo-falso.ts";
import { modoDonoDe } from "./modo-dono.ts";
import { secretariaDe } from "./secretaria.ts";
import type { AmbienteSecretariaWeb } from "./secretaria-web.ts";
import { criarServidorDeTeste } from "./web.ts";

/**
 * Ambiente das telas do Modo Dono por texto (fatia 2.1b, PR C). Tem o mesmo formato do ambiente da
 * secretária na web (`AmbienteSecretariaWeb`, para reusar `montarMundoWeb`, `entrarComo` e a
 * limpeza) e acrescenta o laço do dono, montado sobre o MODELO FALSO e passado ao servidor.
 * `usar(roteiro)` troca o roteiro do modelo do DONO (o da secretária de clientes fica parado).
 */
export interface OpcoesAmbienteDonoWeb {
  /** `false` = Modo Dono desligado (como sem `ANTHROPIC_API_KEY`). Padrão: ligado. */
  readonly ligado?: boolean;
  /** Variáveis SECRETARIA_* da configuração (teto, alerta, câmbio...). */
  readonly env?: Record<string, string>;
  /** Espera do "sim" de uma ação da fila (D75). Sem ela, vale a do laço (3 s). */
  readonly esperaDoResumoDaFilaMs?: number;
}

export interface AmbienteDonoWeb extends AmbienteSecretariaWeb {
  /** O laço do dono que o servidor usa (`null` quando o ambiente está sem o Modo Dono). */
  readonly laco: LacoDono | null;
  /** Linhas de log do laço do dono (só ids, códigos e números). */
  readonly logsDoDono: LinhaDeLog[];
  /** Troca o roteiro do modelo da SECRETÁRIA DE CLIENTES (o do dono fica em `usar`). */
  usarSecretaria(roteiro: readonly Passo[]): ModeloFalso;
  /** A secretária de clientes (o canal), para mandar mensagem por canais que a web não expõe. */
  readonly secretaria: SecretariaDoCanal;
}

export async function abrirAmbienteDonoWeb(
  o: OpcoesAmbienteDonoWeb = {},
): Promise<AmbienteDonoWeb> {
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

  // Secretária de clientes: modelo falso parado (as telas do dono não a acionam).
  const atualDaSecretaria = { modelo: criarModeloFalso([]) };
  const saidas: AmbienteSecretariaWeb["saidas"] = [];
  const logsDoLaco: LinhaDeLog[] = [];
  const registrar =
    (nivel: LinhaDeLog["nivel"]) =>
    (campos: Record<string, string | number | boolean>, msg: string) => {
      logsDoLaco.push({ nivel, campos: { ...campos }, msg });
    };
  const secretaria: SecretariaDoCanal = criarSecretaria({
    modelo: { responder: (p) => atualDaSecretaria.modelo.responder(p) },
    saida: {
      entregar: async (conversaId, texto) => {
        saidas.push({ conversaId, texto });
      },
    },
    config,
    conversas: s.conversas,
    agenda: s.agenda,
    configEmpresa: s.config,
    log: { info: registrar("info"), warn: registrar("warn"), error: registrar("error") },
  });

  // Modo Dono: o laço com o modelo falso (o roteiro troca por `usar`).
  const atual = { modelo: criarModeloFalso([]) };
  const modeloDelegado: ModeloConversa = { responder: (p) => atual.modelo.responder(p) };
  const logsDoDono: LinhaDeLog[] = [];
  const registrarDono =
    (nivel: LinhaDeLog["nivel"]) =>
    (campos: Record<string, string | number | boolean>, msg: string) => {
      logsDoDono.push({ nivel, campos: { ...campos }, msg });
    };
  const modos = modoDonoDe(db);
  const laco: LacoDono | null =
    o.ligado === false
      ? null
      : criarLacoDono({
          modelo: modeloDelegado,
          saida: { entregar: async () => {} },
          config,
          conversas: modos.conversas,
          acoes: modos.acoes,
          configEmpresa: s.config,
          // A configuração guiada: só age se há linha da entrevista (a página Começar a cria).
          entrevista: criarEntrevistaConfig({ comEmpresa: db.comEmpresa }),
          linkDeComecar: "/painel/secretaria/comecar",
          ...(o.esperaDoResumoDaFilaMs === undefined
            ? {}
            : { esperaDoResumoDaFilaMs: o.esperaDoResumoDaFilaMs }),
          log: {
            info: registrarDono("info"),
            warn: registrarDono("warn"),
            error: registrarDono("error"),
          },
          agora: () => Date.now(),
        });

  const servidor = await criarServidorDeTeste({
    plataforma: plat,
    secretaria,
    modoDono: laco,
    configSecretaria: config,
  });
  return {
    web: { s: servidor, dono, pool, plat } satisfies AmbienteWeb,
    db,
    s,
    servidor,
    saidas,
    logsDoLaco,
    laco,
    logsDoDono,
    secretaria,
    usar(roteiro: readonly Passo[]): ModeloFalso {
      atual.modelo = criarModeloFalso(roteiro);
      return atual.modelo;
    },
    usarSecretaria(roteiro: readonly Passo[]): ModeloFalso {
      atualDaSecretaria.modelo = criarModeloFalso(roteiro);
      return atualDaSecretaria.modelo;
    },
    modelo: () => atual.modelo,
  };
}

/** Zera os dados, o log do servidor e os dois logs de laço (o do dono também). */
export async function limparAmbienteDonoWeb(w: AmbienteDonoWeb): Promise<void> {
  await reiniciarDados(w.db.dono);
  w.servidor.enviador.limpar();
  w.servidor.logs.linhas.length = 0;
  w.saidas.length = 0;
  w.logsDoLaco.length = 0;
  w.logsDoDono.length = 0;
  w.usar([]);
  w.usarSecretaria([]);
}

export async function fecharAmbienteDonoWeb(w: AmbienteDonoWeb): Promise<void> {
  await w.servidor.fechar();
  await w.db.pool.end();
  await w.db.dono.end();
}
