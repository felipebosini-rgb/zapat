import type { LightMyRequestResponse } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { acharOuCriarCliente } from "../src/db/clientes.ts";
import { ErroPlataforma, type Plataforma } from "../src/db/plataforma.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { criarLimiteIp } from "../src/web/limite-ip.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  fecharAmbiente,
  inserirAgendamento,
  inserirBloqueio,
  limparTudo,
  semearEmpresa,
  semearProfissional,
  semearServico,
  sp,
} from "./ajudantes/agenda.ts";
import { plataformaDe, semearLink } from "./ajudantes/link.ts";
import {
  agendamentosDe,
  clientesDe,
  permitirMarcar,
  semearAgendamentoDoLink,
  tokenNovo,
} from "./ajudantes/link-marcacao.ts";
import {
  camposMarcar,
  dia,
  marcarPelaTela,
  postarMarcar,
  tudoDaResposta,
  urlGestao,
  urlMarcar,
} from "./ajudantes/link-web.ts";
import { criarServidorDeTeste, obter, postarForm, type ServidorDeTeste } from "./ajudantes/web.ts";

/**
 * R12 na marcação pelo link (fatia 1.3d, PR B). Nenhuma resposta nova distingue ocupado,
 * compromisso pessoal, fora do horário, pausa, passado, limite do telefone nem isca; nenhuma traz
 * dado de outro cliente, da equipe ou de outra empresa; nenhuma deixa nome, telefone ou código no
 * log. Os testes do `link-r12.test.ts` (grade) continuam valendo, sem mudança.
 */

const M = {
  tituloBloqueio: "SEGREDO-TITULO-7f3a",
  descricaoBloqueio: "SEGREDO-DESCRICAO-BLOQUEIO-91c2",
  cliente: "SEGREDO-CLIENTE-b84d",
  observacao: "SEGREDO-OBSERVACAO-33e0",
  motivo: "SEGREDO-MOTIVO-CANCELAMENTO-5a17",
  descricaoServico: "SEGREDO-DESCRICAO-SERVICO-c6f9",
  endereco: "SEGREDO-ENDERECO-RUA-2d8e",
  servicoInativo: "SEGREDO-SERVICO-INATIVO-4b61",
  profissionalInativo: "SEGREDO-PROFISSIONAL-INATIVO-e07a",
  empresaB: "SEGREDO-EMPRESA-B-8f52",
  servicoB: "SEGREDO-SERVICO-B-1a9c",
  profissionalB: "SEGREDO-PROFISSIONAL-B-d435",
  clienteB: "SEGREDO-CLIENTE-B-67be",
  tituloB: "SEGREDO-TITULO-B-0c3d",
  // Outro cliente do mesmo link (nome e telefone de quem marcou antes).
  clienteDoLink: "SEGREDO-CLIENTE-DO-LINK-9e1b",
} as const;
const MARCADORES: readonly string[] = Object.values(M);

/** Telefone do outro cliente do link, em todas as formas que alguém poderia escrever. */
const FONE_OUTRO = "11977776666";
const FORMAS_DO_FONE_OUTRO = ["977776666", "97777-6666", "7777-6666", "5511977776666"];

let a: Ambiente;
let plat: Plataforma;
let s: ServidorDeTeste;

const SEM_LIMITE = () => criarLimiteIp({ maximo: 1_000_000 });

beforeAll(async () => {
  a = await abrirAmbiente(6);
  plat = plataformaDe(a);
  s = await criarServidorDeTeste({
    plataforma: plat,
    limiteLink: SEM_LIMITE(),
    limiteMarcacaoLink: SEM_LIMITE(),
  });
});
afterAll(async () => {
  await s.fechar();
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
  s.logs.linhas.length = 0;
});

/**
 * Nenhum marcador, em nenhuma caixa. `permitidos` são os que a página mostra de propósito (nome,
 * serviço e profissional da própria empresa B ao varrer a página dela).
 */
function semMarcadores(texto: string, onde: string, permitidos: readonly string[] = []): void {
  const livres = permitidos.map((p) => p.toLowerCase());
  const achados = (texto.match(/segredo-[a-z0-9-]+/gi) ?? []).filter(
    (x) => !livres.includes(x.toLowerCase()),
  );
  expect(achados, onde).toEqual([]);
  for (const m of MARCADORES) {
    if (!livres.includes(m.toLowerCase())) {
      expect(texto.toLowerCase(), `${onde}: ${m}`).not.toContain(m.toLowerCase());
    }
  }
  for (const forma of FORMAS_DO_FONE_OUTRO) {
    expect(texto, `${onde}: telefone de outro cliente (${forma})`).not.toContain(forma);
  }
}

