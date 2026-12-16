import type pg from "pg";
import { type EmpresaId, parseEmpresaId } from "../dominio/empresa-id.ts";
import { obterPool } from "./pool.ts";

/**
 * Acesso ao schema `plataforma` (contas, sessões, redefinição de senha, administração de
 * empresas). O schema é global e fora da RLS: `zapat_app` não tem privilégio de tabela nele e só
 * chama as funções SECURITY DEFINER abaixo (veja docs/banco.md, "Schema plataforma").
 *
 * Regras de uso:
 * - Estas funções rodam FORA de `comEmpresa` (não há empresa no contexto de login/sessão).
 * - Tokens de sessão e de redefinição chegam aqui só como hash SHA-256 (Buffer de 32 bytes);
 *   o token em claro nunca é enviado ao banco. Senhas chegam só como hash Argon2id (string).
 * - Ids de conta e de sessão são UUID em `string`.
 * - Erros do banco viram as classes `Erro*` deste módulo.
 */

/** Papéis de conta (CHECK em plataforma.contas.papel). */
export type PapelConta = "admin_axiordos" | "dono" | "funcionario";

/** Papéis que o admin pode criar por `criarConta`. */
export type PapelCriavel = "dono" | "funcionario";

/** Subconjunto de pg.Pool/pg.Client usado aqui. */
export interface Executor {
  query<L extends pg.QueryResultRow = pg.QueryResultRow>(
    texto: string,
    valores?: unknown[],
  ): Promise<pg.QueryResult<L>>;
}

/** Base dos erros mapeados a partir do banco. */
export class ErroPlataforma extends Error {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = new.target.name;
  }
}
/** A sessão não é de administrador válido (SQLSTATE 42501). */
export class ErroSemPermissao extends ErroPlataforma {}
/** A empresa informada não existe (SQLSTATE P0002). */
export class ErroEmpresaInexistente extends ErroPlataforma {}
/** O e-mail já tem conta (violação de contas_email_key). */
export class ErroEmailJaCadastrado extends ErroPlataforma {}
/** Entrada recusada pelo banco (papel, nome, fuso, e-mail ou hash inválidos; 22023 e 23514). */
export class ErroDadosInvalidos extends ErroPlataforma {}
/** Convites demais da empresa (10 por hora ou 30 por dia; SQLSTATE 54000). */
export class ErroLimiteConvites extends ErroPlataforma {}
/** O profissional não existe nesta empresa (P0002 profissional_inexistente). */
export class ErroProfissionalInexistente extends ErroPlataforma {}
/** O profissional está desativado (55000 profissional_inativo). */
export class ErroProfissionalInativo extends ErroPlataforma {}
/** O profissional já tem conta de acesso (23505 em contas_profissional_key). */
export class ErroProfissionalJaTemConta extends ErroPlataforma {}

/** O que `credencialParaLogin` devolve: só o necessário para conferir a senha. */
export interface Credencial {
  contaId: string;
  /** Hash Argon2id; `null` = convite pendente (conta sem senha). */
  senhaHash: string | null;
  papel: PapelConta;
  /** `null` para administrador Axiordos. */
  empresaId: EmpresaId | null;
  ativo: boolean;
}

export interface AbrirSessaoEntrada {
  contaId: string;
  /** SHA-256 (32 bytes) do token do cookie. */
  tokenHash: Buffer;
  ip: string | null;
  /** Cortado em 256 caracteres pelo banco. */
  userAgent: string | null;
  /**
   * O hash contra o qual a senha foi conferida. O banco só abre a sessão se o hash gravado na
   * conta ainda for este (senão a senha mudou no meio do login: nada é aberto nem gravado).
   */
  hashVerificado: string;
  /** Reserva de `reservarTentativaLogin`; no sucesso é apagada para não contar como falha. */
  tentativaId?: string | null;
  /** Rehash: se informado, troca o hash da senha na mesma transação (só se o atual ainda é o verificado). */
  novoHashSenha?: string;
}

export interface SessaoAberta {
  sessaoId: string;
  contaId: string;
  papel: PapelConta;
  empresaId: EmpresaId | null;
  /** Fim absoluto da sessão (limite total do papel). */
  expiraEm: Date;
}

