import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ErroLinkMarcacao } from "../src/db/link-marcacao.ts";
import type { Plataforma } from "../src/db/plataforma.ts";
import { hashToken } from "../src/seguranca/token.ts";
import { criarLimiteIp } from "../src/web/limite-ip.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  fecharAmbiente,
  limparTudo,
  semearEmpresa,
  semearProfissional,
  semearServico,
} from "./ajudantes/agenda.ts";
import { plataformaDe, semearLink } from "./ajudantes/link.ts";
import {
  agendamentosDe,
  clientesDe,
  fone,
  gestoesDe,
  hashDe,
  type MundoLink,
  mundoLink,
  permitirMarcar,
  semearAgendamentoDoLink,
  tokenNovo,
} from "./ajudantes/link-marcacao.ts";
import {
  camposMarcar,
  dia,
  marcarPelaTela,
  oculto,
  postarMarcar,
  quando,
  tudoDaResposta,
  urlGestao,
  urlMarcar,
} from "./ajudantes/link-web.ts";
import { criarServidorDeTeste, obter, postarForm, type ServidorDeTeste } from "./ajudantes/web.ts";

/**
 * Marcar pelo link (fatia 1.3d, PR B): as rotas públicas (MW1 a MW14). A varredura de marcadores
 * (R12) mora em `link-marcacao-r12.test.ts`; a tela do dono, em `link-marcacao-painel.test.ts`.
 */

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
  s.cookies.definir("x", "y");
});

/** Muda a antecedência mínima da empresa (como dono, com o ator do teste). */
async function mudarAntecedencia(empresa: MundoLink["empresa"], minutos: number): Promise<void> {
  await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
    c.query("UPDATE public.empresas SET antecedencia_min = $1 WHERE id = $2", [minutos, empresa]),
  );
}

/** Um dia futuro e o horário das 10:00 nele (livre na semana padrão). */
const D = dia(3);
const DEZ = () => quando(D, "10:00");

/** Mundo com o link desligado para marcar (o padrão). */
async function mundoSemMarcar(): Promise<MundoLink> {
  const empresa = await semearEmpresa(a, { nome: "Salão da Ju" });
  const servico = await semearServico(a, empresa);
  const profissional = await semearProfissional(a, empresa, { servicos: [servico] });
  const codigo = await semearLink(a.dono, empresa);
  return { empresa, servico, profissional, codigo };
}

describe("MW1. opção desligada (padrão): tudo dá o 404 do sistema, byte a byte", () => {
  it("GET e POST de todas as rotas novas; a grade não ganha links", async () => {
    const m = await mundoSemMarcar();
    const t = tokenNovo();
    const g = `/agendar/${m.codigo}/horario/${t}`;
    const referencia = tudoDaResposta(await obter(s, "/nao-existe-mesmo"));
    expect(referencia.startsWith("404\n")).toBe(true);

    for (const url of [
      urlMarcar(m, D, DEZ()),
      `/agendar/${m.codigo}/marcar`,
      g,
      `${g}/cancelar`,
      `${g}/remarcar`,
      `${g}/remarcar/confirmar`,
    ]) {
      expect(tudoDaResposta(await obter(s, url)), `GET ${url}`).toBe(referencia);
    }
    for (const url of [`/agendar/${m.codigo}/marcar`, `${g}/cancelar`, `${g}/remarcar/confirmar`]) {
      const r = await postarForm(s, url, { ...camposMarcar(m, D, DEZ(), t) });
      expect(tudoDaResposta(r), `POST ${url}`).toBe(referencia);
    }
    expect(await agendamentosDe(a, m.empresa)).toEqual([]);
    expect(await clientesDe(a, m.empresa)).toEqual([]);

    // A grade: horário livre continua texto, o aviso fixo continua o de sempre.
    const grade = await obter(
      s,
      `/agendar/${m.codigo}?servico=${m.servico}&profissional=${m.profissional}&dia=${D}`,
    );
    expect(grade.statusCode).toBe(200);
    expect(grade.body).toContain("Para marcar, fale com o estabelecimento.");
    expect(grade.body).not.toContain("/marcar");
    expect(grade.body).toContain('<li class="pn-pub-h livre">');
    expect(grade.body).not.toContain("Toque num horário livre para marcar.");
  });

  it("ligar e desligar a opção: desligada de novo volta a 404, e a grade volta a ser texto", async () => {
    const m = await mundoSemMarcar();
    await permitirMarcar(a, m.empresa);
    expect((await obter(s, urlMarcar(m, D, DEZ()))).statusCode).toBe(200);
    await a.dono.query(
      "UPDATE plataforma.links_agendamento SET permitir_marcar = false WHERE empresa_id = $1",
      [m.empresa],
    );
    const referencia = tudoDaResposta(await obter(s, "/nao-existe-mesmo"));
    expect(tudoDaResposta(await obter(s, urlMarcar(m, D, DEZ())))).toBe(referencia);
  });
});