const todaResposta = (r: LightMyRequestResponse): string =>
  `${r.statusCode}\n${JSON.stringify(r.headers)}\n${r.body}`;

interface Mundo {
  readonly empresa: EmpresaId;
  readonly codigo: string;
  readonly servico: string;
  readonly servicoInativo: string;
  readonly profissional: string;
  readonly profissionalInativo: string;
  readonly empresaB: EmpresaId;
  readonly codigoB: string;
  readonly servicoB: string;
  readonly profissionalB: string;
  readonly dia: string;
}

/** Empresa A (a do link, marcável) cheia de marcadores, mais a empresa B com os dela. */
async function semearMundo(): Promise<Mundo> {
  const d = dia(3);
  const empresa = await semearEmpresa(a, { nome: "Salão da Ju" });
  await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
    c.query("UPDATE public.empresas SET endereco = $1 WHERE id = $2", [M.endereco, empresa]),
  );
  const servico = await semearServico(a, empresa, { nome: "Corte", duracaoMin: 30 });
  await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
    c.query("UPDATE public.servicos SET descricao = $1 WHERE id = $2", [
      M.descricaoServico,
      servico,
    ]),
  );
  const servicoInativo = await semearServico(a, empresa, { nome: M.servicoInativo, ativo: false });
  const profissional = await semearProfissional(a, empresa, {
    nome: "Ju",
    servicos: [servico, servicoInativo],
  });
  const profissionalInativo = await semearProfissional(a, empresa, {
    nome: M.profissionalInativo,
    ativo: false,
    servicos: [servico],
  });
  await inserirBloqueio(a, {
    empresa,
    profissional,
    inicio: sp(d, "14:00"),
    fim: sp(d, "15:00"),
    titulo: M.tituloBloqueio,
    descricao: M.descricaoBloqueio,
  });
  await inserirAgendamento(a, {
    empresa,
    profissional,
    servico,
    inicio: sp(d, "10:00"),
    fim: sp(d, "10:30"),
    cliente: M.cliente,
    observacao: M.observacao,
  });
  // Outro cliente do link (nome e telefone) às 11:00.
  await semearAgendamentoDoLink(
    a,
    { empresa, servico, profissional },
    { inicio: sp(d, "11:00"), fim: sp(d, "11:30"), telefone: FONE_OUTRO, nome: M.clienteDoLink },
  );
  const codigo = await semearLink(a.dono, empresa);
  await permitirMarcar(a, empresa);

  const empresaB = await semearEmpresa(a, { nome: M.empresaB });
  const servicoB = await semearServico(a, empresaB, { nome: M.servicoB });
  const profissionalB = await semearProfissional(a, empresaB, {
    nome: M.profissionalB,
    servicos: [servicoB],
  });
  await inserirAgendamento(a, {
    empresa: empresaB,
    profissional: profissionalB,
    servico: servicoB,
    inicio: sp(d, "11:00"),
    fim: sp(d, "11:30"),
    cliente: M.clienteB,
  });
  await inserirBloqueio(a, {
    empresa: empresaB,
    profissional: profissionalB,
    inicio: sp(d, "15:00"),
    fim: sp(d, "16:00"),
    titulo: M.tituloB,
  });
  const codigoB = await semearLink(a.dono, empresaB);
  await permitirMarcar(a, empresaB);
  return {
    empresa,
    codigo,
    servico,
    servicoInativo,
    profissional,
    profissionalInativo,
    empresaB,
    codigoB,
    servicoB,
    profissionalB,
    dia: d,
  };
}

/** Os horários do dia que a varredura pede, de todo tipo (livre, ocupado, compromisso, pausa, fora). */
const HORAS = [
  "00:00",
  "03:00",
  "08:45",
  "09:00",
  "09:15",
  "10:00",
  "10:07",
  "10:15",
  "11:00",
  "11:30",
  "12:00",
  "12:30",
  "13:00",
  "14:00",
  "14:30",
  "15:00",
  "16:00",
  "17:30",
  "18:00",
  "23:45",
];

