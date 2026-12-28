import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { criarComEmpresa } from "../src/db/com-empresa.ts";
import { ATOR_LINK_PUBLICO } from "../src/dominio/atores.ts";
import { parseContaId } from "../src/dominio/conta-id.ts";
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
  inserirAgendamento,
  semearEmpresa,
  semearProfissional,
  semearServico,
  sp,
} from "./ajudantes/agenda.ts";
import { semearLink } from "./ajudantes/link.ts";
import {
  agendamentosDe,
  auditoriaDe,
  fone,
  semearAgendamentoDoLink,
} from "./ajudantes/link-marcacao.ts";
import { dia, marcarPelaTela, urlGestao, urlMarcar } from "./ajudantes/link-web.ts";
import { obter, postarForm, type ServidorDeTeste } from "./ajudantes/web.ts";

/** Marcar pelo link, lado do dono (fatia 1.3d, PR B): MP1 a MP4. */

let a: Ambiente;
let ag: AmbienteAgenda;
let empA: EmpresaId;
let empB: EmpresaId;
let servicoA: string;
let profA: string;
let servicoB: string;
let profB: string;
let contaDono: string;
let contaAdmin: string;
let codigoA: string;

const AVISO =
  "Clientes poderão marcar, cancelar e remarcar sozinhos. Se você desligar esta opção, gerar um endereço novo ou desligar o link, os links que eles guardaram param de funcionar.";

beforeAll(async () => {
  a = await abrirAmbiente();
  ag = {
    dono: a.dono,
    pool: a.pool,
    comEmpresa: criarComEmpresa(a.pool),
    ator: parseContaId("0198f6a0-0000-7000-8000-000000000001"),
  };
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparBanco(a);
  empA = await semearEmpresa(ag, { nome: "Salão da Ju" });
  empB = await semearEmpresa(ag, { nome: "Oficina do Beto" });
  servicoA = await semearServico(ag, empA, { nome: "Corte", duracaoMin: 30, precoCentavos: 5000 });
  profA = await semearProfissional(ag, empA, { nome: "Ju", servicos: [servicoA] });
  servicoB = await semearServico(ag, empB, { nome: "Revisão" });
  profB = await semearProfissional(ag, empB, { nome: "Beto", servicos: [servicoB] });
  contaDono = await contaComSenha(a.dono, {
    email: "dono@a.test",
    empresaId: empA,
    papel: "dono",
    nome: "Dona Ju",
  });
  await contaComSenha(a.dono, { email: "func@a.test", empresaId: empA, papel: "funcionario" });
  await contaComSenha(a.dono, { email: "dono@b.test", empresaId: empB, papel: "dono" });
  contaAdmin = await contaComSenha(a.dono, {
    email: "admin@ax.test",
    papel: "admin_axiordos",
    nome: "Admin",
  });
  codigoA = await semearLink(a.dono, empA);
});

async function entrarComo(email: string): Promise<ServidorDeTeste> {
  const s = novoNavegador(a.s);
  await entrarComSucesso(s, email);
  return s;
}

async function permiteNoBanco(empresa: EmpresaId): Promise<boolean | undefined> {
  const r = await a.dono.query<{ permitir_marcar: boolean }>(
    "SELECT permitir_marcar FROM plataforma.links_agendamento WHERE empresa_id = $1",
    [empresa],
  );
  return r.rows[0]?.permitir_marcar;
}

const base = () => ({ empresa: empA, servico: servicoA, profissional: profA });
const hora = (d: string, h: string, min = 30) => {
  const inicio = sp(d, h);
  return { inicio, fim: new Date(inicio.getTime() + min * 60_000) };
};

