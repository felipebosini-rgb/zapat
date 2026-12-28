import { randomBytes, randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { EnvioDeAvisos } from "../src/avisos/envio.ts";
import { criarPlataforma, type Plataforma } from "../src/db/plataforma.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { criarMercadoPagoFalso } from "../src/pagamento/falso.ts";
import type { PagamentoOnline } from "../src/pagamento/online.ts";
import { aguardarTarefasPosteriores } from "../src/web/contexto.ts";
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
import { criarConta } from "./ajudantes/banco.ts";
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

/**
 * Servidor com a tela de pagamento ligada (ou não). `pagamento` troca uma peça para o teste;
 * `plataforma` envolve a plataforma real; `ambiente` põe a configuração do MP em ambiente de teste.
 */
async function montar(
  o: {
    semPagamento?: boolean;
    pagamento?: (base: PagamentoOnline) => PagamentoOnline;
    plataforma?: (base: Plataforma) => Plataforma;
    ambiente?: "teste";
    /** Os avisos de e-mail trocados (B2a, PR C): sem ele, o envio real com o enviador falso. */
    avisos?: EnvioDeAvisos;
  } = {},
): Promise<Tela> {
  // O falso casa com o ambiente da configuração (como P1 em pagamento-ligar): conta de outro ambiente não aparece.
  const mp = o.ambiente === "teste" ? criarMercadoPagoFalso() : mpFalsoDeProducao();
  const escolha = falsoComEscolha(mp);
  const base = pagamentoOnlineDeTeste(
    a,
    escolha.provedor,
    logCapturado(),
    undefined,
    URL_BASE,
    o.ambiente,
  );
  const pagamento =
    o.semPagamento === true ? null : o.pagamento === undefined ? base : o.pagamento(base);
  const plataformaReal = criarPlataforma(a.pool);
  const s = await criarServidorDeTeste({
    plataforma: o.plataforma === undefined ? plataformaReal : o.plataforma(plataformaReal),
    pagamento,
    limiteLink: criarLimiteIp({ maximo: 1_000_000 }),
    limiteMarcacaoLink: criarLimiteIp({ maximo: 1_000_000 }),
    ...(o.avisos === undefined ? {} : { avisos: o.avisos }),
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
    const vazia = await confirmar(dono, pedido, "");
    expect(vazia.statusCode).toBe(400);
    expect(vazia.body).toContain("Informe a senha.");
    const longa = await confirmar(dono, pedido, "a".repeat(1025));
    expect(longa.statusCode).toBe(400);
    expect(longa.body).toContain("A senha é muito longa.");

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
      "UPDATE public.mp_chaves SET expira_em = '2099-02-10T02:00:00Z' WHERE conexao_id = $1",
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
    // 02:00 UTC do dia 10 é o dia 9 em São Paulo: a data sai no fuso da empresa.
    expect(data[0]?.d).toBe("09/02/2099");
    expect(futuro.body).toContain(
      `O Mercado Pago não renovou a ligação. Ligue a conta de novo antes de ${data[0]?.d} para não parar de cobrar.`,
    );
    expect(futuro.body).toContain("antes de 09/02/2099");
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
    expect(errada.body).not.toContain("não vale mais");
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

describe("C. aviso de conta trocada, sessão e pedido (correção 1 da PR B)", () => {
  it("C1. 222 e depois 333; senha errada com o pedido da 222: 401, aviso de espera, a 333 na tela; nada liga", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    contasDeTeste(t);
    t.mp.controle.definirConta("333", { nome: null, email: null });
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pedido222 = await esperaDe(dono, t.escolha, "222");
    await esperaDe(dono, t.escolha, "333");

    const errada = await confirmar(dono, pedido222, SENHA_ERRADA);
    expect(errada.statusCode).toBe(401);
    expect(errada.body).toContain("Senha incorreta.");
    expect(errada.body).toContain("não vale mais. Confira a conta abaixo.");
    expect(errada.body).toContain("de número <strong>333</strong>");
    expect(await conexoesDaEmpresa(m.empresa)).toEqual([]);
    await t.s.fechar();
  });

  it("C1b. mesmo caso com senha vazia (400 'Informe a senha.') e com senha de 1025 letras (400 'muito longa')", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    contasDeTeste(t);
    t.mp.controle.definirConta("333", { nome: null, email: null });
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pedido222 = await esperaDe(dono, t.escolha, "222");
    await esperaDe(dono, t.escolha, "333");

    const vazia = await confirmar(dono, pedido222, "");
    expect(vazia.statusCode).toBe(400);
    expect(vazia.body).toContain("Informe a senha.");
    expect(vazia.body).toContain("não vale mais. Confira a conta abaixo.");

    const longa = await confirmar(dono, pedido222, "a".repeat(1025));
    expect(longa.statusCode).toBe(400);
    expect(longa.body).toContain("A senha é muito longa.");
    expect(longa.body).toContain("não vale mais. Confira a conta abaixo.");
    expect(await conexoesDaEmpresa(m.empresa)).toEqual([]);
    await t.s.fechar();
  });

  it("C1c. 10 senhas erradas com o pedido da 222, e a 11ª certa: 429 com o bloqueio e o aviso de espera", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    contasDeTeste(t);
    t.mp.controle.definirConta("333", { nome: null, email: null });
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pedido222 = await esperaDe(dono, t.escolha, "222");
    await esperaDe(dono, t.escolha, "333");

    for (let i = 0; i < 10; i++) {
      expect((await confirmar(dono, pedido222, `${SENHA_ERRADA}-${i}`)).statusCode).toBe(401);
    }
    const bloqueada = await confirmar(dono, pedido222, SENHA_BOA);
    expect(bloqueada.statusCode).toBe(429);
    expect(bloqueada.body).toContain("Muitas tentativas");
    expect(bloqueada.body).toContain("não vale mais. Confira a conta abaixo.");
    expect(await conexoesDaEmpresa(m.empresa)).toEqual([]);
    await t.s.fechar();
  });

  it("C1d. um só pedido vivo, senha errada com ele: 401 sem o aviso de espera trocada", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    contasDeTeste(t);
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pedido = await esperaDe(dono, t.escolha, "222");

    const errada = await confirmar(dono, pedido, SENHA_ERRADA);
    expect(errada.statusCode).toBe(401);
    expect(errada.body).toContain("Senha incorreta.");
    expect(errada.body).not.toContain("não vale mais");
    await t.s.fechar();
  });

  it("C2. a sessão acaba depois da conferência da senha certa: 303 para /entrar, nada liga, a espera segue", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    // Só depois do login: a credencial é lida e a sessão da conta é encerrada antes de voltar.
    let encerrar = false;
    const t = await montar({
      plataforma: (base) => ({
        ...base,
        async credencialParaLogin(email) {
          const credencial = await base.credencialParaLogin(email);
          if (encerrar && credencial !== null) {
            await donoQuery(
              a,
              "UPDATE plataforma.sessoes SET revogada_em = now() WHERE conta_id = $1 AND revogada_em IS NULL",
              [credencial.contaId],
            );
          }
          return credencial;
        },
      }),
    });
    contasDeTeste(t);
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pedido = await esperaDe(dono, t.escolha, "222");

    encerrar = true;
    const r = await confirmar(dono, pedido, SENHA_BOA);
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("/entrar");
    expect(await conexoesDaEmpresa(m.empresa)).toEqual([]);
    const viva = await donoQuery<{ id: string }>(
      a,
      "SELECT id FROM public.mp_autorizacoes WHERE desfecho IS NULL",
      [],
      m.empresa,
    );
    expect(viva).toEqual([{ id: pedido }]);
    await t.s.fechar();
  });

  it("C3. confirmar sem pedido e sem espera: 'O pedido de ligação expirou.'; sem pedido com espera viva: 'Este pedido não vale mais.'", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    contasDeTeste(t);
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const semEspera = await postarLogado(dono, "/painel/pagamento/confirmar", { senha: SENHA_BOA });
    expect(semEspera.statusCode).toBe(400);
    expect(semEspera.body).toContain("O pedido de ligação expirou. Comece de novo.");
    expect(semEspera.body).not.toContain("não vale mais");

    await esperaDe(dono, t.escolha, "222");
    const comEspera = await postarLogado(dono, "/painel/pagamento/confirmar", { senha: SENHA_BOA });
    expect(comEspera.statusCode).toBe(400);
    expect(comEspera.body).toContain(
      "Este pedido não vale mais. Confira a conta e digite a senha de novo.",
    );
    expect(await conexoesDaEmpresa(m.empresa)).toEqual([]);
    await t.s.fechar();
  });

  it("C4. ?aviso=constructor e ?aviso=toString: 200, sem a função do protótipo na tela e sem alerta", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    for (const valor of ["constructor", "toString"]) {
      const r = await obter(dono, `/painel/pagamento?aviso=${valor}`);
      expect(r.statusCode, valor).toBe(200);
      expect(r.body, valor).not.toContain("native code");
      expect(r.body, valor).not.toContain('role="alert"');
    }
    await t.s.fechar();
  });

  it("C5. conta parada: a página de desligar diz 'continua sem ser marcado' (1 e 2 serviços); o POST desliga", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    const { conexaoId } = await ligarComChave(a, t.mp, m.empresa, "111");
    await pecasDePagamento(a, t.mp, logCapturado()).conexoes.marcarSemAcesso(
      m.empresa,
      conexaoId,
      await versaoDaChave(m.empresa),
    );
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const um = await obter(dono, "/painel/pagamento/desligar");
    expect(um.statusCode).toBe(200);
    expect(um.body).toContain(
      '1 serviço "Paga ao reservar" continua sem ser marcado pelo link e pela secretária até você ligar uma conta ou mudá-lo para "Paga no local".'.replaceAll(
        '"',
        "&quot;",
      ),
    );

    const extra = await semearServico(a, m.empresa, { nome: "Extra", precoCentavos: 3000 });
    await comoDono(m.empresa, "UPDATE public.servicos SET cobrar_online = true WHERE id = $1", [
      extra,
    ]);
    const dois = await obter(dono, "/painel/pagamento/desligar");
    expect(dois.body).toContain(
      '2 serviços "Paga ao reservar" continuam sem ser marcados pelo link e pela secretária até você ligar uma conta ou mudá-los para "Paga no local".'.replaceAll(
        '"',
        "&quot;",
      ),
    );

    const desligou = await postarLogado(dono, "/painel/pagamento/desligar", {});
    expect(desligou.headers.location).toBe("/painel/pagamento?ok=desligada");
    await t.s.fechar();
  });

  it("C6. espera viva: 'Confirme até as HH:MM.' com a hora lida do banco no fuso de São Paulo", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    contasDeTeste(t);
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pedido = await esperaDe(dono, t.escolha, "222");
    const hora = await donoQuery<{ hora: string }>(
      a,
      "SELECT to_char(confirmar_ate AT TIME ZONE 'America/Sao_Paulo', 'HH24:MI') AS hora FROM public.mp_autorizacoes WHERE id = $1",
      [pedido],
      m.empresa,
    );
    expect(hora[0]?.hora).toMatch(/^\d{2}:\d{2}$/);
    expect((await obter(dono, "/painel/pagamento")).body).toContain(
      `Confirme até as ${hora[0]?.hora}.`,
    );
    await t.s.fechar();
  });

  it("C9. senha de exatamente 1024 letras, com espera viva: 401 (não 400) e uma tentativa gasta", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    contasDeTeste(t);
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pedido = await esperaDe(dono, t.escolha, "222");
    const contar = async (): Promise<number> =>
      (
        await donoQuery<{ n: number }>(
          a,
          "SELECT count(*)::int AS n FROM plataforma.tentativas_login",
        )
      )[0]?.n ?? 0;

    const antes = await contar();
    const r = await confirmar(dono, pedido, "a".repeat(1024));
    expect(r.statusCode).toBe(401);
    expect(r.body).toContain("Senha incorreta.");
    expect((await contar()) - antes).toBe(1);
    await t.s.fechar();
  });

  it("C10. ?ok=ligada com a conta parada: sem 'Conta ligada.', com o aviso da conta parada", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    const { conexaoId } = await ligarComChave(a, t.mp, m.empresa, "111");
    await pecasDePagamento(a, t.mp, logCapturado()).conexoes.marcarSemAcesso(
      m.empresa,
      conexaoId,
      await versaoDaChave(m.empresa),
    );
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const r = await obter(dono, "/painel/pagamento?ok=ligada");
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toContain("Conta ligada.");
    expect(r.body).toContain("parou de cobrar. Ligue de novo.");
    await t.s.fechar();
  });

  it("C11. conta ligada: os links 'Desligar' e 'Ver os serviços' estão na tela", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    await ligarComChave(a, t.mp, m.empresa, "111");
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const r = await obter(dono, "/painel/pagamento");
    expect(r.body).toContain('href="/painel/pagamento/desligar"');
    expect(r.body).toContain('href="/painel/servicos">Ver os serviços');
    await t.s.fechar();
  });

  it("C12. confirmar de outro IP: o evento senha_de_novo_ok leva o IP da confirmação (login feito do padrão)", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    contasDeTeste(t);
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pedido = await esperaDe(dono, t.escolha, "222");

    const r = await postarLogado(
      dono,
      "/painel/pagamento/confirmar",
      { pedido, senha: SENHA_BOA },
      { remoteAddress: "203.0.113.9" },
    );
    expect(r.headers.location).toBe("/painel/pagamento?ok=ligada");
    const eventos = await donoQuery<{ ip: string }>(
      a,
      "SELECT host(ip) AS ip FROM plataforma.eventos_acesso WHERE tipo = 'senha_de_novo_ok'",
    );
    expect(eventos).toEqual([{ ip: "203.0.113.9" }]);
    await t.s.fechar();
  });

  it("C13. espera do ambiente de teste: 'Ambiente de teste do Mercado Pago.' com 'Confira a conta' na tela", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar({ ambiente: "teste" });
    contasDeTeste(t);
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    await esperaDe(dono, t.escolha, "222");
    const r = await obter(dono, "/painel/pagamento");
    expect(r.body).toContain("Confira a conta");
    expect(r.body).toContain("Ambiente de teste do Mercado Pago.");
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

/**
 * Avisos de teste para a tela (B2a, PR C): o envio termina só quando o teste solta. Cada chamada fica
 * anotada com a empresa; `soltar` deixa o envio terminar.
 */
function avisosQueEspera(): { avisos: EnvioDeAvisos; chamadas: EmpresaId[]; soltar: () => void } {
  const chamadas: EmpresaId[] = [];
  let soltar: () => void = () => {};
  const espera = new Promise<void>((resolver) => {
    soltar = resolver;
  });
  const resumo = { enviados: 0, falhas: 0 };
  return {
    chamadas,
    soltar: () => soltar(),
    avisos: {
      async enviarDaEmpresa(empresa) {
        chamadas.push(empresa);
        await espera;
        return resumo;
      },
      async rodada() {
        return resumo;
      },
      iniciar() {},
      async parar() {},
    },
  };
}

const esperarMs = (ms: number): Promise<void> =>
  new Promise((resolver) => setTimeout(resolver, ms));

describe("AV. o aviso da conta do Mercado Pago pela tela (B2a, PR C, etapa 2)", () => {
  it("AV-C16. confirmar pela tela: a resposta 303 chega antes de o envio terminar; uma chamada, com a empresa da sessão", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const f = avisosQueEspera();
    const t = await montar({ avisos: f.avisos });
    contasDeTeste(t);
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pedido = await esperaDe(dono, t.escolha, "222");

    const status = await Promise.race([
      confirmar(dono, pedido, SENHA_BOA).then((r) => r.statusCode),
      esperarMs(3000).then(() => 0),
    ]);
    expect(status).toBe(303);
    await esperarMs(20);
    expect(f.chamadas).toEqual([m.empresa]);

    f.soltar();
    await aguardarTarefasPosteriores(t.s.app.painel);
    expect(f.chamadas).toEqual([m.empresa]);
    await t.s.fechar();
  });

  it("AV-C16b. desligar sem conta, senha errada e pedido repetido não chamam o envio; confirmar e desligar com conta chamam uma vez cada", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const f = avisosQueEspera();
    f.soltar();
    const t = await montar({ avisos: f.avisos });
    contasDeTeste(t);
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    expect((await postarLogado(dono, "/painel/pagamento/desligar", {})).statusCode).toBe(303);
    await aguardarTarefasPosteriores(t.s.app.painel);
    expect(f.chamadas).toHaveLength(0);

    const pedido = await esperaDe(dono, t.escolha, "222");
    expect((await confirmar(dono, pedido, SENHA_ERRADA)).statusCode).toBe(401);
    await aguardarTarefasPosteriores(t.s.app.painel);
    expect(f.chamadas).toHaveLength(0);

    const certa = await confirmar(dono, pedido, SENHA_BOA);
    expect(certa.headers.location).toBe("/painel/pagamento?ok=ligada");
    await aguardarTarefasPosteriores(t.s.app.painel);
    expect(f.chamadas).toEqual([m.empresa]);

    const repetida = await confirmar(dono, pedido, SENHA_BOA);
    expect(repetida.headers.location).toBe("/painel/pagamento?ok=ligada");
    await aguardarTarefasPosteriores(t.s.app.painel);
    expect(f.chamadas).toHaveLength(1);

    expect((await postarLogado(dono, "/painel/pagamento/desligar", {})).headers.location).toBe(
      "/painel/pagamento?ok=desligada",
    );
    await aguardarTarefasPosteriores(t.s.app.painel);
    expect(f.chamadas).toHaveLength(2);
    await t.s.fechar();
  });

  it("AV-C16c. pedido vencido: a confirmação responde 'expirada' e o envio não é chamado", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const f = avisosQueEspera();
    f.soltar();
    const t = await montar({ avisos: f.avisos });
    contasDeTeste(t);
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pedido = await esperaDe(dono, t.escolha, "222");
    await recuarEspera(a, m.empresa, pedido, 16 * 60);

    const vencida = await confirmar(dono, pedido, SENHA_BOA);
    expect(vencida.headers.location).toBe("/painel/pagamento?aviso=expirada");
    await aguardarTarefasPosteriores(t.s.app.painel);
    expect(f.chamadas).toHaveLength(0);
    await t.s.fechar();
  });

  it("AV-C16d. sem avisos injetados (a montagem real), confirmar manda o aviso com o nome da conta pelo enviador falso", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const t = await montar();
    contasDeTeste(t);
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);
    const pedido = await esperaDe(dono, t.escolha, "222");

    expect((await confirmar(dono, pedido, SENHA_BOA)).headers.location).toBe(
      "/painel/pagamento?ok=ligada",
    );
    await aguardarTarefasPosteriores(t.s.app.painel);
    const enviados = t.s.enviador.enviados;
    expect(enviados.map((x) => x.assunto)).toEqual(["Conta do Mercado Pago ligada"]);
    expect(enviados[0]?.texto).toContain("Maria Souza (m***@exemplo.com.br), número 222.");
    await t.s.fechar();
  });

  it("AV-C16e. desligar com o envio preso (D14): 303 em menos de 3 s, com o envio ainda preso; uma chamada, com a empresa da sessão", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const f = avisosQueEspera();
    const t = await montar({ avisos: f.avisos });
    contasDeTeste(t);
    await ligarComChave(a, t.mp, m.empresa, "222");
    const dono = await logado(t.s, "dono@a.test", "dono", m.empresa);

    const status = await Promise.race([
      postarLogado(dono, "/painel/pagamento/desligar", {}).then((r) => r.statusCode),
      esperarMs(3000).then(() => 0),
    ]);
    expect(status).toBe(303);
    await esperarMs(20);
    expect(f.chamadas).toEqual([m.empresa]);

    f.soltar();
    await aguardarTarefasPosteriores(t.s.app.painel);
    expect(f.chamadas).toEqual([m.empresa]);
    await t.s.fechar();
  });

  it("AV-C16f. servidor sem pagamento com um 'ligada' na fila (D15): 1 e-mail, com o número e sem o nome da conta, e 'Veja em Pagamento qual conta recebe agora.'", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const conta = await criarConta(a.dono, {
      email: `ana-${randomBytes(4).toString("hex")}@teste.local`,
      nome: "Ana Dona",
      papel: "dono",
      empresaId: m.empresa,
      ativo: true,
    });
    const conexao = randomUUID();
    const conteudo = JSON.stringify({
      evento: "ligada",
      conexaoId: conexao,
      contaNumero: "222",
      autorNome: "Bruno Dono",
    });
    await comoDonoAtor(a.dono, m.empresa, a.ator, (c) =>
      c.query(
        `INSERT INTO public.avisos_email (empresa_id, conta_id, tipo, conteudo, chave)
         VALUES ($1, $2, 'pagamento', $3::jsonb, $4)`,
        [m.empresa, conta, conteudo, `ligada:${conexao}:x1`],
      ),
    );
    const t = await montar({ semPagamento: true });

    expect(await t.s.app.painel.avisos.enviarDaEmpresa(m.empresa)).toEqual({
      enviados: 1,
      falhas: 0,
    });
    expect(t.s.enviador.enviados).toHaveLength(1);
    const texto = t.s.enviador.enviados[0]?.texto ?? "";
    expect(texto).toContain("Conta: número 222.");
    expect(texto).not.toContain("Maria");
    expect(texto).toContain("Veja em Pagamento qual conta recebe agora.");
    await t.s.fechar();
  });
});
