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
  comoDonoAtor,
  diaDeHoje,
  inserirAgendamento,
  semearEmpresa,
  semearProfissional,
  semearServico,
  sp,
} from "./ajudantes/agenda.ts";
import { comoDono } from "./ajudantes/banco.ts";
import { contaDeProfissional, type Equipe, semearEquipe } from "./ajudantes/profissional.ts";
import { obter, postarForm, type ServidorDeTeste } from "./ajudantes/web.ts";

let a: Ambiente;
let ag: AmbienteAgenda;
let empA: EmpresaId;
let empB: EmpresaId;
let eq: Equipe;
let dia: string;
let contaAna: string;
let profC = "";
let outroB: { prof: string; ag: string; blq: string };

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
  dia = diaDeHoje(3);
  empA = await semearEmpresa(ag, { nome: "Salão da Ju" });
  eq = await semearEquipe(ag, empA, {}, dia);
  contaAna = await contaDeProfissional(a.dono, {
    email: "ana@a.test",
    empresaId: empA,
    profissionalId: eq.a,
    nome: "Ana Silva",
  });
  await contaDeProfissional(a.dono, {
    email: "beto@a.test",
    empresaId: empA,
    profissionalId: eq.b,
    nome: "Beto Souza",
  });
  await contaComSenha(a.dono, {
    email: "dono@a.test",
    empresaId: empA,
    papel: "dono",
    nome: "Dona Ju",
  });
  // Outra empresa, com um profissional, um horário e um compromisso próprios.
  empB = await semearEmpresa(ag, { nome: "Oficina do Beto" });
  const servB = await semearServico(ag, empB, { nome: "Alinhamento" });
  const profB = await semearProfissional(ag, empB, { nome: "Zé da Oficina", servicos: [servB] });
  const agB = await inserirAgendamento(ag, {
    empresa: empB,
    profissional: profB,
    servico: servB,
    inicio: sp(dia, "10:00"),
    fim: sp(dia, "10:30"),
    cliente: "Cliente da Oficina",
  });
  const blq = await comoDonoAtor(a.dono, empB, ag.ator, async (c) => {
    const r = await c.query<{ id: string }>(
      `INSERT INTO public.bloqueios (empresa_id, profissional_id, periodo, titulo)
       VALUES ($1, $2, tstzrange($3::timestamptz, $4::timestamptz, '[)'), 'Segredo da Oficina')
       RETURNING id`,
      [empB, profB, sp(dia, "14:00"), sp(dia, "15:00")],
    );
    return r.rows[0]?.id ?? "";
  });
  outroB = { prof: profB, ag: agB, blq };
  await contaComSenha(a.dono, { email: "dono@b.test", empresaId: empB, papel: "dono" });
});

async function entrarComo(email: string): Promise<ServidorDeTeste> {
  const s = novoNavegador(a.s);
  await entrarComSucesso(s, email);
  return s;
}
const comoAna = () => entrarComo("ana@a.test");
const comoBeto = () => entrarComo("beto@a.test");
const comoDonoA = () => entrarComo("dono@a.test");

async function agendamentosNoBanco(empresa: EmpresaId) {
  return comoDono(a.dono, empresa, async (c) => {
    const r = await c.query<{
      id: string;
      status: string;
      profissional_id: string;
      cliente_nome: string;
      remarcado_de_id: string | null;
      inicio: Date;
    }>(
      `SELECT id, status, profissional_id, cliente_nome, remarcado_de_id, lower(periodo) AS inicio
         FROM public.agendamentos ORDER BY lower(periodo), criado_em`,
    );
    return r.rows;
  });
}

async function bloqueiosNoBanco(empresa: EmpresaId) {
  return comoDono(a.dono, empresa, async (c) => {
    const r = await c.query<{ id: string; profissional_id: string; titulo: string }>(
      "SELECT id, profissional_id, titulo FROM public.bloqueios ORDER BY lower(periodo)",
    );
    return r.rows;
  });
}

async function auditoria(empresa: EmpresaId, tabela: string) {
  return comoDono(a.dono, empresa, async (c) => {
    const r = await c.query<{ acao: string; ator_id: string | null; registro_id: string }>(
      "SELECT acao, ator_id, registro_id FROM public.auditoria WHERE tabela = $1 ORDER BY id",
      [tabela],
    );
    return r.rows;
  });
}

const horariosDaPagina = (corpo: string): string[] =>
  [...corpo.matchAll(/name="inicio" value="([^"]+)"/g)].map((m) => m[1] ?? "");