describe("MP1. caixa 'Permitir marcar pelo link' em /painel/link", () => {
  it("desligada por padrão; ligar e desligar com CSRF; aviso ao dono; auditoria sem o código", async () => {
    const s = await entrarComo("dono@a.test");
    const inicial = await obter(s, "/painel/link");
    expect(inicial.statusCode).toBe(200);
    expect(inicial.body).toContain("Marcar pelo link");
    expect(inicial.body).toContain("Permitir marcar pelo link");
    expect(inicial.body).toMatch(/name="permitir_marcar" value="1"><span>/);
    expect(inicial.body).not.toMatch(/name="permitir_marcar" value="1" checked/);
    expect(inicial.body).toContain(AVISO);
    expect(inicial.body).toContain("para marcar, ele fala com o seu estabelecimento");
    expect(await permiteNoBanco(empA)).toBe(false);

    // Ligar.
    const ligar = await postarLogado(s, "/painel/link/marcar", { permitir_marcar: "1" });
    expect(ligar.statusCode).toBe(303);
    expect(ligar.headers.location).toBe("/painel/link?ok=marcar_sim");
    expect(await permiteNoBanco(empA)).toBe(true);
    const ligada = await obter(s, "/painel/link?ok=marcar_sim");
    expect(ligada.body).toContain("Os clientes agora podem marcar, cancelar e remarcar pelo link.");
    expect(ligada.body).toMatch(/name="permitir_marcar" value="1" checked/);
    expect(ligada.body).toContain("o cliente escolhe um horário livre e marca sozinho");
    expect(ligada.body).toContain("Ao desligar o link, os links de cancelar e remarcar");
    // A grade pública já mostra horários como link.
    const grade = await obter(
      novoNavegador(a.s),
      `/agendar/${codigoA}?servico=${servicoA}&profissional=${profA}&dia=${dia(3)}`,
    );
    expect(grade.body).toContain("Toque num horário livre para marcar.");

    // Desligar (caixa desmarcada: o campo nem vai no corpo).
    const desligar = await postarLogado(s, "/painel/link/marcar", {});
    expect(desligar.statusCode).toBe(303);
    expect(desligar.headers.location).toBe("/painel/link?ok=marcar_nao");
    expect(await permiteNoBanco(empA)).toBe(false);
    const desligada = await obter(s, "/painel/link?ok=marcar_nao");
    expect(desligada.body).toContain(
      "Os links de cancelar e remarcar que os clientes guardaram pararam de funcionar.",
    );
    expect(
      (
        await obter(
          novoNavegador(a.s),
          urlMarcar(
            { codigo: codigoA, servico: servicoA, profissional: profA },
            dia(3),
            sp(dia(3), "10:00"),
          ),
        )
      ).statusCode,
    ).toBe(404);

    // Auditoria: só {permitir_marcar}, o ator é a conta do dono e o código nunca aparece.
    const linhas = (await auditoriaDe(ag, empA, "links_agendamento")).filter(
      (l) => l.depois !== null && "permitir_marcar" in l.depois,
    );
    expect(linhas.map((l) => l.depois)).toEqual([
      { permitir_marcar: true },
      { permitir_marcar: false },
    ]);
    for (const l of linhas) {
      expect(l.ator_id).toBe(contaDono);
      expect(JSON.stringify(l)).not.toContain(codigoA);
    }
    // Salvar o mesmo valor não grava linha nova.
    await postarLogado(s, "/painel/link/marcar", {});
    expect(
      (await auditoriaDe(ag, empA, "links_agendamento")).filter(
        (l) => l.depois !== null && "permitir_marcar" in l.depois,
      ),
    ).toHaveLength(2);
  });

  it("POST sem _csrf dá 403; funcionário dá 403 (tela e POST); sem link criado, a caixa não aparece", async () => {
    const s = await entrarComo("dono@a.test");
    const semCsrf = await postarForm(s, "/painel/link/marcar", { permitir_marcar: "1" });
    expect(semCsrf.statusCode).toBe(403);
    expect(await permiteNoBanco(empA)).toBe(false);

    const f = await entrarComo("func@a.test");
    expect((await obter(f, "/painel/link")).statusCode).toBe(403);
    expect(
      (await postarLogado(f, "/painel/link/marcar", { permitir_marcar: "1" })).statusCode,
    ).toBe(403);
    expect(await permiteNoBanco(empA)).toBe(false);

    // Empresa B ainda sem link: nada de caixa, e ligar não faz nada.
    const b = await entrarComo("dono@b.test");
    const tela = await obter(b, "/painel/link");
    expect(tela.body).not.toContain("Permitir marcar pelo link");
    const r = await postarLogado(b, "/painel/link/marcar", { permitir_marcar: "1" });
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("/painel/link");
    // E o dono de B não mexe no link de A.
    expect(await permiteNoBanco(empA)).toBe(false);
  });

  it("administrador atuando liga a opção da empresa em atuação e é o ator na auditoria", async () => {
    const s = await entrarComo("admin@ax.test");
    expect((await postarLogado(s, "/admin/atuar", { empresa_id: empA })).statusCode).toBe(303);
    expect(
      (await postarLogado(s, "/painel/link/marcar", { permitir_marcar: "1" })).statusCode,
    ).toBe(303);
    expect(await permiteNoBanco(empA)).toBe(true);
    const linhas = (await auditoriaDe(ag, empA, "links_agendamento")).filter(
      (l) => l.depois !== null && "permitir_marcar" in l.depois,
    );
    expect(linhas).toHaveLength(1);
    expect(linhas[0]?.ator_id).toBe(contaAdmin);
  });

  it("a confirmação de 'Gerar novo endereço' avisa que os links dos clientes param, quando a opção está ligada", async () => {
    const s = await entrarComo("dono@a.test");
    const sem = await obter(s, "/painel/link/novo");
    expect(sem.statusCode).toBe(200);
    expect(sem.body).not.toContain("cancelar e remarcar que os seus clientes guardaram");
    await postarLogado(s, "/painel/link/marcar", { permitir_marcar: "1" });
    const com = await obter(s, "/painel/link/novo");
    expect(com.body).toContain(
      "os links de cancelar e remarcar que os seus clientes guardaram também vão parar de funcionar",
    );
    expect(com.body).toContain(AVISO);
  });
});