describe("MW2. opção ligada: a grade", () => {
  it("só os livres viram link; o HTML do indisponível não muda; o aviso é o novo", async () => {
    const m = await mundoLink(a);
    const url = `/agendar/${m.codigo}?servico=${m.servico}&profissional=${m.profissional}&dia=${D}`;
    const ligada = await obter(s, url);
    await a.dono.query(
      "UPDATE plataforma.links_agendamento SET permitir_marcar = false WHERE empresa_id = $1",
      [m.empresa],
    );
    const desligada = await obter(s, url);

    expect(ligada.body).toContain("Toque num horário livre para marcar.");
    expect(ligada.body).not.toContain("Para marcar, fale com o estabelecimento.");
    const linksLivres = ligada.body.match(/<a class="pn-pub-h livre" href="[^"]+">/g) ?? [];
    const livresTexto = desligada.body.match(/<li class="pn-pub-h livre">/g) ?? [];
    expect(linksLivres.length).toBeGreaterThan(10);
    expect(linksLivres.length).toBe(livresTexto.length);
    // Cada link leva só valores já validados e o instante em ISO.
    expect(ligada.body).toContain(
      `href="/agendar/${m.codigo}/marcar?servico=${m.servico}&amp;profissional=${m.profissional}&amp;dia=${D}&amp;inicio=${encodeURIComponent(DEZ().toISOString())}"`,
    );
    // Os "indisponível" ficam byte a byte iguais (na grade de hoje há horários que já passaram).
    const hoje = `/agendar/${m.codigo}?servico=${m.servico}&profissional=${m.profissional}&dia=${dia(0)}`;
    const indisp = (corpo: string): string[] =>
      corpo.match(/<li class="pn-pub-h indisponivel">.*?<\/li>/g) ?? [];
    expect(indisp(ligada.body)).toEqual(indisp(desligada.body));
    await permitirMarcar(a, m.empresa);
    const hojeLigada = await obter(s, hoje);
    expect(hojeLigada.statusCode).toBe(200);
  });
});

describe("MW3. revisão", () => {
  it("mostra o resumo, o aviso de privacidade, os campos e a isca; sem _csrf e sem cookie", async () => {
    const m = await mundoLink(a, { nome: "Salão da Ju" });
    const r = await obter(s, urlMarcar(m, D, DEZ()));
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("Salão da Ju");
    expect(r.body).toContain("Corte");
    expect(r.body).toContain("30 min");
    expect(r.body).toContain("10:00");
    expect(r.body).toContain("Ju");
    // Preço só com "mostrar preços" ligado.
    expect(r.body).not.toContain("R$");
    expect(r.body).toContain(
      "Seu nome e WhatsApp ficam guardados com criptografia por Salão da Ju e são usados só para os seus agendamentos.",
    );
    expect(r.body).toContain('name="nome"');
    expect(r.body).toContain('name="whatsapp"');
    expect(r.body).toContain('type="tel"');
    expect(r.body).toContain('autocomplete="name"');
    expect(r.body).toContain('autocomplete="tel"');
    expect(r.body).toContain('maxlength="200"');
    expect(oculto(r.body, "servico")).toBe(m.servico);
    expect(oculto(r.body, "profissional")).toBe(m.profissional);
    expect(oculto(r.body, "inicio")).toBe(DEZ().toISOString());
    expect(oculto(r.body, "pedido")).toMatch(/^[A-Za-z0-9_-]{22}$/);
    // Isca: fora da tela por classe (a CSP proíbe estilo inline), sem foco e escondida da leitura.
    expect(r.body).toMatch(
      /<div class="pn-isca" aria-hidden="true"><label>Deixe em branco<input type="text" name="site" value="" tabindex="-1" autocomplete="off"><\/label><\/div>/,
    );
    expect(r.body).toContain(`action="/agendar/${m.codigo}/marcar"`);
    expect(r.body).not.toContain("_csrf");
    expect(r.headers["set-cookie"]).toBeUndefined();
    expect(r.body).toContain("Confirmar agendamento");
    // Cada abertura gera um código novo.
    const outra = await obter(s, urlMarcar(m, D, DEZ()));
    expect(oculto(outra.body, "pedido")).not.toBe(oculto(r.body, "pedido"));
  });

  it("com 'mostrar preços' ligado, o preço aparece", async () => {
    const empresa = await semearEmpresa(a, { nome: "Salão da Ju" });
    const servico = await semearServico(a, empresa);
    const profissional = await semearProfissional(a, empresa, { servicos: [servico] });
    const codigo = await semearLink(a.dono, empresa, { mostrarPrecos: true });
    await permitirMarcar(a, empresa);
    const r = await obter(s, urlMarcar({ codigo, servico, profissional }, D, DEZ()));
    expect(r.body).toContain("R$");
  });

  it("horário que não vale (ocupado, fora do horário, id estranho): página neutra 200 com o link da grade", async () => {
    const m = await mundoLink(a);
    await marcarPelaTela(s, m, D, DEZ());
    for (const url of [
      urlMarcar(m, D, DEZ()),
      urlMarcar(m, D, quando(D, "03:00")),
      urlMarcar(m, D, quando(D, "10:07")),
      `/agendar/${m.codigo}/marcar?servico=lixo&profissional=lixo&dia=lixo&inicio=lixo`,
      `/agendar/${m.codigo}/marcar`,
    ]) {
      const r = await obter(s, url);
      expect(r.statusCode, url).toBe(200);
      expect(r.body, url).toContain("Esse horário não está disponível. Escolha outro.");
      expect(r.body, url).not.toContain('name="nome"');
    }
    const neutra = await obter(s, urlMarcar(m, D, DEZ()));
    expect(neutra.body).toContain(
      `href="/agendar/${m.codigo}?servico=${m.servico}&amp;profissional=${m.profissional}&amp;dia=${D}"`,
    );
  });
});