function paginaLimpa(corpo: string, rotulo = ""): void {
  expect(corpo, `${rotulo} sem script`).not.toMatch(/<script|javascript:|\son[a-z]+=|\sstyle=/i);
  expect(corpo, `${rotulo} sem preço`).not.toContain("R$");
  expect(corpo, `${rotulo} sem preço`).not.toMatch(/77,77|7777|Preço|preço/);
}

const ROTAS_GET = (agId: string, blqId: string) => [
  "/painel/minha-agenda",
  "/painel/minha-agenda/novo",
  `/painel/minha-agenda/${agId}`,
  `/painel/minha-agenda/${agId}/cancelar`,
  `/painel/minha-agenda/${agId}/remarcar`,
  "/painel/meus-compromissos",
  "/painel/meus-compromissos/novo",
  `/painel/meus-compromissos?x=${blqId}`,
];

describe("MA1: acesso", () => {
  it("sem sessão vai para /entrar em todas as rotas do profissional", async () => {
    const anonimo = novoNavegador(a.s);
    for (const url of ROTAS_GET(eq.agA, eq.blqA)) {
      const r = await obter(anonimo, url);
      expect(r.statusCode, url).toBe(303);
      expect(r.headers.location, url).toBe("/entrar");
    }
  });

  it("dono e administrador recebem 403 nas rotas do profissional; nada muda", async () => {
    await contaComSenha(a.dono, { email: "adm@ax.test", papel: "admin_axiordos", nome: "Admin" });
    const antes = JSON.stringify(await agendamentosNoBanco(empA));
    for (const email of ["dono@a.test", "adm@ax.test"]) {
      const s = await entrarComo(email);
      for (const url of ROTAS_GET(eq.agA, eq.blqA)) {
        const r = await obter(s, url);
        expect(r.statusCode, `${email} ${url}`).toBe(403);
        expect(r.body).not.toContain("Cliente da Ana");
      }
      const r = await postarLogado(s, "/painel/minha-agenda/novo", {
        servico: eq.servico,
        data: dia,
        inicio: sp(dia, "16:00").toISOString(),
        cliente: "Intruso",
      });
      expect(r.statusCode).toBe(403);
      expect(
        (await postarLogado(s, `/painel/minha-agenda/${eq.agA}/cancelar`, {})).statusCode,
      ).toBe(403);
    }
    expect(JSON.stringify(await agendamentosNoBanco(empA))).toBe(antes);
  });

  it("funcionário sem vínculo: 'em breve' com o texto novo e 403 nas rotas do profissional", async () => {
    await contaDeProfissional(a.dono, {
      email: "sem@a.test",
      empresaId: empA,
      profissionalId: null,
    });
    const s = await entrarComo("sem@a.test");
    const painel = await obter(s, "/painel");
    expect(painel.statusCode).toBe(200);
    expect(painel.body).toContain("Sua agenda (em breve)");
    expect(painel.body).toContain(
      "Sua conta ainda não está ligada a um profissional da agenda. Peça ao dono do negócio.",
    );
    expect(painel.body).not.toContain("/painel/minha-agenda");
    for (const url of ROTAS_GET(eq.agA, eq.blqA)) {
      const r = await obter(s, url);
      expect(r.statusCode, url).toBe(403);
      expect(r.body).not.toContain("Cliente da Ana");
    }
    const r = await postarLogado(s, "/painel/minha-agenda/novo", {
      servico: eq.servico,
      data: dia,
      inicio: sp(dia, "16:00").toISOString(),
      cliente: "X",
    });
    expect(r.statusCode).toBe(403);
    expect((await agendamentosNoBanco(empA)).map((x) => x.cliente_nome)).not.toContain("X");
  });

  it("com vínculo, /painel manda para a agenda e a navegação mostra só os links do profissional", async () => {
    const s = await comoAna();
    const r = await obter(s, "/painel");
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("/painel/minha-agenda");
    const agenda = await obter(s, "/painel/minha-agenda");
    expect(agenda.statusCode).toBe(200);
    expect(agenda.body).toContain('href="/painel/minha-agenda"');
    expect(agenda.body).toContain('href="/painel/meus-compromissos"');
    for (const proibido of [
      "/painel/agenda",
      "/painel/profissionais",
      "/painel/empresa",
      "/painel/servicos",
      "/painel/horarios",
      "/painel/bloqueios",
      "/admin",
    ]) {
      expect(agenda.body, proibido).not.toContain(proibido);
    }
  });

  it("com vínculo, as rotas do dono e de configuração dão 403 e nada muda", async () => {
    const s = await comoAna();
    const antes = JSON.stringify(await agendamentosNoBanco(empA));
    for (const url of [
      "/painel/agenda",
      "/painel/agenda/novo",
      "/painel/agenda/regras",
      `/painel/agenda/${eq.agA}`,
      "/painel/bloqueios",
      "/painel/bloqueios/novo",
      "/painel/profissionais",
      `/painel/profissionais/${eq.a}`,
      "/painel/empresa",
      "/painel/servicos",
      "/painel/horarios",
    ]) {
      const r = await obter(s, url);
      expect(r.statusCode, url).toBe(403);
      expect(r.body, url).not.toContain("Cliente da Ana");
    }
    for (const [url, corpo] of [
      [
        "/painel/agenda/novo",
        {
          profissional: eq.a,
          servico: eq.servico,
          data: dia,
          inicio: sp(dia, "16:00").toISOString(),
          cliente: "X",
        },
      ],
      [`/painel/agenda/${eq.agA}/cancelar`, {}],
      ["/painel/agenda/regras", { antecedencia: "0" }],
      [`/painel/bloqueios/${eq.blqA}/remover`, {}],
      [`/painel/profissionais/${eq.a}`, { nome: "Renomeada" }],
      [`/painel/profissionais/${eq.a}/desativar`, {}],
      [`/painel/profissionais/${eq.a}/convite`, { email: "x@a.test" }],
      [`/painel/profissionais/${eq.a}/acesso/tirar`, {}],
      [`/painel/profissionais/${eq.a}/acesso/devolver`, {}],
      ["/painel/empresa", { nome: "Dominada" }],
    ] as const) {
      const r = await postarLogado(s, url, { ...corpo });
      expect(r.statusCode, url).toBe(403);
    }
    expect(JSON.stringify(await agendamentosNoBanco(empA))).toBe(antes);
  });
});