describe("MP2. contagem do dia", () => {
  it("0 com a opção desligada: nada; ligada: 'Hoje: 0'; singular e plural; ontem às 23:59 não conta; outra empresa não conta", async () => {
    const s = await entrarComo("dono@a.test");
    const sem = await obter(s, "/painel");
    expect(sem.statusCode).toBe(200);
    expect(sem.body).not.toContain("feito pelo link");
    expect(sem.body).not.toContain("feitos pelo link");
    expect((await obter(s, "/painel/link")).body).not.toContain("pelo link.");

    await postarLogado(s, "/painel/link/marcar", { permitir_marcar: "1" });
    expect((await obter(s, "/painel")).body).toContain("Hoje: 0 agendamentos feitos pelo link.");
    expect((await obter(s, "/painel/link")).body).toContain(
      "Hoje: 0 agendamentos feitos pelo link.",
    );

    const d = dia(3);
    await semearAgendamentoDoLink(ag, base(), { ...hora(d, "09:00"), telefone: fone(1) });
    const um = await obter(s, "/painel");
    expect(um.body).toContain("Hoje: 1 agendamento feito pelo link.");
    expect(um.body).toContain('href="/painel/agenda"');
    expect((await obter(s, "/painel/link")).body).toContain("Hoje: 1 agendamento feito pelo link.");

    // Ontem às 23:59 (fuso da empresa) não conta; hoje às 00:01 conta.
    await semearAgendamentoDoLink(ag, base(), {
      ...hora(d, "10:00"),
      telefone: fone(2),
      criadoEm: sp(dia(-1), "23:59"),
    });
    await semearAgendamentoDoLink(ag, base(), {
      ...hora(d, "11:00"),
      telefone: fone(3),
      criadoEm: sp(dia(0), "00:01"),
    });
    // Cancelado depois também conta (a marcação aconteceu hoje); outra empresa não conta.
    await semearAgendamentoDoLink(ag, base(), {
      ...hora(d, "14:00"),
      telefone: fone(4),
      status: "cancelado",
    });
    await semearAgendamentoDoLink(
      ag,
      { empresa: empB, servico: servicoB, profissional: profB },
      { ...hora(d, "09:00"), telefone: fone(5) },
    );
    const tres = await obter(s, "/painel");
    expect(tres.body).toContain("Hoje: 3 agendamentos feitos pelo link.");
    expect((await obter(s, "/painel/link")).body).toContain(
      "Hoje: 3 agendamentos feitos pelo link.",
    );
  });

  it("com a opção desligada mas com marcação hoje, a contagem aparece; funcionário não vê; admin atuando vê", async () => {
    await semearAgendamentoDoLink(ag, base(), { ...hora(dia(3), "09:00"), telefone: fone(1) });
    const dono = await entrarComo("dono@a.test");
    expect((await obter(dono, "/painel")).body).toContain("Hoje: 1 agendamento feito pelo link.");
    const f = await entrarComo("func@a.test");
    const painelF = await obter(f, "/painel");
    expect(painelF.statusCode).toBe(200);
    expect(painelF.body).not.toContain("feito pelo link");
    const admin = await entrarComo("admin@ax.test");
    await postarLogado(admin, "/admin/atuar", { empresa_id: empA });
    expect((await obter(admin, "/painel")).body).toContain("Hoje: 1 agendamento feito pelo link.");
  });
});

