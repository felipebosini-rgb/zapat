import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { criarEnvioDeAvisos, type EnvioDeAvisos, type LogDeAvisos } from "../src/avisos/envio.ts";
import { type AvisosEmail, criarAvisosEmail, type Reserva } from "../src/db/avisos-email.ts";
import type { ComEmpresa } from "../src/db/com-empresa.ts";
import { criarMudancasConfig } from "../src/db/mudancas-config.ts";
import {
  ENVIOS_POR_CHAMADA_MAX,
  ESPERAS_MIN,
  esperaDepoisDaFalha,
  INTERVALO_DO_LACO_MS,
  PRAZO_ENVIO_MS,
  RESERVA_MIN,
  TENTATIVAS_MAX,
  textoDoEmail,
} from "../src/dominio/avisos.ts";
import type { ContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import type { EnviadorEmail, MensagemEmail } from "../src/email/enviador.ts";
import { ASSUNTO_MUDANCA_DE_DINHEIRO } from "../src/email/modelos.ts";
import { formatarDiaHora } from "../src/web/rotas/agenda.ts";
import { varrerBancoTodo } from "./ajudantes/acesso.ts";
import {
  type Ambiente,
  abrirAmbiente,
  abrirTransacaoApp,
  comoDonoAtor,
  fecharAmbiente,
  limparTudo,
} from "./ajudantes/agenda.ts";
import { comoDono } from "./ajudantes/banco.ts";
import { type MundoDono, mundoDono, semearConta } from "./ajudantes/modo-dono.ts";
import { avisosDe, precoItem, semearMudanca } from "./ajudantes/mudancas.ts";

/**
 * Fatia 2.1c-1 (PR B, AV): a fila e o envio dos avisos de e-mail no PostgreSQL real, com um
 * enviador de teste (resultado decidido por chamada) e relógio controlado, T0 = 2027-01-05T12:00Z.
 */

const T0 = new Date("2027-01-05T12:00:00.000Z");
const minutos = (n: number): Date => new Date(T0.getTime() + n * 60_000);
const URL_BASE = "https://painel.teste";
const ZERO = { enviados: 0, falhas: 0 };

let a: Ambiente;
beforeAll(async () => {
  a = await abrirAmbiente();
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const esperar = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Enviador de teste: a chamada n recebe o resultado de `resultado(n)` (lança = falha). */
class EnviadorDeTeste implements EnviadorEmail {
  readonly enviados: MensagemEmail[] = [];
  chamadas = 0;
  resultado: (n: number, mensagem: MensagemEmail) => Promise<void> = async () => {};

  async enviar(mensagem: MensagemEmail): Promise<void> {
    this.chamadas += 1;
    await this.resultado(this.chamadas, mensagem);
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

let agora = T0;
const filaPadrao = (): AvisosEmail =>
  criarAvisosEmail({ comEmpresa: a.comEmpresa, executor: a.pool });

function montar(o: {
  enviador: EnviadorEmail;
  fila?: AvisosEmail;
  log?: LogDeAvisos;
  prazoEnvioMs?: number;
  intervaloMs?: number;
}): EnvioDeAvisos {
  return criarEnvioDeAvisos({
    fila: o.fila ?? filaPadrao(),
    enviador: o.enviador,
    urlBase: URL_BASE,
    relogio: () => agora,
    log: o.log ?? logDeTeste().log,
    ...(o.prazoEnvioMs === undefined ? {} : { prazoEnvioMs: o.prazoEnvioMs }),
    ...(o.intervaloMs === undefined ? {} : { intervaloMs: o.intervaloMs }),
  });
}

/** E-mail de uma conta, lido como dono do banco (a conta de teste não tem outra leitura). */
async function emailDe(conta: ContaId): Promise<string> {
  const { rows } = await a.dono.query<{ email: string }>(
    "SELECT email FROM plataforma.contas WHERE id = $1",
    [conta],
  );
  return String(rows[0]?.email);
}

/** Nome de uma conta, lido como dono do banco (A2: o log não pode levar o nome). */
async function nomeDe(conta: ContaId): Promise<string> {
  const { rows } = await a.dono.query<{ nome: string }>(
    "SELECT nome FROM plataforma.contas WHERE id = $1",
    [conta],
  );
  return String(rows[0]?.nome);
}

/**
 * Um dono ativo e uma mudança de dinheiro (preço 5000 para 5500). `extras` donos a mais são criados
 * ANTES da mudança: o aviso nasce no `aplicar`, um por dono ativo daquele instante.
 */
async function cenarioUmDono(
  extras = 0,
): Promise<{ w: MundoDono; mudanca: string; contas: ContaId[] }> {
  const w = await mundoDono(a);
  const contas: ContaId[] = [];
  for (let i = 0; i < extras; i += 1) {
    contas.push(await semearConta(a, w.empresa));
  }
  const mudanca = await semearMudanca(a, {
    empresa: w.empresa,
    conta: w.conta,
    tipo: "mudar_preco",
    itens: [precoItem(w.servico, 5000, 5500)],
  });
  return { w, mudanca, contas };
}

/** Avisos de uma mudança, como dono do banco. */
async function avisosDaMudanca(empresa: EmpresaId, mudanca: string) {
  return (await avisosDe(a, empresa)).filter((l) => l.mudanca_id === mudanca);
}

/** O único aviso de uma mudança (cenários de um dono). */
async function unicoAviso(empresa: EmpresaId, mudanca: string) {
  const linhas = await avisosDaMudanca(empresa, mudanca);
  const linha = linhas[0];
  if (!linha || linhas.length !== 1) {
    throw new Error(`esperava 1 aviso, veio ${linhas.length}`);
  }
  return linha;
}

/** Altera a linha de um aviso como dono do banco (cenários de queda e de reserva antiga). */
async function ajustarAviso(
  empresa: EmpresaId,
  conta: ContaId,
  sql: string,
  valores: unknown[],
): Promise<void> {
  await comoDonoAtor(a.dono, empresa, conta, async (c) => {
    await c.query(sql, valores);
  });
}

/** A reserva de um aviso, ou falha se não for uma reserva de envio. */
function deEnviar(r: Reserva): Extract<Reserva, { tipo: "enviar" }> {
  if (r.tipo !== "enviar") {
    throw new Error(`esperava uma reserva de envio, veio ${r.tipo}`);
  }
  return r;
}

describe("AV-D: regras puras (dominio/avisos.ts)", () => {
  it("AV-D1 constantes", () => {
    expect(TENTATIVAS_MAX).toBe(7);
    expect([...ESPERAS_MIN]).toEqual([5, 15, 60, 180, 360, 720]);
    expect(RESERVA_MIN).toBe(10);
    expect(PRAZO_ENVIO_MS).toBe(60_000);
    expect(INTERVALO_DO_LACO_MS).toBe(300_000);
    expect(ENVIOS_POR_CHAMADA_MAX).toBe(50);
  });

  it("AV-D2 espera depois de cada falha; a 7ª e além terminam (null)", () => {
    expect([1, 2, 3, 4, 5, 6].map((n) => esperaDepoisDaFalha(n))).toEqual([
      5, 15, 60, 180, 360, 720,
    ]);
    expect(esperaDepoisDaFalha(7)).toBeNull();
    expect(esperaDepoisDaFalha(8)).toBeNull();
  });

  it("AV-D3 texto da situação do e-mail (D36): precedência falhou, pendente, enviado; contagem, sem nome", () => {
    expect(textoDoEmail([])).toBeNull();
    expect(textoDoEmail(["enviado", "enviado"])).toBe("E-mail de aviso enviado.");
    expect(textoDoEmail(["enviado", "pendente"])).toBe(
      "E-mail de aviso ainda não enviado para 1 de 2 donos. O sistema continua tentando.",
    );
    expect(textoDoEmail(["pendente"])).toBe(
      "E-mail de aviso ainda não enviado para 1 de 1 dono. O sistema continua tentando.",
    );
    expect(textoDoEmail(["falhou", "enviado"])).toBe(
      "Não conseguimos confirmar o envio do e-mail de aviso para 1 de 2 donos.",
    );
    expect(textoDoEmail(["falhou", "pendente"])).toBe(
      "Não conseguimos confirmar o envio do e-mail de aviso para 1 de 2 donos.",
    );
    expect(textoDoEmail(["falhou"])).toBe(
      "Não conseguimos confirmar o envio do e-mail de aviso para 1 de 1 dono.",
    );
    expect(textoDoEmail(["falhou", "falhou"])).toBe(
      "Não conseguimos confirmar o envio do e-mail de aviso para 2 de 2 donos.",
    );
  });
});

describe("AV: envio e fila no PostgreSQL", () => {
  it("AV-1 dois donos ativos: um e-mail por endereço; a segunda chamada não envia", async () => {
    const { w, mudanca, contas } = await cenarioUmDono(1);
    const outro = contas[0] as ContaId;
    const e = new EnviadorDeTeste();
    const avisos = montar({ enviador: e });
    agora = T0;
    expect(await avisos.enviarDaEmpresa(w.empresa)).toEqual({ enviados: 2, falhas: 0 });
    expect(e.enviados.map((m) => m.para).sort()).toEqual(
      [await emailDe(w.conta), await emailDe(outro)].sort(),
    );
    const linhas = await avisosDaMudanca(w.empresa, mudanca);
    expect(linhas).toHaveLength(2);
    for (const l of linhas) {
      expect(l.estado).toBe("enviado");
      expect(l.tentativas).toBe(1);
      expect(l.enviado_em).toEqual(T0);
      expect(l.erro).toBeNull();
    }
    expect(await avisos.enviarDaEmpresa(w.empresa)).toEqual(ZERO);
    expect(e.chamadas).toBe(2);
  });

  it("AV-2 primeira falha, segunda dá certo: pendente com a espera; depois enviado", async () => {
    const { w, mudanca } = await cenarioUmDono();
    const e = new EnviadorDeTeste();
    e.resultado = async (n) => {
      if (n === 1) {
        throw new Error("falha de teste");
      }
    };
    const avisos = montar({ enviador: e });
    agora = T0;
    expect(await avisos.enviarDaEmpresa(w.empresa)).toEqual({ enviados: 0, falhas: 1 });
    let l = await unicoAviso(w.empresa, mudanca);
    expect(l).toMatchObject({ estado: "pendente", tentativas: 1, erro: "falha_envio" });
    expect(l.proxima_em).toEqual(minutos(5));
    agora = minutos(5);
    expect(await avisos.enviarDaEmpresa(w.empresa)).toEqual({ enviados: 1, falhas: 0 });
    l = await unicoAviso(w.empresa, mudanca);
    expect(l).toMatchObject({ estado: "enviado", tentativas: 2, erro: null });
    expect(e.chamadas).toBe(2);
  });

  it("AV-3 sempre falha: a espera de cada falha, depois falhou na 7ª (22 h 20 depois da 1ª)", async () => {
    const { w, mudanca } = await cenarioUmDono();
    const e = new EnviadorDeTeste();
    e.resultado = async () => {
      throw new Error("falha de teste");
    };
    const avisos = montar({ enviador: e });
    const chamadasEm = [0, 5, 20, 80, 260, 620, 1340];
    const proximas = [
      "2027-01-05T12:05:00.000Z",
      "2027-01-05T12:20:00.000Z",
      "2027-01-05T13:20:00.000Z",
      "2027-01-05T16:20:00.000Z",
      "2027-01-05T22:20:00.000Z",
      "2027-01-06T10:20:00.000Z",
    ];
    for (let i = 0; i < chamadasEm.length; i += 1) {
      agora = minutos(chamadasEm[i] ?? 0);
      await avisos.enviarDaEmpresa(w.empresa);
      const l = await unicoAviso(w.empresa, mudanca);
      if (i < 6) {
        expect(l).toMatchObject({ estado: "pendente", tentativas: i + 1, erro: "falha_envio" });
        expect(l.proxima_em).toEqual(new Date(proximas[i] ?? ""));
      }
    }
    const fim = await unicoAviso(w.empresa, mudanca);
    expect(fim).toMatchObject({ estado: "falhou", tentativas: 7, erro: "falha_envio" });
    agora = minutos(100_000);
    expect(await avisos.enviarDaEmpresa(w.empresa)).toEqual(ZERO);
    expect(e.chamadas).toBe(7);
  });

  it("AV-4 limite do vencimento: em T0+5 min − 1 ms não envia; em T0+5 min envia", async () => {
    const { w, mudanca } = await cenarioUmDono();
    const e = new EnviadorDeTeste();
    e.resultado = async (n) => {
      if (n === 1) {
        throw new Error("falha de teste");
      }
    };
    const avisos = montar({ enviador: e });
    agora = T0;
    await avisos.enviarDaEmpresa(w.empresa);
    const antes = await unicoAviso(w.empresa, mudanca);
    agora = new Date(minutos(5).getTime() - 1);
    expect(await avisos.enviarDaEmpresa(w.empresa)).toEqual(ZERO);
    expect(await unicoAviso(w.empresa, mudanca)).toEqual(antes);
    agora = minutos(5);
    expect(await avisos.enviarDaEmpresa(w.empresa)).toEqual({ enviados: 1, falhas: 0 });
  });

  it("AV-5 linha nova (tentativas 0, proxima_em do banco) com o relógio do processo um dia antes: envia (D26)", async () => {
    const { w, mudanca } = await cenarioUmDono();
    const e = new EnviadorDeTeste();
    const avisos = montar({ enviador: e });
    // O relógio do processo fica um dia ANTES do relógio do banco (que deu o proxima_em da linha nova).
    const { rows } = await a.dono.query<{ agora: Date }>("SELECT now() AS agora");
    agora = new Date(Number(rows[0]?.agora.getTime()) - 24 * 3_600_000);
    expect(await avisos.enviarDaEmpresa(w.empresa)).toEqual({ enviados: 1, falhas: 0 });
    expect(await unicoAviso(w.empresa, mudanca)).toMatchObject({
      estado: "enviado",
      tentativas: 1,
    });
  });

  it("AV-6 queda depois da reserva: a linha segue pendente com 10 min; só envia depois disso", async () => {
    const { w, mudanca } = await cenarioUmDono();
    const fila = filaPadrao();
    const r = deEnviar(await fila.reservarProximo(w.empresa, T0));
    expect(r.tentativa).toBe(1);
    let l = await unicoAviso(w.empresa, mudanca);
    expect(l).toMatchObject({ estado: "pendente", tentativas: 1 });
    expect(l.proxima_em).toEqual(minutos(10));
    const e = new EnviadorDeTeste();
    const avisos = montar({ enviador: e });
    agora = new Date(minutos(10).getTime() - 1);
    expect(await avisos.enviarDaEmpresa(w.empresa)).toEqual(ZERO);
    expect(e.chamadas).toBe(0);
    agora = minutos(10);
    expect(await avisos.enviarDaEmpresa(w.empresa)).toEqual({ enviados: 1, falhas: 0 });
    l = await unicoAviso(w.empresa, mudanca);
    expect(l).toMatchObject({ estado: "enviado", tentativas: 2 });
  });

  it("AV-7 queda na 7ª: a linha com 7 tentativas termina falhou (sem_resposta), sem erro de CHECK", async () => {
    const { w, mudanca } = await cenarioUmDono();
    const conta = w.conta;
    await ajustarAviso(
      w.empresa,
      conta,
      "UPDATE public.avisos_email SET tentativas = 7, proxima_em = $1 WHERE mudanca_id = $2",
      [T0, mudanca],
    );
    const e = new EnviadorDeTeste();
    const avisos = montar({ enviador: e });
    agora = new Date(T0.getTime() - 1);
    expect(await avisos.enviarDaEmpresa(w.empresa)).toEqual(ZERO);
    expect(await unicoAviso(w.empresa, mudanca)).toMatchObject({
      estado: "pendente",
      tentativas: 7,
    });
    agora = T0;
    expect(await avisos.enviarDaEmpresa(w.empresa)).toEqual({ enviados: 0, falhas: 1 });
    expect(await unicoAviso(w.empresa, mudanca)).toMatchObject({
      estado: "falhou",
      tentativas: 7,
      erro: "sem_resposta",
    });
    expect(e.chamadas).toBe(0);
  });

  it("AV-8 registro atrasado: a reserva antiga não mexe na linha; só a atual vale", async () => {
    const { w, mudanca } = await cenarioUmDono();
    const fila = filaPadrao();
    const r1 = deEnviar(await fila.reservarProximo(w.empresa, T0));
    const r2 = deEnviar(await fila.reservarProximo(w.empresa, minutos(10)));
    expect([r1.tentativa, r2.tentativa]).toEqual([1, 2]);
    const antes = await unicoAviso(w.empresa, mudanca);
    expect(await fila.registrarEnviado(w.empresa, r1.avisoId, 1, minutos(10))).toBe(false);
    expect(await fila.registrarFalha(w.empresa, r1.avisoId, 1, "prazo", minutos(10))).toBe(false);
    expect(await unicoAviso(w.empresa, mudanca)).toEqual(antes);
    expect(antes).toMatchObject({ estado: "pendente", tentativas: 2 });
    expect(await fila.registrarEnviado(w.empresa, r2.avisoId, 2, minutos(10))).toBe(true);
    expect(await fila.registrarFalha(w.empresa, r2.avisoId, 2, "prazo", minutos(10))).toBe(false);
    expect(await unicoAviso(w.empresa, mudanca)).toMatchObject({
      estado: "enviado",
      tentativas: 2,
    });
  });

  it("AV-8 (2) registro tardio numa linha já falhou (7ª tentativa): não vira enviado (D24, estado pendente)", async () => {
    const { w, mudanca } = await cenarioUmDono();
    const e = new EnviadorDeTeste();
    e.resultado = async () => {
      throw new Error("falha de teste");
    };
    const avisos = montar({ enviador: e });
    for (const n of [0, 5, 20, 80, 260, 620, 1340]) {
      agora = minutos(n);
      await avisos.enviarDaEmpresa(w.empresa);
    }
    const antes = await unicoAviso(w.empresa, mudanca);
    expect(antes).toMatchObject({ estado: "falhou", tentativas: 7 });
    const fila = filaPadrao();
    expect(await fila.registrarEnviado(w.empresa, antes.id, 7, minutos(1340))).toBe(false);
    expect(await unicoAviso(w.empresa, mudanca)).toEqual(antes);
  });

  it("AV-9 envio travado passa do prazo: falha 'prazo'; o resultado tardio não muda nada", async () => {
    const { w, mudanca } = await cenarioUmDono();
    const e = new EnviadorDeTeste();
    let segurar: { resolver: () => void; rejeitar: (erro: Error) => void } | undefined;
    e.resultado = () =>
      new Promise<void>((resolver, rejeitar) => {
        segurar = { resolver, rejeitar };
      });
    const avisos = montar({ enviador: e, prazoEnvioMs: 30 });
    agora = T0;
    expect(await avisos.enviarDaEmpresa(w.empresa)).toEqual({ enviados: 0, falhas: 1 });
    const l = await unicoAviso(w.empresa, mudanca);
    expect(l).toMatchObject({ estado: "pendente", tentativas: 1, erro: "prazo" });
    expect(l.proxima_em).toEqual(minutos(5));
    segurar?.resolver();
    await esperar(10);
    expect(await unicoAviso(w.empresa, mudanca)).toEqual(l);
  });

  it("AV-9 (2) o prazo vence e depois o envio rejeita: nada muda e nenhuma rejeição solta", async () => {
    const { w, mudanca } = await cenarioUmDono();
    const e = new EnviadorDeTeste();
    let rejeitar: ((erro: Error) => void) | undefined;
    e.resultado = () =>
      new Promise<void>((_resolver, rejeitarAgora) => {
        rejeitar = rejeitarAgora;
      });
    const avisos = montar({ enviador: e, prazoEnvioMs: 30 });
    agora = T0;
    await avisos.enviarDaEmpresa(w.empresa);
    const l = await unicoAviso(w.empresa, mudanca);
    rejeitar?.(new Error("tarde demais"));
    await esperar(10);
    expect(await unicoAviso(w.empresa, mudanca)).toEqual(l);
    expect(l.erro).toBe("prazo");
  });

  it("AV-10 duas chamadas ao mesmo tempo, e rodada() com enviarDaEmpresa: um e-mail por dono, nunca mais", async () => {
    const { w, mudanca } = await cenarioUmDono(1);
    const e = new EnviadorDeTeste();
    e.resultado = () => esperar(20);
    const avisos = montar({ enviador: e });
    agora = T0;
    const [x, y] = await Promise.all([
      avisos.enviarDaEmpresa(w.empresa),
      avisos.enviarDaEmpresa(w.empresa),
    ]);
    expect(x.enviados + y.enviados).toBe(2);
    expect(e.enviados).toHaveLength(2);
    for (const l of await avisosDaMudanca(w.empresa, mudanca)) {
      expect(l.tentativas).toBe(1);
    }
    // rodada() junto com enviarDaEmpresa, em outra mudança com os mesmos dois donos.
    await semearMudanca(a, {
      empresa: w.empresa,
      conta: w.conta,
      tipo: "mudar_preco",
      itens: [precoItem(w.servico, 5500, 6000)],
    });
    await Promise.all([avisos.rodada(), avisos.enviarDaEmpresa(w.empresa)]);
    expect(e.enviados).toHaveLength(4);
    expect(e.chamadas).toBe(4);
  });

  it("AV-11 dono desativado depois da mudança: só o ativo recebe; o desativado termina destinatario_inativo", async () => {
    const { w, mudanca, contas } = await cenarioUmDono(1);
    const outro = contas[0] as ContaId;
    await a.dono.query("UPDATE plataforma.contas SET ativo = false WHERE id = $1", [outro]);
    const e = new EnviadorDeTeste();
    const avisos = montar({ enviador: e });
    agora = T0;
    expect(await avisos.enviarDaEmpresa(w.empresa)).toEqual({ enviados: 1, falhas: 1 });
    expect(e.enviados.map((m) => m.para)).toEqual([await emailDe(w.conta)]);
    const linhas = await avisosDaMudanca(w.empresa, mudanca);
    const desativado = linhas.find((l) => l.conta_id === outro);
    expect(desativado).toMatchObject({
      estado: "falhou",
      erro: "destinatario_inativo",
      tentativas: 0,
    });
  });

  it("AV-12 aviso da empresa A apontando para o dono da empresa B: ninguém de B recebe; falhou", async () => {
    const { w: wA, mudanca } = await cenarioUmDono();
    const wB = await mundoDono(a);
    await comoDonoAtor(a.dono, wA.empresa, wA.conta, async (c) => {
      await c.query(
        "INSERT INTO public.avisos_email (empresa_id, mudanca_id, conta_id) VALUES ($1, $2, $3)",
        [wA.empresa, mudanca, wB.conta],
      );
    });
    const e = new EnviadorDeTeste();
    const avisos = montar({ enviador: e });
    agora = T0;
    await avisos.enviarDaEmpresa(wA.empresa);
    const emailB = await emailDe(wB.conta);
    expect(e.enviados.map((m) => m.para)).not.toContain(emailB);
    const linhaDeB = (await avisosDaMudanca(wA.empresa, mudanca)).find(
      (l) => l.conta_id === wB.conta,
    );
    expect(linhaDeB).toMatchObject({ estado: "falhou", erro: "destinatario_inativo" });
  });

  it("AV-13 duas empresas: cada dono recebe a própria mudança, sem o nome da outra", async () => {
    const wA = await mundoDono(a);
    const wB = await mundoDono(a);
    const mA = await semearMudanca(a, {
      empresa: wA.empresa,
      conta: wA.conta,
      tipo: "mudar_preco",
      itens: [precoItem(wA.servico, 5000, 5500, "Corte A")],
    });
    const mB = await semearMudanca(a, {
      empresa: wB.empresa,
      conta: wB.conta,
      tipo: "mudar_preco",
      itens: [precoItem(wB.servico, 5000, 5500, "Corte B")],
    });
    const e = new EnviadorDeTeste();
    const avisos = montar({ enviador: e });
    agora = T0;
    expect(await avisos.enviarDaEmpresa(wA.empresa)).toEqual({ enviados: 1, falhas: 0 });
    expect(e.enviados).toHaveLength(1);
    expect(e.enviados[0]?.para).toBe(await emailDe(wA.conta));
    expect(e.enviados[0]?.texto).toContain("Corte A");
    expect(e.enviados[0]?.texto).not.toContain("Corte B");
    expect(await unicoAviso(wB.empresa, mB)).toMatchObject({ tentativas: 0, estado: "pendente" });
    expect(await avisos.rodada()).toEqual({ enviados: 1, falhas: 0 });
    expect(e.enviados[1]?.para).toBe(await emailDe(wB.conta));
    expect(e.enviados[1]?.texto).toContain("Corte B");
    expect(e.enviados[1]?.texto).not.toContain("Corte A");
    expect(await unicoAviso(wA.empresa, mA)).toMatchObject({ estado: "enviado" });
  });

  it("AV-14 empresa desativada: nenhum e-mail; o aviso termina falhou (empresa_inativa), sem tentativa", async () => {
    const { w, mudanca } = await cenarioUmDono();
    await comoDono(a.dono, w.empresa, (c) =>
      c.query("UPDATE public.empresas SET ativo = false WHERE id = $1", [w.empresa]),
    );
    const e = new EnviadorDeTeste();
    const avisos = montar({ enviador: e });
    agora = T0;
    expect(await avisos.rodada()).toEqual({ enviados: 0, falhas: 1 });
    expect(e.chamadas).toBe(0);
    expect(await unicoAviso(w.empresa, mudanca)).toMatchObject({
      estado: "falhou",
      erro: "empresa_inativa",
      tentativas: 0,
    });
  });

  it("AV-15 itens ilegíveis na mudança: nenhum e-mail; o aviso termina falhou (mudanca_invalida)", async () => {
    const w = await mundoDono(a);
    const real = await semearMudanca(a, {
      empresa: w.empresa,
      conta: w.conta,
      tipo: "mudar_servico",
      itens: [
        {
          alvo: "servico",
          id: w.servico,
          nome: "Corte",
          antes: { duracaoMin: 30 },
          depois: { duracaoMin: 45 },
        },
      ],
    });
    // Origem `desfazer` (a CHECK de origem exige acao nula e desfaz_id) com itens ilegíveis.
    const mudanca = await comoDonoAtor(a.dono, w.empresa, w.conta, async (c) => {
      await c.query("ALTER TABLE public.mudancas_config DISABLE TRIGGER mudancas_config_2_valida");
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO public.mudancas_config
           (empresa_id, origem, desfaz_id, conta_id, autor_nome, tipo, itens, dinheiro, resumo)
         VALUES ($1, 'desfazer', $2, $3, 'Dona Ju', 'mudar_preco', '[{"alvo":"nada"}]'::jsonb, true, 'Corte')
         RETURNING id`,
        [w.empresa, real, w.conta],
      );
      await c.query("ALTER TABLE public.mudancas_config ENABLE TRIGGER mudancas_config_2_valida");
      const id = String(rows[0]?.id);
      await c.query(
        "INSERT INTO public.avisos_email (empresa_id, mudanca_id, conta_id) VALUES ($1, $2, $3)",
        [w.empresa, id, w.conta],
      );
      return id;
    });
    const e = new EnviadorDeTeste();
    const avisos = montar({ enviador: e });
    agora = T0;
    await avisos.enviarDaEmpresa(w.empresa);
    expect(e.chamadas).toBe(0);
    expect(await unicoAviso(w.empresa, mudanca)).toMatchObject({
      estado: "falhou",
      erro: "mudanca_invalida",
      tentativas: 0,
    });
  });

  it("AV-16 o servidor de e-mail recusa com a mensagem dele: o log e o banco não guardam nada disso (endereço e nome reais)", async () => {
    const { w } = await cenarioUmDono();
    const email = await emailDe(w.conta);
    const nome = await nomeDe(w.conta);
    const e = new EnviadorDeTeste();
    e.resultado = async () => {
      throw new Error(`550 caixa ${email} recusada MARCA_SMTP_XYZ`);
    };
    const log = logDeTeste();
    const avisos = montar({ enviador: e, log: log.log });
    agora = T0;
    await avisos.enviarDaEmpresa(w.empresa);
    const texto = log.texto();
    expect(texto).not.toContain("MARCA_SMTP_XYZ");
    expect(texto).not.toContain(email);
    expect(texto).not.toContain(nome);
    expect(texto).not.toContain("Corte");
    expect(texto).not.toContain("R$");
    expect(texto).toContain("falha_envio");
    expect(await varrerBancoTodo(a.dono, "MARCA_SMTP_XYZ", [w.empresa])).toEqual([]);
    expect((await avisosDe(a, w.empresa))[0]?.erro).toBe("falha_envio");

    // O envio que dá certo e o aviso encerrado (dono desativado) também não levam endereço nem nome.
    const ok = await cenarioUmDono();
    const emailOk = await emailDe(ok.w.conta);
    const nomeOk = await nomeDe(ok.w.conta);
    const logOk = logDeTeste();
    agora = T0;
    expect(
      await montar({ enviador: new EnviadorDeTeste(), log: logOk.log }).enviarDaEmpresa(
        ok.w.empresa,
      ),
    ).toEqual({ enviados: 1, falhas: 0 });
    expect(logOk.texto()).toContain("aviso de mudança enviado");
    expect(logOk.texto()).not.toContain(emailOk);
    expect(logOk.texto()).not.toContain(nomeOk);
    const enc = await cenarioUmDono();
    const emailEnc = await emailDe(enc.w.conta);
    const nomeEnc = await nomeDe(enc.w.conta);
    await a.dono.query("UPDATE plataforma.contas SET ativo = false WHERE id = $1", [enc.w.conta]);
    const logEnc = logDeTeste();
    expect(
      await montar({ enviador: new EnviadorDeTeste(), log: logEnc.log }).enviarDaEmpresa(
        enc.w.empresa,
      ),
    ).toEqual({ enviados: 0, falhas: 1 });
    expect(logEnc.texto()).toContain("destinatario_inativo");
    expect(logEnc.texto()).not.toContain(emailEnc);
    expect(logEnc.texto()).not.toContain(nomeEnc);
  });

  it("AV-17 o banco falha na empresa A: rodada() não rejeita, a B recebe, e o log não tem a mensagem", async () => {
    const wA = await mundoDono(a);
    const wB = await mundoDono(a);
    await semearMudanca(a, {
      empresa: wA.empresa,
      conta: wA.conta,
      tipo: "mudar_preco",
      itens: [precoItem(wA.servico)],
    });
    await semearMudanca(a, {
      empresa: wB.empresa,
      conta: wB.conta,
      tipo: "mudar_preco",
      itens: [precoItem(wB.servico)],
    });
    const base = filaPadrao();
    const fila: AvisosEmail = {
      ...base,
      reservarProximo: (empresa, ag) => {
        if (empresa === wA.empresa) {
          return Promise.reject(new Error("MARCA_BANCO_XYZ"));
        }
        return base.reservarProximo(empresa, ag);
      },
    };
    const e = new EnviadorDeTeste();
    const log = logDeTeste();
    const avisos = montar({ enviador: e, fila, log: log.log });
    agora = T0;
    await expect(avisos.rodada()).resolves.toMatchObject({ enviados: 1 });
    expect(e.enviados.map((m) => m.para)).toEqual([await emailDe(wB.conta)]);
    expect(log.texto()).not.toContain("MARCA_BANCO_XYZ");
  });

  it("AV-18 conteúdo: assunto fixo, autor de quem mudou (não o destinatário), dia e hora no fuso da empresa e o link do histórico", async () => {
    const { w, mudanca, contas } = await cenarioUmDono(1);
    const outro = contas[0] as ContaId;
    await a.dono.query("UPDATE plataforma.contas SET nome = 'Carlos Teste' WHERE id = $1", [outro]);
    await comoDono(a.dono, w.empresa, (c) =>
      c.query("UPDATE public.empresas SET fuso_horario = 'America/Manaus' WHERE id = $1", [
        w.empresa,
      ]),
    );
    const emailOutro = await emailDe(outro);
    const e = new EnviadorDeTeste();
    const avisos = montar({ enviador: e });
    agora = T0;
    await avisos.enviarDaEmpresa(w.empresa);
    const m = e.enviados.find((x) => x.para === emailOutro);
    expect(m?.assunto).toBe(ASSUNTO_MUDANCA_DE_DINHEIRO);
    const { rows } = await comoDono(a.dono, w.empresa, (c) =>
      c.query<{ autor_nome: string; criado_em: Date }>(
        "SELECT autor_nome, criado_em FROM public.mudancas_config WHERE id = $1",
        [mudanca],
      ),
    );
    const linha = rows[0];
    expect(linha?.autor_nome).not.toBe("Carlos Teste");
    const quando = formatarDiaHora(linha?.criado_em ?? T0, "America/Manaus");
    expect(m?.texto).toContain("Olá, Carlos Teste.");
    expect(m?.texto).toContain(`${linha?.autor_nome} mudou preço ou desconto`);
    expect(m?.texto).not.toContain("Carlos Teste mudou");
    expect(m?.texto).toContain(`em ${quando}.`);
    expect(m?.texto).toContain("Corte: preço: de R$ 50,00 para R$ 55,00");
    expect(m?.html).toContain("Corte: preço: de R$ 50,00 para R$ 55,00");
    // O dono lê o HTML: quem mudou e quando também estão lá (a frase inteira, como no texto puro).
    expect(m?.html).toContain(`${linha?.autor_nome} mudou preço ou desconto da sua secretária`);
    expect(m?.html).toContain(`em ${quando}.`);
    expect(m?.texto).toContain("https://painel.teste/painel/secretaria/historico");
  });

  it("AV-19 mudança sem dinheiro não cria aviso; desfazer de uma de dinheiro não cria aviso nem e-mail", async () => {
    const w = await mundoDono(a);
    const e = new EnviadorDeTeste();
    const avisos = montar({ enviador: e });
    await semearMudanca(a, {
      empresa: w.empresa,
      conta: w.conta,
      tipo: "mudar_servico",
      itens: [
        {
          alvo: "servico",
          id: w.servico,
          nome: "Corte",
          antes: { duracaoMin: 30 },
          depois: { duracaoMin: 45 },
        },
      ],
    });
    expect(await avisosDe(a, w.empresa)).toHaveLength(0);
    expect(await avisos.enviarDaEmpresa(w.empresa)).toEqual(ZERO);

    const dinheiro = await semearMudanca(a, {
      empresa: w.empresa,
      conta: w.conta,
      tipo: "mudar_preco",
      itens: [precoItem(w.servico, 5000, 5500)],
    });
    agora = T0;
    await avisos.enviarDaEmpresa(w.empresa);
    const antes = (await avisosDe(a, w.empresa)).length;
    const d = await criarMudancasConfig({ comEmpresa: a.comEmpresa }).desfazer(
      w.empresa,
      w.conta,
      dinheiro,
    );
    expect(d.ok).toBe(true);
    expect((await avisosDe(a, w.empresa)).length).toBe(antes);
    expect(await avisos.enviarDaEmpresa(w.empresa)).toEqual(ZERO);
    expect(e.enviados).toHaveLength(1);
  });

  it("AV-20 mudança já desfeita com aviso pendente: o e-mail sai mesmo assim (D33)", async () => {
    const { w, mudanca } = await cenarioUmDono();
    const d = await criarMudancasConfig({ comEmpresa: a.comEmpresa }).desfazer(
      w.empresa,
      w.conta,
      mudanca,
    );
    expect(d.ok).toBe(true);
    expect(await unicoAviso(w.empresa, mudanca)).toMatchObject({ estado: "pendente" });
    const e = new EnviadorDeTeste();
    const avisos = montar({ enviador: e });
    agora = T0;
    expect(await avisos.enviarDaEmpresa(w.empresa)).toEqual({ enviados: 1, falhas: 0 });
    expect(await unicoAviso(w.empresa, mudanca)).toMatchObject({ estado: "enviado" });
  });

  it("AV-21 parar() espera o envio em curso e o aviso seguinte não sai; depois não há mais reserva, e um segundo parar() resolve", async () => {
    const { w, mudanca } = await cenarioUmDono(1);
    const base = filaPadrao();
    let reservas = 0;
    const fila: AvisosEmail = {
      ...base,
      reservarProximo: (empresa, ag) => {
        reservas += 1;
        return base.reservarProximo(empresa, ag);
      },
    };
    const e = new EnviadorDeTeste();
    let liberar: (() => void) | undefined;
    e.resultado = (n) =>
      n === 1
        ? new Promise<void>((resolver) => {
            liberar = resolver;
          })
        : Promise.resolve();
    const avisos = montar({ enviador: e, fila });
    agora = T0;
    const emCurso = avisos.enviarDaEmpresa(w.empresa);
    while (e.chamadas === 0) {
      await esperar(5);
    }
    let parou = false;
    const parada = avisos.parar().then(() => {
      parou = true;
    });
    await esperar(30);
    expect(parou).toBe(false);
    liberar?.();
    await parada;
    expect(await emCurso).toEqual({ enviados: 1, falhas: 0 });
    // Dois avisos na empresa: o primeiro saiu; o segundo ficou pendente, sem tentativa.
    expect(e.chamadas).toBe(1);
    const linhas = await avisosDaMudanca(w.empresa, mudanca);
    expect(linhas.map((l) => l.estado).sort()).toEqual(["enviado", "pendente"]);
    expect(linhas.find((l) => l.estado === "pendente")).toMatchObject({ tentativas: 0 });
    const reservasAntes = reservas;
    expect(await avisos.enviarDaEmpresa(w.empresa)).toEqual(ZERO);
    expect(await avisos.rodada()).toEqual(ZERO);
    expect(reservas).toBe(reservasAntes);
    await expect(avisos.parar()).resolves.toBeUndefined();
  });

  it("AV-22 iniciar() manda sem ninguém chamar rodada; nunca duas rodadas juntas; parar() corta o laço", async () => {
    const { w, mudanca } = await cenarioUmDono();
    const base = filaPadrao();
    let emCurso = 0;
    let maximo = 0;
    let listas = 0;
    const fila: AvisosEmail = {
      ...base,
      empresasParaAvisos: async () => {
        listas += 1;
        emCurso += 1;
        maximo = Math.max(maximo, emCurso);
        try {
          await esperar(30);
          return await base.empresasParaAvisos();
        } finally {
          emCurso -= 1;
        }
      },
    };
    const e = new EnviadorDeTeste();
    e.resultado = () => esperar(20);
    const avisos = montar({ enviador: e, fila, intervaloMs: 20 });
    agora = T0;
    avisos.iniciar();
    avisos.iniciar();
    for (let i = 0; i < 300; i += 1) {
      if ((await unicoAviso(w.empresa, mudanca)).estado === "enviado") {
        break;
      }
      await esperar(10);
    }
    expect(e.enviados).toHaveLength(1);
    expect(await unicoAviso(w.empresa, mudanca)).toMatchObject({ estado: "enviado" });
    await esperar(80);
    await avisos.parar();
    const depois = listas;
    await esperar(80);
    expect(listas).toBe(depois);
    expect(maximo).toBe(1);
  });

  it("AV-22a o laço se repete: a 1ª listagem falha e a 2ª rodada, sem ninguém chamar rodada, manda o e-mail", async () => {
    const { w, mudanca } = await cenarioUmDono();
    const base = filaPadrao();
    let listas = 0;
    const fila: AvisosEmail = {
      ...base,
      empresasParaAvisos: () => {
        listas += 1;
        if (listas === 1) {
          return Promise.reject(new Error("MARCA_LISTA_XYZ"));
        }
        return base.empresasParaAvisos();
      },
    };
    const e = new EnviadorDeTeste();
    const log = logDeTeste();
    const avisos = montar({ enviador: e, fila, intervaloMs: 20, log: log.log });
    agora = T0;
    avisos.iniciar();
    try {
      // Espera o registro chegar ao banco (o envio conta antes do registro): o estado, não só o envio.
      for (let i = 0; i < 300; i += 1) {
        if ((await unicoAviso(w.empresa, mudanca)).estado === "enviado") {
          break;
        }
        await esperar(10);
      }
      expect(e.enviados).toHaveLength(1);
      expect(listas).toBeGreaterThanOrEqual(2);
      expect(await unicoAviso(w.empresa, mudanca)).toMatchObject({ estado: "enviado" });
      expect(log.texto()).not.toContain("MARCA_LISTA_XYZ");
    } finally {
      // Sempre para o laço: um laço que sobra atrapalha os testes seguintes.
      await avisos.parar();
    }
  });

  it("AV-22c iniciar() duas vezes: um laço só (com listagem instantânea e intervalo de 100 ms, no máximo 3 listagens em 260 ms)", async () => {
    const marcas: number[] = [];
    const base = filaPadrao();
    const fila: AvisosEmail = {
      ...base,
      empresasParaAvisos: () => {
        marcas.push(Date.now());
        return Promise.resolve([]);
      },
    };
    const avisos = montar({ enviador: new EnviadorDeTeste(), fila, intervaloMs: 100 });
    avisos.iniciar();
    avisos.iniciar();
    await esperar(260);
    await avisos.parar();
    // Um laço: 0, ~100 e ~200 ms. Dois laços dariam pelo menos 5 listagens nesse tempo.
    expect(marcas.length).toBeGreaterThanOrEqual(2);
    expect(marcas.length).toBeLessThanOrEqual(3);
  });

  it("AV-22d falha ao listar as empresas: rodada() não rejeita, devolve zero e registra erro_interno", async () => {
    const { w, mudanca } = await cenarioUmDono();
    const base = filaPadrao();
    const fila: AvisosEmail = {
      ...base,
      empresasParaAvisos: () => Promise.reject(new Error("MARCA_LISTA_XYZ")),
    };
    const e = new EnviadorDeTeste();
    const log = logDeTeste();
    const avisos = montar({ enviador: e, fila, log: log.log });
    agora = T0;
    await expect(avisos.rodada()).resolves.toEqual(ZERO);
    expect(e.chamadas).toBe(0);
    expect(log.texto()).toContain("erro_interno");
    expect(log.texto()).not.toContain("MARCA_LISTA_XYZ");
    expect(await unicoAviso(w.empresa, mudanca)).toMatchObject({
      estado: "pendente",
      tentativas: 0,
    });
  });

  it("AV-22b duas rodadas ao mesmo tempo: a segunda sai sem listar nem enviar (guarda de rodada única)", async () => {
    const { w, mudanca } = await cenarioUmDono();
    const base = filaPadrao();
    let listas = 0;
    const fila: AvisosEmail = {
      ...base,
      empresasParaAvisos: async () => {
        listas += 1;
        await esperar(30);
        return base.empresasParaAvisos();
      },
    };
    const e = new EnviadorDeTeste();
    e.resultado = () => esperar(20);
    const avisos = montar({ enviador: e, fila });
    agora = T0;
    const [primeira, segunda] = await Promise.all([avisos.rodada(), avisos.rodada()]);
    expect(segunda).toEqual(ZERO);
    expect(primeira).toEqual({ enviados: 1, falhas: 0 });
    expect(listas).toBe(1);
    expect(e.enviados).toHaveLength(1);
    expect(await unicoAviso(w.empresa, mudanca)).toMatchObject({ estado: "enviado" });
  });

  it("AV-24 aviso travado por outra sessão: a reserva pula a linha e volta 'nada' sem esperar (SKIP LOCKED)", async () => {
    const { w, mudanca } = await cenarioUmDono();
    const travada = await abrirTransacaoApp(w.empresa, a.ator);
    try {
      await travada.query("SELECT id FROM public.avisos_email FOR UPDATE");
      const reserva = filaPadrao().reservarProximo(w.empresa, T0);
      const resultado = await Promise.race([reserva, esperar(3000).then(() => "travou" as const)]);
      expect(resultado).toEqual({ tipo: "nada" });
    } finally {
      await travada.query("ROLLBACK");
      await travada.end();
    }
    expect(await unicoAviso(w.empresa, mudanca)).toMatchObject({ estado: "pendente" });
  });

  it("AV-23 51 avisos vencidos: a 1ª chamada envia 50 (teto), a 2ª envia o resto", async () => {
    const { w, mudanca } = await cenarioUmDono(50);
    expect(await avisosDaMudanca(w.empresa, mudanca)).toHaveLength(51);
    const e = new EnviadorDeTeste();
    const avisos = montar({ enviador: e });
    agora = T0;
    expect(await avisos.enviarDaEmpresa(w.empresa)).toEqual({ enviados: 50, falhas: 0 });
    expect(await avisos.enviarDaEmpresa(w.empresa)).toEqual({ enviados: 1, falhas: 0 });
    expect(e.enviados).toHaveLength(51);
  });

  it("AV-25 único dono desativado: o aviso termina falhou (destinatario_inativo) e não fica pendente para sempre (D34)", async () => {
    const { w, mudanca } = await cenarioUmDono();
    await a.dono.query("UPDATE plataforma.contas SET ativo = false WHERE id = $1", [w.conta]);
    const e = new EnviadorDeTeste();
    const avisos = montar({ enviador: e });
    agora = T0;
    expect(await avisos.rodada()).toEqual({ enviados: 0, falhas: 1 });
    expect(e.chamadas).toBe(0);
    expect(await unicoAviso(w.empresa, mudanca)).toMatchObject({
      estado: "falhou",
      erro: "destinatario_inativo",
      tentativas: 0,
    });
    // Nenhuma passada seguinte mexe nele, mesmo com o relógio um mês à frente.
    agora = minutos(60 * 24 * 30);
    expect(await avisos.rodada()).toEqual(ZERO);
    expect(await unicoAviso(w.empresa, mudanca)).toMatchObject({ estado: "falhou", tentativas: 0 });
    agora = T0;
  });

  it("AV-26 um envio que passa do prazo encerra a chamada da empresa: a outra empresa é atendida na mesma rodada", async () => {
    const A = await cenarioUmDono(1);
    const B = await cenarioUmDono();
    const emailsA = [await emailDe(A.w.conta), await emailDe(A.contas[0] as ContaId)];
    const emailB = await emailDe(B.w.conta);
    const tentados: string[] = [];
    const e = new EnviadorDeTeste();
    e.resultado = async (_n, mensagem) => {
      tentados.push(mensagem.para);
      if (emailsA.includes(mensagem.para)) {
        await new Promise<void>(() => {});
      }
    };
    const avisos = montar({ enviador: e, prazoEnvioMs: 30 });
    agora = T0;
    expect(await avisos.rodada()).toEqual({ enviados: 1, falhas: 1 });
    expect(tentados.filter((p) => emailsA.includes(p))).toHaveLength(1);
    expect(e.enviados.map((m) => m.para)).toEqual([emailB]);
    const linhasA = await avisosDaMudanca(A.w.empresa, A.mudanca);
    expect(linhasA.map((l) => `${l.estado}/${l.tentativas}`).sort()).toEqual([
      "pendente/0",
      "pendente/1",
    ]);
    expect(linhasA.find((l) => l.tentativas === 1)).toMatchObject({ erro: "prazo" });
    expect(await unicoAviso(B.w.empresa, B.mudanca)).toMatchObject({ estado: "enviado" });
  });

  it("AV-26 (2) uma falha comum (não prazo) não encerra a chamada da empresa: o dono seguinte sai na mesma chamada", async () => {
    const { w, mudanca } = await cenarioUmDono(1);
    const e = new EnviadorDeTeste();
    e.resultado = async (n) => {
      if (n === 1) {
        throw new Error("falha de teste");
      }
    };
    const avisos = montar({ enviador: e });
    agora = T0;
    expect(await avisos.enviarDaEmpresa(w.empresa)).toEqual({ enviados: 1, falhas: 1 });
    expect(e.chamadas).toBe(2);
    const estados = (await avisosDaMudanca(w.empresa, mudanca))
      .map((l) => `${l.estado}/${l.tentativas}`)
      .sort();
    expect(estados).toEqual(["enviado/1", "pendente/1"]);
  });

  it("AV-27 (2) o registro da falha falha na 1ª gravação: a 2ª grava; a linha fica pendente com a espera de 5 min", async () => {
    const { w, mudanca } = await cenarioUmDono();
    const base = filaPadrao();
    let gravacoes = 0;
    const fila: AvisosEmail = {
      ...base,
      registrarFalha: (empresa, aviso, tentativa, codigo, ag) => {
        gravacoes += 1;
        if (gravacoes === 1) {
          return Promise.reject(new Error("MARCA_REG_XYZ"));
        }
        return base.registrarFalha(empresa, aviso, tentativa, codigo, ag);
      },
    };
    const e = new EnviadorDeTeste();
    e.resultado = async () => {
      throw new Error("falha de teste");
    };
    const log = logDeTeste();
    const avisos = montar({ enviador: e, fila, log: log.log });
    agora = T0;
    expect(await avisos.enviarDaEmpresa(w.empresa)).toEqual({ enviados: 0, falhas: 1 });
    expect(gravacoes).toBe(2);
    const linha = await unicoAviso(w.empresa, mudanca);
    expect(linha).toMatchObject({ estado: "pendente", tentativas: 1, erro: "falha_envio" });
    expect(linha.proxima_em).toEqual(minutos(5));
    expect(log.texto()).toContain("registro_falhou");
    expect(log.texto()).not.toContain("MARCA_REG_XYZ");
  });

  it("AV-27 o registro do envio falha na 1ª gravação: a 2ª grava; se as duas falham, a chamada não rejeita e o log não tem o erro", async () => {
    const { w, mudanca } = await cenarioUmDono();
    const base = filaPadrao();
    let gravacoes = 0;
    const fila: AvisosEmail = {
      ...base,
      registrarEnviado: (empresa, aviso, tentativa, ag) => {
        gravacoes += 1;
        if (gravacoes === 1) {
          return Promise.reject(new Error("MARCA_REG_XYZ"));
        }
        return base.registrarEnviado(empresa, aviso, tentativa, ag);
      },
    };
    const e = new EnviadorDeTeste();
    const log = logDeTeste();
    const avisos = montar({ enviador: e, fila, log: log.log });
    agora = T0;
    expect(await avisos.enviarDaEmpresa(w.empresa)).toEqual({ enviados: 1, falhas: 0 });
    expect(await unicoAviso(w.empresa, mudanca)).toMatchObject({
      estado: "enviado",
      tentativas: 1,
    });
    expect(await avisos.enviarDaEmpresa(w.empresa)).toEqual(ZERO);
    expect(e.enviados).toHaveLength(1);
    expect(log.texto()).toContain("registro_falhou");
    expect(log.texto()).not.toContain("MARCA_REG_XYZ");

    // As duas gravações falham: a chamada não rejeita, o log leva os campos do aviso e não o erro.
    const outro = await cenarioUmDono();
    const aviso = await unicoAviso(outro.w.empresa, outro.mudanca);
    const falha: AvisosEmail = {
      ...base,
      registrarEnviado: () => Promise.reject(new Error("MARCA_REG_XYZ")),
    };
    const log2 = logDeTeste();
    const avisos2 = montar({ enviador: new EnviadorDeTeste(), fila: falha, log: log2.log });
    agora = T0;
    await expect(avisos2.enviarDaEmpresa(outro.w.empresa)).resolves.toEqual(ZERO);
    expect(log2.texto()).toContain("registro_falhou");
    expect(log2.texto()).toContain("erro_interno");
    expect(log2.texto()).toContain(aviso.id);
    expect(log2.texto()).not.toContain("MARCA_REG_XYZ");
    expect(await unicoAviso(outro.w.empresa, outro.mudanca)).toMatchObject({
      estado: "pendente",
      tentativas: 1,
    });
  });

  it("AV-28 registro descartado (outra tentativa já gravou) não conta como enviado nem como falha", async () => {
    const { w } = await cenarioUmDono();
    const base = filaPadrao();
    const fila: AvisosEmail = { ...base, registrarEnviado: () => Promise.resolve(false) };
    const e = new EnviadorDeTeste();
    const log = logDeTeste();
    const avisos = montar({ enviador: e, fila, log: log.log });
    agora = T0;
    expect(await avisos.enviarDaEmpresa(w.empresa)).toEqual(ZERO);
    expect(e.enviados).toHaveLength(1);
    expect(log.texto()).toContain("registro_descartado");
  });

  it("AV-29 a reserva sai pela ordem de proxima_em: o vencido há mais tempo vai primeiro, mesmo no fim da tabela", async () => {
    const { w, mudanca, contas } = await cenarioUmDono(1);
    const idMaisAntigo = (await avisosDaMudanca(w.empresa, mudanca)).find(
      (l) => l.conta_id === contas[0],
    )?.id;
    // A linha vai para o fim da tabela (UPDATE) e com proxima_em de um dia atrás.
    await comoDonoAtor(a.dono, w.empresa, w.conta, (c) =>
      c.query(
        "UPDATE public.avisos_email SET proxima_em = now() - interval '1 day' WHERE id = $1",
        [idMaisAntigo],
      ),
    );
    // Sem índice nesta transação (o índice parcial já entrega em proxima_em, e aí o ORDER BY não faz
    // diferença), o plano vira varredura da tabela, na ordem do disco: só o ORDER BY põe o vencido primeiro.
    const semIndice: ComEmpresa = (empresa, fn, opcoes) =>
      a.comEmpresa(
        empresa,
        async (tx) => {
          await tx.query("SET LOCAL enable_indexscan = off");
          await tx.query("SET LOCAL enable_bitmapscan = off");
          return fn(tx);
        },
        opcoes,
      );
    const r = await criarAvisosEmail({ comEmpresa: semIndice, executor: a.pool }).reservarProximo(
      w.empresa,
      T0,
    );
    expect(r).toMatchObject({ tipo: "enviar", avisoId: idMaisAntigo });
  });

  it("AV-30 um aviso encerrado não interrompe os seguintes da mesma empresa", async () => {
    const { w, mudanca, contas } = await cenarioUmDono(2);
    const desativado = contas[0] as ContaId;
    await a.dono.query("UPDATE plataforma.contas SET ativo = false WHERE id = $1", [desativado]);
    const idDesativado = (await avisosDaMudanca(w.empresa, mudanca)).find(
      (l) => l.conta_id === desativado,
    )?.id;
    // O aviso do desativado é o primeiro da fila: encerrado, e os dois seguintes saem.
    await comoDonoAtor(a.dono, w.empresa, w.conta, (c) =>
      c.query(
        "UPDATE public.avisos_email SET proxima_em = now() - interval '1 day' WHERE id = $1",
        [idDesativado],
      ),
    );
    const e = new EnviadorDeTeste();
    const avisos = montar({ enviador: e });
    agora = T0;
    expect(await avisos.enviarDaEmpresa(w.empresa)).toEqual({ enviados: 2, falhas: 1 });
    expect(e.enviados.map((m) => m.para).sort()).toEqual(
      [await emailDe(w.conta), await emailDe(contas[1] as ContaId)].sort(),
    );
    expect(
      (await avisosDaMudanca(w.empresa, mudanca)).find((l) => l.id === idDesativado),
    ).toMatchObject({
      estado: "falhou",
      erro: "destinatario_inativo",
    });
  });
});