/** Sessão válida (não revogada, dentro dos limites ocioso e total, conta ativa). */
export interface SessaoAtiva {
  sessaoId: string;
  contaId: string;
  email: string;
  nome: string;
  papel: PapelConta;
  empresaId: EmpresaId | null;
  /** Empresa em que o admin atua (`atuarEmEmpresa`); `null` se nenhuma. */
  empresaAtuacaoId: EmpresaId | null;
  criadaEm: Date;
  expiraEm: Date;
  /** Profissional da agenda a que a conta de funcionário está ligada; `null` se não há vínculo. */
  profissionalId: string | null;
}

/** Situação do acesso de um profissional ao painel (só quem tem conta ligada aparece). */
export type SituacaoAcesso = "suspenso" | "convite_pendente" | "ativo";

export interface AcessoProfissional {
  profissionalId: string;
  email: string;
  situacao: SituacaoAcesso;
}

export interface ConvidarProfissionalEntrada {
  profissionalId: string;
  email: string;
  /**
   * SHA-256 (32 bytes) do token do link de "definir senha". Nasce na mesma transação da conta
   * (30 minutos, uso único). Não é usado no ramo "ligada".
   */
  conviteTokenHash: Buffer;
}

export interface ConviteProfissional {
  contaId: string;
  /** `convidada`: conta nova, o e-mail com o link precisa ser enviado. `ligada`: só ligou, sem e-mail. */
  situacao: "convidada" | "ligada";
}

export interface PedirRedefinicaoEntrada {
  /** Normalizado no banco (minúsculas, sem espaços nas pontas). */
  email: string;
  /** SHA-256 (32 bytes) do token que irá no link. */
  tokenHash: Buffer;
  ip: string | null;
}

/** Para quem enviar o link (só quando o pedido foi aceito). */
export interface RedefinicaoPedida {
  email: string;
  nome: string;
}

export interface CriarEmpresaEntrada {
  nomeCadastro: string;
  nome: string;
  /** Fuso IANA; padrão America/Sao_Paulo. */
  fuso?: string;
}

export interface EmpresaListada {
  id: EmpresaId;
  nomeCadastro: string;
  criadaEm: Date;
}

export interface CriarContaEntrada {
  empresaId: EmpresaId;
  email: string;
  nome: string;
  papel: PapelCriavel;
  /**
   * SHA-256 (32 bytes) do token do link de "definir senha" (convite). Se informado, o token nasce
   * na mesma transação da conta (30 minutos, sem IP). É o único caminho do convite.
   */
  conviteTokenHash?: Buffer;
}

