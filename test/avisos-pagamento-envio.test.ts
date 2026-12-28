import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  criarEnvioDeAvisos,
  type EnvioDeAvisos,
  type LeitorDaConta,
  type LogDeAvisos,
} from "../src/avisos/envio.ts";
import { type AvisosEmail, criarAvisosEmail } from "../src/db/avisos-email.ts";
import type { Cofre } from "../src/db/chaves.ts";
import { type CredencialMp, criarMpConexoes, type MpConexoes } from "../src/db/mp-conexoes.ts";
import { type ContaId, parseContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import type { EnviadorEmail, MensagemEmail } from "../src/email/enviador.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  fecharAmbiente,
  limparTudo,
} from "./ajudantes/agenda.ts";
import { comoDono, criarConta } from "./ajudantes/banco.ts";
import { cofreDeTeste, credencialDeTeste, sessaoDeTeste } from "./ajudantes/mercado-pago-banco.ts";
import { donoQuery, mundoPagamento } from "./ajudantes/pagamento.ts";

/**
 * Envio dos avisos da conta do Mercado Pago (B2a, PR C, etapa 2): a fila de verdade (`reservarProximo`,
 * `registrarEncerrado`), a leitura da conta pela `MpConexoes` real e o envio com um enviador de teste.
 * Relógio injetado; o MP não é chamado. Cada caso põe a conta no estado e roda o envio.
 */

const URL_BASE = "https://painel.teste";
const ROTULO = "Maria Souza (m***@exemplo.com.br)";
const ASSUNTO_LIGADA = "Conta do Mercado Pago ligada";
const ASSUNTO_TROCADA = "Conta do Mercado Pago trocada";
const ASSUNTO_DESLIGADA = "Conta do Mercado Pago desligada";
const ASSUNTO_VAI_PARAR = "O Mercado Pago não renovou a ligação da sua conta";
const ASSUNTO_PARADA = "Sua conta do Mercado Pago parou de cobrar";
const ASSUNTO_GERAL = "Problema na ligação com o Mercado Pago";
const MINUTO_MS = 60_000;

let a: Ambiente;
let cofre: Cofre;
let mp: MpConexoes;
let fila: AvisosEmail;
let agora: Date;

beforeAll(async () => {
  a = await abrirAmbiente();
  cofre = cofreDeTeste(a);
  mp = criarMpConexoes({ comEmpresa: a.comEmpresa, cofre });
  fila = criarAvisosEmail({ comEmpresa: a.comEmpresa, executor: a.pool });
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
  agora = new Date();
});

/** Enviador de teste: a chamada n falha quando `falhar(n)` der verdade; o que sai fica em `enviados`. */
class EnviadorDeTeste implements EnviadorEmail {
  readonly enviados: MensagemEmail[] = [];
  chamadas = 0;
  falhar: (n: number) => boolean = () => false;

  async enviar(mensagem: MensagemEmail): Promise<void> {
    this.chamadas += 1;
    if (this.falhar(this.chamadas)) {
      throw new Error("servidor de e-mail indisponível");
    }
    this.enviados.push(mensagem);
  }
}

/** Log de teste: guarda tudo que foi escrito, para conferir o que NÃO pode aparecer. */
function logDeTeste(): { log: LogDeAvisos; texto: () => string } {
  const linhas: string[] = [];
  const guardar = (nivel: string) => (campos: unknown, msg: string) => {
    linhas.push(JSON.stringify({ nivel, campos, msg }));
  };
  return {
    log: { info: guardar("info"), warn: guardar("warn"), error: guardar("error") },
    texto: () => linhas.join("\n"),
  };
}

function naoNulo<T>(valor: T | null | undefined): T {
  if (valor === null || valor === undefined) {
    throw new Error("valor nulo onde o teste espera um valor");
  }
  return valor;
}

/** Uma empresa de teste sem conta do MP ligada (o teste liga como quiser). */
async function novaEmpresa(): Promise<EmpresaId> {
  return (await mundoPagamento(a, { conexao: false })).empresa;
}

/** Um dono (ou funcionário) da empresa, com nome e e-mail próprios. */
async function criarDono(
  empresa: EmpresaId,
  nome: string,
  o: { ativo?: boolean; papel?: "dono" | "funcionario" } = {},
): Promise<{ id: ContaId; email: string }> {
  const email = `${nome.toLowerCase().replace(/[^a-z]/g, "")}-${randomBytes(4).toString("hex")}@teste.local`;
  const id = await criarConta(a.dono, {
    email,
    nome,
    papel: o.papel ?? "dono",
    empresaId: empresa,
    ativo: o.ativo ?? true,
  });
  return { id: parseContaId(id), email };
}

/** Guarda a conta do MP à espera e confirma: como a pessoa faz na tela. Devolve a conexão e a credencial. */
async function ligar(
  empresa: EmpresaId,
  conta: ContaId,
  o: { mpUsuario?: string; rotulo?: string | null } = {},
): Promise<{ readonly conexaoId: string; readonly credencial: CredencialMp }> {
  const sessao = sessaoDeTeste();
  const { estado } = await mp.iniciarAutorizacao(empresa, { contaId: conta, sessaoHash: sessao });
  await mp.consumirAutorizacao(empresa, { contaId: conta, sessaoHash: sessao, estado });
  const credencial = credencialDeTeste({ mpUsuario: o.mpUsuario ?? "222", ambiente: "producao" });
  expect(
    await mp.guardarAutorizada(empresa, {
      contaId: conta,
      sessaoHash: sessao,
      estado,
      credencial,
      rotulo: o.rotulo ?? null,
    }),
  ).toBe(true);
  const pendencia = naoNulo(
    await mp.pendenciaDaSessao(empresa, { contaId: conta, sessaoHash: sessao }),
  );
  const r = await mp.confirmarAutorizada(empresa, {
    contaId: conta,
    sessaoHash: sessao,
    pedido: pendencia.pedido,
    ambiente: "producao",
  });
  if (r.tipo !== "ligada") {
    throw new Error(`a confirmação devolveu ${r.tipo}`);
  }
  return { conexaoId: r.conexaoId, credencial };
}

/** A versão atual da chave da conexão. */
async function versaoDe(empresa: EmpresaId, conexao: string): Promise<number> {
  return naoNulo(await mp.chave(empresa, conexao)).versao;
}

