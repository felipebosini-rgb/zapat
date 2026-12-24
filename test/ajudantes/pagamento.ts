import { randomBytes } from "node:crypto";
import type pg from "pg";
import { acharOuCriarCliente } from "../../src/db/clientes.ts";
import { criarCobrancaNaTransacao } from "../../src/db/cobrancas.ts";
import type { Transacao } from "../../src/db/com-empresa.ts";
import type { Conversa } from "../../src/db/secretaria-conversas.ts";
import { ATOR_LINK_PUBLICO, ATOR_PAGAMENTO, ATOR_SECRETARIA } from "../../src/dominio/atores.ts";
import type { EmpresaId } from "../../src/dominio/empresa-id.ts";
import { type PagamentoRecebido, RESERVA_MIN } from "../../src/dominio/pagamento.ts";
import { gerarCodigoLink } from "../../src/seguranca/token.ts";
import {
  type Ambiente,
  cifradoDeTeste,
  comoDonoAtor,
  semearEmpresa,
  semearProfissional,
  semearServico,
} from "./agenda.ts";
import { hashDe } from "./link-marcacao.ts";
import { abrirConversa, clienteDoTelefone, secretariaDe } from "./secretaria.ts";

/** Ferramentas dos testes de cobrança na reserva (fatia B1, etapa 1). Banco, sem rede nem MP. */

export { ATOR_LINK_PUBLICO, ATOR_PAGAMENTO, ATOR_SECRETARIA };

/** Uma empresa de teste com um serviço que cobra online, um que não cobra e uma profissional. */
export interface Mundo {
  readonly empresa: EmpresaId;
  readonly servicoPago: string;
  readonly servicoLivre: string;
  readonly profissional: string;
  readonly conexao: string;
}

/** Cria o mundo. Sem `conexao: false`, já deixa uma conta do MP ligada. */
export async function mundoPagamento(
  a: Ambiente,
  o: { conexao?: boolean; semCobrar?: boolean } = {},
): Promise<Mundo> {
  const empresa = await semearEmpresa(a);
  const servicoPago = await semearServico(a, empresa, {
    nome: "Corte",
    duracaoMin: 30,
    precoCentavos: 8000,
  });
  const servicoLivre = await semearServico(a, empresa, {
    nome: "Barba",
    duracaoMin: 30,
    precoCentavos: 5000,
  });
  if (o.semCobrar !== true) {
    await cobrarOnline(a, empresa, servicoPago);
  }
  const profissional = await semearProfissional(a, empresa, {
    servicos: [servicoPago, servicoLivre],
  });
  const conexao = o.conexao === false ? "" : await ligarConexao(a, empresa);
  return { empresa, servicoPago, servicoLivre, profissional, conexao };
}

/**
 * Liga (ou troca o estado de) um serviço para cobrar online. Grava como dono só por ser semente: o
 * app TEM permissão de UPDATE na coluna (o GRANT de `servicos` é da tabela inteira,
 * `20261218000002_configuracao.sql:51`).
 */
export async function cobrarOnline(
  a: Ambiente,
  empresa: EmpresaId,
  servico: string,
): Promise<void> {
  await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
    c.query("UPDATE public.servicos SET cobrar_online = true WHERE empresa_id = $1 AND id = $2", [
      empresa,
      servico,
    ]),
  );
}

export interface OpcoesConexao {
  readonly mpUsuario?: string;
  readonly estado?: "ligada" | "encerrando" | "sem_acesso" | "desligada";
  readonly ambiente?: "teste" | "producao";
}

/** Grava uma conexão com a conta do MP (ator: uma pessoa da empresa, como ao ligar). Devolve o id. */
export async function ligarConexao(
  a: Ambiente,
  empresa: EmpresaId,
  o: OpcoesConexao = {},
): Promise<string> {
  const estado = o.estado ?? "ligada";
  const apagar = estado === "encerrando" ? new Date(Date.now() + 30 * 86_400_000) : null;
  return a.comEmpresa(
    empresa,
    async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO public.mp_conexoes
           (empresa_id, mp_usuario, ambiente, estado, ligada_por, apagar_chave_em)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [empresa, o.mpUsuario ?? "1234567890", o.ambiente ?? "producao", estado, a.ator, apagar],
      );
      return rows[0]?.id ?? "";
    },
    { atorId: a.ator },
  );
}

