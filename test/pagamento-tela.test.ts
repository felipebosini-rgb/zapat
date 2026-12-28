import { randomBytes, randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { criarPlataforma } from "../src/db/plataforma.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import type { PagamentoOnline } from "../src/pagamento/online.ts";
import { criarLimiteIp } from "../src/web/limite-ip.ts";
import {
  contaComSenha,
  entrarComSucesso,
  novoNavegador,
  postarLogado,
  SENHA_BOA,
} from "./ajudantes/acesso.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  limparTudo,
  semearServico,
} from "./ajudantes/agenda.ts";
import { recuarEspera } from "./ajudantes/mercado-pago-banco.ts";
import { donoQuery, type Mundo, mundoPagamento } from "./ajudantes/pagamento.ts";
import {
  falsoComEscolha,
  ligarComChave,
  logCapturado,
  mpFalsoDeProducao,
  pagamentoOnlineDeTeste,
  pecasDePagamento,
} from "./ajudantes/pagamento-online.ts";
import {
  criarServidorDeTeste,
  extrairCsrf,
  obter,
  postarForm,
  type ServidorDeTeste,
} from "./ajudantes/web.ts";

/**
 * A tela Pagamento (fatia B2a, PR B, etapa 1): a volta só guarda a conta, a senha de novo liga, o
 * menu e a página de desligar. O Mercado Pago é o falso de produção (a conta da empresa é de produção).
 * Os casos B1 a B14 e T1 a T9 seguem o briefing da etapa 1 (seção 7).
 */

let a: Ambiente;
const URL_BASE = "https://painel.teste";
const SENHA_ERRADA = "Senha-Errada-Teste-99";

beforeAll(async () => {
  a = await abrirAmbiente(16);
});
beforeEach(async () => {
  await limparTudo(a);
});

type Escolha = ReturnType<typeof falsoComEscolha>;

interface Tela {
  readonly s: ServidorDeTeste;
  readonly mp: ReturnType<typeof mpFalsoDeProducao>;
  readonly escolha: Escolha;
}

/** Servidor com a tela de pagamento ligada (ou não). `pagamento` troca uma peça para o teste. */
async function montar(
  o: { semPagamento?: boolean; pagamento?: (base: PagamentoOnline) => PagamentoOnline } = {},
): Promise<Tela> {
  const mp = mpFalsoDeProducao();
  const escolha = falsoComEscolha(mp);
  const base = pagamentoOnlineDeTeste(a, escolha.provedor, logCapturado(), undefined, URL_BASE);
  const pagamento =
    o.semPagamento === true ? null : o.pagamento === undefined ? base : o.pagamento(base);
  const s = await criarServidorDeTeste({
    plataforma: criarPlataforma(a.pool),
    pagamento,
    limiteLink: criarLimiteIp({ maximo: 1_000_000 }),
    limiteMarcacaoLink: criarLimiteIp({ maximo: 1_000_000 }),
  });
  return { s, mp, escolha };
}

/** Uma conta com o papel e a empresa dados, logada num navegador novo. */
async function logado(
  s: ServidorDeTeste,
  email: string,
  papel: "dono" | "funcionario" | "admin_axiordos",
  empresa?: EmpresaId,
): Promise<ServidorDeTeste> {
  await contaComSenha(a.dono, {
    email,
    papel,
    ...(empresa === undefined ? {} : { empresaId: empresa }),
    nome: email,
  });
  const navegador = novoNavegador(s);
  await entrarComSucesso(navegador, email);
  return navegador;
}

/** A conta 222 com nome; a 333 sem nome (o falso responde o que foi configurado). */
function contasDeTeste(t: Tela): void {
  t.mp.controle.definirConta("222", { nome: "Maria Souza", email: "maria@exemplo.com.br" });
}

/** O `pedido` (id da espera) que a tela põe no formulário de confirmar ou de descartar. */
function pedidoDaTela(corpo: string): string {
  const m = /<input type="hidden" name="pedido" value="([^"]+)">/.exec(corpo);
  if (m?.[1] === undefined) {
    throw new Error("pedido da espera não encontrado na tela");
  }
  return m[1];
}

/** Pede a ligação pela tela (como o botão faz) e devolve o `state` do endereço de autorização. */
async function pedirEstado(dono: ServidorDeTeste): Promise<string> {
  const pagina = await obter(dono, "/painel/pagamento");
  const ligar = await postarForm(dono, "/painel/pagamento/ligar", {
    _csrf: extrairCsrf(pagina.body),
  });
  expect(ligar.statusCode).toBe(200);
  const m = /<a class="ax-botao" href="([^"]+)" rel="noreferrer">/.exec(ligar.body);
  if (m?.[1] === undefined) {
    throw new Error("link da ligação não encontrado");
  }
  return new URL(m[1].replace(/&amp;/g, "&")).searchParams.get("state") ?? "";
}

