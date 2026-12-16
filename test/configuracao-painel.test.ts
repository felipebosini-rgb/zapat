import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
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
import { cifradoDeTeste, prepararCifra } from "./ajudantes/agenda.ts";
import { comoDono, criarEmpresa } from "./ajudantes/banco.ts";
import { obter, postarForm, type ServidorDeTeste } from "./ajudantes/web.ts";

let a: Ambiente;
let empA: EmpresaId;
let empB: EmpresaId;
let contaDonoA: string;

beforeAll(async () => {
  a = await abrirAmbiente();
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparBanco(a);
  empA = await criarEmpresa(a.dono, "Salão da Ju");
  empB = await criarEmpresa(a.dono, "Oficina do Beto");
  contaDonoA = await contaComSenha(a.dono, {
    email: "dono@a.test",
    empresaId: empA,
    papel: "dono",
    nome: "Dona Ju",
  });
  await contaComSenha(a.dono, {
    email: "dono@b.test",
    empresaId: empB,
    papel: "dono",
    nome: "Seu Beto",
  });
});

async function entrarComo(email: string): Promise<ServidorDeTeste> {
  const s = novoNavegador(a.s);
  await entrarComSucesso(s, email);
  return s;
}

const comoDonoA = () => entrarComo("dono@a.test");

async function comoFuncionario(): Promise<ServidorDeTeste> {
  await contaComSenha(a.dono, {
    email: "func@a.test",
    empresaId: empA,
    papel: "funcionario",
    nome: "Funcionária",
  });
  return entrarComo("func@a.test");
}

async function comoAdmin(): Promise<{ s: ServidorDeTeste; contaId: string }> {
  const contaId = await contaComSenha(a.dono, {
    email: "adm@ax.test",
    papel: "admin_axiordos",
    nome: "Admin",
  });
  return { s: await entrarComo("adm@ax.test"), contaId };
}

// ---- semeadura e leitura direta no banco (como dono, com o contexto da empresa) ----------------