describe("MR1. varredura de marcadores nas respostas novas", () => {
  it("controle: a varredura enxerga marcador e telefone alheio, em qualquer caixa", () => {
    expect(() => semMarcadores("<p>SEGREDO-TITULO-7f3a</p>", "controle")).toThrow();
    expect(() => semMarcadores('{"x":"segredo-qualquer-123"}', "controle")).toThrow();
    expect(() => semMarcadores("<p>(11) 97777-6666</p>", "controle")).toThrow();
    expect(() => semMarcadores("<p>Salão da Ju</p>", "controle")).not.toThrow();
  });

  it("nenhuma resposta nova (200, 303, 400, 404, 409, 429, 500), em corpo, cabeçalho ou log, traz marcador", async () => {
    const m = await semearMundo();
    let respostas = 0;
    const conferir = (
      r: LightMyRequestResponse,
      onde: string,
      permitidos: readonly string[] = [],
    ) => {
      semMarcadores(todaResposta(r), onde, permitidos);
      respostas++;
    };

    // Revisão (GET) e POST de marcar para todos os horários e para ids ruins.
    const ruins = [
      `/agendar/${m.codigo}/marcar`,
      `/agendar/${m.codigo}/marcar?servico=${m.servicoInativo}&profissional=${m.profissional}&dia=${m.dia}&inicio=${encodeURIComponent(sp(m.dia, "10:00").toISOString())}`,
      `/agendar/${m.codigo}/marcar?servico=${m.servico}&profissional=${m.profissionalInativo}&dia=${m.dia}&inicio=${encodeURIComponent(sp(m.dia, "10:00").toISOString())}`,
      `/agendar/${m.codigo}/marcar?servico=${m.servicoB}&profissional=${m.profissionalB}&dia=${m.dia}&inicio=${encodeURIComponent(sp(m.dia, "11:00").toISOString())}`,
      `/agendar/${m.codigo}/marcar?servico=${m.servico}&profissional=${m.profissionalB}&dia=${m.dia}&inicio=${encodeURIComponent(sp(m.dia, "15:00").toISOString())}`,
      `/agendar/${m.codigo}/marcar?servico=${m.servico}&profissional=${m.profissional}&dia=2020-01-01&inicio=2020-01-01T12:00:00.000Z`,
      `/agendar/${m.codigo}/marcar?servico=${m.servico}&profissional=${m.profissional}&dia=lixo&inicio=%00%0d%0a`,
      `/agendar/${m.codigo}/marcar?x=${"A".repeat(2000)}`,
      // 404: código que não existe, malformado, de outra empresa sem a opção.
      "/agendar/AAAAAAAAAAAAAAAAAAAAAA/marcar",
      "/agendar/curto/marcar",
      `/agendar/${m.codigo}/horario/AAAAAAAAAAAAAAAAAAAAAA`,
      `/agendar/${m.codigo}/horario/curto/cancelar`,
      `/agendar/${m.codigo}/horario/${tokenNovo()}/remarcar`,
      `/agendar/${m.codigo}/horario/${tokenNovo()}/remarcar/confirmar`,
    ];
    for (const url of ruins) {
      conferir(await obter(s, url), url);
    }
    for (const hora of HORAS) {
      const inicio = sp(m.dia, hora);
      conferir(await obter(s, urlMarcar(m, m.dia, inicio)), `GET ${hora}`);
      conferir(
        await postarMarcar(s, m.codigo, camposMarcar(m, m.dia, inicio, tokenNovo())),
        `POST ${hora}`,
      );
    }
    // POST com dado inválido (400), isca e ids estranhos.
    for (const extra of [
      { nome: "" },
      { whatsapp: "abc" },
      { site: "x" },
      { servico: m.servicoB },
    ]) {
      conferir(
        await postarMarcar(
          s,
          m.codigo,
          camposMarcar(m, m.dia, sp(m.dia, "09:00"), tokenNovo(), extra),
        ),
        `POST ${JSON.stringify(extra)}`,
      );
    }

    // Gestão nos 5 estados, cancelar e remarcar (GET e POST), com dado alheio semeado.
    const base = { empresa: m.empresa, servico: m.servico, profissional: m.profissional };
    const marcado = (n: number) => ({
      inicio: sp(dia(n), "09:00"),
      fim: sp(dia(n), "09:30"),
      nome: M.clienteDoLink,
      telefone: FONE_OUTRO,
    });
    const ativo = await semearAgendamentoDoLink(a, base, marcado(6));
    const passado = await semearAgendamentoDoLink(a, base, marcado(-4));
    const cancelado = await semearAgendamentoDoLink(a, base, {
      ...marcado(7),
      status: "cancelado",
    });
    const remarcado = await semearAgendamentoDoLink(a, base, {
      ...marcado(8),
      status: "remarcado",
    });
    for (const t of [ativo, passado, cancelado, remarcado]) {
      const g = urlGestao(m.codigo, t.token);
      for (const sufixo of [
        "",
        "?confirmado=1",
        "?remarcado=1",
        "/cancelar",
        "/remarcar",
        `/remarcar?dia=${m.dia}`,
      ]) {
        conferir(await obter(s, `${g}${sufixo}`), `GET ${sufixo || "gestão"}`);
      }
      conferir(
        await obter(
          s,
          `${g}/remarcar/confirmar?profissional=${m.profissional}&dia=${m.dia}&inicio=${encodeURIComponent(sp(m.dia, "09:00").toISOString())}`,
        ),
        "GET confirmar",
      );
      for (const h of ["09:00", "10:00", "11:00", "14:00", "03:00"]) {
        conferir(
          await postarForm(s, `${g}/remarcar/confirmar`, {
            profissional: m.profissional,
            dia: m.dia,
            inicio: sp(m.dia, h).toISOString(),
            pedido: tokenNovo(),
          }),
          `POST remarcar ${h}`,
        );
      }
    }
    // Cancelar o ativo (303), remarcar de verdade, e ver as páginas depois.
    conferir(
      await postarForm(s, `${urlGestao(m.codigo, ativo.token)}/cancelar`, {}),
      "POST cancelar",
    );
    conferir(
      await postarForm(s, `${urlGestao(m.codigo, ativo.token)}/cancelar`, {}),
      "POST cancelar 2",
    );
    conferir(await obter(s, urlGestao(m.codigo, ativo.token)), "gestão cancelada");
    const meu = await marcarPelaTela(s, m, m.dia, sp(m.dia, "16:30"), {
      whatsapp: "(11) 93333-2222",
    });
    conferir(meu.resposta, "POST marcar ok");
    conferir(await obter(s, `${urlGestao(m.codigo, meu.token)}?confirmado=1`), "gestão nova");

    // Página de B: só mostra o que é da própria B.
    const fB = { servico: m.servicoB, profissional: m.profissionalB, codigo: m.codigoB };
    for (const hora of ["09:00", "11:00", "15:00"]) {
      conferir(await obter(s, urlMarcar(fB, m.dia, sp(m.dia, hora))), `B GET ${hora}`, [
        M.empresaB,
        M.servicoB,
        M.profissionalB,
      ]);
      conferir(
        await postarMarcar(s, m.codigoB, camposMarcar(fB, m.dia, sp(m.dia, hora), tokenNovo())),
        `B POST ${hora}`,
        [M.empresaB, M.servicoB, M.profissionalB],
      );
    }

    // A varredura olha páginas de verdade (não só erros).
    const revisao = await obter(s, urlMarcar(m, m.dia, sp(m.dia, "13:30")));
    expect(revisao.statusCode).toBe(200);
    expect(revisao.body).toContain("Salão da Ju");
    expect(revisao.body).toContain("Confirmar agendamento");
    expect((await obter(s, urlGestao(m.codigo, meu.token))).body).toContain("Corte");

    // 429.
    const limitado = await criarServidorDeTeste({
      plataforma: plat,
      limiteLink: criarLimiteIp({ maximo: 1 }),
      limiteMarcacaoLink: SEM_LIMITE(),
    });
    try {
      expect((await obter(limitado, urlMarcar(m, m.dia, sp(m.dia, "09:00")))).statusCode).toBe(200);
      const r = await obter(limitado, urlMarcar(m, m.dia, sp(m.dia, "09:00")));
      expect(r.statusCode).toBe(429);
      conferir(r, "429 visitas");
      semMarcadores(limitado.logs.texto(), "log do 429");
    } finally {
      await limitado.fechar();
    }
    const poucos = await criarServidorDeTeste({
      plataforma: plat,
      limiteLink: SEM_LIMITE(),
      limiteMarcacaoLink: criarLimiteIp({ maximo: 1 }),
    });
    try {
      await postarMarcar(poucos, m.codigo, camposMarcar(m, m.dia, sp(m.dia, "09:00"), tokenNovo()));
      const r = await postarMarcar(
        poucos,
        m.codigo,
        camposMarcar(m, m.dia, sp(m.dia, "09:00"), tokenNovo()),
      );
      expect(r.statusCode).toBe(429);
      conferir(r, "429 marcações");
      semMarcadores(poucos.logs.texto(), "log do 429 de marcações");
    } finally {
      await poucos.fechar();
    }

    // 500: a plataforma falha com mensagem cheia de marcadores, telefone e nome.
    const quebrada = new Proxy(plat, {
      get(alvo, nome, receptor) {
        if (nome === "marcacaoDoLink") {
          return async () => {
            const erro = new ErroPlataforma(
              `falhou: ${MARCADORES.join(" ")} Key (cliente_nome)=(${M.cliente}) ${FONE_OUTRO}`,
            ) as ErroPlataforma & { code: string; detail: string };
            erro.code = "XX000";
            erro.detail = MARCADORES.join(" ");
            throw erro;
          };
        }
        return Reflect.get(alvo, nome, receptor) as unknown;
      },
    });
    const comErro = await criarServidorDeTeste({
      plataforma: quebrada,
      limiteLink: SEM_LIMITE(),
      limiteMarcacaoLink: SEM_LIMITE(),
    });
    try {
      for (const r of [
        await obter(comErro, urlMarcar(m, m.dia, sp(m.dia, "09:00"))),
        await postarMarcar(
          comErro,
          m.codigo,
          camposMarcar(m, m.dia, sp(m.dia, "09:00"), tokenNovo()),
        ),
        await obter(comErro, urlGestao(m.codigo, tokenNovo())),
      ]) {
        expect(r.statusCode).toBe(500);
        expect(r.body).toContain("Algo deu errado");
        conferir(r, "500");
      }
      const log = comErro.logs.texto();
      expect(log).toContain("erro na marcação pelo link");
      expect(log).toContain("XX000");
      semMarcadores(log, "log do 500");
      expect(log).not.toContain(m.codigo);
    } finally {
      await comErro.fechar();
    }

    expect(respostas).toBeGreaterThan(100);
    semMarcadores(s.logs.texto(), "log");
    expect(s.logs.texto()).not.toContain(m.codigo);
    expect(s.logs.texto()).not.toContain(m.codigoB);
  }, 240_000);
});