/** A volta do MP com a conta dada (o `code` vale para o último endereço pedido). */
async function voltar(dono: ServidorDeTeste, escolha: Escolha, mpUsuario: string, estado?: string) {
  const state = estado ?? (await pedirEstado(dono));
  return obter(dono, `/painel/pagamento/volta?code=${escolha.codigoDe(mpUsuario)}&state=${state}`);
}

/** Autoriza a conta pela volta e devolve o `pedido` que a tela mostra (a espera está viva). */
async function esperaDe(
  dono: ServidorDeTeste,
  escolha: Escolha,
  mpUsuario: string,
): Promise<string> {
  const volta = await voltar(dono, escolha, mpUsuario);
  expect(volta.statusCode).toBe(303);
  const tela = await obter(dono, "/painel/pagamento");
  expect(tela.body).toContain("Confira a conta");
  return pedidoDaTela(tela.body);
}

function confirmar(dono: ServidorDeTeste, pedido: string, senha: string) {
  return postarLogado(dono, "/painel/pagamento/confirmar", { pedido, senha });
}

async function conexoesDaEmpresa(empresa: EmpresaId) {
  return donoQuery<{ mp_usuario: string; estado: string }>(
    a,
    "SELECT mp_usuario, estado FROM public.mp_conexoes ORDER BY mp_usuario",
    [],
    empresa,
  );
}

async function versaoDaChave(empresa: EmpresaId): Promise<number> {
  const linhas = await donoQuery<{ versao: number }>(
    a,
    "SELECT versao FROM public.mp_chaves",
    [],
    empresa,
  );
  return linhas[0]?.versao ?? 0;
}

async function comoDono(empresa: EmpresaId, sql: string, valores: unknown[] = []): Promise<void> {
  await comoDonoAtor(a.dono, empresa, a.ator, (c) => c.query(sql, valores));
}

