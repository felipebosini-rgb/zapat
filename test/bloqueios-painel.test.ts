import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { criarComEmpresa } from "../src/db/com-empresa.ts";
import { type ContaId, parseContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import {
  type Ambiente,
  abrirAmbiente,
  contaComSenha,
  entrarComSucesso,
  fecharAmbiente,
  limparBanco,
  novoNavegador,
  postarLogado,
} from "./ajudantes/acesso.ts";
import {
  type Ambiente as AmbienteAgenda,
  diaDeHoje,
  inserirAgendamento,
  inserirBloqueio,
  semearEmpresa,
  semearProfissional,
  semearServico,
  sp,
} from "./ajudantes/agenda.ts";
import { comoDono } from "./ajudantes/banco.ts";
import { obter, postarForm, type ServidorDeTeste } from "./ajudantes/web.ts";

let a: Ambiente;
let ag: AmbienteAgenda;
let empA: EmpresaId;
let empB: EmpresaId;
let contaDono: string;
let corteA: string;
let juA: string;

beforeAll(async () => {
  a = await abrirAmbiente();
  ag = {
    dono: a.dono,
    pool: a.pool,
    comEmpresa: criarComEmpresa(a.pool),
    ator: parseContaId("0198f6a0-0000-7000-8000-000000000001") as ContaId,
  };
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparBanco(a);
  empA = await semearEmpresa(ag, { nome: "Salão da Ju" });
  empB = await semearEmpresa(ag, { nome: "Oficina do Beto" });
  corteA = await semearServico(ag, empA, { nome: "Corte" });
  juA = await semearProfissional(ag, empA, { nome: "Ju", servicos: [corteA] });
  contaDono = await contaComSenha(a.dono, {
    email: "dono@a.test",
    empresaId: empA,
    papel: "dono",
    nome: "Dona Ju",
  });
  await contaComSenha(a.dono, { email: "dono@b.test", empresaId: empB, papel: "dono" });
});

async function entrarComo(email: string): Promise<ServidorDeTeste> {
  const s = novoNavegador(a.s);
  await entrarComSucesso(s, email);
  return s;
}
const comoDonoA = () => entrarComo("dono@a.test");

async function comoFuncionario() {
  await contaComSenha(a.dono, {
    email: "func@a.test",
    empresaId: empA,
    papel: "funcionario",
    nome: "Funcionária",
  });
  return entrarComo("func@a.test");
}

interface LinhaBloqueio {
  id: string;
  profissional_id: string;
  inicio: Date;
  fim: Date;
  titulo: string;
  descricao: string | null;
}

async function bloqueiosNoBanco(empresa: EmpresaId): Promise<LinhaBloqueio[]> {
  return comoDono(a.dono, empresa, async (c) => {
    const r = await c.query<LinhaBloqueio>(
      `SELECT id, profissional_id, lower(periodo) AS inicio, upper(periodo) AS fim, titulo, descricao
         FROM public.bloqueios ORDER BY lower(periodo)`,
    );
    return r.rows;
  });
}

async function auditoriaBloqueios(empresa: EmpresaId) {
  return comoDono(a.dono, empresa, async (c) => {
    const r = await c.query<{ acao: string; ator_id: string | null }>(
      "SELECT acao, ator_id FROM public.auditoria WHERE tabela = 'bloqueios' ORDER BY id",
    );
    return r.rows;
  });
}

function horariosDaPagina(corpo: string): string[] {
  return [...corpo.matchAll(/name="inicio" value="([^"]+)"/g)].map((m) => m[1] ?? "");
}

function corpoNovo(dia: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    profissional: juA,
    data: dia,
    inicio: "14:00",
    fim: "15:30",
    titulo: "Dentista",
    descricao: "",
    ...extra,
  };
}