describe("MA2: a agenda é só do profissional", () => {
  it("o dia mostra os horários e compromissos de A e nada de B; sem preço, sem script", async () => {
    const s = await comoAna();
    const r = await obter(s, `/painel/minha-agenda?data=${dia}`);
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("Cliente da Ana");
    expect(r.body).toContain("10:00 às 10:30");
    expect(r.body).toContain("Compromisso: Dentista da Ana");
    for (const alheio of [
      "Cliente do Beto",
      "Segredo do Beto",
      "Beto",
      "Cliente da Oficina",
      "Segredo da Oficina",
    ]) {
      expect(r.body, alheio).not.toContain(alheio);
    }
    paginaLimpa(r.body, "dia");
    // Pedir outro profissional pela URL não muda nada.
    const forjado = await obter(s, `/painel/minha-agenda?data=${dia}&profissional=${eq.b}`);
    expect(forjado.statusCode).toBe(200);
    expect(forjado.body).toContain("Cliente da Ana");
    expect(forjado.body).not.toContain("Cliente do Beto");
    // O Beto vê só o dele.
    const beto = await comoBeto();
    const rb = await obter(beto, `/painel/minha-agenda?data=${dia}`);
    expect(rb.body).toContain("Cliente do Beto");
    expect(rb.body).not.toContain("Cliente da Ana");
    expect(rb.body).not.toContain("Dentista da Ana");
  });

  it("detalhe sem preço, com histórico em 'você'; o dono vê 'outra pessoa da equipe'", async () => {
    const s = await comoAna();
    const r = await obter(s, `/painel/minha-agenda/${eq.agA}`);
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("Cliente da Ana");
    expect(r.body).toContain("Corte");
    paginaLimpa(r.body, "detalhe");
    expect(r.body).toContain(`/painel/minha-agenda/${eq.agA}/remarcar`);
    expect(r.body).toContain(`/painel/minha-agenda/${eq.agA}/cancelar`);
    // O dono (que marcou) aparece para ela como "outra pessoa da equipe".
    expect(r.body).toContain("outra pessoa da equipe");
  });

  it("marcar: o profissional é sempre o da sessão; o campo do corpo é ignorado", async () => {
    const s = await comoAna();
    const passo1 = await obter(s, `/painel/minha-agenda/novo?servico=${eq.servico}&data=${dia}`);
    expect(passo1.statusCode).toBe(200);
    expect(passo1.body).not.toContain('name="profissional"');
    expect(passo1.body).not.toContain("Beto");
    expect(passo1.body).toContain("Corte (30 min)");
    paginaLimpa(passo1.body, "passo 1");
    const livres = horariosDaPagina(passo1.body);
    expect(livres).toContain(sp(dia, "09:00").toISOString());
    // 10:00 é de A (ocupado): não é oferecido; os de B não importam para A.
    expect(livres).not.toContain(sp(dia, "10:00").toISOString());
    expect(livres).toContain(sp(dia, "11:00").toISOString());

    const antesB = (await agendamentosNoBanco(empA)).filter((x) => x.profissional_id === eq.b);
    const r = await postarLogado(s, "/painel/minha-agenda/novo", {
      profissional: eq.b,
      servico: eq.servico,
      data: dia,
      inicio: sp(dia, "11:00").toISOString(),
      cliente: "Maria",
      observacao: "Primeira vez",
    });
    expect(r.statusCode).toBe(303);
    const id = /\/painel\/minha-agenda\/([0-9a-f-]{36})\?ok=marcado/.exec(
      String(r.headers.location),
    )?.[1];
    expect(id).toBeDefined();
    const depois = await agendamentosNoBanco(empA);
    const nova = depois.find((x) => x.id === id);
    expect(nova).toMatchObject({
      profissional_id: eq.a,
      cliente_nome: "Maria",
      status: "confirmado",
    });
    expect(depois.filter((x) => x.profissional_id === eq.b)).toEqual(antesB);
    // O ator da auditoria é a conta da funcionária.
    const aud = await auditoria(empA, "agendamentos");
    expect(aud.find((x) => x.registro_id === id)).toMatchObject({
      acao: "inserir",
      ator_id: contaAna,
    });
    // A tela do detalhe confirma, sem preço, e o histórico diz "você".
    const det = await obter(s, `/painel/minha-agenda/${id}?ok=marcado`);
    expect(det.body).toContain("Horário marcado.");
    expect(det.body).toContain("por você");
    paginaLimpa(det.body, "detalhe novo");
  });

  it("marcar sem profissional no corpo também funciona; sem horário escolhido é 400", async () => {
    const s = await comoAna();
    const ruim = await postarLogado(s, "/painel/minha-agenda/novo", {
      servico: eq.servico,
      data: dia,
      cliente: "Sem horário",
    });
    expect(ruim.statusCode).toBe(400);
    expect(ruim.body).toContain("Escolha um dos horários livres.");
    paginaLimpa(ruim.body, "400");
    const ok = await postarLogado(s, "/painel/minha-agenda/novo", {
      servico: eq.servico,
      data: dia,
      inicio: sp(dia, "16:00").toISOString(),
      cliente: "Com horário",
    });
    expect(ok.statusCode).toBe(303);
  });

  it("as mesmas regras do dono: horário ocupado, perto demais, passado e serviço que não faz", async () => {
    const s = await comoAna();
    const ocupado = await postarLogado(s, "/painel/minha-agenda/novo", {
      servico: eq.servico,
      data: dia,
      inicio: sp(dia, "10:00").toISOString(),
      cliente: "Choque",
    });
    expect(ocupado.statusCode).toBe(409);
    expect(ocupado.body).toContain("Esse horário acabou de ser ocupado. Escolha outro.");
    expect(horariosDaPagina(ocupado.body)).not.toContain(sp(dia, "10:00").toISOString());
    paginaLimpa(ocupado.body, "409");
    const sobreCompromisso = await postarLogado(s, "/painel/minha-agenda/novo", {
      servico: eq.servico,
      data: dia,
      inicio: sp(dia, "14:00").toISOString(),
      cliente: "Sobre o dentista",
    });
    expect(sobreCompromisso.statusCode).toBe(409);
    const passado = await postarLogado(s, "/painel/minha-agenda/novo", {
      servico: eq.servico,
      data: diaDeHoje(-2),
      inicio: sp(diaDeHoje(-2), "10:00").toISOString(),
      cliente: "Passado",
    });
    expect(passado.statusCode).toBe(409);
    expect(passado.body).toContain("Esse horário já passou. Escolha outro.");
    // Serviço que a Ana não faz.
    const outro = await semearServico(ag, empA, { nome: "Barba" });
    const naoFaz = await postarLogado(s, "/painel/minha-agenda/novo", {
      servico: outro,
      data: dia,
      inicio: sp(dia, "16:00").toISOString(),
      cliente: "Sem serviço",
    });
    expect(naoFaz.statusCode).toBe(409);
    expect(naoFaz.body).toContain("Esse profissional não faz esse serviço.");
    const todos = (await agendamentosNoBanco(empA)).map((x) => x.cliente_nome);
    expect(todos).not.toContain("Choque");
    expect(todos).not.toContain("Passado");
    expect(todos).not.toContain("Sem serviço");
  });

  it("remarcar: só para ele mesmo; o profissional do corpo é ignorado e o preço não aparece", async () => {
    const s = await comoAna();
    const tela = await obter(s, `/painel/minha-agenda/${eq.agA}/remarcar?data=${dia}`);
    expect(tela.statusCode).toBe(200);
    expect(tela.body).not.toContain('name="profissional"');
    expect(tela.body).not.toContain("Beto");
    paginaLimpa(tela.body, "tela remarcar");
    const livres = horariosDaPagina(tela.body);
    // Remarcar ignora o próprio horário (10:00 é oferecido) e não oferece o compromisso das 14:00.
    expect(livres).toContain(sp(dia, "10:00").toISOString());
    expect(livres).not.toContain(sp(dia, "14:00").toISOString());
    const r = await postarLogado(s, `/painel/minha-agenda/${eq.agA}/remarcar`, {
      profissional: eq.b,
      data: dia,
      inicio: sp(dia, "16:00").toISOString(),
    });
    expect(r.statusCode).toBe(303);
    const todos = await agendamentosNoBanco(empA);
    const antigo = todos.find((x) => x.id === eq.agA);
    const novo = todos.find((x) => x.remarcado_de_id === eq.agA);
    expect(antigo?.status).toBe("remarcado");
    expect(novo).toMatchObject({ profissional_id: eq.a, status: "confirmado" });
    expect(novo?.inicio.toISOString()).toBe(sp(dia, "16:00").toISOString());
    expect(r.headers.location).toBe(`/painel/minha-agenda/${novo?.id}?ok=remarcado`);
    const det = await obter(s, String(r.headers.location));
    expect(det.body).toContain("Horário remarcado.");
    expect(det.body).toContain(`/painel/minha-agenda/${eq.agA}`);
    paginaLimpa(det.body, "detalhe remarcado");
    // Para um horário ocupado: 409, nada muda.
    const antes = JSON.stringify(await agendamentosNoBanco(empA));
    const choque = await postarLogado(s, `/painel/minha-agenda/${novo?.id}/remarcar`, {
      data: dia,
      inicio: sp(dia, "14:00").toISOString(),
    });
    expect(choque.statusCode).toBe(409);
    paginaLimpa(choque.body, "remarcar 409");
    expect(JSON.stringify(await agendamentosNoBanco(empA))).toBe(antes);
  });

  it("cancelar: qualquer horário confirmado dele que não começou, inclusive os do dono; ator é a funcionária", async () => {
    const s = await comoAna();
    const tela = await obter(s, `/painel/minha-agenda/${eq.agA}/cancelar`);
    expect(tela.statusCode).toBe(200);
    paginaLimpa(tela.body, "tela cancelar");
    expect(tela.body).toContain("Cliente da Ana");
    const r = await postarLogado(s, `/painel/minha-agenda/${eq.agA}/cancelar`, {
      motivo: "Doente",
    });
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(`/painel/minha-agenda/${eq.agA}?ok=cancelado`);
    const [linha] = (await agendamentosNoBanco(empA)).filter((x) => x.id === eq.agA);
    expect(linha?.status).toBe("cancelado");
    const aud = await auditoria(empA, "agendamentos");
    expect(aud.filter((x) => x.registro_id === eq.agA).at(-1)).toMatchObject({
      acao: "alterar",
      ator_id: contaAna,
    });
    const det = await obter(s, `/painel/minha-agenda/${eq.agA}?ok=cancelado`);
    expect(det.body).toContain("Horário cancelado.");
    expect(det.body).toContain("Doente");
    expect(det.body).toContain("por você");
    paginaLimpa(det.body, "cancelado");
    // De novo: 409. O dono vê o cancelamento como "outra pessoa da equipe".
    const outra = await postarLogado(s, `/painel/minha-agenda/${eq.agA}/cancelar`, {});
    expect(outra.statusCode).toBe(409);
    const dono = await comoDonoA();
    const dd = await obter(dono, `/painel/agenda/${eq.agA}`);
    expect(dd.body).toContain("Horário cancelado");
    expect(dd.body).toContain("outra pessoa da equipe");
  });

  it("horário que já começou não oferece cancelar nem remarcar", async () => {
    const hoje = diaDeHoje(0);
    // Um horário que já começou há pouco: início agora - 10 min (fora do funcionamento não importa para inserir direto).
    const agora = Date.now();
    const inicio = new Date(Math.floor((agora - 10 * 60_000) / 60_000) * 60_000);
    const fim = new Date(inicio.getTime() + 30 * 60_000);
    const comecou = await comoDonoAtor(a.dono, empA, ag.ator, async (c) => {
      await c.query("ALTER TABLE public.agendamentos DISABLE TRIGGER agendamentos_1_inserir");
      const r = await c.query<{ id: string }>(
        `INSERT INTO public.agendamentos
           (empresa_id, profissional_id, servico_id, periodo, cliente_nome, preco_centavos)
         VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), 'Já começou', 100)
         RETURNING id`,
        [empA, eq.a, eq.servico, inicio, fim],
      );
      await c.query("ALTER TABLE public.agendamentos ENABLE TRIGGER agendamentos_1_inserir");
      return r.rows[0]?.id ?? "";
    });
    expect(hoje).toBeTruthy();
    const s = await comoAna();
    const det = await obter(s, `/painel/minha-agenda/${comecou}`);
    expect(det.statusCode).toBe(200);
    expect(det.body).not.toContain(`/painel/minha-agenda/${comecou}/cancelar`);
    expect(det.body).not.toContain(`/painel/minha-agenda/${comecou}/remarcar`);
    const r = await postarLogado(s, `/painel/minha-agenda/${comecou}/cancelar`, {});
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain("Este horário já começou. Não dá mais para cancelar.");
  });
});

