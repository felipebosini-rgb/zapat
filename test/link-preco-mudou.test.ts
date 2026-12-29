import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { criarPlataforma } from "../src/db/plataforma.ts";
import type { MercadoPagoFalso } from "../src/pagamento/falso.ts";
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
import {
  agendamentosDe,
  clientesDe,
  fone,
  permitirMarcar,
  semearAgendamentoDoLink,
} from "./ajudantes/link-marcacao.ts";
import {
  type CamposMarcar,
  oculto,
  postarMarcar,
  tudoDaResposta,
  urlMarcar,
} from "./ajudantes/link-web.ts";
import { donoQuery, type Mundo, mundoPagamento } from "./ajudantes/pagamento.ts";
import {
  ligarComChave,
  logCapturado,
  mpFalsoDeProducao,
  pagamentoOnlineDeTeste,
} from "./ajudantes/pagamento-online.ts";
import { criarServidorDeTeste, obter, type ServidorDeTeste } from "./ajudantes/web.ts";

/**
 * A página de confirmar mostra um valor; o POST leva de volta a condição que ela mostrou (campo oculto
 * `condicao`). Se o serviço agora mostra outra, a reserva não acontece e a página volta com o valor
 * novo (409 com o aviso). Banco de verdade; dois servidores HTTP: um com pagamento e outro sem.
 * Casos T2 a T21 do briefing da etapa 2 (preco-muda-etapa2-pagina.md, seção 3).
 */

const URL_BASE = "https://painel.teste";
const SEM_LIMITE = () => criarLimiteIp({ maximo: 1_000_000 });
const DIA = diaDeHoje(3);
const HORA = "10:00";
const NEUTRA = "Não foi possível confirmar este horário.";
const SEM_VALOR =
  "Confira os dados antes de confirmar. Nada foi reservado nem cobrado. Se estiver de acordo, confirme de novo.";
const ZERO = { agendamentos: 0, clientes: 0, cobrancas: 0 };

/** O aviso da revisão: descreve só o valor e a forma que valem agora. */
const aviso = (valor: string, cobra: boolean): string =>
  `Confira o preço antes de confirmar: agora é ${valor}${cobra ? ", pago ao reservar" : ""}. Nada foi reservado nem cobrado. Se estiver de acordo, confirme de novo.`;

/** A frase dos 15 minutos, com o valor que a página mostra. */
const frase = (valor: string): string =>
  `Este serviço é pago ao reservar. Depois de confirmar, você tem 15 minutos para pagar ${valor} pelo Mercado Pago. Sem o pagamento, o horário é liberado.`;

let a: Ambiente;
let mp: MercadoPagoFalso;
/** Com pagamento neste ambiente. */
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

type Com = Mundo & { readonly codigo: string };

/**
 * Empresa com conta de pagamento ligada, o link (com ou sem preços) e "permitir marcar". Corte (8000,
 * cobra ao reservar) e Barba (5000, não cobra), com a profissional que faz os dois.
 */
async function mundo(o: { readonly mostrarPrecos?: boolean } = {}): Promise<Com> {
  const base = await mundoPagamento(a, { conexao: false });
  await ligarComChave(a, mp, base.empresa);
  const codigo = await semearLink(a.dono, base.empresa, {
    mostrarPrecos: o.mostrarPrecos ?? false,
  });
  await permitirMarcar(a, base.empresa);
  return { ...base, codigo };
}

const urlDe = (m: Com, servico: string, hora = HORA) =>
  urlMarcar({ codigo: m.codigo, servico, profissional: m.profissional }, DIA, sp(DIA, hora));

/** Os campos que o navegador manda: os ocultos da página, mais nome e WhatsApp preenchidos. */
function camposDaPagina(corpo: string, whatsapp = fone(1)): CamposMarcar {
  return {
    servico: oculto(corpo, "servico"),
    profissional: oculto(corpo, "profissional"),
    dia: oculto(corpo, "dia"),
    inicio: oculto(corpo, "inicio"),
    pedido: oculto(corpo, "pedido"),
    condicao: oculto(corpo, "condicao"),
    nome: "Maria Souza",
    whatsapp,
    site: "",
  };
}

/** A revisão (GET) de um serviço, com o corpo e os campos que o formulário devolveria. */
async function paginaDe(s: ServidorDeTeste, m: Com, servico: string, hora = HORA) {
  const r = await obter(s, urlDe(m, servico, hora));
  expect(r.statusCode).toBe(200);
  return { corpo: r.body, campos: camposDaPagina(r.body) };
}