/** Um segredo de mentira no formato cifrado (1 + 40 bytes). O teste não decifra: só prova o formato. */
export function cifradoFalso(): Buffer {
  return Buffer.concat([Buffer.from([1]), randomBytes(40)]);
}

export interface OpcoesReserva {
  readonly inicio: Date;
  readonly telefone: string;
  readonly nome?: string;
  readonly fim?: Date;
  readonly servico?: string;
  /** Padrão: agora. Com `reservaAte` no passado, simula reserva vencida. */
  readonly criadaEm?: Date;
  /** Padrão: criadaEm + 15 min. */
  readonly reservaAte?: Date;
  /** Se verdadeiro, já grava o checkout (estado `aguardando`), como o laço faria depois do MP. */
  readonly checkout?: boolean;
}

export interface Reserva {
  readonly agendamentoId: string;
  readonly cobrancaId: string;
  readonly token: string;
  readonly referencia: string;
  readonly clienteId: string;
  readonly valorCentavos: number;
  readonly checkoutId: string | null;
  readonly checkoutUrl: string | null;
}

/**
 * Semeia uma reserva pelo link: cliente, agendamento `proposto` (origem link, ator do link), código de
 * gestão e cobrança `criando`, tudo na mesma transação. Com `checkout: true`, grava o endereço numa
 * segunda transação do ator de pagamento.
 */
export async function semearReserva(a: Ambiente, m: Mundo, o: OpcoesReserva): Promise<Reserva> {
  const token = gerarCodigoLink();
  const referencia = gerarCodigoLink();
  const criadaEm = o.criadaEm ?? new Date();
  const reservaAte = o.reservaAte ?? new Date(criadaEm.getTime() + RESERVA_MIN * 60_000);
  const fim = o.fim ?? new Date(o.inicio.getTime() + 30 * 60_000);
  const nome = o.nome ?? "Maria da Silva";
  const cliente = await acharOuCriarCliente(m.empresa, a.ator, {
    nome,
    telefone: o.telefone,
  });
  const servico = o.servico ?? m.servicoPago;
  const reserva = await a.comEmpresa(
    m.empresa,
    async (tx) => {
      const sv = await tx.query<{ preco_centavos: number }>(
        "SELECT preco_centavos FROM public.servicos WHERE id = $1",
        [servico],
      );
      const valor = sv.rows[0]?.preco_centavos ?? 0;
      const ag = await tx.query<{ id: string }>(
        `INSERT INTO public.agendamentos
           (empresa_id, profissional_id, servico_id, periodo, status, cliente_nome,
            preco_centavos, origem, cliente_id, criado_em)
         VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), 'proposto',
                 $6, $7, 'link', $8, $9)
         RETURNING id`,
        [
          m.empresa,
          m.profissional,
          servico,
          o.inicio,
          fim,
          cifradoDeTeste(m.empresa, "agendamentos.cliente_nome", nome),
          valor,
          cliente.id,
          criadaEm,
        ],
      );
      const agendamentoId = ag.rows[0]?.id ?? "";
      await tx.query(
        `INSERT INTO public.agendamentos_gestao (agendamento_id, empresa_id, token_hash)
         VALUES ($1, $2, $3)`,
        [agendamentoId, m.empresa, hashDe(token)],
      );
      const co = await tx.query<{ id: string }>(
        `INSERT INTO public.cobrancas
           (empresa_id, agendamento_id, conexao_id, referencia, valor_centavos, reserva_ate,
            criado_em)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id`,
        [m.empresa, agendamentoId, m.conexao, referencia, valor, reservaAte, criadaEm],
      );
      return {
        agendamentoId,
        cobrancaId: co.rows[0]?.id ?? "",
        token,
        referencia,
        clienteId: cliente.id,
        valorCentavos: valor,
        checkoutId: null,
        checkoutUrl: null,
      } satisfies Reserva;
    },
    { atorId: ATOR_LINK_PUBLICO },
  );
  if (o.checkout !== true) {
    return reserva;
  }
  const checkoutId = `pref-${referencia.slice(0, 16)}`;
  const checkoutUrl = `https://www.mercadopago.com.br/checkout/v1/redirect?pref_id=${checkoutId}`;
  await a.comEmpresa(
    m.empresa,
    (tx) =>
      tx.query(
        `UPDATE public.cobrancas SET estado = 'aguardando', checkout_id = $2, checkout_url = $3
          WHERE id = $1`,
        [reserva.cobrancaId, checkoutId, checkoutUrl],
      ),
    { atorId: ATOR_PAGAMENTO },
  );
  return { ...reserva, checkoutId, checkoutUrl };
}