describe("MR2. as recusas de marcar são idênticas, byte a byte", () => {
  it("ocupado, compromisso, fora do horário, pausa, passado, longe demais, telefone no limite e isca: o mesmo corpo", async () => {
    const m = await semearMundo();
    // Telefone que já tem 2 futuros pelo link.
    const base = { empresa: m.empresa, servico: m.servico, profissional: m.profissional };
    const FONE_CHEIO = "11966665555";
    for (const h of ["17:00", "17:30"]) {
      await semearAgendamentoDoLink(a, base, {
        inicio: sp(m.dia, h),
        fim: sp(m.dia, h === "17:00" ? "17:30" : "18:00"),
        telefone: FONE_CHEIO,
        nome: "Fulano do Limite",
      });
    }
    const livre = sp(m.dia, "09:00");
    const motivos: ReadonlyArray<readonly [string, Parameters<typeof camposMarcar>[2], object]> = [
      ["ocupado por agendamento do painel", sp(m.dia, "10:00"), {}],
      ["ocupado por outro cliente do link", sp(m.dia, "11:00"), {}],
      ["compromisso pessoal", sp(m.dia, "14:00"), {}],
      ["dentro do compromisso", sp(m.dia, "14:30"), {}],
      ["fora do funcionamento", sp(m.dia, "03:00"), {}],
      ["pausa", sp(m.dia, "12:00"), {}],
      ["fora da grade de 15 minutos", sp(m.dia, "09:07"), {}],
      ["passado", sp(dia(-1), "10:00"), {}],
      ["além dos 60 dias", sp(dia(70), "10:00"), {}],
      ["telefone com 2 futuros", livre, { whatsapp: "(11) 96666-5555" }],
      ["isca preenchida", livre, { site: "http://robo.example" }],
      ["pedido fora do formato", livre, { pedido: "curto" }],
      ["instante fora do formato", livre, { inicio: "amanhã" }],
    ];
    const respostas: { motivo: string; r: LightMyRequestResponse }[] = [];
    for (const [motivo, inicio, extra] of motivos) {
      const campos = camposMarcar(m, m.dia, inicio, tokenNovo(), extra);
      respostas.push({ motivo, r: await postarMarcar(s, m.codigo, campos) });
    }
    const referencia = tudoDaResposta(respostas[0]?.r as LightMyRequestResponse);
    expect(respostas[0]?.r.statusCode).toBe(409);
    expect(respostas[0]?.r.body).toContain("Não foi possível confirmar este horário.");
    for (const { motivo, r } of respostas) {
      expect(tudoDaResposta(r), motivo).toBe(referencia);
    }
    // Nada foi gravado além do que já existia.
    const ags = await agendamentosDe(a, m.empresa);
    expect(ags).toHaveLength(4);
  });

  it("remarcar para horário ocupado, compromisso, fora do horário, pausa ou passado: o mesmo corpo", async () => {
    const m = await semearMundo();
    const meu = await marcarPelaTela(s, m, m.dia, sp(m.dia, "09:00"));
    const g = urlGestao(m.codigo, meu.token);
    const respostas: LightMyRequestResponse[] = [];
    for (const inicio of [
      sp(m.dia, "10:00"),
      sp(m.dia, "11:00"),
      sp(m.dia, "14:00"),
      sp(m.dia, "03:00"),
      sp(m.dia, "12:00"),
      sp(m.dia, "09:07"),
      sp(dia(-1), "10:00"),
      sp(dia(70), "10:00"),
    ]) {
      respostas.push(
        await postarForm(s, `${g}/remarcar/confirmar`, {
          profissional: m.profissional,
          dia: m.dia,
          inicio: inicio.toISOString(),
          pedido: tokenNovo(),
        }),
      );
    }
    const referencia = tudoDaResposta(respostas[0] as LightMyRequestResponse);
    expect(respostas[0]?.statusCode).toBe(409);
    expect(respostas[0]?.body).toContain("Não foi possível confirmar este horário.");
    for (const [i, r] of respostas.entries()) {
      expect(tudoDaResposta(r), `motivo ${i}`).toBe(referencia);
    }
  });
});