describe("B1: acesso", () => {
  it("funcionário recebe 403 em todas as rotas; nada muda", async () => {
    const dia = diaDeHoje(3);
    const bloqueio = await inserirBloqueio(ag, {
      empresa: empA,
      profissional: juA,
      inicio: sp(dia, "14:00"),
      fim: sp(dia, "15:00"),
      titulo: "Segredo médico",
    });
    const s = await comoFuncionario();
    const antes = JSON.stringify(await bloqueiosNoBanco(empA));
    for (const url of [
      "/painel/bloqueios",
      `/painel/bloqueios?data=${dia}`,
      "/painel/bloqueios/novo",
    ]) {
      const r = await obter(s, url);
      expect(r.statusCode, url).toBe(403);
      expect(r.body, url).not.toContain("Segredo médico");
    }
    for (const [url, corpo] of [
      ["/painel/bloqueios/novo", corpoNovo(dia)],
      [`/painel/bloqueios/${bloqueio}/remover`, {}],
    ] as const) {
      const r = await postarLogado(s, url, { ...corpo });
      expect(r.statusCode, url).toBe(403);
    }
    expect(JSON.stringify(await bloqueiosNoBanco(empA))).toBe(antes);
  });

  it("sem sessão vai para /entrar; admin sem empresa vai para /admin", async () => {
    const urls = ["/painel/bloqueios", "/painel/bloqueios/novo"];
    for (const url of urls) {
      const r = await obter(novoNavegador(a.s), url);
      expect(r.statusCode, url).toBe(303);
      expect(r.headers.location, url).toBe("/entrar");
    }
    await contaComSenha(a.dono, { email: "adm@ax.test", papel: "admin_axiordos", nome: "Admin" });
    const s = await entrarComo("adm@ax.test");
    for (const url of urls) {
      const r = await obter(s, url);
      expect(r.statusCode, url).toBe(303);
      expect(r.headers.location, url).toBe("/admin");
    }
    const p = await postarLogado(s, "/painel/bloqueios/novo", corpoNovo(diaDeHoje(3)));
    expect(p.statusCode).toBe(303);
    expect(p.headers.location).toBe("/admin");
    expect(await bloqueiosNoBanco(empA)).toEqual([]);
  });

  it("POST sem _csrf é recusado", async () => {
    const dia = diaDeHoje(3);
    const bloqueio = await inserirBloqueio(ag, {
      empresa: empA,
      profissional: juA,
      inicio: sp(dia, "14:00"),
      fim: sp(dia, "15:00"),
    });
    const s = await comoDonoA();
    const novo = await postarForm(s, "/painel/bloqueios/novo", corpoNovo(dia));
    expect(novo.statusCode).toBe(403);
    const remover = await postarForm(s, `/painel/bloqueios/${bloqueio}/remover`, {});
    expect(remover.statusCode).toBe(403);
    expect(await bloqueiosNoBanco(empA)).toHaveLength(1);
  });
});

