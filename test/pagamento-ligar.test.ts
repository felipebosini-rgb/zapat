import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ErroPagamentos } from "../src/db/pagamentos.ts";
import { criarPlataforma } from "../src/db/plataforma.ts";
import { parseContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { criarMercadoPagoFalso, type MercadoPagoFalso } from "../src/pagamento/falso.ts";
import { gerarToken, sha256 } from "../src/seguranca/token.ts";
import { criarLimiteIp } from "../src/web/limite-ip.ts";
import {
  contaComSenha,
  entrarComSucesso,
  novoNavegador,
  postarLogado,
  SENHA_BOA,
} from "./ajudantes/acesso.ts";
import { type Ambiente, abrirAmbiente, comoDonoAtor, limparTudo } from "./ajudantes/agenda.ts";
import { cofreDeTeste } from "./ajudantes/mercado-pago-banco.ts";
import { type Mundo, mundoPagamento } from "./ajudantes/pagamento.ts";
import { logCapturado, pagamentoOnlineDeTeste } from "./ajudantes/pagamento-online.ts";
import {
  criarServidorDeTeste,
  extrairCsrf,
  obter,
  postarForm,
  type ServidorDeTeste,
} from "./ajudantes/web.ts";

/**
 * Ligar a conta do Mercado Pago pela web (fatia B1, PR B, etapa 3b): P1 (ligar, volta e desligar), P2
 * (os avisos da volta) e PG49 (as recusas do OAuth). Só o dono; o MP falso em ambiente de teste.
 */

let a: Ambiente;
const URL_BASE = "https://painel.teste";

beforeAll(async () => {
  a = await abrirAmbiente(16);
});
beforeEach(async () => {
  await limparTudo(a);
});

/** Servidor com o pagamento ligado (ou não) e o provedor falso em ambiente de teste. */
async function montar(
  o: { semPagamento?: boolean } = {},
): Promise<{ s: ServidorDeTeste; mp: MercadoPagoFalso; logs: ReturnType<typeof logCapturado> }> {
  const mp = criarMercadoPagoFalso();
  const logs = logCapturado();
  const pagamento =
    o.semPagamento === true
      ? null
      : pagamentoOnlineDeTeste(a, mp, logs, undefined, URL_BASE, "teste");
  const s = await criarServidorDeTeste({
    plataforma: criarPlataforma(a.pool),
    pagamento,
    limiteLink: criarLimiteIp({ maximo: 1_000_000 }),
    limiteMarcacaoLink: criarLimiteIp({ maximo: 1_000_000 }),
  });
  return { s, mp, logs };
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

/** O endereço (com a escapagem do HTML) do link "Continuar no Mercado Pago" da página de ligação. */
function linkDaLigacao(corpo: string): string {
  const m =
    /<a class="ax-botao" href="([^"]+)" rel="noreferrer">Continuar no Mercado Pago<\/a>/.exec(
      corpo,
    );
  if (m?.[1] === undefined) {
    throw new Error("link da ligação não encontrado");
  }
  return m[1].replace(/&amp;/g, "&");
}

/** Pede a ligação pela web (como o botão faz) e devolve o endereço de volta com `code` e `state`. */
async function pedirLigacao(dono: ServidorDeTeste): Promise<string> {
  const pagina = await obter(dono, "/painel/pagamento");
  const r = await postarForm(dono, "/painel/pagamento/ligar", {
    _csrf: extrairCsrf(pagina.body),
  });
  expect(r.statusCode).toBe(200);
  return linkDaLigacao(r.body);
}

/** O `pedido` (id da espera) que a tela põe no formulário de confirmar. */
function pedidoDaTela(corpo: string): string {
  const m = /<input type="hidden" name="pedido" value="([^"]+)">/.exec(corpo);
  if (m?.[1] === undefined) {
    throw new Error("pedido da espera não encontrado");
  }
  return m[1];
}

/** Um valor de `code`/`state` de uma URL de volta de verdade (o MP falso põe os dois na URL). */
function caminhoDaVolta(urlDeVolta: string): string {
  const u = new URL(urlDeVolta);
  return `${u.pathname}${u.search}`;
}