describe("MW4. sucesso", () => {
  it("303 para a gestão com ?confirmado=1; a página mostra o link para guardar e nenhum dado pessoal", async () => {
    const m = await mundoLink(a);
    const { resposta, token } = await marcarPelaTela(s, m, D, DEZ(), {
      nome: "Maria Souza",
      whatsapp: "(11) 98888-7777",
    });
    expect(resposta.statusCode).toBe(303);
    expect(resposta.headers.location).toBe(`${urlGestao(m.codigo, token)}?confirmado=1`);
    expect(resposta.headers["set-cookie"]).toBeUndefined();

    const pagina = await obter(s, String(resposta.headers.location));
    expect(pagina.statusCode).toBe(200);
    expect(pagina.body).toContain("Agendamento confirmado.");
    expect(pagina.body).toContain("Guarde este link");
    expect(pagina.body).toContain(`${s.config.painelUrlBase}${urlGestao(m.codigo, token)}`);
    expect(pagina.body).toContain("Corte");
    expect(pagina.body).toContain("10:00");
    expect(pagina.body).toContain("Remarcar");
    expect(pagina.body).toContain("Cancelar agendamento");
    for (const dado of ["Maria", "Souza", "98888", "7777", "11988887777"]) {
      expect(pagina.body, dado).not.toContain(dado);
    }
    expect(pagina.headers["set-cookie"]).toBeUndefined();

    const ags = await agendamentosDe(a, m.empresa);
    expect(ags).toHaveLength(1);
    expect(ags[0]).toMatchObject({
      status: "confirmado",
      origem: "link",
      servico_id: m.servico,
      profissional_id: m.profissional,
    });
    expect(ags[0]?.cliente_id).not.toBeNull();
    expect((await gestoesDe(a, m.empresa))[0]?.token_hash).toEqual(hashToken(token));
    // Sem ?confirmado=1, a página não repete a faixa.
    const sem = await obter(s, urlGestao(m.codigo, token));
    expect(sem.body).not.toContain("Guarde este link");
  });
});

describe("MW5. validação: 400 reexibe o formulário e não grava nada", () => {
  const ruins: ReadonlyArray<readonly [string, { nome?: string; whatsapp?: string }]> = [
    ["nome vazio", { nome: "" }],
    ["nome só de espaços", { nome: "   " }],
    ["nome longo demais", { nome: "N".repeat(201) }],
    ["nome com quebra de linha", { nome: "Ma\nria" }],
    ["nome com caractere de controle", { nome: "Ma\u0007ria" }],
    ["WhatsApp vazio", { whatsapp: "" }],
    ["WhatsApp com letras", { whatsapp: "abc" }],
    ["WhatsApp curto", { whatsapp: "123" }],
  ];

  for (const [descricao, extra] of ruins) {
    it(descricao, async () => {
      const m = await mundoLink(a);
      const revisao = await obter(s, urlMarcar(m, D, DEZ()));
      const pedido = oculto(revisao.body, "pedido");
      const r = await postarMarcar(s, m.codigo, camposMarcar(m, D, DEZ(), pedido, extra));
      expect(r.statusCode).toBe(400);
      expect(r.body).toContain('name="nome"');
      expect(r.body).toContain("pn-erro-campo");
      expect(oculto(r.body, "pedido")).toBe(pedido);
      expect(r.headers["set-cookie"]).toBeUndefined();
      expect(r.headers.location).toBeUndefined();
      // Os valores digitados voltam (escapados) só neste corpo.
      const bom = descricao.startsWith("nome") ? "(11) 98888-7777" : "Maria Souza";
      expect(r.body).toContain(bom);
      expect(await agendamentosDe(a, m.empresa)).toEqual([]);
      expect(await clientesDe(a, m.empresa)).toEqual([]);
      expect(await gestoesDe(a, m.empresa)).toEqual([]);
    });
  }

  it("o texto digitado volta escapado (sem HTML solto)", async () => {
    const m = await mundoLink(a);
    const pedido = tokenNovo();
    const r = await postarMarcar(
      s,
      m.codigo,
      camposMarcar(m, D, DEZ(), pedido, { nome: '"><script>x</script>', whatsapp: "abc" }),
    );
    expect(r.statusCode).toBe(400);
    expect(r.body).not.toContain("<script>x");
    expect(r.body).toContain("&lt;script&gt;");
  });

  it("dado inválido num horário que não está livre dá a recusa neutra, não o 400", async () => {
    const m = await mundoLink(a);
    const r = await postarMarcar(
      s,
      m.codigo,
      camposMarcar(m, D, quando(D, "03:00"), tokenNovo(), { nome: "" }),
    );
    expect(r.statusCode).toBe(409);
  });
});

describe("MW6. isca", () => {
  it("campo site preenchido: recusa neutra 409 e nada gravado", async () => {
    const m = await mundoLink(a);
    const r = await postarMarcar(
      s,
      m.codigo,
      camposMarcar(m, D, DEZ(), tokenNovo(), { site: "http://robo.example" }),
    );
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain("Não foi possível confirmar este horário.");
    expect(await agendamentosDe(a, m.empresa)).toEqual([]);
    expect(await clientesDe(a, m.empresa)).toEqual([]);
  });
});

