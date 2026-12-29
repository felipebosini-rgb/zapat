import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { TarefaAFazer } from "../src/db/fila-pagamentos.ts";
import { criarPagamentos } from "../src/db/pagamentos.ts";
import { criarPlataforma } from "../src/db/plataforma.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { parseEmpresaId } from "../src/dominio/empresa-id.ts";
import type { MercadoPagoFalso } from "../src/pagamento/falso.ts";
import { criarLacoPagamentos } from "../src/pagamento/laco.ts";
import type { PagamentoOnline } from "../src/pagamento/online.ts";
import { gerarCodigoLink } from "../src/seguranca/token.ts";
import { criarLimiteIp } from "../src/web/limite-ip.ts";
import { type Ambiente, abrirAmbiente, diaDeHoje, limparTudo, sp } from "./ajudantes/agenda.ts";
import { semearLink } from "./ajudantes/link.ts";
import { agendamentosDe, fone, permitirMarcar } from "./ajudantes/link-marcacao.ts";
import {
  camposMarcar,
  marcarPelaTela,
  oculto,
  postarMarcar,
  urlGestao,
  urlMarcar,
} from "./ajudantes/link-web.ts";
import {
  cobrancaDoAgendamento,
  donoQuery,
  type Mundo,
  mundoPagamento,
  pagamentosDaCobranca,
  semearConfirmadoLink,
  semearReserva,
  statusDoAgendamento,
  vencida,
} from "./ajudantes/pagamento.ts";
import {
  cabecalhosDoAviso,
  ligarComChave,
  logCapturado,
  mpFalsoDeProducao,
  pagamentoOnlineDeTeste,
  textoDoLog,
} from "./ajudantes/pagamento-online.ts";
import { criarServidorDeTeste, obter, type ServidorDeTeste } from "./ajudantes/web.ts";

/**
 * O pagamento na reserva de ponta a ponta (fatia B1, PR B, etapa 3b): a marcação pela tela, o
 * pagamento no MP falso, o aviso assinado, a rodada de rede e o que a cliente vê (E1 a E6), o log
 * depois de tudo (PG54), o laço com as duas voltas separadas (0b) e as fronteiras do código (F).
 */

let a: Ambiente;
/** O MP falso deste teste: o mundo (com a chave da conta) e o servidor usam o mesmo. */
let mp: MercadoPagoFalso;
const DIA = diaDeHoje(3);
const URL_BASE = "https://painel.teste";
const NOME_CLIENTE = "Maria da Silva";
const SEGREDO = "segredo-de-teste";

beforeAll(async () => {
  a = await abrirAmbiente(16);
});
beforeEach(async () => {
  await limparTudo(a);
  mp = mpFalsoDeProducao();
});

/** Um servidor com pagamento (ou sem) e o MP falso de produção, como a conta das empresas de teste. */
async function montar(o: { semPagamento?: boolean } = {}): Promise<{
  s: ServidorDeTeste;
  mp: MercadoPagoFalso;
  logs: ReturnType<typeof logCapturado>;
  pagamento: PagamentoOnline | null;
}> {
  const logs = logCapturado();
  const pagamento =
    o.semPagamento === true ? null : pagamentoOnlineDeTeste(a, mp, logs, undefined, URL_BASE);
  const s = await criarServidorDeTeste({
    plataforma: criarPlataforma(a.pool),
    pagamento,
    limiteLink: criarLimiteIp({ maximo: 1_000_000 }),
    limiteMarcacaoLink: criarLimiteIp({ maximo: 1_000_000 }),
  });
  return { s, mp, logs, pagamento };
}

/**
 * Mundo com o link ligado e a marcação liberada (o caminho que o cliente percorre). A conta tem chave de
 * verdade (passa pelo cofre), para o checkout poder ser criado no MP falso.
 */
