import { createHash } from "node:crypto";
import { type Cofre, obterCofre } from "../../src/db/chaves.ts";
import { acharOuCriarCliente } from "../../src/db/clientes.ts";
import {
  criarLinkMarcacao,
  type DestinoRemarcacaoLink,
  type LinkMarcacao,
} from "../../src/db/link-marcacao.ts";
import { ATOR_LINK_PUBLICO } from "../../src/dominio/atores.ts";
import type { EmpresaId } from "../../src/dominio/empresa-id.ts";
import { gerarCodigoLink } from "../../src/seguranca/token.ts";
import {
  type Ambiente,
  cifradoDeTeste,
  comoDonoAtor,
  semearEmpresa,
  semearProfissional,
  semearServico,
} from "./agenda.ts";
import { semearLink } from "./link.ts";

/** Ferramentas dos testes de marcar pelo link público (fatia 1.3d, banco). */

/** Instante-base de uma empresa sem link: tudo o que existe nasceu depois dele. */
const EPOCA = "1970-01-01 00:00:00+00";

/**
 * `gestao_valida_desde` do link da empresa, em texto com microssegundos, como `marcacaoDoLink` o
 * entrega à rota. (Lido como dono: a tabela de plataforma não é legível pela aplicação.)
 */
export async function validaDesdeDe(a: Ambiente, empresa: EmpresaId): Promise<string> {
  const { rows } = await a.dono.query<{ t: string }>(
    "SELECT gestao_valida_desde::text AS t FROM plataforma.links_agendamento WHERE empresa_id = $1",
    [empresa],
  );
  return rows[0]?.t ?? EPOCA;
}

/**
 * O módulo do link com o último argumento das operações de gestão OPCIONAL: sem ele, usa o instante
 * atual do link da empresa (o que a rota faria depois de `marcacaoDoLink`). Os testes de
 * invalidação passam o instante explícito.
 */
