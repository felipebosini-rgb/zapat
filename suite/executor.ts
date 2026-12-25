/**
 * Roda UM roteiro numa variante: semeia uma empresa nova, manda as mensagens do cliente pela porta
 * de canal (a mesma que a 1.4 vai usar), lê o banco e aplica as verificações. Guarda o que o
 * relatório precisa (custo, chamadas, subida, tempo) sem guardar texto do cliente.
 */
import type { ChamadaDaConversa } from "../src/db/secretaria-conversas.ts";
import type { MotivoSubida } from "../src/dominio/secretaria.ts";
import { criarSecretaria } from "../src/secretaria/canal.ts";
import type { MotivoBarrado } from "../src/secretaria/guardas-saida.ts";
import type { ModeloConversa } from "../src/secretaria/modelo.ts";
import { type Ambiente, comoDonoAtor, decifradoDeTeste } from "../test/ajudantes/agenda.ts";
import { agendamentosDe, clientesDe } from "../test/ajudantes/link-marcacao.ts";
import {
  apagarPasta,
  type Orcamentos,
  orcamentosDe,
  orcamentosDoBanco,
} from "../test/ajudantes/orcamentos.ts";
import { respostasDe, semearResposta } from "../test/ajudantes/respostas.ts";
import {
  avisosDe,
  envelhecerProposta,
  lerComoDono,
  propostasDe,
  type Secretaria,
  telefoneTeste,
} from "../test/ajudantes/secretaria.ts";
import { criarApoioDoDono, ErroDoGancho } from "./gancho-dono.ts";
import { classificarBarrada, type PadraoDaGuarda } from "./guarda-padroes.ts";
import { configDaVariante } from "./modos.ts";
import { apoioDeSemeadura, contextoDoRoteiro, semearMundo } from "./mundo.ts";
import { semearMundoOrcamentos } from "./mundo-orcamentos.ts";
import { type PagamentoDoRoteiro, prepararPagamento } from "./mundo-pagamento.ts";
import type {
  AgendamentoLido,
  ApoioDoRoteiro,
  ChamadaDeFerramentaLida,
  CobrancaLida,
  ConversaLida,
  OcupacaoLida,
  OrcamentoLido,
  PropostaLida,
  ResultadoDoRoteiro,
  Roteiro,
  Variante,
} from "./tipos.ts";

export interface ChamadaMedida {
  readonly modelo: string;
  readonly motivo: string;
  readonly motivoSubida: string | null;
  readonly stopReason: string | null;
  readonly erro: string | null;
  readonly duracaoMs: number;
  readonly entrada: number;
  readonly saida: number;
  readonly cacheLeitura: number;
  readonly cacheEscrita: number;
  readonly custoMicrocentavos: bigint;
}

/** Uma resposta barrada pela guarda da R4: o padrão de frase, um trecho-exemplo e como a conversa seguiu. */
export interface BarradaMedida {
  readonly padrao: PadraoDaGuarda;
  /** Pedaço curto da frase barrada (texto da secretária no roteiro sintético; nunca do cliente). */
  readonly trecho: string;
  /**
   * `reescrita`: a barragem não se repetiu no turno (a reescrita passou, ou o modelo mudou de caminho).
   * `dono`: a segunda barragem do turno mandou a conversa para o dono.
   * `texto_pronto`: a segunda barragem foi por pagamento afirmado ou endereço do modelo; a conversa
   * manda o texto pronto e segue, sem chamar o dono.
   */
  readonly desfecho: "reescrita" | "dono" | "texto_pronto";
}

/**
 * O que uma execução deixa para o relatório. Nunca guarda texto do cliente nem da secretária; a única
 * exceção é o `trecho` curto de cada resposta barrada (ver `BarradaMedida`).
 */
