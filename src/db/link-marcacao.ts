import {
  CLIENTE_NOME_MAX,
  DIAS_LINK_PUBLICO,
  ehMinutoInteiro,
  LIMITE_FUTUROS_LINK_POR_TELEFONE,
  lerTextoObrigatorio,
} from "../dominio/agenda.ts";
import { ATOR_LINK_PUBLICO } from "../dominio/atores.ts";
import { condicaoQueAPaginaMostra, textoDaCondicao } from "../dominio/condicao-mostrada.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import {
  type AmbienteMp,
  type EstadoDevolucao,
  LIMITE_PROPOSTOS_POR_CLIENTE,
  type MotivoDevolucao,
  type SituacaoMp,
} from "../dominio/pagamento.ts";
import {
  resumirSituacoes,
  type SituacaoDaDevolucao,
  situacaoDaDevolucao,
} from "../dominio/selo-pagamento.ts";
import { normalizarTelefone } from "../dominio/telefone.ts";
import { lerUuid } from "../dominio/uuid.ts";
import { hashToken, pareceCodigoLink } from "../seguranca/token.ts";
import { type CifradorEmpresa, type Cofre, obterCofre } from "./chaves.ts";
import {
  acharOuCriarClienteNaTransacao,
  type ClienteCifrado,
  ErroEmpresaInexistente,
  prepararCliente,
} from "./clientes.ts";
import {
  cobrancaDoAgendamentoNaTransacao,
  conexaoLigadaNaTransacao,
  criarCobrancaNaTransacao,
  propostosDoClienteNaTransacao,
} from "./cobrancas.ts";
import { type ComEmpresa, comEmpresa as comEmpresaPadrao, type Transacao } from "./com-empresa.ts";
import {
  horarioLivreNaTransacao,
  type ServicoDoProfissional,
  servicoDoProfissionalNaTransacao,
} from "./disponibilidade.ts";

/**
 * Marcar, ler, cancelar e remarcar PELO LINK PÚBLICO (fatia 1.3d). Roda SEM sessão: a rota acha a
 * empresa por `plataforma.marcacaoDoLink(codigo)` e, daí em diante, tudo passa por
 * `comEmpresa(empresaId, fn, { atorId: ATOR_LINK_PUBLICO })` com a RLS normal.
 *
 * Fronteira (R12; docs/banco.md, "Marcação pelo link"):
 *  - este módulo NUNCA importa a agenda interna do painel, a configuração, o pool nem `pg`: o link
 *    não recebe o motivo de uma recusa. O único teste de horário é "o instante está na lista de
 *    livres da empresa", o MESMO predicado da grade pública. Os resultados são tipos fechados, sem
 *    campo de motivo da agenda: o "não" é sempre o mesmo "indisponível". Única exceção:
 *    `condicao_mudou`, que diz respeito ao preço mostrado do serviço público, não à agenda nem ao
 *    telefone;
 *  - cifra (nome do agendamento, nome e telefone do cliente) e calcula o índice cego, mas NUNCA lê
 *    texto cifrado de volta: a página de gestão não mostra nome nem telefone, remarcar copia os
 *    bytes e cancelar não grava justificativa;
 *  - nunca lê a mensagem de um erro do banco (ela traria o motivo): só o código e a restrição.
 *
 * Invalidação dos links de gestão: o token de gestão só vale se o registro dele
 * (`agendamentos_gestao.criado_em`) for POSTERIOR a `gestaoValidaDesde`, o instante que
 * `plataforma.marcacaoDoLink` devolve (avança quando o endereço é trocado, o link é desligado ou
 * "permitir marcar" é desligado; religar não o move). Gestão, cancelamento e remarcação recebem esse
 * texto sem conversão e tratam um token mais velho como inexistente (`null`, a rota responde 404).
 * A comparação é estrita: no mesmo instante a invalidação vence.
 *
 * Cofre antes de `comEmpresa`, nunca dentro (veja a regra em `chaves.ts`).
 *
 * Ordem fixa das travas do link: empresa (FOR SHARE), cliente (espera do índice único na criação
 * e depois a trava consultiva), profissional (FOR UPDATE), linha do agendamento. O painel não toma
 * a trava do cliente e o link a toma sempre antes do profissional: sem ciclo.
 *
 * Toda gravação é um SAVEPOINT dentro da transação: numa recusa, o que foi gravado antes dela (o
 * cliente novo, a remarcação pela metade) é desfeito e a transação termina limpa, sem destruir a
 * conexão. Uma marcação recusada não deixa cadastro de ninguém sem horário.
 */

/** Erro inesperado do link: o código é fixo; a causa (sem texto em claro) fica só em `cause`. */
export class ErroLinkMarcacao extends Error {
  readonly codigo: "erro_interno";
  constructor(codigo: "erro_interno", opcoes?: { cause?: unknown }) {
    super(codigo, opcoes);
    this.name = "ErroLinkMarcacao";
    this.codigo = codigo;
  }
}

/** Classe da trava consultiva "link: cliente" (forma de duas chaves int4, separada da do login). */
const CLASSE_TRAVA_CLIENTE = 7301;

export interface DadosMarcacaoLink {
  readonly servicoId: string;
  readonly profissionalId: string;
  /** Início, em minuto inteiro. A duração e o preço vêm do serviço. */
  readonly inicio: Date;
  readonly nome: string;
  /** Qualquer formato aceito por `normalizarTelefone`. */
  readonly telefone: string;
}

/**
 * `repetido`: o token já tinha gerado esta marcação (duplo clique); nada novo foi gravado.
 * `pagamento`: a cobrança da reserva, em serviço que cobra online (`null` em serviço que não cobra).
 * SÓ quem recebeu `repetido: false` abre o pagamento (o endereço do MP é pedido fora desta
 * transação, em `src/pagamento/checkout.ts`); o repetido apenas lê a gestão.
 */
export type ResultadoMarcacaoLink =
  | {
      readonly ok: true;
      readonly token: string;
      readonly repetido: boolean;
      readonly pagamento: { readonly cobrancaId: string } | null;
    }
  | { readonly ok: false; readonly motivo?: "condicao_mudou" };