/** Um UPDATE do serviço feito como a aplicação faz (com a empresa e o ator). */
async function mudar(m: Mundo, sql: string, valores: unknown[]): Promise<void> {
  await a.comEmpresa(m.empresa, (tx) => tx.query(sql, valores), { atorId: a.ator });
}

const mudarPreco = (m: Mundo, servico: string, centavos: number) =>
  mudar(m, "UPDATE public.servicos SET preco_centavos = $2 WHERE id = $1", [servico, centavos]);

const mudarCobranca = (m: Mundo, servico: string, cobra: boolean) =>
  mudar(m, "UPDATE public.servicos SET cobrar_online = $2 WHERE id = $1", [servico, cobra]);

/** Mostrar ou esconder os preços do link (como dono: a tabela do link não tem RLS). */
async function mostrarPrecosDoLink(m: Mundo, mostra: boolean): Promise<void> {
  await a.dono.query(
    "UPDATE plataforma.links_agendamento SET mostrar_precos = $2 WHERE empresa_id = $1",
    [m.empresa, mostra],
  );
}

/** A conta do Mercado Pago cai (como dono, depois da reserva ou antes da marcação). */
async function contaCai(m: Mundo): Promise<void> {
  await comoDonoAtor(a.dono, m.empresa, a.ator, (c) =>
    c.query("UPDATE public.mp_conexoes SET estado = 'sem_acesso' WHERE empresa_id = $1", [
      m.empresa,
    ]),
  );
}

/** Quantos agendamentos, clientes e cobranças a empresa tem. */
async function gravado(m: Mundo) {
  const cobrancas = await donoQuery<{ n: number }>(
    a,
    "SELECT count(*)::int AS n FROM public.cobrancas",
    [],
    m.empresa,
  );
  return {
    agendamentos: (await agendamentosDe(a, m.empresa)).length,
    clientes: (await clientesDe(a, m.empresa)).length,
    cobrancas: cobrancas[0]?.n ?? 0,
  };
}

describe("T2 a T4. o valor mudou depois da página", () => {
  it("T2 · cobra, preços escondidos: a página mostra R$ 80,00; com 9000 o POST volta 409 com o aviso, a frase e o valor novo, e nada é gravado", async () => {
    const m = await mundo();
    const p = await paginaDe(com, m, m.servicoPago);
    expect(p.corpo).toContain("R$ 80,00");
    expect(p.campos.condicao).toBe("8000-online");
    await mudarPreco(m, m.servicoPago, 9000);
    const checkoutsAntes = mp.controle.checkouts.length;

    const r = await postarMarcar(com, m.codigo, p.campos);
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain(aviso("R$ 90,00", true));
    expect(r.body).toContain(frase("R$ 90,00"));
    expect(r.body).not.toContain("R$ 80,00");
    expect(r.body).toContain("Maria Souza");
    expect(r.body).toContain(fone(1));
    expect(oculto(r.body, "pedido")).toBe(p.campos.pedido);
    expect(oculto(r.body, "condicao")).toBe("9000-online");
    expect(await gravado(m)).toEqual(ZERO);
    expect(mp.controle.checkouts.length).toBe(checkoutsAntes);
  });

  it("T3 · depois da T2, o POST com os campos da página nova reserva 9000 e cobra 9000", async () => {
    const m = await mundo();
    const p = await paginaDe(com, m, m.servicoPago);
    await mudarPreco(m, m.servicoPago, 9000);
    const velho = await postarMarcar(com, m.codigo, p.campos);
    expect(velho.statusCode).toBe(409);
    const checkoutsAntes = mp.controle.checkouts.length;

    const novo = await postarMarcar(com, m.codigo, camposDaPagina(velho.body));
    expect(novo.statusCode).toBe(303);
    expect(String(novo.headers.location)).toContain("/horario/");
    const [ag] = await agendamentosDe(a, m.empresa);
    expect(ag?.preco_centavos).toBe(9000);
    const cobrancas = await donoQuery<{ valor_centavos: number }>(
      a,
      "SELECT valor_centavos FROM public.cobrancas",
      [],
      m.empresa,
    );
    expect(cobrancas.map((c) => c.valor_centavos)).toEqual([9000]);
    expect(mp.controle.checkouts.length).toBe(checkoutsAntes + 1);
    expect(mp.controle.checkouts.at(-1)?.pedido.valorCentavos).toBe(9000);
  });

  it("T4 · Barba com preços visíveis, 5000 → 9000: 409 com o aviso do preço (sem forma de pagamento); o 2º POST com a página nova dá 303 e agenda 9000", async () => {
    const m = await mundo({ mostrarPrecos: true });
    const p = await paginaDe(com, m, m.servicoLivre);
    expect(p.campos.condicao).toBe("5000-local");
    await mudarPreco(m, m.servicoLivre, 9000);

    const r = await postarMarcar(com, m.codigo, p.campos);
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain(aviso("R$ 90,00", false));
    expect(oculto(r.body, "condicao")).toBe("9000-local");
    expect(r.body).toContain("Maria Souza");
    expect(r.body).toContain(fone(1));
    expect(oculto(r.body, "pedido")).toBe(p.campos.pedido);
    expect(await gravado(m)).toEqual(ZERO);

    const confirmou = await postarMarcar(com, m.codigo, camposDaPagina(r.body));
    expect(confirmou.statusCode).toBe(303);
    expect(String(confirmou.headers.location)).toContain("?confirmado=1");
    const [ag] = await agendamentosDe(a, m.empresa);
    expect(ag?.preco_centavos).toBe(9000);
  });
});