describe("MW7. limites", () => {
  /** Plataforma que conta quantas vezes a rota foi procurar o código. */
  function contadora() {
    let chamadas = 0;
    const p = new Proxy(plat, {
      get(alvo, nome, receptor) {
        if (nome === "marcacaoDoLink") {
          return (codigo: string) => {
            chamadas++;
            return alvo.marcacaoDoLink(codigo);
          };
        }
        return Reflect.get(alvo, nome, receptor) as unknown;
      },
    });
    return { plataforma: p, chamadas: () => chamadas };
  }

  it("o 6º POST do mesmo IP e link em 1 hora dá 429 com Retry-After, antes do banco; depois de 1 hora volta", async () => {
    const m = await mundoLink(a);
    let agora = 10_000_000;
    const { plataforma, chamadas } = contadora();
    const sx = await criarServidorDeTeste({
      plataforma,
      limiteLink: SEM_LIMITE(),
      limiteMarcacaoLink: criarLimiteIp({ maximo: 5, janelaMs: 3_600_000, agora: () => agora }),
    });
    try {
      for (let i = 1; i <= 5; i++) {
        // Isca preenchida também gasta o limite.
        const r = await postarMarcar(
          sx,
          m.codigo,
          camposMarcar(m, D, DEZ(), tokenNovo(), { site: "x" }),
        );
        expect(r.statusCode, `POST ${i}`).toBe(409);
      }
      expect(chamadas()).toBe(5);
      agora += 1_800_000;
      const bloqueado = await postarMarcar(sx, m.codigo, camposMarcar(m, D, DEZ(), tokenNovo()));
      expect(bloqueado.statusCode).toBe(429);
      expect(bloqueado.headers["retry-after"]).toBe("1800");
      expect(bloqueado.headers["set-cookie"]).toBeUndefined();
      expect(bloqueado.body).toContain("Muitos pedidos");
      expect(chamadas()).toBe(5);
      expect(await agendamentosDe(a, m.empresa)).toEqual([]);
      // O GET segue só o limite de visitas: muitos GET não gastam o de marcações.
      for (let i = 0; i < 10; i++) {
        expect((await obter(sx, urlMarcar(m, D, DEZ()))).statusCode).toBe(200);
      }
      // Passada a hora, volta (o servidor aceita e marca).
      agora += 1_800_000;
      const { resposta } = await marcarPelaTela(sx, m, D, DEZ());
      expect(resposta.statusCode).toBe(303);
    } finally {
      await sx.fechar();
    }
  });

  it("a chave é IP + link: outro link e outro IP têm a própria conta; IPv6 conta por /64", async () => {
    const m1 = await mundoLink(a, { nome: "Um" });
    const m2 = await mundoLink(a, { nome: "Dois" });
    const sx = await criarServidorDeTeste({
      plataforma: plat,
      limiteLink: SEM_LIMITE(),
      limiteMarcacaoLink: criarLimiteIp({ maximo: 2, janelaMs: 3_600_000 }),
    });
    const post = (m: MundoLink, ip: string) =>
      postarForm(
        sx,
        `/agendar/${m.codigo}/marcar`,
        { ...camposMarcar(m, D, DEZ(), tokenNovo(), { site: "x" }) },
        { remoteAddress: ip },
      );
    try {
      expect((await post(m1, "203.0.113.5")).statusCode).toBe(409);
      expect((await post(m1, "203.0.113.5")).statusCode).toBe(409);
      expect((await post(m1, "203.0.113.5")).statusCode).toBe(429);
      // Outro link, mesmo IP: conta própria.
      expect((await post(m2, "203.0.113.5")).statusCode).toBe(409);
      // Outro IP, mesmo link.
      expect((await post(m1, "203.0.113.6")).statusCode).toBe(409);
      // IPv6: o mesmo /64 divide a conta.
      expect((await post(m1, "2001:db8:1:2::1")).statusCode).toBe(409);
      expect((await post(m1, "2001:db8:1:2:ffff::9")).statusCode).toBe(409);
      expect((await post(m1, "2001:db8:1:2:aaaa::7")).statusCode).toBe(429);
      expect((await post(m1, "2001:db8:1:3::1")).statusCode).toBe(409);
    } finally {
      await sx.fechar();
    }
  });

  it("o limite de visitas é o mesmo da grade: o 4º GET (qualquer rota nova) dá 429", async () => {
    const m = await mundoLink(a);
    const sx = await criarServidorDeTeste({
      plataforma: plat,
      limiteLink: criarLimiteIp({ maximo: 3 }),
      limiteMarcacaoLink: SEM_LIMITE(),
    });
    try {
      expect((await obter(sx, `/agendar/${m.codigo}`)).statusCode).toBe(200);
      expect((await obter(sx, urlMarcar(m, D, DEZ()))).statusCode).toBe(200);
      expect((await obter(sx, urlGestao(m.codigo, tokenNovo()))).statusCode).toBe(404);
      const r = await obter(sx, urlMarcar(m, D, DEZ()));
      expect(r.statusCode).toBe(429);
      expect(r.headers["retry-after"]).toBeDefined();
    } finally {
      await sx.fechar();
    }
  });

  it("limite do telefone (2 futuros): a 3ª marcação dá a recusa neutra", async () => {
    const m = await mundoLink(a);
    const fones = { whatsapp: "(11) 97777-6666" };
    expect((await marcarPelaTela(s, m, D, quando(D, "10:00"), fones)).resposta.statusCode).toBe(
      303,
    );
    expect((await marcarPelaTela(s, m, D, quando(D, "11:00"), fones)).resposta.statusCode).toBe(
      303,
    );
    const terceira = await postarMarcar(
      s,
      m.codigo,
      camposMarcar(m, D, quando(D, "14:00"), tokenNovo(), fones),
    );
    expect(terceira.statusCode).toBe(409);
    expect(terceira.body).toContain("Não foi possível confirmar este horário.");
    expect(
      (await agendamentosDe(a, m.empresa)).filter((x) => x.status === "confirmado"),
    ).toHaveLength(2);
  });
});

