import type { LightMyRequestResponse } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Plataforma } from "../src/db/plataforma.ts";
import { DIAS_LINK_PUBLICO } from "../src/dominio/agenda.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { criarLimiteIp } from "../src/web/limite-ip.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  diaDeHoje,
  fecharAmbiente,
  inserirAgendamento,
  inserirBloqueio,
  limparTudo,
  semearEmpresa,
  semearProfissional,
  semearServico,
  sp,
} from "./ajudantes/agenda.ts";
import { gradeEsperada, plataformaDe, semearLink, sessaoDe } from "./ajudantes/link.ts";
import { criarServidorDeTeste, obter, type ServidorDeTeste } from "./ajudantes/web.ts";

/**
 * Link público de horários, pela rota real (`GET /agendar/:codigo`): fluxo, 404 idênticos, ids de
 * outra empresa, parâmetros que não valem, cabeçalhos, só GET e código fora do log (W1 a W8).
 */

let a: Ambiente;
let plat: Plataforma;
let s: ServidorDeTeste;

beforeAll(async () => {
  a = await abrirAmbiente();
  plat = plataformaDe(a);
  // Limite folgado: este arquivo faz centenas de pedidos do mesmo IP (o limite tem teste próprio).
  s = await criarServidorDeTeste({
    plataforma: plat,
    limiteLink: criarLimiteIp({ maximo: 1_000_000 }),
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

/** Resposta sem o cabeçalho `date`, para comparar byte a byte. */
function comparavel(r: LightMyRequestResponse) {
  const { date: _data, ...cabecalhos } = r.headers;
  return { status: r.statusCode, cabecalhos, corpo: r.body };
}

interface Cenario {
  empresa: EmpresaId;
  codigo: string;
  corte: string;
  barba: string;
  ju: string;
  bia: string;
}

/** Salão com Corte (30 min, R$ 50,00) feito por Ju e Bia, Barba (45 min, R$ 30,00) só pela Ju. */
async function cenario(mostrarPrecos = false): Promise<Cenario> {
  const empresa = await semearEmpresa(a, { nome: "Salão da Ju" });
  const corte = await semearServico(a, empresa, {
    nome: "Corte",
    duracaoMin: 30,
    precoCentavos: 5000,
  });
  const barba = await semearServico(a, empresa, {
    nome: "Barba",
    duracaoMin: 45,
    precoCentavos: 3000,
  });
  const ju = await semearProfissional(a, empresa, { nome: "Ju", servicos: [corte, barba] });
  const bia = await semearProfissional(a, empresa, { nome: "Bia", servicos: [corte] });
  const codigo = await semearLink(a.dono, empresa, { mostrarPrecos });
  return { empresa, codigo, corte, barba, ju, bia };
}

const url = (c: Cenario, consulta = ""): string =>
  `/agendar/${c.codigo}${consulta === "" ? "" : `?${consulta}`}`;

/** Horários da página: rótulo -> livre. */
function lerGrade(corpo: string): Map<string, boolean> {
  const mapa = new Map<string, boolean>();
  const re =
    /<li class="pn-pub-h (livre|indisponivel)"><span class="pn-hora">(\d{2}:\d{2})<\/span><span class="pn-pub-estado">(livre|indisponível)<\/span><\/li>/g;
  for (const m of corpo.matchAll(re)) {
    expect(m[3] === "livre", "a palavra confere com a classe").toBe(m[1] === "livre");
    mapa.set(m[2] as string, m[1] === "livre");
  }
  return mapa;
}

/** Dias dos links da página ("&amp;dia=AAAA-MM-DD" nos href). */
function diasDosLinks(corpo: string): string[] {
  return [...corpo.matchAll(/href="[^"]*[?&;]dia=(\d{4}-\d{2}-\d{2})"/g)].map(
    (m) => m[1] as string,
  );
}

describe("W1. fluxo completo, sem login", () => {
  it("serviço, profissional, dia e a grade com livre e indisponível", async () => {
    const c = await cenario();
    const dia = diaDeHoje(3);
    await inserirAgendamento(a, {
      empresa: c.empresa,
      profissional: c.ju,
      servico: c.corte,
      inicio: sp(dia, "10:00"),
      fim: sp(dia, "10:30"),
    });
    await inserirBloqueio(a, {
      empresa: c.empresa,
      profissional: c.ju,
      inicio: sp(dia, "14:00"),
      fim: sp(dia, "15:00"),
    });

    const inicio = await obter(s, url(c));
    expect(inicio.statusCode).toBe(200);
    expect(inicio.headers["content-type"]).toContain("text/html");
    expect(inicio.body).toContain("<title>Salão da Ju</title>");
    expect(inicio.body).toContain("Salão da Ju");
    expect(inicio.body).toContain("Para marcar, fale com o estabelecimento.");
    expect(inicio.body).toContain("Corte");
    expect(inicio.body).toContain("Barba");
    expect(inicio.body).toContain("Escolha o serviço");
    expect(inicio.body).not.toContain("Escolha o dia");
    expect(inicio.body).not.toContain("R$");

    // Corte tem dois profissionais: a página pede a escolha.
    const pedeProfissional = await obter(s, url(c, `servico=${c.corte}`));
    expect(pedeProfissional.body).toContain("Escolha o profissional");
    expect(pedeProfissional.body).toContain("Ju");
    expect(pedeProfissional.body).toContain("Bia");
    expect(pedeProfissional.body).not.toContain("Escolha o dia");

    // Barba tem só a Ju: ela vale sozinha e a página já pede o dia.
    const unica = await obter(s, url(c, `servico=${c.barba}`));
    expect(unica.body).toContain("Escolha o dia");
    expect(unica.body).not.toContain("Escolha o profissional");

    const semana = await obter(s, url(c, `servico=${c.corte}&profissional=${c.ju}`));
    expect(semana.body).toContain("Escolha o dia");
    expect(diasDosLinks(semana.body)).toEqual(Array.from({ length: 7 }, (_, i) => diaDeHoje(i)));
    expect(semana.body).toContain("(hoje)");
    expect(lerGrade(semana.body).size).toBe(0);

    const grade = await obter(s, url(c, `servico=${c.corte}&profissional=${c.ju}&dia=${dia}`));
    expect(grade.statusCode).toBe(200);
    const lida = lerGrade(grade.body);
    expect([...lida]).toEqual([
      ...gradeEsperada(30, [
        ["10:00", "10:30"],
        ["14:00", "15:00"],
      ]),
    ]);
    expect(lida.get("10:00")).toBe(false);
    expect(lida.get("10:30")).toBe(true);
    expect(lida.get("14:00")).toBe(false);
    expect(grade.body).toContain("indisponível");
    expect(grade.body).toContain(">livre<");
    // A outra profissional continua livre às 10:00.
    const bia = await obter(s, url(c, `servico=${c.corte}&profissional=${c.bia}&dia=${dia}`));
    expect(lerGrade(bia.body).get("10:00")).toBe(true);
  });

  it("60 dias, uma semana por vez: 9 semanas, de hoje a hoje + 59", async () => {
    const c = await cenario();
    expect(DIAS_LINK_PUBLICO).toBe(60);
    const escolha = `servico=${c.corte}&profissional=${c.ju}`;
    const todos: string[] = [];
    for (let n = 0; n < 9; n++) {
      const r = await obter(s, url(c, n === 0 ? escolha : `${escolha}&semana=${n}`));
      const dias = diasDosLinks(r.body);
      expect(dias.length, `semana ${n}`).toBe(n === 8 ? 4 : 7);
      todos.push(...dias);
      const anterior = /<a [^>]*>Semana anterior<\/a>/.test(r.body);
      const proxima = /<a [^>]*>Próxima semana<\/a>/.test(r.body);
      expect(anterior, `anterior na semana ${n}`).toBe(n > 0);
      expect(proxima, `próxima na semana ${n}`).toBe(n < 8);
      if (n < 8) {
        expect(r.body).toContain(`semana=${n + 1}`);
      }
    }
    expect(todos).toEqual(Array.from({ length: 60 }, (_, i) => diaDeHoje(i)));

    // O último dia vale; o dia 61 e a semana 9 não valem (a página volta à primeira semana).
    const ultimo = await obter(s, url(c, `${escolha}&dia=${diaDeHoje(59)}`));
    expect(ultimo.body).toContain("Horários de");
    expect(diasDosLinks(ultimo.body)[0]).toBe(diaDeHoje(56));
    const alemDoUltimo = await obter(s, url(c, `${escolha}&dia=${diaDeHoje(60)}`));
    expect(alemDoUltimo.body).not.toContain("Horários de");
    expect(comparavel(alemDoUltimo)).toEqual(comparavel(await obter(s, url(c, escolha))));
    expect(comparavel(await obter(s, url(c, `${escolha}&semana=9`)))).toEqual(
      comparavel(await obter(s, url(c, escolha))),
    );
    expect(comparavel(await obter(s, url(c, `${escolha}&semana=-1`)))).toEqual(
      comparavel(await obter(s, url(c, escolha))),
    );
  });

  it("dia fechado e dia sem horário: aviso escrito, sem lista", async () => {
    const empresa = await semearEmpresa(a, {
      nome: "Só de segunda",
      semana: { 1: [["09:00", "12:00"]] },
    });
    const corte = await semearServico(a, empresa);
    const ju = await semearProfissional(a, empresa, { servicos: [corte] });
    const codigo = await semearLink(a.dono, empresa);
    const fechado = Array.from({ length: 7 }, (_, i) => diaDeHoje(i + 1)).find(
      (d) => new Date(`${d}T12:00:00Z`).getUTCDay() !== 1,
    ) as string;
    const r = await obter(
      s,
      `/agendar/${codigo}?servico=${corte}&profissional=${ju}&dia=${fechado}`,
    );
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("Não há horários neste dia.");
    expect(lerGrade(r.body).size).toBe(0);
  });

  it("empresa sem serviço com profissional: avisa, sem erro", async () => {
    const empresa = await semearEmpresa(a, { nome: "Vazia" });
    await semearServico(a, empresa, { nome: "Sem ninguém" });
    const codigo = await semearLink(a.dono, empresa);
    const r = await obter(s, `/agendar/${codigo}`);
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("ainda não tem horários");
    expect(r.body).not.toContain("Sem ninguém");
  });

  it("a página não marca nada: não há formulário, botão de envio nem campo de entrada", async () => {
    const c = await cenario();
    const dia = diaDeHoje(3);
    for (const q of [
      "",
      `servico=${c.corte}`,
      `servico=${c.corte}&profissional=${c.ju}&dia=${dia}`,
    ]) {
      const r = await obter(s, url(c, q));
      expect(r.body, q).not.toMatch(/<form|<button|<input|<select|<textarea|method="post"/i);
    }
  });
});

describe("W2. 404 idêntico ao 404 global", () => {
  it("inexistente, desligado, empresa inativa, código antigo e formato inválido", async () => {
    const empresa = await semearEmpresa(a, { nome: "Empresa A" });
    const dono = await sessaoDe(a, plat, "dono@a.test", "dono", empresa);
    const antigo = (await plat.gerarLink(dono.hash)).codigo;
    const atual = (await plat.gerarLink(dono.hash)).codigo;
    const ativa = await semearEmpresa(a, { nome: "Empresa B" });
    const desligado = await semearLink(a.dono, ativa, { ativo: false });
    const inativa = await semearEmpresa(a, { nome: "Empresa C" });
    const codigoInativa = await semearLink(a.dono, inativa);
    await comoDonoAtor(a.dono, inativa, a.ator, (c) =>
      c.query("UPDATE public.empresas SET ativo = false WHERE id = $1", [inativa]),
    );

    // O link atual funciona; o resto não.
    expect((await obter(s, `/agendar/${atual}`)).statusCode).toBe(200);

    const global = comparavel(await obter(s, "/pagina-que-nao-existe"));
    expect(global.status).toBe(404);
    const alvos = [
      antigo,
      desligado,
      codigoInativa,
      "AAAAAAAAAAAAAAAAAAAAAA",
      "curto",
      "x".repeat(23),
      `${"x".repeat(21)}!`,
      `${atual}x`,
      atual.slice(1),
      "%20",
      "..%2f..%2fpainel",
      `${atual}%0a`,
    ];
    for (const alvo of alvos) {
      const r = comparavel(await obter(s, `/agendar/${alvo}`));
      expect(r, alvo).toEqual(global);
    }
    // Com parâmetros, o código que não vale continua igual.
    expect(comparavel(await obter(s, `/agendar/${antigo}?servico=x&dia=2027-01-01`))).toEqual(
      global,
    );
    // Sem código e com caminho a mais: também o 404 global (a rota não casa).
    expect(comparavel(await obter(s, "/agendar/"))).toEqual(global);
    expect(comparavel(await obter(s, `/agendar/${atual}/x`))).toEqual(global);
  });
});

describe("W3. ids de outra empresa ou inválidos são ignorados", () => {
  it("serviço, profissional e dia que não são da empresa não mudam a página", async () => {
    const c = await cenario();
    const outra = await semearEmpresa(a, { nome: "Oficina do Beto" });
    const servicoB = await semearServico(a, outra, { nome: "Alinhamento" });
    const profissionalB = await semearProfissional(a, outra, {
      nome: "Beto",
      servicos: [servicoB],
    });
    await semearLink(a.dono, outra);

    const base = comparavel(await obter(s, url(c)));
    for (const q of [
      `servico=${servicoB}`,
      `servico=${servicoB}&profissional=${profissionalB}`,
      `profissional=${c.ju}`,
      `profissional=${profissionalB}&dia=${diaDeHoje(2)}`,
      "servico=nao-e-uuid",
      "servico=",
      `servico=${c.corte}&servico=${c.barba}`,
    ]) {
      // Inclui o serviço repetido (`servico=a&servico=b`): vira texto vazio e volta ao início.
      expect(comparavel(await obter(s, url(c, q))), q).toEqual(base);
    }

    // Profissional de outra empresa (ou que não faz o serviço) não vale: lista os profissionais.
    const lista = comparavel(await obter(s, url(c, `servico=${c.corte}`)));
    expect(
      comparavel(await obter(s, url(c, `servico=${c.corte}&profissional=${profissionalB}`))),
    ).toEqual(lista);
    expect(
      comparavel(await obter(s, url(c, `servico=${c.corte}&profissional=nao-e-uuid`))),
    ).toEqual(lista);
    // Dia fora dos 60 dias, ou que não é dia: ignorado.
    const semDia = comparavel(await obter(s, url(c, `servico=${c.corte}&profissional=${c.ju}`)));
    for (const dia of ["2020-01-01", "2999-12-31", "2027-02-30", "ontem", "", "2027-1-1"]) {
      expect(
        comparavel(await obter(s, url(c, `servico=${c.corte}&profissional=${c.ju}&dia=${dia}`))),
        dia,
      ).toEqual(semDia);
    }
    // Nada da outra empresa aparece.
    const pagina = (await obter(s, url(c, `servico=${servicoB}`))).body;
    expect(pagina).not.toContain("Alinhamento");
    expect(pagina).not.toContain("Beto");
    expect(pagina).not.toContain("Oficina do Beto");
  });

  it("serviço e profissional inativos não valem, nem pelo id", async () => {
    const c = await cenario();
    const inativo = await semearServico(a, c.empresa, { nome: "Serviço velho", ativo: false });
    const velho = await semearProfissional(a, c.empresa, {
      nome: "Profissional velho",
      ativo: false,
      servicos: [c.corte, inativo],
    });
    const base = comparavel(await obter(s, url(c)));
    expect((await obter(s, url(c))).body).not.toContain("Serviço velho");
    expect(comparavel(await obter(s, url(c, `servico=${inativo}`)))).toEqual(base);
    const lista = await obter(s, url(c, `servico=${c.corte}`));
    expect(lista.body).not.toContain("Profissional velho");
    expect(comparavel(await obter(s, url(c, `servico=${c.corte}&profissional=${velho}`)))).toEqual(
      comparavel(lista),
    );
  });
});

describe("W4. ignorar, agora, passo e duracao da URL não têm efeito", () => {
  it("a página é idêntica, byte a byte, com e sem esses parâmetros", async () => {
    const c = await cenario();
    const dia = diaDeHoje(2);
    const id = await inserirAgendamento(a, {
      empresa: c.empresa,
      profissional: c.ju,
      servico: c.corte,
      inicio: sp(dia, "10:00"),
      fim: sp(dia, "10:30"),
    });
    const escolha = `servico=${c.corte}&profissional=${c.ju}&dia=${dia}`;
    const base = comparavel(await obter(s, url(c, escolha)));
    expect(lerGrade(base.corpo).get("10:00")).toBe(false);
    for (const extra of [
      `ignorar=${id}`,
      "agora=2020-01-01T00:00:00Z",
      `agora=${dia}T09:00:00-03:00`,
      "passo=1",
      "passo=5",
      "duracao=5",
      "duracao=720",
      `ignorarAgendamentoId=${id}`,
      "mostrar_precos=1",
      "precos=1",
      "empresa=00000000-0000-0000-0000-000000000000",
    ]) {
      const r = comparavel(await obter(s, url(c, `${escolha}&${extra}`)));
      expect(r, extra).toEqual(base);
    }
  });
});

describe("W5. cookie de sessão não tem efeito", () => {
  it("com a sessão do dono de outra empresa, a resposta é a mesma e nada é gravado", async () => {
    const c = await cenario();
    const outra = await semearEmpresa(a, { nome: "Oficina do Beto" });
    const donoB = await sessaoDe(a, plat, "dono@b.test", "dono", outra);
    const donoA = await sessaoDe(a, plat, "dono@a.test", "dono", c.empresa);
    const consulta = url(c, `servico=${c.corte}`);
    const sem = await obter(s, consulta);
    for (const sessao of [donoA, donoB]) {
      const com = await s.app.inject({
        method: "GET",
        url: consulta,
        headers: { cookie: `${s.config.cookieSessao.nome}=${sessao.token}` },
      });
      expect(comparavel(com)).toEqual(comparavel(sem));
      expect(com.headers["set-cookie"]).toBeUndefined();
    }
    // Cookie de lixo ou de pré-sessão também não muda nada.
    const lixo = await s.app.inject({
      method: "GET",
      url: consulta,
      headers: { cookie: `${s.config.cookieSessao.nome}=lixo; ${s.config.cookiePre.nome}=lixo` },
    });
    expect(comparavel(lixo)).toEqual(comparavel(sem));
  });
});

describe("W6. cabeçalhos e conteúdo", () => {
  it("noindex, sem cache, sem cookie, CSP fechada e nenhum recurso externo", async () => {
    const c = await cenario(true);
    const dia = diaDeHoje(2);
    const respostas = [
      await obter(s, url(c)),
      await obter(s, url(c, `servico=${c.corte}`)),
      await obter(s, url(c, `servico=${c.corte}&profissional=${c.ju}&dia=${dia}`)),
      await obter(s, "/agendar/AAAAAAAAAAAAAAAAAAAAAA"),
      await obter(s, "/agendar/curto"),
    ];
    for (const r of respostas) {
      expect(r.headers["x-robots-tag"], r.body.slice(0, 40)).toContain("noindex");
      expect(r.headers["cache-control"]).toBe("no-store");
      expect(r.headers["set-cookie"]).toBeUndefined();
      expect(r.headers["content-security-policy"]).toContain("default-src 'none'");
      expect(r.headers["content-security-policy"]).toContain("script-src 'none'");
      expect(r.headers["referrer-policy"]).toBe("no-referrer");
      expect(r.headers["x-content-type-options"]).toBe("nosniff");
      expect(r.cookies).toEqual([]);
    }
    for (const r of respostas.slice(0, 3)) {
      expect(r.statusCode).toBe(200);
      expect(r.body).toContain('<meta name="robots" content="noindex, nofollow">');
      expect(r.body).not.toMatch(/https?:\/\//i);
      expect(r.body).not.toMatch(/<script|<iframe|<object|<embed|style="|\son[a-z]+="/i);
      // Todo href e src é do mesmo endereço (começa com "/").
      for (const m of r.body.matchAll(/(?:href|src)="([^"]*)"/g)) {
        expect(m[1]?.startsWith("/"), `recurso fora do sistema: ${m[1]}`).toBe(true);
      }
      // Marca discreta só no rodapé; título é o nome do negócio.
      expect(r.body).toContain("<title>Salão da Ju</title>");
      expect(r.body.indexOf("Axiordos")).toBeGreaterThan(r.body.indexOf("</main>"));
      expect(r.body).not.toContain("axiordos-horizontal");
      expect(r.body).not.toContain('class="ax-cab');
      expect(r.body).not.toMatch(/painel\.axiordos/i);
    }
    // O 404 e o 429 do link também levam noindex (X-Robots-Tag em todas as respostas).
    expect((await obter(s, "/qualquer")).headers["x-robots-tag"]).toContain("noindex");
  });

  it("preço só com 'mostrar preços' ligado no banco, nunca pela URL", async () => {
    const sem = await cenario(false);
    const dia = diaDeHoje(2);
    for (const q of [
      "",
      `servico=${sem.corte}`,
      `servico=${sem.corte}&profissional=${sem.ju}&dia=${dia}`,
      `servico=${sem.corte}&precos=1&mostrar_precos=true&preco=1`,
    ]) {
      const r = await obter(s, url(sem, q));
      expect(r.body, q).not.toMatch(/R\$|50,00|30,00/);
    }
    await limparTudo(a);
    const com = await cenario(true);
    const lista = await obter(s, url(com));
    expect(lista.body).toContain("R$ 50,00");
    expect(lista.body).toContain("R$ 30,00");
    const escolhido = await obter(s, url(com, `servico=${com.corte}`));
    expect(escolhido.body).toContain("R$ 50,00");
    expect(escolhido.body).not.toContain("R$ 30,00");
    // Duração aparece nos dois casos.
    expect(lista.body).toContain("30 min");
    expect(lista.body).toContain("45 min");
  });
});

describe("W7. só GET: outros métodos nunca mudam nada", () => {
  it("POST, PUT, PATCH e DELETE são recusados e o banco fica como estava", async () => {
    const c = await cenario();
    const dia = diaDeHoje(2);
    await inserirAgendamento(a, {
      empresa: c.empresa,
      profissional: c.ju,
      servico: c.corte,
      inicio: sp(dia, "10:00"),
      fim: sp(dia, "10:30"),
    });
    const retrato = async () => {
      const r = await a.dono.query(
        `SELECT (SELECT count(*) FROM plataforma.links_agendamento) AS links,
                (SELECT string_agg(codigo || ativo::text || mostrar_precos::text, ',')
                   FROM plataforma.links_agendamento) AS dados,
                (SELECT count(*) FROM plataforma.sessoes) AS sessoes,
                (SELECT count(*) FROM plataforma.eventos_acesso) AS eventos`,
      );
      const empresa = await comoDonoAtor(a.dono, c.empresa, a.ator, async (cli) => {
        const x = await cli.query(
          `SELECT (SELECT count(*) FROM public.agendamentos) AS agendamentos,
                  (SELECT count(*) FROM public.bloqueios) AS bloqueios,
                  (SELECT count(*) FROM public.auditoria) AS auditoria`,
        );
        return x.rows[0];
      });
      return JSON.stringify([r.rows[0], empresa]);
    };
    const antes = await retrato();
    const corpo = `servico=${c.corte}&profissional=${c.ju}&dia=${dia}&inicio=10:30&cliente=Fulana`;
    for (const metodo of ["POST", "PUT", "PATCH", "DELETE"] as const) {
      for (const alvo of [url(c), url(c, `servico=${c.corte}`), `/agendar/${c.codigo}/marcar`]) {
        for (const origem of [true, false]) {
          const r = await s.app.inject({
            method: metodo,
            url: alvo,
            headers: {
              "content-type": "application/x-www-form-urlencoded",
              ...(origem
                ? { origin: s.config.painelUrlBase, "sec-fetch-site": "same-origin" }
                : {}),
            },
            payload: corpo,
          });
          expect(r.statusCode, `${metodo} ${alvo}`).toBeGreaterThanOrEqual(400);
          expect(r.statusCode, `${metodo} ${alvo}`).toBeLessThan(500);
          expect(r.headers["set-cookie"]).toBeUndefined();
        }
      }
    }
    expect(await retrato()).toBe(antes);
  });
});

describe("W8. o código não vai ao log", () => {
  it("a URL aparece mascarada e o código (inclusive de links que não valem) não aparece", async () => {
    const c = await cenario();
    const desligado = await semearLink(a.dono, await semearEmpresa(a, { nome: "Outra" }), {
      ativo: false,
    });
    const dia = diaDeHoje(2);
    await obter(s, url(c));
    await obter(s, url(c, `servico=${c.corte}&profissional=${c.ju}&dia=${dia}`));
    await obter(s, `/agendar/${desligado}`);
    await obter(s, "/agendar/AAAAAAAAAAAAAAAAAAAAAA");
    await obter(s, `/agendar/${c.codigo}/x`);
    await obter(s, `/AGENDAR/${c.codigo}`);
    await s.app.inject({ method: "POST", url: `/agendar/${c.codigo}`, payload: "" });
    // Formas codificadas do caminho: o prefixo literal não as pega, a sequência de 22 caracteres sim.
    await obter(s, `/%61gendar/${c.codigo}`);
    await obter(s, `/agendar%2F${c.codigo}`);
    await obter(s, `/%41GENDAR/${desligado}`);
    const log = s.logs.texto();
    expect(log).toContain("/agendar/[codigo]");
    for (const codigo of [c.codigo, desligado, "AAAAAAAAAAAAAAAAAAAAAA"]) {
      expect(log, codigo).not.toContain(codigo);
    }
    // A query (serviço, profissional, dia) também não vai ao log.
    expect(log).not.toContain(c.corte);
    expect(log).not.toContain(c.ju);
  });
});

describe("W9. nomes com HTML são escapados", () => {
  it("empresa, serviço e profissional com tags: nenhuma tag crua nas páginas base, serviço e profissional", async () => {
    const perigoso = `<img src=x onerror=alert(1)>"'&<script>`;
    const escapado = "&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp;&lt;script&gt;";
    const empresa = await semearEmpresa(a, { nome: perigoso });
    const servico = await semearServico(a, empresa, { nome: perigoso });
    const prof = await semearProfissional(a, empresa, { nome: perigoso, servicos: [servico] });
    const codigo = await semearLink(a.dono, empresa);
    const base = `/agendar/${codigo}`;
    const paginas = [
      base,
      `${base}?servico=${servico}`,
      `${base}?servico=${servico}&profissional=${prof}`,
    ];
    for (const p of paginas) {
      const r = await obter(s, p);
      expect(r.statusCode, p).toBe(200);
      expect(r.body, p).not.toContain("<img");
      expect(r.body, p).not.toContain("onerror=alert(1)>");
      expect(r.body, p).not.toMatch(/<script(?![^>]*\bsrc=)/i);
      expect(r.body, p).toContain(`<title>${escapado}`);
      expect(r.body, p).toMatch(new RegExp(`<h1[^>]*>[^<]*${escapado.replace(/[()]/g, "\\$&")}`));
    }
  });
});