describe("T6 a T8. reserva repetida, condição vazia e campo que chega estranho", () => {
  it("T6 · reserva feita por 8000; preço 9000; o MESMO POST de novo volta para a mesma gestão, com 1 agendamento de 8000", async () => {
    const m = await mundo();
    const p = await paginaDe(com, m, m.servicoPago);
    const primeiro = await postarMarcar(com, m.codigo, p.campos);
    expect(primeiro.statusCode).toBe(303);
    await mudarPreco(m, m.servicoPago, 9000);

    const repetido = await postarMarcar(com, m.codigo, p.campos);
    expect(repetido.statusCode).toBe(303);
    expect(repetido.headers.location).toBe(primeiro.headers.location);
    const agendados = await agendamentosDe(a, m.empresa);
    expect(agendados).toHaveLength(1);
    expect(agendados[0]?.preco_centavos).toBe(8000);
  });

  it('T7 · Barba com preços escondidos: 5000-local e 9000-local dão 409 idênticos, sem valor e sem gravar; com "" dá 303', async () => {
    const m = await mundo();
    const p = await paginaDe(com, m, m.servicoLivre);
    expect(p.campos.condicao).toBe("");

    const umCinco = await postarMarcar(com, m.codigo, { ...p.campos, condicao: "5000-local" });
    const umNove = await postarMarcar(com, m.codigo, { ...p.campos, condicao: "9000-local" });
    expect(umCinco.statusCode).toBe(409);
    expect(umNove.statusCode).toBe(409);
    expect(umNove.body).toBe(umCinco.body);
    expect(umCinco.body).toContain(SEM_VALOR);
    expect(umCinco.body).not.toContain("R$");
    expect(await gravado(m)).toEqual(ZERO);

    const certo = await postarMarcar(com, m.codigo, p.campos);
    expect(certo.statusCode).toBe(303);
  });

  it('T8 · condição "><b>zz9 no POST: "zz9" não aparece no corpo, e o campo oculto traz a condição certa', async () => {
    const m = await mundo();
    const p = await paginaDe(com, m, m.servicoPago);
    const r = await postarMarcar(com, m.codigo, { ...p.campos, condicao: '"><b>zz9' });
    expect(r.statusCode).toBe(409);
    expect(r.body).not.toContain("zz9");
    expect(oculto(r.body, "condicao")).toBe("8000-online");
  });

  it('T21 · o log do servidor no caso da T8 não contém "zz9"', async () => {
    const m = await mundo();
    const p = await paginaDe(com, m, m.servicoPago);
    com.logs.linhas.length = 0;
    await postarMarcar(com, m.codigo, { ...p.campos, condicao: '"><b>zz9' });
    expect(com.logs.texto()).not.toContain("zz9");
  });
});