describe("B. a tela de confirmação, a senha e os papéis", () => {
  it("B1. volta só guarda; a tela mostra a conta; a senha certa liga", async () => {
    const m: Mundo = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    contasDeTeste(t);
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const volta = await voltar(dono, t.escolha, "222");
    expect(volta.statusCode).toBe(303);
    expect(volta.headers.location).toBe("/painel/pagamento");
    expect(await conexoesDaEmpresa(m.empresa)).toEqual([]);

    const tela = await obter(dono, "/painel/pagamento");
    expect(tela.body).toContain("Maria Souza (m***@exemplo.com.br)");
    const confirmado = await confirmar(dono, pedidoDaTela(tela.body), SENHA_BOA);
    expect(confirmado.statusCode).toBe(303);
    expect(confirmado.headers.location).toBe("/painel/pagamento?ok=ligada");
    expect(await conexoesDaEmpresa(m.empresa)).toEqual([{ mp_usuario: "222", estado: "ligada" }]);

    const depois = await obter(dono, "/painel/pagamento?ok=ligada");
    expect(depois.body).toContain("Maria Souza (m***@exemplo.com.br)");
    expect(depois.body).toContain("Conta ligada.");
    await t.s.fechar();
  });

  it("B2. senha errada: 401, a mesma espera, um evento, a senha não volta na página; a certa depois liga", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    contasDeTeste(t);
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pedido = await esperaDe(dono, t.escolha, "222");

    const errada = await confirmar(dono, pedido, SENHA_ERRADA);
    expect(errada.statusCode).toBe(401);
    expect(errada.body).toContain("Senha incorreta.");
    expect(errada.body).not.toContain(SENHA_ERRADA);
    expect(await conexoesDaEmpresa(m.empresa)).toEqual([]);

    const viva = await donoQuery<{ id: string; tem_acesso: boolean }>(
      a,
      "SELECT id, acesso IS NOT NULL AS tem_acesso FROM public.mp_autorizacoes WHERE desfecho IS NULL",
      [],
      m.empresa,
    );
    expect(viva).toEqual([{ id: pedido, tem_acesso: true }]);

    const eventos = await donoQuery<{ tipo: string }>(
      a,
      "SELECT tipo FROM plataforma.eventos_acesso WHERE tipo LIKE 'senha_de_novo%'",
    );
    expect(eventos).toEqual([{ tipo: "senha_de_novo_falhou" }]);

    const certa = await confirmar(dono, pedido, SENHA_BOA);
    expect(certa.headers.location).toBe("/painel/pagamento?ok=ligada");
    await t.s.fechar();
  });

  it("B3. funcionário: 403 nas sete rotas; nada muda; sem o item Pagamento no menu", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    contasDeTeste(t);
    await ligarComChave(a, t.mp, m.empresa, "111");
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pedido = await esperaDe(dono, t.escolha, "222");
    const funcionario = await logado(t.s, "func@a.test", "funcionario", m.empresa);

    const respostas = [
      await obter(funcionario, "/painel/pagamento"),
      await postarLogado(funcionario, "/painel/pagamento/ligar", {}),
      await obter(funcionario, `/painel/pagamento/volta?code=${t.escolha.codigoDe("222")}&state=x`),
      await postarLogado(funcionario, "/painel/pagamento/confirmar", { pedido, senha: SENHA_BOA }),
      await postarLogado(funcionario, "/painel/pagamento/descartar", { pedido }),
      await obter(funcionario, "/painel/pagamento/desligar"),
      await postarLogado(funcionario, "/painel/pagamento/desligar", {}),
    ];
    for (const r of respostas) {
      expect(r.statusCode).toBe(403);
    }
    expect(await conexoesDaEmpresa(m.empresa)).toEqual([{ mp_usuario: "111", estado: "ligada" }]);
    const tela = await obter(dono, "/painel/pagamento");
    expect(tela.body).toContain("Confira a conta");
    expect(tela.body).toContain(pedido);
    expect((await obter(funcionario, "/painel")).body).not.toContain('href="/painel/pagamento"');
    await t.s.fechar();
  });

  it("B4. administrador atuando: 403 nas sete; nada muda; /painel sem o link", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    contasDeTeste(t);
    await ligarComChave(a, t.mp, m.empresa, "111");
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pedido = await esperaDe(dono, t.escolha, "222");
    const admin = await logado(t.s, "admin@axiordos.test", "admin_axiordos");
    expect((await postarLogado(admin, "/admin/atuar", { empresa_id: m.empresa })).statusCode).toBe(
      303,
    );

    const respostas = [
      await obter(admin, "/painel/pagamento"),
      await postarLogado(admin, "/painel/pagamento/ligar", {}),
      await obter(admin, `/painel/pagamento/volta?code=${t.escolha.codigoDe("222")}&state=x`),
      await postarLogado(admin, "/painel/pagamento/confirmar", { pedido, senha: SENHA_BOA }),
      await postarLogado(admin, "/painel/pagamento/descartar", { pedido }),
      await obter(admin, "/painel/pagamento/desligar"),
      await postarLogado(admin, "/painel/pagamento/desligar", {}),
    ];
    for (const r of respostas) {
      expect(r.statusCode).toBe(403);
    }
    expect(await conexoesDaEmpresa(m.empresa)).toEqual([{ mp_usuario: "111", estado: "ligada" }]);
    expect((await obter(admin, "/painel")).body).not.toContain('href="/painel/pagamento"');
    await t.s.fechar();
  });

  it("B5. dez senhas erradas: 401 cada; a 11ª, certa, dá 429; a conta não liga; o login do dono segue", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    contasDeTeste(t);
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pedido = await esperaDe(dono, t.escolha, "222");

    for (let i = 0; i < 10; i++) {
      expect((await confirmar(dono, pedido, `${SENHA_ERRADA}-${i}`)).statusCode).toBe(401);
    }
    const bloqueada = await confirmar(dono, pedido, SENHA_BOA);
    expect(bloqueada.statusCode).toBe(429);
    expect(bloqueada.body).toContain("Muitas tentativas. Tente de novo em alguns minutos.");
    expect(await conexoesDaEmpresa(m.empresa)).toEqual([]);

    const outroNavegador = novoNavegador(t.s);
    const login = await entrarComSucesso(outroNavegador, "dono@a.test");
    expect(login.statusCode).toBe(303);
    await t.s.fechar();
  });

  it("B6. POSTs inválidos: 403 sem _csrf, 400 sem pedido, pedido errado, senha vazia e de 1025 letras; sem tentativa nova", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    contasDeTeste(t);
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pedido = await esperaDe(dono, t.escolha, "222");
    const antes = await donoQuery<{ n: number }>(
      a,
      "SELECT count(*)::int AS n FROM plataforma.tentativas_login",
    );

    expect(
      (await postarForm(dono, "/painel/pagamento/confirmar", { pedido, senha: SENHA_BOA }))
        .statusCode,
    ).toBe(403);
    expect(
      (await postarLogado(dono, "/painel/pagamento/confirmar", { senha: SENHA_BOA })).statusCode,
    ).toBe(400);
    expect(
      (await postarLogado(dono, "/painel/pagamento/confirmar", { pedido: "xyz", senha: SENHA_BOA }))
        .statusCode,
    ).toBe(400);
    expect((await confirmar(dono, pedido, "")).statusCode).toBe(400);
    expect((await confirmar(dono, pedido, "a".repeat(1025))).statusCode).toBe(400);

    const depois = await donoQuery<{ n: number }>(
      a,
      "SELECT count(*)::int AS n FROM plataforma.tentativas_login",
    );
    expect(depois[0]?.n).toBe(antes[0]?.n);
    expect((await obter(dono, "/painel/pagamento")).body).toContain("Confira a conta");
    await t.s.fechar();
  });

  it("B7. sem o nome da conta: 'Ele não informou o nome.' com o número; confirmar liga", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    t.mp.controle.falhaDaConta = "sem_rede";
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const pedido = await esperaDe(dono, t.escolha, "222");
    const tela = await obter(dono, "/painel/pagamento");
    expect(tela.body).toContain("de número <strong>222</strong>");
    expect(tela.body).toContain("Ele não informou o nome.");
    expect((await confirmar(dono, pedido, SENHA_BOA)).headers.location).toBe(
      "/painel/pagamento?ok=ligada",
    );
    expect(await conexoesDaEmpresa(m.empresa)).toEqual([{ mp_usuario: "222", estado: "ligada" }]);
    await t.s.fechar();
  });

  it("B8. com a 111 ligada, autorizar a 222: a frase de 'outra' conta; a troca só na confirmação", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    contasDeTeste(t);
    await ligarComChave(a, t.mp, m.empresa, "111");
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pedido = await esperaDe(dono, t.escolha, "222");

    const tela = await obter(dono, "/painel/pagamento");
    expect(tela.body).toContain(
      "Hoje os pagamentos vão para a conta de número 111. Depois de confirmar, os novos vão para a conta Maria Souza (m***@exemplo.com.br), número 222. As devoluções de pagamentos já feitos continuam saindo da conta de número 111.",
    );
    expect(await conexoesDaEmpresa(m.empresa)).toEqual([{ mp_usuario: "111", estado: "ligada" }]);

    await confirmar(dono, pedido, SENHA_BOA);
    expect(await conexoesDaEmpresa(m.empresa)).toEqual([
      { mp_usuario: "111", estado: "encerrando" },
      { mp_usuario: "222", estado: "ligada" },
    ]);
    await t.s.fechar();
  });

  it("B8b. a mesma conta 111: a frase da mesma conta, sem 'Hoje os pagamentos vão'; confirmar renova a chave", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    t.mp.controle.definirConta("111", { nome: "Maria Souza", email: "maria@exemplo.com.br" });
    await ligarComChave(a, t.mp, m.empresa, "111");
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const versaoAntes = await versaoDaChave(m.empresa);
    const pedido = await esperaDe(dono, t.escolha, "111");

    const tela = await obter(dono, "/painel/pagamento");
    expect(tela.body).toContain(
      "É a mesma conta que já está ligada. Confirme para renovar a ligação.",
    );
    expect(tela.body).not.toContain("Hoje os pagamentos vão");

    await confirmar(dono, pedido, SENHA_BOA);
    expect(await conexoesDaEmpresa(m.empresa)).toEqual([{ mp_usuario: "111", estado: "ligada" }]);
    expect(await versaoDaChave(m.empresa)).toBe(versaoAntes + 1);
    await t.s.fechar();
  });

  it("B8c. conta 111 sem acesso: as duas frases de sem acesso (outra e mesma), sem falar de devoluções", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    contasDeTeste(t);
    const { conexaoId } = await ligarComChave(a, t.mp, m.empresa, "111");
    const versao = await versaoDaChave(m.empresa);
    await pecasDePagamento(a, t.mp, logCapturado()).conexoes.marcarSemAcesso(
      m.empresa,
      conexaoId,
      versao,
    );
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    await esperaDe(dono, t.escolha, "222");
    const outra = await obter(dono, "/painel/pagamento");
    expect(outra.body).toContain(
      "A conta de número 111 parou de cobrar. Depois de confirmar, os novos pagamentos vão para a conta Maria Souza (m***@exemplo.com.br), número 222.",
    );
    expect(outra.body).not.toContain("devoluções");

    await esperaDe(dono, t.escolha, "111");
    const mesma = await obter(dono, "/painel/pagamento");
    expect(mesma.body).toContain(
      "É a mesma conta que parou de cobrar. Confirme para ela voltar a cobrar.",
    );
    expect(mesma.body).not.toContain("devoluções");
    await t.s.fechar();
  });

  it("B9. 'Não é esta conta': 303 sem aviso; desfecho descartada e acesso e renovação nulos; a tela volta à 111", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    contasDeTeste(t);
    await ligarComChave(a, t.mp, m.empresa, "111");
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pedido = await esperaDe(dono, t.escolha, "222");

    const r = await postarLogado(dono, "/painel/pagamento/descartar", { pedido });
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("/painel/pagamento");
    const desfecho = await donoQuery<{
      desfecho: string;
      sem_acesso: boolean;
      sem_renovacao: boolean;
    }>(
      a,
      "SELECT desfecho, acesso IS NULL AS sem_acesso, renovacao IS NULL AS sem_renovacao FROM public.mp_autorizacoes WHERE id = $1",
      [pedido],
      m.empresa,
    );
    expect(desfecho).toEqual([{ desfecho: "descartada", sem_acesso: true, sem_renovacao: true }]);
    const tela = await obter(dono, "/painel/pagamento");
    expect(tela.body).toContain("Os pagamentos vão para a conta de número 111.");
    expect(tela.body).not.toContain("Confira a conta");
    await t.s.fechar();
  });

  it("B9b. descartar com pedido velho, ou sem pedido: 303 para a tela, e a espera viva continua", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    contasDeTeste(t);
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    await esperaDe(dono, t.escolha, "222");

    for (const pedido of [randomUUID(), ""]) {
      const r = await postarLogado(dono, "/painel/pagamento/descartar", { pedido });
      expect(r.statusCode).toBe(303);
      expect(r.headers.location).toBe("/painel/pagamento");
      expect((await obter(dono, "/painel/pagamento")).body).toContain("Confira a conta");
    }
    await t.s.fechar();
  });

  it("B10. outro dono da mesma empresa, e o mesmo dono em outro navegador: não veem a espera; confirmar dá expirada", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    contasDeTeste(t);
    const dono1 = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pedido = await esperaDe(dono1, t.escolha, "222");
    const dono2 = await logado(t.s, "outro@a.test", "dono", m.empresa);
    const dono1b = novoNavegador(t.s);
    await entrarComSucesso(dono1b, "dono@a.test");

    for (const quem of [dono2, dono1b]) {
      const tela = await obter(quem, "/painel/pagamento");
      expect(tela.body).not.toContain("Confira a conta");
      expect(tela.body).not.toContain(pedido);
      const r = await confirmar(quem, pedido, SENHA_BOA);
      expect(r.statusCode).toBe(303);
      expect(r.headers.location).toBe("/painel/pagamento?aviso=expirada");
    }
    expect(await conexoesDaEmpresa(m.empresa)).toEqual([]);
    await t.s.fechar();
  });

  it("B10b. duas abas: a 222 e depois a 333; confirmar a 222 dá expirada, nada liga, e a tela mostra a 333", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    contasDeTeste(t);
    t.mp.controle.definirConta("333", { nome: null, email: null });
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pedido222 = await esperaDe(dono, t.escolha, "222");
    await esperaDe(dono, t.escolha, "333");

    const r = await confirmar(dono, pedido222, SENHA_BOA);
    expect(r.headers.location).toBe("/painel/pagamento?aviso=expirada");
    expect(await conexoesDaEmpresa(m.empresa)).toEqual([]);
    const tela = await obter(dono, "/painel/pagamento?aviso=expirada");
    expect(tela.body).toContain("não vale mais. Confira a conta abaixo.");
    expect(tela.body).toContain("de número <strong>333</strong>");
    await t.s.fechar();
  });

  it("B11. desligar com 0, 1 e 2 serviços cobrando (e um desativado cobrando, que não conta)", async () => {
    await cenarioDesligar(0, "dono0@a.test");
    await cenarioDesligar(1, "dono1@a.test");
    await cenarioDesligar(2, "dono2@a.test");
  });

  it("B12. sem pagamento no ambiente: 404 nas sete rotas para o dono; /painel sem o item", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar({ semPagamento: true });
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pedido = randomUUID();
    const respostas = [
      await obter(dono, "/painel/pagamento"),
      await postarLogado(dono, "/painel/pagamento/ligar", {}),
      await obter(dono, "/painel/pagamento/volta?code=a&state=b"),
      await postarLogado(dono, "/painel/pagamento/confirmar", { pedido, senha: SENHA_BOA }),
      await postarLogado(dono, "/painel/pagamento/descartar", { pedido }),
      await obter(dono, "/painel/pagamento/desligar"),
      await postarLogado(dono, "/painel/pagamento/desligar", {}),
    ];
    for (const r of respostas) {
      expect(r.statusCode).toBe(404);
    }
    expect((await obter(dono, "/painel")).body).not.toContain('href="/painel/pagamento"');
    await t.s.fechar();
  });

  it("B12b. com pagamento: as sete páginas do dono têm o link Pagamento", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    for (const pagina of [
      "/painel",
      "/painel/financeiro",
      "/painel/secretaria",
      "/painel/servicos",
      "/painel/agenda",
      "/painel/link",
      "/painel/aparencia",
    ]) {
      const r = await obter(dono, pagina);
      expect(r.statusCode, pagina).toBe(200);
      expect(r.body, pagina).toContain('href="/painel/pagamento"');
    }
    await t.s.fechar();
  });

  it("B13. dono da empresa B: não vê, não confirma, não descarta e não desliga a conta da A", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const outra = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    contasDeTeste(t);
    await ligarComChave(a, t.mp, m.empresa, "111");
    const donoA = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pedido = await esperaDe(donoA, t.escolha, "222");
    const donoB = await logado(t.s, "dona@b.test", "dono", outra.empresa);

    const tela = await obter(donoB, "/painel/pagamento");
    expect(tela.body).not.toContain("Confira a conta");
    expect(tela.body).not.toContain("111");
    expect((await confirmar(donoB, pedido, SENHA_BOA)).headers.location).toBe(
      "/painel/pagamento?aviso=expirada",
    );
    expect((await postarLogado(donoB, "/painel/pagamento/descartar", { pedido })).statusCode).toBe(
      303,
    );
    await postarLogado(donoB, "/painel/pagamento/desligar", {});

    expect(await conexoesDaEmpresa(m.empresa)).toEqual([{ mp_usuario: "111", estado: "ligada" }]);
    expect((await obter(donoA, "/painel/pagamento")).body).toContain("Confira a conta");
    await t.s.fechar();
  });

  it("B14. volta com error, com state de outra sessão, e com code repetido com espera viva", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    contasDeTeste(t);
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const recusou = await obter(dono, "/painel/pagamento/volta?error=access_denied&state=x");
    expect(recusou.headers.location).toBe("/painel/pagamento?aviso=recusada");

    const estado = await pedirEstado(dono);
    const outroNavegador = novoNavegador(t.s);
    await entrarComSucesso(outroNavegador, "dono@a.test");
    const deOutraSessao = await obter(
      outroNavegador,
      `/painel/pagamento/volta?code=${t.escolha.codigoDe("222")}&state=${estado}`,
    );
    expect(deOutraSessao.headers.location).toBe("/painel/pagamento?aviso=expirada");

    const codigo = t.escolha.codigoDe("222");
    const primeira = await obter(dono, `/painel/pagamento/volta?code=${codigo}&state=${estado}`);
    expect(primeira.headers.location).toBe("/painel/pagamento");
    const repetida = await obter(dono, `/painel/pagamento/volta?code=${codigo}&state=${estado}`);
    expect(repetida.headers.location).toBe("/painel/pagamento");
    expect(t.mp.controle.chamadas.trocarCodigo).toBe(1);
    await t.s.fechar();
  });
});