/** Um agendamento confirmado pelo link num serviço que NÃO cobra online (o caso que não precisa de pagamento). */
export async function semearConfirmadoLink(
  a: Ambiente,
  m: Mundo,
  inicio: Date,
  telefone: string,
): Promise<{ agendamentoId: string; clienteId: string }> {
  const cliente = await acharOuCriarCliente(m.empresa, a.ator, {
    nome: "Cliente Confirmado",
    telefone,
  });
  const id = await a.comEmpresa(
    m.empresa,
    async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO public.agendamentos
           (empresa_id, profissional_id, servico_id, periodo, status, cliente_nome,
            preco_centavos, origem, cliente_id)
         VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), 'confirmado',
                 $6, 5000, 'link', $7)
         RETURNING id`,
        [
          m.empresa,
          m.profissional,
          m.servicoLivre,
          inicio,
          new Date(inicio.getTime() + 30 * 60_000),
          cifradoDeTeste(m.empresa, "agendamentos.cliente_nome", "Cliente Confirmado"),
          cliente.id,
        ],
      );
      return rows[0]?.id ?? "";
    },
    { atorId: ATOR_LINK_PUBLICO },
  );
  return { agendamentoId: id, clienteId: cliente.id };
}

export interface OpcoesPagamento {
  readonly mpPagamento?: string;
  readonly situacao?: string;
  readonly valorCentavos?: number;
  readonly destino?: "nenhum" | "confirmou" | "devolver";
  readonly devolvidoCentavos?: number;
}

let sequenciaMp = 1_000_000;

/** INSERT de pagamento dentro de uma transação já aberta (ator de pagamento). Devolve o id. */
export async function inserirPagamento(
  tx: Transacao,
  empresa: EmpresaId,
  cobrancaId: string,
  o: OpcoesPagamento = {},
): Promise<string> {
  sequenciaMp += 1;
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO public.pagamentos
       (empresa_id, cobranca_id, mp_pagamento, situacao, valor_centavos, devolvido_centavos,
        destino, aprovado_em)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now())
     RETURNING id`,
    [
      empresa,
      cobrancaId,
      o.mpPagamento ?? String(sequenciaMp),
      o.situacao ?? "approved",
      o.valorCentavos ?? 8000,
      o.devolvidoCentavos ?? 0,
      o.destino ?? "nenhum",
    ],
  );
  return rows[0]?.id ?? "";
}

/**
 * Confirma uma reserva com o pagamento aprovado, do valor certo, numa só transação do ator de
 * pagamento (pagamento `confirmou` + agendamento `confirmado`). Devolve o id do pagamento.
 */
export async function confirmarComPagamento(
  a: Ambiente,
  m: Mundo,
  r: Pick<Reserva, "agendamentoId" | "cobrancaId" | "valorCentavos">,
): Promise<string> {
  return a.comEmpresa(
    m.empresa,
    async (tx) => {
      const pagamento = await inserirPagamento(tx, m.empresa, r.cobrancaId, {
        destino: "confirmou",
        valorCentavos: r.valorCentavos,
      });
      await tx.query("UPDATE public.agendamentos SET status = 'confirmado' WHERE id = $1", [
        r.agendamentoId,
      ]);
      return pagamento;
    },
    { atorId: ATOR_PAGAMENTO },
  );
}

/** Marca como expirado (só o pagamento pode, e só com a reserva vencida). */
export async function expirarPeloPagamento(
  a: Ambiente,
  m: Mundo,
  agendamentoId: string,
): Promise<void> {
  await a.comEmpresa(
    m.empresa,
    (tx) =>
      tx.query("UPDATE public.agendamentos SET status = 'expirado' WHERE id = $1", [agendamentoId]),
    { atorId: ATOR_PAGAMENTO },
  );
}

/** Um horário de referência no dia de teste (funcionamento de São Paulo, sem horário de verão). */
export const DIA = "2027-02-08";