describe("T9. telefone só importa depois da conferência do preço", () => {
  it("T9 · Corte com 7000-online: (a) telefone novo e (b) telefone com 2 futuros pelo link dão a mesma resposta; (c) horário ocupado dá o mesmo corpo da recusa neutra", async () => {
    const m = await mundo();
    const p = await paginaDe(com, m, m.servicoPago);
    // (b): duas reservas futuras do telefone 30, pelo link, no mesmo dia, depois das 10:00.
    for (const hora of ["11:00", "14:00"]) {
      await semearAgendamentoDoLink(
        a,
        { empresa: m.empresa, servico: m.servicoLivre, profissional: m.profissional },
        {
          inicio: sp(DIA, hora),
          fim: sp(DIA, hora.replace(":00", ":30")),
          telefone: fone(30),
        },
      );
    }
    const clientesAntes = (await clientesDe(a, m.empresa)).length;

    const ra = await postarMarcar(com, m.codigo, {
      ...p.campos,
      whatsapp: fone(20),
      condicao: "7000-online",
    });
    const rb = await postarMarcar(com, m.codigo, {
      ...p.campos,
      whatsapp: fone(30),
      condicao: "7000-online",
    });
    expect(ra.statusCode).toBe(409);
    expect(ra.body).toContain(aviso("R$ 80,00", true));
    expect(tudoDaResposta(ra).split(fone(20)).join("FIXO")).toBe(
      tudoDaResposta(rb).split(fone(30)).join("FIXO"),
    );
    expect((await clientesDe(a, m.empresa)).length).toBe(clientesAntes);

    // (c): o horário das 10:00 fica ocupado; o POST com a condição certa dá a recusa neutra.
    await semearAgendamentoDoLink(
      a,
      { empresa: m.empresa, servico: m.servicoLivre, profissional: m.profissional },
      { inicio: sp(DIA, HORA), fim: sp(DIA, "10:30"), telefone: fone(40) },
    );
    const errada = await postarMarcar(com, m.codigo, {
      ...p.campos,
      whatsapp: fone(50),
      condicao: "7000-online",
    });
    const certa = await postarMarcar(com, m.codigo, {
      ...p.campos,
      whatsapp: fone(50),
      condicao: "8000-online",
    });
    expect(certa.statusCode).toBe(409);
    expect(certa.body).toContain(NEUTRA);
    expect(errada.body).toBe(certa.body);
    expect(tudoDaResposta(errada)).toBe(tudoDaResposta(certa));
  });
});