describe("P1. ligar, voltar e desligar pela web", () => {
  it("a página de ligação tem um link (sem redirecionamento); a volta liga; o desligar desliga", async () => {
    const m: Mundo = await mundoPagamento(a, { conexao: false });
    const { s, mp } = await montar();
    const dono = await logado(s, "dono@a.test", "dono", m.empresa);

    const pagina = await obter(dono, "/painel/pagamento");
    expect(pagina.statusCode).toBe(200);
    expect(pagina.body).toContain("Nenhuma conta ligada");
    expect(pagina.body).toContain("Ligar a conta do Mercado Pago");

    // Sem o _csrf, o POST de ligar é recusado.
    expect((await postarForm(dono, "/painel/pagamento/ligar", {})).statusCode).toBe(403);

    const ligar = await postarForm(dono, "/painel/pagamento/ligar", {
      _csrf: extrairCsrf(pagina.body),
    });
    expect(ligar.statusCode).toBe(200);
    expect(ligar.headers.location).toBeUndefined();
    expect(ligar.body).toContain('rel="noreferrer">Continuar no Mercado Pago</a>');
    const urlDeVolta = linkDaLigacao(ligar.body);
    expect(urlDeVolta).toContain("/painel/pagamento/volta?");

    // A volta do MP: uma navegação GET; o cookie de sessão vai junto (SameSite=Lax) e a conta liga.
    // A volta só guarda a conta à espera: a tela pede a senha, e só "Confirmar esta conta" liga.
    const volta = await obter(dono, caminhoDaVolta(urlDeVolta));
    expect(volta.statusCode).toBe(303);
    expect(volta.headers.location).toBe("/painel/pagamento");
    expect(mp.controle.chamadas.trocarCodigo).toBe(1);

    const espera = await obter(dono, "/painel/pagamento");
    expect(espera.body).toContain("Confira a conta");
    const confirmar = await postarLogado(dono, "/painel/pagamento/confirmar", {
      pedido: pedidoDaTela(espera.body),
      senha: SENHA_BOA,
    });
    expect(confirmar.statusCode).toBe(303);
    expect(confirmar.headers.location).toBe("/painel/pagamento?ok=ligada");

    const depois = await obter(dono, "/painel/pagamento?ok=ligada");
    expect(depois.body).toContain("de número 1234567890");
    expect(depois.body).toContain("Ambiente de teste do Mercado Pago.");
    expect(depois.body).toContain("Trocar a conta");
    expect(depois.body).toContain("Conta ligada.");

    // Nada do código nem do estado vaza para a página, o Location ou o log do pedido.
    const codigo = new URL(urlDeVolta).searchParams.get("code") ?? "";
    const estado = new URL(urlDeVolta).searchParams.get("state") ?? "";
    expect(depois.body).not.toContain(codigo);
    expect(s.logs.texto()).not.toContain(codigo);
    expect(s.logs.texto()).not.toContain(estado);

    // O desligar passa pela página de confirmação (GET) antes do POST.
    const paginaDesligar = await obter(dono, "/painel/pagamento/desligar");
    expect(paginaDesligar.statusCode).toBe(200);
    expect(paginaDesligar.body).toContain("Você vai desligar a conta de número 1234567890.");
    const desligar = await postarLogado(dono, "/painel/pagamento/desligar", {});
    expect(desligar.statusCode).toBe(303);
    expect(desligar.headers.location).toBe("/painel/pagamento?ok=desligada");
    expect((await obter(dono, "/painel/pagamento")).body).toContain("Nenhuma conta ligada");
    await s.fechar();
  });

  it("o desligar sem _csrf é recusado (403)", async () => {
    const m = await mundoPagamento(a);
    const { s } = await montar();
    const dono = await logado(s, "dono@a.test", "dono", m.empresa);
    expect((await postarForm(dono, "/painel/pagamento/desligar", {})).statusCode).toBe(403);
    await s.fechar();
  });
});