/** Reserva já vencida: criada há 1 h e com a reserva acabada há 45 min (o relógio é o de agora). */
export function vencida(): { criadaEm: Date; reservaAte: Date } {
  const agora = Date.now();
  return { criadaEm: new Date(agora - 60 * 60_000), reservaAte: new Date(agora - 45 * 60_000) };
}

/**
 * Lê como dono. Tabelas de `public` têm FORCE RLS: sem o contexto da empresa a leitura volta vazia
 * (sem erro). Por isso, para tabelas de empresa, passe a empresa (o SELECT roda em comoDonoAtor).
 * Tabelas de `plataforma` e de catálogo não precisam.
 */
export async function donoQuery<T extends pg.QueryResultRow>(
  a: Ambiente,
  sql: string,
  valores: unknown[] = [],
  empresa?: EmpresaId,
): Promise<T[]> {
  if (empresa === undefined) {
    const { rows } = await a.dono.query<T>(sql, valores);
    return rows;
  }
  return comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
    const { rows } = await c.query<T>(sql, valores);
    return rows;
  });
}

/** O recebedor e o ambiente de `ligarConexao` por padrão (a conta de teste da empresa). */
export const RECEBEDOR_TESTE = "1234567890";

/**
 * O que o MP informaria de um pagamento APROVADO da cobrança (valor igual ao cobrado, moeda BRL, sem
 * devolução). `extra` troca um campo por vez para os casos de borda.
 */
export function aprovado(
  referencia: string,
  mpPagamento: string,
  valorCentavos = 8000,
  extra: Partial<PagamentoRecebido> = {},
): PagamentoRecebido {
  return {
    mpPagamento,
    referencia,
    recebedor: RECEBEDOR_TESTE,
    ambiente: "producao",
    moeda: "BRL",
    situacao: "approved",
    valorCentavos,
    devolvidoCentavos: 0,
    taxaCentavos: null,
    liquidoCentavos: null,
    aprovadoEm: new Date(),
    ...extra,
  };
}

/** Lê uma linha de cobrança do agendamento como dono (o estado e o endereço, para asserir). */
export async function cobrancaDoAgendamento(
  a: Ambiente,
  empresa: EmpresaId,
  agendamentoId: string,
): Promise<{
  id: string;
  estado: string;
  checkout_url: string | null;
  referencia: string;
  valor_centavos: number;
  reserva_ate: string;
  conferir_em: Date | null;
  criado_em: Date;
} | null> {
  const linhas = await donoQuery<{
    id: string;
    estado: string;
    checkout_url: string | null;
    referencia: string;
    valor_centavos: number;
    reserva_ate: string;
    conferir_em: Date | null;
    criado_em: Date;
  }>(
    a,
    `SELECT id, estado, checkout_url, referencia, valor_centavos, reserva_ate::text AS reserva_ate,
            conferir_em, criado_em
       FROM public.cobrancas WHERE agendamento_id = $1`,
    [agendamentoId],
    empresa,
  );
  return linhas[0] ?? null;
}

/** O status de um agendamento, lido como dono. */
export async function statusDoAgendamento(
  a: Ambiente,
  empresa: EmpresaId,
  agendamentoId: string,
): Promise<string | undefined> {
  const linhas = await donoQuery<{ status: string }>(
    a,
    "SELECT status FROM public.agendamentos WHERE id = $1",
    [agendamentoId],
    empresa,
  );
  return linhas[0]?.status;
}

/** Os pagamentos e as devoluções de uma cobrança, como dono (destino, situação e motivo). */
export async function pagamentosDaCobranca(
  a: Ambiente,
  empresa: EmpresaId,
  cobrancaId: string,
): Promise<
  {
    mp_pagamento: string;
    situacao: string;
    destino: string;
    valor_centavos: number;
    devolvido_centavos: number;
    motivo: string | null;
    devolucao_estado: string | null;
  }[]
> {
  return donoQuery(
    a,
    `SELECT p.mp_pagamento, p.situacao, p.destino, p.valor_centavos, p.devolvido_centavos,
            d.motivo, d.estado AS devolucao_estado
       FROM public.pagamentos p
       LEFT JOIN public.devolucoes d ON d.empresa_id = p.empresa_id AND d.pagamento_id = p.id
      WHERE p.cobranca_id = $1
      ORDER BY p.criado_em, p.id`,
    [cobrancaId],
    empresa,
  );
}