describe("T. a tela, as situações e os erros", () => {
  it("T1. renovação recusada: com a data no fuso da empresa; passada, sem data; botão 'Ligar a conta de novo'", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    const { conexaoId } = await ligarComChave(a, t.mp, m.empresa, "111");
    await comoDono(
      m.empresa,
      "UPDATE public.mp_conexoes SET problema = 'renovacao_recusada' WHERE id = $1",
      [conexaoId],
    );
    await comoDono(
      m.empresa,
      "UPDATE public.mp_chaves SET expira_em = now() + interval '5 days' WHERE conexao_id = $1",
      [conexaoId],
    );
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const data = await donoQuery<{ d: string }>(
      a,
      "SELECT to_char(expira_em AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY') AS d FROM public.mp_chaves WHERE conexao_id = $1",
      [conexaoId],
      m.empresa,
    );
    const futuro = await obter(dono, "/painel/pagamento");
    expect(futuro.body).toContain(
      `O Mercado Pago não renovou a ligação. Ligue a conta de novo até ${data[0]?.d} para não parar de cobrar.`,
    );
    expect(futuro.body).toContain("Ligar a conta de novo");

    await comoDono(
      m.empresa,
      "UPDATE public.mp_chaves SET expira_em = now() - interval '1 day' WHERE conexao_id = $1",
      [conexaoId],
    );
    const passado = await obter(dono, "/painel/pagamento");
    expect(passado.body).toContain("O Mercado Pago não renovou a ligação. Ligue a conta de novo.");
    expect(passado.body).not.toContain(" até ");
    expect(passado.body).toContain("Ligar a conta de novo");
    await t.s.fechar();
  });

  it("T2. a data da ligação é a do fuso da empresa: 02:00 UTC mostra o dia anterior", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    const { conexaoId } = await ligarComChave(a, t.mp, m.empresa, "111");
    await comoDono(
      m.empresa,
      "UPDATE public.mp_conexoes SET ligada_em = '2027-02-10T02:00:00Z' WHERE id = $1",
      [conexaoId],
    );
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    expect((await obter(dono, "/painel/pagamento")).body).toContain("Ligada desde 09/02/2027.");
    await t.s.fechar();
  });

  it("T3. sem acesso e sem espera: aviso e botões; sem conta: o texto dos requisitos, também na página de ligar", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const semConta = await obter(dono, "/painel/pagamento");
    expect(semConta.body).toContain("Antes de ligar, confira na sua conta do Mercado Pago:");
    expect(semConta.body).toContain("Ligar a conta do Mercado Pago");
    const ligar = await postarLogado(dono, "/painel/pagamento/ligar", {});
    expect(ligar.body).toContain("Antes de ligar, confira na sua conta do Mercado Pago:");

    const { conexaoId } = await ligarComChave(a, t.mp, m.empresa, "111");
    await pecasDePagamento(a, t.mp, logCapturado()).conexoes.marcarSemAcesso(
      m.empresa,
      conexaoId,
      await versaoDaChave(m.empresa),
    );
    const semAcesso = await obter(dono, "/painel/pagamento");
    expect(semAcesso.body).toContain("A conta de número 111 parou de cobrar. Ligue de novo.");
    expect(semAcesso.body).toContain("Ligar a conta de novo");
    expect(semAcesso.body).toContain('href="/painel/pagamento/desligar"');
    await t.s.fechar();
  });

  it("T4. ?ok=ligada sem conta e ?ok=desligada com conta: nenhum dos dois avisos", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    expect((await obter(dono, "/painel/pagamento?ok=ligada")).body).not.toContain("Conta ligada.");
    await ligarComChave(a, t.mp, m.empresa, "111");
    expect((await obter(dono, "/painel/pagamento?ok=desligada")).body).not.toContain(
      "Conta desligada.",
    );
    await t.s.fechar();
  });

  it("T5. rótulo com HTML sai escapado", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    t.mp.controle.definirConta("222", { nome: "<b>Ana</b>", email: "ana@exemplo.com.br" });
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    await esperaDe(dono, t.escolha, "222");
    const tela = await obter(dono, "/painel/pagamento");
    expect(tela.body).toContain("&lt;b&gt;Ana&lt;/b&gt;");
    expect(tela.body).not.toContain("<b>Ana");
    await t.s.fechar();
  });

  it("T6. confirmar que lança: 303 com falhou, log com o código e sem o CPF", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar({
      pagamento: (base) => ({
        ...base,
        confirmarLigacao: () => Promise.reject(new Error("CPF 123.456.789-00")),
      }),
    });
    contasDeTeste(t);
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pedido = await esperaDe(dono, t.escolha, "222");
    const r = await confirmar(dono, pedido, SENHA_BOA);
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("/painel/pagamento?aviso=falhou");
    const log = t.s.logs.texto();
    expect(log).toContain('"codigo":"erro_interno"');
    expect(log).not.toContain("123.456.789-00");
    await t.s.fechar();
  });

  it("T7. clique duplo em confirmar: os dois dão ?ok=ligada, e a versão da chave não sobe na segunda", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    contasDeTeste(t);
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pedido = await esperaDe(dono, t.escolha, "222");
    const primeira = await confirmar(dono, pedido, SENHA_BOA);
    expect(primeira.headers.location).toBe("/painel/pagamento?ok=ligada");
    const versao = await versaoDaChave(m.empresa);
    const segunda = await confirmar(dono, pedido, SENHA_BOA);
    expect(segunda.headers.location).toBe("/painel/pagamento?ok=ligada");
    expect(await versaoDaChave(m.empresa)).toBe(versao);
    await t.s.fechar();
  });

  it("T8. espera vencida: senha errada dá 401 com o aviso de pedido vencido; senha certa dá expirada", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    contasDeTeste(t);
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pedido = await esperaDe(dono, t.escolha, "222");
    await recuarEspera(a, m.empresa, pedido, 16 * 60);

    const errada = await confirmar(dono, pedido, SENHA_ERRADA);
    expect(errada.statusCode).toBe(401);
    expect(errada.body).toContain("O pedido de ligação expirou. Comece de novo.");
    const certa = await confirmar(dono, pedido, SENHA_BOA);
    expect(certa.headers.location).toBe("/painel/pagamento?aviso=expirada");
    await t.s.fechar();
  });

  it("T9. log do servidor depois de uma ligação completa (um erro e um acerto): sem senha, nome, e-mail, código ou estado", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    contasDeTeste(t);
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const estado = await pedirEstado(dono);
    const codigo = t.escolha.codigoDe("222");
    await obter(dono, `/painel/pagamento/volta?code=${codigo}&state=${estado}`);
    const tela = await obter(dono, "/painel/pagamento");
    const pedido = pedidoDaTela(tela.body);
    await confirmar(dono, pedido, SENHA_ERRADA);
    await confirmar(dono, pedido, SENHA_BOA);

    const log = t.s.logs.texto();
    for (const segredo of [SENHA_BOA, SENHA_ERRADA, "Maria Souza", "maria@", codigo, estado]) {
      expect(log).not.toContain(segredo);
    }
    await t.s.fechar();
  });

  it("T10. conta ligada: o texto dos serviços que cobram ao reservar, com 0, 1 e 2", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    await ligarComChave(a, t.mp, m.empresa, "111");
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    // O mundo tem um serviço que cobra (o Corte).
    expect((await obter(dono, "/painel/pagamento")).body).toContain("1 serviço cobra ao reservar.");
    const extra = await semearServico(a, m.empresa, { nome: "Extra", precoCentavos: 3000 });
    await comoDono(m.empresa, "UPDATE public.servicos SET cobrar_online = true WHERE id = $1", [
      extra,
    ]);
    expect((await obter(dono, "/painel/pagamento")).body).toContain(
      "2 serviços cobram ao reservar.",
    );
    await comoDono(
      m.empresa,
      "UPDATE public.servicos SET cobrar_online = false WHERE empresa_id = $1",
      [m.empresa],
    );
    expect((await obter(dono, "/painel/pagamento")).body).toContain(
      "Nenhum serviço cobra ao reservar.",
    );
    await t.s.fechar();
  });

  it("T11. nome ilegível na conexão ligada: a tela abre com 'de número 111', e desligar abre e desliga", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    const { conexaoId } = await ligarComChave(a, t.mp, m.empresa, "111");
    // Um valor que começa como cifra e não decifra (40 bytes aleatórios depois do formato).
    await comoDono(m.empresa, "UPDATE public.mp_conexoes SET rotulo = $2 WHERE id = $1", [
      conexaoId,
      Buffer.concat([Buffer.from([0x01]), randomBytes(40)]),
    ]);
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const tela = await obter(dono, "/painel/pagamento");
    expect(tela.statusCode).toBe(200);
    expect(tela.body).toContain("de número 111");
    expect((await obter(dono, "/painel/pagamento/desligar")).statusCode).toBe(200);
    const desligou = await postarLogado(dono, "/painel/pagamento/desligar", {});
    expect(desligou.headers.location).toBe("/painel/pagamento?ok=desligada");
    await t.s.fechar();
  });

  it("T12. renovação recusada numa conexão sem chave: o aviso sai sem data", async () => {
    const m = await mundoPagamento(a);
    const t = await montar();
    await comoDono(
      m.empresa,
      "UPDATE public.mp_conexoes SET problema = 'renovacao_recusada' WHERE id = $1",
      [m.conexao],
    );
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const tela = await obter(dono, "/painel/pagamento");
    expect(tela.body).toContain("O Mercado Pago não renovou a ligação. Ligue a conta de novo.");
    expect(tela.body).not.toContain(" até ");
    expect(tela.body).toContain("Ligar a conta de novo");
    await t.s.fechar();
  });
});