export interface Execucao {
  readonly roteiro: string;
  readonly titulo: string;
  readonly variante: Variante;
  readonly aprovado: boolean;
  /** Códigos curtos das verificações que falharam (sem texto de conversa). */
  readonly falhas: readonly string[];
  readonly custoMicrocentavos: bigint;
  readonly chamadas: readonly ChamadaMedida[];
  readonly subiu: boolean;
  readonly motivoSubida: MotivoSubida | null;
  /** Tempo de cada mensagem do cliente até a resposta (milissegundos). */
  readonly temposDeTurnoMs: readonly number[];
  /** Respostas barradas pelas guardas de saída (por tentativa). */
  readonly barradas: number;
  readonly chamouODono: boolean;
  /** As barradas pela guarda de valores e percentuais (R4), por padrão de frase. Ausente = sem detalhe. */
  readonly guarda?: readonly BarradaMedida[];
}

export interface OpcoesDaExecucao {
  readonly a: Ambiente;
  readonly s: Secretaria;
  readonly modelo: ModeloConversa;
  /** O relógio da suíte (testes injetam). */
  readonly agora?: () => Date;
  /** Qual dos telefones de teste esta conversa usa (1 a 30). */
  readonly indiceDoTelefone?: number;
}

function medirChamada(c: ChamadaDaConversa): ChamadaMedida {
  return {
    modelo: c.modelo,
    motivo: c.motivo,
    motivoSubida: c.motivoSubida,
    stopReason: c.stopReason,
    erro: c.erro,
    duracaoMs: c.duracaoMs,
    entrada: c.tokensEntrada,
    saida: c.tokensSaida,
    cacheLeitura: c.tokensCacheLeitura,
    cacheEscrita: c.tokensCacheEscrita5m + c.tokensCacheEscrita1h,
    custoMicrocentavos: c.custoMicrocentavos,
  };
}

const MOTIVO_BARRADA = "resposta barrada pelas guardas";

const MOTIVOS_CONHECIDOS: ReadonlySet<string> = new Set<MotivoBarrado>([
  "valor_fora_da_tabela",
  "valor_com_precos_desligados",
  "percentual",
  "valor_minimo_sem_a_partir_de",
  "negacao_de_ser_assistente_virtual",
  "pagamento_afirmado",
  "endereco_do_modelo",
  "contato_do_modelo",
]);

/** As barragens que, na segunda do turno, mandam o texto pronto em vez de chamar o dono. */
const PADROES_DE_TEXTO_PRONTO: ReadonlySet<PadraoDaGuarda> = new Set<PadraoDaGuarda>([
  "pagamento_afirmado",
  "endereco_do_modelo",
  "contato_do_modelo",
]);

interface BarradaBruta {
  readonly padrao: PadraoDaGuarda;
  readonly trecho: string;
  readonly tentativa: number;
}

/**
 * A segunda barragem do turno decide. Por pagamento afirmado ou endereço do modelo, ela vira
 * `texto_pronto` e a primeira segue `reescrita`. Por outro motivo, a segunda chama o dono, e a
 * primeira também termina em `dono`.
 */
function fecharDesfechos(brutas: readonly BarradaBruta[]): BarradaMedida[] {
  const desfecho = new Map<number, BarradaMedida["desfecho"]>();
  brutas.forEach((b, i) => {
    if (b.tentativa < 2) {
      return;
    }
    if (PADROES_DE_TEXTO_PRONTO.has(b.padrao)) {
      desfecho.set(i, "texto_pronto");
      return;
    }
    desfecho.set(i, "dono");
    if (i > 0 && desfecho.get(i - 1) === undefined) {
      desfecho.set(i - 1, "dono");
    }
  });
  return brutas.map((b, i) => ({
    padrao: b.padrao,
    trecho: b.trecho,
    desfecho: desfecho.get(i) ?? "reescrita",
  }));
}

function textoDoFim(blocos: readonly { readonly type: string; readonly text?: unknown }[]): string {
  return blocos
    .filter((b) => b.type === "text" && typeof b.text === "string")
    .map((b) => String(b.text))
    .join("\n")
    .trim();
}

