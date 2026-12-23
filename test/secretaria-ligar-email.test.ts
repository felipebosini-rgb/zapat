import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { criarEnvioDeAvisos, type LogDeAvisos } from "../src/avisos/envio.ts";
import { criarAvisosEmail } from "../src/db/avisos-email.ts";
import { criarEntrevistaConfig } from "../src/db/entrevista.ts";
import { criarSecretariaConfig } from "../src/db/secretaria-config.ts";
import type { ContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import type { ConteudoLigada } from "../src/dominio/ligar-secretaria.ts";
import { AUTOR_SEM_DONO, type ItemMudanca } from "../src/dominio/mudancas.ts";
import type { EnviadorEmail, MensagemEmail } from "../src/email/enviador.ts";
import {
  ASSUNTO_MUDANCA_DE_DINHEIRO,
  ASSUNTO_SECRETARIA_LIGADA,
  modeloSecretariaLigada,
} from "../src/email/modelos.ts";
import {
  type Ambiente,
  abrirAmbiente,
  abrirTransacaoApp,
  comoDonoAtor,
  esperarBloqueioPor,
  fecharAmbiente,
  limparTudo,
  pidDe,
  semearServico,
} from "./ajudantes/agenda.ts";
import {
  avisosLigadaDe,
  comEmpresaComGancho,
  ligacaoDe,
  ligarSecretaria,
  travaQueSeSegura,
} from "./ajudantes/ligar.ts";
import { type MundoDono, mundoDono, semearConta } from "./ajudantes/modo-dono.ts";
import { avisosDe, precoItem, semearMudanca } from "./ajudantes/mudancas.ts";
import { contar } from "./ajudantes/secretaria.ts";

/**
 * E-mail da primeira ligação (R20, fatia 2.1c-2 PR A). Parte pura (texto e HTML do modelo) e parte
 * no banco (quem recebe, quando o preço é fotografado, falha de conteúdo, fila mista).
 */

const URL_BASE = "https://painel.teste";

let a: Ambiente;
beforeAll(async () => {
  a = await abrirAmbiente(8);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

// ---------------------------------------------------------------------------------------------
// Modelo puro
// ---------------------------------------------------------------------------------------------

const CONTEUDO: ConteudoLigada = {
  autorNome: "Ana Dona",
  servicos: [{ nome: "Corte", tipoPreco: "fixo", precoCentavos: 5000, descontoMaximoPct: null }],
  totalServicos: 1,
  descontoMaximoPct: 0,
};

const dadosDoModelo = (conteudo: Partial<ConteudoLigada> = {}) => ({
  para: "dona@teste.local",
  nome: "Ju",
  quando: "05/01/2027 às 09:30",
  conteudo: { ...CONTEUDO, ...conteudo },
  painelUrlBase: URL_BASE,
});

const ocorrencias = (texto: string, trecho: string): number => texto.split(trecho).length - 1;

describe("modelo puro do e-mail de ligada", () => {
  it("assunto, destinatário e link para o painel", () => {
    const m = modeloSecretariaLigada(dadosDoModelo());
    expect(m.assunto).toBe(ASSUNTO_SECRETARIA_LIGADA);
    expect(m.para).toBe("dona@teste.local");
    expect(m.texto).toContain(`${URL_BASE}/painel/secretaria`);
    expect(m.texto).toContain("Ana Dona ligou a sua secretária em 05/01/2027 às 09:30.");
  });

  it("nome de serviço e de autor com <b> saem escapados no HTML", () => {
    const m = modeloSecretariaLigada(
      dadosDoModelo({
        autorNome: "<b>Ana</b>",
        servicos: [
          { nome: "<b>Corte</b>", tipoPreco: "fixo", precoCentavos: 5000, descontoMaximoPct: null },
        ],
      }),
    );
    expect(m.html).not.toContain("<b>");
    expect(m.html).toContain("&lt;b&gt;Corte&lt;/b&gt;");
    expect(m.html).toContain("&lt;b&gt;Ana&lt;/b&gt;");
  });

  it("101 serviços: 100 linhas e a frase de quantos foram mostrados", () => {
    const servicos = Array.from({ length: 100 }, (_, i) => ({
      nome: `Serviço ${i}`,
      tipoPreco: "fixo" as const,
      precoCentavos: 5000,
      descontoMaximoPct: null,
    }));
    const m = modeloSecretariaLigada(dadosDoModelo({ servicos, totalServicos: 101 }));
    expect(ocorrencias(m.html ?? "", "<li>")).toBe(100);
    expect(m.texto).toContain("Mostramos 100 de 101 serviços. A lista completa está no painel.");
  });

  it("100 serviços: 100 linhas e sem a frase", () => {
    const servicos = Array.from({ length: 100 }, (_, i) => ({
      nome: `Serviço ${i}`,
      tipoPreco: "fixo" as const,
      precoCentavos: 5000,
      descontoMaximoPct: null,
    }));
    const m = modeloSecretariaLigada(dadosDoModelo({ servicos, totalServicos: 100 }));
    expect(ocorrencias(m.html ?? "", "<li>")).toBe(100);
    expect(m.texto).not.toContain("Mostramos");
  });

  it("sob orçamento com preço guardado: diz 'sob orçamento' e não mostra o preço", () => {
    const m = modeloSecretariaLigada(
      dadosDoModelo({
        servicos: [
          {
            nome: "Pacote",
            tipoPreco: "sob_orcamento",
            precoCentavos: 123456,
            descontoMaximoPct: null,
          },
        ],
      }),
    );
    expect(m.texto).toContain("sob orçamento");
    expect(m.texto).not.toContain("1.234,56");
    expect(m.texto).not.toContain("R$ 0,00");
  });

  it("desconto geral 0 e nenhum serviço com desconto próprio: a secretária não dá desconto", () => {
    const m = modeloSecretariaLigada(dadosDoModelo({ descontoMaximoPct: 0 }));
    expect(m.texto).toContain("Desconto: a secretária não dá desconto sozinha.");
  });

  it("desconto geral 10 e nenhum desconto próprio: mostra os 10%", () => {
    const m = modeloSecretariaLigada(dadosDoModelo({ descontoMaximoPct: 10 }));
    expect(m.texto).toContain("Desconto máximo: 10%.");
  });

  it("serviço com desconto próprio: a linha de desconto fala dos outros serviços", () => {
    const m = modeloSecretariaLigada(
      dadosDoModelo({
        servicos: [
          { nome: "Corte", tipoPreco: "fixo", precoCentavos: 5000, descontoMaximoPct: 20 },
        ],
        descontoMaximoPct: 0,
      }),
    );
    expect(m.texto).toContain("Nos outros serviços, a secretária não dá desconto sozinha.");
    expect(m.texto).toContain("desconto de até 20%");
  });
});

describe("modelo puro: valor que o dono decide e pago na reserva (revisão 1, R19)", () => {
  it("com limite, a linha leva o valor formatado; sem limite, 'sem limite'; aviso antigo, sem linha", () => {
    const com = modeloSecretariaLigada(dadosDoModelo({ limiteDonoCentavos: 99_900 }));
    expect(com.texto).toContain("Valor acima do qual o dono decide: R$ 999,00.");
    expect(com.html).toContain("Valor acima do qual o dono decide: R$ 999,00.");
    const sem = modeloSecretariaLigada(dadosDoModelo({ limiteDonoCentavos: null }));
    expect(sem.texto).toContain("Valor acima do qual o dono decide: sem limite.");
    expect(sem.html).toContain("Valor acima do qual o dono decide: sem limite.");
    const antigo = modeloSecretariaLigada(dadosDoModelo());
    expect(antigo.texto).not.toContain("Valor acima do qual o dono decide");
    expect(antigo.html).not.toContain("Valor acima do qual o dono decide");
  });

  it("valor que exige o dono de R$ 0,00 (zero é valor válido): a linha diz R$ 0,00, logo depois da de desconto", () => {
    const m = modeloSecretariaLigada(dadosDoModelo({ limiteDonoCentavos: 0 }));
    expect(m.texto).toContain(
      "Desconto: a secretária não dá desconto sozinha.\nValor acima do qual o dono decide: R$ 0,00.",
    );
    expect(m.html).toContain(
      "<p>Desconto: a secretária não dá desconto sozinha.</p>\n<p>Valor acima do qual o dono decide: R$ 0,00.</p>",
    );
  });

  it("o serviço que cobra na reserva ganha ', pago na reserva' no texto e no HTML", () => {
    const m = modeloSecretariaLigada(
      dadosDoModelo({
        servicos: [
          {
            nome: "Corte",
            tipoPreco: "fixo",
            precoCentavos: 5000,
            descontoMaximoPct: null,
            cobrarOnline: true,
          },
        ],
      }),
    );
    expect(m.texto).toContain("Corte: R$ 50,00, pago na reserva");
    expect(m.html).toContain("Corte: R$ 50,00, pago na reserva");
  });
});

// ---------------------------------------------------------------------------------------------
// Banco e envio
// ---------------------------------------------------------------------------------------------

class EnviadorDeTeste implements EnviadorEmail {
  readonly enviados: MensagemEmail[] = [];
  async enviar(mensagem: MensagemEmail): Promise<void> {
    this.enviados.push(mensagem);
  }
}

const logSilencioso = (): LogDeAvisos => {
  const guardar = () => () => {};
  return { info: guardar(), warn: guardar(), error: guardar() };
};

function montarEnvio(enviador: EnviadorEmail) {
  return criarEnvioDeAvisos({
    fila: criarAvisosEmail({ comEmpresa: a.comEmpresa, executor: a.pool }),
    enviador,
    urlBase: URL_BASE,
    relogio: () => new Date(Date.now() + 3_600_000),
    log: logSilencioso(),
    intervaloMs: 0,
  });
}

/** Garante o nome da atendente (o mínimo pede), sem ligar a secretária. */
async function darNome(empresa: EmpresaId): Promise<void> {
  const config = criarSecretariaConfig({ comEmpresa: a.comEmpresa });
  await config.salvarConfigSecretaria(empresa, a.ator, {
    nomeAtendente: "Ana",
    tom: "informal",
    informarPrecos: true,
    informacoesNegocio: null,
  });
}

/** Liga como uma conta determinada (sem passar pelo `ligarSecretaria`, que usa o ator de teste). */
async function ligarComo(empresa: EmpresaId, ator: ContaId): Promise<void> {
  await darNome(empresa);
  const r = await ligacaoDe(a).ligar(empresa, ator);
  if (!r.ok) {
    throw new Error("a empresa de teste não tem o mínimo para ligar");
  }
}

async function precoDoServico(empresa: EmpresaId, servico: string, centavos: number) {
  await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
    c.query("UPDATE public.servicos SET preco_centavos = $2 WHERE id = $1", [servico, centavos]),
  );
}

async function conteudoDoAviso(empresa: EmpresaId): Promise<ConteudoLigada> {
  const avisos = await avisosLigadaDe(a, empresa);
  return avisos[0]?.conteudo as ConteudoLigada;
}

describe("e-mail no banco e no envio", () => {
  it("primeira ligação com dois donos: dois avisos; desligar e religar não grava mais", async () => {
    const w: MundoDono = await mundoDono(a);
    await semearConta(a, w.empresa);
    await ligarSecretaria(a, w.empresa);
    expect(await avisosLigadaDe(a, w.empresa)).toHaveLength(2);
    const ligacao = ligacaoDe(a);
    await ligacao.desligar(w.empresa, a.ator);
    const r = await ligacao.ligar(w.empresa, a.ator);
    expect(r).toMatchObject({ ok: true, primeira: false });
    expect(await avisosLigadaDe(a, w.empresa)).toHaveLength(2);
  });

  it("dono desativado não recebe aviso", async () => {
    const w = await mundoDono(a);
    await semearConta(a, w.empresa, { ativo: false });
    await ligarSecretaria(a, w.empresa);
    const avisos = await avisosLigadaDe(a, w.empresa);
    expect(avisos).toHaveLength(1);
    expect(avisos[0]?.conta_id).toBe(w.conta);
  });

  it("preço mudado depois de ligar: o e-mail na fila traz o preço de quando ligou", async () => {
    const w = await mundoDono(a);
    await ligarSecretaria(a, w.empresa);
    await precoDoServico(w.empresa, w.servico, 5500);
    const e = new EnviadorDeTeste();
    expect(await montarEnvio(e).enviarDaEmpresa(w.empresa)).toEqual({ enviados: 1, falhas: 0 });
    const m = e.enviados[0];
    expect(m?.assunto).toBe(ASSUNTO_SECRETARIA_LIGADA);
    expect(m?.texto).toContain("R$ 50,00");
    expect(m?.texto).not.toContain("R$ 55,00");
  });

  it("mudança de preço primeiro (de verdade, segurando a trava), ligar depois: a ligação espera e o aviso traz o preço novo", async () => {
    const w = await mundoDono(a);
    await darNome(w.empresa);
    const trava = travaQueSeSegura(a);
    const mudanca = semearMudanca(
      { ...a, comEmpresa: trava.comEmpresa },
      {
        empresa: w.empresa,
        conta: w.conta,
        tipo: "mudar_preco",
        itens: [precoItem(w.servico, 5000, 5500)],
      },
    );
    let ligando: Promise<{ readonly ok: boolean }> = Promise.resolve({ ok: false });
    try {
      const pidDaMudanca = await trava.pid;
      ligando = ligacaoDe(a).ligar(w.empresa, a.ator);
      await esperarBloqueioPor(a.dono, pidDaMudanca);
    } finally {
      trava.soltar();
    }
    await mudanca;
    expect((await ligando).ok).toBe(true);
    const conteudo = await conteudoDoAviso(w.empresa);
    expect(conteudo.servicos[0]?.precoCentavos).toBe(5500);
  });

  it("ligar primeiro (segurando a trava), mudança de preço depois: a mudança espera e o aviso de ligada traz o preço antigo", async () => {
    const w = await mundoDono(a);
    await darNome(w.empresa);
    const trava = travaQueSeSegura(a);
    const ligando = ligacaoDe({ ...a, comEmpresa: trava.comEmpresa }).ligar(w.empresa, a.ator);
    let mudanca: Promise<string> = Promise.resolve("");
    try {
      const pidDaLigacao = await trava.pid;
      mudanca = semearMudanca(a, {
        empresa: w.empresa,
        conta: w.conta,
        tipo: "mudar_preco",
        itens: [precoItem(w.servico, 5000, 5500)],
      });
      await esperarBloqueioPor(a.dono, pidDaLigacao);
    } finally {
      trava.soltar();
    }
    expect((await ligando).ok).toBe(true);
    await mudanca;
    const conteudo = await conteudoDoAviso(w.empresa);
    expect(conteudo.servicos[0]?.precoCentavos).toBe(5000);
    const mudancas = (await avisosDe(a, w.empresa)).filter((x) => x.mudanca_id !== null);
    expect(mudancas.length).toBeGreaterThan(0);
  });

  it("desligar espera a trava da empresa: uma transação que a segura bloqueia a desligação", async () => {
    const w = await mundoDono(a);
    await darNome(w.empresa);
    await ligarSecretaria(a, w.empresa);
    const segura = await abrirTransacaoApp(w.empresa, a.ator);
    try {
      await segura.query("SELECT pg_advisory_xact_lock(7306, hashtext($1::text))", [
        `mudancas:${w.empresa}`,
      ]);
      const pid = await pidDe(segura);
      const desligando = ligacaoDe(a).desligar(w.empresa, a.ator);
      await esperarBloqueioPor(a.dono, pid);
      await segura.query("COMMIT");
      expect(await desligando).toEqual({ ok: true, mudou: true });
    } finally {
      await segura.query("ROLLBACK").catch(() => undefined);
      await segura.end();
    }
    expect((await ligacaoDe(a).lerSituacao(w.empresa)).ligada).toBe(false);
  });

  it("desativação encaixada entre a leitura da lista e a do total: o conteúdo continua legível e o total é o de quando foi lido", async () => {
    const w = await mundoDono(a);
    await darNome(w.empresa);
    await semearServico(a, w.empresa, { nome: "Escova" });
    const ligandoComGancho = ligacaoDe({
      ...a,
      comEmpresa: comEmpresaComGancho(
        a,
        (t) => t.includes("FROM public.servicos s"),
        async () => {
          await comoDonoAtor(a.dono, w.empresa, a.ator, (c) =>
            c.query("UPDATE public.servicos SET ativo = false WHERE id = $1", [w.servico]),
          );
        },
      ),
    });
    expect((await ligandoComGancho.ligar(w.empresa, a.ator)).ok).toBe(true);
    const conteudo = await conteudoDoAviso(w.empresa);
    expect(conteudo.totalServicos).toBe(2);
    expect(conteudo.servicos).toHaveLength(2);
  });

  it("com 101 serviços e uma desativação encaixada na leitura: 100 na lista e total 101", async () => {
    const w = await mundoDono(a);
    await darNome(w.empresa);
    for (let i = 0; i < 100; i += 1) {
      await semearServico(a, w.empresa, { nome: `Serviço ${String(i).padStart(3, "0")}` });
    }
    const ligandoComGancho = ligacaoDe({
      ...a,
      comEmpresa: comEmpresaComGancho(
        a,
        (t) => t.includes("FROM public.servicos s"),
        async () => {
          await comoDonoAtor(a.dono, w.empresa, a.ator, (c) =>
            c.query("UPDATE public.servicos SET ativo = false WHERE id = $1", [w.servico]),
          );
        },
      ),
    });
    expect((await ligandoComGancho.ligar(w.empresa, a.ator)).ok).toBe(true);
    const conteudo = await conteudoDoAviso(w.empresa);
    expect(conteudo.servicos).toHaveLength(100);
    expect(conteudo.totalServicos).toBe(101);
  });

  it("o log do aviso de ligação diz 'aviso de ligação' e não leva id de mudança, no envio e na falha", async () => {
    const w = await mundoDono(a);
    await ligarSecretaria(a, w.empresa);
    const linhas: string[] = [];
    const guardar = (nivel: string) => (campos: unknown, msg: string) => {
      linhas.push(JSON.stringify({ nivel, campos, msg }));
    };
    const log: LogDeAvisos = {
      info: guardar("info"),
      warn: guardar("warn"),
      error: guardar("error"),
    };
    class EnviadorQueFalha implements EnviadorEmail {
      async enviar(): Promise<void> {
        throw new Error("smtp indisponível");
      }
    }
    const fila = criarAvisosEmail({ comEmpresa: a.comEmpresa, executor: a.pool });
    const relogio = () => new Date(Date.now() + 3_600_000);
    const envio = (enviador: EnviadorEmail) =>
      criarEnvioDeAvisos({ fila, enviador, urlBase: URL_BASE, relogio, log, intervaloMs: 0 });
    await envio(new EnviadorDeTeste()).enviarDaEmpresa(w.empresa);
    expect(linhas.join("\n")).toContain("aviso de ligação enviado");
    expect(linhas.join("\n")).not.toContain("aviso de mudança");
    expect(linhas.join("\n")).not.toContain("mudancaId");
    await comoDonoAtor(a.dono, w.empresa, a.ator, (c) =>
      c.query(
        "UPDATE public.avisos_email SET estado = 'pendente', tentativas = 0, proxima_em = now(), enviado_em = NULL, erro = NULL WHERE tipo = 'ligada'",
      ),
    );
    linhas.length = 0;
    await envio(new EnviadorQueFalha()).enviarDaEmpresa(w.empresa);
    expect(linhas.join("\n")).toContain("falha ao enviar aviso de ligação");
    expect(linhas.join("\n")).not.toContain("mudancaId");
  });

  it("o texto do e-mail diz 'Estes são os preços cadastrados' (sem 'que ela usa')", () => {
    const { texto } = modeloSecretariaLigada(dadosDoModelo());
    expect(texto).toContain("Estes são os preços cadastrados:");
    expect(texto).not.toContain("preços que ela usa");
  });

  it("o texto e o HTML dizem que ela responde no WhatsApp quando estiver conectado, e não que já pode responder", () => {
    const m = modeloSecretariaLigada(dadosDoModelo());
    const frase =
      "Ela responde os clientes no WhatsApp da empresa assim que ele estiver conectado.";
    for (const corpo of [m.texto, m.html ?? ""]) {
      expect(corpo).toContain(frase);
      expect(corpo).toContain("Estes são os preços cadastrados");
      expect(corpo).not.toContain("já pode responder");
    }
  });

  it("o estado do e-mail da ligação não lê os avisos de mudança de preço", async () => {
    const w = await mundoDono(a);
    await darNome(w.empresa);
    await semearMudanca(a, {
      empresa: w.empresa,
      conta: w.conta,
      tipo: "mudar_preco",
      itens: [precoItem(w.servico, 5000, 5500)],
    });
    await comoDonoAtor(a.dono, w.empresa, a.ator, (c) =>
      c.query(
        "UPDATE public.avisos_email SET estado = 'falhou', erro = 'smtp' WHERE tipo = 'mudanca'",
      ),
    );
    const avisos = criarAvisosEmail({ comEmpresa: a.comEmpresa, executor: a.pool });
    expect(await avisos.estadoDoAvisoLigada(w.empresa)).toEqual([]);
    await ligarSecretaria(a, w.empresa);
    expect(await avisos.estadoDoAvisoLigada(w.empresa)).toEqual(["pendente"]);
  });

  it("conteúdo ilegível: falha com mudanca_invalida e nada é enviado", async () => {
    const w = await mundoDono(a);
    await ligarSecretaria(a, w.empresa);
    await comoDonoAtor(a.dono, w.empresa, a.ator, (c) =>
      c.query(
        "UPDATE public.avisos_email SET conteudo = '{\"sem\": \"forma\"}'::jsonb WHERE tipo = 'ligada'",
      ),
    );
    const e = new EnviadorDeTeste();
    expect(await montarEnvio(e).enviarDaEmpresa(w.empresa)).toEqual({ enviados: 0, falhas: 1 });
    expect(e.enviados).toEqual([]);
    const [aviso] = await avisosLigadaDe(a, w.empresa);
    expect(aviso?.estado).toBe("falhou");
    expect(aviso?.erro).toBe("mudanca_invalida");
  });

  it("quem ligou não é dono: o e-mail diz 'Axiordos ligou'", async () => {
    const w = await mundoDono(a);
    await ligarSecretaria(a, w.empresa);
    const e = new EnviadorDeTeste();
    await montarEnvio(e).enviarDaEmpresa(w.empresa);
    expect(e.enviados[0]?.texto).toContain(`${AUTOR_SEM_DONO} ligou a sua secretária`);
  });

  it("quem ligou é dono da empresa: o e-mail diz o nome dele", async () => {
    const w = await mundoDono(a);
    await ligarComo(w.empresa, w.conta);
    const conteudo = await conteudoDoAviso(w.empresa);
    expect(conteudo.autorNome).not.toBe(AUTOR_SEM_DONO);
    const e = new EnviadorDeTeste();
    await montarEnvio(e).enviarDaEmpresa(w.empresa);
    expect(e.enviados[0]?.texto).toContain(`${conteudo.autorNome} ligou a sua secretária`);
  });

  it("101 serviços ativos: o aviso guarda 100 e diz o total de 101", async () => {
    const w = await mundoDono(a);
    for (let i = 0; i < 100; i += 1) {
      await semearServico(a, w.empresa, { nome: `Serviço ${String(i).padStart(3, "0")}` });
    }
    await ligarSecretaria(a, w.empresa);
    const conteudo = await conteudoDoAviso(w.empresa);
    expect(conteudo.servicos).toHaveLength(100);
    expect(conteudo.totalServicos).toBe(101);
    // Ordem por nome: o 101º (Serviço 099) fica de fora; o 100º (Serviço 098) entra.
    const nomes = conteudo.servicos.map((x) => x.nome);
    expect(nomes).toContain("Serviço 098");
    expect(nomes).not.toContain("Serviço 099");
    const e = new EnviadorDeTeste();
    await montarEnvio(e).enviarDaEmpresa(w.empresa);
    expect(e.enviados[0]?.texto).toContain("Mostramos 100 de 101 serviços.");
  });

  it("fila com um aviso de mudança e um de ligada: os dois saem, cada um com o seu modelo", async () => {
    const w = await mundoDono(a);
    await ligarSecretaria(a, w.empresa);
    await semearMudanca(a, {
      empresa: w.empresa,
      conta: w.conta,
      tipo: "mudar_preco",
      itens: [precoItem(w.servico, 5000, 5500)],
    });
    const e = new EnviadorDeTeste();
    expect(await montarEnvio(e).enviarDaEmpresa(w.empresa)).toEqual({ enviados: 2, falhas: 0 });
    const assuntos = e.enviados.map((m) => m.assunto).sort();
    expect(assuntos).toEqual([ASSUNTO_MUDANCA_DE_DINHEIRO, ASSUNTO_SECRETARIA_LIGADA].sort());
    expect(
      await contar(a, w.empresa, "avisos_email", "tipo = 'ligada' AND estado = 'enviado'"),
    ).toBe(1);
  });
});

describe("valor que o dono decide e pago na reserva no banco e no envio (revisão 1, R19)", () => {
  const ligadas = (e: EnviadorDeTeste) =>
    e.enviados.filter((m) => m.assunto === ASSUNTO_SECRETARIA_LIGADA);

  it("C1a: entrevista em andamento e mudar_desconto com o valor que exige o dono (de nenhum para R$ 999,00): 0 avisos da mudança, e o e-mail da ligação diz o valor", async () => {
    const w = await mundoDono(a);
    await darNome(w.empresa);
    await criarEntrevistaConfig({ comEmpresa: a.comEmpresa }).iniciar(
      w.empresa,
      w.conta,
      "barbearia",
    );
    await semearMudanca(a, {
      empresa: w.empresa,
      conta: w.conta,
      tipo: "mudar_desconto",
      itens: [
        {
          alvo: "regras",
          antes: { limiteDonoCentavos: null },
          depois: { limiteDonoCentavos: 99_900 },
        } as ItemMudanca,
      ],
    });
    expect((await avisosDe(a, w.empresa)).filter((x) => x.mudanca_id !== null)).toHaveLength(0);

    await ligarSecretaria(a, w.empresa);
    const e = new EnviadorDeTeste();
    await montarEnvio(e).enviarDaEmpresa(w.empresa);
    expect(ligadas(e)).toHaveLength(1);
    expect(ligadas(e)[0]?.texto).toContain("Valor acima do qual o dono decide: R$ 999,00.");
    expect(ligadas(e)[0]?.html).toContain("Valor acima do qual o dono decide: R$ 999,00.");
  });

  it("C1b: empresa sem linha de regras: o aviso grava limiteDonoCentavos null, e o e-mail diz 'sem limite'", async () => {
    const w = await mundoDono(a);
    await darNome(w.empresa);
    await comoDonoAtor(a.dono, w.empresa, a.ator, (c) =>
      c.query("DELETE FROM public.regras_orcamento WHERE empresa_id = $1", [w.empresa]),
    );
    const semRegras = await comoDonoAtor(a.dono, w.empresa, a.ator, async (c) => {
      const { rows } = await c.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM public.regras_orcamento WHERE empresa_id = $1",
        [w.empresa],
      );
      return Number(rows[0]?.n);
    });
    expect(semRegras).toBe(0);

    await ligarSecretaria(a, w.empresa);
    expect((await conteudoDoAviso(w.empresa)).limiteDonoCentavos).toBeNull();
    const e = new EnviadorDeTeste();
    await montarEnvio(e).enviarDaEmpresa(w.empresa);
    expect(ligadas(e)[0]?.texto).toContain("Valor acima do qual o dono decide: sem limite.");
    expect(ligadas(e)[0]?.html).toContain("Valor acima do qual o dono decide: sem limite.");
  });

  it("C1c: aviso gravado antes desta versão (sem a chave) lê, e o e-mail não tem a linha", async () => {
    const w = await mundoDono(a);
    await ligarSecretaria(a, w.empresa);
    await comoDonoAtor(a.dono, w.empresa, a.ator, (c) =>
      c.query(
        "UPDATE public.avisos_email SET conteudo = conteudo - 'limiteDonoCentavos' WHERE tipo = 'ligada'",
      ),
    );
    expect(await conteudoDoAviso(w.empresa)).not.toHaveProperty("limiteDonoCentavos");
    const e = new EnviadorDeTeste();
    expect(await montarEnvio(e).enviarDaEmpresa(w.empresa)).toEqual({ enviados: 1, falhas: 0 });
    expect(ligadas(e)[0]?.texto).not.toContain("Valor acima do qual o dono decide");
    expect(ligadas(e)[0]?.html).not.toContain("Valor acima do qual o dono decide");
  });

  it("C1e: o serviço que cobra na reserva leva ', pago na reserva'; o que não cobra não tem a chave cobrarOnline", async () => {
    const w = await mundoDono(a);
    await darNome(w.empresa);
    await semearServico(a, w.empresa, { nome: "Barba" });
    await comoDonoAtor(a.dono, w.empresa, a.ator, (c) =>
      c.query("UPDATE public.servicos SET cobrar_online = true WHERE id = $1", [w.servico]),
    );
    await ligarSecretaria(a, w.empresa);
    const conteudo = await conteudoDoAviso(w.empresa);
    const corte = conteudo.servicos.find((s) => s.nome === "Corte");
    const barba = conteudo.servicos.find((s) => s.nome === "Barba");
    expect(corte).toMatchObject({ precoCentavos: 5000, cobrarOnline: true });
    expect(barba).toBeDefined();
    expect(barba).not.toHaveProperty("cobrarOnline");
    const e = new EnviadorDeTeste();
    await montarEnvio(e).enviarDaEmpresa(w.empresa);
    expect(ligadas(e)[0]?.texto).toContain("Corte: R$ 50,00, pago na reserva");
    expect(ligadas(e)[0]?.texto).toContain("Barba: ");
    expect(ligadas(e)[0]?.texto).not.toContain("Barba: R$ 50,00, pago na reserva");
    expect(ligadas(e)[0]?.html).toContain("Corte: R$ 50,00, pago na reserva");
  });

  it("C1f (revisão 2, achado 2): serviço desativado fica fora da lista do aviso, do e-mail e do total", async () => {
    const w = await mundoDono(a);
    await darNome(w.empresa);
    await semearServico(a, w.empresa, { nome: "Barba", ativo: false });
    await ligarSecretaria(a, w.empresa);
    const conteudo = await conteudoDoAviso(w.empresa);
    expect(conteudo.servicos.map((s) => s.nome)).toEqual(["Corte"]);
    expect(conteudo.totalServicos).toBe(1);
    const e = new EnviadorDeTeste();
    await montarEnvio(e).enviarDaEmpresa(w.empresa);
    expect(ligadas(e)[0]?.texto).not.toContain("Barba");
    expect(ligadas(e)[0]?.html).not.toContain("Barba");
    expect(ligadas(e)[0]?.texto).not.toContain("Mostramos");
  });
});