/** Uma renovação recusada pelo MP: reserva e registra a falha como o laço faz. */
async function recusar(empresa: EmpresaId, conexao: string): Promise<void> {
  const versao = await versaoDe(empresa, conexao);
  const r = await mp.reservarRenovacao(empresa, conexao, versao);
  if (r.tipo !== "reservada") {
    throw new Error(`a reserva devolveu ${r.tipo}`);
  }
  expect(
    await mp.falhaRenovacao(empresa, conexao, { versao: r.versao, reserva: r.reserva }, "recusada"),
  ).toBe(true);
}

/** Um envio com a fila e a conta reais; `semLeitor` tira a leitura da conta. */
function montar(
  enviador: EnviadorDeTeste,
  o: { leitor?: LeitorDaConta; semLeitor?: boolean; log?: LogDeAvisos } = {},
): EnvioDeAvisos {
  const padrao: LeitorDaConta = (empresaId, conexaoId) => mp.contaParaAviso(empresaId, conexaoId);
  return criarEnvioDeAvisos({
    fila,
    enviador,
    urlBase: URL_BASE,
    relogio: () => agora,
    log: o.log ?? logDeTeste().log,
    ...(o.semLeitor === true ? {} : { contaDoAviso: o.leitor ?? padrao }),
  });
}

/** Os avisos de conta do MP da empresa, como dono do banco (a fila não é lida aqui). */
interface AvisoLido {
  readonly id: string;
  readonly conta_id: string;
  readonly estado: string;
  readonly tentativas: number;
  readonly erro: string | null;
  readonly chave: string;
  readonly conteudo: unknown;
}

async function avisosDe(empresa: EmpresaId): Promise<AvisoLido[]> {
  return donoQuery<AvisoLido>(
    a,
    `SELECT id, conta_id, estado, tentativas, erro, chave, conteudo
       FROM public.avisos_email
      WHERE tipo = 'pagamento'
      ORDER BY criado_em, id`,
    [],
    empresa,
  );
}

/** Quantas mensagens saíram desde a posição `desde`, com o assunto dado. */
function comAssunto(enviador: EnviadorDeTeste, assunto: string, desde = 0): MensagemEmail[] {
  return enviador.enviados.slice(desde).filter((m) => m.assunto === assunto);
}

/** A reserva que a fila dá a um envio de conta do MP, ou falha se não for uma. */
async function reservarConta(empresa: EmpresaId) {
  const r = await fila.reservarProximo(empresa, agora);
  if (r.tipo !== "enviar_pagamento") {
    throw new Error(`esperava uma reserva de conta do MP, veio ${r.tipo}`);
  }
  return r;
}

/** Um envio que sai sem efeito para o restante: as mensagens que ficam para a chamada seguinte. */
async function enviarTudo(envio: EnvioDeAvisos, empresa: EmpresaId) {
  return envio.enviarDaEmpresa(empresa);
}

/** Como dono, com o contexto da empresa: insere um aviso de conta do MP com o conteúdo dado. */
async function inserirAviso(
  empresa: EmpresaId,
  conta: ContaId,
  conteudo: string,
  chave: string,
): Promise<void> {
  await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
    c.query(
      `INSERT INTO public.avisos_email (empresa_id, conta_id, tipo, conteudo, chave)
       VALUES ($1, $2, 'pagamento', $3::jsonb, $4)`,
      [empresa, conta, conteudo, chave],
    ),
  );
}