describe("P2. os avisos da volta", () => {
  it("error=access_denied vira 'recusada'; um code com 501 letras, com o state certo, vai para 'expirada' sem trocar o código", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const { s, mp } = await montar();
    const dono = await logado(s, "dono@a.test", "dono", m.empresa);
    const volta = new URL(await pedirLigacao(dono));
    const estado = volta.searchParams.get("state") ?? "";

    const recusou = await obter(dono, "/painel/pagamento/volta?error=access_denied&state=x");
    expect(recusou.statusCode).toBe(303);
    expect(recusou.headers.location).toBe("/painel/pagamento?aviso=recusada");

    // Com o state verdadeiro: só o tamanho do código recusa (sem o limite, a troca aconteceria).
    const longo = await obter(
      dono,
      `/painel/pagamento/volta?code=${"c".repeat(501)}&state=${estado}`,
    );
    expect(longo.headers.location).toBe("/painel/pagamento?aviso=expirada");

    const listaDeState = await obter(
      dono,
      `/painel/pagamento/volta?code=${volta.searchParams.get("code") ?? ""}&state=${estado}&state=${estado}`,
    );
    expect(listaDeState.headers.location).toBe("/painel/pagamento?aviso=expirada");

    expect(mp.controle.chamadas.trocarCodigo).toBe(0);
    await s.fechar();
  });

  it("os avisos da lista fechada mudam o texto; um valor fora da lista é ignorado", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const { s } = await montar();
    const dono = await logado(s, "dono@a.test", "dono", m.empresa);
    const expirada = await obter(dono, "/painel/pagamento?aviso=expirada");
    expect(expirada.body).toContain("O pedido de ligação expirou. Comece de novo.");
    const falhou = await obter(dono, "/painel/pagamento?aviso=falhou");
    expect(falhou.body).toContain("Não conseguimos ligar a conta agora.");
    const fora = await obter(dono, "/painel/pagamento?aviso=<script>");
    expect(fora.body).not.toContain("script>");
    expect(fora.body).not.toContain("O pedido de ligação expirou");
    await s.fechar();
  });
});

describe("PG49. as recusas do OAuth: nenhuma troca de código", () => {
  it("state errado, repetido, vencido, de outra sessão, outra empresa, funcionário e administrador atuando", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const outra = await mundoPagamento(a, { conexao: false });
    const { s, mp } = await montar();
    const dono = await logado(s, "dono@a.test", "dono", m.empresa);
    const donoDaOutra = await logado(s, "dona@b.test", "dono", outra.empresa);
    const funcionario = await logado(s, "func@a.test", "funcionario", m.empresa);
    const admin = await logado(s, "admin@axiordos.test", "admin_axiordos");

    const volta = await pedirLigacao(dono);
    const u = new URL(volta);
    const codigo = u.searchParams.get("code") ?? "";
    const estado = u.searchParams.get("state") ?? "";
    const caminho = (query: string): string => `/painel/pagamento/volta?${query}`;

    // state errado
    const errado = await obter(dono, caminho(`code=${codigo}&state=${estado}x`));
    expect(errado.headers.location).toBe("/painel/pagamento?aviso=expirada");

    // state repetido (lista)
    const repetido = await obter(dono, caminho(`code=${codigo}&state=${estado}&state=${estado}`));
    expect(repetido.headers.location).toBe("/painel/pagamento?aviso=expirada");

    // outra sessão da mesma empresa (outro navegador, outra pessoa logada)
    const outroNavegador = novoNavegador(s);
    await entrarComSucesso(outroNavegador, "dono@a.test");
    const outraSessao = await obter(outroNavegador, caminho(`code=${codigo}&state=${estado}`));
    expect(outraSessao.headers.location).toBe("/painel/pagamento?aviso=expirada");

    // outra empresa, com o state da primeira
    const outraEmpresa = await obter(donoDaOutra, caminho(`code=${codigo}&state=${estado}`));
    expect(outraEmpresa.headers.location).toBe("/painel/pagamento?aviso=expirada");

    // funcionário e administrador atuando: 403, sem chamar nada
    const porFuncionario = await obter(funcionario, caminho(`code=${codigo}&state=${estado}`));
    expect(porFuncionario.statusCode).toBe(403);
    const atuando = await postarLogado(admin, "/admin/atuar", { empresa_id: m.empresa });
    expect(atuando.statusCode).toBe(303);
    const porAdmin = await obter(admin, caminho(`code=${codigo}&state=${estado}`));
    expect(porAdmin.statusCode).toBe(403);

    // state vencido: uma tentativa de verdade, já fora do prazo (gravada como dono; o app não cria assim).
    const conta = await comoDonoAtor(a.dono, m.empresa, a.ator, (c) =>
      c.query<{ conta_id: string; sessao_hash: Buffer }>(
        "SELECT conta_id, sessao_hash FROM public.mp_autorizacoes WHERE empresa_id = $1 LIMIT 1",
        [m.empresa],
      ),
    );
    const linha = conta.rows[0];
    if (linha === undefined) {
      throw new Error("sem tentativa de ligação");
    }
    const estadoVencido = "estado-vencido-pg49";
    const verificador = cofreDeTeste(a)
      .daEmpresa(m.empresa)
      .then((c) => c.cifrar("mp_autorizacoes.verificador", gerarToken()));
    // O ator da tentativa é a própria conta (o gatilho exige; o app não cria uma assim).
    await comoDonoAtor(a.dono, m.empresa, parseContaId(linha.conta_id), async (c) =>
      c.query(
        `INSERT INTO public.mp_autorizacoes
           (empresa_id, conta_id, estado_hash, sessao_hash, verificador, criado_em, expira_em)
         VALUES ($1, $2, $3, $4, $5, now() - interval '20 minutes', now() - interval '10 minutes')`,
        [m.empresa, linha.conta_id, sha256(estadoVencido), linha.sessao_hash, await verificador],
      ),
    );
    const vencido = await obter(dono, caminho(`code=${codigo}&state=${estadoVencido}`));
    expect(vencido.headers.location).toBe("/painel/pagamento?aviso=expirada");

    expect(mp.controle.chamadas.trocarCodigo).toBe(0);
    await s.fechar();
  });
});