export interface Plataforma {
  /** Credencial pelo e-mail (normalizado no banco). `null` se não existe. */
  credencialParaLogin(email: string): Promise<Credencial | null>;
  /**
   * Reserva, de forma atômica, uma tentativa de login ANTES de conferir a senha. Devolve o id da
   * reserva, ou `null` se bloqueado (10 tentativas da `chave`, SHA-256 do e-mail normalizado, ou
   * 30 do `ip` nos últimos 15 minutos, contando as reservas em curso) ou se o `ip` é `null`
   * (falha fechada). Com `null` a senha NÃO deve ser conferida. A reserva conta como falha até
   * `abrirSessao` (com `tentativaId`) dar certo.
   */
  reservarTentativaLogin(chave: Buffer, ip: string | null): Promise<string | null>;
  /** Registra o evento de falha de uma tentativa reservada; `contaId` só vai ao evento de acesso. */
  registrarFalhaLogin(tentativaId: string, contaId?: string | null): Promise<void>;
  /**
   * Abre sessão depois de a senha ser verificada. `null` se a conta não existe, está inativa,
   * sem senha ou se o hash gravado não é mais o `hashVerificado`. Limites por papel:
   * dono/funcionário 3 dias ocioso e 14 dias total; admin 2 h e 12 h.
   */
  abrirSessao(entrada: AbrirSessaoEntrada): Promise<SessaoAberta | null>;
  /** Sessão pelo hash do token, ou `null` se inexistente, revogada, expirada ou ociosa. */
  sessaoPorToken(tokenHash: Buffer): Promise<SessaoAtiva | null>;
  /** Revoga a sessão. `true` se havia sessão ativa. */
  encerrarSessao(tokenHash: Buffer): Promise<boolean>;
  /**
   * Pedido anônimo de redefinição. `null` se não houve pedido aceito (IP ausente, conta
   * inexistente ou inativa, 3 pedidos/hora da conta ou 10/hora do IP): a resposta ao usuário é
   * sempre a mesma. Pedido aceito invalida os anteriores; o token vale 30 minutos e é de uso único.
   */
  pedirRedefinicao(entrada: PedirRedefinicaoEntrada): Promise<RedefinicaoPedida | null>;
  /**
   * Consome o token e grava o novo hash; revoga todas as sessões da conta. Devolve o id da conta,
   * ou `null` se o token não vale (usado, invalidado, expirado, inexistente, conta inativa).
   * Hash fora do formato Argon2id → `ErroDadosInvalidos` e o token NÃO é consumido.
   */
  redefinirSenha(tokenHash: Buffer, novoHash: string): Promise<string | null>;
  /** Admin: cria empresa (e registra evento). Outros papéis → `ErroSemPermissao`. */
  criarEmpresa(sessaoHash: Buffer, entrada: CriarEmpresaEntrada): Promise<EmpresaId>;
  /** Admin: empresas criadas, mais recentes primeiro. */
  listarEmpresas(sessaoHash: Buffer): Promise<EmpresaListada[]>;
  /**
   * Admin: cria conta de dono ou funcionário, sem senha (convite pendente). Com `conviteTokenHash`
   * o token do link de definir senha nasce na mesma transação; envie o e-mail em seguida.
   * Devolve o id da conta.
   */
  criarConta(sessaoHash: Buffer, entrada: CriarContaEntrada): Promise<string>;
  /** Admin: passa a atuar em `empresaId` (ou, com `null`, deixa de atuar). Empresa inexistente → erro. */
  atuarEmEmpresa(sessaoHash: Buffer, empresaId: EmpresaId | null): Promise<void>;
  /**
   * Dono: convida um profissional ativo da empresa dele para o painel (conta de funcionário ligada
   * ao profissional) ou, se o e-mail já é de um funcionário ativo da empresa sem vínculo, só liga.
   * Até 10 convites por hora e 30 por dia por empresa (`ErroLimiteConvites`). Outro papel ou sessão
   * inválida → `ErroSemPermissao`. E-mail de outra conta → `ErroEmailJaCadastrado`.
   */
  convidarProfissional(
    sessaoHash: Buffer,
    entrada: ConvidarProfissionalEntrada,
  ): Promise<ConviteProfissional>;
  /** Dono: situação do acesso dos profissionais que têm conta ligada. */
  acessoDosProfissionais(sessaoHash: Buffer): Promise<AcessoProfissional[]>;
  /**
   * Dono: tira (`ativo = false`: conta inativa, sessões revogadas, links invalidados) ou devolve
   * (`true`) o acesso. `false` = o profissional não tem conta nesta empresa.
   */
  alterarAcessoProfissional(
    sessaoHash: Buffer,
    profissionalId: string,
    ativo: boolean,
  ): Promise<boolean>;
}

function exigirHash32(valor: unknown, nome: string): Buffer {
  if (!Buffer.isBuffer(valor) || valor.length !== 32) {
    throw new TypeError(`${nome} deve ser um Buffer de 32 bytes (SHA-256)`);
  }
  return valor;
}

function codigoPg(erro: unknown): { code?: string; constraint?: string } {
  return typeof erro === "object" && erro !== null ? (erro as { code?: string }) : {};
}

function traduzir(erro: unknown): never {
  const { code, constraint } = codigoPg(erro);
  const mensagem = erro instanceof Error ? erro.message : String(erro);
  if (code === "42501") {
    throw new ErroSemPermissao(mensagem);
  }
  if (code === "P0002") {
    throw mensagem === "profissional_inexistente"
      ? new ErroProfissionalInexistente(mensagem)
      : new ErroEmpresaInexistente(mensagem);
  }
  if (code === "55000" && mensagem === "profissional_inativo") {
    throw new ErroProfissionalInativo(mensagem);
  }
  if (code === "54000" && mensagem === "limite_convites") {
    throw new ErroLimiteConvites(mensagem);
  }
  if (code === "23505" && constraint === "contas_email_key") {
    throw new ErroEmailJaCadastrado(mensagem);
  }
  if (code === "23505" && constraint === "contas_profissional_key") {
    throw new ErroProfissionalJaTemConta(mensagem);
  }
  if (code === "22023" || code === "23514") {
    throw new ErroDadosInvalidos(mensagem);
  }
  throw erro;
}