/**
 * O que a página de confirmar mostrou quando a pessoa reservou. `condicao` é o texto que o formulário
 * trouxe (ver `textoDaCondicao`): só é comparado, nunca gravado nem devolvido. `mostrarPrecos` vem
 * de `marcacaoDoLink`, nunca da requisição.
 */
export interface VistoNaPagina {
  readonly condicao: string;
  readonly mostrarPrecos: boolean;
}

/**
 * "Não viu preço", usado quando o argumento `visto` não vem. No serviço que cobra ao reservar, quem
 * esquece o argumento é recusado (a condição dele não é vazia). No que não cobra, nada é conferido,
 * mesmo que a empresa mostre preços: quem chama tem de passar `visto`.
 */
const VISTO_AUSENTE: VistoNaPagina = { condicao: "", mostrarPrecos: false };

export interface DestinoRemarcacaoLink {
  readonly profissionalId: string;
  readonly inicio: Date;
}

/**
 * `null` = token desconhecido (a rota responde 404). `fora_do_prazo` e `ja_alterado` dizem
 * respeito ao agendamento do próprio cliente, não à agenda da equipe.
 */
export type ResultadoRemarcacaoLink =
  | { readonly ok: true; readonly token: string; readonly repetido: boolean }
  | {
      readonly ok: false;
      readonly motivo: "indisponivel" | "fora_do_prazo" | "ja_alterado" | "aguardando_pagamento";
    }
  | null;

/** `pago_fale_com_a_empresa`: atendimento já pago; quem decide a devolução é a empresa (fatia B3). */
export type ResultadoCancelamentoLink =
  "ok" | "fora_do_prazo" | "ja_alterado" | "pago_fale_com_a_empresa" | null;

/**
 * `aguardando_pagamento`: reserva de serviço pago ainda sem pagamento (vencida ou não; a liberação é
 * outra tarefa). `expirado`: a reserva venceu sem pagamento e o horário foi liberado.
 */
export type EstadoGestao =
  | "ativo"
  | "so_leitura"
  | "passado"
  | "cancelado"
  | "remarcado"
  | "aguardando_pagamento"
  | "expirado";

/**
 * O que a página de gestão sabe do agendamento. Lista fechada: nunca nome, telefone, id do cliente,
 * observação, justificativa nem id do agendamento (só os ids do serviço e do profissional). As
 * páginas de `passado`, `cancelado` e `remarcado` não mostram os detalhes (decisão da 1.3d): o link
 * "morre" para ações.
 */
export interface GestaoDoAgendamento {
  readonly estado: EstadoGestao;
  /** Ids (não são segredo: já aparecem na URL da grade pública), para a tela montar a grade. */
  readonly servicoId: string;
  readonly profissionalId: string;
  readonly servicoNome: string;
  readonly duracaoMin: number;
  /** Centavos (R13). `null` quando a empresa não mostra preços no link. */
  readonly precoCentavos: number | null;
  readonly profissionalNome: string;
  /** Dia local "AAAA-MM-DD", formatado no PostgreSQL com o fuso da empresa. */
  readonly dia: string;
  /** "HH:MM" local. */
  readonly rotulo: string;
  /** Último minuto em que ainda dá para mudar: "AAAA-MM-DD HH:MM" local (início menos a antecedência). */
  readonly limite: string;
  /** Fim da reserva, "AAAA-MM-DD HH:MM" local. Só em `aguardando_pagamento`; senão `null`. */
  readonly reservaAte: string | null;
  /** Endereço do pagamento. Só em `aguardando_pagamento`, e `null` enquanto a cobrança está `criando`. */
  readonly checkoutUrl: string | null;
  /** Referência da cobrança (a página de pagamento é `/pagamento/<referência>`). Só em `aguardando_pagamento`. */
  readonly referencia: string | null;
  /** Pago: o agendamento está `confirmado` e a cobrança da cadeia (remarcações incluídas) está paga. */
  readonly pago: boolean;
  /**
   * Devolução de qualquer pagamento da cobrança da cadeia, em qualquer estado: a situação de cada
   * uma (`situacaoDaDevolucao`) resumida por `resumirSituacoes` (contestada ganha de falhou, que
   * ganha de pendente, que ganha de feita). `null` = nenhuma.
   */
  readonly devolucao: SituacaoDaDevolucao | null;
  /**
   * Motivo da devolução escolhida acima (a primeira linha, mais recente, com essa situação). `null`
   * = nenhuma devolução.
   */
  readonly devolucaoMotivo: MotivoDevolucao | null;
  /**
   * O agendamento está `cancelado`, tem cobrança na cadeia e nenhum pagamento confirmou: o cliente
   * desistiu (ou a reserva foi cancelada) antes de pagar. Sem cobrança, `false`.
   */
  readonly reservaDesfeita: boolean;
}

export interface ConsultaHorarioLink {
  readonly servicoId: string;
  readonly profissionalId: string;
  readonly inicio: Date;
}