describe("MA3: compromissos pessoais", () => {
  it("a lista mostra só os dele; criar usa sempre o profissional da sessão; remover só os dele", async () => {
    const s = await comoAna();
    const lista = await obter(s, `/painel/meus-compromissos?data=${dia}`);
    expect(lista.statusCode).toBe(200);
    expect(lista.body).toContain("Dentista da Ana");
    expect(lista.body).not.toContain("Segredo do Beto");
    expect(lista.body).not.toContain("Segredo da Oficina");
    expect(lista.body).not.toContain("Beto");
    paginaLimpa(lista.body, "lista");
    const tela = await obter(s, `/painel/meus-compromissos/novo?data=${dia}`);
    expect(tela.statusCode).toBe(200);
    expect(tela.body).not.toContain('name="profissional"');
    paginaLimpa(tela.body, "novo");

    const r = await postarLogado(s, "/painel/meus-compromissos/novo", {
      profissional: eq.b,
      data: dia,
      inicio: "16:00",
      fim: "17:00",
      titulo: "Mercado",
    });
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(`/painel/meus-compromissos?data=${dia}&ok=criado`);
    const blq = (await bloqueiosNoBanco(empA)).find((x) => x.titulo === "Mercado");
    expect(blq?.profissional_id).toBe(eq.a);
    const aud = await auditoria(empA, "bloqueios");
    expect(aud.find((x) => x.registro_id === blq?.id)).toMatchObject({ ator_id: contaAna });

    // Dia inteiro.
    const dia2 = diaDeHoje(5);
    const inteiro = await postarLogado(s, "/painel/meus-compromissos/novo", {
      data: dia2,
      dia_inteiro: "1",
      titulo: "Folga",
    });
    expect(inteiro.statusCode).toBe(303);

    // Cobrir um horário marcado é recusado.
    const cobre = await postarLogado(s, "/painel/meus-compromissos/novo", {
      data: dia,
      inicio: "09:30",
      fim: "10:30",
      titulo: "Sobre o cliente",
    });
    expect(cobre.statusCode).toBe(409);
    expect(cobre.body).toContain("Já há cliente marcado nesse horário.");
    paginaLimpa(cobre.body, "409");

    // Remover o dele funciona; o do Beto e o de outra empresa dão 404 sem efeito.
    const bloqueiosAntes = JSON.stringify(await bloqueiosNoBanco(empA));
    for (const id of [eq.blqB]) {
      const x = await postarLogado(s, `/painel/meus-compromissos/${id}/remover`, { data: dia });
      expect(x.statusCode).toBe(404);
    }
    const fora = await postarLogado(s, `/painel/meus-compromissos/${outroB.blq}/remover`, {});
    expect(fora.statusCode).toBe(404);
    expect(JSON.stringify(await bloqueiosNoBanco(empA))).toBe(bloqueiosAntes);
    const rem = await postarLogado(s, `/painel/meus-compromissos/${eq.blqA}/remover`, {
      data: dia,
    });
    expect(rem.statusCode).toBe(303);
    expect(rem.headers.location).toBe(`/painel/meus-compromissos?data=${dia}&ok=removido`);
    expect((await bloqueiosNoBanco(empA)).map((x) => x.id)).not.toContain(eq.blqA);
    expect((await bloqueiosNoBanco(empA)).map((x) => x.id)).toContain(eq.blqB);
  });
});