describe("B2: criar, listar e remover", () => {
  it("a tela diz que o compromisso não aparece para clientes, sem script", async () => {
    const s = await comoDonoA();
    const r = await obter(s, `/painel/bloqueios/novo?data=${diaDeHoje(3)}`);
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("Compromisso pessoal (não aparece para clientes)");
    expect(r.body).toContain('type="date"');
    expect(r.body).toContain('type="time"');
    expect(r.body).toContain('type="checkbox"');
    expect(r.body).not.toMatch(/<script|javascript:|\son[a-z]+=|\sstyle=/i);
  });

  it("cria com hora, mostra no dia, tira o horário da busca e remove", async () => {
    const dia = diaDeHoje(3);
    const s = await comoDonoA();
    const r = await postarLogado(
      s,
      "/painel/bloqueios/novo",
      corpoNovo(dia, { descricao: "Limpeza" }),
    );
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(`/painel/bloqueios?data=${dia}&ok=criado`);
    const [b] = await bloqueiosNoBanco(empA);
    expect(b).toMatchObject({ profissional_id: juA, titulo: "Dentista", descricao: "Limpeza" });
    expect(b?.inicio.toISOString()).toBe(sp(dia, "14:00").toISOString());
    expect(b?.fim.toISOString()).toBe(sp(dia, "15:30").toISOString());

    const lista = await obter(s, String(r.headers.location));
    expect(lista.statusCode).toBe(200);
    expect(lista.body).toContain("Compromisso criado.");
    expect(lista.body).toContain("Dentista");
    expect(lista.body).toContain("Limpeza");
    expect(lista.body).toContain("14:00 às 15:30");
    expect(lista.body).toContain("Ju");
    // Outro dia: vazio.
    expect((await obter(s, `/painel/bloqueios?data=${diaDeHoje(4)}`)).body).toContain(
      "Nenhum compromisso pessoal neste dia",
    );
    // A agenda do dia mostra "Compromisso: Dentista".
    expect((await obter(s, `/painel/agenda?data=${dia}`)).body).toContain("Compromisso: Dentista");

    // Os horários das 14:00 às 15:30 saem da busca; 13:30 e 15:30 continuam.
    const busca = await obter(
      s,
      `/painel/agenda/novo?profissional=${juA}&servico=${corteA}&data=${dia}`,
    );
    const horarios = horariosDaPagina(busca.body);
    for (const h of ["14:00", "14:30", "15:00"]) {
      expect(horarios).not.toContain(sp(dia, h).toISOString());
    }
    expect(horarios).toContain(sp(dia, "13:30").toISOString());
    expect(horarios).toContain(sp(dia, "15:30").toISOString());

    // Remover.
    const rem = await postarLogado(s, `/painel/bloqueios/${b?.id}/remover`, { data: dia });
    expect(rem.statusCode).toBe(303);
    expect(rem.headers.location).toBe(`/painel/bloqueios?data=${dia}&ok=removido`);
    expect(await bloqueiosNoBanco(empA)).toEqual([]);
    expect(
      horariosDaPagina(
        (await obter(s, `/painel/agenda/novo?profissional=${juA}&servico=${corteA}&data=${dia}`))
          .body,
      ),
    ).toContain(sp(dia, "14:00").toISOString());
  });

  it("dia inteiro cobre o dia todo e some com os horários livres, sem afetar os outros dias", async () => {
    const dia = diaDeHoje(3);
    const s = await comoDonoA();
    const r = await postarLogado(s, "/painel/bloqueios/novo", {
      profissional: juA,
      data: dia,
      dia_inteiro: "1",
      inicio: "",
      fim: "",
      titulo: "Folga",
      descricao: "",
    });
    expect(r.statusCode).toBe(303);
    const [b] = await bloqueiosNoBanco(empA);
    expect(b?.inicio.toISOString()).toBe(sp(dia, "00:00").toISOString());
    expect(b?.fim.toISOString()).toBe(sp(diaDeHoje(4), "00:00").toISOString());
    const lista = await obter(s, `/painel/bloqueios?data=${dia}`);
    expect(lista.body).toContain("Dia inteiro");
    expect(lista.body).toContain("Folga");
    const busca = await obter(
      s,
      `/painel/agenda/novo?profissional=${juA}&servico=${corteA}&data=${dia}`,
    );
    expect(busca.body).toContain("Nenhum horário livre neste dia");
    const vizinho = await obter(
      s,
      `/painel/agenda/novo?profissional=${juA}&servico=${corteA}&data=${diaDeHoje(4)}`,
    );
    expect(horariosDaPagina(vizinho.body).length).toBeGreaterThan(0);
  });

  it("dados ruins dão 400 e não gravam", async () => {
    const dia = diaDeHoje(3);
    const s = await comoDonoA();
    const casos: Array<[Record<string, string>, string]> = [
      [corpoNovo(dia, { titulo: "   " }), "Informe o título"],
      [corpoNovo(dia, { inicio: "" }), "hora de início"],
      [corpoNovo(dia, { fim: "25:00" }), "hora de fim"],
      [corpoNovo(dia, { inicio: "15:00", fim: "14:00" }), "depois da hora de início"],
      [corpoNovo(dia, { inicio: "15:00", fim: "15:00" }), "depois da hora de início"],
      [corpoNovo(dia, { data: "2027-02-30" }), "Escolha o dia"],
      [corpoNovo(dia, { descricao: "x".repeat(1001) }), "no máximo 1000"],
    ];
    for (const [corpo, texto] of casos) {
      const r = await postarLogado(s, "/painel/bloqueios/novo", corpo);
      expect(r.statusCode, texto).toBe(400);
      expect(r.body, texto).toContain(texto);
    }
    expect(await bloqueiosNoBanco(empA)).toEqual([]);
  });

  it("compromisso sobre um agendamento é recusado com mensagem; encostar é permitido", async () => {
    const dia = diaDeHoje(3);
    await inserirAgendamento(ag, {
      empresa: empA,
      profissional: juA,
      servico: corteA,
      inicio: sp(dia, "14:30"),
      fim: sp(dia, "15:00"),
    });
    const s = await comoDonoA();
    const r = await postarLogado(s, "/painel/bloqueios/novo", corpoNovo(dia));
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain("Cancele ou remarque o cliente antes");
    // O texto digitado continua na tela.
    expect(r.body).toContain('value="Dentista"');
    expect(await bloqueiosNoBanco(empA)).toEqual([]);
    // Dia inteiro também esbarra no agendamento.
    const inteiro = await postarLogado(s, "/painel/bloqueios/novo", {
      ...corpoNovo(dia),
      dia_inteiro: "1",
    });
    expect(inteiro.statusCode).toBe(409);
    // Encostando (15:00 às 16:00) pode.
    const encostado = await postarLogado(
      s,
      "/painel/bloqueios/novo",
      corpoNovo(dia, { inicio: "15:00", fim: "16:00" }),
    );
    expect(encostado.statusCode).toBe(303);
    expect(await bloqueiosNoBanco(empA)).toHaveLength(1);
  });
});