describe("EP. o envio do aviso de conta do Mercado Pago", () => {
  it("EP-C1. ligar com 2 donos ativos (1 inativo, 1 funcionário): um e-mail por dono, com o nome da conta", async () => {
    const empresa = await novaEmpresa();
    const ana = await criarDono(empresa, "Ana Dona");
    const bruno = await criarDono(empresa, "Bruno Dono");
    await criarDono(empresa, "Carla Inativa", { ativo: false });
    await criarDono(empresa, "Dani Func", { papel: "funcionario" });
    await ligar(empresa, ana.id, { rotulo: ROTULO, mpUsuario: "222" });
    const enviador = new EnviadorDeTeste();
    const envio = montar(enviador);

    expect(await enviarTudo(envio, empresa)).toEqual({ enviados: 2, falhas: 0 });
    expect(new Set(enviador.enviados.map((m) => m.para))).toEqual(
      new Set([ana.email, bruno.email]),
    );
    for (const m of enviador.enviados) {
      expect(m.assunto).toBe(ASSUNTO_LIGADA);
      expect(m.texto).toContain(`Conta: ${ROTULO}, número 222.`);
    }
    expect(await enviarTudo(envio, empresa)).toEqual({ enviados: 0, falhas: 0 });
  });

  it("EP-C2. trocar a conta: 'trocada', com a conta nova (com nome) e 'Conta anterior: número 222.'", async () => {
    const empresa = await novaEmpresa();
    const ana = await criarDono(empresa, "Ana Dona");
    await criarDono(empresa, "Bruno Dono");
    await ligar(empresa, ana.id, { mpUsuario: "222" });
    const enviador = new EnviadorDeTeste();
    const envio = montar(enviador);
    await enviarTudo(envio, empresa);
    const antes = enviador.enviados.length;
    await ligar(empresa, ana.id, { mpUsuario: "333", rotulo: "Conta Nova (n***@exemplo.com.br)" });

    expect(await enviarTudo(envio, empresa)).toEqual({ enviados: 2, falhas: 0 });
    const trocadas = comAssunto(enviador, ASSUNTO_TROCADA, antes);
    expect(trocadas).toHaveLength(2);
    for (const m of trocadas) {
      expect(m.texto).toContain("Conta nova: Conta Nova (n***@exemplo.com.br), número 333.");
      expect(m.texto).toContain("Conta anterior: número 222.");
    }
  });

  it("EP-C4. recusa do MP: 'antes de DD/MM/AAAA' com a data de expira_em no fuso da empresa (não a do UTC)", async () => {
    const empresa = await novaEmpresa();
    const ana = await criarDono(empresa, "Ana Dona");
    await criarDono(empresa, "Bruno Dono");
    const l = await ligar(empresa, ana.id, { rotulo: ROTULO });
    const enviador = new EnviadorDeTeste();
    const envio = montar(enviador);
    await enviarTudo(envio, empresa);
    const antes = enviador.enviados.length;
    await recusar(empresa, l.conexaoId);
    // 01:30 UTC cai no dia anterior em São Paulo (UTC-3, sem horário de verão desde 2019).
    const base = new Date(agora.getTime() + 60 * 86_400_000);
    const alvo = Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate(), 1, 30);
    await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
      c.query("UPDATE public.mp_chaves SET expira_em = $2 WHERE empresa_id = $1", [
        empresa,
        new Date(alvo),
      ]),
    );
    const sp = new Date(alvo - 3 * 3_600_000);
    const dia = [sp.getUTCDate(), sp.getUTCMonth() + 1, sp.getUTCFullYear()]
      .map((n, i) => (i === 2 ? String(n) : String(n).padStart(2, "0")))
      .join("/");

    expect(await enviarTudo(envio, empresa)).toEqual({ enviados: 2, falhas: 0 });
    const avisos = comAssunto(enviador, ASSUNTO_VAI_PARAR, antes);
    expect(avisos).toHaveLength(2);
    for (const m of avisos) {
      expect(m.texto).toContain(`Ligue a conta de novo antes de ${dia} para não parar de cobrar.`);
      expect(m.texto).not.toContain("Se não foi você");
    }
  });

  it("EP-C5. recusa e perda de acesso antes do envio: um 'parou de cobrar' por dono", async () => {
    const empresa = await novaEmpresa();
    const ana = await criarDono(empresa, "Ana Dona");
    const bruno = await criarDono(empresa, "Bruno Dono");
    const l = await ligar(empresa, ana.id, { rotulo: ROTULO });
    const enviador = new EnviadorDeTeste();
    const envio = montar(enviador);
    await enviarTudo(envio, empresa);
    const antes = enviador.enviados.length;
    await recusar(empresa, l.conexaoId);
    await mp.marcarSemAcesso(empresa, l.conexaoId, await versaoDe(empresa, l.conexaoId));

    expect(await enviarTudo(envio, empresa)).toEqual({ enviados: 2, falhas: 0 });
    const paradas = comAssunto(enviador, ASSUNTO_PARADA, antes);
    expect(new Set(paradas.map((m) => m.para))).toEqual(new Set([ana.email, bruno.email]));
    expect(paradas).toHaveLength(2);
  });

  it("EP-C6. recusa enviada e, depois, perda de acesso: segundo e-mail, 'parou de cobrar'", async () => {
    const empresa = await novaEmpresa();
    const ana = await criarDono(empresa, "Ana Dona");
    await criarDono(empresa, "Bruno Dono");
    const l = await ligar(empresa, ana.id, { rotulo: ROTULO });
    const enviador = new EnviadorDeTeste();
    const envio = montar(enviador);
    await enviarTudo(envio, empresa);
    await recusar(empresa, l.conexaoId);
    expect(await enviarTudo(envio, empresa)).toEqual({ enviados: 2, falhas: 0 });
    await mp.marcarSemAcesso(empresa, l.conexaoId, await versaoDe(empresa, l.conexaoId));

    const antes = enviador.enviados.length;
    expect(await enviarTudo(envio, empresa)).toEqual({ enviados: 2, falhas: 0 });
    expect(comAssunto(enviador, ASSUNTO_PARADA, antes)).toHaveLength(2);
  });

  it.each([
    ["falha", "falha"],
    ["enviado", "enviado"],
  ])(
    "EP-C14 (%s). recusa com 2 donos; a fila pega um; perda de acesso; o pego %s: os dois recebem 'parou de cobrar'",
    async (_nome, desfecho) => {
      const empresa = await novaEmpresa();
      const ana = await criarDono(empresa, "Ana Dona");
      const bruno = await criarDono(empresa, "Bruno Dono");
      const l = await ligar(empresa, ana.id, { rotulo: ROTULO });
      const enviador = new EnviadorDeTeste();
      const envio = montar(enviador);
      await enviarTudo(envio, empresa);
      await recusar(empresa, l.conexaoId);

      const pego = await reservarConta(empresa);
      await mp.marcarSemAcesso(empresa, l.conexaoId, await versaoDe(empresa, l.conexaoId));
      if (desfecho === "falha") {
        expect(
          await fila.registrarFalha(empresa, pego.avisoId, pego.tentativa, "falha_envio", agora),
        ).toBe(true);
      } else {
        expect(await fila.registrarEnviado(empresa, pego.avisoId, pego.tentativa, agora)).toBe(
          true,
        );
      }
      await enviarTudo(envio, empresa);

      const destinos = new Set(comAssunto(enviador, ASSUNTO_PARADA).map((m) => m.para));
      expect(destinos).toEqual(new Set([ana.email, bruno.email]));
    },
  );

  it("EP-C7. o servidor de e-mail falha na 1ª vez: a conta segue ligada, o aviso espera; 6 min depois sai", async () => {
    const empresa = await novaEmpresa();
    const ana = await criarDono(empresa, "Ana Dona");
    const l = await ligar(empresa, ana.id, { rotulo: ROTULO });
    const enviador = new EnviadorDeTeste();
    enviador.falhar = (n) => n === 1;
    const envio = montar(enviador);

    expect(await enviarTudo(envio, empresa)).toEqual({ enviados: 0, falhas: 1 });
    const [aviso] = await avisosDe(empresa);
    expect(aviso).toMatchObject({ estado: "pendente", tentativas: 1, erro: "falha_envio" });
    expect((await mp.situacao(empresa))?.estado).toBe("ligada");
    expect((await mp.situacao(empresa))?.conexaoId).toBe(l.conexaoId);

    agora = new Date(agora.getTime() + 6 * MINUTO_MS);
    expect(await enviarTudo(envio, empresa)).toEqual({ enviados: 1, falhas: 0 });
    expect(enviador.enviados).toHaveLength(1);
  });

  it("EP-C9a. conteúdo ilegível no aviso: 'mudanca_invalida', 0 e-mails, falha em cada aviso", async () => {
    const empresa = await novaEmpresa();
    const ana = await criarDono(empresa, "Ana Dona");
    await criarDono(empresa, "Bruno Dono");
    const chave = `ligada:${randomUUID()}:x1`;
    await inserirAviso(empresa, ana.id, '{"evento":"ligada","lixo":1}', chave);
    const enviador = new EnviadorDeTeste();

    expect(await enviarTudo(montar(enviador), empresa)).toEqual({ enviados: 0, falhas: 1 });
    expect(enviador.enviados).toHaveLength(0);
    const [aviso] = await avisosDe(empresa);
    expect(aviso).toMatchObject({ estado: "falhou", erro: "mudanca_invalida" });
  });

  it("EP-C9b. conexão de outra empresa num aviso desta: 'mudanca_invalida', nenhum dado da outra no log", async () => {
    const empresa = await novaEmpresa();
    const ana = await criarDono(empresa, "Ana Dona");
    const outra = await mundoPagamento(a);
    const conexaoDaOutra = outra.conexao;
    const conteudo = JSON.stringify({
      evento: "ligada",
      conexaoId: conexaoDaOutra,
      contaNumero: "222",
      autorNome: "Ana Dona",
    });
    await inserirAviso(empresa, ana.id, conteudo, `ligada:${conexaoDaOutra}:x2`);
    const enviador = new EnviadorDeTeste();
    const log = logDeTeste();

    expect(await enviarTudo(montar(enviador, { log: log.log }), empresa)).toEqual({
      enviados: 0,
      falhas: 1,
    });
    expect(enviador.enviados).toHaveLength(0);
    const [aviso] = await avisosDe(empresa);
    expect(aviso).toMatchObject({ estado: "falhou", erro: "mudanca_invalida" });
    const texto = log.texto();
    expect(texto).not.toContain(conexaoDaOutra);
    expect(texto).not.toContain(outra.empresa);
    expect(texto).not.toContain("Ana Dona");
  });

  it("EP-C10. varredura: assunto, texto, HTML, aviso e log sem chave, sem o e-mail inteiro da conta e sem rótulo no log", async () => {
    const empresa = await novaEmpresa();
    const ana = await criarDono(empresa, "Ana Dona");
    await criarDono(empresa, "Bruno Dono");
    const l1 = await ligar(empresa, ana.id, { rotulo: ROTULO, mpUsuario: "7654321" });
    const enviador = new EnviadorDeTeste();
    const log = logDeTeste();
    const envio = montar(enviador, { log: log.log });
    await enviarTudo(envio, empresa);
    const l2 = await ligar(empresa, ana.id, {
      rotulo: "Conta Nova (n***@exemplo.com.br)",
      mpUsuario: "8765432",
    });
    await recusar(empresa, l2.conexaoId);
    await enviarTudo(envio, empresa);
    expect(await mp.desligar(empresa, ana.id)).toBe(true);
    await enviarTudo(envio, empresa);

    // As credenciais (e o e-mail inteiro da conta) não saem em lugar nenhum. O rótulo só vai no corpo.
    const credenciais = [
      l1.credencial.acesso,
      l1.credencial.renovacao,
      l2.credencial.acesso,
      l2.credencial.renovacao,
    ];
    expect(enviador.enviados.length).toBeGreaterThan(3);
    for (const m of enviador.enviados) {
      expect(m.assunto).not.toMatch(/Maria|Conta Nova|\d{7}/);
      expect(`${m.assunto}${m.texto}${m.html}`.includes("maria@exemplo.com.br")).toBe(false);
      for (const segredo of credenciais) {
        expect(`${m.assunto}${m.texto}${m.html}`.includes(segredo)).toBe(false);
      }
    }
    for (const aviso of await avisosDe(empresa)) {
      const dado = `${aviso.chave}${JSON.stringify(aviso.conteudo)}`;
      for (const segredo of [...credenciais, ROTULO, "Conta Nova", "Maria"]) {
        expect(dado.includes(segredo)).toBe(false);
      }
    }
    const texto = log.texto();
    for (const segredo of [
      ...credenciais,
      ROTULO,
      "Conta Nova",
      "Maria",
      "7654321",
      "8765432",
      "@",
    ]) {
      expect(texto.includes(segredo), "o log leva um dado que não pode sair").toBe(false);
    }
  });

  it("EP-C13. recusa e o dono religa a mesma conta antes do envio: sai só o 'ligada'; o problema fica sem efeito", async () => {
    const empresa = await novaEmpresa();
    const ana = await criarDono(empresa, "Ana Dona");
    const l = await ligar(empresa, ana.id, { rotulo: ROTULO });
    const enviador = new EnviadorDeTeste();
    const envio = montar(enviador);
    await enviarTudo(envio, empresa);
    await recusar(empresa, l.conexaoId);
    await ligar(empresa, ana.id, { rotulo: ROTULO });

    const antes = enviador.enviados.length;
    expect(await enviarTudo(envio, empresa)).toEqual({ enviados: 1, falhas: 0 });
    expect(enviador.enviados.slice(antes).map((m) => m.assunto)).toEqual([ASSUNTO_LIGADA]);
    const problemas = (await avisosDe(empresa)).filter((x) => x.chave.startsWith("problema:"));
    expect(problemas).toHaveLength(1);
    expect(problemas[0]).toMatchObject({ estado: "falhou", erro: "sem_efeito" });
  });

  it("EP-C13b. recusa, troca de conta; em outra empresa, desliga: sai só o 'trocada' e o 'desligada'", async () => {
    const empresa = await novaEmpresa();
    const ana = await criarDono(empresa, "Ana Dona");
    const l = await ligar(empresa, ana.id, { rotulo: ROTULO });
    const enviador = new EnviadorDeTeste();
    const envio = montar(enviador);
    await enviarTudo(envio, empresa);
    await recusar(empresa, l.conexaoId);
    await ligar(empresa, ana.id, { mpUsuario: "333", rotulo: "Conta Nova (n***@exemplo.com.br)" });

    const antes = enviador.enviados.length;
    expect(await enviarTudo(envio, empresa)).toEqual({ enviados: 1, falhas: 0 });
    expect(enviador.enviados.slice(antes).map((m) => m.assunto)).toEqual([ASSUNTO_TROCADA]);
    expect(
      (await avisosDe(empresa)).filter((x) => x.chave.startsWith("problema:"))[0],
    ).toMatchObject({ estado: "falhou", erro: "sem_efeito" });

    const outra = await novaEmpresa();
    const bia = await criarDono(outra, "Bia Dona");
    await ligar(outra, bia.id, { rotulo: ROTULO });
    await enviarTudo(montar(enviador), outra);
    const depoisDaOutra = enviador.enviados.length;
    await mp.desligar(outra, bia.id);
    expect(await enviarTudo(montar(enviador), outra)).toEqual({ enviados: 1, falhas: 0 });
    expect(enviador.enviados.slice(depoisDaOutra).map((m) => m.assunto)).toEqual([
      ASSUNTO_DESLIGADA,
    ]);
    expect(enviador.enviados[depoisDaOutra]?.para).toBe(bia.email);
  });

  it("EP-C13c. a 1ª tentativa do problema falha no servidor de e-mail; o dono religa; a 2ª é sem efeito", async () => {
    const empresa = await novaEmpresa();
    const ana = await criarDono(empresa, "Ana Dona");
    const l = await ligar(empresa, ana.id, { rotulo: ROTULO });
    const enviador = new EnviadorDeTeste();
    const envio = montar(enviador);
    await enviarTudo(envio, empresa);
    await recusar(empresa, l.conexaoId);
    enviador.falhar = () => true;
    expect(await enviarTudo(envio, empresa)).toEqual({ enviados: 0, falhas: 1 });

    enviador.falhar = () => false;
    await ligar(empresa, ana.id, { rotulo: ROTULO });
    agora = new Date(agora.getTime() + 6 * MINUTO_MS);
    const antes = enviador.enviados.length;
    expect(await enviarTudo(envio, empresa)).toEqual({ enviados: 1, falhas: 0 });
    expect(enviador.enviados.slice(antes).map((m) => m.assunto)).toEqual([ASSUNTO_LIGADA]);
    expect(enviador.enviados.some((m) => m.assunto === ASSUNTO_VAI_PARAR)).toBe(false);
  });

  it("EP-C15a. sem leitor da conta, a ligação sai com o número e sem nome", async () => {
    const empresa = await novaEmpresa();
    const ana = await criarDono(empresa, "Ana Dona");
    await ligar(empresa, ana.id, { rotulo: ROTULO });
    const enviador = new EnviadorDeTeste();
    const log = logDeTeste();

    expect(await enviarTudo(montar(enviador, { semLeitor: true, log: log.log }), empresa)).toEqual({
      enviados: 1,
      falhas: 0,
    });
    expect(enviador.enviados[0]?.texto).toContain("Conta: número 222.");
    expect(enviador.enviados[0]?.texto).not.toContain("Maria");
    expect(log.texto()).not.toContain("conta_indisponivel");
  });

  it("EP-C15b. sem leitor, o problema sai com o texto geral", async () => {
    const empresa = await novaEmpresa();
    const ana = await criarDono(empresa, "Ana Dona");
    const l = await ligar(empresa, ana.id, { rotulo: ROTULO });
    await enviarTudo(montar(new EnviadorDeTeste()), empresa);
    await recusar(empresa, l.conexaoId);
    const enviador = new EnviadorDeTeste();
    const log = logDeTeste();

    expect(await enviarTudo(montar(enviador, { semLeitor: true, log: log.log }), empresa)).toEqual({
      enviados: 1,
      falhas: 0,
    });
    expect(enviador.enviados[0]?.assunto).toBe(ASSUNTO_GERAL);
    expect(log.texto()).not.toContain("conta_indisponivel");
  });

  it("EP-C15c. leitor que lança de forma assíncrona e de forma síncrona: a ligação sai sem rótulo e o log não leva a mensagem", async () => {
    for (const leitor of [
      async (): Promise<null> => {
        throw new Error("falha falsa de leitura");
      },
      (): Promise<null> => {
        throw new Error("falha falsa de leitura");
      },
    ]) {
      await limparTudo(a);
      const empresa = await novaEmpresa();
      const ana = await criarDono(empresa, "Ana Dona");
      await ligar(empresa, ana.id, { rotulo: ROTULO });
      const enviador = new EnviadorDeTeste();
      const log = logDeTeste();

      expect(await enviarTudo(montar(enviador, { leitor, log: log.log }), empresa)).toEqual({
        enviados: 1,
        falhas: 0,
      });
      expect(enviador.enviados[0]?.texto).toContain("Conta: número 222.");
      expect(log.texto()).toContain("conta_indisponivel");
      expect(log.texto()).not.toContain("falha falsa de leitura");
    }
  });

  it("EP-C15d. o leitor lança no problema: o texto geral e o log conta_indisponivel", async () => {
    const empresa = await novaEmpresa();
    const ana = await criarDono(empresa, "Ana Dona");
    const l = await ligar(empresa, ana.id, { rotulo: ROTULO });
    await enviarTudo(montar(new EnviadorDeTeste()), empresa);
    await recusar(empresa, l.conexaoId);
    const enviador = new EnviadorDeTeste();
    const log = logDeTeste();
    const leitor = (): Promise<null> => {
      throw new Error("falha falsa de leitura");
    };

    expect(await enviarTudo(montar(enviador, { leitor, log: log.log }), empresa)).toEqual({
      enviados: 1,
      falhas: 0,
    });
    expect(enviador.enviados[0]?.assunto).toBe(ASSUNTO_GERAL);
    expect(log.texto()).toContain("conta_indisponivel");
  });

  it("EP-C15e. a leitura da conta roda depois da reserva e fora da transação dela", async () => {
    const empresa = await novaEmpresa();
    const ana = await criarDono(empresa, "Ana Dona");
    await ligar(empresa, ana.id, { rotulo: ROTULO });
    const vistas: number[] = [];
    const leitor: LeitorDaConta = async (empresaId, conexaoId) => {
      const linhas = await a.comEmpresa(
        empresaId,
        (tx) =>
          tx.query<{ t: number }>(
            "SELECT tentativas AS t FROM public.avisos_email WHERE tipo = 'pagamento'",
          ),
        { atorId: a.ator },
      );
      vistas.push(...linhas.rows.map((x) => x.t));
      return mp.contaParaAviso(empresaId, conexaoId);
    };

    expect(await enviarTudo(montar(new EnviadorDeTeste(), { leitor }), empresa)).toEqual({
      enviados: 1,
      falhas: 0,
    });
    expect(vistas).toEqual([1]);
  });

  it("EP-C20. registrarEncerrado com tentativa antiga, e em linha já enviada: nada muda", async () => {
    const empresa = await novaEmpresa();
    const ana = await criarDono(empresa, "Ana Dona");
    await ligar(empresa, ana.id, { rotulo: ROTULO });
    const r = await reservarConta(empresa);

    expect(await fila.registrarEncerrado(empresa, r.avisoId, 0, "sem_efeito")).toBe(false);
    expect((await avisosDe(empresa))[0]).toMatchObject({ estado: "pendente", tentativas: 1 });

    expect(await fila.registrarEnviado(empresa, r.avisoId, r.tentativa, agora)).toBe(true);
    expect(await fila.registrarEncerrado(empresa, r.avisoId, r.tentativa, "sem_efeito")).toBe(
      false,
    );
    expect((await avisosDe(empresa))[0]).toMatchObject({ estado: "enviado", erro: null });
  });

  it("EP-C21. um 'sem efeito' na frente de um 'ligada': o 'ligada' sai na mesma chamada", async () => {
    const empresa = await novaEmpresa();
    const ana = await criarDono(empresa, "Ana Dona");
    const bruno = await criarDono(empresa, "Bruno Dono");
    const l = await ligar(empresa, ana.id, { rotulo: ROTULO });
    const enviador = new EnviadorDeTeste();
    const envio = montar(enviador);
    await enviarTudo(envio, empresa);
    await recusar(empresa, l.conexaoId);
    await ligar(empresa, ana.id, { rotulo: ROTULO });

    const antes = enviador.enviados.length;
    expect(await enviarTudo(envio, empresa)).toEqual({ enviados: 2, falhas: 0 });
    expect(new Set(enviador.enviados.slice(antes).map((m) => m.para))).toEqual(
      new Set([ana.email, bruno.email]),
    );
  });

  it("EP-C22a. dono desativado depois de ligar: 'destinatario_inativo', e os outros saem", async () => {
    const empresa = await novaEmpresa();
    const ana = await criarDono(empresa, "Ana Dona");
    const bruno = await criarDono(empresa, "Bruno Dono");
    await ligar(empresa, ana.id, { rotulo: ROTULO });
    await a.dono.query("UPDATE plataforma.contas SET ativo = false WHERE id = $1", [bruno.id]);
    const enviador = new EnviadorDeTeste();

    expect(await enviarTudo(montar(enviador), empresa)).toEqual({ enviados: 1, falhas: 1 });
    expect(enviador.enviados.map((m) => m.para)).toEqual([ana.email]);
    expect((await avisosDe(empresa)).find((x) => x.conta_id === bruno.id)).toMatchObject({
      estado: "falhou",
      erro: "destinatario_inativo",
    });
  });

  it("EP-C22b. empresa desativada depois de ligar: 'empresa_inativa' em cada aviso", async () => {
    const empresa = await novaEmpresa();
    const ana = await criarDono(empresa, "Ana Dona");
    await criarDono(empresa, "Bruno Dono");
    await ligar(empresa, ana.id, { rotulo: ROTULO });
    await comoDono(a.dono, empresa, (c) =>
      c.query("UPDATE public.empresas SET ativo = false WHERE id = $1", [empresa]),
    );
    const enviador = new EnviadorDeTeste();

    expect(await enviarTudo(montar(enviador), empresa)).toEqual({ enviados: 0, falhas: 2 });
    expect(enviador.enviados).toHaveLength(0);
    for (const aviso of await avisosDe(empresa)) {
      expect(aviso).toMatchObject({ estado: "falhou", erro: "empresa_inativa" });
    }
  });
});