export interface LinkDeTeste
  extends Omit<LinkMarcacao, "gestaoPorToken" | "cancelarPeloLink" | "remarcarPeloLink"> {
  gestaoPorToken(
    empresaId: EmpresaId,
    token: string,
    mostrarPrecos: boolean,
    gestaoValidaDesde?: string,
  ): ReturnType<LinkMarcacao["gestaoPorToken"]>;
  cancelarPeloLink(
    empresaId: EmpresaId,
    token: string,
    gestaoValidaDesde?: string,
  ): ReturnType<LinkMarcacao["cancelarPeloLink"]>;
  remarcarPeloLink(
    empresaId: EmpresaId,
    token: string,
    destino: DestinoRemarcacaoLink,
    tokenNovo: string,
    gestaoValidaDesde?: string,
  ): ReturnType<LinkMarcacao["remarcarPeloLink"]>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A condição que a página de confirmar mostra AGORA para o serviço, escrita à mão no teste: `""`,
 * `"8000-local"` ou `"8000-online"`. De propósito não importa `src/dominio/condicao-mostrada.ts`: o
 * teste conferiria a função com ela mesma. `haPagamento`: o servidor tem conta para cobrar; `mostrarPrecos`:
 * a escolha da empresa. Serviço que não existe, ou id fora do formato: `""`.
 */
export async function condicaoDoServico(
  a: Ambiente,
  empresa: EmpresaId,
  servicoId: string,
  o: { mostrarPrecos?: boolean; haPagamento?: boolean } = {},
): Promise<string> {
  if (!UUID.test(servicoId)) {
    return "";
  }
  const { rows } = await a.comEmpresa(
    empresa,
    (tx) =>
      tx.query<{ preco_centavos: number; tipo_preco: string; cobrar_online: boolean }>(
        "SELECT preco_centavos, tipo_preco, cobrar_online FROM public.servicos WHERE id = $1",
        [servicoId],
      ),
    { atorId: a.ator },
  );
  const s = rows[0];
  if (s === undefined) {
    return "";
  }
  // Cobra ao reservar: o valor aparece, e paga-se online. Senão, o valor aparece só se a empresa
  // mostra preços e o serviço é de preço fixo.
  if (s.cobrar_online && o.haPagamento === true) {
    return `${s.preco_centavos}-online`;
  }
  if (o.mostrarPrecos === true && s.tipo_preco === "fixo") {
    return `${s.preco_centavos}-local`;
  }
  return "";
}

/**
 * O módulo do link sobre o pool do ambiente (o caminho da aplicação) e o cofre da aplicação.
 * `cobrancaDisponivel` liga a marcação de serviço que cobra online (padrão: desligada, como hoje).
 * Sem o 4º argumento, `marcarPeloLink` envia a condição que a página mostraria agora (preços
 * escondidos, como a página padrão), para que o teste de marcação não caia na conferência.
 */
export function linkDe(
  a: Ambiente,
  cofre: Cofre = obterCofre(),
  cobrancaDisponivel = false,
): LinkDeTeste {
  const real = criarLinkMarcacao({ comEmpresa: a.comEmpresa, cofre, cobrancaDisponivel });
  // A conexão do dono é uma só: pedidos simultâneos do teste fazem fila (o `pg` reclama de duas
  // consultas ao mesmo tempo no mesmo cliente).
  let fila: Promise<unknown> = Promise.resolve();
  const desde = (e: EmpresaId, dado: string | undefined): Promise<string> => {
    if (dado !== undefined) {
      return Promise.resolve(dado);
    }
    const lido = fila.then(() => validaDesdeDe(a, e));
    fila = lido.catch(() => undefined);
    return lido;
  };
  return {
    marcarPeloLink: async (e, d, t, v) =>
      real.marcarPeloLink(
        e,
        d,
        t,
        v ?? {
          condicao: await condicaoDoServico(a, e, d.servicoId, { haPagamento: cobrancaDisponivel }),
          mostrarPrecos: false,
        },
      ),
    horarioLivreNoLink: (e, c) => real.horarioLivreNoLink(e, c),
    gestaoPorToken: async (e, t, m, v) => real.gestaoPorToken(e, t, m, await desde(e, v)),
    cancelarPeloLink: async (e, t, v) => real.cancelarPeloLink(e, t, await desde(e, v)),
    remarcarPeloLink: async (e, t, d, n, v) => real.remarcarPeloLink(e, t, d, n, await desde(e, v)),
  };
}

/** SHA-256 do token, como o banco o guarda. */
export const hashDe = (token: string): Buffer => createHash("sha256").update(token).digest();

/** Token novo de gestão (o mesmo formato do código do link: 22 caracteres base64url). */
export const tokenNovo = (): string => gerarCodigoLink();

/** Telefone celular brasileiro válido e diferente para cada `n` (formato nacional digitado). */
export const fone = (n: number): string => `119${String(10_000_000 + n)}`;

/** Liga "permitir marcar" no link já semeado (como dono: a tabela não tem RLS). */
export async function permitirMarcar(a: Ambiente, empresa: EmpresaId): Promise<void> {
  await a.dono.query(
    "UPDATE plataforma.links_agendamento SET permitir_marcar = true WHERE empresa_id = $1",
    [empresa],
  );
}

export interface MundoLink {
  readonly empresa: EmpresaId;
  readonly servico: string;
  readonly profissional: string;
  readonly codigo: string;
}

/**
 * Empresa de São Paulo (semana padrão), serviço "Corte" (30 min, R$ 50,00), profissional "Ju" que
 * o faz e link marcável. Não apaga nada (use `limparTudo` antes).
 */
export async function mundoLink(
  a: Ambiente,
  o: { nome?: string; antecedenciaMin?: number; fuso?: string } = {},
): Promise<MundoLink> {
  const empresa = await semearEmpresa(a, {
    ...(o.nome === undefined ? {} : { nome: o.nome }),
    ...(o.antecedenciaMin === undefined ? {} : { antecedenciaMin: o.antecedenciaMin }),
    ...(o.fuso === undefined ? {} : { fuso: o.fuso }),
  });
  const servico = await semearServico(a, empresa);
  const profissional = await semearProfissional(a, empresa, { servicos: [servico] });
  const codigo = await semearLink(a.dono, empresa);
  await permitirMarcar(a, empresa);
  return { empresa, servico, profissional, codigo };
}

export interface LinhaAgendamentoDoBanco {
  readonly id: string;
  readonly profissional_id: string;
  readonly servico_id: string;
  readonly inicio: Date;
  readonly fim: Date;
  readonly status: string;
  readonly origem: string;
  readonly cliente_id: string | null;
  readonly cliente_nome: Buffer;
  readonly preco_centavos: number;
  readonly remarcado_de_id: string | null;
  readonly motivo_cancelamento: Buffer | null;
  readonly criado_em: Date;
}

/** Todos os agendamentos da empresa, lidos como dono (sem a camada TS), pelo início. */
export async function agendamentosDe(
  a: Ambiente,
  empresa: EmpresaId,
): Promise<LinhaAgendamentoDoBanco[]> {
  return comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
    const { rows } = await c.query<LinhaAgendamentoDoBanco>(
      `SELECT id, profissional_id, servico_id, lower(periodo) AS inicio, upper(periodo) AS fim,
              status, origem, cliente_id, cliente_nome, preco_centavos, remarcado_de_id,
              motivo_cancelamento, criado_em
         FROM public.agendamentos ORDER BY lower(periodo), id`,
    );
    return rows;
  });
}