async function mundoComLink(): Promise<Mundo & { readonly codigo: string }> {
  const semConta = await mundoPagamento(a, { conexao: false });
  const { conexaoId } = await ligarComChave(a, mp, semConta.empresa);
  const m: Mundo = { ...semConta, conexao: conexaoId };
  const codigo = await semearLink(a.dono, m.empresa);
  await permitirMarcar(a, m.empresa);
  return { ...m, codigo };
}

/** Aviso assinado de um pagamento da referência (o que o MP manda de verdade). */
async function avisarMp(
  s: ServidorDeTeste,
  referencia: string,
  mpPagamento: string,
): Promise<number> {
  const r = await s.app.inject({
    method: "POST",
    url: `/avisos/mercado-pago/${referencia}?type=payment&data.id=${mpPagamento}`,
    headers: cabecalhosDoAviso(mpPagamento, { segredo: SEGREDO }),
  });
  return r.statusCode;
}

/** A cobrança do agendamento e a referência dela (para pagar no falso). */
async function cobrancaDe(m: Mundo, agendamentoId: string) {
  const c = await cobrancaDoAgendamento(a, m.empresa, agendamentoId);
  if (c === null) {
    throw new Error("sem cobrança");
  }
  return c;
}

/** O agendamento que a marcação criou (o único do cliente de teste). */
async function unicoAgendamento(m: Mundo): Promise<string> {
  const linhas = await agendamentosDe(a, m.empresa);
  const id = linhas[0]?.id;
  if (id === undefined || linhas.length !== 1) {
    throw new Error(`esperava 1 agendamento, achei ${linhas.length}`);
  }
  return id;
}

/** O que a gestão mostra ao cliente: o HTML da página do token. */
async function gestao(s: ServidorDeTeste, codigo: string, token: string): Promise<string> {
  return (await obter(s, urlGestao(codigo, token))).body;
}

describe("E1. marcar serviço pago, pagar, aviso e confirmação", () => {
  it("a tela manda à gestão sem 'confirmado'; Pagar com o endereço; aviso 200; 'Pagamento confirmado.'; 8000 centavos", async () => {
    const m = await mundoComLink();
    const { s, mp, logs, pagamento } = await montar();
    const inicio = sp(DIA, "10:00");

    const { resposta, token } = await marcarPelaTela(
      s,
      { codigo: m.codigo, servico: m.servicoPago, profissional: m.profissional },
      DIA,
      inicio,
      { nome: NOME_CLIENTE, whatsapp: fone(1) },
    );
    expect(resposta.statusCode).toBe(303);
    expect(resposta.headers.location).toBe(urlGestao(m.codigo, token));
    expect(String(resposta.headers.location)).not.toContain("confirmado");

    const agendamentoId = await unicoAgendamento(m);
    const cobranca = await cobrancaDe(m, agendamentoId);
    expect(cobranca.valor_centavos).toBe(8000);
    const checkout = mp.controle.checkouts[0];
    expect(checkout?.pedido.referencia).toBe(cobranca.referencia);
    expect(cobranca.checkout_url).toBe(checkout?.url);

    // A gestão mostra o botão Pagar com o endereço do MP (e só ali).
    const antes = await gestao(s, m.codigo, token);
    expect(antes).toContain(`href="${checkout?.url}" rel="noreferrer">Pagar</a>`);
    expect(antes).toContain("Horário reservado.");
    // Com `?confirmado=1` na URL, a reserva que aguarda pagamento não mostra "confirmado".
    const comParametro = await obter(s, `${urlGestao(m.codigo, token)}?confirmado=1`);
    expect(comParametro.body).not.toContain("Agendamento confirmado.");

    // O cliente paga no MP; o aviso chega assinado; a rodada de rede confirma.
    const mpPagamento = mp.controle.pagar(cobranca.referencia);
    expect(await avisarMp(s, cobranca.referencia, mpPagamento)).toBe(200);
    await pagamento?.laco.rodadaRede();

    const depois = await gestao(s, m.codigo, token);
    expect(depois).toContain("Pagamento confirmado.");
    expect(depois).not.toContain(">Pagar</a>");
    expect(await statusDoAgendamento(a, m.empresa, agendamentoId)).toBe("confirmado");

    const pagos = await pagamentosDaCobranca(a, m.empresa, cobranca.id);
    expect(pagos).toHaveLength(1);
    expect(pagos[0]?.destino).toBe("confirmou");
    expect(pagos[0]?.valor_centavos).toBe(8000);
    expect((await cobrancaDe(m, agendamentoId)).valor_centavos).toBe(8000);

    // O log e a auditoria depois do caminho inteiro (PG54): nenhuma chave, código, estado ou corpo.
    const log = s.logs.texto() + textoDoLog(logs.linhas);
    expect(log).not.toContain(cobranca.referencia);
    expect(log).not.toContain("falso-acesso-");
    expect(log).not.toContain("falso-renovacao-");
    expect(log).not.toContain(SEGREDO);
    expect(log).not.toContain(NOME_CLIENTE);
    expect(log).not.toContain(fone(1));
    await s.fechar();
  });
});

