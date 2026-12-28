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
  paresSobrepostos,
  prepararCifra,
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
  corteA = await semearServico(ag, empA, { nome: "Corte", duracaoMin: 30, precoCentavos: 5000 });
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

interface LinhaAg {
  id: string;
  status: string;
  cliente_nome: string;
  observacao: string | null;
  profissional_id: string;
  inicio: Date;
  fim: Date;
  preco_centavos: number;
  remarcado_de_id: string | null;
  motivo_cancelamento: string | null;
}

interface LinhaAgCifrada
  extends Omit<LinhaAg, "cliente_nome" | "observacao" | "motivo_cancelamento"> {
  cliente_nome: Buffer;
  observacao: Buffer | null;
  motivo_cancelamento: Buffer | null;
}

/** As linhas como dono, com nome, observação e motivo DECIFRADOS (no banco ficam cifrados). */
async function agendamentosNoBanco(empresa: EmpresaId): Promise<LinhaAg[]> {
  const cifrador = await prepararCifra(empresa);
  const linhas = await comoDono(a.dono, empresa, async (c) => {
    const r = await c.query<LinhaAgCifrada>(
      `SELECT id, status, cliente_nome, observacao, profissional_id, lower(periodo) AS inicio,
              upper(periodo) AS fim, preco_centavos, remarcado_de_id, motivo_cancelamento
         FROM public.agendamentos ORDER BY lower(periodo), criado_em`,
    );
    return r.rows;
  });
  return linhas.map((l) => ({
    ...l,
    cliente_nome: cifrador.decifrar("agendamentos.cliente_nome", l.cliente_nome),
    observacao:
      l.observacao === null ? null : cifrador.decifrar("agendamentos.observacao", l.observacao),
    motivo_cancelamento:
      l.motivo_cancelamento === null
        ? null
        : cifrador.decifrar("agendamentos.motivo_cancelamento", l.motivo_cancelamento),
  }));
}

async function auditoriaAgenda(empresa: EmpresaId, tabela: string) {
  return comoDono(a.dono, empresa, async (c) => {
    const r = await c.query<{ acao: string; ator_id: string | null }>(
      "SELECT acao, ator_id FROM public.auditoria WHERE tabela = $1 ORDER BY id",
      [tabela],
    );
    return r.rows;
  });
}

async function antecedenciaNoBanco(empresa: EmpresaId): Promise<number> {
  return comoDono(a.dono, empresa, async (c) => {
    const r = await c.query<{ antecedencia_min: number }>(
      "SELECT antecedencia_min FROM public.empresas",
    );
    return r.rows[0]?.antecedencia_min ?? -1;
  });
}

/** Instantes (ISO) oferecidos como botões de opção na página. */
function horariosDaPagina(corpo: string): string[] {
  return [...corpo.matchAll(/name="inicio" value="([^"]+)"/g)].map((m) => m[1] ?? "");
}

const PAGINAS_SEM_SCRIPT = (corpo: string) => {
  expect(corpo).not.toMatch(/<script|javascript:|\son[a-z]+=|\sstyle=/i);
};

function urlNovo(prof: string, serv: string, dia: string): string {
  return `/painel/agenda/novo?profissional=${prof}&servico=${serv}&data=${dia}`;
}

/** Marca pelo painel e devolve o id do agendamento criado. */
async function marcarPeloPainel(
  s: ServidorDeTeste,
  dia: string,
  hora: string,
  cliente = "Maria",
  observacao = "",
): Promise<string> {
  const r = await postarLogado(s, "/painel/agenda/novo", {
    profissional: juA,
    servico: corteA,
    data: dia,
    inicio: sp(dia, hora).toISOString(),
    cliente,
    observacao,
  });
  expect(r.statusCode).toBe(303);
  const id = /\/painel\/agenda\/([0-9a-f-]{36})\?ok=marcado/.exec(String(r.headers.location))?.[1];
  expect(id).toBeDefined();
  return id ?? "";
}