describe("MA4: IDOR (ids de B e de outra empresa)", () => {
  it("ver, cancelar e remarcar um horário de B ou de outra empresa dá 404 e nada muda", async () => {
    const s = await comoAna();
    const antesA = JSON.stringify(await agendamentosNoBanco(empA));
    const antesB = JSON.stringify(await agendamentosNoBanco(empB));
    for (const id of [eq.agB, outroB.ag]) {
      for (const url of [
        `/painel/minha-agenda/${id}`,
        `/painel/minha-agenda/${id}/cancelar`,
        `/painel/minha-agenda/${id}/remarcar`,
      ]) {
        const r = await obter(s, url);
        expect(r.statusCode, url).toBe(404);
        expect(r.body, url).not.toContain("Cliente do Beto");
        expect(r.body, url).not.toContain("Cliente da Oficina");
      }
      expect(
        (await postarLogado(s, `/painel/minha-agenda/${id}/cancelar`, { motivo: "x" })).statusCode,
      ).toBe(404);
      const rem = await postarLogado(s, `/painel/minha-agenda/${id}/remarcar`, {
        profissional: eq.a,
        data: dia,
        inicio: sp(dia, "16:00").toISOString(),
      });
      expect(rem.statusCode).toBe(404);
    }
    // Id que nem é UUID.
    expect((await obter(s, "/painel/minha-agenda/nao-e-uuid")).statusCode).toBe(404);
    expect(JSON.stringify(await agendamentosNoBanco(empA))).toBe(antesA);
    expect(JSON.stringify(await agendamentosNoBanco(empB))).toBe(antesB);
  });

  it("empresa_id e profissional no corpo ou na URL não mudam o escopo", async () => {
    const s = await comoAna();
    const r = await postarLogado(s, "/painel/minha-agenda/novo", {
      empresa_id: empB,
      profissional: outroB.prof,
      servico: eq.servico,
      data: dia,
      inicio: sp(dia, "16:00").toISOString(),
      cliente: "Forjado",
    });
    expect(r.statusCode).toBe(303);
    expect((await agendamentosNoBanco(empB)).map((x) => x.cliente_nome)).toEqual([
      "Cliente da Oficina",
    ]);
    const forjado = (await agendamentosNoBanco(empA)).find((x) => x.cliente_nome === "Forjado");
    expect(forjado?.profissional_id).toBe(eq.a);
  });

  it("'remarcado de' de A para B não vaza: B vê o novo sem o antigo e A não vê o novo", async () => {
    const dono = await comoDonoA();
    // O dono passa o horário de A (10:00) para B (16:00).
    const r = await postarLogado(dono, `/painel/agenda/${eq.agA}/remarcar`, {
      profissional: eq.b,
      data: dia,
      inicio: sp(dia, "16:00").toISOString(),
    });
    expect(r.statusCode).toBe(303);
    const novo = (await agendamentosNoBanco(empA)).find((x) => x.remarcado_de_id === eq.agA);
    expect(novo?.profissional_id).toBe(eq.b);
    const beto = await comoBeto();
    const doBeto = await obter(beto, `/painel/minha-agenda/${novo?.id}`);
    expect(doBeto.statusCode).toBe(200);
    expect(doBeto.body).not.toContain(eq.agA);
    expect(doBeto.body).not.toContain("Remarcado de");
    const ana = await comoAna();
    expect((await obter(ana, `/painel/minha-agenda/${novo?.id}`)).statusCode).toBe(404);
    const antigo = await obter(ana, `/painel/minha-agenda/${eq.agA}`);
    expect(antigo.statusCode).toBe(200);
    expect(antigo.body).not.toContain(String(novo?.id));
    expect(antigo.body).not.toContain("Remarcado para");
    // O dono continua vendo os dois lados.
    const dd = await obter(dono, `/painel/agenda/${novo?.id}`);
    expect(dd.body).toContain(`/painel/agenda/${eq.agA}`);
  });
});