/** Recua o `criado_em` dos avisos pendentes da empresa (como dono): a data do aviso fica a que o teste escolhe. */
async function recuarPendentes(empresa: EmpresaId, instante: string): Promise<void> {
  await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
    c.query(
      "UPDATE public.avisos_email SET criado_em = $2 WHERE empresa_id = $1 AND tipo = 'pagamento' AND estado = 'pendente'",
      [empresa, instante],
    ),
  );
}

async function nomeDaEmpresa(empresa: EmpresaId): Promise<string> {
  const linhas = await donoQuery<{ nome: string }>(
    a,
    "SELECT nome FROM public.empresas",
    [],
    empresa,
  );
  return naoNulo(linhas[0]).nome;
}

/** O texto que o modelo monta: saudação, o meio (uma linha por parágrafo), o link e a frase final. */
function textoDoAviso(nome: string, meio: string[], frase: string | null): string {
  return [
    `Olá, ${nome}.`,
    "",
    ...meio.flatMap((l) => [l, ""]),
    "Para ver a conta, entre no painel:",
    `${URL_BASE}/painel/pagamento`,
    ...(frase === null ? [] : ["", frase]),
  ].join("\n");
}

/** Os avisos de conta do MP com o assunto e o destinatário dados: tem de haver exatamente um. */
function unicoPara(enviador: EnviadorDeTeste, assunto: string, para: string): MensagemEmail {
  const achados = enviador.enviados.filter((m) => m.assunto === assunto && m.para === para);
  expect(achados, `${assunto} para ${para}`).toHaveLength(1);
  return naoNulo(achados[0]);
}