export interface LinkMarcacao {
  /**
   * Marca (confirmada na hora). Cria o cliente na MESMA transação do agendamento (telefone novo)
   * ou acha o existente sem mudar o cadastro. Recusa (`{ ok: false }`, sem motivo) se: dado
   * inválido, empresa inativa, 2 futuros do telefone pelo link, serviço ou profissional que não
   * valem, ou horário que a grade pública não mostraria como livre. `token` (128 bits, gerado pela
   * rota) vira o link de gestão; repetir o mesmo token devolve `repetido: true` sem gravar de novo.
   *
   * `visto` é a condição que a página de confirmar mostrou. Se o serviço agora mostra outra (preço
   * mudou, passou a cobrar), recusa com `motivo: "condicao_mudou"`. Essa conferência vem antes de
   * qualquer consulta que dependa do telefone (limite de futuros), para que a resposta não diga se o
   * telefone já tem agendamentos. Quando ela recusa, espera a trava do profissional antes de
   * responder, e volta `repetido` se o clique gêmeo já gravou a reserva. Sem o argumento, vale
   * "não viu preço", que é recusado no serviço que cobra.
   */
  marcarPeloLink(
    empresaId: EmpresaId,
    dados: DadosMarcacaoLink,
    token: string,
    visto?: VistoNaPagina,
  ): Promise<ResultadoMarcacaoLink>;
  /** O horário está livre no link? Mesmo predicado de `marcarPeloLink` (sem gravar nada). */
  horarioLivreNoLink(empresaId: EmpresaId, consulta: ConsultaHorarioLink): Promise<boolean>;
  /**
   * A gestão do agendamento do token, ou `null` se o token não existe nesta empresa ou foi
   * invalidado (`gestaoValidaDesde`, de `marcacaoDoLink`, repassado sem conversão).
   */
  gestaoPorToken(
    empresaId: EmpresaId,
    token: string,
    mostrarPrecos: boolean,
    gestaoValidaDesde: string,
  ): Promise<GestaoDoAgendamento | null>;
  /**
   * Cancela, num único UPDATE atômico, só agendamento do link confirmado e dentro da antecedência.
   * Não grava justificativa. `null` = token desconhecido ou invalidado.
   */
  cancelarPeloLink(
    empresaId: EmpresaId,
    token: string,
    gestaoValidaDesde: string,
  ): Promise<ResultadoCancelamentoLink>;
  /**
   * Remarca o agendamento do token: encerra o antigo e cria o novo (mesmo serviço, duração, preço,
   * nome, cliente e origem), com o `tokenNovo` (gerado pela rota) como link de gestão do novo.
   * `null` = token (fora do formato, desconhecido ou invalidado) não existe.
   */
  remarcarPeloLink(
    empresaId: EmpresaId,
    token: string,
    destino: DestinoRemarcacaoLink,
    tokenNovo: string,
    gestaoValidaDesde: string,
  ): Promise<ResultadoRemarcacaoLink>;
}

export interface OpcoesLinkMarcacao {
  readonly comEmpresa: ComEmpresa;
  readonly cofre: Cofre;
  /**
   * Serviço que cobra online pode ser marcado (a conta do Mercado Pago está ligada e o pagamento
   * existe). Desligado (padrão): serviço que cobra online é recusado, como hoje, e nada é cobrado.
   * A PR B liga isto em `padrao()`.
   */
  readonly cobrancaDisponivel?: boolean;
  /**
   * Ambiente da configuração do Mercado Pago. Só a conta ligada desse ambiente cobra; conta de outro
   * ambiente deixa o serviço pago recusado. Padrão: produção.
   */
  readonly ambienteDaCobranca?: AmbienteMp;
}

interface ErroPg {
  code?: string;
  constraint?: string;
}

/** Só o código e a restrição do erro: a mensagem nunca é lida (ela traria o motivo da recusa). */
function lerErroPg(erro: unknown): ErroPg {
  if (typeof erro !== "object" || erro === null) {
    return {};
  }
  const { code, constraint } = erro as ErroPg;
  return {
    ...(typeof code === "string" ? { code } : {}),
    ...(typeof constraint === "string" ? { constraint } : {}),
  };
}

/**
 * O erro do banco é uma recusa de regra (vira "indisponível") e não um defeito? `23P01` (restrição
 * de exclusão ou trigger) e `23514` SEM restrição (erro lançado por trigger). `23514` com restrição
 * é uma `CHECK` violada: bug do código, não recusa.
 */
function ehRecusaDoBanco(erro: unknown): boolean {
  const { code, constraint } = lerErroPg(erro);
  return (
    code === "23P01" ||
    (code === "23514" && constraint === undefined) ||
    (code === "42501" && constraint === "servico_exige_pagamento")
  );
}

function ehTokenRepetido(erro: unknown): boolean {
  const { code, constraint } = lerErroPg(erro);
  return code === "23505" && constraint === "agendamentos_gestao_token_key";
}

const negado = (): { readonly ok: false } => ({ ok: false });

const DIA_MS = 24 * 60 * 60 * 1000;
/** Janela sã de um início: de ontem até o horizonte do link (60 dias) mais 2 de folga. */
const JANELA_PASSADO_MS = DIA_MS;
const JANELA_FUTURO_MS = (DIAS_LINK_PUBLICO + 2) * DIA_MS;

/**
 * O início está numa janela sã (agora menos 1 dia até agora mais 62 dias)? Recusa um ano absurdo
 * ANTES de ir ao banco: a grade pública nunca mostra um instante assim.
 */
function inicioSao(inicio: Date): boolean {
  const t = inicio.getTime();
  const agora = Date.now();
  return t >= agora - JANELA_PASSADO_MS && t <= agora + JANELA_FUTURO_MS;
}

/** Formato do `timestamptz::text` do PostgreSQL (ou ISO 8601), com microssegundos e fuso. */
const INSTANTE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}(:?\d{2})?)$/;

/** O instante de `marcacaoDoLink`, ou `null` se não parece um (o token então não existe). */
function lerInstante(valor: unknown): string | null {
  return typeof valor === "string" && valor.length <= 40 && INSTANTE.test(valor) ? valor : null;
}

async function travarEmpresaAtiva(tx: Transacao, empresaId: EmpresaId): Promise<boolean> {
  const { rowCount } = await tx.query(
    "SELECT 1 FROM public.empresas WHERE id = $1 AND ativo FOR SHARE",
    [empresaId],
  );
  return (rowCount ?? 0) > 0;
}

async function tokenJaGravado(tx: Transacao, hash: Buffer): Promise<boolean> {
  const { rowCount } = await tx.query(
    "SELECT 1 FROM public.agendamentos_gestao WHERE token_hash = $1",
    [hash],
  );
  return (rowCount ?? 0) > 0;
}

/**
 * A cobrança da reserva do token, se o agendamento dele ainda está `proposto` (duplo clique: o
 * segundo pedido recebe o mesmo endereço ou a página de espera). `null` em qualquer outro caso.
 */
async function cobrancaDoTokenProposto(
  tx: Transacao,
  hash: Buffer,
): Promise<{ readonly cobrancaId: string } | null> {
  const { rows } = await tx.query<{ id: string }>(
    `SELECT c.id
       FROM public.agendamentos_gestao g
       JOIN public.agendamentos a ON a.empresa_id = g.empresa_id AND a.id = g.agendamento_id
       JOIN public.cobrancas c ON c.empresa_id = a.empresa_id AND c.agendamento_id = a.id
      WHERE g.token_hash = $1 AND a.status = 'proposto'`,
    [hash],
  );
  const id = rows[0]?.id;
  return id === undefined ? null : { cobrancaId: id };
}