describe("B3: isolamento, escape e auditoria", () => {
  it("compromisso e profissional de B: 404; empresa_id forjado não tem efeito", async () => {
    const dia = diaDeHoje(3);
    const profB = await semearProfissional(ag, empB, { nome: "Beto" });
    const deB = await inserirBloqueio(ag, {
      empresa: empB,
      profissional: profB,
      inicio: sp(dia, "14:00"),
      fim: sp(dia, "15:00"),
      titulo: "Reunião do Beto",
    });
    const s = await comoDonoA();
    const antes = JSON.stringify(await bloqueiosNoBanco(empB));
    const rem = await postarLogado(s, `/painel/bloqueios/${deB}/remover`, { data: dia });
    expect(rem.statusCode).toBe(404);
    const novo = await postarLogado(
      s,
      "/painel/bloqueios/novo",
      corpoNovo(dia, { profissional: profB, empresa_id: empB }),
    );
    expect(novo.statusCode).toBe(404);
    for (const ruim of ["1", "../admin", "00000000-0000-0000-0000-000000000000"]) {
      const r = await postarLogado(s, `/painel/bloqueios/${encodeURIComponent(ruim)}/remover`, {});
      expect(r.statusCode).toBe(404);
    }
    expect((await obter(s, `/painel/bloqueios?data=${dia}`)).body).not.toContain("Reunião do Beto");
    expect(JSON.stringify(await bloqueiosNoBanco(empB))).toBe(antes);
    expect(await bloqueiosNoBanco(empA)).toEqual([]);
    // Com empresa_id forjado mas profissional certo: grava em A.
    const ok = await postarLogado(
      s,
      "/painel/bloqueios/novo",
      corpoNovo(dia, { empresa_id: empB }),
    );
    expect(ok.statusCode).toBe(303);
    expect(await bloqueiosNoBanco(empA)).toHaveLength(1);
    expect(await bloqueiosNoBanco(empB)).toHaveLength(1);
  });

  it("HTML digitado no título e na descrição sai escapado", async () => {
    const dia = diaDeHoje(3);
    const s = await comoDonoA();
    await postarLogado(
      s,
      "/painel/bloqueios/novo",
      corpoNovo(dia, { titulo: "<script>alert(1)</script>", descricao: "<b>negrito</b> & mais" }),
    );
    for (const url of [`/painel/bloqueios?data=${dia}`, `/painel/agenda?data=${dia}`]) {
      const r = await obter(s, url);
      expect(r.statusCode, url).toBe(200);
      expect(r.body, url).not.toContain("<script");
      expect(r.body, url).not.toContain("<b>negrito");
      expect(r.body, url).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    }
    const lista = await obter(s, `/painel/bloqueios?data=${dia}`);
    expect(lista.body).toContain("&lt;b&gt;negrito&lt;/b&gt; &amp; mais");
  });

  it("a auditoria registra o dono como ator; o administrador atuando, ele mesmo", async () => {
    const dia = diaDeHoje(3);
    const s = await comoDonoA();
    await postarLogado(s, "/painel/bloqueios/novo", corpoNovo(dia));
    const [b] = await bloqueiosNoBanco(empA);
    await postarLogado(s, `/painel/bloqueios/${b?.id}/remover`, { data: dia });
    const doDono = await auditoriaBloqueios(empA);
    expect(doDono.map((l) => l.acao)).toEqual(["inserir", "apagar"]);
    expect(doDono.every((l) => l.ator_id === contaDono)).toBe(true);

    const adm = await contaComSenha(a.dono, {
      email: "adm@ax.test",
      papel: "admin_axiordos",
      nome: "Admin",
    });
    const sa = await entrarComo("adm@ax.test");
    expect((await postarLogado(sa, "/admin/atuar", { empresa_id: empA })).statusCode).toBe(303);
    expect((await postarLogado(sa, "/painel/bloqueios/novo", corpoNovo(dia))).statusCode).toBe(303);
    const todos = await auditoriaBloqueios(empA);
    expect(todos).toHaveLength(3);
    expect(todos[2]?.ator_id).toBe(adm);
  });
});