const FRASE_DESLIGAR_TESTE =
  "Se não foi você, entre no painel, troque a senha e desligue a conta em Pagamento.";
const FRASE_CONFERIR_TESTE =
  "Se não foi você, entre no painel, troque a senha e confira a conta em Pagamento.";
const DEVOLUCOES_TESTE =
  "As devoluções de pagamentos já feitos continuam saindo da conta anterior, enquanto ela tiver acesso.";
/** Criado em 05/12/2026 23:30 no fuso de São Paulo: a data que os textos do envio leem. */
const CRIADO_EM_RECUADO = "2026-12-06T02:30:00.000Z";
const QUANDO_RECUADO = "05/12/2026 às 23:30";

describe("D. correção 1: o aviso diz o que é verdade na hora do envio", () => {
  it("D4. ligar, trocar e desligar com 2 donos: 6 e-mails, cada um com o texto inteiro, o autor e a empresa", async () => {
    const empresa = await novaEmpresa();
    const ana = await criarDono(empresa, "Ana Dona");
    const bruno = await criarDono(empresa, "Bruno Dono");
    const emp = await nomeDaEmpresa(empresa);
    const enviador = new EnviadorDeTeste();
    const envio = montar(enviador);
    const destinos = [
      { nome: "Ana Dona", email: ana.email },
      { nome: "Bruno Dono", email: bruno.email },
    ];

    await ligar(empresa, ana.id, { mpUsuario: "222", rotulo: ROTULO });
    await recuarPendentes(empresa, CRIADO_EM_RECUADO);
    expect(await enviarTudo(envio, empresa)).toEqual({ enviados: 2, falhas: 0 });
    for (const d of destinos) {
      expect(unicoPara(enviador, ASSUNTO_LIGADA, d.email).texto).toBe(
        textoDoAviso(
          d.nome,
          [
            `Ana Dona ligou uma conta do Mercado Pago na empresa ${emp}, em ${QUANDO_RECUADO}.`,
            `Conta: ${ROTULO}, número 222.`,
            "Os pagamentos feitos ao reservar vão para essa conta.",
          ],
          FRASE_DESLIGAR_TESTE,
        ),
      );
    }

    await ligar(empresa, ana.id, {
      mpUsuario: "333",
      rotulo: "Conta Nova (n***@exemplo.com.br)",
    });
    await recuarPendentes(empresa, CRIADO_EM_RECUADO);
    expect(await enviarTudo(envio, empresa)).toEqual({ enviados: 2, falhas: 0 });
    for (const d of destinos) {
      expect(unicoPara(enviador, ASSUNTO_TROCADA, d.email).texto).toBe(
        textoDoAviso(
          d.nome,
          [
            `Ana Dona trocou a conta do Mercado Pago da empresa ${emp}, em ${QUANDO_RECUADO}.`,
            "Conta nova: Conta Nova (n***@exemplo.com.br), número 333.",
            "Conta anterior: número 222.",
            `Os novos pagamentos vão para a conta nova. ${DEVOLUCOES_TESTE}`,
          ],
          FRASE_DESLIGAR_TESTE,
        ),
      );
    }

    expect(await mp.desligar(empresa, ana.id)).toBe(true);
    await recuarPendentes(empresa, CRIADO_EM_RECUADO);
    expect(await enviarTudo(envio, empresa)).toEqual({ enviados: 2, falhas: 0 });
    for (const d of destinos) {
      expect(unicoPara(enviador, ASSUNTO_DESLIGADA, d.email).texto).toBe(
        textoDoAviso(
          d.nome,
          [
            `Ana Dona desligou a conta do Mercado Pago da empresa ${emp}, em ${QUANDO_RECUADO}.`,
            "Conta: Conta Nova (n***@exemplo.com.br), número 333.",
            'Serviços "Paga ao reservar" deixam de ser marcados pelo link e pela secretária até uma conta ser ligada.',
          ],
          FRASE_CONFERIR_TESTE,
        ),
      );
    }
    expect(enviador.enviados).toHaveLength(6);
  });

  it("D5. aviso atrasado: a 222 falha no envio, a 333 é ligada, 6 min depois sai a 222 sem 'vão para essa conta' e a 333 com 'sim'", async () => {
    const empresa = await novaEmpresa();
    const ana = await criarDono(empresa, "Ana Dona");
    await ligar(empresa, ana.id, { mpUsuario: "222", rotulo: ROTULO });
    const enviador = new EnviadorDeTeste();
    const envio = montar(enviador);
    enviador.falhar = () => true;
    expect(await enviarTudo(envio, empresa)).toEqual({ enviados: 0, falhas: 1 });

    await ligar(empresa, ana.id, {
      mpUsuario: "333",
      rotulo: "Conta Nova (n***@exemplo.com.br)",
    });
    enviador.falhar = () => false;
    agora = new Date(agora.getTime() + 6 * MINUTO_MS);
    expect(await enviarTudo(envio, empresa)).toEqual({ enviados: 2, falhas: 0 });

    const ligada = unicoPara(enviador, ASSUNTO_LIGADA, ana.email).texto;
    expect(ligada).toContain("Nenhuma cobrança nova vai para essa conta.");
    expect(ligada).not.toContain("vão para essa conta");
    expect(ligada.endsWith(FRASE_CONFERIR_TESTE)).toBe(true);

    const trocada = unicoPara(enviador, ASSUNTO_TROCADA, ana.email).texto;
    expect(trocada).toContain("\nOs novos pagamentos vão para a conta nova. ");
    expect(trocada).toContain(DEVOLUCOES_TESTE);
    expect(trocada.endsWith(FRASE_DESLIGAR_TESTE)).toBe(true);
  });

  it("D6. troca e, antes do envio, a conta nova é desligada: a 'trocada' diz que a conta nova não recebe", async () => {
    const empresa = await novaEmpresa();
    const ana = await criarDono(empresa, "Ana Dona");
    await ligar(empresa, ana.id, { mpUsuario: "222", rotulo: ROTULO });
    const enviador = new EnviadorDeTeste();
    const envio = montar(enviador);
    await enviarTudo(envio, empresa);
    await ligar(empresa, ana.id, {
      mpUsuario: "333",
      rotulo: "Conta Nova (n***@exemplo.com.br)",
    });
    expect(await mp.desligar(empresa, ana.id)).toBe(true);

    expect(await enviarTudo(envio, empresa)).toEqual({ enviados: 2, falhas: 0 });
    const trocada = unicoPara(enviador, ASSUNTO_TROCADA, ana.email).texto;
    expect(trocada).toContain(
      `\nNenhuma cobrança nova vai para a conta nova. Veja a situação atual em Pagamento. ${DEVOLUCOES_TESTE}\n`,
    );
    expect(trocada.endsWith(FRASE_CONFERIR_TESTE)).toBe(true);
  });

  it("D7. anterior sem acesso: a 222 perde o acesso, a 333 é ligada; a 'trocada' tem a devolução inteira ('enquanto ela tiver acesso')", async () => {
    const empresa = await novaEmpresa();
    const ana = await criarDono(empresa, "Ana Dona");
    const l = await ligar(empresa, ana.id, { mpUsuario: "222", rotulo: ROTULO });
    const enviador = new EnviadorDeTeste();
    const envio = montar(enviador);
    await enviarTudo(envio, empresa);
    await mp.marcarSemAcesso(empresa, l.conexaoId, await versaoDe(empresa, l.conexaoId));
    await ligar(empresa, ana.id, {
      mpUsuario: "333",
      rotulo: "Conta Nova (n***@exemplo.com.br)",
    });

    // O 'parou' da 222 vira sem efeito: a pessoa já trocou a conta (EP-C13b). Sai só a trocada.
    const antes = enviador.enviados.length;
    expect(await enviarTudo(envio, empresa)).toEqual({ enviados: 1, falhas: 0 });
    expect(enviador.enviados.length - antes).toBe(1);
    const trocada = comAssunto(enviador, ASSUNTO_TROCADA, antes);
    expect(trocada).toHaveLength(1);
    expect(trocada[0]?.texto).toContain(
      `\nOs novos pagamentos vão para a conta nova. ${DEVOLUCOES_TESTE}\n`,
    );
    expect(trocada[0]?.texto).toContain("enquanto ela tiver acesso.");
  });

  it("D8. 'sem efeito' (EP-C13 ampliado): uma linha 'info' com codigo sem_efeito, e nenhuma 'warn' ou 'error' com esse código", async () => {
    const empresa = await novaEmpresa();
    const ana = await criarDono(empresa, "Ana Dona");
    const l = await ligar(empresa, ana.id, { rotulo: ROTULO });
    const enviador = new EnviadorDeTeste();
    const log = logDeTeste();
    const envio = montar(enviador, { log: log.log });
    await enviarTudo(envio, empresa);
    await recusar(empresa, l.conexaoId);
    await ligar(empresa, ana.id, { rotulo: ROTULO });
    expect(await enviarTudo(envio, empresa)).toEqual({ enviados: 1, falhas: 0 });

    const registros = log
      .texto()
      .split("\n")
      .filter((linha) => linha !== "")
      .map((linha) => JSON.parse(linha) as { nivel: string; campos: { codigo?: string } });
    const semEfeito = registros.filter((r) => r.campos.codigo === "sem_efeito");
    expect(semEfeito.map((r) => r.nivel)).toEqual(["info"]);
  });

  it("D9. registro de encerramento descartado: não conta como falha nem como enviado; log registro_descartado; nenhum e-mail", async () => {
    const empresa = await novaEmpresa();
    const ana = await criarDono(empresa, "Ana Dona");
    const l = await ligar(empresa, ana.id, { rotulo: ROTULO });
    const enviador = new EnviadorDeTeste();
    await enviarTudo(montar(enviador), empresa);
    // A ligação de agora é a que ficou enviada; o problema da recusa fica para encerrar.
    await recusar(empresa, l.conexaoId);
    await ligar(empresa, ana.id, { rotulo: ROTULO });
    // Dois avisos pendentes: o problema (criado antes) e a ligação nova. A ligação nova é marcada como
    // enviada sem e-mail, para que só o problema sobre. O problema é reservado e falha de propósito, para
    // ficar pendente com um prazo adiante, e a reserva seguinte pega a ligação nova.
    const primeiro = await reservarConta(empresa);
    expect(
      await fila.registrarFalha(
        empresa,
        primeiro.avisoId,
        primeiro.tentativa,
        "falha_envio",
        agora,
      ),
    ).toBe(true);
    const ligadaNova = await reservarConta(empresa);
    expect(
      await fila.registrarEnviado(empresa, ligadaNova.avisoId, ligadaNova.tentativa, agora),
    ).toBe(true);
    agora = new Date(agora.getTime() + 6 * MINUTO_MS);

    const filaSemEncerrar = { ...fila, registrarEncerrado: async () => false };
    const log = logDeTeste();
    const antes = enviador.enviados.length;
    const envio = criarEnvioDeAvisos({
      fila: filaSemEncerrar,
      enviador,
      urlBase: URL_BASE,
      relogio: () => agora,
      log: log.log,
      contaDoAviso: (empresaId, conexaoId) => mp.contaParaAviso(empresaId, conexaoId),
    });

    expect(await enviarTudo(envio, empresa)).toEqual({ enviados: 0, falhas: 0 });
    expect(enviador.enviados.length - antes).toBe(0);
    expect(log.texto()).toContain("registro_descartado");
  });

  it("D10. recusa e o relógio do envio passa de expira_em: 'Ligue a conta de novo para não parar de cobrar.', sem data", async () => {
    const empresa = await novaEmpresa();
    const ana = await criarDono(empresa, "Ana Dona");
    const l = await ligar(empresa, ana.id, { rotulo: ROTULO });
    const enviador = new EnviadorDeTeste();
    const envio = montar(enviador);
    await enviarTudo(envio, empresa);
    await recusar(empresa, l.conexaoId);
    await recuarPendentes(empresa, CRIADO_EM_RECUADO);
    // A validade da chave é de meses. Põe `expira_em` um minuto adiante da hora do banco (como EP-C4) e
    // o relógio do envio duas horas adiante: o relógio injetado passa de `expira_em`, e o banco ainda não.
    const agoraReal = Date.now();
    await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
      c.query("UPDATE public.mp_chaves SET expira_em = $2 WHERE empresa_id = $1", [
        empresa,
        new Date(agoraReal + MINUTO_MS),
      ]),
    );
    agora = new Date(agoraReal + 2 * 60 * MINUTO_MS);

    const antes = enviador.enviados.length;
    expect(await enviarTudo(envio, empresa)).toEqual({ enviados: 1, falhas: 0 });
    expect(enviador.enviados.slice(antes)[0]?.texto).toBe(
      textoDoAviso(
        "Ana Dona",
        [
          `O Mercado Pago não renovou a ligação da conta da empresa ${await nomeDaEmpresa(empresa)}. O problema apareceu em ${QUANDO_RECUADO}.`,
          `Conta: ${ROTULO}, número 222.`,
          "Ligue a conta de novo para não parar de cobrar.",
        ],
        null,
      ),
    );
  });
});

describe("EP-C23. conta ligada sem rótulo, com o leitor funcionando (correção 2, revisão 2)", () => {
  it("EP-C23. a conta lida sem nome sai com o número e com 'Os pagamentos feitos ao reservar vão para essa conta.'", async () => {
    const empresa = await novaEmpresa();
    const ana = await criarDono(empresa, "Ana Dona");
    await ligar(empresa, ana.id, { mpUsuario: "222" });
    const enviador = new EnviadorDeTeste();

    expect(await enviarTudo(montar(enviador), empresa)).toEqual({ enviados: 1, falhas: 0 });
    const texto = naoNulo(enviador.enviados[0]).texto;
    expect(texto).toContain("Conta: número 222.");
    expect(texto).toContain("Os pagamentos feitos ao reservar vão para essa conta.");
    expect(texto).not.toContain("Veja em Pagamento qual conta recebe agora.");
  });
});