describe("MA5: profissional desativado", () => {
  async function definirAtivo(ativo: boolean) {
    await comoDonoAtor(a.dono, empA, ag.ator, (c) =>
      c.query("UPDATE public.profissionais SET ativo = $1 WHERE id = $2", [ativo, profC]),
    );
  }

  it("/painel mostra o aviso, as rotas dão 403 e, ao reativar, o acesso volta sem entrar de novo", async () => {
    profC = await semearProfissional(ag, empA, { nome: "Cris", servicos: [eq.servico] });
    await contaDeProfissional(a.dono, {
      email: "cris@a.test",
      empresaId: empA,
      profissionalId: profC,
    });
    const s = await entrarComo("cris@a.test");
    expect((await obter(s, "/painel/minha-agenda")).statusCode).toBe(200);

    await definirAtivo(false);
    const painel = await obter(s, "/painel");
    expect(painel.statusCode).toBe(200);
    expect(painel.body).toContain("Seu acesso à agenda está pausado. Fale com o dono do negócio.");
    for (const url of [
      "/painel/minha-agenda",
      "/painel/minha-agenda/novo",
      "/painel/meus-compromissos",
      `/painel/minha-agenda/${eq.agA}`,
    ]) {
      const r = await obter(s, url);
      expect(r.statusCode, url).toBe(403);
      expect(r.body, url).toContain(
        "Seu acesso à agenda está pausado. Fale com o dono do negócio.",
      );
    }
    const post = await postarLogado(s, "/painel/meus-compromissos/novo", {
      data: dia,
      inicio: "16:00",
      fim: "17:00",
      titulo: "Não pode",
    });
    expect(post.statusCode).toBe(403);
    expect((await bloqueiosNoBanco(empA)).map((x) => x.titulo)).not.toContain("Não pode");

    await definirAtivo(true);
    expect((await obter(s, "/painel")).statusCode).toBe(303);
    expect((await obter(s, "/painel/minha-agenda")).statusCode).toBe(200);
  });
});