describe("B4: texto inválido", () => {
  it("%00 no título e na descrição dá 400 com mensagem de campo; nada é gravado", async () => {
    const dia = diaDeHoje(3);
    const s = await comoDonoA();
    const titulo = await postarLogado(
      s,
      "/painel/bloqueios/novo",
      corpoNovo(dia, { titulo: "Den\u0000tista" }),
    );
    expect(titulo.statusCode).toBe(400);
    expect(titulo.body).toContain("Use só letras, números e pontuação.");
    const descricao = await postarLogado(
      s,
      "/painel/bloqueios/novo",
      corpoNovo(dia, { descricao: "a\u0000b" }),
    );
    expect(descricao.statusCode).toBe(400);
    expect(descricao.body).toContain("Use só letras, números e pontuação.");
    expect(await bloqueiosNoBanco(empA)).toEqual([]);
    // Quebra de linha na descrição continua valendo.
    const ok = await postarLogado(
      s,
      "/painel/bloqueios/novo",
      corpoNovo(dia, { descricao: "linha 1\nlinha 2" }),
    );
    expect(ok.statusCode).toBe(303);
  });
});

describe("B5: horário de verão (America/New_York)", () => {
  async function empresaNovaIorque() {
    const emp = await semearEmpresa(ag, { nome: "Salon NY", fuso: "America/New_York" });
    const prof = await semearProfissional(ag, emp, { nome: "Kim" });
    await contaComSenha(a.dono, { email: "dono@ny.test", empresaId: emp, papel: "dono" });
    return { emp, prof, s: await entrarComo("dono@ny.test") };
  }

  function linkDe(corpo: string, texto: "Próximo dia" | "Dia anterior"): string {
    const m = new RegExp(`href="([^"]+)">${texto}</a>`).exec(corpo);
    expect(m, texto).not.toBeNull();
    return (m?.[1] ?? "").replaceAll("&amp;", "&");
  }

  it("dia inteiro dura 23 h na entrada do horário de verão e 25 h na saída", async () => {
    const { emp, prof, s } = await empresaNovaIorque();
    for (const dia of ["2027-03-14", "2027-11-07"]) {
      const r = await postarLogado(s, "/painel/bloqueios/novo", {
        profissional: prof,
        data: dia,
        dia_inteiro: "1",
        inicio: "",
        fim: "",
        titulo: `Folga ${dia}`,
        descricao: "",
      });
      expect(r.statusCode, dia).toBe(303);
    }
    const linhas = await bloqueiosNoBanco(emp);
    expect(linhas.map((l) => (l.fim.getTime() - l.inicio.getTime()) / 3_600_000)).toEqual([23, 25]);
    // Meia-noite local: 05:00 UTC antes da mudança de março (EST) e 04:00 UTC em novembro (EDT).
    expect(linhas[0]?.inicio.toISOString()).toBe("2027-03-14T05:00:00.000Z");
    expect(linhas[1]?.inicio.toISOString()).toBe("2027-11-07T04:00:00.000Z");
  });

  it("próximo dia e dia anterior atravessam as duas datas sem pular nem repetir dia", async () => {
    const { s } = await empresaNovaIorque();
    for (const rota of ["/painel/bloqueios", "/painel/agenda"]) {
      for (const [inicio, esperado] of [
        ["2027-03-13", ["2027-03-14", "2027-03-15"]],
        ["2027-11-06", ["2027-11-07", "2027-11-08"]],
      ] as const) {
        let url = `${rota}?data=${inicio}`;
        for (const dia of esperado) {
          const tela = await obter(s, url);
          expect(tela.statusCode, url).toBe(200);
          url = linkDe(tela.body, "Próximo dia");
          expect(url, rota).toContain(`data=${dia}`);
        }
        // E de volta.
        const volta = [...esperado].reverse();
        let atual = url;
        for (const dia of [...volta.slice(1), inicio]) {
          const tela = await obter(s, atual);
          expect(tela.statusCode, atual).toBe(200);
          atual = linkDe(tela.body, "Dia anterior");
          expect(atual, rota).toContain(`data=${dia}`);
        }
      }
    }
  });
});