/**
 * Os campos de pagamento da gestão, lidos da cobrança da cadeia (remarcações incluídas). Só leitura.
 * `reservaAte` e `checkoutUrl` só para `proposto`; o endereço some enquanto a cobrança está `criando`.
 */
async function pagamentoDaGestao(
  tx: Transacao,
  empresaId: EmpresaId,
  agendamentoId: string,
  status: string,
): Promise<
  Pick<
    GestaoDoAgendamento,
    | "reservaAte"
    | "checkoutUrl"
    | "referencia"
    | "pago"
    | "devolucao"
    | "devolucaoMotivo"
    | "reservaDesfeita"
  >
> {
  const cadeia = await cobrancaDoAgendamentoNaTransacao(tx, empresaId, agendamentoId);
  if (cadeia === null) {
    return {
      reservaAte: null,
      checkoutUrl: null,
      referencia: null,
      pago: false,
      devolucao: null,
      devolucaoMotivo: null,
      reservaDesfeita: false,
    };
  }
  const { rows: cobrancas } = await tx.query<{
    estado: string;
    checkout_url: string | null;
    referencia: string;
    reserva_ate: string;
  }>(
    `SELECT c.estado, c.checkout_url, c.referencia,
            to_char(c.reserva_ate AT TIME ZONE e.fuso_horario, 'YYYY-MM-DD HH24:MI') AS reserva_ate
       FROM public.cobrancas c
       JOIN public.empresas e ON e.id = c.empresa_id
      WHERE c.empresa_id = $1 AND c.id = $2`,
    [empresaId, cadeia.cobrancaId],
  );
  const cobranca = cobrancas[0];
  // Mais recente primeiro: na situação escolhida, a primeira linha é a que vale.
  const { rows: devolucoes } = await tx.query<{
    estado: EstadoDevolucao;
    motivo: MotivoDevolucao;
    situacao: SituacaoMp;
    valor_pagamento: number;
    devolvido_centavos: number;
  }>(
    `SELECT d.estado, d.motivo,
            p.situacao, p.valor_centavos AS valor_pagamento, p.devolvido_centavos
       FROM public.devolucoes d
       JOIN public.pagamentos p ON p.empresa_id = d.empresa_id AND p.id = d.pagamento_id
      WHERE p.empresa_id = $1 AND p.cobranca_id = $2
      ORDER BY d.criado_em DESC, d.id DESC`,
    [empresaId, cadeia.cobrancaId],
  );
  const porLinha = devolucoes.flatMap((d) => {
    const situacao = situacaoDaDevolucao({
      situacao: d.situacao,
      valorCentavos: d.valor_pagamento,
      devolvidoCentavos: d.devolvido_centavos,
      devolucao: { estado: d.estado },
    });
    return situacao === null ? [] : [{ linha: d, situacao }];
  });
  const devolucao = resumirSituacoes(porLinha.map((x) => x.situacao));
  const escolhida =
    devolucao === null ? undefined : porLinha.find((x) => x.situacao === devolucao)?.linha;
  const proposto = status === "proposto" && cobranca !== undefined;
  return {
    reservaAte: proposto ? cobranca.reserva_ate : null,
    checkoutUrl: proposto && cobranca.estado === "aguardando" ? cobranca.checkout_url : null,
    referencia: proposto ? cobranca.referencia : null,
    pago: status === "confirmado" && cadeia.paga,
    devolucao,
    devolucaoMotivo: escolhida?.motivo ?? null,
    reservaDesfeita: status === "cancelado" && !cadeia.paga,
  };
}

/**
 * O token novo já nasceu de uma remarcação do agendamento do token atual? (duplo clique em
 * "confirmar a remarcação": o segundo pedido acha o novo agendamento do primeiro.)
 */
async function remarcacaoJaFeita(
  tx: Transacao,
  atual: Buffer,
  novo: Buffer,
  validaDesde: string,
): Promise<boolean> {
  const { rowCount } = await tx.query(
    `SELECT 1
       FROM public.agendamentos_gestao gn
       JOIN public.agendamentos an ON an.empresa_id = gn.empresa_id AND an.id = gn.agendamento_id
       JOIN public.agendamentos_gestao ga
         ON ga.empresa_id = an.empresa_id AND ga.agendamento_id = an.remarcado_de_id
      WHERE gn.token_hash = $1 AND ga.token_hash = $2 AND ga.criado_em > $3::timestamptz`,
    [novo, atual, validaDesde],
  );
  return (rowCount ?? 0) > 0;
}