describe("MP3. agenda do painel: selo, nome digitado, WhatsApp e histórico", () => {
  it("o agendamento do link tem selo, WhatsApp e 'Marcado pelo link'; o do painel não tem nada disso", async () => {
    const d = dia(3);
    const feito = await semearAgendamentoDoLink(ag, base(), {
      ...hora(d, "09:00"),
      telefone: "(11) 91000-0001",
      nome: "Maria Silva",
    });
    await inserirAgendamento(ag, {
      empresa: empA,
      profissional: profA,
      servico: servicoA,
      inicio: sp(d, "10:00"),
      fim: sp(d, "10:30"),
      cliente: "Joana do Painel",
    });
    const s = await entrarComo("dono@a.test");
    const lista = await obter(s, `/painel/agenda?data=${d}`);
    expect(lista.statusCode).toBe(200);
    expect(lista.body).toContain("Maria Silva");
    expect(lista.body).toContain("Joana do Painel");
    // Só uma linha tem o selo.
    expect(lista.body.match(/<span class="ax-selo">pelo link<\/span>/g)).toHaveLength(1);
    const linhaMaria =
      /<tr>(?:(?!<\/tr>).)*Maria Silva(?:(?!<\/tr>).)*<\/tr>/s.exec(lista.body)?.[0] ?? "";
    expect(linhaMaria).toContain("pelo link");
    const linhaJoana =
      /<tr>(?:(?!<\/tr>).)*Joana do Painel(?:(?!<\/tr>).)*<\/tr>/s.exec(lista.body)?.[0] ?? "";
    expect(linhaJoana).not.toContain("pelo link");

    const id = (await agendamentosDe(ag, empA)).find((x) => x.origem === "link")?.id ?? "";
    const detalhe = await obter(s, `/painel/agenda/${id}`);
    expect(detalhe.body).toContain("<dt>Cliente</dt><dd>Maria Silva</dd>");
    expect(detalhe.body).toContain("<dt>WhatsApp</dt>");
    expect(detalhe.body).toContain("+55 11 91000-0001");
    expect(detalhe.body).toContain("<dt>Origem</dt><dd>Marcado pelo link</dd>");
    expect(detalhe.body).toContain("Horário marcado em");
    expect(detalhe.body).toContain("pelo cliente, no link.");
    expect(detalhe.body).not.toContain("por outra pessoa da equipe");
    expect(feito.id).toBe(id);

    const idPainel = (await agendamentosDe(ag, empA)).find((x) => x.origem === "painel")?.id ?? "";
    const detalhePainel = await obter(s, `/painel/agenda/${idPainel}`);
    expect(detalhePainel.body).not.toContain("WhatsApp");
    expect(detalhePainel.body).not.toContain("Marcado pelo link");
    expect(detalhePainel.body).not.toContain("pelo cliente, no link");
    expect(detalhePainel.body).toContain("por outra pessoa da equipe");
  });

  it("marcado de verdade pela tela pública, o dono vê o selo e o telefone formatado", async () => {
    const pub = novoNavegador(a.s);
    await a.dono.query(
      "UPDATE plataforma.links_agendamento SET permitir_marcar = true WHERE empresa_id = $1",
      [empA],
    );
    const d = dia(3);
    await marcarPelaTela(
      pub,
      { codigo: codigoA, servico: servicoA, profissional: profA },
      d,
      sp(d, "15:00"),
      {
        nome: "Cliente da Tela",
        whatsapp: "11 98888-1234",
      },
    );
    const s = await entrarComo("dono@a.test");
    const lista = await obter(s, `/painel/agenda?data=${d}`);
    expect(lista.body).toContain("Cliente da Tela");
    expect(lista.body).toContain("pelo link");
    const id = (await agendamentosDe(ag, empA))[0]?.id ?? "";
    const detalhe = await obter(s, `/painel/agenda/${id}`);
    expect(detalhe.body).toContain("+55 11 98888-1234");
    expect(detalhe.body).toContain("Marcado pelo link");
    expect((await auditoriaDe(ag, empA, "agendamentos"))[0]?.ator_id).toBe(ATOR_LINK_PUBLICO);
  });
});