async function semearServico(
  empresa: EmpresaId,
  nome: string,
  duracao = 30,
  preco = 5000,
  ativo = true,
): Promise<string> {
  return comoDono(a.dono, empresa, async (c) => {
    const r = await c.query<{ id: string }>(
      `INSERT INTO public.servicos (empresa_id, nome, duracao_min, preco_centavos, ativo)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [empresa, nome, duracao, preco, ativo],
    );
    return r.rows[0]?.id ?? "";
  });
}

async function semearHorario(empresa: EmpresaId, dia: number, ini: string, fim: string) {
  await comoDono(a.dono, empresa, (c) =>
    c.query(
      "INSERT INTO public.horarios_funcionamento (empresa_id, dia_semana, inicio, fim) VALUES ($1, $2, $3, $4)",
      [empresa, dia, ini, fim],
    ),
  );
}

async function servicosNoBanco(empresa: EmpresaId) {
  return comoDono(a.dono, empresa, async (c) => {
    const r = await c.query<{
      id: string;
      nome: string;
      descricao: string | null;
      duracao_min: number;
      preco_centavos: number;
      ativo: boolean;
      empresa_id: string;
    }>("SELECT * FROM public.servicos ORDER BY nome");
    return r.rows;
  });
}

async function horariosNoBanco(empresa: EmpresaId) {
  return comoDono(a.dono, empresa, async (c) => {
    const r = await c.query<{ dia: number; inicio: string; fim: string }>(
      `SELECT dia_semana AS dia, to_char(inicio, 'HH24:MI') AS inicio, to_char(fim, 'HH24:MI') AS fim
         FROM public.horarios_funcionamento ORDER BY dia_semana, inicio`,
    );
    return r.rows;
  });
}

async function empresaNoBanco(empresa: EmpresaId) {
  return comoDono(a.dono, empresa, async (c) => {
    const r = await c.query<{ nome: string; endereco: string | null; fuso_horario: string }>(
      "SELECT nome, endereco, fuso_horario FROM public.empresas",
    );
    return r.rows[0];
  });
}

async function auditoriaNoBanco(empresa: EmpresaId, tabela?: string) {
  return comoDono(a.dono, empresa, async (c) => {
    const r = await c.query<{
      tabela: string;
      acao: string;
      ator_id: string | null;
      registro_id: string | null;
      antes: Record<string, unknown> | null;
      depois: Record<string, unknown> | null;
    }>(
      `SELECT tabela, acao, ator_id, registro_id, antes, depois FROM public.auditoria
        WHERE ($1::text IS NULL OR tabela = $1) ORDER BY id`,
      [tabela ?? null],
    );
    return r.rows;
  });
}

/** Foto do banco inteiro de configuração das duas empresas, para provar que nada mudou. */
async function foto() {
  return JSON.stringify({
    a: [
      await empresaNoBanco(empA),
      await servicosNoBanco(empA),
      await horariosNoBanco(empA),
      (await auditoriaNoBanco(empA)).length,
    ],
    b: [
      await empresaNoBanco(empB),
      await servicosNoBanco(empB),
      await horariosNoBanco(empB),
      (await auditoriaNoBanco(empB)).length,
    ],
  });
}

const SEMANA_UTIL: Record<string, string> = {
  d1_1_ini: "09:00",
  d1_1_fim: "12:00",
  d1_2_ini: "13:00",
  d1_2_fim: "19:00",
};

describe("A1: funcionário recebe 403 em toda rota de configuração", () => {
  it("GET e POST de empresa, serviços e horários: 403, nada muda", async () => {
    const id = await semearServico(empA, "Corte");
    await semearHorario(empA, 1, "09:00", "12:00");
    const s = await comoFuncionario();
    const antes = await foto();

    const gets = [
      "/painel/empresa",
      "/painel/servicos",
      "/painel/servicos/novo",
      `/painel/servicos/${id}`,
      "/painel/horarios",
    ];
    for (const url of gets) {
      const r = await obter(s, url);
      expect(r.statusCode, url).toBe(403);
      expect(r.body, url).toContain("Acesso negado");
      expect(r.body, url).not.toContain("Corte");
    }

    const posts: Array<[string, Record<string, string>]> = [
      ["/painel/empresa", { nome: "Invadida", endereco: "x", fuso: "America/Manaus" }],
      ["/painel/servicos/novo", { nome: "Intruso", descricao: "", duracao: "30", preco: "10,00" }],
      [
        `/painel/servicos/${id}`,
        { nome: "Renomeado", descricao: "", duracao: "30", preco: "10,00" },
      ],
      [`/painel/servicos/${id}/desativar`, {}],
      [`/painel/servicos/${id}/reativar`, {}],
      ["/painel/horarios", SEMANA_UTIL],
    ];
    for (const [url, campos] of posts) {
      // postarLogado manda um _csrf válido: o 403 vem do papel, não do CSRF.
      const r = await postarLogado(s, url, campos);
      expect(r.statusCode, url).toBe(403);
      expect(r.body, url).toContain("Acesso negado");
      expect(r.body, url).not.toContain("Formulário expirado");
    }
    expect(await foto()).toBe(antes);
  });

  it("o painel do funcionário não mostra links de configuração", async () => {
    const s = await comoFuncionario();
    const r = await obter(s, "/painel");
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toContain("/painel/servicos");
    expect(r.body).not.toContain("/painel/horarios");
    expect(r.body).not.toContain("/painel/empresa");
  });

  it("sem sessão vai para /entrar; admin sem empresa em atuação vai para /admin", async () => {
    const anonimo = novoNavegador(a.s);
    for (const url of ["/painel/empresa", "/painel/servicos", "/painel/horarios"]) {
      const r = await obter(anonimo, url);
      expect(r.statusCode, url).toBe(303);
      expect(r.headers.location).toBe("/entrar");
    }
    const { s } = await comoAdmin();
    for (const url of [
      "/painel/empresa",
      "/painel/servicos",
      "/painel/servicos/novo",
      "/painel/horarios",
    ]) {
      const r = await obter(s, url);
      expect(r.statusCode, url).toBe(303);
      expect(r.headers.location).toBe("/admin");
    }
    const p = await postarLogado(s, "/painel/horarios", SEMANA_UTIL);
    expect(p.statusCode).toBe(303);
    expect(p.headers.location).toBe("/admin");
    expect(await horariosNoBanco(empA)).toEqual([]);
  });

  it("POST sem _csrf é recusado mesmo para o dono", async () => {
    const s = await comoDonoA();
    const antes = await foto();
    const r = await postarForm(s, "/painel/servicos/novo", {
      nome: "Sem csrf",
      duracao: "30",
      preco: "1",
    });
    expect(r.statusCode).toBe(403);
    expect(await foto()).toBe(antes);
  });
});

describe("A5: o dono de A não alcança dados de B", () => {
  it("serviço de B pelo id: 404 em ver, editar, desativar e reativar; nada muda", async () => {
    const idB = await semearServico(empB, "Alinhamento B", 60, 12000);
    await semearServico(empA, "Corte A");
    const s = await comoDonoA();
    const antes = await foto();

    expect((await obter(s, `/painel/servicos/${idB}`)).statusCode).toBe(404);
    const corpo = { nome: "Tomado", descricao: "", duracao: "30", preco: "1,00" };
    for (const url of [
      `/painel/servicos/${idB}`,
      `/painel/servicos/${idB}/desativar`,
      `/painel/servicos/${idB}/reativar`,
    ]) {
      const r = await postarLogado(s, url, url.endsWith(idB) ? corpo : {});
      expect(r.statusCode, url).toBe(404);
      expect(r.body, url).not.toContain("Alinhamento B");
    }
    // Id que não é UUID: 404 sem consultar o banco.
    for (const ruim of ["1", "abc", "../admin", "00000000-0000-0000-0000-000000000000"]) {
      expect((await obter(s, `/painel/servicos/${encodeURIComponent(ruim)}`)).statusCode).toBe(404);
    }
    expect(await foto()).toBe(antes);
  });

  it("listas, empresa e horários mostram só a empresa do dono", async () => {
    await semearServico(empA, "Corte A");
    await semearServico(empB, "Alinhamento B");
    await semearHorario(empA, 1, "09:00", "12:00");
    await semearHorario(empB, 1, "07:13", "08:41");
    const s = await comoDonoA();

    const lista = await obter(s, "/painel/servicos");
    expect(lista.body).toContain("Corte A");
    expect(lista.body).not.toContain("Alinhamento B");

    const emp = await obter(s, "/painel/empresa");
    expect(emp.body).toContain("Salão da Ju");
    expect(emp.body).not.toContain("Oficina do Beto");

    const hor = await obter(s, "/painel/horarios");
    expect(hor.body).toContain('value="09:00"');
    expect(hor.body).not.toContain("07:13");
    expect(hor.body).not.toContain("08:41");
  });

  it("A6: empresa_id (e id) forjados no corpo não têm efeito", async () => {
    await semearServico(empB, "Alinhamento B");
    await semearHorario(empB, 2, "07:13", "08:41");
    const s = await comoDonoA();
    const antesB = JSON.stringify([
      await empresaNoBanco(empB),
      await servicosNoBanco(empB),
      await horariosNoBanco(empB),
      (await auditoriaNoBanco(empB)).length,
    ]);

    const e = await postarLogado(s, "/painel/empresa", {
      nome: "Salão renomeado",
      endereco: "Rua A, 1",
      fuso: "America/Manaus",
      empresa_id: empB,
      id: empB,
    });
    expect(e.statusCode).toBe(303);
    const n = await postarLogado(s, "/painel/servicos/novo", {
      nome: "Novo de A",
      descricao: "",
      duracao: "30",
      preco: "10",
      empresa_id: empB,
    });
    expect(n.statusCode).toBe(303);
    const h = await postarLogado(s, "/painel/horarios", { ...SEMANA_UTIL, empresa_id: empB });
    expect(h.statusCode).toBe(303);

    expect((await empresaNoBanco(empA))?.nome).toBe("Salão renomeado");
    expect((await servicosNoBanco(empA)).map((x) => [x.nome, x.empresa_id])).toEqual([
      ["Novo de A", empA],
    ]);
    expect(await horariosNoBanco(empA)).toHaveLength(2);
    expect(
      JSON.stringify([
        await empresaNoBanco(empB),
        await servicosNoBanco(empB),
        await horariosNoBanco(empB),
        (await auditoriaNoBanco(empB)).length,
      ]),
    ).toBe(antesB);
  });
});

describe("A7: administrador atuando", () => {
  it("a auditoria leva o admin como ator; ao trocar para B não vê os dados de A", async () => {
    const { s, contaId: admin } = await comoAdmin();
    await semearServico(empB, "Alinhamento B");

    const atuar = await postarLogado(s, "/admin/atuar", { empresa_id: empA });
    expect(atuar.statusCode).toBe(303);

    // Dentro de A: a navegação tem os 4 links de configuração.
    const inicio = await obter(s, "/painel");
    for (const rota of ["/painel", "/painel/empresa", "/painel/servicos", "/painel/horarios"]) {
      expect(inicio.body).toContain(`href="${rota}"`);
    }

    const criar = await postarLogado(s, "/painel/servicos/novo", {
      nome: "Corte feito pelo admin",
      descricao: "",
      duracao: "45",
      preco: "80,00",
    });
    expect(criar.statusCode).toBe(303);
    await postarLogado(s, "/painel/empresa", {
      nome: "Salão da Ju (admin)",
      endereco: "",
      fuso: "America/Sao_Paulo",
    });
    await postarLogado(s, "/painel/horarios", SEMANA_UTIL);

    const aud = await auditoriaNoBanco(empA);
    const doAdmin = aud.filter((l) => l.ator_id === admin);
    expect(doAdmin.map((l) => `${l.tabela}:${l.acao}`).sort()).toEqual([
      "empresas:alterar",
      "horarios_funcionamento:inserir",
      "horarios_funcionamento:inserir",
      "servicos:inserir",
    ]);
    // A criação da empresa A veio do preparo do teste, sem ator.
    expect(aud.filter((l) => l.ator_id !== admin).every((l) => l.ator_id === null)).toBe(true);

    // Troca para B: nada de A aparece, e B só vê o que é dela.
    await postarLogado(s, "/admin/atuar", { empresa_id: empB });
    const lista = await obter(s, "/painel/servicos");
    expect(lista.body).toContain("Alinhamento B");
    expect(lista.body).not.toContain("Corte feito pelo admin");
    const emp = await obter(s, "/painel/empresa");
    expect(emp.body).toContain("Oficina do Beto");
    expect(emp.body).not.toContain("Salão da Ju");
    const hor = await obter(s, "/painel/horarios");
    expect(hor.body).not.toContain('value="09:00"');

    // O serviço de A não é alcançável pelo id enquanto atua em B.
    const idA = (await servicosNoBanco(empA))[0]?.id ?? "";
    expect((await obter(s, `/painel/servicos/${idA}`)).statusCode).toBe(404);
    expect((await postarLogado(s, `/painel/servicos/${idA}/desativar`, {})).statusCode).toBe(404);
    expect((await servicosNoBanco(empA))[0]?.ativo).toBe(true);

    // Parar de atuar: volta a ser redirecionado.
    await postarLogado(s, "/admin/parar-atuar", {});
    expect((await obter(s, "/painel/servicos")).headers.location).toBe("/admin");
  });
});

describe("A8: dono configura a empresa de ponta a ponta", () => {
  it("dados da empresa: edita nome, endereço e fuso; recusa vazio, texto longo e fuso fora da lista", async () => {
    const s = await comoDonoA();
    const tela = await obter(s, "/painel/empresa");
    expect(tela.statusCode).toBe(200);
    expect(tela.body).toContain('value="Salão da Ju"');

    const ok = await postarLogado(s, "/painel/empresa", {
      nome: "  Salão da Ju e Cia  ",
      endereco: "Rua das Flores, 10",
      fuso: "America/Manaus",
    });
    expect(ok.statusCode).toBe(303);
    expect(ok.headers.location).toBe("/painel/empresa?ok=empresa");
    expect(await empresaNoBanco(empA)).toEqual({
      nome: "Salão da Ju e Cia",
      endereco: "Rua das Flores, 10",
      fuso_horario: "America/Manaus",
    });
    const depois = await obter(s, "/painel/empresa?ok=empresa");
    expect(depois.body).toContain("Os dados da empresa foram salvos.");
    expect(depois.body).toContain('value="Rua das Flores, 10"');

    // Endereço em branco vira "sem endereço".
    await postarLogado(s, "/painel/empresa", {
      nome: "Salão da Ju e Cia",
      endereco: "   ",
      fuso: "America/Manaus",
    });
    expect((await empresaNoBanco(empA))?.endereco).toBeNull();

    const antes = await foto();
    const ruins: Array<[Record<string, string>, string]> = [
      [{ nome: "   ", endereco: "", fuso: "America/Manaus" }, "Informe o nome do negócio."],
      [
        { nome: "x".repeat(201), endereco: "", fuso: "America/Manaus" },
        "Use no máximo 200 letras.",
      ],
      [
        { nome: "Ok", endereco: "y".repeat(301), fuso: "America/Manaus" },
        "Use no máximo 300 letras.",
      ],
      [{ nome: "Ok", endereco: "", fuso: "Marte/Olimpo" }, "Escolha um fuso horário da lista."],
      [
        { nome: "Ok\u0000", endereco: "", fuso: "America/Manaus" },
        "Use só letras, números e pontuação.",
      ],
    ];
    for (const [corpo, msg] of ruins) {
      const r = await postarLogado(s, "/painel/empresa", corpo);
      expect(r.statusCode, msg).toBe(400);
      expect(r.body, msg).toContain(msg);
    }
    expect(await foto()).toBe(antes);
  });

  it("empresa com fuso fora da lista oferecida continua podendo salvar sem trocá-lo", async () => {
    await comoDono(a.dono, empA, (c) =>
      c.query("UPDATE public.empresas SET fuso_horario = 'America/Belem'"),
    );
    const s = await comoDonoA();
    const tela = await obter(s, "/painel/empresa");
    expect(tela.body).toContain('<option value="America/Belem" selected>');
    const r = await postarLogado(s, "/painel/empresa", {
      nome: "Salão",
      endereco: "",
      fuso: "America/Belem",
    });
    expect(r.statusCode).toBe(303);
    expect((await empresaNoBanco(empA))?.fuso_horario).toBe("America/Belem");
  });

  it("serviços: criar, listar, editar, desativar e reativar", async () => {
    const s = await comoDonoA();
    const vazia = await obter(s, "/painel/servicos");
    expect(vazia.body).toContain("Você ainda não cadastrou nenhum serviço");

    const novo = await obter(s, "/painel/servicos/novo");
    expect(novo.statusCode).toBe(200);
    expect(novo.body).toContain('name="preco"');

    const criar = await postarLogado(s, "/painel/servicos/novo", {
      nome: "Corte feminino",
      descricao: "Lavar, cortar e secar.",
      duracao: "45",
      preco: "90,50",
    });
    expect(criar.statusCode).toBe(303);
    expect(criar.headers.location).toBe("/painel/servicos?ok=servico_criado");
    const lista = await obter(s, "/painel/servicos?ok=servico_criado");
    expect(lista.body).toContain("Serviço criado.");
    expect(lista.body).toContain("Corte feminino");
    expect(lista.body).toContain("45 min");
    expect(lista.body).toContain("R$ 90,50");
    expect(lista.body).toContain("Ativo");

    const [servico] = await servicosNoBanco(empA);
    expect(servico).toMatchObject({
      nome: "Corte feminino",
      descricao: "Lavar, cortar e secar.",
      duracao_min: 45,
      preco_centavos: 9050,
      ativo: true,
      empresa_id: empA,
    });
    const id = servico?.id ?? "";

    // Editar: a tela já vem preenchida.
    const editar = await obter(s, `/painel/servicos/${id}`);
    expect(editar.statusCode).toBe(200);
    expect(editar.body).toContain('value="Corte feminino"');
    expect(editar.body).toContain('value="45"');
    expect(editar.body).toContain('value="90,50"');
    const salvo = await postarLogado(s, `/painel/servicos/${id}`, {
      nome: "Corte e escova",
      descricao: "",
      duracao: "60",
      preco: "1.234,56",
    });
    expect(salvo.statusCode).toBe(303);
    expect(salvo.headers.location).toBe(`/painel/servicos/${id}?ok=servico_salvo`);
    expect((await servicosNoBanco(empA))[0]).toMatchObject({
      nome: "Corte e escova",
      descricao: null,
      duracao_min: 60,
      preco_centavos: 123456,
    });

    // Desativar: continua guardado, aparece como desativado, e dá para reativar.
    const des = await postarLogado(s, `/painel/servicos/${id}/desativar`, {});
    expect(des.statusCode).toBe(303);
    expect(des.headers.location).toBe("/painel/servicos?ok=servico_desativado");
    expect((await servicosNoBanco(empA))[0]?.ativo).toBe(false);
    const listaDes = await obter(s, "/painel/servicos");
    expect(listaDes.body).toContain("Desativado");
    expect(listaDes.body).toContain("Corte e escova");
    expect((await obter(s, `/painel/servicos/${id}`)).body).toContain("Reativar serviço");

    const rea = await postarLogado(s, `/painel/servicos/${id}/reativar`, {});
    expect(rea.statusCode).toBe(303);
    expect((await servicosNoBanco(empA))[0]?.ativo).toBe(true);
    // Nunca apagado: continua um só.
    expect(await servicosNoBanco(empA)).toHaveLength(1);
  });

  it("serviços: recusa preço negativo, duração 0, preço com mais de 2 casas e nome repetido", async () => {
    const s = await comoDonoA();
    await semearServico(empA, "Corte");
    const base = { nome: "Escova", descricao: "", duracao: "30", preco: "50,00" };
    const antes = await foto();

    const casos: Array<[Record<string, string>, string]> = [
      [{ ...base, preco: "-5" }, "O preço não pode ser negativo."],
      [{ ...base, preco: "-0,01" }, "O preço não pode ser negativo."],
      [{ ...base, preco: "90,555" }, "no máximo 2 casas"],
      [{ ...base, preco: "abc" }, "Escreva o preço em reais"],
      [{ ...base, preco: "" }, "Informe o preço."],
      [{ ...base, preco: "1.000.000,01" }, "O preço é alto demais."],
      [{ ...base, duracao: "0" }, "entre 5 e 720 minutos"],
      [{ ...base, duracao: "4" }, "entre 5 e 720 minutos"],
      [{ ...base, duracao: "721" }, "entre 5 e 720 minutos"],
      [{ ...base, duracao: "-30" }, "só com números"],
      [{ ...base, duracao: "1,5" }, "só com números"],
      [{ ...base, duracao: "" }, "só com números"],
      [{ ...base, nome: "   " }, "Informe o nome do serviço."],
      [{ ...base, nome: "n".repeat(121) }, "Use no máximo 120 letras."],
      [{ ...base, descricao: "d".repeat(501) }, "Use no máximo 500 letras."],
    ];
    for (const [corpo, msg] of casos) {
      const r = await postarLogado(s, "/painel/servicos/novo", corpo);
      expect(r.statusCode, JSON.stringify(corpo)).toBe(400);
      expect(r.body, JSON.stringify(corpo)).toContain(msg);
    }
    // O mesmo vale para editar.
    const id = (await servicosNoBanco(empA))[0]?.id ?? "";
    for (const [corpo, msg] of casos) {
      const r = await postarLogado(s, `/painel/servicos/${id}`, corpo);
      expect(r.statusCode, JSON.stringify(corpo)).toBe(400);
      expect(r.body, JSON.stringify(corpo)).toContain(msg);
    }
    expect(await foto()).toBe(antes);

    // Nome repetido (sem diferenciar maiúsculas): 409 com mensagem, nada novo no banco.
    const rep = await postarLogado(s, "/painel/servicos/novo", { ...base, nome: "CORTE" });
    expect(rep.statusCode).toBe(409);
    expect(rep.body).toContain("Já existe um serviço com este nome.");
    const outro = await postarLogado(s, "/painel/servicos/novo", base);
    expect(outro.statusCode).toBe(303);
    const idEscova = (await servicosNoBanco(empA)).find((x) => x.nome === "Escova")?.id ?? "";
    const rep2 = await postarLogado(s, `/painel/servicos/${idEscova}`, { ...base, nome: "corte" });
    expect(rep2.statusCode).toBe(409);
    expect(rep2.body).toContain("Já existe outro serviço com este nome.");
    expect(await servicosNoBanco(empA)).toHaveLength(2);
  });

  it("R13: preços digitados viram centavos exatos no banco; o limite de 2 casas vale", async () => {
    const s = await comoDonoA();
    const casos: Array<[string, number]> = [
      ["90", 9000],
      ["90,5", 9050],
      ["90,50", 9050],
      ["1.234,56", 123456],
      ["0", 0],
      ["1,15", 115],
    ];
    for (const [i, [digitado, centavos]] of casos.entries()) {
      const r = await postarLogado(s, "/painel/servicos/novo", {
        nome: `Serviço ${i}`,
        descricao: "",
        duracao: "30",
        preco: digitado,
      });
      expect(r.statusCode, digitado).toBe(303);
      const linha = (await servicosNoBanco(empA)).find((x) => x.nome === `Serviço ${i}`);
      expect(linha?.preco_centavos, digitado).toBe(centavos);
    }
    const ruim = await postarLogado(s, "/painel/servicos/novo", {
      nome: "Três casas",
      descricao: "",
      duracao: "30",
      preco: "90,555",
    });
    expect(ruim.statusCode).toBe(400);
    expect((await servicosNoBanco(empA)).some((x) => x.nome === "Três casas")).toBe(false);
  });

  it("horários: define a semana com dois intervalos, relê e substitui por inteiro", async () => {
    const s = await comoDonoA();
    const vazia = await obter(s, "/painel/horarios");
    expect(vazia.statusCode).toBe(200);
    expect(vazia.body).toContain('name="d1_1_ini"');
    expect(vazia.body).toContain('name="d0_2_fim"');

    const r = await postarLogado(s, "/painel/horarios", {
      ...SEMANA_UTIL,
      d2_1_ini: "9:00",
      d2_1_fim: "18:30",
      d6_1_ini: "08:00",
      d6_1_fim: "13:00",
    });
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("/painel/horarios?ok=horarios");
    expect(await horariosNoBanco(empA)).toEqual([
      { dia: 1, inicio: "09:00", fim: "12:00" },
      { dia: 1, inicio: "13:00", fim: "19:00" },
      { dia: 2, inicio: "09:00", fim: "18:30" },
      { dia: 6, inicio: "08:00", fim: "13:00" },
    ]);

    const tela = await obter(s, "/painel/horarios?ok=horarios");
    expect(tela.body).toContain("Os horários foram salvos.");
    expect(tela.body).toContain('name="d1_2_ini" value="13:00"');
    expect(tela.body).toContain('name="d2_1_fim" value="18:30"');

    // Substitui a semana inteira: o que não vem no formulário some (sábado e terça fecham).
    const r2 = await postarLogado(s, "/painel/horarios", {
      d1_1_ini: "10:00",
      d1_1_fim: "20:00",
      d0_1_ini: "09:00",
      d0_1_fim: "12:00",
    });
    expect(r2.statusCode).toBe(303);
    expect(await horariosNoBanco(empA)).toEqual([
      { dia: 0, inicio: "09:00", fim: "12:00" },
      { dia: 1, inicio: "10:00", fim: "20:00" },
    ]);

    // Tudo em branco: fechado a semana inteira.
    expect((await postarLogado(s, "/painel/horarios", {})).statusCode).toBe(303);
    expect(await horariosNoBanco(empA)).toEqual([]);
  });

  it("horários: recusa sobreposição, fim antes do início, intervalo pela metade e hora inválida; banco inalterado", async () => {
    await semearHorario(empA, 3, "08:00", "17:00");
    const s = await comoDonoA();
    const antes = await foto();

    const casos: Array<[Record<string, string>, string]> = [
      [
        { d1_1_ini: "09:00", d1_1_fim: "12:00", d1_2_ini: "11:00", d1_2_fim: "19:00" },
        "Segunda-feira: os dois intervalos se misturam",
      ],
      [
        { d4_1_ini: "13:00", d4_1_fim: "19:00", d4_2_ini: "09:00", d4_2_fim: "13:01" },
        "Quinta-feira: os dois intervalos se misturam",
      ],
      [
        { d2_1_ini: "09:00", d2_1_fim: "09:00" },
        "Terça-feira: a hora que fecha deve ser depois da hora que abre.",
      ],
      [
        { d5_1_ini: "18:00", d5_1_fim: "09:00" },
        "Sexta-feira: a hora que fecha deve ser depois da hora que abre.",
      ],
      [{ d6_1_ini: "09:00", d6_1_fim: "" }, "Sábado: preencha a hora que abre e a hora que fecha."],
      [
        { d0_2_ini: "", d0_2_fim: "12:00" },
        "Domingo: preencha a hora que abre e a hora que fecha.",
      ],
      [{ d1_1_ini: "25:00", d1_1_fim: "26:00" }, "Segunda-feira: escreva a hora assim: 09:00."],
      [{ d1_1_ini: "9h", d1_1_fim: "12h" }, "Segunda-feira: escreva a hora assim: 09:00."],
    ];
    for (const [corpo, msg] of casos) {
      const r = await postarLogado(s, "/painel/horarios", corpo);
      expect(r.statusCode, msg).toBe(400);
      expect(r.body, msg).toContain(msg);
    }
    // Um erro num dia impede salvar os outros dias (nada é gravado pela metade).
    const misto = await postarLogado(s, "/painel/horarios", {
      d1_1_ini: "09:00",
      d1_1_fim: "12:00",
      d2_1_ini: "12:00",
      d2_1_fim: "09:00",
    });
    expect(misto.statusCode).toBe(400);
    // O formulário volta com o que a pessoa digitou.
    expect(misto.body).toContain('name="d1_1_ini" value="09:00"');
    expect(await foto()).toBe(antes);
    expect(await horariosNoBanco(empA)).toEqual([{ dia: 3, inicio: "08:00", fim: "17:00" }]);

    // Intervalos que só se encostam são aceitos.
    const encosta = await postarLogado(s, "/painel/horarios", {
      d1_1_ini: "09:00",
      d1_1_fim: "12:00",
      d1_2_ini: "12:00",
      d1_2_fim: "19:00",
    });
    expect(encosta.statusCode).toBe(303);
  });
});

describe("A9: HTML digitado sai escapado", () => {
  it("nome, descrição e endereço com tags não viram HTML em nenhuma tela", async () => {
    const s = await comoDonoA();
    const nome = '<script>alert(1)</script><img src=x onerror="alert(2)">';
    const descricao = '"><svg onload=alert(3)> & mais';
    await postarLogado(s, "/painel/servicos/novo", { nome, descricao, duracao: "30", preco: "10" });
    await postarLogado(s, "/painel/empresa", {
      nome: "<b>Salão</b>",
      endereco: '"><script>alert(4)</script>',
      fuso: "America/Sao_Paulo",
    });
    const id = (await servicosNoBanco(empA))[0]?.id ?? "";
    expect(id).not.toBe("");

    const paginas = [
      await obter(s, "/painel/servicos"),
      await obter(s, `/painel/servicos/${id}`),
      await obter(s, "/painel/empresa"),
      await obter(s, "/painel"),
    ];
    for (const p of paginas) {
      expect(p.statusCode).toBe(200);
      expect(p.body).not.toContain("<script>alert");
      expect(p.body).not.toContain("<img src=x");
      expect(p.body).not.toContain("<svg onload");
      expect(p.body).not.toContain("<b>Salão</b>");
      expect(p.body).not.toMatch(/<script/i);
    }
    expect(paginas[0]?.body).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(paginas[1]?.body).toContain("&lt;svg onload=alert(3)&gt; &amp; mais");
    expect(paginas[2]?.body).toContain("&lt;b&gt;Salão&lt;/b&gt;");
    expect(paginas[2]?.body).toContain("&quot;&gt;&lt;script&gt;alert(4)&lt;/script&gt;");
  });
});

describe("A10: toda mudança fica na auditoria com o ator", () => {
  it("empresa, serviço (criar, editar, desativar, reativar) e horários (inserir e apagar)", async () => {
    const s = await comoDonoA();

    await postarLogado(s, "/painel/empresa", {
      nome: "Salão Novo",
      endereco: "Rua 1",
      fuso: "America/Cuiaba",
    });
    await postarLogado(s, "/painel/servicos/novo", {
      nome: "Corte",
      descricao: "",
      duracao: "30",
      preco: "50",
    });
    const id = (await servicosNoBanco(empA))[0]?.id ?? "";
    await postarLogado(s, `/painel/servicos/${id}`, {
      nome: "Corte",
      descricao: "",
      duracao: "40",
      preco: "55,50",
    });
    await postarLogado(s, `/painel/servicos/${id}/desativar`, {});
    await postarLogado(s, `/painel/servicos/${id}/reativar`, {});
    await postarLogado(s, "/painel/horarios", { d1_1_ini: "09:00", d1_1_fim: "12:00" });
    await postarLogado(s, "/painel/horarios", { d2_1_ini: "10:00", d2_1_fim: "11:00" });

    const emp = (await auditoriaNoBanco(empA, "empresas")).filter((l) => l.acao === "alterar");
    expect(emp).toHaveLength(1);
    expect(emp[0]).toMatchObject({ ator_id: contaDonoA, registro_id: empA });
    expect(emp[0]?.antes).toMatchObject({ nome: "Salão da Ju", endereco: null });
    expect(emp[0]?.depois).toMatchObject({
      nome: "Salão Novo",
      endereco: "Rua 1",
      fuso_horario: "America/Cuiaba",
    });

    const serv = await auditoriaNoBanco(empA, "servicos");
    expect(serv.map((l) => l.acao)).toEqual(["inserir", "alterar", "alterar", "alterar"]);
    for (const l of serv) {
      expect(l.ator_id).toBe(contaDonoA);
      expect(l.registro_id).toBe(id);
    }
    expect(serv[0]?.depois).toMatchObject({ nome: "Corte", duracao_min: 30, preco_centavos: 5000 });
    expect(serv[1]?.antes).toMatchObject({ duracao_min: 30, preco_centavos: 5000 });
    expect(serv[1]?.depois).toMatchObject({ duracao_min: 40, preco_centavos: 5550 });
    expect(serv[2]?.depois).toMatchObject({ ativo: false });
    expect(serv[3]?.antes).toMatchObject({ ativo: false });
    expect(serv[3]?.depois).toMatchObject({ ativo: true });

    const hor = await auditoriaNoBanco(empA, "horarios_funcionamento");
    expect(hor.map((l) => l.acao)).toEqual(["inserir", "apagar", "inserir"]);
    for (const l of hor) {
      expect(l.ator_id).toBe(contaDonoA);
    }
    expect(hor[0]?.depois).toMatchObject({ dia_semana: 1, inicio: "09:00:00", fim: "12:00:00" });
    expect(hor[0]?.antes).toBeNull();
    expect(hor[1]?.antes).toMatchObject({ dia_semana: 1, inicio: "09:00:00", fim: "12:00:00" });
    expect(hor[1]?.depois).toBeNull();
    expect(hor[2]?.depois).toMatchObject({ dia_semana: 2, inicio: "10:00:00", fim: "11:00:00" });
  });

  it("salvar sem mudar nada não enche a auditoria", async () => {
    const s = await comoDonoA();
    await postarLogado(s, "/painel/servicos/novo", {
      nome: "Corte",
      descricao: "",
      duracao: "30",
      preco: "50",
    });
    const id = (await servicosNoBanco(empA))[0]?.id ?? "";
    await postarLogado(s, "/painel/horarios", SEMANA_UTIL);
    const antes = (await auditoriaNoBanco(empA)).length;

    await postarLogado(s, `/painel/servicos/${id}`, {
      nome: "Corte",
      descricao: "",
      duracao: "30",
      preco: "50,00",
    });
    await postarLogado(s, `/painel/servicos/${id}/reativar`, {});
    await postarLogado(s, "/painel/horarios", SEMANA_UTIL);
    await postarLogado(s, "/painel/empresa", {
      nome: "Salão da Ju",
      endereco: "",
      fuso: "America/Sao_Paulo",
    });
    expect((await auditoriaNoBanco(empA)).length).toBe(antes);
  });

  it("a auditoria da empresa B não recebe nada do que o dono de A faz", async () => {
    const s = await comoDonoA();
    const antesB = (await auditoriaNoBanco(empB)).length;
    await postarLogado(s, "/painel/servicos/novo", {
      nome: "Corte",
      descricao: "",
      duracao: "30",
      preco: "50",
    });
    await postarLogado(s, "/painel/horarios", SEMANA_UTIL);
    expect((await auditoriaNoBanco(empB)).length).toBe(antesB);
  });
});

describe("navegação e telas", () => {
  it("dono vê Início, Empresa, Serviços e Horários; sem JavaScript; números em fonte mono", async () => {
    const s = await comoDonoA();
    await semearServico(empA, "Corte", 45, 9050);
    const inicio = await obter(s, "/painel");
    for (const [rota, rotulo] of [
      ["/painel", "Início"],
      ["/painel/empresa", "Empresa"],
      ["/painel/servicos", "Serviços"],
      ["/painel/horarios", "Horários"],
    ] as const) {
      expect(inicio.body).toContain(`<a class="ax-cab-link" href="${rota}">${rotulo}</a>`);
    }
    for (const url of [
      "/painel/servicos",
      "/painel/servicos/novo",
      "/painel/horarios",
      "/painel/empresa",
    ]) {
      const r = await obter(s, url);
      expect(r.statusCode, url).toBe(200);
      expect(r.body, url).not.toMatch(/<script|javascript:|\son[a-z]+=/i);
      expect(r.headers["content-security-policy"], url).toContain("script-src 'none'");
    }
    const lista = await obter(s, "/painel/servicos");
    // Duração e preço na coluna numérica (IBM Plex Mono pela classe num da moldura).
    expect(lista.body).toContain('<td class="num" data-rotulo="Duração">45 min</td>');
    expect(lista.body).toContain('<td class="num" data-rotulo="Preço">R$ 90,50</td>');
    const form = await obter(s, "/painel/servicos/novo");
    expect(form.body).toContain('<label class="ax-campo num">');
  });
});

describe("empresa: trocar o fuso com agendamento pela frente", () => {
  it("responde 409 com a mensagem no campo fuso e não salva nada (nome inalterado)", async () => {
    for (let dia = 0; dia < 7; dia++) {
      await semearHorario(empA, dia, "06:00", "20:00");
    }
    const servico = await semearServico(empA, "Corte");
    const futuro = new Date();
    futuro.setUTCDate(futuro.getUTCDate() + 3);
    futuro.setUTCHours(15, 0, 0, 0); // 12:00 em São Paulo
    const fim = new Date(futuro.getTime() + 30 * 60_000);
    // Chave da empresa no cofre ANTES da transação (o nome do cliente vai cifrado).
    await prepararCifra(empA);
    await a.dono.query("BEGIN");
    try {
      await a.dono.query(
        "SELECT set_config('app.empresa_id', $1, true), set_config('app.ator_id', $2, true)",
        [empA, contaDonoA],
      );
      const prof = await a.dono.query<{ id: string }>(
        "INSERT INTO public.profissionais (empresa_id, nome) VALUES ($1, 'Ju') RETURNING id",
        [empA],
      );
      await a.dono.query(
        `INSERT INTO public.agendamentos
           (empresa_id, profissional_id, servico_id, periodo, cliente_nome, preco_centavos)
         VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), $6, 5000)`,
        [
          empA,
          prof.rows[0]?.id,
          servico,
          futuro,
          fim,
          cifradoDeTeste(empA, "agendamentos.cliente_nome", "Maria"),
        ],
      );
      await a.dono.query("COMMIT");
    } catch (erro) {
      await a.dono.query("ROLLBACK");
      throw erro;
    }
    const antes = await empresaNoBanco(empA);
    const s = await comoDonoA();
    const r = await postarLogado(s, "/painel/empresa", {
      nome: "Nome que não deve ser salvo",
      endereco: "",
      fuso: "America/Manaus",
    });
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain(
      "Há agendamentos marcados para frente. Remarque ou cancele antes de trocar o fuso horário.",
    );
    expect(r.headers.location).toBeUndefined();
    expect(await empresaNoBanco(empA)).toEqual(antes);
    expect((await empresaNoBanco(empA))?.nome).toBe("Salão da Ju");
  });
});