export function criarLinkMarcacao({
  comEmpresa,
  cofre,
  cobrancaDisponivel = false,
  ambienteDaCobranca = "producao",
}: OpcoesLinkMarcacao): LinkMarcacao {
  /**
   * O cifrador da empresa, pelo cofre. Chame ANTES de `comEmpresa`. Empresa que não existe: `null`
   * (o mesmo "recusado"). Qualquer outra falha do cofre vira `ErroLinkMarcacao("erro_interno")`.
   */
  async function cifradorDaEmpresa(empresaId: EmpresaId): Promise<CifradorEmpresa | null> {
    try {
      return await cofre.daEmpresa(empresaId);
    } catch (erro) {
      if (erro instanceof ErroEmpresaInexistente) {
        return null;
      }
      throw new ErroLinkMarcacao("erro_interno", { cause: erro });
    }
  }

  /** Roda a transação do link (ator de sistema); qualquer erro inesperado vira `erro_interno`. */
  async function noLink<T>(
    empresaId: EmpresaId,
    fn: (tx: Transacao) => Promise<T>,
    comAtor: boolean,
  ): Promise<T> {
    try {
      return await comEmpresa(empresaId, fn, comAtor ? { atorId: ATOR_LINK_PUBLICO } : {});
    } catch (erro) {
      if (erro instanceof ErroLinkMarcacao) {
        throw erro;
      }
      throw new ErroLinkMarcacao("erro_interno", { cause: erro });
    }
  }

  /**
   * A condição que a página mostraria agora para este serviço é diferente da que o formulário trouxe?
   * Verdadeiro = mudou. Mesma regra da página (`condicaoQueAPaginaMostra`), com a conexão de cobrança deste link.
   */
  function condicaoMudou(servico: ServicoDoProfissional, visto: VistoNaPagina): boolean {
    const agora = textoDaCondicao(
      condicaoQueAPaginaMostra({
        ...servico,
        mostrarPrecos: visto.mostrarPrecos,
        haPagamentoNoServidor: cobrancaDisponivel,
      }),
    );
    return agora !== visto.condicao;
  }

  /**
   * Passos da marcação, dentro do SAVEPOINT. Ordem das travas: cliente (trava consultiva), conexão
   * do Mercado Pago (`FOR SHARE`, só se o serviço cobra online), profissional (`FOR UPDATE`). O
   * serviço é lido ANTES da trava do profissional (sem trava) para saber se a conexão é necessária,
   * e relido depois dela: se `cobrar_online` mudou entre as duas leituras, recusa. `"recusado"` desfaz
   * tudo o que foi gravado (inclusive o cliente novo).
   *
   * 2ª conferência da condição: na releitura do serviço, depois da trava do profissional. É a linha
   * cujo preço vai ao `INSERT` e à cobrança; não se lê de novo depois dela. `"condicao_mudou"` desfaz
   * tudo, como a recusa.
   */
  async function gravarMarcacao(
    tx: Transacao,
    empresaId: EmpresaId,
    ids: { servicoId: string; profissionalId: string },
    inicio: Date,
    cliente: ClienteCifrado,
    nomeCifrado: Buffer,
    hash: Buffer,
    visto: VistoNaPagina,
  ): Promise<"recusado" | "condicao_mudou" | { readonly cobrancaId: string | null }> {
    try {
      // Cliente na mesma transação: se a marcação for recusada abaixo, o cadastro é desfeito.
      const achado = await acharOuCriarClienteNaTransacao(tx, empresaId, cliente);
      await tx.query("SELECT pg_advisory_xact_lock($1::int, hashtext($2::text))", [
        CLASSE_TRAVA_CLIENTE,
        achado.id,
      ]);
      const futuros = await tx.query<{ n: number }>(
        `SELECT count(*)::int AS n
           FROM public.agendamentos
          WHERE empresa_id = $1 AND cliente_id = $2 AND origem = 'link'
            AND status IN ('proposto', 'confirmado') AND lower(periodo) > clock_timestamp()`,
        [empresaId, achado.id],
      );
      if ((futuros.rows[0]?.n ?? 0) >= LIMITE_FUTUROS_LINK_POR_TELEFONE) {
        return "recusado";
      }
      // Leitura sem trava, só para decidir se precisa da conexão antes do profissional.
      const antes = await servicoDoProfissionalNaTransacao(tx, ids.servicoId, ids.profissionalId);
      if (antes === null) {
        return "recusado";
      }
      let conexaoId: string | null = null;
      if (antes.cobrarOnline) {
        // Antes de travar a conta: o terceiro pedido com reserva aberta é recusado (a recusa é a
        // genérica do link, como a do limite de futuros).
        if (
          (await propostosDoClienteNaTransacao(tx, empresaId, achado.id)) >=
          LIMITE_PROPOSTOS_POR_CLIENTE
        ) {
          return "recusado";
        }
        conexaoId = cobrancaDisponivel
          ? await conexaoLigadaNaTransacao(tx, empresaId, ambienteDaCobranca)
          : null;
        if (conexaoId === null) {
          return "recusado";
        }
      }
      const prof = await tx.query(
        "SELECT ativo FROM public.profissionais WHERE id = $1 FOR UPDATE",
        [ids.profissionalId],
      );
      if (!prof.rowCount) {
        return "recusado";
      }
      const servico = await servicoDoProfissionalNaTransacao(tx, ids.servicoId, ids.profissionalId);
      if (servico === null) {
        return "recusado";
      }
      if (condicaoMudou(servico, visto)) {
        return "condicao_mudou";
      }
      if (servico.cobrarOnline !== antes.cobrarOnline) {
        return "recusado";
      }
      if (
        !(await horarioLivreNaTransacao(
          tx,
          empresaId,
          ids.profissionalId,
          servico.duracaoMin,
          inicio,
        ))
      ) {
        return "recusado";
      }
      // Serviço que cobra online nasce `proposto` (ocupa a agenda até o pagamento ou a liberação).
      const status = conexaoId === null ? "confirmado" : "proposto";
      const novo = await tx.query<{ id: string }>(
        `INSERT INTO public.agendamentos
           (empresa_id, profissional_id, servico_id, periodo, status, cliente_nome,
            preco_centavos, origem, cliente_id)
         VALUES ($1, $2, $3,
                 tstzrange($4::timestamptz, $4::timestamptz + make_interval(mins => $5::int), '[)'),
                 $6, $7, $8, 'link', $9)
         RETURNING id`,
        [
          empresaId,
          ids.profissionalId,
          ids.servicoId,
          inicio,
          servico.duracaoMin,
          status,
          nomeCifrado,
          servico.precoCentavos,
          achado.id,
        ],
      );
      const agendamentoId = novo.rows[0]?.id;
      if (agendamentoId === undefined) {
        throw new Error("sem_id");
      }
      await tx.query(
        `INSERT INTO public.agendamentos_gestao (agendamento_id, empresa_id, token_hash)
         VALUES ($1, $2, $3)`,
        [agendamentoId, empresaId, hash],
      );
      if (conexaoId === null) {
        return { cobrancaId: null };
      }
      const cobrancaId = await criarCobrancaNaTransacao(tx, {
        empresaId,
        agendamentoId,
        conexaoId,
        valorCentavos: servico.precoCentavos,
      });
      return { cobrancaId };
    } catch (erro) {
      if (ehRecusaDoBanco(erro) || ehTokenRepetido(erro)) {
        return "recusado";
      }
      throw erro;
    }
  }

  return {
    async marcarPeloLink(empresaId, dados, token, visto = VISTO_AUSENTE) {
      const servicoId = lerUuid(dados.servicoId);
      const profissionalId = lerUuid(dados.profissionalId);
      const nome = lerTextoObrigatorio(dados.nome, CLIENTE_NOME_MAX);
      if (
        servicoId === null ||
        profissionalId === null ||
        nome === null ||
        !ehMinutoInteiro(dados.inicio) ||
        !inicioSao(dados.inicio) ||
        normalizarTelefone(dados.telefone) === null ||
        !pareceCodigoLink(token)
      ) {
        return negado();
      }
      const inicio = dados.inicio;

      // Cofre ANTES de comEmpresa, nunca dentro: a chave nasce em autocommit (veja chaves.ts).
      const cifrador = await cifradorDaEmpresa(empresaId);
      if (cifrador === null) {
        return negado();
      }
      let cliente: ClienteCifrado | null;
      let nomeCifrado: Buffer;
      try {
        cliente = prepararCliente(cifrador, { nome, telefone: dados.telefone });
        nomeCifrado = cifrador.cifrar("agendamentos.cliente_nome", nome);
      } catch (erro) {
        // Falha da cifra: o mesmo erro fechado do resto do módulo (a causa não leva texto em claro).
        throw new ErroLinkMarcacao("erro_interno", { cause: erro });
      }
      if (cliente === null) {
        return negado();
      }
      const hash = hashToken(token);

      return noLink(
        empresaId,
        async (tx): Promise<ResultadoMarcacaoLink> => {
          const repetido = async (): Promise<ResultadoMarcacaoLink> => ({
            ok: true,
            token,
            repetido: true,
            pagamento: await cobrancaDoTokenProposto(tx, hash),
          });
          if (await tokenJaGravado(tx, hash)) {
            return repetido();
          }
          if (!(await travarEmpresaAtiva(tx, empresaId))) {
            return negado();
          }
          // 1ª conferência da condição, antes de qualquer consulta que dependa do telefone (limite de
          // futuros) e antes do SAVEPOINT. Se mudou, espera a trava do profissional: o clique gêmeo
          // pode ter passado desta conferência e ainda não ter gravado; sem a espera, este clique
          // diria "nada foi reservado" com a reserva feita. Não toma outra trava depois dela.
          const lido = await servicoDoProfissionalNaTransacao(tx, servicoId, profissionalId);
          if (lido !== null && condicaoMudou(lido, visto)) {
            await tx.query("SELECT 1 FROM public.profissionais WHERE id = $1 FOR UPDATE", [
              profissionalId,
            ]);
            return (await tokenJaGravado(tx, hash))
              ? repetido()
              : { ok: false, motivo: "condicao_mudou" };
          }
          await tx.query("SAVEPOINT marcacao_link");
          const gravou = await gravarMarcacao(
            tx,
            empresaId,
            { servicoId, profissionalId },
            inicio,
            cliente,
            nomeCifrado,
            hash,
            visto,
          );
          if (gravou !== "recusado" && gravou !== "condicao_mudou") {
            return {
              ok: true,
              token,
              repetido: false,
              pagamento: gravou.cobrancaId === null ? null : { cobrancaId: gravou.cobrancaId },
            };
          }
          await tx.query("ROLLBACK TO SAVEPOINT marcacao_link");
          // READ COMMITTED: a consulta nova enxerga o gêmeo do duplo clique que acabou de confirmar.
          if (await tokenJaGravado(tx, hash)) {
            return repetido();
          }
          return gravou === "condicao_mudou" ? { ok: false, motivo: "condicao_mudou" } : negado();
        },
        true,
      );
    },

    async horarioLivreNoLink(empresaId, consulta) {
      const servicoId = lerUuid(consulta.servicoId);
      const profissionalId = lerUuid(consulta.profissionalId);
      if (
        servicoId === null ||
        profissionalId === null ||
        !ehMinutoInteiro(consulta.inicio) ||
        !inicioSao(consulta.inicio)
      ) {
        return false;
      }
      return noLink(
        empresaId,
        async (tx) => {
          const servico = await servicoDoProfissionalNaTransacao(tx, servicoId, profissionalId);
          return (
            servico !== null &&
            (await horarioLivreNaTransacao(
              tx,
              empresaId,
              profissionalId,
              servico.duracaoMin,
              consulta.inicio,
            ))
          );
        },
        false,
      );
    },

    async gestaoPorToken(empresaId, token, mostrarPrecos, gestaoValidaDesde) {
      const validaDesde = lerInstante(gestaoValidaDesde);
      if (!pareceCodigoLink(token) || validaDesde === null) {
        return null;
      }
      const mostrar = mostrarPrecos === true;
      const hash = hashToken(token);
      return noLink(
        empresaId,
        async (tx) => {
          const { rows } = await tx.query<{
            status: string;
            servico_id: string;
            profissional_id: string;
            servico_nome: string;
            duracao_min: number;
            preco_centavos: number | null;
            profissional_nome: string;
            dia: string;
            rotulo: string;
            limite: string;
            dentro_do_prazo: boolean;
            terminou: boolean;
            agendamento_id: string;
          }>(
            `SELECT a.id AS agendamento_id, a.status, a.servico_id, a.profissional_id,
                    s.nome AS servico_nome,
                    (extract(epoch FROM upper(a.periodo) - lower(a.periodo)) / 60)::int
                      AS duracao_min,
                    CASE WHEN $2::boolean THEN a.preco_centavos END AS preco_centavos,
                    p.nome AS profissional_nome,
                    to_char(lower(a.periodo) AT TIME ZONE e.fuso_horario, 'YYYY-MM-DD') AS dia,
                    to_char(lower(a.periodo) AT TIME ZONE e.fuso_horario, 'HH24:MI') AS rotulo,
                    to_char((lower(a.periodo) - make_interval(mins => e.antecedencia_min))
                              AT TIME ZONE e.fuso_horario, 'YYYY-MM-DD HH24:MI') AS limite,
                    lower(a.periodo) >= clock_timestamp()
                      + make_interval(mins => e.antecedencia_min) AS dentro_do_prazo,
                    upper(a.periodo) <= clock_timestamp() AS terminou
               FROM public.agendamentos_gestao g
               JOIN public.agendamentos a ON a.empresa_id = g.empresa_id AND a.id = g.agendamento_id
               JOIN public.servicos s ON s.empresa_id = a.empresa_id AND s.id = a.servico_id
               JOIN public.profissionais p ON p.empresa_id = a.empresa_id AND p.id = a.profissional_id
               JOIN public.empresas e ON e.id = a.empresa_id
              WHERE g.token_hash = $1 AND a.origem = 'link' AND g.criado_em > $3::timestamptz`,
            [hash, mostrar, validaDesde],
          );
          const l = rows[0];
          if (l === undefined) {
            return null;
          }
          let estado: EstadoGestao;
          if (l.status === "cancelado") {
            estado = "cancelado";
          } else if (l.status === "remarcado") {
            estado = "remarcado";
          } else if (l.status === "expirado") {
            estado = "expirado";
          } else if (l.status === "proposto") {
            estado = "aguardando_pagamento";
          } else if (l.terminou) {
            estado = "passado";
          } else {
            estado = l.dentro_do_prazo ? "ativo" : "so_leitura";
          }
          const pagamento = await pagamentoDaGestao(tx, empresaId, l.agendamento_id, l.status);
          return {
            estado,
            servicoId: l.servico_id,
            profissionalId: l.profissional_id,
            servicoNome: l.servico_nome,
            duracaoMin: l.duracao_min,
            precoCentavos: mostrar ? l.preco_centavos : null,
            profissionalNome: l.profissional_nome,
            dia: l.dia,
            rotulo: l.rotulo,
            limite: l.limite,
            ...pagamento,
          };
        },
        false,
      );
    },

    async cancelarPeloLink(empresaId, token, gestaoValidaDesde) {
      const validaDesde = lerInstante(gestaoValidaDesde);
      if (!pareceCodigoLink(token) || validaDesde === null) {
        return null;
      }
      const hash = hashToken(token);
      return noLink(
        empresaId,
        async (tx): Promise<ResultadoCancelamentoLink> => {
          // Trava o agendamento do token (FOR UPDATE) e relê o estado com ela. Quem paga a
          // cobrança trava o mesmo agendamento antes, então a leitura do pagamento é a definitiva.
          const { rows } = await tx.query<{ id: string; status: string }>(
            `SELECT a.id, a.status
               FROM public.agendamentos_gestao g
               JOIN public.agendamentos a
                 ON a.empresa_id = g.empresa_id AND a.id = g.agendamento_id
              WHERE g.token_hash = $1 AND g.criado_em > $2::timestamptz
                FOR UPDATE OF a`,
            [hash, validaDesde],
          );
          const atual = rows[0];
          if (atual === undefined) {
            return null;
          }
          // Proposto (ainda sem pagamento): desistência, sem olhar a antecedência. A cobrança não é
          // tocada; se o dinheiro chegar depois, a devolução cuida dele.
          if (atual.status === "proposto") {
            await tx.query("UPDATE public.agendamentos SET status = 'cancelado' WHERE id = $1", [
              atual.id,
            ]);
            return "ok";
          }
          if (atual.status !== "confirmado") {
            return "ja_alterado";
          }
          // Pago (pela cadeia): quem decide a devolução é a empresa; antes do prazo.
          const cobranca = await cobrancaDoAgendamentoNaTransacao(tx, empresaId, atual.id);
          if (cobranca?.paga === true) {
            return "pago_fale_com_a_empresa";
          }
          // Um só UPDATE atômico, com a antecedência. Não grava justificativa.
          const feito = await tx.query(
            `UPDATE public.agendamentos a SET status = 'cancelado'
               FROM public.empresas e
              WHERE a.id = $1 AND e.id = a.empresa_id AND a.status = 'confirmado'
                AND a.origem = 'link'
                AND lower(a.periodo) >= clock_timestamp()
                                        + make_interval(mins => e.antecedencia_min)`,
            [atual.id],
          );
          return feito.rowCount ? "ok" : "fora_do_prazo";
        },
        true,
      );
    },

    async remarcarPeloLink(empresaId, token, destino, tokenNovo, gestaoValidaDesde) {
      // Token fora do formato (ou instante ilegível): não existe, como em cancelar e na gestão.
      const validaDesde = lerInstante(gestaoValidaDesde);
      if (!pareceCodigoLink(token) || validaDesde === null) {
        return null;
      }
      const profissionalId = lerUuid(destino.profissionalId);
      if (
        profissionalId === null ||
        !ehMinutoInteiro(destino.inicio) ||
        !inicioSao(destino.inicio) ||
        !pareceCodigoLink(tokenNovo) ||
        token === tokenNovo
      ) {
        return { ok: false, motivo: "indisponivel" };
      }
      const inicio = destino.inicio;
      const hashAtual = hashToken(token);
      const hashNovo = hashToken(tokenNovo);

      return noLink(
        empresaId,
        async (tx): Promise<ResultadoRemarcacaoLink> => {
          const feito = (): ResultadoRemarcacaoLink => ({
            ok: true,
            token: tokenNovo,
            repetido: true,
          });
          // Toda recusa, antes de sair, repete a conferência do duplo clique: no READ COMMITTED a
          // consulta enxerga a remarcação do gêmeo que acabou de confirmar (ele encerrou o
          // agendamento, então o segundo pedido cairia em "já alterado" sem esta volta).
          const recusa = async (
            motivo: "indisponivel" | "fora_do_prazo" | "ja_alterado" | "aguardando_pagamento",
          ): Promise<ResultadoRemarcacaoLink> =>
            (await remarcacaoJaFeita(tx, hashAtual, hashNovo, validaDesde))
              ? feito()
              : { ok: false, motivo };

          if (await remarcacaoJaFeita(tx, hashAtual, hashNovo, validaDesde)) {
            return feito();
          }
          const previa = await tx.query<{ agendamento_id: string }>(
            `SELECT agendamento_id FROM public.agendamentos_gestao
              WHERE token_hash = $1 AND criado_em > $2::timestamptz`,
            [hashAtual, validaDesde],
          );
          const agendamentoId = previa.rows[0]?.agendamento_id;
          if (agendamentoId === undefined) {
            return null;
          }

          // Travas, nesta ordem: empresa, profissional de destino, linha do agendamento.
          if (!(await travarEmpresaAtiva(tx, empresaId))) {
            return await recusa("indisponivel");
          }
          const prof = await tx.query(
            "SELECT ativo FROM public.profissionais WHERE id = $1 FOR UPDATE",
            [profissionalId],
          );
          const { rows } = await tx.query<{
            servico_id: string;
            // Bytes cifrados, copiados como estão para o agendamento novo (nada é lido de volta).
            cliente_nome: Buffer;
            cliente_id: string | null;
            preco_centavos: number;
            status: string;
            origem: string;
            minutos: number;
            no_prazo: boolean;
          }>(
            `SELECT a.servico_id, a.cliente_nome, a.cliente_id, a.preco_centavos, a.status, a.origem,
                    (extract(epoch FROM upper(a.periodo) - lower(a.periodo)) / 60)::int AS minutos,
                    lower(a.periodo) >= clock_timestamp()
                      + make_interval(mins => e.antecedencia_min) AS no_prazo
               FROM public.agendamentos a
               JOIN public.empresas e ON e.id = a.empresa_id
              WHERE a.id = $1
                FOR UPDATE OF a`,
            [agendamentoId],
          );
          const a = rows[0];
          if (a === undefined) {
            return null;
          }
          // Reserva sem pagamento ainda: o horário não se muda antes de pagar (ou de expirar).
          if (a.status === "proposto") {
            return await recusa("aguardando_pagamento");
          }
          if (a.status !== "confirmado" || a.origem !== "link") {
            return await recusa("ja_alterado");
          }
          if (!a.no_prazo) {
            return await recusa("fora_do_prazo");
          }
          if (!prof.rowCount) {
            return await recusa("indisponivel");
          }
          // O destino tem de fazer o serviço (ativo) e a duração do serviço tem de ser a do
          // agendamento: se o dono a mudou, a remarcação pelo link é recusada.
          const servico = await servicoDoProfissionalNaTransacao(tx, a.servico_id, profissionalId);
          if (servico === null || servico.duracaoMin !== a.minutos) {
            return await recusa("indisponivel");
          }
          if (!(await horarioLivreNaTransacao(tx, empresaId, profissionalId, a.minutos, inicio))) {
            return await recusa("indisponivel");
          }

          await tx.query("SAVEPOINT remarcacao_link");
          try {
            const encerrado = await tx.query(
              `UPDATE public.agendamentos SET status = 'remarcado'
                WHERE id = $1 AND status = 'confirmado'`,
              [agendamentoId],
            );
            if (!encerrado.rowCount) {
              await tx.query("ROLLBACK TO SAVEPOINT remarcacao_link");
              return await recusa("ja_alterado");
            }
            const novo = await tx.query<{ id: string }>(
              `INSERT INTO public.agendamentos
                 (empresa_id, profissional_id, servico_id, periodo, cliente_nome, preco_centavos,
                  origem, cliente_id, remarcado_de_id)
               VALUES ($1, $2, $3,
                       tstzrange($4::timestamptz,
                                 $4::timestamptz + make_interval(mins => $5::int), '[)'),
                       $6, $7, 'link', $8, $9)
               RETURNING id`,
              [
                empresaId,
                profissionalId,
                a.servico_id,
                inicio,
                a.minutos,
                a.cliente_nome,
                a.preco_centavos,
                a.cliente_id,
                agendamentoId,
              ],
            );
            const novoId = novo.rows[0]?.id;
            if (novoId === undefined) {
              throw new Error("sem_id");
            }
            await tx.query(
              `INSERT INTO public.agendamentos_gestao (agendamento_id, empresa_id, token_hash)
               VALUES ($1, $2, $3)`,
              [novoId, empresaId, hashNovo],
            );
            return { ok: true, token: tokenNovo, repetido: false };
          } catch (erro) {
            const repetido = ehTokenRepetido(erro);
            if (!repetido && !ehRecusaDoBanco(erro)) {
              throw erro;
            }
            await tx.query("ROLLBACK TO SAVEPOINT remarcacao_link");
            if (repetido && (await remarcacaoJaFeita(tx, hashAtual, hashNovo, validaDesde))) {
              return feito();
            }
            return recusa(repetido ? "ja_alterado" : "indisponivel");
          }
        },
        true,
      );
    },
  };
}