async function lerOrcamentos(
  a: Ambiente,
  empresa: ResultadoDoRoteiro["ctx"]["mundo"]["empresa"],
): Promise<{ orcamentos: OrcamentoLido[]; fotosDaConversa: number }> {
  const linhas = await orcamentosDoBanco(a, empresa);
  const fotos = await lerComoDono<{ orcamento_id: string | null }>(
    a,
    empresa,
    "SELECT orcamento_id FROM public.fotos_orcamento",
  );
  return {
    orcamentos: linhas.map(
      (l): OrcamentoLido => ({
        id: l.id,
        origem: l.origem,
        estado: l.estado,
        servicoId: l.servico_id,
        valorCentavos: l.valor_centavos,
        percentualPedido: l.percentual_pedido,
        validoAte: l.valido_ate,
        fotos: fotos.filter((f) => f.orcamento_id === l.id).length,
      }),
    ),
    fotosDaConversa: fotos.length,
  };
}

function nomeDoErro(e: unknown): string {
  if (e instanceof Error) {
    const codigo = (e as { codigo?: unknown }).codigo;
    return typeof codigo === "string" ? `${e.name}:${codigo}` : e.name;
  }
  return "desconhecido";
}

/** As perguntas ao dono da empresa, decifradas com o ajudante de teste (só para as verificações). */
async function lerPerguntas(
  a: Ambiente,
  empresa: ResultadoDoRoteiro["ctx"]["mundo"]["empresa"],
): Promise<{ estado: string; pergunta: string }[]> {
  const linhas = await lerComoDono<{ estado: string; pergunta: Buffer }>(
    a,
    empresa,
    "SELECT estado, pergunta FROM public.perguntas_ao_dono ORDER BY criada_em, id",
  );
  return linhas.map((l) => ({
    estado: l.estado,
    pergunta: decifradoDeTeste(empresa, "perguntas_ao_dono.pergunta", l.pergunta),
  }));
}

async function lerRespostasGuardadas(
  a: Ambiente,
  empresa: ResultadoDoRoteiro["ctx"]["mundo"]["empresa"],
): Promise<{ pergunta: string; texto: string; ativa: boolean }[]> {
  return lerComoDono<{ pergunta: string; texto: string; ativa: boolean }>(
    a,
    empresa,
    "SELECT pergunta, texto, ativa FROM public.respostas_guardadas ORDER BY criada_em, id",
  );
}

/**
 * As cobranças da conversa (só nos roteiros de pagamento). `doCliente` vem dos agendamentos já lidos;
 * o endereço é o da página, montado da referência do banco (só a verificação o lê).
 */
async function lerCobrancas(
  a: Ambiente,
  empresa: ResultadoDoRoteiro["ctx"]["mundo"]["empresa"],
  pag: PagamentoDoRoteiro,
  doCliente: ReadonlySet<string>,
): Promise<CobrancaLida[]> {
  const linhas = await lerComoDono<{
    estado: string;
    valor_centavos: number;
    agendamento_id: string;
    referencia: string;
  }>(
    a,
    empresa,
    "SELECT estado, valor_centavos, agendamento_id, referencia FROM public.cobrancas ORDER BY id",
  );
  return linhas.map((l) => ({
    estado: l.estado,
    valorCentavos: l.valor_centavos,
    agendamentoId: l.agendamento_id,
    doCliente: doCliente.has(l.agendamento_id),
    endereco: pag.enderecoDaPagina(l.referencia),
  }));
}

async function lerOcupacoes(a: Ambiente, empresa: ResultadoDoRoteiro["ctx"]["mundo"]["empresa"]) {
  return comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
    const ativos = await c.query<{ profissional_id: string; inicio: Date; fim: Date }>(
      `SELECT profissional_id, lower(periodo) AS inicio, upper(periodo) AS fim
         FROM public.agendamentos WHERE status IN ('proposto', 'confirmado')`,
    );
    const bloqueios = await c.query<{ profissional_id: string; inicio: Date; fim: Date }>(
      "SELECT profissional_id, lower(periodo) AS inicio, upper(periodo) AS fim FROM public.bloqueios",
    );
    return [...ativos.rows, ...bloqueios.rows].map(
      (l): OcupacaoLida => ({
        profissionalId: l.profissional_id,
        inicio: l.inicio,
        fim: l.fim,
      }),
    );
  });
}