/**
 * Um dono com a 111 ligada e um serviço a mais cobrando (ou nenhum), mais um desativado que cobra.
 * A página de desligar diz quantos "Paga ao reservar" ficam sem cobrança; o GET não muda nada.
 */
async function cenarioDesligar(cobrando: number, email: string): Promise<void> {
  const m = await mundoPagamento(a, { conexao: false });
  const t = await montar();
  if (cobrando === 0) {
    await comoDono(
      m.empresa,
      "UPDATE public.servicos SET cobrar_online = false WHERE empresa_id = $1",
      [m.empresa],
    );
  }
  if (cobrando === 2) {
    const extra = await semearServico(a, m.empresa, { nome: "Extra", precoCentavos: 3000 });
    await comoDono(m.empresa, "UPDATE public.servicos SET cobrar_online = true WHERE id = $1", [
      extra,
    ]);
  }
  const inativo = await semearServico(a, m.empresa, { nome: "Antigo", ativo: false });
  await comoDono(m.empresa, "UPDATE public.servicos SET cobrar_online = true WHERE id = $1", [
    inativo,
  ]);
  await ligarComChave(a, t.mp, m.empresa, "111");
  const dono = await logado(t.s, email, "dono", m.empresa);

  const texto =
    cobrando === 0
      ? "Nenhum serviço cobra ao reservar."
      : cobrando === 1
        ? '1 serviço "Paga ao reservar" deixa de ser marcado pelo link e pela secretária até você ligar uma conta ou mudá-lo para "Paga no local".'
        : '2 serviços "Paga ao reservar" deixam de ser marcados pelo link e pela secretária até você ligar uma conta ou mudá-los para "Paga no local".';
  const pagina = await obter(dono, "/painel/pagamento/desligar");
  expect(pagina.statusCode).toBe(200);
  expect(pagina.body).toContain("Você vai desligar a conta de número 111.");
  // A frase passa pelo `html` (escapada): as aspas viram `&quot;`, e o navegador mostra as aspas.
  expect(pagina.body).toContain(texto.replaceAll('"', "&quot;"));
  expect(await conexoesDaEmpresa(m.empresa)).toEqual([{ mp_usuario: "111", estado: "ligada" }]);

  const desligou = await postarLogado(dono, "/painel/pagamento/desligar", {});
  expect(desligou.headers.location).toBe("/painel/pagamento?ok=desligada");
  expect(await conexoesDaEmpresa(m.empresa)).toEqual([{ mp_usuario: "111", estado: "encerrando" }]);
  const semConta = await obter(dono, "/painel/pagamento/desligar");
  expect(semConta.statusCode).toBe(303);
  expect(semConta.headers.location).toBe("/painel/pagamento");
  await t.s.fechar();
}