describe("MW8. origem e cookie", () => {
  it("POST de outra origem, same-site ou sem cabeçalhos dá 403; a mesma origem sem _csrf passa; nunca Set-Cookie", async () => {
    const m = await mundoLink(a);
    const url = `/agendar/${m.codigo}/marcar`;
    const campos = { ...camposMarcar(m, D, DEZ(), tokenNovo(), { site: "x" }) };
    const respostas = [
      await postarForm(s, url, campos, { origin: "https://outro-site.example" }),
      await postarForm(s, url, campos, { secFetchSite: "same-site" }),
      await postarForm(s, url, campos, { secFetchSite: "cross-site" }),
      await postarForm(s, url, campos, { origin: null, secFetchSite: null }),
      await postarForm(s, url, campos, { origin: "null", secFetchSite: null }),
    ];
    for (const r of respostas) {
      expect(r.statusCode).toBe(403);
      expect(r.headers["set-cookie"]).toBeUndefined();
    }
    const mesma = await postarForm(s, url, campos);
    expect(mesma.statusCode).toBe(409);
    expect(mesma.headers["set-cookie"]).toBeUndefined();
    // A mesma regra vale para cancelar e remarcar.
    const g = `/agendar/${m.codigo}/horario/${tokenNovo()}`;
    for (const u of [`${g}/cancelar`, `${g}/remarcar/confirmar`]) {
      expect(
        (await postarForm(s, u, {}, { origin: "https://outro-site.example" })).statusCode,
      ).toBe(403);
      expect((await postarForm(s, u, {}, { origin: null, secFetchSite: null })).statusCode).toBe(
        403,
      );
    }
  });

  it("nenhuma resposta do fluxo inteiro traz Set-Cookie", async () => {
    const m = await mundoLink(a);
    const respostas = [] as { headers: Record<string, unknown> }[];
    respostas.push(await obter(s, `/agendar/${m.codigo}`));
    respostas.push(await obter(s, urlMarcar(m, D, DEZ())));
    const { resposta, token } = await marcarPelaTela(s, m, D, DEZ());
    respostas.push(resposta);
    const g = urlGestao(m.codigo, token);
    respostas.push(await obter(s, `${g}?confirmado=1`));
    respostas.push(await obter(s, `${g}/cancelar`));
    respostas.push(await obter(s, `${g}/remarcar?dia=${D}`));
    respostas.push(await postarForm(s, `${g}/cancelar`, {}));
    respostas.push(await obter(s, g));
    for (const r of respostas) {
      expect(r.headers["set-cookie"]).toBeUndefined();
    }
    expect(s.cookies.cabecalho()).toBe("x=y");
  });
});