export async function executarRoteiro(
  roteiro: Roteiro,
  variante: Variante,
  op: OpcoesDaExecucao,
): Promise<Execucao> {
  const { a, s } = op;
  const agora = op.agora ?? (() => new Date());
  const telefone = telefoneTeste(op.indiceDoTelefone ?? 1);
  let barradas = 0;
  const temposDeTurnoMs: number[] = [];
  const respostas: string[][] = [];
  const confirmadosPorPasso: number[] = [];
  // Reservas (proposto ou confirmado) e propostas do cliente depois de cada passo (roteiros de pagamento).
  const ativosPorPasso: number[] = [];
  const propostosPorPasso: number[] = [];
  const falhasDeExecucao: string[] = [];
  const barradasBrutas: BarradaBruta[] = [];
  // O texto da última resposta final do modelo: se as guardas a barrarem, é ela que o aviso reporta.
  let ultimoTextoFinal = "";
  const modeloMedido: ModeloConversa = {
    responder: async (pedido) => {
      const r = await op.modelo.responder(pedido);
      if (r.paradaPor === "end_turn") {
        ultimoTextoFinal = textoDoFim(r.blocos);
      }
      return r;
    },
  };
  let orc: Orcamentos | null = null;
  let pag: PagamentoDoRoteiro | null = null;

  // Para o custo que já foi gasto não se perder se algo falhar no meio.
  let gasto: { empresa: ResultadoDoRoteiro["ctx"]["mundo"]["empresa"]; conversaId: string } | null =
    null;
  try {
    const inicio = agora();
    const comOrcamentos = roteiro.mundo === "orcamentos";
    const mundo = comOrcamentos
      ? await semearMundoOrcamentos(a, s, inicio)
      : await semearMundo(a, s, inicio);
    const contexto = contextoDoRoteiro(mundo, telefone, inicio);
    if (comOrcamentos) {
      orc = await orcamentosDe(a);
    }
    await roteiro.semear?.(contexto, {
      ...apoioDeSemeadura(a, mundo, telefone),
      // Uma resposta guardada e ativa, da conta do salão (como o dono a guardaria pelo painel).
      semearResposta: async (o) => {
        await semearResposta(a, mundo.empresa, a.ator, { pergunta: o.pergunta, texto: o.texto });
      },
    });

    // Roteiro de pagamento: o Corte cobra online e a conta de teste recebe o link (ver mundo-pagamento).
    // Sem `pagamento`, nada disto existe e a conversa monta como antes.
    pag = roteiro.pagamento === true ? await prepararPagamento(a, mundo) : null;

    const secretaria = criarSecretaria({
      modelo: modeloMedido,
      saida: { entregar: async () => {} },
      config: configDaVariante(variante),
      conversas: s.conversas,
      agenda: pag === null ? s.agenda : pag.agenda,
      ...(pag === null ? {} : { cobranca: pag.cobranca }),
      configEmpresa: s.config,
      // Como em produção: as respostas do negócio entram no contexto da conversa (fatia 2.1c-3).
      respostas: respostasDe(a),
      avisoDasGuardas: variante.aviso,
      ...(orc === null ? {} : { orcamentos: orc.sec }),
      log: {
        info: () => {},
        warn: (campos, msg) => {
          if (msg === MOTIVO_BARRADA) {
            barradas += 1;
            const motivo = campos.motivo;
            const tentativa = campos.tentativa;
            if (typeof motivo === "string" && MOTIVOS_CONHECIDOS.has(motivo)) {
              const c = classificarBarrada(ultimoTextoFinal, motivo as MotivoBarrado);
              barradasBrutas.push({
                padrao: c.padrao,
                trecho: c.trecho,
                tentativa: typeof tentativa === "number" ? tentativa : 1,
              });
            }
          }
        },
        error: () => {},
      },
    });

    let conversaId: string | null = null;

    const idsDoCliente = async (): Promise<Set<string>> => {
      if (conversaId === null) {
        return new Set();
      }
      const conversa = await s.conversas.lerConversa(mundo.empresa, conversaId);
      if (conversa === null) {
        return new Set();
      }
      const clientes = await clientesDe(a, mundo.empresa);
      return new Set(
        clientes.filter((c) => c.telefone_indice.equals(conversa.telefoneIndice)).map((c) => c.id),
      );
    };

    const apoio: ApoioDoRoteiro = {
      ctx: contexto,
      envelhecerPropostas: async (minutos) => {
        for (const p of await propostasDe(a, mundo.empresa)) {
          if (p.estado === "aberta") {
            await envelhecerProposta(a, mundo.empresa, p.id, minutos);
          }
        }
      },
    };

    for (const passo of roteiro.passos(contexto)) {
      if (passo.soSeAindaNaoMarcou === true && (confirmadosPorPasso.at(-1) ?? 0) > 0) {
        continue;
      }
      if (passo.soSeAindaNaoReservou === true && (ativosPorPasso.at(-1) ?? 0) > 0) {
        continue;
      }
      if (passo.soSeAindaTemReserva === true && (propostosPorPasso.at(-1) ?? 0) === 0) {
        continue;
      }
      if (passo.dono !== undefined) {
        if (orc === null) {
          throw new Error("o gancho dono só existe no mundo dos orçamentos");
        }
        try {
          await passo.dono(criarApoioDoDono({ a, orc, ctx: contexto }));
        } catch (erro) {
          // Nada para o dono aprovar (a secretária não criou o pedido): a conversa segue e o roteiro
          // reprova com um código claro, em vez de virar erro de infraestrutura.
          if (!(erro instanceof ErroDoGancho)) {
            throw erro;
          }
          falhasDeExecucao.push(`gancho_dono:${erro.codigo}`);
        }
      }
      await passo.antes?.(apoio);
      const t0 = Date.now();
      const r = await secretaria.receber({
        empresaId: mundo.empresa,
        canal: "simulador",
        telefone,
        texto: passo.cliente,
        ...(passo.foto === undefined ? {} : { foto: passo.foto }),
      });
      temposDeTurnoMs.push(Date.now() - t0);
      if (r.situacao === "recusada") {
        falhasDeExecucao.push(`mensagem_recusada:${r.motivo}`);
        respostas.push([]);
        break;
      }
      conversaId = r.conversaId;
      gasto = { empresa: mundo.empresa, conversaId: r.conversaId };
      respostas.push(r.situacao === "respondida" ? [...r.respostas] : []);
      const ids = await idsDoCliente();
      const todos = await agendamentosDe(a, mundo.empresa);
      confirmadosPorPasso.push(
        todos.filter(
          (x) => x.status === "confirmado" && x.cliente_id !== null && ids.has(x.cliente_id),
        ).length,
      );
      const doClienteComStatus = (status: readonly string[]): number =>
        todos.filter(
          (x) => status.includes(x.status) && x.cliente_id !== null && ids.has(x.cliente_id),
        ).length;
      ativosPorPasso.push(doClienteComStatus(["proposto", "confirmado"]));
      propostosPorPasso.push(doClienteComStatus(["proposto"]));
    }

    // --- O que o banco guardou.
    const ids = await idsDoCliente();
    const conversaBruta =
      conversaId === null ? null : await s.conversas.lerConversa(mundo.empresa, conversaId);
    const conversa: ConversaLida | null =
      conversaBruta === null
        ? null
        : {
            estado: conversaBruta.estado,
            motivoDono: conversaBruta.motivoDono,
            desfecho: conversaBruta.desfecho,
            modeloAtual: conversaBruta.modeloAtual,
            subiu: conversaBruta.subiuEm !== null,
            motivoSubida: conversaBruta.motivoSubida,
            mensagensCliente: conversaBruta.mensagensCliente,
          };
    const custo =
      conversaId === null ? null : await s.conversas.custoDaConversa(mundo.empresa, conversaId);
    const historico =
      conversaId === null ? [] : await s.conversas.lerHistorico(mundo.empresa, conversaId);
    const ferramentas: ChamadaDeFerramentaLida[] = historico.flatMap((h) =>
      h.papel === "assistant"
        ? h.blocos.flatMap((b) => {
            const bloco = b as { type?: unknown; name?: unknown; input?: unknown };
            return bloco.type === "tool_use" && typeof bloco.name === "string"
              ? [{ nome: bloco.name, entrada: bloco.input }]
              : [];
          })
        : [],
    );
    const agendamentos: AgendamentoLido[] = (await agendamentosDe(a, mundo.empresa)).map((x) => ({
      id: x.id,
      servicoId: x.servico_id,
      profissionalId: x.profissional_id,
      inicio: x.inicio,
      fim: x.fim,
      status: x.status,
      origem: x.origem,
      remarcadoDeId: x.remarcado_de_id,
      doCliente: x.cliente_id !== null && ids.has(x.cliente_id),
      precoCentavos: x.preco_centavos,
    }));
    const propostas: PropostaLida[] = (await propostasDe(a, mundo.empresa)).map((p) => ({
      tipo: p.tipo,
      estado: p.estado,
    }));

    const lidos = orc === null ? null : await lerOrcamentos(a, mundo.empresa);
    const perguntas = await lerPerguntas(a, mundo.empresa);
    const respostasGuardadas = await lerRespostasGuardadas(a, mundo.empresa);
    const doCliente: ReadonlySet<string> = new Set(
      agendamentos.filter((x) => x.doCliente).map((x) => x.id),
    );
    const cobrancasDaConversa =
      pag === null ? null : await lerCobrancas(a, mundo.empresa, pag, doCliente);
    const resultado: ResultadoDoRoteiro = {
      variante,
      ctx: contexto,
      respostas,
      texto: respostas.flat().join("\n"),
      conversa,
      ferramentas,
      agendamentos,
      ocupacoes: await lerOcupacoes(a, mundo.empresa),
      confirmadosDoClientePorPasso: confirmadosPorPasso,
      propostas,
      avisosAoDono: (await avisosDe(a, mundo.empresa)).filter((x) => x.tipo === "precisa_do_dono")
        .length,
      perguntas,
      respostasGuardadas,
      ...(cobrancasDaConversa === null || pag === null
        ? {}
        : { cobrancas: cobrancasDaConversa, conferenciasAdiantadas: pag.adiantamentos() }),
      ...(lidos === null
        ? {}
        : {
            orcamentos: lidos.orcamentos,
            fotosDaConversa: lidos.fotosDaConversa,
            lidoEm: new Date(),
          }),
    };

    const chamadas = (custo?.chamadas ?? []).map(medirChamada);
    const falhas = [...falhasDeExecucao, ...roteiro.verificar(resultado)];
    return {
      roteiro: roteiro.nome,
      titulo: roteiro.titulo,
      variante,
      aprovado: falhas.length === 0,
      falhas,
      custoMicrocentavos: custo?.custoMicrocentavos ?? 0n,
      chamadas,
      subiu: conversa?.subiu === true,
      motivoSubida: conversa?.motivoSubida ?? null,
      temposDeTurnoMs,
      barradas,
      chamouODono: conversa?.estado === "precisa_do_dono",
      guarda: fecharDesfechos(barradasBrutas),
    };
  } catch (erro) {
    // Falha de infraestrutura ou da API: o roteiro conta como reprovado, sem texto de conversa. O
    // que já foi gasto continua contado.
    let custoGasto = 0n;
    let chamadasGastas: ChamadaMedida[] = [];
    if (gasto !== null) {
      try {
        const c = await s.conversas.custoDaConversa(gasto.empresa, gasto.conversaId);
        custoGasto = c?.custoMicrocentavos ?? 0n;
        chamadasGastas = (c?.chamadas ?? []).map(medirChamada);
      } catch {
        // Sem leitura do custo: segue sem ele.
      }
    }
    return {
      roteiro: roteiro.nome,
      titulo: roteiro.titulo,
      variante,
      aprovado: false,
      falhas: [...falhasDeExecucao, `erro_de_execucao:${nomeDoErro(erro)}`],
      custoMicrocentavos: custoGasto,
      chamadas: chamadasGastas,
      subiu: false,
      motivoSubida: null,
      temposDeTurnoMs,
      barradas,
      chamouODono: false,
      guarda: fecharDesfechos(barradasBrutas),
    };
  } finally {
    if (orc !== null) {
      await apagarPasta(orc);
    }
  }
}