export interface LinhaClienteDoBanco {
  readonly id: string;
  readonly nome: Buffer;
  readonly telefone: Buffer;
  readonly telefone_indice: Buffer;
}

export async function clientesDe(a: Ambiente, empresa: EmpresaId): Promise<LinhaClienteDoBanco[]> {
  return comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
    const { rows } = await c.query<LinhaClienteDoBanco>(
      "SELECT id, nome, telefone, telefone_indice FROM public.clientes ORDER BY criado_em, id",
    );
    return rows;
  });
}

export interface LinhaGestaoDoBanco {
  readonly agendamento_id: string;
  readonly empresa_id: string;
  readonly token_hash: Buffer;
}

export async function gestoesDe(a: Ambiente, empresa: EmpresaId): Promise<LinhaGestaoDoBanco[]> {
  return comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
    const { rows } = await c.query<LinhaGestaoDoBanco>(
      "SELECT agendamento_id, empresa_id, token_hash FROM public.agendamentos_gestao ORDER BY criado_em, agendamento_id",
    );
    return rows;
  });
}

export interface LinhaAuditoria {
  readonly ator_id: string | null;
  readonly tabela: string;
  readonly registro_id: string | null;
  readonly acao: string;
  readonly antes: Record<string, unknown> | null;
  readonly depois: Record<string, unknown> | null;
}

/** Linhas de public.auditoria da tabela dada, da mais antiga para a mais nova. */
export async function auditoriaDe(
  a: Ambiente,
  empresa: EmpresaId,
  tabela: string,
): Promise<LinhaAuditoria[]> {
  return comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
    const { rows } = await c.query<LinhaAuditoria>(
      `SELECT ator_id, tabela, registro_id, acao, antes, depois
         FROM public.auditoria WHERE tabela = $1 ORDER BY criado_em, id`,
      [tabela],
    );
    return rows;
  });
}

export interface AgendamentoDoLinkSemeado {
  readonly id: string;
  readonly token: string;
  readonly clienteId: string;
}

/**
 * Semeia, como dono e com o ator do link, um agendamento "pelo link" (cliente, agendamento e a
 * gestão do token), sem passar por `marcarPeloLink`: serve a horários que a marcação recusaria
 * (passado, dentro da antecedência) e a datas de criação explícitas.
 */
export async function semearAgendamentoDoLink(
  a: Ambiente,
  m: { empresa: EmpresaId; servico: string; profissional: string },
  o: {
    inicio: Date;
    fim: Date;
    telefone: string;
    nome?: string;
    token?: string;
    status?: "confirmado" | "cancelado" | "remarcado";
    criadoEm?: Date;
  },
): Promise<AgendamentoDoLinkSemeado> {
  const token = o.token ?? tokenNovo();
  const cliente = await acharOuCriarCliente(m.empresa, a.ator, {
    nome: o.nome ?? "Cliente Semeado",
    telefone: o.telefone,
  });
  const id = await comoDonoAtor(a.dono, m.empresa, ATOR_LINK_PUBLICO, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO public.agendamentos
         (empresa_id, profissional_id, servico_id, periodo, cliente_nome, preco_centavos, origem,
          cliente_id, criado_em)
       VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), $6, 5000, 'link', $7,
               COALESCE($8::timestamptz, now()))
       RETURNING id`,
      [
        m.empresa,
        m.profissional,
        m.servico,
        o.inicio,
        o.fim,
        cifradoDeTeste(m.empresa, "agendamentos.cliente_nome", o.nome ?? "Cliente Semeado"),
        cliente.id,
        o.criadoEm ?? null,
      ],
    );
    const novo = rows[0]?.id ?? "";
    await c.query(
      `INSERT INTO public.agendamentos_gestao (agendamento_id, empresa_id, token_hash)
       VALUES ($1, $2, $3)`,
      [novo, m.empresa, hashDe(token)],
    );
    if (o.status === "cancelado" || o.status === "remarcado") {
      await c.query("UPDATE public.agendamentos SET status = $2 WHERE id = $1", [novo, o.status]);
    }
    return novo;
  });
  return { id, token, clienteId: cliente.id };
}