/** Um orçamento de desconto aceito, com o cliente da conversa, e o que a reserva precisa dele. */
export interface OrcamentoAceito {
  readonly conversa: Conversa;
  readonly clienteId: string;
  readonly orcamentoId: string;
  readonly valorCentavos: number;
}

/**
 * Semeia só o orçamento de desconto `aceito` (o prazo no futuro; `vencerPrazo` o vence): conversa do
 * WhatsApp do cliente e o orçamento, com o preço de 8000 e o desconto (padrão 20 %: vale 6400).
 * O orçamento nasce aceito por aqui: o gatilho de transição só deixa um desconto chegar a `aceito`
 * passando por `enviado`, e o teste não precisa dessa história. Desligado só nesta transação.
 */
export async function semearOrcamentoAceito(
  a: Ambiente,
  m: Mundo,
  o: { telefone: string; percentual?: number; servico?: "pago" | "livre" },
): Promise<OrcamentoAceito> {
  const conversa = await abrirConversa(secretariaDe(a), m.empresa, {
    canal: "whatsapp",
    telefone: o.telefone,
  });
  const clienteId = await clienteDoTelefone(a, m.empresa, o.telefone);
  const percentual = o.percentual ?? 20;
  // Serviço pago (8000, padrão) ou o livre (5000): o orçamento é do serviço que a reserva usa.
  const servicoId = o.servico === "livre" ? m.servicoLivre : m.servicoPago;
  const precoTabela = o.servico === "livre" ? 5000 : 8000;
  const valorCentavos = precoTabela - Math.floor((precoTabela * percentual) / 100);
  const orcamentoId = await comoDonoAtor(a.dono, m.empresa, ATOR_SECRETARIA, async (c) => {
    await c.query("ALTER TABLE public.orcamentos DISABLE TRIGGER orcamentos_1_transicao");
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO public.orcamentos
         (empresa_id, conversa_id, telefone_indice, teste, origem, servico_id, tipo_preco,
          preco_tabela_centavos, percentual_pedido, estado, valor_centavos, valido_ate,
          enviado_em, aprovado_por, respondido_em)
       VALUES ($1, $2, $3, $4, 'desconto', $5, 'fixo', $6, $7, 'aceito', $8,
               clock_timestamp() + interval '7 days', clock_timestamp() - interval '1 day',
               $9, clock_timestamp() - interval '1 hour')
       RETURNING id`,
      [
        m.empresa,
        conversa.id,
        conversa.telefoneIndice,
        conversa.teste,
        servicoId,
        precoTabela,
        percentual,
        valorCentavos,
        a.ator,
      ],
    );
    await c.query("ALTER TABLE public.orcamentos ENABLE TRIGGER orcamentos_1_transicao");
    return rows[0]?.id ?? "";
  });
  return { conversa, clienteId, orcamentoId, valorCentavos };
}

/** O que `semearPropostaComOrcamento` devolve: ids e a referência da cobrança, para o teste seguir. */
export interface PropostaComOrcamento {
  readonly empresa: EmpresaId;
  readonly conversa: Conversa;
  readonly clienteId: string;
  readonly propostaId: string;
  readonly orcamentoId: string;
  readonly agendamentoId: string;
  readonly cobrancaId: string;
  readonly referencia: string;
  readonly valorCentavos: number;
}

export interface OpcoesPropostaComOrcamento {
  readonly inicio: Date;
  readonly telefone: string;
  /** Desconto sobre o preço do serviço (padrão 20 %: 8000 vira 6400). */
  readonly percentual?: number;
  /** Outra reserva com um orçamento que já existe: não cria orçamento novo (valor é o dele). */
  readonly orcamentoExistente?: { readonly orcamentoId: string; readonly valorCentavos: number };
  /** Reserva já vencida: a cobrança nasce com a janela passada (`reserva_ate` há 30 minutos). */
  readonly reservaVencida?: boolean;
}

/**
 * Semeia o que a secretária gravaria ao reservar com um orçamento de desconto aceito (a etapa 1 ainda
 * não grava `proposto`): conversa do WhatsApp do cliente, orçamento `aceito` (ou o existente),
 * proposta `confirmada` que usa o orçamento (`paga_ao_reservar` verdadeiro), agendamento `proposto`
 * de origem `secretaria` e a cobrança do valor com desconto. Só o banco: a secretária não é chamada.
 */
export async function semearPropostaComOrcamento(
  a: Ambiente,
  m: Mundo,
  o: OpcoesPropostaComOrcamento,
): Promise<PropostaComOrcamento> {
  const nome = "Cliente com orçamento";
  const orcamento =
    o.orcamentoExistente === undefined
      ? await semearOrcamentoAceito(a, m, {
          telefone: o.telefone,
          ...(o.percentual === undefined ? {} : { percentual: o.percentual }),
        })
      : null;
  const conversa =
    orcamento?.conversa ??
    (await abrirConversa(secretariaDe(a), m.empresa, { canal: "whatsapp", telefone: o.telefone }));
  const clienteId = orcamento?.clienteId ?? (await clienteDoTelefone(a, m.empresa, o.telefone));
  const orcamentoId = orcamento?.orcamentoId ?? o.orcamentoExistente?.orcamentoId ?? "";
  const valorCentavos = orcamento?.valorCentavos ?? o.orcamentoExistente?.valorCentavos ?? 0;

  return a.comEmpresa(
    m.empresa,
    async (tx) => {
      const fim = new Date(o.inicio.getTime() + 30 * 60_000);
      const ag = await tx.query<{ id: string }>(
        `INSERT INTO public.agendamentos
           (empresa_id, profissional_id, servico_id, periodo, status, cliente_nome,
            preco_centavos, origem, cliente_id)
         VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), 'proposto',
                 $6, $7, 'secretaria', $8)
         RETURNING id`,
        [
          m.empresa,
          m.profissional,
          m.servicoPago,
          o.inicio,
          fim,
          cifradoDeTeste(m.empresa, "agendamentos.cliente_nome", nome),
          valorCentavos,
          clienteId,
        ],
      );
      const agendamentoId = ag.rows[0]?.id ?? "";
      let cobrancaId: string;
      if (o.reservaVencida === true) {
        const { rows } = await tx.query<{ id: string }>(
          `INSERT INTO public.cobrancas
             (empresa_id, agendamento_id, conexao_id, referencia, valor_centavos, reserva_ate,
              criado_em)
           VALUES ($1, $2, $3, $4, $5, now() - interval '30 minutes', now() - interval '1 hour')
           RETURNING id`,
          [m.empresa, agendamentoId, m.conexao, gerarCodigoLink(), valorCentavos],
        );
        cobrancaId = rows[0]?.id ?? "";
      } else {
        cobrancaId = await criarCobrancaNaTransacao(tx, {
          empresaId: m.empresa,
          agendamentoId,
          conexaoId: m.conexao,
          valorCentavos,
        });
      }
      const { rows: ref } = await tx.query<{ referencia: string }>(
        "SELECT referencia FROM public.cobrancas WHERE id = $1",
        [cobrancaId],
      );
      const { rows: pr } = await tx.query<{ id: string }>(
        `INSERT INTO public.propostas_agendamento
           (empresa_id, conversa_id, tipo, servico_id, profissional_id, inicio, duracao_min,
            preco_centavos, cliente_nome, seq_mensagem_cliente, estado, criada_em, expira_em,
            agendamento_id, resolvida_em, orcamento_id, paga_ao_reservar)
         VALUES ($1, $2, 'marcar', $3, $4, $5, 30, $6, $7, 1, 'confirmada', now(),
                 now() + interval '15 minutes', $8, now(), $9, true)
         RETURNING id`,
        [
          m.empresa,
          conversa.id,
          m.servicoPago,
          m.profissional,
          o.inicio,
          valorCentavos,
          cifradoDeTeste(m.empresa, "propostas_agendamento.cliente_nome", nome),
          agendamentoId,
          orcamentoId,
        ],
      );
      return {
        empresa: m.empresa,
        conversa,
        clienteId,
        propostaId: pr[0]?.id ?? "",
        orcamentoId,
        agendamentoId,
        cobrancaId,
        referencia: ref[0]?.referencia ?? "",
        valorCentavos,
      } satisfies PropostaComOrcamento;
    },
    { atorId: ATOR_SECRETARIA },
  );
}
