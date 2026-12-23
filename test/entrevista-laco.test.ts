import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { lerConfigSecretaria } from "../src/config.ts";
import { criarEntrevistaConfig } from "../src/db/entrevista.ts";
import type { ChamadaDoDono, ModoDonoConversas } from "../src/db/modo-dono-conversas.ts";
import type { ContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import {
  type Bloco,
  blocoDaFala,
  type Entrevista,
  ehAgoraNao,
  type FotoDaConfiguracao,
  linhaDaEntrevista,
  type Passo as PassoDaEntrevista,
  perguntaDoBloco,
  TEXTO_FIM,
  TEXTO_OFERTA,
  TEXTO_PULAR_OBRIGATORIO,
  textoDaAbertura,
  textoDoConvite,
  textoDoTetoDaEntrevista,
} from "../src/dominio/entrevista.ts";
import {
  TEXTO_HA_MAIS_PEDIDOS,
  TEXTO_PEDIDO_SEM_RESUMO,
  TEXTO_SIM_CEDO,
  textoDoTeto,
} from "../src/dominio/modo-dono.ts";
import type { ItemMudanca } from "../src/dominio/mudancas.ts";
import { MODELOS_DE_RAMO, type Ramo } from "../src/dominio/ramos.ts";
import { ehSimDoDono } from "../src/modo-dono/confirmacao-dono.ts";
import {
  DEFINICOES_FERRAMENTAS_DONO,
  DEFINICOES_FERRAMENTAS_PREPARACAO,
} from "../src/modo-dono/ferramentas-dono.ts";
import type { MensagemDono } from "../src/modo-dono/laco-dono.ts";
import type { PedidoModelo } from "../src/secretaria/modelo.ts";
import { USO_ZERO } from "../src/secretaria/modelo.ts";
import {
  type Ambiente,
  abrirAmbiente,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  semearServico,
} from "./ajudantes/agenda.ts";
import { forcarLigadaComoDono } from "./ajudantes/ligar.ts";
import { ferramenta, ferramentas, type Passo, texto } from "./ajudantes/modelo-falso.ts";
import {
  autorizarTelefone,
  cenaDono,
  cenaVazia,
  ctxDono,
  deslocarJanelaDono,
  indiceDe,
  type MundoLacoDono,
  montarLacoDono,
  semearConta,
  telefonePessoal,
} from "./ajudantes/modo-dono.ts";
import { contar, MODELO_HAIKU } from "./ajudantes/secretaria.ts";

/**
 * Configuração guiada, etapa 2 (PR C): o laço que conduz a entrevista (prefixo EL). Banco de verdade
 * e modelo falso. Os textos vêm das funções do domínio e as respostas são conferidas contra eles.
 * As regras puras (2.1, 2.5 e 2.6) estão no fim do arquivo.
 */

const RAMO: Ramo = "barbearia";
const LINK = "https://painel.teste.local/painel/secretaria/comecar";
const ABERTURA = textoDaAbertura("simulador");
const SAO_PAULO = "America/Sao_Paulo";
const Q = (bloco: Bloco): string => perguntaDoBloco(bloco, RAMO);

let a: Ambiente;

beforeAll(async () => {
  a = await abrirAmbiente(14);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const entrevistaDe = () => criarEntrevistaConfig({ comEmpresa: a.comEmpresa });

interface OpcoesMundo {
  /** Empresa sem horário, serviço nem profissional, e sem nome da atendente. */
  readonly vazia?: boolean;
  readonly ramo?: Ramo | null;
  readonly ofertas?: 0 | 1;
  readonly ligada?: boolean;
  readonly esperaDoResumoDaFilaMs?: number;
  readonly env?: Record<string, string>;
}

/**
 * O laço com a configuração guiada iniciada. Sem `vazia`, a empresa é a de `cenaDono` (Corte, Ju e a
 * semana padrão): os assuntos obrigatórios já estão prontos, então a próxima coisa é a oferta de ligar.
 */
async function mundo(roteiro: readonly Passo[], o: OpcoesMundo = {}): Promise<MundoLacoDono> {
  const c = o.vazia === true ? await cenaVazia(a) : await cenaDono(a);
  const ent = entrevistaDe();
  await ent.iniciar(c.empresa, c.conta, o.ramo === undefined ? RAMO : o.ramo);
  if (o.ofertas === 1) {
    await ent.marcarOferta(c.empresa, c.conta, 0);
  }
  if (o.ligada === true) {
    await forcarLigadaComoDono(a, c.empresa);
  }
  return montarLacoDono(a, roteiro, {
    cena: c,
    entrevista: ent,
    linkDeComecar: LINK,
    semNome: o.vazia === true,
    ...(o.env === undefined ? {} : { env: o.env }),
    ...(o.esperaDoResumoDaFilaMs === undefined
      ? {}
      : { esperaDoResumoDaFilaMs: o.esperaDoResumoDaFilaMs }),
  });
}

/** Manda uma mensagem e devolve o que a secretária respondeu, em ordem. */
async function falar(
  w: MundoLacoDono,
  mensagem: string,
  extra: Partial<MensagemDono> = {},
): Promise<string[]> {
  const r = await w.enviar(mensagem, extra);
  if (r.situacao !== "respondida") {
    throw new Error(`mensagem recusada: ${r.situacao}`);
  }
  return [...r.respostas];
}

const lerEntrevista = (w: MundoLacoDono): Promise<Entrevista | null> =>
  entrevistaDe().ler(w.c.empresa);

/** A config da secretária está ligada no banco (a fonte que o laço lê). */
const ligadaNoBanco = async (w: MundoLacoDono): Promise<boolean> =>
  (await contar(a, w.c.empresa, "secretaria_config", "ligada = true")) > 0;

const acoesAbertas = (w: MundoLacoDono): Promise<number> =>
  contar(a, w.c.empresa, "acoes_dono", "estado = 'aberta'");

/** O texto da linha da entrevista na última mensagem `user` do pedido (undefined se não há). */
function linhaDoPedido(pedido: PedidoModelo | undefined): string | undefined {
  const ultimo = pedido?.mensagens.filter((m) => m.papel === "user").at(-1);
  const bloco = (ultimo?.blocos ?? []).find(
    (b) => b.type === "text" && String(b.text).startsWith("[configuração guiada"),
  );
  return bloco === undefined ? undefined : String(bloco.text);
}

// Usos do modelo falso: cada chamada cria a sua ferramenta (a fila consome um por vez).
const preparaAtendente = () => ferramenta("preparar_atendente", { nome: "Ana", tom: "informal" });
const preparaServicos = () =>
  ferramenta("preparar_servicos_iniciais", {
    servicos: [
      { nome: "Corte", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "50" },
      { nome: "Barba", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "35" },
      { nome: "Corte com barba", duracao_min: 60, tipo: "fixo", valor_escrito_pelo_dono: "75" },
      { nome: "Sobrancelha", duracao_min: 10, tipo: "fixo", valor_escrito_pelo_dono: "15" },
    ],
    profissionais: [],
  });
const preparaSemana = () =>
  ferramenta("preparar_semana", {
    grupos: [
      {
        dias: ["segunda", "terca", "quarta", "quinta", "sexta"],
        intervalos: [{ inicio: "09:00", fim: "19:00" }],
      },
      { dias: ["sabado"], intervalos: [{ inicio: "09:00", fim: "14:00" }] },
    ],
  });
const preparaEquipe = () =>
  ferramenta("preparar_equipe", { pessoas: [{ nome: "Ju", faz_tudo: true, servicos: [] }] });

/**
 * Uma cobrança de `micro` microcentavos, da entrevista ou comum, pela API do módulo. Câmbio 100:
 * microcentavos = nano / 10, então `custoNanoUsd = micro * 10` dá o valor exato.
 */
async function gastar(
  w: MundoLacoDono,
  micro: bigint,
  daEntrevista: boolean,
  alerta?: bigint,
): Promise<{ readonly alertaCruzado: boolean }> {
  const vezOuNada = await w.c.m.conversas.pegarVez(ctxDono(await w.conversa()));
  if (vezOuNada === null) {
    throw new Error("a vez do turno já estava com outro");
  }
  const vez = vezOuNada;
  const chamada: ChamadaDoDono = {
    modelo: MODELO_HAIKU,
    esforco: "medium",
    motivo: "padrao",
    motivoSubida: null,
    uso: USO_ZERO,
    custoNanoUsd: micro * 10n,
    cambioCentavosPorDolar: 100,
    stopReason: null,
    erro: null,
    duracaoMs: 1,
    entrevista: daEntrevista,
  };
  const modo: ModoDonoConversas = w.c.m.conversas;
  const totais = await modo.registrarChamada(vez, chamada, alerta);
  await modo.soltarVez(vez);
  return totais;
}

// ---------------------------------------------------------------------------------------------
// Abertura, convite e fim sem o modelo (3.4, passo 2)
// ---------------------------------------------------------------------------------------------

describe("EL abertura, convite e fim sem o modelo", () => {
  it("EL1 empresa vazia com a entrevista em andamento: 'Quero configurar' dá a abertura e a pergunta do nome, sem chamar o modelo", async () => {
    const w = await mundo([], { vazia: true });
    expect(await falar(w, "Quero configurar")).toEqual([ABERTURA, Q("nome")]);
    expect(w.modelo.pedidos).toHaveLength(0);
  });

  it("EL2 no WhatsApp, com o telefone autorizado, a abertura traz a frase do celular da empresa", async () => {
    const w = await mundo([], { vazia: true });
    const telefone = telefonePessoal(2);
    await autorizarTelefone(a, w.c.empresa, w.c.conta, telefone);
    const telefoneIndice = await indiceDe(w.c.empresa, telefone);
    expect(await falar(w, "Quero configurar", { canal: "whatsapp", telefoneIndice })).toEqual([
      textoDaAbertura("whatsapp"),
      Q("nome"),
    ]);
    expect(w.modelo.pedidos).toHaveLength(0);
  });

  it("EL3 sem entrevista iniciada, 'Quero configurar' dá o convite com o link; com a entrevista concluída, dá o fim", async () => {
    const c = await cenaDono(a);
    const semIniciar = await montarLacoDono(a, [], {
      cena: c,
      entrevista: entrevistaDe(),
      linkDeComecar: LINK,
    });
    expect(await falar(semIniciar, "Quero configurar")).toEqual([textoDoConvite(LINK)]);

    const concluida = await mundo([]);
    await entrevistaDe().concluir(concluida.c.empresa, concluida.c.conta);
    expect(await falar(concluida, "Quero configurar")).toEqual([TEXTO_FIM]);
    expect(concluida.modelo.pedidos).toHaveLength(0);
  });

  it("EL3c depois do teto, 'Quero configurar' dá o texto do teto, com o link, sem chamar o modelo", async () => {
    const w = await mundo([]);
    await entrevistaDe().marcarTeto(w.c.empresa, w.c.conta);
    expect(await falar(w, "Quero configurar")).toEqual([textoDoTetoDaEntrevista(LINK)]);
    expect(w.modelo.pedidos).toHaveLength(0);
  });

  it("EL4 sem nome e com a entrevista concluída, a conversa é recusada; com a entrevista em andamento (mesmo depois do teto), é aceita", async () => {
    const concluida = await mundo([], { vazia: true, ramo: null });
    await entrevistaDe().concluir(concluida.c.empresa, concluida.c.conta);
    expect((await concluida.enviar("oi")).situacao).toBe("recusada");

    const depoisDoTeto = await mundo([texto("Olá, sem nome por enquanto.")], { vazia: true });
    await entrevistaDe().marcarTeto(depoisDoTeto.c.empresa, depoisDoTeto.c.conta);
    expect((await depoisDoTeto.enviar("oi")).situacao).toBe("respondida");
  });
});

// ---------------------------------------------------------------------------------------------
// Os "sim" da configuração e a oferta de ligar (3.4, passo 1)
// ---------------------------------------------------------------------------------------------

describe("EL os sim da configuração e a oferta de ligar", () => {
  it("EL5 empresa vazia inteira: cada 'sim' vira resultado e a pergunta certa; depois da equipe, a oferta e o resumo de ligar", async () => {
    const w = await mundo([preparaAtendente, preparaServicos, preparaSemana, preparaEquipe], {
      vazia: true,
    });
    expect(await falar(w, "Quero configurar")).toEqual([ABERTURA, Q("nome")]);

    expect(await falar(w, "Ana, informal")).toHaveLength(1);
    const aposNome = await falar(w, "sim");
    expect(aposNome).toHaveLength(2);
    expect(aposNome[1]).toBe(Q("servicos"));

    expect(await falar(w, "corte 50, barba 35, os dois 75 e sobrancelha 15")).toHaveLength(1);
    expect((await falar(w, "sim"))[1]).toBe(Q("horarios"));

    expect(await falar(w, "seg a sex 9 às 19 e sáb 9 às 14")).toHaveLength(1);
    expect((await falar(w, "sim"))[1]).toBe(Q("equipe"));

    expect(await falar(w, "a Ju faz tudo")).toHaveLength(1);
    const aposEquipe = await falar(w, "sim");
    expect(aposEquipe).toHaveLength(3);
    expect(aposEquipe[1]).toBe(TEXTO_OFERTA);
    expect(aposEquipe[2]).toMatch(/ligar/i);
    expect((await lerEntrevista(w))?.ofertasDeLigar).toBe(1);
    // Quatro pedidos ao modelo (um por ferramenta de preparação); nenhum "sim" chamou o modelo.
    expect(w.modelo.pedidos).toHaveLength(4);
  });

  it("EL6 'sim' na oferta antes da espera não liga (texto de sim cedo); depois da espera liga, e vem a pergunta de contato", async () => {
    const w = await mundo([], { ofertas: 0, esperaDoResumoDaFilaMs: 300 });
    expect(await falar(w, "Quero configurar")).toEqual([
      ABERTURA,
      TEXTO_OFERTA,
      expect.stringMatching(/ligar/i),
    ]);

    expect(await falar(w, "sim")).toEqual([TEXTO_SIM_CEDO]);
    expect(await ligadaNoBanco(w)).toBe(false);

    // A espera conta da criação da ação (relógio do banco): passa dela com uma espera real.
    await new Promise((resolver) => setTimeout(resolver, 400));
    const depois = await falar(w, "sim");
    expect(depois).toHaveLength(2);
    expect(depois[1]).toBe(Q("contato"));
    expect(await ligadaNoBanco(w)).toBe(true);
  });

  it("EL7 'pode ligar' na oferta liga; o resumo de ligar guarda o item da direção certa", async () => {
    const w = await mundo([], { ofertas: 0, esperaDoResumoDaFilaMs: 0 });
    await falar(w, "Quero configurar");
    const acao = await w.c.m.acoes.acaoDaConversa(ctxDono(await w.conversa()));
    expect(acao?.itens?.[0]).toMatchObject({ alvo: "secretaria", depois: { ligada: true } });

    expect((await falar(w, "pode ligar"))[1]).toBe(Q("contato"));
    expect(await ligadaNoBanco(w)).toBe(true);
  });

  it("EL8 'pode ligar' num resumo de desligar não é sim: não desliga", async () => {
    const w = await mundo([ferramenta("preparar_ligacao", { ligar: false }), texto("Certo.")], {
      ofertas: 0,
      esperaDoResumoDaFilaMs: 0,
    });
    await falar(w, "Quero configurar");
    expect(await falar(w, "pode ligar")).toHaveLength(2);
    expect(await ligadaNoBanco(w)).toBe(true);

    expect(await falar(w, "desliga a secretária")).toHaveLength(1);
    const r = await w.enviar("pode ligar");
    expect(r, JSON.stringify(w.logs.slice(-3))).toMatchObject({
      situacao: "respondida",
      respostas: ["Certo."],
    });
    expect(await ligadaNoBanco(w)).toBe(true);
  });

  it.each(["não", "depois"])(
    "EL9 '%s' na oferta descarta o resumo, segue para a pergunta de contato, e não resolve nada",
    async (resposta) => {
      const w = await mundo([], { ofertas: 0 });
      await falar(w, "Quero configurar");
      expect(await falar(w, resposta)).toEqual([Q("contato")]);
      expect(await acoesAbertas(w)).toBe(0);
      expect((await lerEntrevista(w))?.resolvidos).toEqual([]);
      expect(w.modelo.pedidos).toHaveLength(0);
    },
  );

  it("EL10 todos os opcionais feitos e sem ligar: a segunda oferta (sem o texto da primeira); 'não' encerra com o fim", async () => {
    const w = await mundo([], { ofertas: 1 });
    const entrevista = entrevistaDe();
    for (const bloco of ["contato", "politicas", "descontos", "perguntas"] as const) {
      await entrevista.resolver(w.c.empresa, w.c.conta, bloco);
    }
    const segunda = await falar(w, "Quero configurar");
    expect(segunda).toHaveLength(2);
    expect(segunda[1]).not.toBe(TEXTO_OFERTA);
    expect(segunda[1]).toMatch(/ligar/i);

    expect(await falar(w, "não")).toEqual([TEXTO_FIM]);
    expect((await lerEntrevista(w))?.situacao).toBe("concluida");
  });

  it("EL11 dois donos na mesma entrevista: o segundo recebe a pergunta seguinte à do primeiro", async () => {
    const w = await mundo([preparaAtendente], { vazia: true });
    await falar(w, "Quero configurar");
    await falar(w, "Ana, informal");
    expect((await falar(w, "sim"))[1]).toBe(Q("servicos"));

    const outro: ContaId = await semearConta(a, w.c.empresa);
    expect(await falar(w, "Quero configurar", { contaId: outro })).toEqual([
      ABERTURA,
      Q("servicos"),
    ]);
    expect(w.modelo.pedidos).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------
// Marcação da oferta recusada (3.3): o laço relê a entrevista e tenta o passo seguinte
// ---------------------------------------------------------------------------------------------

describe("EL a volta que relê a entrevista", () => {
  it("EL38 se a marcação da oferta é recusada uma vez (outro turno mexeu na contagem), o laço relê e entrega a oferta na volta seguinte", async () => {
    const c = await cenaDono(a);
    const base = entrevistaDe();
    await base.iniciar(c.empresa, c.conta, RAMO);
    let recusas = 1;
    const comRecusa = {
      ...base,
      marcarOferta: async (empresaId: EmpresaId, atorId: ContaId, deQuantas: 0 | 1) => {
        if (recusas > 0) {
          recusas -= 1;
          return false;
        }
        return base.marcarOferta(empresaId, atorId, deQuantas);
      },
    };
    const w = await montarLacoDono(a, [], {
      cena: c,
      entrevista: comRecusa,
      linkDeComecar: LINK,
    });
    expect(await falar(w, "Quero configurar")).toEqual([
      ABERTURA,
      TEXTO_OFERTA,
      expect.stringMatching(/ligar/i),
    ]);
    expect((await lerEntrevista(w))?.ofertasDeLigar).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------
// Pular, a fala sem pergunta e o assunto perguntado (3.4, passos 1 e 3)
// ---------------------------------------------------------------------------------------------

describe("EL pular e o assunto perguntado", () => {
  it("EL12 'pular' em cada opcional resolve e segue; a pergunta seguinte aparece", async () => {
    const w = await mundo([], { ofertas: 1 });
    expect(await falar(w, "Quero configurar")).toEqual([ABERTURA, Q("contato")]);
    expect(await falar(w, "pular")).toEqual([Q("politicas")]);
    expect(await falar(w, "pular")).toEqual([Q("descontos")]);
    expect(await falar(w, "pular")).toEqual([Q("perguntas")]);
    expect((await lerEntrevista(w))?.resolvidos).toEqual(
      expect.arrayContaining(["contato", "politicas", "descontos"]),
    );
  });

  it("EL13 'pular' num assunto obrigatório explica e repete a pergunta, sem chamar o modelo", async () => {
    const w = await mundo([], { vazia: true });
    expect(await falar(w, "Quero configurar")).toEqual([ABERTURA, Q("nome")]);
    expect(await falar(w, "pular")).toEqual([TEXTO_PULAR_OBRIGATORIO, Q("nome")]);
    expect(w.modelo.pedidos).toHaveLength(0);
  });

  it("EL14 'pular' depois de uma fala sem pergunta vai ao modelo, e nada é resolvido", async () => {
    const w = await mundo([preparaAtendente, texto("Entendi, sigo com o nome.")], {
      vazia: true,
    });
    await falar(w, "Quero configurar");
    expect(await falar(w, "Ana, informal")).toHaveLength(1);
    expect(await falar(w, "pular")).toEqual(["Entendi, sigo com o nome."]);
    expect(w.modelo.pedidos).toHaveLength(2);
    expect((await lerEntrevista(w))?.resolvidos).toEqual([]);
  });

  it("EL15 serviço criado no painel entre a pergunta de serviços e o 'pular': não explica, segue para horários", async () => {
    const w = await mundo([preparaAtendente], { vazia: true });
    await falar(w, "Quero configurar");
    await falar(w, "Ana, informal");
    expect((await falar(w, "sim"))[1]).toBe(Q("servicos"));
    await semearServico(a, w.c.empresa, { nome: "Corte", precoCentavos: 5000 });
    expect(await falar(w, "pular")).toEqual([Q("horarios")]);
  });

  it("EL16 contato com dois pedidos: o primeiro 'sim' já resolve contato (o endereço, pela regra), e a política só vem depois do segundo", async () => {
    const w = await mundo(
      [
        () =>
          ferramentas([
            { nome: "preparar_atendente", entrada: { endereco: "Rua X, 10" } },
            {
              nome: "preparar_informacao",
              entrada: { modo: "acrescentar", texto_novo: "Aceitamos Pix." },
            },
          ]),
      ],
      { ofertas: 1, esperaDoResumoDaFilaMs: 0 },
    );
    expect(await falar(w, "Quero configurar")).toEqual([ABERTURA, Q("contato")]);
    expect(await falar(w, "Rua X, 10, e aceito Pix")).toHaveLength(2);

    const depoisDoPrimeiro = await falar(w, "sim");
    expect(depoisDoPrimeiro).toHaveLength(2);
    // O endereço (mudar_atendimento com item de empresa) resolve o bloco contato na 1ª confirmação.
    expect((await lerEntrevista(w))?.resolvidos).toContain("contato");

    expect((await falar(w, "sim"))[1]).toBe(Q("politicas"));
    expect(w.modelo.pedidos).toHaveLength(1);
  });

  it("EL17 depois de uma queda ao gravar a pergunta, a conversa segue com o mesmo assunto", async () => {
    const w = await mundo([preparaAtendente, texto("Qual serviço você faz?")], { vazia: true });
    await falar(w, "Quero configurar");
    await falar(w, "Ana, informal");

    // A gravação da pergunta de serviços cai depois do "sim" já confirmado.
    const conversas = w.c.m.conversas;
    const original = conversas.gravarMensagemSecretaria;
    const queda = vi
      .spyOn(conversas, "gravarMensagemSecretaria")
      .mockImplementation(async (vez, t) => {
        if (t === Q("servicos")) {
          throw new Error("queda de teste");
        }
        return original(vez, t);
      });
    await expect(w.enviar("sim")).rejects.toThrow("queda de teste");
    queda.mockRestore();

    expect(await falar(w, "oi")).toEqual(["Qual serviço você faz?"]);
    expect(linhaDoPedido(w.modelo.pedidos.at(-1))).toContain("assunto de agora: serviços");
  });
});

// ---------------------------------------------------------------------------------------------
// O pedido ao modelo na configuração (3.2 e 3.4, passo 4)
// ---------------------------------------------------------------------------------------------

describe("EL o pedido ao modelo na configuração", () => {
  it("EL18 janela vencida no meio da configuração: o assunto segue o mesmo", async () => {
    const w = await mundo([preparaAtendente, texto("Certo.")], { vazia: true });
    await falar(w, "Quero configurar");
    await falar(w, "Ana, informal");
    expect((await falar(w, "sim"))[1]).toBe(Q("servicos"));

    const antiga = await w.conversa();
    await deslocarJanelaDono(a, w.c.empresa, w.c.conta, antiga.id, 25);
    expect(await falar(w, "oi")).toEqual(["Certo."]);
    expect(linhaDoPedido(w.modelo.pedidos.at(-1))).toContain("assunto de agora: serviços");
  });

  it("EL19 na preparação o pedido leva as ferramentas da preparação, o prompt próprio e a linha no fim, sem o nome da atendente", async () => {
    const w = await mundo([preparaAtendente], { vazia: true });
    await falar(w, "Quero configurar");
    await falar(w, "Ana, informal");

    const pedido = w.modelo.pedidos[0];
    expect(pedido?.ferramentas).toEqual(DEFINICOES_FERRAMENTAS_PREPARACAO);
    expect(JSON.stringify(pedido?.sistema)).toContain("preparar_semana");
    const linha = linhaDoPedido(pedido);
    expect(linha).toContain("assunto de agora: nome");
    expect(linha).not.toContain("Ana");
  });

  it("EL20 depois de ligar, ainda conduzindo: o conjunto normal de ferramentas, e o raciocínio antigo é descartado", async () => {
    const w = await mundo([texto("Tudo bem!")], {
      ofertas: 0,
      esperaDoResumoDaFilaMs: 0,
    });
    await falar(w, "Quero configurar");
    expect(await falar(w, "sim")).toHaveLength(2);
    expect(await ligadaNoBanco(w)).toBe(true);

    expect(await falar(w, "oi, tudo bem?")).toEqual(["Tudo bem!"]);
    const pedido = w.modelo.pedidos.at(-1);
    expect(pedido?.ferramentas).toEqual(DEFINICOES_FERRAMENTAS_DONO);
    expect(pedido?.descartarRaciocinioInvalido).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// Teto da entrevista, teto comum e alerta (3.5, 2.2, 2.3)
// ---------------------------------------------------------------------------------------------

describe("EL teto da entrevista, teto comum e alerta", () => {
  it("EL21 entrevista somando 299.999.999: ainda chama o modelo", async () => {
    const w = await mundo([texto("Olá!")]);
    await gastar(w, 299_999_999n, true);
    expect(await falar(w, "oi")).toEqual(["Olá!"]);
    expect(w.modelo.pedidos).toHaveLength(1);
  });

  it("EL22 entrevista somando 300.000.000: não chama, dá o texto com o link e grava o teto; a seguinte vai sem a entrevista", async () => {
    const w = await mundo([texto("Olá!")]);
    await gastar(w, 300_000_000n, true);
    expect(await falar(w, "oi")).toEqual([textoDoTetoDaEntrevista(LINK)]);
    expect(w.modelo.pedidos).toHaveLength(0);
    expect((await lerEntrevista(w))?.tetoEm).not.toBeNull();

    expect(await falar(w, "de novo")).toEqual(["Olá!"]);
    expect(linhaDoPedido(w.modelo.pedidos.at(-1))).toBeUndefined();
  });

  it("EL23 200.000.000 de entrevista e 0 comum: não bate no teto comum (de 50 centavos) nem no alerta", async () => {
    const w = await mundo([texto("Olá!")], {
      env: { SECRETARIA_TETO_CENTAVOS: "50", SECRETARIA_ALERTA_CENTAVOS: "40" },
    });
    expect((await gastar(w, 200_000_000n, true, 40_000_000n)).alertaCruzado).toBe(false);
    expect(await falar(w, "oi")).toEqual(["Olá!"]);
  });

  it("EL24 com 200.000.000 de entrevista, 50.000.000 comum bate no teto comum (com o teto de 50 centavos)", async () => {
    const w = await mundo([texto("Olá!")], {
      env: { SECRETARIA_TETO_CENTAVOS: "50", SECRETARIA_ALERTA_CENTAVOS: "40" },
    });
    await gastar(w, 200_000_000n, true);
    await gastar(w, 50_000_000n, false);
    const conversa = await w.conversa();
    expect(await falar(w, "oi")).toEqual([textoDoTeto(conversa.janelaFim, SAO_PAULO)]);
    expect(w.modelo.pedidos).toHaveLength(0);
  });

  it("EL25 o alerta conta só o comum: 39.999.999 não alerta, 40.000.000 alerta (com 200.000.000 de entrevista)", async () => {
    const w = await mundo([]);
    const alerta = 40_000_000n;
    expect((await gastar(w, 200_000_000n, true, alerta)).alertaCruzado).toBe(false);
    expect((await gastar(w, 39_999_999n, false, alerta)).alertaCruzado).toBe(false);
    expect((await gastar(w, 1n, false, alerta)).alertaCruzado).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// Testes puros da fatia (2.1, 2.5, 2.6). O 2.4 (`itens` da ação) está no EL7.
// ---------------------------------------------------------------------------------------------

describe("EL texto da linha da entrevista (2.1, em 4 estados)", () => {
  const entrevista = (ramo: Ramo | null): Entrevista => ({
    ramo,
    situacao: "em_andamento",
    resolvidos: [],
    ofertasDeLigar: 0,
    tetoEm: null,
    iniciadaPor: "teste",
    iniciadaEm: new Date(0),
  });
  const foto = (prontos: Partial<FotoDaConfiguracao["minimo"]> = {}): FotoDaConfiguracao => ({
    minimo: { nome: false, servico: false, horario: false, profissional: false, ...prontos },
    ligada: false,
    primeiraLigacaoEm: null,
  });
  const FALTAM_TODOS =
    "horários, equipe, endereço e pagamento, políticas, orçamento e desconto, perguntas frequentes";
  const CLAUSULA_DE_OUTRO_ASSUNTO =
    "se o dono falou de outra coisa, atenda e termine a resposta com a pergunta de agora, palavra por palavra";

  it("EL26 sem ramo, nada pronto, assunto do nome (obrigatório): linha exata", () => {
    const passo: PassoDaEntrevista = { tipo: "bloco", bloco: "nome" };
    expect(linhaDaEntrevista(entrevista(null), foto(), passo)).toBe(
      `[configuração guiada: ramo não escolhido; já pronto: nada; falta: nome, serviços, ${FALTAM_TODOS}; assunto de agora: nome; pergunta de agora: "${perguntaDoBloco("nome", null)}"; tom sugerido: informal; ${CLAUSULA_DE_OUTRO_ASSUNTO}]`,
    );
  });

  it("EL27 barbearia, nome e serviços prontos, assunto opcional (endereço): linha exata", () => {
    const passo: PassoDaEntrevista = { tipo: "bloco", bloco: "contato" };
    expect(
      linhaDaEntrevista(entrevista("barbearia"), foto({ nome: true, servico: true }), passo),
    ).toBe(
      `[configuração guiada: ramo barbearia; já pronto: nome, serviços; falta: ${FALTAM_TODOS}; assunto de agora: endereço e pagamento; pergunta de agora: "${Q("contato")}"; se a resposta não muda nada, diga ao dono para escrever pular e seguir; ${CLAUSULA_DE_OUTRO_ASSUNTO}]`,
    );
  });

  it("EL28 passo que não é assunto: 'assunto de agora: nenhum' e 'o dono escreve começar'", () => {
    const linha = linhaDaEntrevista(
      entrevista("barbearia"),
      foto({ nome: true, servico: true, horario: true, profissional: true }),
      { tipo: "oferecer_ligar" },
    );
    expect(linha).toBe(
      "[configuração guiada: ramo barbearia; já pronto: nome, serviços, horários, equipe; falta: endereço e pagamento, políticas, orçamento e desconto, perguntas frequentes; assunto de agora: nenhum; para continuar, o dono escreve começar]",
    );
  });

  it("EL29 o rascunho do ramo: serviços da barbearia, e as perguntas de rascunho do orçamento na oficina", () => {
    const servicos = linhaDaEntrevista(entrevista("barbearia"), foto(), {
      tipo: "bloco",
      bloco: "servicos",
    });
    expect(servicos).toContain(
      "rascunho do ramo, só para o tempo e a forma de cobrança: Corte 30 min fixo, Barba 30 min fixo, Corte com barba 60 min fixo;",
    );
    const perguntasOficina =
      MODELOS_DE_RAMO.oficina.perguntasDoOrcamento?.servicos.join(", ") ?? "";
    expect(perguntasOficina.length).toBeGreaterThan(0);
    const descontos = linhaDaEntrevista(entrevista("oficina"), foto(), {
      tipo: "bloco",
      bloco: "descontos",
    });
    expect(descontos).toContain(`as perguntas de rascunho são de: ${perguntasOficina};`);
    expect(descontos).toContain(
      "se a resposta não muda nada, diga ao dono para escrever pular e seguir;",
    );
  });

  it("EL40 o rascunho de serviços mostra a forma de cobrança: 'a partir de' (salão) e 'sob orçamento' (oficina)", () => {
    const servicos: PassoDaEntrevista = { tipo: "bloco", bloco: "servicos" };
    expect(linhaDaEntrevista(entrevista("salao"), foto(), servicos)).toContain(
      "Coloração 120 min a partir de;",
    );
    expect(linhaDaEntrevista(entrevista("oficina"), foto(), servicos)).toContain(
      "Revisão 120 min a partir de, Diagnóstico 60 min sob orçamento;",
    );
  });

  it("EL39 o tom sugerido no assunto do nome segue o ramo: oficina é formal; os outros, e sem ramo, informal", () => {
    const nome: PassoDaEntrevista = { tipo: "bloco", bloco: "nome" };
    const tomDe = (ramo: Ramo | null): string | undefined =>
      linhaDaEntrevista(entrevista(ramo), foto(), nome).match(/tom sugerido: (\w+)/)?.[1];
    expect(tomDe("oficina")).toBe("formal");
    expect(tomDe("barbearia")).toBe("informal");
    expect(tomDe("salao")).toBe("informal");
    expect(tomDe("outro")).toBe("informal");
    expect(tomDe(null)).toBe("informal");
    expect(linhaDaEntrevista(entrevista("oficina"), foto(), nome)).toContain(
      "tom sugerido: formal;",
    );
  });
});

describe("EL textos puros da entrevista (2.1)", () => {
  it("EL30 a abertura no WhatsApp traz a frase do celular, e no simulador não", () => {
    expect(textoDaAbertura("simulador")).not.toContain("celular");
    expect(textoDaAbertura("whatsapp")).toBe(
      `${textoDaAbertura("simulador")} Esta conversa aparece também no celular da empresa.`,
    );
  });

  it("EL31 o convite leva o link do painel", () => {
    expect(textoDoConvite(LINK)).toBe(
      `Para configurar comigo, abra esta página e escolha o seu ramo: ${LINK}`,
    );
  });

  it("EL32 a fala de outro ramo ainda acha o assunto (o dono trocou o ramo depois)", () => {
    expect(blocoDaFala(Q("servicos"), "salao")).toBe("servicos");
    expect(blocoDaFala("uma fala qualquer", RAMO)).toBeNull();
  });

  it("EL33 'não agora', 'mais tarde' e as respostas de pular valem; 'sim' não", () => {
    expect(ehAgoraNao(["não agora"])).toBe(true);
    expect(ehAgoraNao(["mais tarde"])).toBe(true);
    expect(ehAgoraNao(["pular"])).toBe(true);
    expect(ehAgoraNao(["sim"])).toBe(false);
    expect(ehAgoraNao(["não", "sim"])).toBe(false);
    expect(ehAgoraNao([])).toBe(false);
  });
});

describe("EL o 'sim' do ligar pela direção (2.5)", () => {
  const LIGAR = [
    { alvo: "secretaria", antes: { ligada: false }, depois: { ligada: true } },
  ] as unknown as readonly ItemMudanca[];
  const DESLIGAR = [
    { alvo: "secretaria", antes: { ligada: true }, depois: { ligada: false } },
  ] as unknown as readonly ItemMudanca[];

  it("EL35 'pode ligar' é sim só num resumo de ligar; 'pode desligar' só num de desligar", () => {
    expect(ehSimDoDono(["pode ligar"], "ligar_secretaria", LIGAR)).toBe(true);
    expect(ehSimDoDono(["pode ligar"], "ligar_secretaria", DESLIGAR)).toBe(false);
    expect(ehSimDoDono(["pode desligar"], "ligar_secretaria", DESLIGAR)).toBe(true);
    expect(ehSimDoDono(["pode desligar"], "ligar_secretaria", LIGAR)).toBe(false);
    expect(ehSimDoDono(["liga"], "ligar_secretaria", LIGAR)).toBe(true);
    expect(ehSimDoDono(["sim desliga"], "ligar_secretaria", DESLIGAR)).toBe(true);
  });

  it("EL36 sem itens, 'pode ligar' não é sim (o de sempre); 'pode ligar?' nunca é", () => {
    expect(ehSimDoDono(["pode ligar"], "ligar_secretaria")).toBe(false);
    expect(ehSimDoDono(["pode ligar?"], "ligar_secretaria", LIGAR)).toBe(false);
    expect(ehSimDoDono(["sim"], "ligar_secretaria", LIGAR)).toBe(true);
  });
});

describe("EL a configuração do teto da entrevista (2.6)", () => {
  it("EL37 padrão de 300 centavos e faixa de 1 a 10.000", () => {
    expect(lerConfigSecretaria({}).tetoEntrevistaMicrocentavos).toBe(300_000_000n);
    expect(
      lerConfigSecretaria({ SECRETARIA_ENTREVISTA_TETO_CENTAVOS: "10" })
        .tetoEntrevistaMicrocentavos,
    ).toBe(10_000_000n);
    for (const ruim of ["0", "10001", "abc"]) {
      expect(() => lerConfigSecretaria({ SECRETARIA_ENTREVISTA_TETO_CENTAVOS: ruim })).toThrow();
    }
  });
});

describe("EL bloqueio no meio da configuração e outra empresa no teto", () => {
  it("EL41 'bloqueia amanhã' no meio da configuração: o sim grava, a pergunta de agora volta, e o sim não chama o modelo (a ação de agenda não tem itens)", async () => {
    const c = await cenaDono(a);
    const ent = entrevistaDe();
    await ent.iniciar(c.empresa, c.conta, RAMO);
    await ent.marcarOferta(c.empresa, c.conta, 0);
    let w: MundoLacoDono | undefined;
    const roteiro: Passo[] = [
      async () =>
        ferramenta("preparar_bloqueio", {
          profissional: (await w?.cod("profissional", c.profissional)) ?? "",
          dia: diaDeHoje(1),
          dia_inteiro: false,
          hora_inicio: "12:00",
          hora_fim: "13:00",
          titulo: "Almoço",
        }),
    ];
    w = await montarLacoDono(a, roteiro, { cena: c, entrevista: ent, linkDeComecar: LINK });
    expect(await falar(w, "bloqueia amanhã das 12 às 13")).toHaveLength(1);
    const pedidosAntes = w.modelo.pedidos.length;
    const depois = await falar(w, "sim");
    expect(depois.at(-1)).toBe(Q("contato"));
    expect(w.modelo.pedidos.length).toBe(pedidosAntes);
    expect((await lerEntrevista(w))?.resolvidos).not.toContain("contato");
    expect(await contar(a, w.c.empresa, "bloqueios")).toBe(1);
  });

  it("EL42 outra empresa com a entrevista no teto não afeta esta: a abertura sai aqui, e o teto sai só lá", async () => {
    const outra = await mundo([]);
    await entrevistaDe().marcarTeto(outra.c.empresa, outra.c.conta);
    const esta = await mundo([], { vazia: true });
    expect(await falar(esta, "Quero configurar")).toEqual([ABERTURA, Q("nome")]);
    expect(await falar(outra, "Quero configurar")).toEqual([textoDoTetoDaEntrevista(LINK)]);
  });
});

describe("EL fila de pedidos na preparação", () => {
  it("EL43 o pedido da frente tem resumo; o da fila, com o mesmo serviço, falha no sim (ele já foi criado pelo da frente): sai o aviso de pedido sem resumo e depois o próximo passo", async () => {
    // Uma resposta do modelo com dois pedidos de preparação: o primeiro ganha o resumo e o segundo
    // vai para a fila. Os dois têm o valor no turno, então a fila só falha no sim, na checagem do banco.
    const escova = () =>
      ferramentas([
        {
          nome: "preparar_servicos_iniciais",
          entrada: {
            servicos: [
              { nome: "Escova", duracao_min: 20, tipo: "fixo", valor_escrito_pelo_dono: "25" },
            ],
            profissionais: [],
          },
        },
        {
          nome: "preparar_servicos_iniciais",
          entrada: {
            servicos: [
              { nome: "Escova", duracao_min: 20, tipo: "fixo", valor_escrito_pelo_dono: "25" },
            ],
            profissionais: [],
          },
        },
      ]);
    const w = await mundo([preparaAtendente, escova], { vazia: true });
    expect(await falar(w, "Quero configurar")).toEqual([ABERTURA, Q("nome")]);
    expect(await falar(w, "Ana, informal")).toHaveLength(1);
    expect((await falar(w, "sim"))[1]).toBe(Q("servicos"));

    const primeiro = await falar(w, "escova 25, e a mesma escova de novo");
    expect(primeiro.join("\n")).toContain("Escova");
    expect(primeiro).toEqual([expect.stringContaining("Escova"), TEXTO_HA_MAIS_PEDIDOS]);
    expect(await acoesAbertas(w)).toBe(1);

    const depois = await falar(w, "sim");
    expect(depois).toEqual([
      expect.stringContaining("Serviço novo: Escova."),
      TEXTO_PEDIDO_SEM_RESUMO,
      Q("horarios"),
    ]);
    expect(await acoesAbertas(w)).toBe(0);
    expect(await contar(a, w.c.empresa, "servicos", "nome = 'Escova'")).toBe(1);
  });

  it("EL44 lista e preço na mesma resposta: a lista ganha o resumo; o preço (valor só numa mensagem anterior) vai para a fila, falha no sim e sai o aviso de pedido sem resumo, com a pergunta seguinte", async () => {
    let corte = "";
    let w: MundoLacoDono | undefined;
    const listaEPreco = async () => {
      const codigo = w === undefined ? "" : await w.cod("servico", corte);
      return ferramentas([
        {
          nome: "preparar_servicos_iniciais",
          entrada: {
            servicos: [
              { nome: "Sobrancelha", duracao_min: 10, tipo: "fixo", valor_escrito_pelo_dono: "15" },
            ],
            profissionais: [],
          },
        },
        {
          nome: "preparar_preco",
          entrada: {
            itens: [{ servico: codigo, valor_escrito_pelo_dono: "60", tipo: "fixo" }],
          },
        },
      ]);
    };
    w = await mundo([preparaAtendente, texto("Anotado: o corte passa a 60."), listaEPreco], {
      vazia: true,
    });
    corte = await semearServico(a, w.c.empresa, { nome: "Corte", precoCentavos: 5000 });
    expect(await falar(w, "Quero configurar")).toEqual([ABERTURA, Q("nome")]);
    expect(await falar(w, "Ana, informal")).toHaveLength(1);
    // Com o Corte já cadastrado, o assunto serviços está pronto: a próxima pergunta é a de horários.
    expect((await falar(w, "sim"))[1]).toBe(Q("horarios"));

    // O 60 está nesta mensagem anterior (a janela), não no turno da lista.
    expect(await falar(w, "o corte vai pra 60, por favor")).toHaveLength(1);
    const resumo = await falar(w, "sobrancelha 15, e faz isso");
    expect(resumo[0]).toContain("Sobrancelha");
    expect(resumo[1]).toBe(TEXTO_HA_MAIS_PEDIDOS);
    expect(await acoesAbertas(w)).toBe(1);

    const depois = await falar(w, "sim");
    expect(depois).toEqual([
      expect.stringContaining("Serviço novo: Sobrancelha."),
      TEXTO_PEDIDO_SEM_RESUMO,
      Q("horarios"),
    ]);
    expect(await acoesAbertas(w)).toBe(0);
    expect(await contar(a, w.c.empresa, "servicos", "nome = 'Sobrancelha'")).toBe(1);
    expect(
      await contar(a, w.c.empresa, "servicos", "nome = 'Corte' AND preco_centavos = 5000"),
    ).toBe(1);
  });
});