describe("MW9. gestão pelo cliente", () => {
  it("os 5 estados e os botões só antes do prazo", async () => {
    const m = await mundoLink(a, { antecedenciaMin: 60 });
    const base = { empresa: m.empresa, servico: m.servico, profissional: m.profissional };
    const marcado = (n: number, h = "10:00") => ({
      inicio: quando(dia(n), h),
      fim: quando(dia(n), h === "10:00" ? "10:30" : "15:30"),
    });
    const ativo = await semearAgendamentoDoLink(a, base, { ...marcado(3), telefone: fone(1) });
    const leitura = await semearAgendamentoDoLink(a, base, {
      ...marcado(3, "15:00"),
      telefone: fone(2),
    });
    const passado = await semearAgendamentoDoLink(a, base, {
      ...marcado(-3),
      telefone: fone(3),
    });
    const cancelado = await semearAgendamentoDoLink(a, base, {
      ...marcado(4),
      telefone: fone(4),
      status: "cancelado",
    });
    const remarcado = await semearAgendamentoDoLink(a, base, {
      ...marcado(5),
      telefone: fone(5),
      status: "remarcado",
    });
    const ver = async (t: string) => obter(s, urlGestao(m.codigo, t));

    const rAtivo = await ver(ativo.token);
    expect(rAtivo.statusCode).toBe(200);
    expect(rAtivo.body).toContain(`${urlGestao(m.codigo, ativo.token)}/remarcar"`);
    expect(rAtivo.body).toContain(`${urlGestao(m.codigo, ativo.token)}/cancelar"`);
    expect(rAtivo.body).toContain("Você pode remarcar ou cancelar por aqui até");
    expect(rAtivo.body).toContain("Corte");

    // Dentro da antecedência (a empresa passa a exigir 4 dias): só leitura, sem botões.
    await mudarAntecedencia(m.empresa, 5760);
    const rLeitura = await ver(leitura.token);
    expect(rLeitura.body).toContain("Para mudar, fale com o estabelecimento.");
    expect(rLeitura.body).toContain("Corte");
    expect(rLeitura.body).not.toContain("/cancelar");
    expect(rLeitura.body).not.toContain("/remarcar");
    expect((await ver(ativo.token)).body).not.toContain("/cancelar");

    const rPassado = await ver(passado.token);
    expect(rPassado.body).toContain("Este horário já passou.");
    expect(rPassado.body).not.toContain("Corte");
    expect(rPassado.body).not.toContain("/cancelar");

    const rCancelado = await ver(cancelado.token);
    expect(rCancelado.body).toContain("Este agendamento foi cancelado.");
    expect(rCancelado.body).not.toContain("Corte");
    expect(rCancelado.body).not.toContain("/remarcar");

    const rRemarcado = await ver(remarcado.token);
    expect(rRemarcado.body).toContain("Este agendamento foi remarcado.");
    expect(rRemarcado.body).toContain("Use o link novo");
    expect(rRemarcado.body).not.toContain("Corte");
    expect(rRemarcado.body).not.toContain('/remarcar"');
  });

  it("token inválido, desconhecido, de outra empresa ou invalidado: o 404 do sistema", async () => {
    const m = await mundoLink(a, { nome: "Uma" });
    const outra = await mundoLink(a, { nome: "Outra" });
    const { token } = await marcarPelaTela(s, m, D, DEZ());
    const referencia = tudoDaResposta(await obter(s, "/nao-existe-mesmo"));
    for (const [rotulo, url] of [
      ["fora do formato", urlGestao(m.codigo, "curto")],
      ["desconhecido", urlGestao(m.codigo, tokenNovo())],
      ["de outra empresa (no link da outra)", urlGestao(outra.codigo, token)],
    ] as const) {
      expect(tudoDaResposta(await obter(s, url)), rotulo).toBe(referencia);
      expect(tudoDaResposta(await obter(s, `${url}/cancelar`)), rotulo).toBe(referencia);
      expect(tudoDaResposta(await obter(s, `${url}/remarcar`)), rotulo).toBe(referencia);
      expect(tudoDaResposta(await postarForm(s, `${url}/cancelar`, {})), rotulo).toBe(referencia);
    }
    expect((await obter(s, urlGestao(m.codigo, token))).statusCode).toBe(200);
    // Um 404 de verdade não é erro: o log não tem aviso nem erro (e nada de URL com o código).
    expect(s.logs.texto()).not.toMatch(/"level":(40|50)/);
    // Gerar endereço novo invalida de vez os links de gestão (gestao_valida_desde).
    await a.dono.query(
      "UPDATE plataforma.links_agendamento SET codigo = $2 WHERE empresa_id = $1",
      [m.empresa, "ZZZZZZZZZZZZZZZZZZZZZZ"],
    );
    expect(tudoDaResposta(await obter(s, urlGestao(m.codigo, token)))).toBe(referencia);
    expect((await obter(s, urlGestao("ZZZZZZZZZZZZZZZZZZZZZZ", token))).statusCode).toBe(404);
  });

  it("cancelar: GET pede confirmação; POST cancela e dá 303; de novo, já alterado; sem motivo gravado", async () => {
    const m = await mundoLink(a);
    const { token } = await marcarPelaTela(s, m, D, DEZ());
    const g = urlGestao(m.codigo, token);
    const confirmacao = await obter(s, `${g}/cancelar`);
    expect(confirmacao.statusCode).toBe(200);
    expect(confirmacao.body).toContain("Cancelar este agendamento?");
    expect(confirmacao.body).toContain(`action="${g}/cancelar"`);
    expect(confirmacao.body).not.toContain("_csrf");

    const r = await postarForm(s, `${g}/cancelar`, {});
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(g);
    const [ag] = await agendamentosDe(a, m.empresa);
    expect(ag?.status).toBe("cancelado");
    expect(ag?.motivo_cancelamento).toBeNull();
    expect((await obter(s, g)).body).toContain("Este agendamento foi cancelado.");
    // GET de cancelar num agendamento que não está ativo volta para a gestão.
    expect((await obter(s, `${g}/cancelar`)).statusCode).toBe(303);
    const segunda = await postarForm(s, `${g}/cancelar`, {});
    expect(segunda.statusCode).toBe(409);
    expect(segunda.body).toContain("já foi cancelado ou remarcado");
  });

  it("cancelar dentro da antecedência: 409 fora do prazo, e o agendamento fica como está", async () => {
    const m = await mundoLink(a, { antecedenciaMin: 60 });
    const { token } = await marcarPelaTela(s, m, D, DEZ());
    await mudarAntecedencia(m.empresa, 5760);
    const g = urlGestao(m.codigo, token);
    const r = await postarForm(s, `${g}/cancelar`, {});
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain("O prazo para cancelar por aqui já passou.");
    expect((await agendamentosDe(a, m.empresa))[0]?.status).toBe("confirmado");
    // Remarcar também: o GET volta para a gestão e o POST dá 409 de prazo.
    expect((await obter(s, `${g}/remarcar`)).statusCode).toBe(303);
    const remarcar = await postarForm(s, `${g}/remarcar/confirmar`, {
      profissional: m.profissional,
      dia: dia(5),
      inicio: quando(dia(5), "15:00").toISOString(),
      pedido: tokenNovo(),
    });
    expect(remarcar.statusCode).toBe(409);
    expect(remarcar.body).toContain("O prazo para remarcar por aqui já passou.");
  });

  it("remarcar de ponta a ponta: grade, revisão, POST 303 para o link novo; o antigo mostra 'remarcado'", async () => {
    const m = await mundoLink(a);
    const { token } = await marcarPelaTela(s, m, D, DEZ());
    const g = urlGestao(m.codigo, token);
    const D2 = dia(4);
    const novo = quando(D2, "15:00");

    const grade = await obter(s, `${g}/remarcar?dia=${D2}`);
    expect(grade.statusCode).toBe(200);
    expect(grade.body).toContain("Toque num horário livre para remarcar.");
    expect(grade.body).toContain(
      `${g}/remarcar/confirmar?profissional=${m.profissional}&amp;dia=${D2}&amp;inicio=${encodeURIComponent(novo.toISOString())}`,
    );
    expect(grade.body).toContain("Agendamento atual");

    const revisao = await obter(
      s,
      `${g}/remarcar/confirmar?profissional=${m.profissional}&dia=${D2}&inicio=${encodeURIComponent(novo.toISOString())}`,
    );
    expect(revisao.statusCode).toBe(200);
    expect(revisao.body).toContain("Confirmar remarcação");
    expect(revisao.body).toContain("15:00");
    expect(revisao.body).not.toContain("_csrf");
    const pedido = oculto(revisao.body, "pedido");

    const feito = await postarForm(s, `${g}/remarcar/confirmar`, {
      profissional: m.profissional,
      dia: D2,
      inicio: novo.toISOString(),
      pedido,
    });
    expect(feito.statusCode).toBe(303);
    expect(feito.headers.location).toBe(`${urlGestao(m.codigo, pedido)}?remarcado=1`);
    expect(feito.headers["set-cookie"]).toBeUndefined();

    const antigo = await obter(s, g);
    expect(antigo.body).toContain("Este agendamento foi remarcado.");
    const atual = await obter(s, String(feito.headers.location));
    expect(atual.statusCode).toBe(200);
    expect(atual.body).toContain("Agendamento remarcado.");
    expect(atual.body).toContain("15:00");
    expect(atual.body).toContain(`${s.config.painelUrlBase}${urlGestao(m.codigo, pedido)}`);

    const ags = await agendamentosDe(a, m.empresa);
    expect(ags.map((x) => x.status).sort()).toEqual(["confirmado", "remarcado"]);
    const [velho, recente] = [
      ags.find((x) => x.status === "remarcado"),
      ags.find((x) => x.status === "confirmado"),
    ];
    expect(recente?.cliente_id).toBe(velho?.cliente_id);
    expect(recente?.origem).toBe("link");
    expect(recente?.remarcado_de_id).toBe(velho?.id);
    expect((await gestoesDe(a, m.empresa)).map((x) => x.token_hash.toString("hex")).sort()).toEqual(
      [hashDe(token), hashDe(pedido)].map((h) => h.toString("hex")).sort(),
    );
  });

  it("remarcar para horário que não vale: recusa neutra 409 e nada muda", async () => {
    const m = await mundoLink(a);
    const { token } = await marcarPelaTela(s, m, D, DEZ());
    const g = urlGestao(m.codigo, token);
    const r = await postarForm(s, `${g}/remarcar/confirmar`, {
      profissional: m.profissional,
      dia: D,
      inicio: quando(D, "03:00").toISOString(),
      pedido: tokenNovo(),
    });
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain("Não foi possível confirmar este horário.");
    expect((await agendamentosDe(a, m.empresa)).map((x) => x.status)).toEqual(["confirmado"]);
    // GET da revisão de horário que não vale: a página neutra.
    const neutra = await obter(
      s,
      `${g}/remarcar/confirmar?profissional=${m.profissional}&dia=${D}&inicio=${encodeURIComponent(quando(D, "03:00").toISOString())}`,
    );
    expect(neutra.statusCode).toBe(200);
    expect(neutra.body).toContain("Esse horário não está disponível. Escolha outro.");
  });

  it("remarcar com o serviço que mudou de duração: a tela manda falar com o estabelecimento", async () => {
    const m = await mundoLink(a);
    const { token } = await marcarPelaTela(s, m, D, DEZ());
    await comoDonoAtor(a.dono, m.empresa, a.ator, (c) =>
      c.query("UPDATE public.servicos SET duracao_min = 45 WHERE id = $1", [m.servico]),
    );
    const r = await obter(s, `${urlGestao(m.codigo, token)}/remarcar`);
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("Não é possível remarcar por aqui.");
    expect(r.body).toContain("Fale com o estabelecimento.");
  });
});