describe("E2. o MP fora do ar na hora de marcar", () => {
  it("303 com 'pagamento=falhou'; o texto da gestão muda; o horário fica livre; nenhuma cobrança aberta", async () => {
    const m = await mundoComLink();
    const { s, mp } = await montar();
    mp.controle.fora = true;
    const inicio = sp(DIA, "10:00");

    const { resposta, token } = await marcarPelaTela(
      s,
      { codigo: m.codigo, servico: m.servicoPago, profissional: m.profissional },
      DIA,
      inicio,
      { nome: NOME_CLIENTE, whatsapp: fone(1) },
    );
    expect(resposta.statusCode).toBe(303);
    expect(resposta.headers.location).toBe(`${urlGestao(m.codigo, token)}?pagamento=falhou`);
    expect(String(resposta.headers.location)).not.toContain("confirmado");

    // A página que o redirecionamento leva (com o `?pagamento=falhou`).
    const pagina = (await obter(s, String(resposta.headers.location))).body;
    expect(pagina).toContain(
      "Não conseguimos abrir o pagamento agora, e o horário foi liberado. Nada foi cobrado.",
    );
    expect(pagina).toContain(`href="/agendar/${m.codigo}">escolha outro horário</a>`);
    expect(pagina).not.toContain("Pagar</a>");

    // O horário voltou: a revisão do mesmo horário abre de novo.
    const revisao = await obter(
      s,
      urlMarcar(
        { codigo: m.codigo, servico: m.servicoPago, profissional: m.profissional },
        DIA,
        inicio,
      ),
    );
    expect(revisao.body).toContain('name="pedido"');

    const abertas = await donoQuery<{ n: number }>(
      a,
      "SELECT count(*)::integer AS n FROM public.cobrancas WHERE estado IN ('criando', 'aguardando')",
      [],
      m.empresa,
    );
    expect(abertas[0]?.n).toBe(0);
    expect(await statusDoAgendamento(a, m.empresa, await unicoAgendamento(m))).toBe("expirado");

    // Um valor de `pagamento` fora de "falhou" não muda o texto (o padrão do estado expirado).
    const outroValor = await obter(s, `${urlGestao(m.codigo, token)}?pagamento=xpto`);
    expect(outroValor.body).toContain("O prazo para pagar passou e o horário foi liberado.");
    expect(outroValor.body).not.toContain("Nada foi cobrado.");
    await s.fechar();
  });
});

