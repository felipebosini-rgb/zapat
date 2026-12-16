import { randomBytes } from "node:crypto";
import { type EmpresaId, parseEmpresaId } from "../dominio/empresa-id.ts";
import { type ProvedorChaveMestra, provedorDoAmbiente } from "../seguranca/chave-mestra.ts";
import { type ChaveDaEmpresa, type CifradorEmpresa, criarCifrador } from "../seguranca/cifra.ts";
import { ErroEmpresaInexistente, type Executor } from "./erros-plataforma.ts";
import { obterPool } from "./pool.ts";

export type { CampoCifrado, CifradorEmpresa } from "../seguranca/cifra.ts";

/**
 * Cofre de chaves em memória. Guarda, por empresa, o `CifradorEmpresa` (cifrar, decifrar e índice
 * cego, todos síncronos) já montado a partir da DEK da empresa, que vive embrulhada pela chave
 * mestra em `plataforma.chaves_empresa` (veja docs/banco.md). Esta camada nunca devolve a DEK nem
 * as chaves derivadas, e nenhum erro nem log leva chave ou texto em claro.
 *
 * REGRA DE USO: chame `daEmpresa` ANTES de `comEmpresa`, nunca dentro dele.
 *  - As funções do cofre rodam em autocommit no pool: a chave nova precisa estar COMMITADA antes
 *    de qualquer dado ser cifrado com ela. Se `daEmpresa` rodasse dentro da transação do chamador
 *    e esta desse ROLLBACK, a chave sumiria do banco mas continuaria no cache: tudo o que fosse
 *    cifrado depois ficaria ilegível.
 *  - Dentro de `comEmpresa` a conexão do pool já está ocupada; esperar outra conexão para o cofre
 *    pode travar o pool (todas as conexões presas em transações que esperam o cofre).
 */

/** Falha do próprio cofre (nunca com chave nem dado na mensagem). */
export class ErroCofre extends Error {
  readonly codigo: "chave_nao_criada";
  constructor(codigo: "chave_nao_criada") {
    super(codigo);
    this.name = "ErroCofre";
    this.codigo = codigo;
  }
}

export interface OpcoesCofre {
  /** Onde rodam as funções do cofre: o pool de `zapat_app` (autocommit), nunca uma transação. */
  readonly executor: Executor;
  readonly provedor: ProvedorChaveMestra;
  /** Quanto tempo um cifrador fica no cache. Padrão: 15 minutos. */
  readonly ttlMs?: number;
  /** Máximo de empresas no cache; sai a mais antiga. Padrão: 1000. */
  readonly maxEntradas?: number;
  /** Relógio em milissegundos (injetável nos testes). Padrão: `Date.now`. */
  readonly relogio?: () => number;
}

export interface Cofre {
  /**
   * O cifrador da empresa. Cria a chave se ainda não existe (a leitura também cria). Chamadas
   * simultâneas para a mesma empresa compartilham uma só ida ao banco. Veja a REGRA DE USO acima.
   */
  daEmpresa(empresaId: EmpresaId): Promise<CifradorEmpresa>;
  /** Tira a empresa do cache (a próxima chamada volta ao banco). */
  esquecer(empresaId: EmpresaId): void;
  /** Esvazia o cache. */
  limpar(): void;
}

interface LinhaChave {
  versao: number;
  chave_cifrada: Buffer;
  mestra_id: string;
}

const QUINZE_MINUTOS = 15 * 60 * 1000;
const TAMANHO_DEK = 32;