describe("MA6: CSRF e origem nas rotas de escrita do profissional", () => {
  it("sem _csrf ou com Origin de outro site: 403 e nada muda", async () => {
    const s = await comoAna();
    const antesAg = JSON.stringify(await agendamentosNoBanco(empA));
    const antesBl = JSON.stringify(await bloqueiosNoBanco(empA));
    const escritas: ReadonlyArray<readonly [string, Record<string, string>]> = [
      [
        "/painel/minha-agenda/novo",
        { servico: eq.servico, data: dia, inicio: sp(dia, "16:00").toISOString(), cliente: "X" },
      ],
      [`/painel/minha-agenda/${eq.agA}/cancelar`, { motivo: "x" }],
      [
        `/painel/minha-agenda/${eq.agA}/remarcar`,
        { data: dia, inicio: sp(dia, "16:00").toISOString() },
      ],
      ["/painel/meus-compromissos/novo", { data: dia, inicio: "16:00", fim: "17:00", titulo: "X" }],
      [`/painel/meus-compromissos/${eq.blqA}/remover`, {}],
    ];
    for (const [url, corpo] of escritas) {
      const semToken = await postarForm(s, url, corpo);
      expect(semToken.statusCode, `sem token ${url}`).toBe(403);
      const outraOrigem = await postarLogado(s, url, corpo, { origin: "https://atacante.test" });
      expect(outraOrigem.statusCode, `origem ${url}`).toBe(403);
      const crossSite = await postarLogado(s, url, corpo, { secFetchSite: "cross-site" });
      expect(crossSite.statusCode, `cross-site ${url}`).toBe(403);
    }
    expect(JSON.stringify(await agendamentosNoBanco(empA))).toBe(antesAg);
    expect(JSON.stringify(await bloqueiosNoBanco(empA))).toBe(antesBl);
  });
});