describe("E3. o mesmo POST duas vezes em paralelo", () => {
  it("uma reserva, um checkout no MP, e as duas respostas são 303 para a mesma gestão", async () => {
    const m = await mundoComLink();
    const { s, mp } = await montar();
    const pedido = gerarCodigoLink();
    const campos = camposMarcar(
      { servico: m.servicoPago, profissional: m.profissional },
      DIA,
      sp(DIA, "10:00"),
      pedido,
      { nome: NOME_CLIENTE, whatsapp: fone(1), condicao: "8000-online" },
    );
    const [primeiro, segundo] = await Promise.all([
      postarMarcar(s, m.codigo, campos),
      postarMarcar(s, m.codigo, campos),
    ]);
    expect(primeiro.statusCode).toBe(303);
    expect(segundo.statusCode).toBe(303);
    expect(primeiro.headers.location).toBe(urlGestao(m.codigo, pedido));
    expect(segundo.headers.location).toBe(primeiro.headers.location);
    expect(mp.controle.chamadas.criarCheckout).toBe(1);
    expect(mp.controle.checkouts).toHaveLength(1);
    expect(await agendamentosDe(a, m.empresa)).toHaveLength(1);
    await s.fechar();
  });
});

describe("E4. pagamento desligado neste ambiente", () => {
  it("o serviço pago é recusado como antes; o serviço comum marca; o aviso e a ligação dão 404", async () => {
    const m = await mundoComLink();
    const { s } = await montar({ semPagamento: true });
    const inicioPago = sp(DIA, "10:00");
    const revisaoPaga = await obter(
      s,
      urlMarcar(
        { codigo: m.codigo, servico: m.servicoPago, profissional: m.profissional },
        DIA,
        inicioPago,
      ),
    );
    const pago = await postarMarcar(
      s,
      m.codigo,
      camposMarcar(
        { servico: m.servicoPago, profissional: m.profissional },
        DIA,
        inicioPago,
        oculto(revisaoPaga.body, "pedido"),
        { nome: NOME_CLIENTE, whatsapp: fone(1) },
      ),
    );
    expect(pago.statusCode).toBe(409);
    expect(pago.body).toContain("Não foi possível confirmar este horário.");
    expect(await agendamentosDe(a, m.empresa)).toHaveLength(0);

    const comum = await marcarPelaTela(
      s,
      { codigo: m.codigo, servico: m.servicoLivre, profissional: m.profissional },
      DIA,
      sp(DIA, "11:00"),
      { nome: NOME_CLIENTE, whatsapp: fone(2) },
    );
    expect(comum.resposta.statusCode).toBe(303);
    expect(comum.resposta.headers.location).toBe(
      `${urlGestao(m.codigo, comum.token)}?confirmado=1`,
    );

    const aviso = await s.app.inject({
      method: "POST",
      url: `/avisos/mercado-pago/${gerarCodigoLink()}?type=payment&data.id=10000001`,
      headers: cabecalhosDoAviso("10000001", { segredo: SEGREDO }),
    });
    expect(aviso.statusCode).toBe(404);
    expect((await obter(s, "/painel/pagamento")).statusCode).toBe(404);
    await s.fechar();
  });
});