describe("só o dono; sem pagamento ligado, 404", () => {
  it("funcionário e administrador atuando: 403 em todas as rotas da ligação", async () => {
    const m = await mundoPagamento(a);
    const { s } = await montar();
    const funcionario = await logado(s, "func@a.test", "funcionario", m.empresa);
    expect((await obter(funcionario, "/painel/pagamento")).statusCode).toBe(403);
    expect((await postarLogado(funcionario, "/painel/pagamento/ligar", {})).statusCode).toBe(403);
    expect((await postarLogado(funcionario, "/painel/pagamento/desligar", {})).statusCode).toBe(
      403,
    );
    await s.fechar();
  });

  it("pagamento null: 404 em todas as rotas da ligação, até para o dono", async () => {
    const m = await mundoPagamento(a);
    const { s } = await montar({ semPagamento: true });
    const dono = await logado(s, "dono@a.test", "dono", m.empresa);
    const fora = await obter(dono, "/painel/pagamento/endereco-que-nao-existe");
    expect(fora.statusCode).toBe(404);
    expect((await obter(dono, "/painel/pagamento")).body).toBe(fora.body);
    expect((await obter(dono, "/painel/pagamento")).statusCode).toBe(404);
    expect((await postarLogado(dono, "/painel/pagamento/ligar", {})).statusCode).toBe(404);
    expect((await obter(dono, "/painel/pagamento/volta?code=a&state=b")).statusCode).toBe(404);
    expect((await postarLogado(dono, "/painel/pagamento/desligar", {})).statusCode).toBe(404);
    await s.fechar();
  });
});

describe("C6 (S-d). a volta que falha loga só o código do erro", () => {
  async function voltaQueFalha(
    erro: unknown,
  ): Promise<{ status: number; location: unknown; log: string }> {
    const m: Mundo = await mundoPagamento(a, { conexao: false });
    const base = pagamentoOnlineDeTeste(
      a,
      criarMercadoPagoFalso(),
      logCapturado(),
      undefined,
      URL_BASE,
      "teste",
    );
    const s = await criarServidorDeTeste({
      plataforma: criarPlataforma(a.pool),
      pagamento: { ...base, autorizarLigacao: async () => Promise.reject(erro) },
      limiteLink: criarLimiteIp({ maximo: 1_000_000 }),
      limiteMarcacaoLink: criarLimiteIp({ maximo: 1_000_000 }),
    });
    const dono = await logado(s, "dono@a.test", "dono", m.empresa);
    const volta = await obter(dono, "/painel/pagamento/volta?state=b&code=a");
    const log = s.logs.texto();
    await s.fechar();
    return { status: volta.statusCode, location: volta.headers.location, log };
  }

  it("erro com código: a volta cai em aviso=falhou e o log leva o código", async () => {
    const { status, location, log } = await voltaQueFalha(new ErroPagamentos("dado_incoerente"));
    expect(status).toBe(303);
    expect(location).toBe("/painel/pagamento?aviso=falhou");
    expect(log).toContain("volta do Mercado Pago falhou");
    expect(log).toContain('"codigo":"dado_incoerente"');
  });

  it("erro sem código: o log leva erro_interno e NÃO a mensagem (que pode trazer dado)", async () => {
    const { log } = await voltaQueFalha(new Error("CPF 123.456.789-00 no texto do erro"));
    expect(log).toContain('"codigo":"erro_interno"');
    expect(log).not.toContain("123.456.789-00");
  });
});
