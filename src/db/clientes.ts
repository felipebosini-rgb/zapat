import { CLIENTE_NOME_MAX, lerTextoObrigatorio } from "../dominio/agenda.ts";
import type { ContaId } from "../dominio/conta-id.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import { normalizarTelefone } from "../dominio/telefone.ts";
import { ErroCifra } from "../seguranca/cifra.ts";
import { type CifradorEmpresa, type Cofre, obterCofre } from "./chaves.ts";
import { type ComEmpresa, comEmpresa as comEmpresaPadrao, type Transacao } from "./com-empresa.ts";

// O cofre lança isto para empresa inexistente; quem usa o cofre (agenda, link) o reconhece daqui.
export { ErroEmpresaInexistente } from "./erros-plataforma.ts";

/**
 * Clientes (`public.clientes`): nome e telefone cifrados por campo e um índice cego do telefone
 * (HMAC-SHA256 do E.164 com chave da empresa) para achar o cliente sem decifrar nada.
 *
 * Fluxo de toda função: valida e normaliza a entrada, pega o cifrador da empresa NO COFRE ANTES
 * de abrir `comEmpresa` (nunca dentro: veja a regra de uso em `chaves.ts`), cifra e só então abre
 * a transação. Texto em claro nunca vai ao banco, ao log nem a mensagem de erro.
 */

/** Erro de cliente: o código é fixo; a causa (sem texto em claro) fica só em `cause`, para o log. */
export class ErroCliente extends Error {
  readonly codigo: "dados_invalidos" | "dado_ilegivel";
  constructor(codigo: "dados_invalidos" | "dado_ilegivel", opcoes?: { cause?: unknown }) {
    super(codigo, opcoes);
    this.name = "ErroCliente";
    this.codigo = codigo;
  }
}

export interface EntradaCliente {
  /** Obrigatório, sem espaços nas pontas, até 200 caracteres, sem caractere de controle. */
  readonly nome: string;
  /** Qualquer formato aceito por `normalizarTelefone`; guardado e indexado como E.164. */
  readonly telefone: string;
}

export interface ClienteAchado {
  readonly id: string;
  /** `true` se esta chamada criou o cliente; `false` se já existia (nome existente não muda). */
  readonly criado: boolean;
}

export interface ClienteLido {
  readonly id: string;
  readonly nome: string;
  /** E.164. */
  readonly telefone: string;
}

/** Nome e telefone já validados e cifrados, mais o índice cego do telefone (nada em claro). */
export interface ClienteCifrado {
  readonly nome: Buffer;
  readonly telefone: Buffer;
  /** HMAC-SHA256 do E.164 com chave da empresa (32 bytes). */
  readonly indice: Buffer;
}

/**
 * Valida (`lerTextoObrigatorio`, `normalizarTelefone`), cifra `clientes.nome` e `clientes.telefone`
 * e calcula o índice cego do telefone. `null` se o nome ou o telefone não valem. Síncrona: o
 * cifrador já vem do cofre, obtido ANTES de `comEmpresa` (veja chaves.ts). Serve a quem precisa
 * criar o cliente na MESMA transação de outra gravação (o link público).
 */
export function prepararCliente(
  cifrador: CifradorEmpresa,
  entrada: EntradaCliente,
): ClienteCifrado | null {
  const nome = lerTextoObrigatorio(entrada.nome, CLIENTE_NOME_MAX);
  const e164 = normalizarTelefone(entrada.telefone);
  if (nome === null || e164 === null) {
    return null;
  }
  return {
    nome: cifrador.cifrar("clientes.nome", nome),
    telefone: cifrador.cifrar("clientes.telefone", e164),
    indice: cifrador.indiceTelefone(e164),
  };
}

/**
 * Acha ou cria o cliente DENTRO de uma transação já aberta (`comEmpresa` com ator): `INSERT ...
 * ON CONFLICT DO NOTHING` e, se não inseriu, busca pelo índice. Chamadas simultâneas com o mesmo
 * telefone terminam numa linha só (o segundo INSERT espera o primeiro). O nome de um cliente que
 * já existe NÃO muda. Se o outro INSERT desfez no meio, a transação inteira falha.
 */