describe("T11 a T14. a condição muda para mais ou para menos", () => {
  it('T11 · servidor sem pagamento, Corte, preços escondidos: POST com "" dá 409 neutro, sem aviso', async () => {
    const m = await mundo();
    const p = await paginaDe(sem, m, m.servicoPago);
    const r = await postarMarcar(sem, m.codigo, { ...p.campos, condicao: "" });
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain(NEUTRA);
    expect(r.body).not.toContain("Nada foi reservado nem cobrado");
  });

  it.each([
    {
      nome: "preços visíveis, fixo sem cobrar, com pagamento",
      mostra: true,
      caso: "livre",
      tipo: "fixo",
      cobra: false,
      servidor: "com",
    },
    {
      nome: "preços visíveis, fixo que cobra, com pagamento",
      mostra: true,
      caso: "pago",
      tipo: "fixo",
      cobra: true,
      servidor: "com",
    },
    {
      nome: "preços visíveis, a_partir_de sem cobrar, com pagamento",
      mostra: true,
      caso: "livre",
      tipo: "a_partir_de",
      cobra: false,
      servidor: "com",
    },
    {
      nome: "preços escondidos, fixo sem cobrar, com pagamento",
      mostra: false,
      caso: "livre",
      tipo: "fixo",
      cobra: false,
      servidor: "com",
    },
    {
      nome: "preços escondidos, fixo que cobra, com pagamento",
      mostra: false,
      caso: "pago",
      tipo: "fixo",
      cobra: true,
      servidor: "com",
    },
    {
      nome: "preços escondidos, a_partir_de sem cobrar, com pagamento",
      mostra: false,
      caso: "livre",
      tipo: "a_partir_de",
      cobra: false,
      servidor: "com",
    },
    {
      nome: "preços visíveis, fixo sem cobrar, sem pagamento",
      mostra: true,
      caso: "livre",
      tipo: "fixo",
      cobra: false,
      servidor: "sem",
    },
    {
      nome: "preços visíveis, fixo que cobra, sem pagamento",
      mostra: true,
      caso: "pago",
      tipo: "fixo",
      cobra: true,
      servidor: "sem",
    },
    {
      nome: "preços visíveis, a_partir_de sem cobrar, sem pagamento",
      mostra: true,
      caso: "livre",
      tipo: "a_partir_de",
      cobra: false,
      servidor: "sem",
    },
    {
      nome: "preços escondidos, fixo sem cobrar, sem pagamento",
      mostra: false,
      caso: "livre",
      tipo: "fixo",
      cobra: false,
      servidor: "sem",
    },
    {
      nome: "preços escondidos, fixo que cobra, sem pagamento",
      mostra: false,
      caso: "pago",
      tipo: "fixo",
      cobra: true,
      servidor: "sem",
    },
    {
      nome: "preços escondidos, a_partir_de sem cobrar, sem pagamento",
      mostra: false,
      caso: "livre",
      tipo: "a_partir_de",
      cobra: false,
      servidor: "sem",
    },
  ])("T12 · $nome: GET e POST com a página, sem mudar nada", async (c) => {
    const m = await mundo({ mostrarPrecos: c.mostra });
    if (c.tipo === "a_partir_de") {
      await mudar(m, "UPDATE public.servicos SET tipo_preco = 'a_partir_de' WHERE id = $1", [
        m.servicoLivre,
      ]);
    }
    const s = c.servidor === "com" ? com : sem;
    const servico = c.caso === "pago" ? m.servicoPago : m.servicoLivre;
    const p = await paginaDe(s, m, servico);
    const r = await postarMarcar(s, m.codigo, p.campos);
    if (c.servidor === "sem" && c.cobra) {
      expect(r.statusCode).toBe(409);
      expect(r.body).toContain(NEUTRA);
    } else {
      expect(r.statusCode).toBe(303);
    }
    expect(r.body).not.toContain("Nada foi reservado nem cobrado");
  });

  it("T13 · (a) preços visíveis, Barba passa a cobrar com 5000; (b) preços visíveis, Corte deixa de cobrar; (c) preços escondidos, Barba passa a cobrar: 409 e nada gravado", async () => {
    // (a)
    const ma = await mundo({ mostrarPrecos: true });
    const pa = await paginaDe(com, ma, ma.servicoLivre);
    await mudarCobranca(ma, ma.servicoLivre, true);
    const ra = await postarMarcar(com, ma.codigo, pa.campos);
    expect(ra.statusCode).toBe(409);
    expect(ra.body).toContain(aviso("R$ 50,00", true));
    expect(ra.body).toContain(frase("R$ 50,00"));
    expect(await gravado(ma)).toEqual(ZERO);

    // (b)
    const mb = await mundo({ mostrarPrecos: true });
    const pb = await paginaDe(com, mb, mb.servicoPago);
    await mudarCobranca(mb, mb.servicoPago, false);
    const rb = await postarMarcar(com, mb.codigo, pb.campos);
    expect(rb.statusCode).toBe(409);
    expect(rb.body).toContain("agora é R$ 80,00. Nada foi reservado nem cobrado.");
    expect(rb.body).not.toContain("pago ao reservar");
    expect(rb.body).not.toContain("Este serviço é pago ao reservar");
    expect(await gravado(mb)).toEqual(ZERO);

    // (c)
    const mc = await mundo();
    const pc = await paginaDe(com, mc, mc.servicoLivre);
    await mudarCobranca(mc, mc.servicoLivre, true);
    const rc = await postarMarcar(com, mc.codigo, pc.campos);
    expect(rc.statusCode).toBe(409);
    expect(rc.body).toContain(aviso("R$ 50,00", true));
    expect(rc.body).toContain(frase("R$ 50,00"));
    expect(await gravado(mc)).toEqual(ZERO);
  });

  it("T14 · Barba: (a) a empresa esconde os preços entre GET e POST (409 sem valor; o 2º POST dá 303); (b) passa a mostrar (409 com R$ 50,00)", async () => {
    // (a)
    const ma = await mundo({ mostrarPrecos: true });
    const pa = await paginaDe(com, ma, ma.servicoLivre);
    await mostrarPrecosDoLink(ma, false);
    const ra = await postarMarcar(com, ma.codigo, pa.campos);
    expect(ra.statusCode).toBe(409);
    expect(ra.body).toContain(SEM_VALOR);
    expect(ra.body).not.toContain("R$");
    const confirmou = await postarMarcar(com, ma.codigo, camposDaPagina(ra.body));
    expect(confirmou.statusCode).toBe(303);

    // (b)
    const mb = await mundo();
    const pb = await paginaDe(com, mb, mb.servicoLivre);
    await mostrarPrecosDoLink(mb, true);
    const rb = await postarMarcar(com, mb.codigo, pb.campos);
    expect(rb.statusCode).toBe(409);
    expect(rb.body).toContain(aviso("R$ 50,00", false));
  });
});