describe("MP4. o painel cancela e remarca um agendamento do link; a gestão reflete", () => {
  async function marcarPeloLinkDoCliente(): Promise<{ token: string; id: string; d: string }> {
    await a.dono.query(
      "UPDATE plataforma.links_agendamento SET permitir_marcar = true WHERE empresa_id = $1",
      [empA],
    );
    const d = dia(3);
    const { token } = await marcarPelaTela(
      novoNavegador(a.s),
      { codigo: codigoA, servico: servicoA, profissional: profA },
      d,
      sp(d, "10:00"),
    );
    const id = (await agendamentosDe(ag, empA))[0]?.id ?? "";
    return { token, id, d };
  }

  it("cancelar no painel: o link do cliente mostra 'cancelado'", async () => {
    const { token, id } = await marcarPeloLinkDoCliente();
    const s = await entrarComo("dono@a.test");
    const r = await postarLogado(s, `/painel/agenda/${id}/cancelar`, {
      motivo: "Cliente pediu",
      visto: "confirmado",
    });
    expect(r.statusCode).toBe(303);
    const pag = await obter(novoNavegador(a.s), urlGestao(codigoA, token));
    expect(pag.statusCode).toBe(200);
    expect(pag.body).toContain("Este agendamento foi cancelado.");
    expect(pag.body).not.toContain("Cliente pediu");
    const detalhe = await obter(s, `/painel/agenda/${id}`);
    expect(detalhe.body).toContain("Cliente pediu");
    expect(detalhe.body).toContain("pelo cliente, no link");
    expect(detalhe.body).toContain("por você");
  });

  it("remarcar no painel: continua 'pelo link', mantém o cliente, e o link do cliente mostra 'remarcado'", async () => {
    const { token, id, d } = await marcarPeloLinkDoCliente();
    const s = await entrarComo("dono@a.test");
    const r = await postarLogado(s, `/painel/agenda/${id}/remarcar`, {
      profissional: profA,
      data: dia(4),
      inicio: sp(dia(4), "15:00").toISOString(),
    });
    expect(r.statusCode).toBe(303);
    const linhas = await agendamentosDe(ag, empA);
    const antigo = linhas.find((l) => l.id === id);
    const novo = linhas.find((l) => l.id !== id);
    expect(antigo?.status).toBe("remarcado");
    expect(novo?.status).toBe("confirmado");
    expect(novo?.origem).toBe("link");
    expect(novo?.cliente_id).toBe(antigo?.cliente_id);
    const pag = await obter(novoNavegador(a.s), urlGestao(codigoA, token));
    expect(pag.body).toContain("Este agendamento foi remarcado.");
    // O novo aparece na agenda do dia como 'pelo link'.
    const lista = await obter(s, `/painel/agenda?data=${dia(4)}`);
    expect(lista.body).toContain("pelo link");
    expect(d).toBe(dia(3));
  });
});