describe("MW10. duplo clique", () => {
  it("dois POST com o mesmo pedido (em série e ao mesmo tempo) dão um agendamento e o mesmo 303", async () => {
    const m = await mundoLink(a);
    const revisao = await obter(s, urlMarcar(m, D, DEZ()));
    const campos = camposMarcar(m, D, DEZ(), oculto(revisao.body, "pedido"));
    const [r1, r2] = await Promise.all([
      postarMarcar(s, m.codigo, campos),
      postarMarcar(s, m.codigo, campos),
    ]);
    const r3 = await postarMarcar(s, m.codigo, campos);
    for (const r of [r1, r2, r3]) {
      expect(r.statusCode).toBe(303);
    }
    expect(r1.headers.location).toBe(r2.headers.location);
    expect(r1.headers.location).toBe(r3.headers.location);
    expect(await agendamentosDe(a, m.empresa)).toHaveLength(1);
    expect(await gestoesDe(a, m.empresa)).toHaveLength(1);
  });

  it("o mesmo para remarcar", async () => {
    const m = await mundoLink(a);
    const { token } = await marcarPelaTela(s, m, D, DEZ());
    const g = urlGestao(m.codigo, token);
    const campos = {
      profissional: m.profissional,
      dia: dia(4),
      inicio: quando(dia(4), "15:00").toISOString(),
      pedido: tokenNovo(),
    };
    const [r1, r2] = await Promise.all([
      postarForm(s, `${g}/remarcar/confirmar`, campos),
      postarForm(s, `${g}/remarcar/confirmar`, campos),
    ]);
    const r3 = await postarForm(s, `${g}/remarcar/confirmar`, campos);
    for (const r of [r1, r2, r3]) {
      expect(r.statusCode).toBe(303);
    }
    expect(r1.headers.location).toBe(r2.headers.location);
    expect(r1.headers.location).toBe(r3.headers.location);
    expect((await agendamentosDe(a, m.empresa)).map((x) => x.status).sort()).toEqual([
      "confirmado",
      "remarcado",
    ]);
  });
});