export async function acharOuCriarClienteNaTransacao(
  tx: Transacao,
  empresaId: EmpresaId,
  cifrado: ClienteCifrado,
): Promise<ClienteAchado> {
  const novo = await tx.query<{ id: string }>(
    `INSERT INTO public.clientes (empresa_id, nome, telefone, telefone_indice)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (empresa_id, telefone_indice) DO NOTHING
     RETURNING id`,
    [empresaId, cifrado.nome, cifrado.telefone, cifrado.indice],
  );
  const criado = novo.rows[0];
  if (criado) {
    return { id: criado.id, criado: true };
  }
  // Já existia (ou outra transação inseriu primeiro e o INSERT esperou por ela).
  const existente = await tx.query<{ id: string }>(
    "SELECT id FROM public.clientes WHERE empresa_id = $1 AND telefone_indice = $2",
    [empresaId, cifrado.indice],
  );
  const achado = existente.rows[0];
  if (!achado) {
    // Só se o outro INSERT desfez no meio (ROLLBACK) e o cliente sumiu: a transação
    // inteira falha em vez de devolver um id que não existe. O erro não leva dado.
    throw new Error("cliente_nao_encontrado_apos_conflito");
  }
  return { id: achado.id, criado: false };
}

export interface Clientes {
  /**
   * Acha o cliente pelo telefone ou cria. `INSERT ... ON CONFLICT DO NOTHING` e, se não inseriu,
   * busca pelo índice: chamadas simultâneas com o mesmo telefone terminam numa linha só. Não
   * altera o nome de um cliente que já existe. Telefone ou nome inválidos: `ErroCliente`
   * `dados_invalidos`.
   */
  acharOuCriarCliente(
    empresaId: EmpresaId,
    atorId: ContaId,
    entrada: EntradaCliente,
  ): Promise<ClienteAchado>;
  /**
   * O cliente pelo telefone (qualquer formato aceito), ou `null` se não existe ou se o texto não
   * é um telefone. Dado que não decifra: `ErroCliente` `dado_ilegivel`.
   */
  clientePorTelefone(empresaId: EmpresaId, telefone: string): Promise<ClienteLido | null>;
}

export interface OpcoesClientes {
  readonly comEmpresa: ComEmpresa;
  readonly cofre: Cofre;
}

export function criarClientes({ comEmpresa, cofre }: OpcoesClientes): Clientes {
  return {
    async acharOuCriarCliente(empresaId, atorId, entrada) {
      // Valida antes de ir ao cofre: entrada inválida não cria a chave da empresa.
      if (
        lerTextoObrigatorio(entrada.nome, CLIENTE_NOME_MAX) === null ||
        normalizarTelefone(entrada.telefone) === null
      ) {
        throw new ErroCliente("dados_invalidos");
      }

      // Antes de comEmpresa, nunca dentro: o cofre usa o pool em autocommit (veja chaves.ts).
      const cifrador = await cofre.daEmpresa(empresaId);
      const cifrado = prepararCliente(cifrador, entrada);
      if (cifrado === null) {
        throw new ErroCliente("dados_invalidos");
      }

      return comEmpresa(empresaId, (tx) => acharOuCriarClienteNaTransacao(tx, empresaId, cifrado), {
        atorId,
      });
    },

    async clientePorTelefone(empresaId, telefone) {
      const e164 = normalizarTelefone(telefone);
      if (e164 === null) {
        return null;
      }
      const cifrador = await cofre.daEmpresa(empresaId);
      const indice = cifrador.indiceTelefone(e164);

      const linha = await comEmpresa(empresaId, async (tx) => {
        const { rows } = await tx.query<{ id: string; nome: Buffer; telefone: Buffer }>(
          `SELECT id, nome, telefone FROM public.clientes
            WHERE empresa_id = $1 AND telefone_indice = $2`,
          [empresaId, indice],
        );
        return rows[0] ?? null;
      });
      if (!linha) {
        return null;
      }
      try {
        return {
          id: linha.id,
          nome: cifrador.decifrar("clientes.nome", linha.nome),
          telefone: cifrador.decifrar("clientes.telefone", linha.telefone),
        };
      } catch (erro) {
        if (erro instanceof ErroCifra) {
          throw new ErroCliente("dado_ilegivel", { cause: erro });
        }
        throw erro;
      }
    },
  };
}

const padrao = (): Clientes => criarClientes({ comEmpresa: comEmpresaPadrao, cofre: obterCofre() });

/** Acha ou cria o cliente pelo telefone, com o cofre e o pool da aplicação. */
export const acharOuCriarCliente: Clientes["acharOuCriarCliente"] = (empresaId, atorId, entrada) =>
  padrao().acharOuCriarCliente(empresaId, atorId, entrada);

/** O cliente pelo telefone, com o cofre e o pool da aplicação. */
export const clientePorTelefone: Clientes["clientePorTelefone"] = (empresaId, telefone) =>
  padrao().clientePorTelefone(empresaId, telefone);