describe("MR3. a revisão (GET) é idêntica para qualquer motivo", () => {
  it("ocupado, compromisso, fora do horário, pausa, passado e longe demais dão a mesma página 200", async () => {
    const m = await semearMundo();
    const corpos: string[] = [];
    for (const inicio of [
      sp(m.dia, "10:00"),
      sp(m.dia, "11:00"),
      sp(m.dia, "14:00"),
      sp(m.dia, "14:30"),
      sp(m.dia, "03:00"),
      sp(m.dia, "12:00"),
      sp(m.dia, "09:07"),
      sp(dia(-1), "10:00"),
      sp(dia(70), "10:00"),
    ]) {
      const r = await obter(s, urlMarcar(m, m.dia, inicio));
      expect(r.statusCode).toBe(200);
      expect(r.body).toContain("Esse horário não está disponível. Escolha outro.");
      corpos.push(tudoDaResposta(r));
    }
    for (const c of corpos) {
      expect(c).toBe(corpos[0]);
    }
    // E a revisão de um horário livre é outra coisa (tem formulário).
    const livre = await obter(s, urlMarcar(m, m.dia, sp(m.dia, "09:00")));
    expect(livre.body).toContain('name="whatsapp"');
  });
});

describe("MR4. telefone novo e telefone já cadastrado", () => {
  it("a resposta é a mesma, a página de gestão é a mesma e o cadastro antigo não muda", async () => {
    const m = await semearMundo();
    const existente = "11955552222";
    await acharOuCriarCliente(m.empresa, a.ator, {
      nome: "Nome Antigo do Cadastro",
      telefone: existente,
    });
    const antes = await clientesDe(a, m.empresa);

    const novo = await marcarPelaTela(s, m, m.dia, sp(m.dia, "09:00"), {
      nome: "Maria Nova",
      whatsapp: "(11) 95555-1111",
    });
    const velho = await marcarPelaTela(s, m, m.dia, sp(m.dia, "09:30"), {
      nome: "Maria Outra",
      whatsapp: "(11) 95555-2222",
    });
    const sem = (r: LightMyRequestResponse, token: string) =>
      tudoDaResposta(r).replaceAll(token, "[TOKEN]");
    expect(novo.resposta.statusCode).toBe(303);
    expect(velho.resposta.statusCode).toBe(303);
    expect(sem(novo.resposta, novo.token)).toBe(sem(velho.resposta, velho.token));

    // Mesma página de gestão, exceto pelo horário (mesmo serviço, mesmo profissional).
    const paginaNova = await obter(s, urlGestao(m.codigo, novo.token));
    const paginaVelha = await obter(s, urlGestao(m.codigo, velho.token));
    const normal = (r: LightMyRequestResponse, token: string, hora: string) =>
      tudoDaResposta(r)
        .replaceAll(token, "[TOKEN]")
        .replaceAll(hora, "[HORA]")
        .replace(/até \d\d\/\d\d\/\d{4} às \d\d:\d\d/, "até [LIMITE]");
    expect(normal(paginaNova, novo.token, "09:00")).toBe(normal(paginaVelha, velho.token, "09:30"));
    for (const nome of ["Nome Antigo", "Maria Nova", "Maria Outra"]) {
      expect(paginaVelha.body).not.toContain(nome);
      expect(paginaNova.body).not.toContain(nome);
    }

    // O cadastro antigo não mudou; o novo foi criado.
    const depois = await clientesDe(a, m.empresa);
    expect(depois).toHaveLength(antes.length + 1);
    const antigo = antes.find((c) => c.telefone_indice !== undefined);
    expect(depois.find((c) => c.id === antigo?.id)).toEqual(antigo);
  });
});

