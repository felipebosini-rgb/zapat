import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { criarPlataforma } from "../src/db/plataforma.ts";
import type { MercadoPagoFalso } from "../src/pagamento/falso.ts";
import { gerarCodigoLink } from "../src/seguranca/token.ts";
import { criarLimiteIp } from "../src/web/limite-ip.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import { semearLink } from "./ajudantes/link.ts";
import { agendamentosDe, fone, permitirMarcar } from "./ajudantes/link-marcacao.ts";
import {
  type CamposMarcar,
  camposMarcar,
  postarMarcar,
  tokenDoLocation,
  urlGestao,
} from "./ajudantes/link-web.ts";
import {
  confirmarComPagamento,
  ligarConexao,
  type Mundo,
  mundoPagamento,
  semearReserva,
} from "./ajudantes/pagamento.ts";
import {
  ligarComChave,
  logCapturado,
  mpFalsoDeProducao,
  pagamentoOnlineDeTeste,
} from "./ajudantes/pagamento-online.ts";
import { criarServidorDeTeste, obter, postarForm, type ServidorDeTeste } from "./ajudantes/web.ts";

/**
 * Serviço que cobra ao reservar, visto pelo link (fatia B2a, PR F, etapa B2): o valor antes de
 * confirmar (DF3), o serviço indisponível quando a conta do Mercado Pago está parada (DF4) e o que
 * a R12 proíbe mostrar. Banco de verdade; dois servidores HTTP: um com pagamento e outro sem.
 */

const URL_BASE = "https://painel.teste";
const SEM_LIMITE = () => criarLimiteIp({ maximo: 1_000_000 });
const DIA = diaDeHoje(3);
const FRASE_DO_PAGAMENTO =
  "Este serviço é pago ao reservar. Depois de confirmar, você tem 15 minutos para pagar R$ 80,00 pelo Mercado Pago. Sem o pagamento, o horário é liberado.";
const NEUTRA_REVISAO = "Esse horário não está disponível. Escolha outro.";
const INDISPONIVEL = "Indisponível pela internet no momento";

let a: Ambiente;
let mp: MercadoPagoFalso;
/** Com o pagamento ligado neste ambiente (a conta da configuração é a de produção). */
let com: ServidorDeTeste;
/** Sem pagamento neste ambiente. */
let sem: ServidorDeTeste;