describe("E5. pagou depois de vencer, e outro ocupou o horário", () => {
  it("a devolução é feita no falso; a gestão mostra o aviso da devolução; o outro cliente fica intacto", async () => {
    const m = await mundoComLink();
    const { s, mp, pagamento } = await montar();
    const inicio = sp(DIA, "10:00");

    // A reserva venceu e o horário foi liberado.
    const vencida1 = await semearReserva(a, m, {
      inicio,
      telefone: fone(3),
      nome: NOME_CLIENTE,
      ...vencida(),
    });
    expect(
      await criarPagamentos({ comEmpresa: a.comEmpresa }).liberar(
        m.empresa,
        vencida1.agendamentoId,
      ),
    ).toBe("liberado");
    // Outro cliente marcou o mesmo horário.
    await semearConfirmadoLink(a, m, inicio, fone(4));
    // O cliente, que já tinha o endereço do checkout, paga depois do vencimento.
    const credencial = mp.controle.credencial("1234567890");
    await mp.criarCheckout(credencial.acesso, {
      referencia: vencida1.referencia,
      valorCentavos: 8000,
      servicoNome: "Corte",
      criadoEm: new Date(Date.now() - 60 * 60_000),
      reservaAte: new Date(Date.now() - 45 * 60_000),
      chaveIdempotencia: vencida1.cobrancaId,
      avisoUrl: `${URL_BASE}/avisos/mercado-pago/${vencida1.referencia}`,
      voltaUrl: `${URL_BASE}/pagamento/${vencida1.referencia}`,
    });
    const mpPagamento = mp.controle.pagar(vencida1.referencia);
    expect(await avisarMp(s, vencida1.referencia, mpPagamento)).toBe(200);
    await pagamento?.laco.rodadaRede();
    await pagamento?.laco.rodadaRede();

    const pagos = await pagamentosDaCobranca(a, m.empresa, vencida1.cobrancaId);
    expect(pagos[0]?.destino).toBe("devolver");
    expect(pagos[0]?.devolucao_estado).toBe("feita");
    expect(mp.controle.devolucoes).toHaveLength(1);
    // O id da devolução no falso é só dígitos, a partir de 20000001 (formato que o banco aceita).
    expect(mp.controle.devolucoes[0]?.id).toBe("20000001");

    const pagina = await gestao(s, m.codigo, vencida1.token);
    expect(pagina).toContain("O valor pago foi devolvido.");
    expect(pagina).toContain("O prazo para pagar passou e o horário foi liberado.");

    // O outro cliente segue confirmado e nenhum horário ficou duplo.
    const confirmados = await donoQuery<{ n: number }>(
      a,
      "SELECT count(*)::integer AS n FROM public.agendamentos WHERE status = 'confirmado'",
      [],
      m.empresa,
    );
    expect(confirmados[0]?.n).toBe(1);

    const log = s.logs.texto();
    expect(log).not.toContain(vencida1.referencia);
    expect(log).not.toContain(NOME_CLIENTE);
    await s.fechar();
  });
});

describe("E7. o laço e o log ao fechar o servidor", () => {
  it("fechar o servidor para o laço: depois, a rede não inicia mais tarefa nenhuma", async () => {
    const m = await mundoComLink();
    const { s, pagamento } = await montar();
    const inicio = sp(DIA, "10:00");
    const { resposta } = await marcarPelaTela(
      s,
      { codigo: m.codigo, servico: m.servicoPago, profissional: m.profissional },
      DIA,
      inicio,
      { nome: NOME_CLIENTE, whatsapp: fone(1) },
    );
    expect(resposta.statusCode).toBe(303);
    const agendamentoId = await unicoAgendamento(m);
    const cobranca = await cobrancaDe(m, agendamentoId);
    const mpPagamento = mp.controle.pagar(cobranca.referencia);
    expect(await avisarMp(s, cobranca.referencia, mpPagamento)).toBe(200);

    // Fechado o servidor, o laço para: a conferência que o aviso deixou pendente não roda.
    await s.fechar();
    expect(await pagamento?.laco.rodadaRede()).toBe(0);
    expect(await statusDoAgendamento(a, m.empresa, agendamentoId)).toBe("proposto");
  });

  it("o log do servidor redige as chaves do pagamento, e o err.code do banco continua", async () => {
    const { s } = await montar();
    const segredo = "valor-secreto-pg54";
    const chaves = [
      "code",
      "state",
      "access_token",
      "refresh_token",
      "client_secret",
      "acesso",
      "renovacao",
      "verificador",
      "estado_oauth",
    ];
    // `code` só no topo (um `code` aninhado é o `err.code` do banco, que o log precisa); as outras
    // chaves, no topo e aninhadas.
    s.app.log.info({ code: segredo }, "teste de redação");
    for (const chave of chaves.filter((c) => c !== "code")) {
      s.app.log.info({ [chave]: segredo, aninhado: { [chave]: segredo } }, "teste de redação");
    }
    s.app.log.error({ err: Object.assign(new Error("falha"), { code: "23505" }) }, "erro de banco");
    const texto = s.logs.texto();
    expect(texto).not.toContain(segredo);
    expect(texto).toContain("[removido]");
    expect(texto).toContain('"code":"23505"');
    await s.fechar();
  });
});