describe("T15 a T20. nome e WhatsApp, conta parada, embrulho e campo ausente", () => {
  it("T15 · Barba, preços visíveis, 5000 → 9000 com nome vazio: 400 com o erro do nome e o aviso de R$ 90,00; com nome vazio SEM mudança: 400 sem aviso", async () => {
    const m = await mundo({ mostrarPrecos: true });
    const p = await paginaDe(com, m, m.servicoLivre);
    await mudarPreco(m, m.servicoLivre, 9000);
    const comMudanca = await postarMarcar(com, m.codigo, { ...p.campos, nome: "" });
    expect(comMudanca.statusCode).toBe(400);
    expect(comMudanca.body).toContain("Informe seu nome");
    expect(comMudanca.body).toContain(aviso("R$ 90,00", false));

    const m2 = await mundo({ mostrarPrecos: true });
    const p2 = await paginaDe(com, m2, m2.servicoLivre);
    const semMudanca = await postarMarcar(com, m2.codigo, { ...p2.campos, nome: "" });
    expect(semMudanca.statusCode).toBe(400);
    expect(semMudanca.body).toContain("Informe seu nome");
    expect(semMudanca.body).not.toContain("Nada foi reservado nem cobrado");
  });

  it("T16 · Corte com preço 9000 e a conta em sem_acesso: POST com 8000-online dá 409 neutro, sem formulário", async () => {
    const m = await mundo();
    const p = await paginaDe(com, m, m.servicoPago);
    await mudarPreco(m, m.servicoPago, 9000);
    await contaCai(m);
    const r = await postarMarcar(com, m.codigo, p.campos);
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain(NEUTRA);
    expect(r.body).not.toContain('name="pedido"');
    expect(await gravado(m)).toEqual(ZERO);
  });

  it("T18 · Barba, preços visíveis, POST sem o campo condicao: 409 com o aviso de R$ 50,00; o 2º POST dá 303", async () => {
    const m = await mundo({ mostrarPrecos: true });
    const p = await paginaDe(com, m, m.servicoLivre);
    const { condicao: _semCondicao, ...semCampo } = p.campos;
    const r = await postarMarcar(com, m.codigo, semCampo);
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain(aviso("R$ 50,00", false));
    const confirmou = await postarMarcar(com, m.codigo, camposDaPagina(r.body));
    expect(confirmou.statusCode).toBe(303);
  });

  it('T19 · pagamento embrulhado que põe 9000 antes da transação e volta a 8000 depois: 409 com R$ 80,00, sem a palavra "mudou" e nada gravado', async () => {
    const m = await mundo();
    const real = pagamentoOnlineDeTeste(a, mp, logCapturado(), undefined, URL_BASE);
    const embrulhado = {
      ...real,
      marcarPeloLink: (async (...args: Parameters<typeof real.marcarPeloLink>) => {
        await mudarPreco(m, m.servicoPago, 9000);
        try {
          return await real.marcarPeloLink(...args);
        } finally {
          await mudarPreco(m, m.servicoPago, 8000);
        }
      }) as typeof real.marcarPeloLink,
    };
    const embr = await criarServidorDeTeste({
      plataforma: criarPlataforma(a.pool),
      pagamento: embrulhado,
      limiteLink: SEM_LIMITE(),
      limiteMarcacaoLink: SEM_LIMITE(),
    });
    try {
      const p = await paginaDe(embr, m, m.servicoPago);
      const r = await postarMarcar(embr, m.codigo, p.campos);
      expect(r.statusCode).toBe(409);
      expect(r.body).toContain(aviso("R$ 80,00", true));
      expect(r.body).not.toContain("mudou");
      expect(await gravado(m)).toEqual(ZERO);
    } finally {
      await embr.fechar();
    }
  });

  it('T20 · Barba com preços visíveis, 5000 sem cobrar → 9000 cobrando: 409 com "R$ 90,00, pago ao reservar" e a frase dos 15 minutos', async () => {
    const m = await mundo({ mostrarPrecos: true });
    const p = await paginaDe(com, m, m.servicoLivre);
    await mudarPreco(m, m.servicoLivre, 9000);
    await mudarCobranca(m, m.servicoLivre, true);
    const r = await postarMarcar(com, m.codigo, p.campos);
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain(aviso("R$ 90,00", true));
    expect(r.body).toContain(frase("R$ 90,00"));
    expect(await gravado(m)).toEqual(ZERO);
  });
});