describe("MA7: texto digitado sai escapado e as páginas não têm script nem estilo embutido", () => {
  it("HTML no cliente, na observação, no motivo e no título do compromisso", async () => {
    const s = await comoAna();
    const veneno = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
    const r = await postarLogado(s, "/painel/minha-agenda/novo", {
      servico: eq.servico,
      data: dia,
      inicio: sp(dia, "16:00").toISOString(),
      cliente: veneno,
      observacao: veneno,
    });
    expect(r.statusCode).toBe(303);
    const det = await obter(s, String(r.headers.location));
    expect(det.body).not.toContain("<script>alert");
    expect(det.body).not.toContain("<img src=x");
    expect(det.body).toContain("&lt;script&gt;");
    // O texto escapado ("&lt;img src=x onerror=...") continua texto: tira-se antes de procurar marcas.
    paginaLimpa(
      det.body.replaceAll("&lt;script&gt;", "").replaceAll("&lt;img src=x onerror=", ""),
      "detalhe com veneno",
    );
    const dia1 = await obter(s, `/painel/minha-agenda?data=${dia}`);
    expect(dia1.body).not.toContain("<script>alert");
    const c = await postarLogado(s, "/painel/meus-compromissos/novo", {
      data: dia,
      inicio: "17:00",
      fim: "17:30",
      titulo: veneno,
    });
    expect(c.statusCode).toBe(303);
    const lista = await obter(s, `/painel/meus-compromissos?data=${dia}`);
    expect(lista.body).not.toContain("<script>alert");
    expect(lista.body).toContain("&lt;script&gt;");
    for (const url of ROTAS_GET(eq.agA, eq.blqA)) {
      const p = await obter(s, url);
      expect(p.statusCode, url).toBeLessThan(500);
      expect(p.body, url).not.toMatch(/<script|javascript:|\sstyle=/i);
    }
  });
});

describe("MA8: a camada das telas nunca injeta o relógio", () => {
  it("nenhuma rota do profissional passa { agora } ao banco (os horários vêm do relógio do PostgreSQL)", async () => {
    const { readFileSync } = await import("node:fs");
    for (const arquivo of ["agenda.ts", "bloqueios.ts", "profissionais.ts", "painel.ts"]) {
      const fonte = readFileSync(new URL(`../src/web/rotas/${arquivo}`, import.meta.url), "utf8");
      expect(fonte, arquivo).not.toMatch(/[{,]\s*agora\s*[:,}]/);
      expect(fonte, arquivo).not.toMatch(/\{\s*agora\s*\}/);
    }
  });
});