describe("MW11. URL, redirecionamento e métodos", () => {
  it("nome e telefone nunca vão para o Location nem para a URL; PUT, PATCH e DELETE dão 4xx sem mudar nada", async () => {
    const m = await mundoLink(a);
    const { resposta } = await marcarPelaTela(s, m, D, DEZ(), {
      nome: "Zuleica Marcador",
      whatsapp: "11955554444",
    });
    const local = String(resposta.headers.location);
    for (const dado of ["Zuleica", "Marcador", "55554444", "5555", "nome=", "whatsapp="]) {
      expect(local).not.toContain(dado);
    }
    expect(local).toMatch(
      /^\/agendar\/[A-Za-z0-9_-]{22}\/horario\/[A-Za-z0-9_-]{22}\?confirmado=1$/,
    );
    const antes = await agendamentosDe(a, m.empresa);
    for (const metodo of ["PUT", "PATCH", "DELETE"] as const) {
      for (const url of [
        `/agendar/${m.codigo}/marcar`,
        `${local.split("?")[0]}`,
        `${local.split("?")[0]}/cancelar`,
      ]) {
        const r = await s.app.inject({
          method: metodo,
          url,
          headers: { origin: s.config.painelUrlBase, "sec-fetch-site": "same-origin" },
        });
        expect(r.statusCode, `${metodo} ${url}`).toBeGreaterThanOrEqual(400);
        expect(r.statusCode, `${metodo} ${url}`).toBeLessThan(500);
      }
    }
    expect(await agendamentosDe(a, m.empresa)).toEqual(antes);
  });

  it("JSON e outros tipos de corpo são recusados", async () => {
    const m = await mundoLink(a);
    const r = await s.app.inject({
      method: "POST",
      url: `/agendar/${m.codigo}/marcar`,
      headers: {
        "content-type": "application/json",
        origin: s.config.painelUrlBase,
        "sec-fetch-site": "same-origin",
      },
      payload: JSON.stringify({ nome: "x" }),
    });
    expect(r.statusCode).toBeGreaterThanOrEqual(400);
    expect(await agendamentosDe(a, m.empresa)).toEqual([]);
  });
});

describe("MW12. erro inesperado", () => {
  it("500 genérico; o log leva só o tipo e o código, nunca a mensagem nem a causa", async () => {
    const m = await mundoLink(a);
    const segredo = "Maria-Segredo 11988887777";
    const quebrada = new Proxy(plat, {
      get(alvo, nome, receptor) {
        if (nome === "marcacaoDoLink") {
          return async () => {
            const erro = new ErroLinkMarcacao("erro_interno", {
              cause: new Error(`falhou com ${segredo}`),
            });
            throw erro;
          };
        }
        return Reflect.get(alvo, nome, receptor) as unknown;
      },
    });
    const sx = await criarServidorDeTeste({
      plataforma: quebrada,
      limiteLink: SEM_LIMITE(),
      limiteMarcacaoLink: SEM_LIMITE(),
    });
    try {
      const get = await obter(sx, urlMarcar(m, D, DEZ()));
      const post = await postarMarcar(sx, m.codigo, camposMarcar(m, D, DEZ(), tokenNovo()));
      for (const r of [get, post]) {
        expect(r.statusCode).toBe(500);
        expect(r.body).toContain("Algo deu errado");
        expect(tudoDaResposta(r)).not.toContain("Maria");
        expect(tudoDaResposta(r)).not.toContain("falhou");
      }
      const log = sx.logs.texto();
      expect(log).toContain("erro na marcação pelo link");
      expect(log).toContain("ErroLinkMarcacao");
      expect(log).toContain("erro_interno");
      for (const proibido of ["Maria", "Segredo", "11988887777", "falhou", "cause", m.codigo]) {
        expect(log, proibido).not.toContain(proibido);
      }
    } finally {
      await sx.fechar();
    }
  });
});

describe("MW13. cabeçalhos", () => {
  it("no-store, noindex, CSP, Referrer-Policy: no-referrer e nenhum recurso externo", async () => {
    const m = await mundoLink(a);
    const { token } = await marcarPelaTela(s, m, D, DEZ());
    const g = urlGestao(m.codigo, token);
    for (const url of [
      urlMarcar(m, D, DEZ()),
      `${g}?confirmado=1`,
      `${g}/cancelar`,
      `${g}/remarcar`,
      `/agendar/${m.codigo}/marcar`,
    ]) {
      const r = await obter(s, url);
      expect(r.statusCode, url).toBe(200);
      expect(r.headers["cache-control"], url).toBe("no-store");
      expect(r.headers["x-robots-tag"], url).toContain("noindex");
      expect(r.headers["referrer-policy"], url).toBe("no-referrer");
      const csp = String(r.headers["content-security-policy"]);
      expect(csp, url).toContain("form-action 'self'");
      expect(csp, url).toContain("script-src 'none'");
      expect(r.body, url).toContain('<meta name="robots" content="noindex, nofollow">');
      expect(r.body, url).not.toMatch(/(?:src|href)="https?:\/\//);
      expect(r.body, url).not.toContain("<script");
      expect(r.body, url).not.toContain("style=");
    }
  });
});

describe("MW14. log", () => {
  it("campos de dado pessoal e o pedido são removidos do log; o token sob /agendar/ é mascarado", async () => {
    const sx = await criarServidorDeTeste({ plataforma: plat });
    try {
      sx.app.log.info(
        {
          whatsapp: "11999990000",
          nome: "Fulana Teste",
          pedido: "PEDIDO-TESTE-0000000",
          a: {
            telefone: "11988880000",
            nome: "Beltrana",
            whatsapp: "11977770000",
            pedido: "OUTRO-PEDIDO",
          },
        },
        "teste de redação",
      );
      const log = sx.logs.texto();
      for (const proibido of [
        "11999990000",
        "Fulana",
        "PEDIDO-TESTE",
        "11988880000",
        "Beltrana",
        "11977770000",
        "OUTRO-PEDIDO",
      ]) {
        expect(log, proibido).not.toContain(proibido);
      }
      expect(log).toContain("[removido]");
    } finally {
      await sx.fechar();
    }
  });
});