const padrao = (): LinkMarcacao =>
  criarLinkMarcacao({ comEmpresa: comEmpresaPadrao, cofre: obterCofre() });

/** Marca pelo link, com o cofre e o pool da aplicação. */
export const marcarPeloLink: LinkMarcacao["marcarPeloLink"] = (empresaId, dados, token, visto) =>
  padrao().marcarPeloLink(empresaId, dados, token, visto);

/** O horário está livre no link? Com o cofre e o pool da aplicação. */
export const horarioLivreNoLink: LinkMarcacao["horarioLivreNoLink"] = (empresaId, consulta) =>
  padrao().horarioLivreNoLink(empresaId, consulta);

/** A gestão do agendamento do token, com o pool da aplicação. */
export const gestaoPorToken: LinkMarcacao["gestaoPorToken"] = (
  empresaId,
  token,
  mostrarPrecos,
  gestaoValidaDesde,
) => padrao().gestaoPorToken(empresaId, token, mostrarPrecos, gestaoValidaDesde);

/** Cancela pelo link, com o pool da aplicação. */
export const cancelarPeloLink: LinkMarcacao["cancelarPeloLink"] = (
  empresaId,
  token,
  gestaoValidaDesde,
) => padrao().cancelarPeloLink(empresaId, token, gestaoValidaDesde);

/** Remarca pelo link, com o pool da aplicação. */
export const remarcarPeloLink: LinkMarcacao["remarcarPeloLink"] = (
  empresaId,
  token,
  destino,
  tokenNovo,
  gestaoValidaDesde,
) => padrao().remarcarPeloLink(empresaId, token, destino, tokenNovo, gestaoValidaDesde);