beforeAll(async () => {
  a = await abrirAmbiente(16);
  mp = mpFalsoDeProducao();
  com = await criarServidorDeTeste({
    plataforma: criarPlataforma(a.pool),
    pagamento: pagamentoOnlineDeTeste(a, mp, logCapturado(), undefined, URL_BASE),
    limiteLink: SEM_LIMITE(),
    limiteMarcacaoLink: SEM_LIMITE(),
  });
  sem = await criarServidorDeTeste({
    plataforma: criarPlataforma(a.pool),
    pagamento: null,
    limiteLink: SEM_LIMITE(),
    limiteMarcacaoLink: SEM_LIMITE(),
  });
});
afterAll(async () => {
  await com.fechar();
  await sem.fechar();
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

interface Opcoes {
  /** `ligada`: conta com chave (pode abrir o pagamento); `parada`: conta sem acesso; `nenhuma`. */
  readonly conta: "ligada" | "parada" | "nenhuma";
  readonly mostrarPrecos?: boolean;
  /** Padrão: "permitir marcar" ligado. */
  readonly marcavel?: boolean;
}

/** Mundo com o link do código; a conta é a pedida. Corte cobra (80,00); Barba não cobra. */
async function mundo(o: Opcoes): Promise<Mundo & { readonly codigo: string }> {
  const base = await mundoPagamento(a, { conexao: false });
  let conexao = "";
  if (o.conta === "ligada") {
    conexao = (await ligarComChave(a, mp, base.empresa)).conexaoId;
  } else if (o.conta === "parada") {
    conexao = await ligarConexao(a, base.empresa, { estado: "sem_acesso" });
  }
  const codigo = await semearLink(a.dono, base.empresa, {
    mostrarPrecos: o.mostrarPrecos ?? false,
  });
  if (o.marcavel !== false) {
    await permitirMarcar(a, base.empresa);
  }
  return { ...base, conexao, codigo };
}

/** Trocar a conta para "sem acesso" depois de a reserva (a conta cai no meio). */
async function contaCai(m: Mundo): Promise<void> {
  await comoDonoAtor(a.dono, m.empresa, a.ator, (c) =>
    c.query("UPDATE public.mp_conexoes SET estado = 'sem_acesso' WHERE empresa_id = $1", [
      m.empresa,
    ]),
  );
}

/** A revisão de marcar (GET) de um serviço, com a hora pedida. */
const revisao = (m: { codigo: string; profissional: string }, servico: string, hora = "10:00") =>
  `/agendar/${m.codigo}/marcar?servico=${servico}&profissional=${m.profissional}&dia=${DIA}&inicio=${encodeURIComponent(sp(DIA, hora).toISOString())}`;

/** A lista de serviços do link (GET sem passos). */
const lista = (m: { codigo: string }) => `/agendar/${m.codigo}`;

/** A grade de um serviço (o passo depois da lista). */
const grade = (m: { codigo: string; profissional: string }, servico: string) =>
  `/agendar/${m.codigo}?servico=${servico}&profissional=${m.profissional}&dia=${DIA}`;

/**
 * O POST de marcar de um serviço, com o pedido dado. A condição é a que a página mostra: no servidor
 * COM pagamento, o serviço que cobra mostra o valor e a forma "ao reservar"; no sem pagamento (e para
 * o serviço que não cobra), é `""` com preços escondidos.
 */
const marcar = (
  s: ServidorDeTeste,
  m: Mundo & { readonly codigo: string },
  servico: string,
  pedido: string,
  extra: Partial<CamposMarcar> = {},
) =>
  postarMarcar(
    s,
    m.codigo,
    camposMarcar({ servico, profissional: m.profissional }, DIA, sp(DIA, "10:00"), pedido, {
      condicao: s === com && servico === m.servicoPago ? "8000-online" : "",
      ...extra,
    }),
  );

describe("F10. preços escondidos: o valor de quem cobra aparece antes de confirmar", () => {
  it("F10: a revisão do serviço que cobra mostra R$ 80,00 e a frase; a lista e a grade não mostram preço; a revisão do serviço que não cobra não mostra nada disso", async () => {
    const m = await mundo({ conta: "ligada" });
    const revisaoCorte = await obter(com, revisao(m, m.servicoPago));
    expect(revisaoCorte.statusCode).toBe(200);
    expect(revisaoCorte.body).toContain("R$ 80,00");
    expect(revisaoCorte.body).toContain(FRASE_DO_PAGAMENTO);
    // O valor também sai no resumo do serviço (a frase, sozinha, não basta).
    const resumoCorte = /<dt>Serviço<\/dt><dd>([\s\S]*?)<\/dd>/.exec(revisaoCorte.body)?.[1] ?? "";
    expect(resumoCorte).toContain("R$ 80,00");

    const listaDoLink = await obter(com, lista(m));
    expect(listaDoLink.body).toContain("Corte");
    expect(listaDoLink.body).not.toContain("R$");
    expect((await obter(com, grade(m, m.servicoPago))).body).not.toContain("R$");

    const barba = await obter(com, revisao(m, m.servicoLivre));
    expect(barba.statusCode).toBe(200);
    expect(barba.body).not.toContain("R$");
    expect(barba.body).not.toContain("Este serviço é pago ao reservar");
    expect((await obter(com, grade(m, m.servicoLivre))).body).not.toContain("R$");
  });

  it("F10: no 400 (nome vazio) a revisão do serviço que cobra mostra o valor e a frase", async () => {
    const m = await mundo({ conta: "ligada" });
    const r = await marcar(com, m, m.servicoPago, gerarCodigoLink(), { nome: "" });
    expect(r.statusCode).toBe(400);
    expect(r.body).toContain("R$ 80,00");
    expect(r.body).toContain(FRASE_DO_PAGAMENTO);
  });

  it("F10b: preços visíveis: a frase aparece e o valor só uma vez no resumo do serviço", async () => {
    const m = await mundo({ conta: "ligada", mostrarPrecos: true });
    const r = await obter(com, revisao(m, m.servicoPago));
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain(FRASE_DO_PAGAMENTO);
    const resumo = /<dt>Serviço<\/dt><dd>([\s\S]*?)<\/dd>/.exec(r.body)?.[1] ?? "";
    expect(resumo.split("R$").length - 1).toBe(1);
    expect(resumo).toContain("R$ 80,00");
  });

  it("F10 sem pagamento ligado neste ambiente: a revisão do serviço que cobra não mostra a frase", async () => {
    const m = await mundo({ conta: "ligada" });
    const r = await obter(sem, revisao(m, m.servicoPago));
    expect(r.body).not.toContain("Este serviço é pago ao reservar");
  });
});

describe("F20. conta parada: o serviço que cobra aparece como indisponível pela internet", () => {
  it("F20: conta parada: Corte sem link e com a frase de indisponível; ?servico= volta à lista; a revisão é a neutra, sem formulário", async () => {
    const m = await mundo({ conta: "parada" });
    const listaDoLink = await obter(com, lista(m));
    expect(listaDoLink.body).toContain(INDISPONIVEL);
    expect(listaDoLink.body).not.toContain(`servico=${m.servicoPago}`);
    expect(listaDoLink.body).toContain(`servico=${m.servicoLivre}`);

    const volta = await obter(com, `${lista(m)}?servico=${m.servicoPago}`);
    expect(volta.statusCode).toBe(200);
    expect(volta.body).toContain("Escolha o serviço");
    expect(volta.body).not.toContain("Escolha o profissional");
    expect(volta.body).not.toContain("Horários de");

    const revisaoCorte = await obter(com, revisao(m, m.servicoPago));
    expect(revisaoCorte.statusCode).toBe(200);
    expect(revisaoCorte.body).toContain(NEUTRA_REVISAO);
    expect(revisaoCorte.body).not.toContain('name="pedido"');
  });

  it("F20: conta parada: POST com dados bons e POST com nome vazio dão 409 com o mesmo corpo", async () => {
    const m = await mundo({ conta: "parada" });
    const bons = await marcar(com, m, m.servicoPago, gerarCodigoLink());
    const vazio = await marcar(com, m, m.servicoPago, gerarCodigoLink(), { nome: "" });
    expect(bons.statusCode).toBe(409);
    expect(vazio.statusCode).toBe(409);
    expect(vazio.body).toBe(bons.body);
  });

  it("F20: conta ligada: o mesmo serviço segue normal (link, revisão com formulário)", async () => {
    const m = await mundo({ conta: "ligada" });
    const listaDoLink = await obter(com, lista(m));
    expect(listaDoLink.body).not.toContain(INDISPONIVEL);
    expect(listaDoLink.body).toContain(`servico=${m.servicoPago}`);
    const revisaoCorte = await obter(com, revisao(m, m.servicoPago));
    expect(revisaoCorte.statusCode).toBe(200);
    expect(revisaoCorte.body).toContain('name="pedido"');
  });

  it("F20: conta parada: Barba (não cobra) segue normal até marcar", async () => {
    const m = await mundo({ conta: "parada" });
    const revisaoBarba = await obter(com, revisao(m, m.servicoLivre));
    expect(revisaoBarba.statusCode).toBe(200);
    expect(revisaoBarba.body).toContain('name="pedido"');
    const marcou = await marcar(com, m, m.servicoLivre, gerarCodigoLink());
    expect(marcou.statusCode).toBe(303);
    expect(String(marcou.headers.location)).toContain("/horario/");
    const [agendado] = await agendamentosDe(a, m.empresa);
    expect(agendado?.status).toBe("confirmado");
  });

  it("F20b: servidor sem pagamento: Corte segue como link (sem indisponível); a confirmação tem o formulário, sem preço nem frase; o POST dá 409 neutro", async () => {
    const m = await mundo({ conta: "ligada" });
    const listaDoLink = await obter(sem, lista(m));
    expect(listaDoLink.statusCode).toBe(200);
    expect(listaDoLink.body).not.toContain(INDISPONIVEL);
    expect(listaDoLink.body).toContain(`servico=${m.servicoPago}`);

    const revisaoCorte = await obter(sem, revisao(m, m.servicoPago));
    expect(revisaoCorte.statusCode).toBe(200);
    expect(revisaoCorte.body).toContain('name="pedido"');
    expect(revisaoCorte.body).not.toContain("R$");
    expect(revisaoCorte.body).not.toContain("Este serviço é pago ao reservar");

    const recusado = await marcar(sem, m, m.servicoPago, gerarCodigoLink());
    expect(recusado.statusCode).toBe(409);
    expect(recusado.body).toContain("Não foi possível confirmar este horário.");
  });

  it("F20c: sem 'permitir marcar' a página não muda com a conta parada", async () => {
    const m = await mundo({ conta: "ligada", marcavel: false });
    const antes = await obter(com, grade(m, m.servicoPago));
    await contaCai(m);
    const depois = await obter(com, grade(m, m.servicoPago));
    expect(depois.statusCode).toBe(antes.statusCode);
    expect(depois.body).toBe(antes.body);
    expect(depois.body).not.toContain(INDISPONIVEL);
  });

  it("F20d: conta cai depois da reserva: repetir o POST com o mesmo pedido dá 303 para a gestão", async () => {
    const m = await mundo({ conta: "ligada" });
    const pedido = gerarCodigoLink();
    const primeiro = await marcar(com, m, m.servicoPago, pedido);
    expect(primeiro.statusCode).toBe(303);
    const token = tokenDoLocation(primeiro);
    await contaCai(m);
    const repetido = await marcar(com, m, m.servicoPago, pedido);
    expect(repetido.statusCode).toBe(303);
    expect(repetido.headers.location).toBe(urlGestao(m.codigo, token));
  });

  it("F20e: remarcar um pago com a conta parada funciona como antes", async () => {
    const m = await mundo({ conta: "ligada" });
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    await confirmarComPagamento(a, m, r);
    await contaCai(m);
    const novo = await postarForm(com, `${urlGestao(m.codigo, r.token)}/remarcar/confirmar`, {
      profissional: m.profissional,
      dia: diaDeHoje(4),
      inicio: sp(diaDeHoje(4), "15:00").toISOString(),
      pedido: gerarCodigoLink(),
    });
    expect(novo.statusCode).toBe(303);
    expect(String(novo.headers.location)).toContain("/horario/");
    expect(novo.headers.location).not.toBe(urlGestao(m.codigo, r.token));
  });

  it("R12: na página indisponível não aparecem o número da conta, o ambiente nem o nome do cliente", async () => {
    const m = await mundo({ conta: "ligada" });
    await semearReserva(a, m, {
      inicio: sp(diaDeHoje(5), "11:00"),
      telefone: fone(2),
      nome: "Maria da Silva",
    });
    // A reserva nasce com a conta ligada; depois a conta para.
    await contaCai(m);
    const pagina = await obter(com, lista(m));
    expect(pagina.body).toContain(INDISPONIVEL);
    expect(pagina.body).not.toContain("1234567890");
    expect(pagina.body).not.toContain("producao");
    expect(pagina.body).not.toContain("Maria da Silva");
  });
});

describe("PR F, etapa 3. o ambiente do servidor também conta na página do link", () => {
  it("servidor de ambiente teste com conta ligada de produção: Corte indisponível na lista e GET de marcar neutro", async () => {
    const m = await mundo({ conta: "ligada" });
    const teste = await criarServidorDeTeste({
      plataforma: criarPlataforma(a.pool),
      pagamento: pagamentoOnlineDeTeste(a, mp, logCapturado(), undefined, URL_BASE, "teste"),
      limiteLink: SEM_LIMITE(),
      limiteMarcacaoLink: SEM_LIMITE(),
    });
    try {
      const listaDoLink = await obter(teste, lista(m));
      expect(listaDoLink.body).toContain(INDISPONIVEL);
      expect(listaDoLink.body).not.toContain(`servico=${m.servicoPago}`);
      const revisaoCorte = await obter(teste, revisao(m, m.servicoPago));
      expect(revisaoCorte.statusCode).toBe(200);
      expect(revisaoCorte.body).toContain(NEUTRA_REVISAO);
      expect(revisaoCorte.body).not.toContain('name="pedido"');
      expect(revisaoCorte.body).not.toContain("Este serviço é pago ao reservar");
    } finally {
      await teste.fechar();
    }
  });
});