describe("E6. serviço comum com o pagamento ligado", () => {
  it("303 com 'confirmado=1' e nenhum checkout no MP", async () => {
    const m = await mundoComLink();
    const { s, mp } = await montar();
    const { resposta, token } = await marcarPelaTela(
      s,
      { codigo: m.codigo, servico: m.servicoLivre, profissional: m.profissional },
      DIA,
      sp(DIA, "10:00"),
      { nome: NOME_CLIENTE, whatsapp: fone(1) },
    );
    expect(resposta.statusCode).toBe(303);
    expect(resposta.headers.location).toBe(`${urlGestao(m.codigo, token)}?confirmado=1`);
    // A reserva confirmada mostra "Agendamento confirmado." só com o parâmetro na URL.
    const comParametro = await obter(s, `${urlGestao(m.codigo, token)}?confirmado=1`);
    expect(comParametro.body).toContain("Agendamento confirmado.");
    expect(mp.controle.chamadas.criarCheckout).toBe(0);
    await s.fechar();
  });
});

describe("0b. o laço: a liberação e a rede têm filas separadas", () => {
  const EMPRESA: EmpresaId = parseEmpresaId("0198f3a2-7c3e-7a41-9b5d-2f6e8c1a4d90");
  const TAREFA_LIBERAR: TarefaAFazer = { tarefa: "liberar", id: "11111111", empresaId: EMPRESA };
  const TAREFA_REDE: TarefaAFazer = { tarefa: "conferir", id: "22222222", empresaId: EMPRESA };

  /** Um laço com as peças falsas: a fila devolve uma tarefa de cada volta, e cada peça pode travar. */
  function lacoComFalsos(o: {
    liberar?: () => Promise<"liberado" | "ainda_nao" | "nada_a_fazer">;
    conferir?: () => Promise<"feita" | "de_novo" | "falhou" | "parada" | "nada">;
  }) {
    const sinais: string[] = [];
    const laco = criarLacoPagamentos({
      fila: {
        aFazer: async (tarefas) => (tarefas.includes("liberar") ? [TAREFA_LIBERAR] : [TAREFA_REDE]),
      },
      pagamentos: {
        liberar: o.liberar ?? (async () => "liberado" as const),
      },
      conferencia: {
        conferir: o.conferir ?? (async () => "feita"),
      },
      devolucao: { devolver: async () => "nada" },
      acesso: { renovarPelaTarefa: async () => "nada" },
      conexoes: { apagarChave: async () => "nada_a_fazer", vencerAutorizada: async () => false },
      log: {
        info: () => sinais.push("info"),
        warn: () => sinais.push("warn"),
        error: () => sinais.push("error"),
      },
      intervaloMs: 60_000,
      simultaneas: 4,
    });
    return { laco, sinais };
  }

  it("com a liberação travada, a rede anda; e com a rede travada, a liberação anda", async () => {
    // A liberação trava: a rede (a conferência) termina mesmo assim.
    let soltarLiberacao: () => void = () => undefined;
    const travada = new Promise<"liberado">((resolver) => {
      soltarLiberacao = () => resolver("liberado");
    });
    const { laco: umaVolta } = lacoComFalsos({ liberar: () => travada });
    const liberando = umaVolta.rodadaLiberar();
    const redeAnda = await umaVolta.rodadaRede();
    expect(redeAnda).toBe(1);
    // parar() espera as duas: ainda não termina com a liberação travada.
    let parou = false;
    const parada = umaVolta.parar().then(() => {
      parou = true;
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(parou).toBe(false);
    soltarLiberacao();
    expect(await liberando).toBe(1);
    await parada;
    expect(parou).toBe(true);

    // A rede trava: a liberação termina mesmo assim.
    let soltarRede: () => void = () => undefined;
    const redeTravada = new Promise<"feita">((resolver) => {
      soltarRede = () => resolver("feita");
    });
    const { laco: outraVolta } = lacoComFalsos({ conferir: () => redeTravada });
    const redeEmCurso = outraVolta.rodadaRede();
    const liberadas = await outraVolta.rodadaLiberar();
    expect(liberadas).toBe(1);
    soltarRede();
    await redeEmCurso;
    await outraVolta.parar();
  });
});

describe("F. fronteiras do código (estático)", () => {
  const raiz = fileURLToPath(new URL("../", import.meta.url));
  const ler = (caminho: string): string => readFileSync(`${raiz}${caminho}`, "utf8");
  const semComentarios = (fonte: string): string =>
    fonte.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

  function arquivosDe(pasta: string): string[] {
    return readdirSync(`${raiz}${pasta}`).flatMap((nome) => {
      const caminho = `${pasta}${nome}`;
      if (statSync(`${raiz}${caminho}`).isDirectory()) {
        return arquivosDe(`${caminho}/`);
      }
      return [caminho];
    });
  }

  function importsRelativos(fonte: string): string[] {
    return [...fonte.matchAll(/(?:^|\n)\s*(?:import|export)\b[^"';]*?\bfrom\s*"(\.[^"]+)"/g)].map(
      (m) => m[1] ?? "",
    );
  }

  /** Todo arquivo que a rota alcança por imports (estáticos, de tipo também). */
  function alcancaveisDe(inicio: string): Set<string> {
    const visitados = new Set<string>();
    const fila = [inicio];
    while (fila.length > 0) {
      const atual = fila.pop() as string;
      if (visitados.has(atual)) {
        continue;
      }
      visitados.add(atual);
      for (const rel of importsRelativos(ler(atual))) {
        const alvo = new URL(rel, new URL(`file://${raiz}${atual}`));
        const caminho = fileURLToPath(alvo).slice(raiz.length);
        if (existsSync(`${raiz}${caminho}`)) {
          fila.push(caminho);
        }
      }
    }
    return visitados;
  }

  it("a rota do link não alcança o pagamento online, o contexto nem a plataforma por import", () => {
    const grafo = alcancaveisDe("src/web/rotas/link-marcacao.ts");
    expect(grafo.has("src/web/rotas/link-marcacao.ts")).toBe(true);
    for (const proibido of [
      "src/pagamento/online.ts",
      "src/web/contexto.ts",
      "src/db/plataforma.ts",
    ]) {
      expect(grafo.has(proibido), `não pode alcançar ${proibido}`).toBe(false);
    }
  });

  it("a rota do aviso e a da ligação não importam o laço nem o cliente do MP", () => {
    for (const rota of ["src/web/rotas/aviso-mercado-pago.ts", "src/web/rotas/pagamento.ts"]) {
      const grafo = alcancaveisDe(rota);
      expect(grafo.has("src/pagamento/laco.ts"), `${rota} não pode alcançar o laço`).toBe(false);
      expect(grafo.has("src/pagamento/mercado-pago.ts"), `${rota} não pode alcançar o MP`).toBe(
        false,
      );
    }
  });

  it("só main.ts chama laco.iniciar", () => {
    const quem = arquivosDe("src/").filter((caminho) =>
      /\blaco\.iniciar\(/.test(semComentarios(ler(caminho))),
    );
    expect(quem).toEqual(["src/main.ts"]);
  });

  it("api.mercadopago.com só aparece no adaptador real", () => {
    const quem = arquivosDe("src/").filter((caminho) =>
      ler(caminho).includes("api.mercadopago.com"),
    );
    expect(quem).toEqual(["src/pagamento/mercado-pago.ts"]);
  });
});