const comoData = (v: unknown): Date => v as Date;

/** Cria o acesso à plataforma sobre um executor (o pool de zapat_app; nos testes, um pool próprio). */
export function criarPlataforma(executor: Executor): Plataforma {
  async function consultar<L extends pg.QueryResultRow>(
    texto: string,
    valores: unknown[],
  ): Promise<pg.QueryResult<L>> {
    try {
      return await executor.query<L>(texto, valores);
    } catch (erro) {
      return traduzir(erro);
    }
  }
  const empresaOuNula = (v: string | null): EmpresaId | null =>
    v === null ? null : parseEmpresaId(v);

  return {
    async credencialParaLogin(email) {
      const { rows } = await consultar<{
        conta_id: string;
        senha_hash: string | null;
        papel: PapelConta;
        empresa_id: string | null;
        ativo: boolean;
      }>("SELECT * FROM plataforma.credencial_para_login($1)", [email]);
      const r = rows[0];
      if (!r) {
        return null;
      }
      return {
        contaId: r.conta_id,
        senhaHash: r.senha_hash,
        papel: r.papel,
        empresaId: empresaOuNula(r.empresa_id),
        ativo: r.ativo,
      };
    },

    async reservarTentativaLogin(chave, ip) {
      const { rows } = await consultar<{ id: string | null }>(
        "SELECT plataforma.reservar_tentativa_login($1, $2) AS id",
        [exigirHash32(chave, "chave"), ip],
      );
      return rows[0]?.id ?? null;
    },

    async registrarFalhaLogin(tentativaId, contaId = null) {
      await consultar("SELECT plataforma.registrar_falha_login($1, $2)", [tentativaId, contaId]);
    },

    async abrirSessao(e) {
      const { rows } = await consultar<{
        sessao_id: string;
        conta_id: string;
        papel: PapelConta;
        empresa_id: string | null;
        expira_em: Date;
      }>("SELECT * FROM plataforma.abrir_sessao($1, $2, $3, $4, $5, $6, $7)", [
        e.contaId,
        exigirHash32(e.tokenHash, "tokenHash"),
        e.ip,
        e.userAgent,
        e.hashVerificado,
        e.tentativaId ?? null,
        e.novoHashSenha ?? null,
      ]);
      const r = rows[0];
      if (!r) {
        return null;
      }
      return {
        sessaoId: r.sessao_id,
        contaId: r.conta_id,
        papel: r.papel,
        empresaId: empresaOuNula(r.empresa_id),
        expiraEm: comoData(r.expira_em),
      };
    },

    async sessaoPorToken(tokenHash) {
      const { rows } = await consultar<{
        sessao_id: string;
        conta_id: string;
        email: string;
        nome: string;
        papel: PapelConta;
        empresa_id: string | null;
        empresa_atuacao_id: string | null;
        criada_em: Date;
        expira_em: Date;
        profissional_id: string | null;
      }>("SELECT * FROM plataforma.sessao_por_token($1)", [exigirHash32(tokenHash, "tokenHash")]);
      const r = rows[0];
      if (!r) {
        return null;
      }
      return {
        sessaoId: r.sessao_id,
        contaId: r.conta_id,
        email: r.email,
        nome: r.nome,
        papel: r.papel,
        empresaId: empresaOuNula(r.empresa_id),
        empresaAtuacaoId: empresaOuNula(r.empresa_atuacao_id),
        criadaEm: comoData(r.criada_em),
        expiraEm: comoData(r.expira_em),
        profissionalId: r.profissional_id,
      };
    },

    async encerrarSessao(tokenHash) {
      const { rows } = await consultar<{ ok: boolean }>(
        "SELECT plataforma.encerrar_sessao($1) AS ok",
        [exigirHash32(tokenHash, "tokenHash")],
      );
      return rows[0]?.ok === true;
    },

    async pedirRedefinicao(e) {
      const { rows } = await consultar<{ email: string; nome: string }>(
        "SELECT * FROM plataforma.pedir_redefinicao($1, $2, $3)",
        [e.email, exigirHash32(e.tokenHash, "tokenHash"), e.ip],
      );
      const r = rows[0];
      return r ? { email: r.email, nome: r.nome } : null;
    },

    async redefinirSenha(tokenHash, novoHash) {
      const { rows } = await consultar<{ conta_id: string | null }>(
        "SELECT plataforma.redefinir_senha($1, $2) AS conta_id",
        [exigirHash32(tokenHash, "tokenHash"), novoHash],
      );
      return rows[0]?.conta_id ?? null;
    },

    async criarEmpresa(sessaoHash, e) {
      const { rows } = await consultar<{ id: string }>(
        "SELECT plataforma.criar_empresa($1, $2, $3, $4) AS id",
        [
          exigirHash32(sessaoHash, "sessaoHash"),
          e.nomeCadastro,
          e.nome,
          e.fuso ?? "America/Sao_Paulo",
        ],
      );
      return parseEmpresaId(rows[0]?.id);
    },

    async listarEmpresas(sessaoHash) {
      const { rows } = await consultar<{ id: string; nome_cadastro: string; criada_em: Date }>(
        "SELECT * FROM plataforma.listar_empresas($1)",
        [exigirHash32(sessaoHash, "sessaoHash")],
      );
      return rows.map((r) => ({
        id: parseEmpresaId(r.id),
        nomeCadastro: r.nome_cadastro,
        criadaEm: comoData(r.criada_em),
      }));
    },

    async criarConta(sessaoHash, e) {
      const { rows } = await consultar<{ id: string }>(
        "SELECT plataforma.criar_conta($1, $2, $3, $4, $5, $6) AS id",
        [
          exigirHash32(sessaoHash, "sessaoHash"),
          parseEmpresaId(e.empresaId),
          e.email,
          e.nome,
          e.papel,
          e.conviteTokenHash === undefined
            ? null
            : exigirHash32(e.conviteTokenHash, "conviteTokenHash"),
        ],
      );
      const id = rows[0]?.id;
      if (!id) {
        throw new ErroPlataforma("criar_conta não devolveu id");
      }
      return id;
    },

    async atuarEmEmpresa(sessaoHash, empresaId) {
      await consultar("SELECT plataforma.atuar_em_empresa($1, $2)", [
        exigirHash32(sessaoHash, "sessaoHash"),
        empresaId === null ? null : parseEmpresaId(empresaId),
      ]);
    },

    async convidarProfissional(sessaoHash, e) {
      const { rows } = await consultar<{
        conta_id: string | null;
        situacao: "convidada" | "ligada" | "email_em_uso";
      }>("SELECT * FROM plataforma.convidar_profissional($1, $2, $3, $4)", [
        exigirHash32(sessaoHash, "sessaoHash"),
        e.profissionalId,
        e.email,
        exigirHash32(e.conviteTokenHash, "conviteTokenHash"),
      ]);
      const r = rows[0];
      if (!r) {
        throw new ErroPlataforma("convidar_profissional não devolveu a conta");
      }
      if (r.situacao === "email_em_uso" || r.conta_id === null) {
        // O banco registrou a tentativa (conta no limite) e não levanta erro; aqui vira o 409.
        throw new ErroEmailJaCadastrado("email_ja_cadastrado");
      }
      return { contaId: r.conta_id, situacao: r.situacao };
    },

    async acessoDosProfissionais(sessaoHash) {
      const { rows } = await consultar<{
        profissional_id: string;
        email: string;
        situacao: SituacaoAcesso;
      }>("SELECT * FROM plataforma.acesso_dos_profissionais($1)", [
        exigirHash32(sessaoHash, "sessaoHash"),
      ]);
      return rows.map((r) => ({
        profissionalId: r.profissional_id,
        email: r.email,
        situacao: r.situacao,
      }));
    },

    async alterarAcessoProfissional(sessaoHash, profissionalId, ativo) {
      const { rows } = await consultar<{ ok: boolean }>(
        "SELECT plataforma.alterar_acesso_profissional($1, $2, $3) AS ok",
        [exigirHash32(sessaoHash, "sessaoHash"), profissionalId, ativo],
      );
      return rows[0]?.ok === true;
    },
  };
}

/** Plataforma sobre o pool padrão (zapat_app), criado sob demanda. */
export const plataforma: Plataforma = criarPlataforma({
  query: (texto, valores) => obterPool().query(texto, valores),
});