export function criarCofre(opcoes: OpcoesCofre): Cofre {
  const { executor, provedor } = opcoes;
  const ttlMs = opcoes.ttlMs ?? QUINZE_MINUTOS;
  const maxEntradas = opcoes.maxEntradas ?? 1000;
  const relogio = opcoes.relogio ?? Date.now;

  // Map mantém a ordem de inserção: a primeira chave é a entrada mais antiga.
  const cache = new Map<EmpresaId, { cifrador: CifradorEmpresa; expiraEm: number }>();
  const voos = new Map<EmpresaId, Promise<CifradorEmpresa>>();

  async function buscar(empresaId: EmpresaId): Promise<LinhaChave[]> {
    const { rows } = await executor.query<LinhaChave>(
      "SELECT versao, chave_cifrada, mestra_id FROM plataforma.chaves_da_empresa($1)",
      [empresaId],
    );
    return rows;
  }

  async function criar(
    empresaId: EmpresaId,
    cifrada: Buffer,
    mestraId: string,
  ): Promise<LinhaChave[]> {
    try {
      const { rows } = await executor.query<LinhaChave>(
        "SELECT versao, chave_cifrada, mestra_id FROM plataforma.criar_chave_empresa($1, $2, $3)",
        [empresaId, cifrada, mestraId],
      );
      return rows;
    } catch (erro) {
      // Empresa inexistente: violação da FK (23503). A mensagem do banco não vai adiante.
      if (
        typeof erro === "object" &&
        erro !== null &&
        (erro as { code?: string }).code === "23503"
      ) {
        throw new ErroEmpresaInexistente("empresa inexistente");
      }
      throw erro;
    }
  }

  async function carregar(empresaId: EmpresaId): Promise<CifradorEmpresa> {
    let linhas = await buscar(empresaId);
    if (linhas.length === 0) {
      // Sem chave ainda: gera, embrulha e grava. Outro processo pode ter gravado antes (ou estar
      // gravando agora): o banco guarda UMA só e devolve a que ficou. Por isso a DEK gerada aqui
      // é descartada e SEMPRE se usa a linha devolvida, mesmo quando foi esta chamada que criou.
      const nova = randomBytes(TAMANHO_DEK);
      try {
        const { cifrada, mestraId } = await provedor.embrulhar(nova, { empresaId, versao: 1 });
        linhas = await criar(empresaId, cifrada, mestraId);
      } finally {
        nova.fill(0);
      }
      if (linhas.length === 0) {
        throw new ErroCofre("chave_nao_criada");
      }
    }

    const deks: Buffer[] = [];
    try {
      const chaves: ChaveDaEmpresa[] = [];
      for (const linha of linhas) {
        const dek = await provedor.desembrulhar(linha.chave_cifrada, linha.mestra_id, {
          empresaId,
          versao: linha.versao,
        });
        deks.push(dek);
        chaves.push({ versao: linha.versao, dek });
      }
      return criarCifrador(empresaId, chaves);
    } finally {
      for (const dek of deks) {
        dek.fill(0);
      }
    }
  }

  function guardar(empresaId: EmpresaId, cifrador: CifradorEmpresa): void {
    cache.delete(empresaId);
    while (cache.size >= maxEntradas) {
      const maisAntiga = cache.keys().next();
      if (maisAntiga.done) {
        break;
      }
      cache.delete(maisAntiga.value);
    }
    cache.set(empresaId, { cifrador, expiraEm: relogio() + ttlMs });
  }

  return {
    daEmpresa(empresaIdBruto) {
      // Revalida em tempo de execução: o tipo marcado não protege contra cast.
      const empresaId = parseEmpresaId(empresaIdBruto);

      const guardado = cache.get(empresaId);
      if (guardado) {
        if (relogio() < guardado.expiraEm) {
          return Promise.resolve(guardado.cifrador);
        }
        cache.delete(empresaId);
      }

      const emVoo = voos.get(empresaId);
      if (emVoo) {
        return emVoo;
      }

      const promessa: Promise<CifradorEmpresa> = carregar(empresaId)
        .then((cifrador) => {
          // Se `esquecer` ou `limpar` rodou durante o voo, o resultado não entra no cache.
          if (voos.get(empresaId) === promessa) {
            guardar(empresaId, cifrador);
          }
          return cifrador;
        })
        .finally(() => {
          if (voos.get(empresaId) === promessa) {
            voos.delete(empresaId);
          }
        });
      voos.set(empresaId, promessa);
      return promessa;
    },

    esquecer(empresaId) {
      const id = parseEmpresaId(empresaId);
      cache.delete(id);
      voos.delete(id);
    },

    limpar() {
      cache.clear();
      voos.clear();
    },
  };
}

let padrao: Cofre | undefined;

/**
 * O cofre da aplicação: pool de `zapat_app` e chave mestra do ambiente (`CHAVE_MESTRA`). Criado
 * na primeira chamada; `src/main.ts` já validou a chave ao subir.
 */
export function obterCofre(): Cofre {
  padrao ??= criarCofre({
    executor: obterPool(),
    provedor: provedorDoAmbiente(process.env),
  });
  return padrao;
}