describe("T19b e T22. o preço muda durante a transação, e o servidor sem pagamento também confere", () => {
  it("T19b · pagamento embrulhado que deixa 9000 durante a transação: o aviso mostra R$ 90,00 (o valor que vale na releitura, não o lido antes do POST)", async () => {
    const m = await mundo();
    const real = pagamentoOnlineDeTeste(a, mp, logCapturado(), undefined, URL_BASE);
    const embrulhado = {
      ...real,
      marcarPeloLink: (async (...args: Parameters<typeof real.marcarPeloLink>) => {
        await mudarPreco(m, m.servicoPago, 9000);
        return real.marcarPeloLink(...args);
      }) as typeof real.marcarPeloLink,
    };
    const embr = await criarServidorDeTeste({
      plataforma: criarPlataforma(a.pool),
      pagamento: embrulhado,
      limiteLink: SEM_LIMITE(),
      limiteMarcacaoLink: SEM_LIMITE(),
    });
    try {
      const p = await paginaDe(embr, m, m.servicoPago);
      expect(p.campos.condicao).toBe("8000-online");
      const r = await postarMarcar(embr, m.codigo, p.campos);
      expect(r.statusCode).toBe(409);
      expect(r.body).toContain(aviso("R$ 90,00", true));
      expect(r.body).not.toContain("R$ 80,00");
      expect(oculto(r.body, "condicao")).toBe("9000-online");
      expect(await gravado(m)).toEqual(ZERO);
    } finally {
      await embr.fechar();
    }
  });

  it("T19c · Barba com preços visíveis; o preço muda dentro do embrulho de marcarPeloLink (5000 → 9000): 409 com o aviso de R$ 90,00 e condicao 9000-local, sem R$ 50,00; o 2º POST dá 303", async () => {
    const m = await mundo({ mostrarPrecos: true });
    const real = pagamentoOnlineDeTeste(a, mp, logCapturado(), undefined, URL_BASE);
    const embrulhado = {
      ...real,
      marcarPeloLink: (async (...args: Parameters<typeof real.marcarPeloLink>) => {
        await mudarPreco(m, m.servicoLivre, 9000);
        return real.marcarPeloLink(...args);
      }) as typeof real.marcarPeloLink,
    };
    const embr = await criarServidorDeTeste({
      plataforma: criarPlataforma(a.pool),
      pagamento: embrulhado,
      limiteLink: SEM_LIMITE(),
      limiteMarcacaoLink: SEM_LIMITE(),
    });
    try {
      const p = await paginaDe(embr, m, m.servicoLivre);
      expect(p.campos.condicao).toBe("5000-local");
      const r = await postarMarcar(embr, m.codigo, p.campos);
      expect(r.statusCode).toBe(409);
      expect(r.body).toContain(aviso("R$ 90,00", false));
      expect(r.body).not.toContain("R$ 50,00");
      expect(oculto(r.body, "condicao")).toBe("9000-local");
      expect(await gravado(m)).toEqual(ZERO);
      const confirmou = await postarMarcar(com, m.codigo, camposDaPagina(r.body));
      expect(confirmou.statusCode).toBe(303);
    } finally {
      await embr.fechar();
    }
  });

  it("T22 · servidor sem pagamento, Barba com preços visíveis, 5000 → 9000: 409 com o aviso de R$ 90,00 e nada gravado", async () => {
    const m = await mundo({ mostrarPrecos: true });
    const p = await paginaDe(sem, m, m.servicoLivre);
    expect(p.campos.condicao).toBe("5000-local");
    await mudarPreco(m, m.servicoLivre, 9000);
    const r = await postarMarcar(sem, m.codigo, p.campos);
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain(aviso("R$ 90,00", false));
    expect(await gravado(m)).toEqual(ZERO);
  });
});