describe("MR5. o log não leva nome, telefone nem código", () => {
  it("fluxo completo: marcar, ver, cancelar, remarcar e erros; a URL do log é mascarada", async () => {
    const m = await semearMundo();
    s.logs.linhas.length = 0;
    const nome = "Zuleica Lobo Marcadora";
    const formas = [
      "11944443333",
      "(11) 94444-3333",
      "+5511944443333",
      "5511944443333",
      "944443333",
      "94444-3333",
      "4444-3333",
    ];
    const tokens: string[] = [];
    const meu = await marcarPelaTela(s, m, m.dia, sp(m.dia, "09:00"), {
      nome,
      whatsapp: "(11) 94444-3333",
    });
    tokens.push(meu.token);
    const g = urlGestao(m.codigo, meu.token);
    await obter(s, `${g}?confirmado=1`);
    await obter(s, `${g}/remarcar?dia=${m.dia}`);
    const pedido = tokenNovo();
    tokens.push(pedido);
    await postarForm(s, `${g}/remarcar/confirmar`, {
      profissional: m.profissional,
      dia: m.dia,
      inicio: sp(m.dia, "09:30").toISOString(),
      pedido,
    });
    await postarForm(s, `${urlGestao(m.codigo, pedido)}/cancelar`, {});
    // Erros: 400 com o dado digitado, 404, 409.
    await postarMarcar(
      s,
      m.codigo,
      camposMarcar(m, m.dia, sp(m.dia, "09:00"), tokenNovo(), { nome, whatsapp: "abc" }),
    );
    await obter(s, urlGestao(m.codigo, tokenNovo()));
    await postarMarcar(
      s,
      m.codigo,
      camposMarcar(m, m.dia, sp(m.dia, "10:00"), tokenNovo(), { nome }),
    );

    const log = s.logs.texto();
    expect(log.length).toBeGreaterThan(500);
    for (const dado of [nome, "Zuleica", "Lobo", ...formas, m.codigo, ...tokens]) {
      expect(log, dado).not.toContain(dado);
    }
    // Todo caminho de /agendar/ sai mascarado.
    expect(log).toContain('"url":"/agendar/[codigo]"');
    expect(log).not.toMatch(/\/agendar\/[A-Za-z0-9_-]{22}/);
    expect(log).not.toMatch(/\/horario\//);
    // A 'Location' (303) e os cabeçalhos não vão ao log.
    expect(log).not.toMatch(/location/i);
    semMarcadores(log, "log");
  }, 120_000);

  it("o código mascarado também com a barra codificada ou o prefixo escrito de outro jeito", async () => {
    const m = await semearMundo();
    const { token } = await marcarPelaTela(s, m, m.dia, sp(m.dia, "09:00"));
    s.logs.linhas.length = 0;
    await obter(s, `/%61gendar/${m.codigo}/horario/${token}`);
    await obter(s, `/agendar%2F${m.codigo}%2Fhorario%2F${token}`);
    const log = s.logs.texto();
    expect(log).not.toContain(m.codigo);
    expect(log).not.toContain(token);
  });
});