describe("G1: acesso", () => {
  it("funcionário recebe 403 em todas as rotas novas; nada muda", async () => {
    const dia = diaDeHoje(3);
    const id = await inserirAgendamento(ag, {
      empresa: empA,
      profissional: juA,
      servico: corteA,
      inicio: sp(dia, "10:00"),
      fim: sp(dia, "10:30"),
      cliente: "Cliente Secreto",
    });
    const s = await comoFuncionario();
    const antes = JSON.stringify(await agendamentosNoBanco(empA));
    const antecedencia = await antecedenciaNoBanco(empA);
    for (const url of [
      "/painel/agenda",
      "/painel/agenda/novo",
      urlNovo(juA, corteA, dia),
      "/painel/agenda/regras",
      `/painel/agenda/${id}`,
      `/painel/agenda/${id}/cancelar`,
      `/painel/agenda/${id}/remarcar`,
    ]) {
      const r = await obter(s, url);
      expect(r.statusCode, url).toBe(403);
      expect(r.body, url).not.toContain("Cliente Secreto");
    }
    for (const [url, corpo] of [
      ["/painel/agenda/novo", { profissional: juA, servico: corteA, cliente: "X" }],
      [`/painel/agenda/${id}/cancelar`, { motivo: "x" }],
      [
        `/painel/agenda/${id}/remarcar`,
        { profissional: juA, inicio: sp(dia, "11:00").toISOString() },
      ],
      ["/painel/agenda/regras", { antecedencia: "0" }],
    ] as const) {
      const r = await postarLogado(s, url, { ...corpo });
      expect(r.statusCode, url).toBe(403);
    }
    expect(JSON.stringify(await agendamentosNoBanco(empA))).toBe(antes);
    expect(await antecedenciaNoBanco(empA)).toBe(antecedencia);
  });

  it("o funcionário continua vendo 'Sua agenda (em breve)' e nenhum link novo", async () => {
    const s = await comoFuncionario();
    const r = await obter(s, "/painel");
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("Sua agenda (em breve)");
    expect(r.body).not.toContain("/painel/agenda");
    expect(r.body).not.toContain("/painel/profissionais");
  });

  it("o dono vê Agenda e Profissionais na navegação e o atalho no início", async () => {
    const s = await comoDonoA();
    const r = await obter(s, "/painel");
    for (const [rota, rotulo] of [
      ["/painel/agenda", "Agenda"],
      ["/painel/profissionais", "Profissionais"],
    ] as const) {
      expect(r.body).toContain(`<a class="ax-cab-link" href="${rota}">${rotulo}</a>`);
    }
    expect(r.body).toContain('<a href="/painel/agenda">Agenda</a>');
  });

  it("sem sessão vai para /entrar; admin sem empresa vai para /admin", async () => {
    const id = "0198f6a0-0000-7000-8000-0000000000aa";
    const urls = [
      "/painel/agenda",
      "/painel/agenda/novo",
      "/painel/agenda/regras",
      `/painel/agenda/${id}`,
      `/painel/agenda/${id}/cancelar`,
      `/painel/agenda/${id}/remarcar`,
    ];
    const anonimo = novoNavegador(a.s);
    for (const url of urls) {
      const r = await obter(anonimo, url);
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
    const p = await postarLogado(s, "/painel/agenda/novo", { cliente: "X" });
    expect(p.statusCode).toBe(303);
    expect(p.headers.location).toBe("/admin");
    expect(await agendamentosNoBanco(empA)).toEqual([]);
  });

  it("POST sem _csrf é recusado em todas as rotas de escrita", async () => {
    const dia = diaDeHoje(3);
    const id = await inserirAgendamento(ag, {
      empresa: empA,
      profissional: juA,
      servico: corteA,
      inicio: sp(dia, "10:00"),
      fim: sp(dia, "10:30"),
    });
    const s = await comoDonoA();
    const antes = JSON.stringify(await agendamentosNoBanco(empA));
    for (const [url, corpo] of [
      [
        "/painel/agenda/novo",
        {
          profissional: juA,
          servico: corteA,
          data: dia,
          inicio: sp(dia, "11:00").toISOString(),
          cliente: "X",
        },
      ],
      [`/painel/agenda/${id}/cancelar`, { motivo: "x" }],
      [
        `/painel/agenda/${id}/remarcar`,
        { profissional: juA, inicio: sp(dia, "11:00").toISOString() },
      ],
      ["/painel/agenda/regras", { antecedencia: "0" }],
    ] as const) {
      const r = await postarForm(s, url, { ...corpo });
      expect(r.statusCode, url).toBe(403);
    }
    expect(JSON.stringify(await agendamentosNoBanco(empA))).toBe(antes);
    expect(await antecedenciaNoBanco(empA)).toBe(60);
  });
});

describe("G2: marcar e ver o dia", () => {
  it("passo 1 sem horários mostra só o formulário; com os três campos mostra botões de opção", async () => {
    const dia = diaDeHoje(3);
    const s = await comoDonoA();
    const passo1 = await obter(s, "/painel/agenda/novo");
    expect(passo1.statusCode).toBe(200);
    expect(passo1.body).toContain('method="get"');
    expect(horariosDaPagina(passo1.body)).toEqual([]);
    PAGINAS_SEM_SCRIPT(passo1.body);

    const passo2 = await obter(s, urlNovo(juA, corteA, dia));
    expect(passo2.statusCode).toBe(200);
    const horarios = horariosDaPagina(passo2.body);
    expect(horarios).toContain(sp(dia, "09:00").toISOString());
    expect(horarios).toContain(sp(dia, "17:30").toISOString());
    expect(horarios).not.toContain(sp(dia, "17:45").toISOString());
    expect(horarios).not.toContain(sp(dia, "12:00").toISOString());
    expect(passo2.body).toContain('type="radio"');
    expect(passo2.body).toContain('name="cliente"');
    expect(passo2.body).toContain('name="observacao"');
    PAGINAS_SEM_SCRIPT(passo2.body);
  });

  it("dia sem horários livres mostra a mensagem clara", async () => {
    const dia = diaDeHoje(3);
    await inserirBloqueio(ag, {
      empresa: empA,
      profissional: juA,
      inicio: sp(dia, "00:00"),
      fim: sp(diaDeHoje(4), "00:00"),
    });
    const s = await comoDonoA();
    const r = await obter(s, urlNovo(juA, corteA, dia));
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("Nenhum horário livre neste dia");
    expect(horariosDaPagina(r.body)).toEqual([]);
  });

  it("fluxo completo: criar profissional, marcar, ver no dia, remarcar, cancelar e ver o histórico", async () => {
    const dia = diaDeHoje(3);
    const dia2 = diaDeHoje(4);
    const s = await comoDonoA();

    // Criar profissional pelo painel (todos os serviços ativos já vêm marcados).
    const criado = await postarLogado(s, "/painel/profissionais/novo", {
      nome: "Carla",
      servico: corteA,
    });
    expect(criado.statusCode).toBe(303);
    const carla = await comoDono(a.dono, empA, async (c) => {
      const r = await c.query<{ id: string }>(
        "SELECT id FROM public.profissionais WHERE nome = 'Carla'",
      );
      return r.rows[0]?.id ?? "";
    });

    // Marcar com a Carla.
    const novo = await postarLogado(s, "/painel/agenda/novo", {
      profissional: carla,
      servico: corteA,
      data: dia,
      inicio: sp(dia, "10:00").toISOString(),
      cliente: "Maria Souza",
      observacao: "Alergia a amônia",
    });
    expect(novo.statusCode).toBe(303);
    const id =
      /\/painel\/agenda\/([0-9a-f-]{36})\?ok=marcado/.exec(String(novo.headers.location))?.[1] ??
      "";
    expect(id).not.toBe("");
    const [marcado] = await agendamentosNoBanco(empA);
    expect(marcado).toMatchObject({
      status: "confirmado",
      cliente_nome: "Maria Souza",
      observacao: "Alergia a amônia",
      preco_centavos: 5000,
      profissional_id: carla,
    });
    expect(marcado?.inicio.toISOString()).toBe(sp(dia, "10:00").toISOString());
    expect(marcado?.fim.toISOString()).toBe(sp(dia, "10:30").toISOString());

    // Ver no dia.
    const naAgenda = await obter(s, `/painel/agenda?data=${dia}`);
    expect(naAgenda.statusCode).toBe(200);
    expect(naAgenda.body).toContain("Carla");
    expect(naAgenda.body).toContain("Maria Souza");
    expect(naAgenda.body).toContain("Corte");
    expect(naAgenda.body).toContain("10:00 às 10:30");
    expect(naAgenda.body).toContain("Confirmado");
    expect(naAgenda.body).toContain(`/painel/agenda/${id}`);
    PAGINAS_SEM_SCRIPT(naAgenda.body);

    // Detalhe com ok=marcado.
    const detalhe = await obter(s, `/painel/agenda/${id}?ok=marcado`);
    expect(detalhe.statusCode).toBe(200);
    expect(detalhe.body).toContain("Horário marcado.");
    expect(detalhe.body).toContain("Alergia a amônia");
    expect(detalhe.body).toContain("R$ 50,00");
    expect(detalhe.body).toContain(`/painel/agenda/${id}/remarcar`);
    expect(detalhe.body).toContain(`/painel/agenda/${id}/cancelar`);

    // Remarcar para o dia seguinte, com a Ju.
    const telaRemarcar = await obter(
      s,
      `/painel/agenda/${id}/remarcar?profissional=${juA}&data=${dia2}`,
    );
    expect(telaRemarcar.statusCode).toBe(200);
    expect(horariosDaPagina(telaRemarcar.body)).toContain(sp(dia2, "15:00").toISOString());
    const remarcado = await postarLogado(s, `/painel/agenda/${id}/remarcar`, {
      profissional: juA,
      data: dia2,
      inicio: sp(dia2, "15:00").toISOString(),
    });
    expect(remarcado.statusCode).toBe(303);
    const idNovo =
      /\/painel\/agenda\/([0-9a-f-]{36})\?ok=remarcado/.exec(
        String(remarcado.headers.location),
      )?.[1] ?? "";
    expect(idNovo).not.toBe("");
    const linhas = await agendamentosNoBanco(empA);
    expect(linhas.map((l) => l.status)).toEqual(["remarcado", "confirmado"]);
    expect(linhas[1]).toMatchObject({
      cliente_nome: "Maria Souza",
      preco_centavos: 5000,
      remarcado_de_id: id,
      profissional_id: juA,
    });

    // O antigo mostra "remarcado para"; o novo mostra "remarcado de".
    const antigo = await obter(s, `/painel/agenda/${id}`);
    expect(antigo.body).toContain("Remarcado para");
    expect(antigo.body).toContain(`/painel/agenda/${idNovo}`);
    expect(antigo.body).not.toContain(`/painel/agenda/${id}/cancelar`);
    const novoDetalhe = await obter(s, `/painel/agenda/${idNovo}?ok=remarcado`);
    expect(novoDetalhe.body).toContain("Remarcado de");
    expect(novoDetalhe.body).toContain(`/painel/agenda/${id}`);

    // Cancelar com motivo, pela página de confirmação.
    const confirmar = await obter(s, `/painel/agenda/${idNovo}/cancelar`);
    expect(confirmar.statusCode).toBe(200);
    expect(confirmar.body).toContain("Sim, cancelar o horário");
    const cancelado = await postarLogado(s, `/painel/agenda/${idNovo}/cancelar`, {
      visto: "confirmado",
      motivo: "Cliente viajou",
    });
    expect(cancelado.statusCode).toBe(303);
    expect(cancelado.headers.location).toBe(`/painel/agenda/${idNovo}?ok=cancelado`);
    const depois = await agendamentosNoBanco(empA);
    expect(depois.map((l) => l.status)).toEqual(["remarcado", "cancelado"]);
    expect(depois[1]?.motivo_cancelamento).toBe("Cliente viajou");

    // Histórico do cancelado.
    const hist = await obter(s, `/painel/agenda/${idNovo}`);
    expect(hist.body).toContain("Cancelado");
    expect(hist.body).toContain("Cliente viajou");
    expect(hist.body).toContain("Horário marcado em");
    expect(hist.body).toContain("Horário cancelado em");
    expect(hist.body).toContain("por você");
    expect(hist.body).not.toContain(`/painel/agenda/${idNovo}/cancelar`);
    PAGINAS_SEM_SCRIPT(hist.body);
    expect(await paresSobrepostos(ag, empA)).toBe(0);

    // Cancelado e remarcado só aparecem com o filtro.
    const diaSeguinte = await obter(s, `/painel/agenda?data=${dia2}`);
    expect(diaSeguinte.body).not.toContain("Maria Souza");
    const comEncerrados = await obter(s, `/painel/agenda?data=${dia2}&cancelados=1`);
    expect(comEncerrados.body).toContain("Maria Souza");
    expect(comEncerrados.body).toContain("Cancelado");
    const antigoNoDia = await obter(s, `/painel/agenda?data=${dia}&cancelados=1`);
    expect(antigoNoDia.body).toContain("Remarcado");
  });

  it("a agenda do dia mostra compromisso como 'Compromisso: título', filtra por profissional e tem os links de dia", async () => {
    const dia = diaDeHoje(3);
    const carla = await semearProfissional(ag, empA, { nome: "Carla", servicos: [corteA] });
    await inserirBloqueio(ag, {
      empresa: empA,
      profissional: juA,
      inicio: sp(dia, "14:00"),
      fim: sp(dia, "15:00"),
      titulo: "Dentista",
    });
    await inserirAgendamento(ag, {
      empresa: empA,
      profissional: carla,
      servico: corteA,
      inicio: sp(dia, "09:00"),
      fim: sp(dia, "09:30"),
      cliente: "Cliente da Carla",
    });
    const s = await comoDonoA();
    const tudo = await obter(s, `/painel/agenda?data=${dia}`);
    expect(tudo.body).toContain("Compromisso: Dentista");
    expect(tudo.body).toContain("14:00 às 15:00");
    expect(tudo.body).toContain("Cliente da Carla");
    expect(tudo.body).toContain(`data=${diaDeHoje(2)}`);
    expect(tudo.body).toContain(`data=${diaDeHoje(4)}`);
    expect(tudo.body).toContain("Dia anterior");
    expect(tudo.body).toContain("Próximo dia");
    expect(tudo.body).toContain("Marcar horário");
    const soJu = await obter(s, `/painel/agenda?data=${dia}&profissional=${juA}`);
    expect(soJu.body).toContain("Compromisso: Dentista");
    expect(soJu.body).not.toContain("Cliente da Carla");
    // Sem data: hoje; data inválida: hoje.
    expect((await obter(s, "/painel/agenda")).statusCode).toBe(200);
    expect((await obter(s, "/painel/agenda?data=2027-02-30")).statusCode).toBe(200);
  });

  it("horário ocupado na hora de enviar: 409 com a lista atualizada e a mensagem", async () => {
    const dia = diaDeHoje(3);
    const s = await comoDonoA();
    const antes = await obter(s, urlNovo(juA, corteA, dia));
    expect(horariosDaPagina(antes.body)).toContain(sp(dia, "10:00").toISOString());
    // Outra pessoa ocupa o horário depois de a tela ser aberta.
    await inserirAgendamento(ag, {
      empresa: empA,
      profissional: juA,
      servico: corteA,
      inicio: sp(dia, "10:00"),
      fim: sp(dia, "10:30"),
      cliente: "Outro Cliente",
    });
    const r = await postarLogado(s, "/painel/agenda/novo", {
      profissional: juA,
      servico: corteA,
      data: dia,
      inicio: sp(dia, "10:00").toISOString(),
      cliente: "Maria",
    });
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain("Esse horário acabou de ser ocupado. Escolha outro.");
    const lista = horariosDaPagina(r.body);
    expect(lista.length).toBeGreaterThan(0);
    expect(lista).not.toContain(sp(dia, "10:00").toISOString());
    expect(lista).toContain(sp(dia, "10:30").toISOString());
    expect(await agendamentosNoBanco(empA)).toHaveLength(1);
    expect(await paresSobrepostos(ag, empA)).toBe(0);
  });

  it("outros motivos têm mensagem simples; dados ruins dão 400 sem gravar", async () => {
    const dia = diaDeHoje(3);
    const s = await comoDonoA();
    const base = { profissional: juA, servico: corteA, data: dia, cliente: "Maria" };
    // Fora do funcionamento (07:00).
    const cedo = await postarLogado(s, "/painel/agenda/novo", {
      ...base,
      inicio: sp(dia, "07:00").toISOString(),
    });
    expect(cedo.statusCode).toBe(409);
    expect(cedo.body).toContain("fora do funcionamento");
    // Além dos 180 dias.
    const longe = diaDeHoje(400);
    const alem = await postarLogado(s, "/painel/agenda/novo", {
      ...base,
      data: longe,
      inicio: sp(longe, "10:00").toISOString(),
    });
    expect(alem.statusCode).toBe(409);
    expect(alem.body).toContain("180 dias");
    // Horário que passou.
    const ontem = diaDeHoje(-2);
    const passado = await postarLogado(s, "/painel/agenda/novo", {
      ...base,
      data: ontem,
      inicio: sp(ontem, "10:00").toISOString(),
    });
    expect(passado.statusCode).toBe(409);
    expect(passado.body).toContain("já passou");
    // Instante em formato estranho e nome em branco.
    const estranho = await postarLogado(s, "/painel/agenda/novo", { ...base, inicio: "amanhã" });
    expect(estranho.statusCode).toBe(400);
    expect(estranho.body).toContain("Escolha um dos horários livres.");
    const semNome = await postarLogado(s, "/painel/agenda/novo", {
      ...base,
      cliente: "   ",
      inicio: sp(dia, "10:00").toISOString(),
    });
    expect(semNome.statusCode).toBe(400);
    expect(semNome.body).toContain("Informe o nome do cliente.");
    expect(await agendamentosNoBanco(empA)).toEqual([]);
  });

  it("profissional que não faz o serviço: mensagem e nenhuma marcação", async () => {
    const barba = await semearServico(ag, empA, { nome: "Barba" });
    const dia = diaDeHoje(3);
    const s = await comoDonoA();
    const tela = await obter(s, urlNovo(juA, barba, dia));
    expect(tela.body).toContain("não faz esse serviço");
    expect(horariosDaPagina(tela.body)).toEqual([]);
    const r = await postarLogado(s, "/painel/agenda/novo", {
      profissional: juA,
      servico: barba,
      data: dia,
      inicio: sp(dia, "10:00").toISOString(),
      cliente: "Maria",
    });
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain("não faz esse serviço");
    expect(await agendamentosNoBanco(empA)).toEqual([]);
  });
});

describe("G3: isolamento, escape e auditoria", () => {
  it("profissional ou serviço de outra empresa: 404 e nada gravado; empresa_id forjado não tem efeito", async () => {
    const dia = diaDeHoje(3);
    const servicoB = await semearServico(ag, empB, { nome: "Alinhamento" });
    const profB = await semearProfissional(ag, empB, { nome: "Beto", servicos: [servicoB] });
    const s = await comoDonoA();
    for (const [prof, serv] of [
      [profB, corteA],
      [juA, servicoB],
      [profB, servicoB],
    ] as const) {
      const r = await postarLogado(s, "/painel/agenda/novo", {
        empresa_id: empB,
        profissional: prof,
        servico: serv,
        data: dia,
        inicio: sp(dia, "10:00").toISOString(),
        cliente: "Maria",
      });
      expect(r.statusCode).toBe(404);
    }
    expect(await agendamentosNoBanco(empA)).toEqual([]);
    expect(await agendamentosNoBanco(empB)).toEqual([]);
    // Filtro por profissional de B na agenda.
    expect((await obter(s, `/painel/agenda?profissional=${profB}`)).statusCode).toBe(404);
    // Com empresa_id forjado, mas ids certos: grava na empresa A.
    const ok = await postarLogado(s, "/painel/agenda/novo", {
      empresa_id: empB,
      profissional: juA,
      servico: corteA,
      data: dia,
      inicio: sp(dia, "10:00").toISOString(),
      cliente: "Maria",
    });
    expect(ok.statusCode).toBe(303);
    expect(await agendamentosNoBanco(empA)).toHaveLength(1);
    expect(await agendamentosNoBanco(empB)).toEqual([]);
  });

  it("agendamento de B: 404 em ver, cancelar e remarcar; nada muda", async () => {
    const dia = diaDeHoje(3);
    const servicoB = await semearServico(ag, empB, { nome: "Alinhamento" });
    const profB = await semearProfissional(ag, empB, { nome: "Beto", servicos: [servicoB] });
    const idB = await inserirAgendamento(ag, {
      empresa: empB,
      profissional: profB,
      servico: servicoB,
      inicio: sp(dia, "10:00"),
      fim: sp(dia, "10:30"),
      cliente: "Cliente do Beto",
    });
    const s = await comoDonoA();
    const antes = JSON.stringify([
      await agendamentosNoBanco(empA),
      await agendamentosNoBanco(empB),
    ]);
    for (const url of [
      `/painel/agenda/${idB}`,
      `/painel/agenda/${idB}/cancelar`,
      `/painel/agenda/${idB}/remarcar`,
    ]) {
      const r = await obter(s, url);
      expect(r.statusCode, url).toBe(404);
      expect(r.body, url).not.toContain("Cliente do Beto");
    }
    for (const [url, corpo] of [
      [`/painel/agenda/${idB}/cancelar`, { motivo: "invadido" }],
      [
        `/painel/agenda/${idB}/remarcar`,
        { profissional: juA, inicio: sp(dia, "11:00").toISOString() },
      ],
      [
        `/painel/agenda/${idB}/remarcar`,
        { profissional: profB, inicio: sp(dia, "11:00").toISOString() },
      ],
    ] as const) {
      const r = await postarLogado(s, url, { ...corpo });
      expect(r.statusCode, url).toBe(404);
    }
    for (const ruim of ["1", "../admin", "00000000-0000-0000-0000-000000000000"]) {
      expect((await obter(s, `/painel/agenda/${encodeURIComponent(ruim)}`)).statusCode).toBe(404);
    }
    // A agenda de A não mostra nada de B.
    const agenda = await obter(s, `/painel/agenda?data=${dia}`);
    expect(agenda.body).not.toContain("Cliente do Beto");
    expect(JSON.stringify([await agendamentosNoBanco(empA), await agendamentosNoBanco(empB)])).toBe(
      antes,
    );
  });

  it("HTML digitado no cliente, na observação, no nome do profissional e no motivo sai escapado", async () => {
    const dia = diaDeHoje(3);
    const perigoso = await semearProfissional(ag, empA, {
      nome: "<b>Profissional</b>",
      servicos: [corteA],
    });
    const s = await comoDonoA();
    const r = await postarLogado(s, "/painel/agenda/novo", {
      profissional: perigoso,
      servico: corteA,
      data: dia,
      inicio: sp(dia, "10:00").toISOString(),
      cliente: "<script>alert(1)</script>",
      observacao: "<i>obs</i> & mais",
    });
    expect(r.statusCode).toBe(303);
    const id = /\/painel\/agenda\/([0-9a-f-]{36})/.exec(String(r.headers.location))?.[1] ?? "";
    const confirmar = await obter(s, `/painel/agenda/${id}/cancelar`);
    expect(confirmar.statusCode).toBe(200);
    expect(confirmar.body).not.toContain("<script");
    expect(confirmar.body).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    const motivo = await postarLogado(s, `/painel/agenda/${id}/cancelar`, {
      visto: "confirmado",
      motivo: "<u>motivo</u>",
    });
    expect(motivo.statusCode).toBe(303);
    for (const url of [
      `/painel/agenda?data=${dia}&cancelados=1`,
      `/painel/agenda/${id}`,
      urlNovo(perigoso, corteA, dia),
    ]) {
      const tela = await obter(s, url);
      expect(tela.statusCode, url).toBe(200);
      expect(tela.body, url).not.toContain("<script");
      expect(tela.body, url).not.toContain("<b>Profissional");
      expect(tela.body, url).not.toContain("<i>obs");
      expect(tela.body, url).not.toContain("<u>motivo");
      expect(tela.body, url).not.toMatch(/\son[a-z]+=|\sstyle=|javascript:/i);
    }
    const detalhe = await obter(s, `/painel/agenda/${id}`);
    expect(detalhe.body).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(detalhe.body).toContain("&lt;i&gt;obs&lt;/i&gt; &amp; mais");
    expect(detalhe.body).toContain("&lt;b&gt;Profissional&lt;/b&gt;");
    expect(detalhe.body).toContain("&lt;u&gt;motivo&lt;/u&gt;");
  });

  it("a auditoria registra o dono como ator", async () => {
    const dia = diaDeHoje(3);
    const s = await comoDonoA();
    const id = await marcarPeloPainel(s, dia, "10:00");
    await postarLogado(s, `/painel/agenda/${id}/remarcar`, {
      profissional: juA,
      data: dia,
      inicio: sp(dia, "11:00").toISOString(),
    });
    const [, novo] = await agendamentosNoBanco(empA);
    await postarLogado(s, `/painel/agenda/${novo?.id}/cancelar`, { visto: "confirmado" });
    const auditoria = await auditoriaAgenda(empA, "agendamentos");
    expect(auditoria.map((l) => l.acao)).toEqual(["inserir", "alterar", "inserir", "alterar"]);
    expect(auditoria.every((l) => l.ator_id === contaDono)).toBe(true);
  });

  it("administrador atuando: o ator da auditoria é o administrador", async () => {
    const adm = await contaComSenha(a.dono, {
      email: "adm@ax.test",
      papel: "admin_axiordos",
      nome: "Admin",
    });
    const dia = diaDeHoje(3);
    const s = await entrarComo("adm@ax.test");
    expect((await postarLogado(s, "/admin/atuar", { empresa_id: empA })).statusCode).toBe(303);
    const id = await marcarPeloPainel(s, dia, "10:00");
    expect(
      (await postarLogado(s, `/painel/agenda/${id}/cancelar`, { visto: "confirmado" })).statusCode,
    ).toBe(303);
    const auditoria = await auditoriaAgenda(empA, "agendamentos");
    expect(auditoria).toHaveLength(2);
    expect(auditoria.every((l) => l.ator_id === adm)).toBe(true);
    const detalhe = await obter(s, `/painel/agenda/${id}`);
    expect(detalhe.body).toContain("por você");
    // O dono vê a mesma história, feita por "outra pessoa da equipe".
    const dono = await comoDonoA();
    expect((await obter(dono, `/painel/agenda/${id}`)).body).toContain(
      "por outra pessoa da equipe",
    );
  });
});

describe("G4: cancelar e remarcar, casos de borda", () => {
  it("cancelar duas vezes: o segundo dá 409; a página de confirmação de um cancelado também", async () => {
    const dia = diaDeHoje(3);
    const s = await comoDonoA();
    const id = await marcarPeloPainel(s, dia, "10:00");
    expect(
      (await postarLogado(s, `/painel/agenda/${id}/cancelar`, { visto: "confirmado", motivo: "a" }))
        .statusCode,
    ).toBe(303);
    const de_novo = await postarLogado(s, `/painel/agenda/${id}/cancelar`, {
      visto: "confirmado",
      motivo: "b",
    });
    expect(de_novo.statusCode).toBe(409);
    expect(de_novo.body).toContain("já foi alterado");
    const tela = await obter(s, `/painel/agenda/${id}/cancelar`);
    expect(tela.statusCode).toBe(409);
    expect((await agendamentosNoBanco(empA))[0]?.motivo_cancelamento).toBe("a");
  });

  it("motivo longo demais dá 400 e não cancela", async () => {
    const dia = diaDeHoje(3);
    const s = await comoDonoA();
    const id = await marcarPeloPainel(s, dia, "10:00");
    const r = await postarLogado(s, `/painel/agenda/${id}/cancelar`, {
      visto: "confirmado",
      motivo: "x".repeat(501),
    });
    expect(r.statusCode).toBe(400);
    expect((await agendamentosNoBanco(empA))[0]?.status).toBe("confirmado");
  });

  it("remarcar um horário que já foi cancelado: 409 com mensagem, nada novo é criado", async () => {
    const dia = diaDeHoje(3);
    const s = await comoDonoA();
    const id = await marcarPeloPainel(s, dia, "10:00");
    // A tela de remarcar foi aberta; antes de enviar, outra pessoa cancelou.
    const tela = await obter(s, `/painel/agenda/${id}/remarcar`);
    expect(tela.statusCode).toBe(200);
    await postarLogado(s, `/painel/agenda/${id}/cancelar`, { visto: "confirmado" });
    const r = await postarLogado(s, `/painel/agenda/${id}/remarcar`, {
      profissional: juA,
      data: dia,
      inicio: sp(dia, "11:00").toISOString(),
    });
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain("já foi alterado");
    expect(await agendamentosNoBanco(empA)).toHaveLength(1);
    expect((await obter(s, `/painel/agenda/${id}/remarcar`)).statusCode).toBe(409);
  });

  it("remarcar para horário ocupado: 409 com a lista atualizada; o horário antigo continua", async () => {
    const dia = diaDeHoje(3);
    const s = await comoDonoA();
    const id = await marcarPeloPainel(s, dia, "10:00");
    await inserirAgendamento(ag, {
      empresa: empA,
      profissional: juA,
      servico: corteA,
      inicio: sp(dia, "11:00"),
      fim: sp(dia, "11:30"),
    });
    const r = await postarLogado(s, `/painel/agenda/${id}/remarcar`, {
      profissional: juA,
      data: dia,
      inicio: sp(dia, "11:00").toISOString(),
    });
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain("Esse horário acabou de ser ocupado. Escolha outro.");
    const lista = horariosDaPagina(r.body);
    expect(lista).not.toContain(sp(dia, "11:00").toISOString());
    // O próprio horário atual é oferecido (o agendamento é ignorado na conta).
    expect(lista).toContain(sp(dia, "10:00").toISOString());
    const linhas = await agendamentosNoBanco(empA);
    expect(linhas.map((l) => l.status)).toEqual(["confirmado", "confirmado"]);
  });

  it("remarcar para outro profissional exige que ele faça o serviço", async () => {
    const dia = diaDeHoje(3);
    const barba = await semearServico(ag, empA, { nome: "Barba" });
    const sozinha = await semearProfissional(ag, empA, { nome: "Bia", servicos: [barba] });
    const s = await comoDonoA();
    const id = await marcarPeloPainel(s, dia, "10:00");
    const tela = await obter(
      s,
      `/painel/agenda/${id}/remarcar?profissional=${sozinha}&data=${dia}`,
    );
    expect(horariosDaPagina(tela.body)).toEqual([]);
    expect(tela.body).toContain("Nenhum horário livre neste dia");
    const r = await postarLogado(s, `/painel/agenda/${id}/remarcar`, {
      profissional: sozinha,
      data: dia,
      inicio: sp(dia, "11:00").toISOString(),
    });
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain("não faz esse serviço");
    expect((await agendamentosNoBanco(empA)).map((l) => l.status)).toEqual(["confirmado"]);
  });

  it("horário que já começou não oferece cancelar nem remarcar e o POST dá 409", async () => {
    const hoje = diaDeHoje(0);
    // 00:00 a 00:30 de hoje já começou (a menos que sejam 00:00 em ponto, quase impossível).
    const semana = await semearEmpresa(ag, {
      nome: "Madrugada",
      semana: {
        0: [["00:00", "23:59"]],
        1: [["00:00", "23:59"]],
        2: [["00:00", "23:59"]],
        3: [["00:00", "23:59"]],
        4: [["00:00", "23:59"]],
        5: [["00:00", "23:59"]],
        6: [["00:00", "23:59"]],
      },
    });
    const servico = await semearServico(ag, semana, { nome: "Corte" });
    const prof = await semearProfissional(ag, semana, { nome: "Noturna", servicos: [servico] });
    await contaComSenha(a.dono, { email: "noite@x.test", empresaId: semana, papel: "dono" });
    const id = await inserirAgendamento(ag, {
      empresa: semana,
      profissional: prof,
      servico,
      inicio: sp(hoje, "00:00"),
      fim: sp(hoje, "00:30"),
    });
    const s = await entrarComo("noite@x.test");
    const detalhe = await obter(s, `/painel/agenda/${id}`);
    expect(detalhe.statusCode).toBe(200);
    expect(detalhe.body).not.toContain(`/painel/agenda/${id}/cancelar`);
    expect(detalhe.body).not.toContain(`/painel/agenda/${id}/remarcar`);
    const r = await postarLogado(s, `/painel/agenda/${id}/cancelar`, { visto: "confirmado" });
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain("já começou");
    expect((await agendamentosNoBanco(semana))[0]?.status).toBe("confirmado");
  });
});

describe("G5: regras da agenda", () => {
  it("a tela mostra as opções e a atual; sem script", async () => {
    const s = await comoDonoA();
    const r = await obter(s, "/painel/agenda/regras");
    expect(r.statusCode).toBe(200);
    for (const minutos of [0, 15, 30, 60, 120, 240, 720, 1440, 2880]) {
      expect(r.body).toContain(`value="${minutos}"`);
    }
    expect(r.body).toMatch(/<option value="60" selected>1 hora<\/option>/);
    PAGINAS_SEM_SCRIPT(r.body);
  });

  it("trocar a antecedência funciona e aparece no cálculo dos horários livres", async () => {
    const amanha = diaDeHoje(1);
    const depois = diaDeHoje(3);
    const s = await comoDonoA();
    const cedo = sp(amanha, "09:00").toISOString();
    // Com 1 hora, amanhã às 09:00 está livre.
    expect(horariosDaPagina((await obter(s, urlNovo(juA, corteA, amanha))).body)).toContain(cedo);

    const r = await postarLogado(s, "/painel/agenda/regras", { antecedencia: "2880" });
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("/painel/agenda/regras?ok=regras");
    expect(await antecedenciaNoBanco(empA)).toBe(2880);
    expect((await obter(s, r.headers.location as string)).body).toContain("A regra foi salva.");

    // Com 48 horas, amanhã não tem nada; daqui a 3 dias continua tendo.
    const hoje48 = await obter(s, urlNovo(juA, corteA, amanha));
    expect(horariosDaPagina(hoje48.body)).toEqual([]);
    expect(hoje48.body).toContain("Nenhum horário livre neste dia");
    expect(horariosDaPagina((await obter(s, urlNovo(juA, corteA, depois))).body)).toContain(
      sp(depois, "09:00").toISOString(),
    );
    // E marcar amanhã dá a mensagem de antecedência, sem gravar.
    const recusa = await postarLogado(s, "/painel/agenda/novo", {
      profissional: juA,
      servico: corteA,
      data: amanha,
      inicio: cedo,
      cliente: "Maria",
    });
    expect(recusa.statusCode).toBe(409);
    expect(recusa.body).toContain("perto demais");
    expect(await agendamentosNoBanco(empA)).toEqual([]);

    // Voltar para sem antecedência.
    await postarLogado(s, "/painel/agenda/regras", { antecedencia: "0" });
    expect(await antecedenciaNoBanco(empA)).toBe(0);
    expect(horariosDaPagina((await obter(s, urlNovo(juA, corteA, amanha))).body)).toContain(cedo);
  });

  it("valor fora da lista dá 400 e não muda; antecedência de B não muda", async () => {
    const s = await comoDonoA();
    for (const ruim of ["7", "-1", "99999", "abc", ""]) {
      const r = await postarLogado(s, "/painel/agenda/regras", { antecedencia: ruim });
      expect(r.statusCode, ruim).toBe(400);
      expect(r.body).toContain("Escolha uma das opções da lista.");
    }
    expect(await antecedenciaNoBanco(empA)).toBe(60);
    await postarLogado(s, "/painel/agenda/regras", { antecedencia: "120", empresa_id: empB });
    expect(await antecedenciaNoBanco(empA)).toBe(120);
    expect(await antecedenciaNoBanco(empB)).toBe(60);
    const aud = await auditoriaAgenda(empA, "empresas");
    expect(aud.at(-1)?.ator_id).toBe(contaDono);
  });
});

describe("G6: texto com caractere de controle e horário fora da grade", () => {
  it("%00 no cliente, na observação e no motivo dá 400 com mensagem de campo e nada é gravado", async () => {
    const dia = diaDeHoje(3);
    const s = await comoDonoA();
    const base = {
      profissional: juA,
      servico: corteA,
      data: dia,
      inicio: sp(dia, "10:00").toISOString(),
      cliente: "Maria",
      observacao: "",
    };
    const cliente = await postarLogado(s, "/painel/agenda/novo", {
      ...base,
      cliente: "Ma\u0000ria",
    });
    expect(cliente.statusCode).toBe(400);
    expect(cliente.body).toContain("Use só letras, números e pontuação.");
    const obs = await postarLogado(s, "/painel/agenda/novo", { ...base, observacao: "a\u0000b" });
    expect(obs.statusCode).toBe(400);
    expect(obs.body).toContain("Use só letras, números e pontuação.");
    expect(await agendamentosNoBanco(empA)).toEqual([]);
    // Quebra de linha na observação continua valendo.
    const ok = await postarLogado(s, "/painel/agenda/novo", {
      ...base,
      observacao: "linha 1\nlinha 2",
    });
    expect(ok.statusCode).toBe(303);
    const [linha] = await agendamentosNoBanco(empA);
    expect(linha?.status).toBe("confirmado");
    const id = /\/painel\/agenda\/([0-9a-f-]{36})\?ok=marcado/.exec(
      String(ok.headers.location),
    )?.[1];
    const motivo = await postarLogado(s, `/painel/agenda/${id}/cancelar`, {
      visto: "confirmado",
      motivo: "x\u0000y",
    });
    expect(motivo.statusCode).toBe(400);
    expect(motivo.body).toContain("Use só letras, números e pontuação.");
    const [depois] = await agendamentosNoBanco(empA);
    expect(depois?.status).toBe("confirmado");
    expect(depois?.motivo_cancelamento).toBeNull();
  });

  it("documenta: horário fora da grade de 15 min (10:07), dentro do funcionamento, é aceito num POST manual", async () => {
    const dia = diaDeHoje(3);
    const s = await comoDonoA();
    const r = await postarLogado(s, "/painel/agenda/novo", {
      profissional: juA,
      servico: corteA,
      data: dia,
      inicio: sp(dia, "10:07").toISOString(),
      cliente: "Maria",
    });
    expect(r.statusCode).toBe(303);
    const linhas = await agendamentosNoBanco(empA);
    expect(linhas).toHaveLength(1);
    expect(linhas[0]?.inicio.toISOString()).toBe(sp(dia, "10:07").toISOString());
  });
});
