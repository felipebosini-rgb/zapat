import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { lerConfigSecretaria } from "../src/config.ts";
import { criarEntrevistaConfig, type EntrevistaConfig } from "../src/db/entrevista.ts";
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
  TEXTO_RESUMO_ANTERIOR_DESCARTADO,
  textoDaAbertura,
  textoDoConvite,
  textoDoTetoDaEntrevista,
} from "../src/dominio/entrevista.ts";
import {
  FILA_VAZIA,
  TEXTO_ACAO_VENCIDA,
  TEXTO_FILA_DESCARTADA,
  TEXTO_HA_MAIS_PEDIDOS,
  TEXTO_PEDIDO_SEM_RESUMO,
  TEXTO_SIM_CEDO,
  textoDoTeto,
} from "../src/dominio/modo-dono.ts";
import type { ItemMudanca } from "../src/dominio/mudancas.ts";
import { MODELOS_DE_RAMO, type Ramo } from "../src/dominio/ramos.ts";
import { microcentavosDeNano } from "../src/dominio/secretaria.ts";
import { ehSimDoDono } from "../src/modo-dono/confirmacao-dono.ts";
import {
  DEFINICOES_FERRAMENTAS_DONO,
  DEFINICOES_FERRAMENTAS_PREPARACAO,
  NOMES_FERRAMENTAS_DONO,
  NOMES_FERRAMENTAS_PREPARACAO,
} from "../src/modo-dono/ferramentas-dono.ts";
import type { MensagemDono } from "../src/modo-dono/laco-dono.ts";
import type { PedidoModelo } from "../src/secretaria/modelo.ts";
import { USO_ZERO, type UsoModelo } from "../src/secretaria/modelo.ts";
import { custoNanoUsd } from "../src/secretaria/precos.ts";
import {
  type Ambiente,
  abrirAmbiente,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  semearServico,
} from "./ajudantes/agenda.ts";
import { forcarLigadaComoDono } from "./ajudantes/ligar.ts";
import {
  ferramenta,
  ferramentas,
  type Passo,
  texto,
  USO_PEQUENO,
} from "./ajudantes/modelo-falso.ts";
import {
  autorizarTelefone,
  cenaDono,
  cenaVazia,
  ctxDono,
  deslocarJanelaDono,
  envelhecerAcao,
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

const acaoAberta = async (w: MundoLacoDono) =>
  w.c.m.acoes.acaoDaConversa(ctxDono(await w.conversa()));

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
const preparaAtendenteBia = () => ferramenta("preparar_atendente", { nome: "Bia", tom: "formal" });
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
      const w = await mundo([], { ofertas: 0, esperaDoResumoDaFilaMs: 0 });
      await falar(w, "Quero configurar");
      expect(await falar(w, resposta)).toEqual([Q("contato")]);
      expect(await acoesAbertas(w)).toBe(0);
      expect((await lerEntrevista(w))?.resolvidos).toEqual([]);
      expect(w.modelo.pedidos).toHaveLength(0);
    },
  );

  it("EL10 todos os opcionais feitos e sem ligar: a segunda oferta (sem o texto da primeira); 'não' encerra com o fim", async () => {
    const w = await mundo([], { ofertas: 1, esperaDoResumoDaFilaMs: 0 });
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

  it("EL-A6 entrevista parada na pergunta antiga de descontos (salão): o 'pular' resolve o assunto e sai a pergunta seguinte", async () => {
    // A pergunta 7 antiga de salão (até a PR A): o modelo a repete; o 'pular' tem de reconhecê-la.
    const QS = (b: Bloco): string => perguntaDoBloco(b, "salao");
    const ANTIGA =
      'Tem alguma pergunta que eu deva fazer antes de um orçamento? E qual é o maior desconto que posso dar sem falar com você? Costumam ser: Qual é o comprimento do cabelo? Já tem tinta ou química? Que cor você quer? Se preferir ver depois, escreva "pular".';
    const w = await mundo([texto(ANTIGA)], { ramo: "salao", ofertas: 1 });
    expect(await falar(w, "Quero configurar")).toEqual([ABERTURA, QS("contato")]);
    expect(await falar(w, "pular")).toEqual([QS("politicas")]);
    expect(await falar(w, "pular")).toEqual([QS("descontos")]);
    expect(await falar(w, "Quanto custa a coloração?")).toEqual([ANTIGA]);
    expect(await falar(w, "pular")).toEqual([QS("perguntas")]);
    expect((await lerEntrevista(w))?.resolvidos).toContain("descontos");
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

  it("EL47 pede para ligar antes de qualquer oferta, com o mínimo pronto, e responde 'não': vem a pergunta de contato, e não a oferta de novo", async () => {
    const w = await mundo([ferramenta("preparar_ligacao", { ligar: true })], { ofertas: 0 });
    const resumo = await falar(w, "liga a secretária");
    expect(resumo).toHaveLength(1);
    expect(resumo[0]).toMatch(/ligar/i);
    expect(await falar(w, "não")).toEqual([Q("contato")]);
    expect((await lerEntrevista(w))?.ofertasDeLigar).toBe(1);
    expect(await ligadaNoBanco(w)).toBe(false);
  });

  it("EL48 'Continuar a conversa' com um resumo aberto: o aviso do descarte sai antes da abertura, e a pergunta seguinte por último", async () => {
    const w = await mundo([ferramenta("preparar_ligacao", { ligar: true })], { ofertas: 1 });
    expect(await falar(w, "liga a secretária")).toHaveLength(1);
    expect(await acoesAbertas(w)).toBe(1);

    expect(await falar(w, "Quero configurar")).toEqual([
      TEXTO_RESUMO_ANTERIOR_DESCARTADO,
      ABERTURA,
      Q("contato"),
    ]);
    expect(await acoesAbertas(w)).toBe(0);
  });

  it("EL49 'Continuar a conversa' com um resumo aberto e uma fila: os dois avisos saem antes da abertura, e a pergunta por último", async () => {
    // Igual ao EL43: o primeiro pedido ganha o resumo e o segundo fica na fila (a mesma escova com
    // outra duração, para não ser um pedido repetido).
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
              { nome: "Escova", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "25" },
            ],
            profissionais: [],
          },
        },
      ]);
    const w = await mundo([preparaAtendente, escova], { vazia: true });
    await falar(w, "Quero configurar");
    await falar(w, "Ana, informal");
    expect((await falar(w, "sim"))[1]).toBe(Q("servicos"));
    expect(await falar(w, "escova 25, e a mesma escova de novo")).toHaveLength(2);
    expect(await acoesAbertas(w)).toBe(1);

    expect(await falar(w, "Quero configurar")).toEqual([
      TEXTO_RESUMO_ANTERIOR_DESCARTADO,
      TEXTO_FILA_DESCARTADA,
      ABERTURA,
      Q("servicos"),
    ]);
    expect(await acoesAbertas(w)).toBe(0);
  });

  it("EL46 toque duplo no último opcional: um 'pular' escrito antes do resumo da oferta não descarta o resumo; ele sai de novo, e o 'sim' liga e conclui", async () => {
    const c = await cenaDono(a);
    const ent = entrevistaDe();
    await ent.iniciar(c.empresa, c.conta, RAMO);
    for (const bloco of ["contato", "politicas", "descontos"] as const) {
      await ent.resolver(c.empresa, c.conta, bloco);
    }
    // Uma oferta já feita: a próxima (a de agora) é a última.
    await ent.marcarOferta(c.empresa, c.conta, 0);

    // O segundo toque chega depois do primeiro turno pegar a vez e antes de o resumo da oferta existir:
    // fica gravado com um `seq` menor que o do resumo.
    const ponte: { w: MundoLacoDono | null; feito: boolean } = { w: null, feito: false };
    const comGancho: EntrevistaConfig = {
      ...ent,
      resolver: async (empresaId, atorId, bloco) => {
        const resolveu = await ent.resolver(empresaId, atorId, bloco);
        if (bloco === "perguntas" && !ponte.feito && ponte.w !== null) {
          ponte.feito = true;
          expect(await ponte.w.enviar("pular")).toMatchObject({ situacao: "na_fila" });
        }
        return resolveu;
      },
    };
    const w = await montarLacoDono(a, [texto("Não deveria chamar o modelo.")], {
      cena: c,
      entrevista: comGancho,
      linkDeComecar: LINK,
      esperaDoResumoDaFilaMs: 0,
    });
    ponte.w = w;

    expect(await falar(w, "Quero configurar")).toEqual([ABERTURA, Q("perguntas")]);
    // O primeiro "pular" dá o resumo; o toque duplo sai o mesmo resumo de novo, e a ação segue aberta.
    const primeiro = await falar(w, "pular");
    expect(primeiro).toHaveLength(2);
    expect(primeiro[0]).toMatch(/ligar/i);
    expect(primeiro[1]).toBe(primeiro[0]);
    expect(await acoesAbertas(w)).toBe(1);
    expect(w.modelo.pedidos).toHaveLength(0);

    const sim = await falar(w, "sim");
    expect(sim).toHaveLength(2);
    expect(await ligadaNoBanco(w)).toBe(true);
    expect(sim[1]).toBe(TEXTO_FIM);
    expect((await lerEntrevista(w))?.situacao).toBe("concluida");
  });
});

// ---------------------------------------------------------------------------------------------
// Toque duplo no resumo de ligar e os avisos de "Quero configurar" (correção 3 da PR C)
// ---------------------------------------------------------------------------------------------

/**
 * Os opcionais contato, políticas e descontos resolvidos e uma oferta feita: a pergunta de perguntas é
 * a última, e o "pular" dela dá o resumo de ligar. `antesDoResumo` roda no meio do primeiro turno, antes
 * do resumo existir (a mensagem fica com um `seq` menor que o do resumo).
 */
async function ultimoOpcional(o: {
  readonly antesDoResumo?: (w: MundoLacoDono) => Promise<void>;
  readonly esperaDoResumoDaFilaMs?: number;
  readonly roteiro?: readonly Passo[];
}): Promise<MundoLacoDono> {
  const c = await cenaDono(a);
  const ent = entrevistaDe();
  await ent.iniciar(c.empresa, c.conta, RAMO);
  for (const bloco of ["contato", "politicas", "descontos"] as const) {
    await ent.resolver(c.empresa, c.conta, bloco);
  }
  await ent.marcarOferta(c.empresa, c.conta, 0);
  const ponte: { w: MundoLacoDono | null; feito: boolean } = { w: null, feito: false };
  const comGancho: EntrevistaConfig = {
    ...ent,
    resolver: async (empresaId, atorId, bloco) => {
      const resolveu = await ent.resolver(empresaId, atorId, bloco);
      if (
        bloco === "perguntas" &&
        !ponte.feito &&
        ponte.w !== null &&
        o.antesDoResumo !== undefined
      ) {
        ponte.feito = true;
        await o.antesDoResumo(ponte.w);
      }
      return resolveu;
    },
  };
  const w = await montarLacoDono(a, o.roteiro ?? [], {
    cena: c,
    entrevista: comGancho,
    linkDeComecar: LINK,
    esperaDoResumoDaFilaMs: o.esperaDoResumoDaFilaMs ?? 0,
  });
  ponte.w = w;
  return w;
}

/** Espera de verdade (o "sim" e o "não" comparam o relógio do banco com a espera do resumo). */
const esperar = (ms: number): Promise<void> => new Promise((resolver) => setTimeout(resolver, ms));

describe("EL toque duplo no resumo de ligar e os avisos de 'Quero configurar' (correção 3 da PR C)", () => {
  it("EL66 'pular' antes e depois do resumo, no mesmo turno: o resumo sai de novo, e o 'sim' liga e conclui (N03: o turno misto não recusa a oferta)", async () => {
    // O segundo "pular" (antes do resumo) entra no meio do primeiro turno; o terceiro (depois do resumo)
    // chega no início do turno seguinte, junto com ele. Os dois são lidos juntos.
    const w = await ultimoOpcional({
      antesDoResumo: async (m) => {
        expect(await m.enviar("pular")).toMatchObject({ situacao: "na_fila" });
      },
    });
    expect(await falar(w, "Quero configurar")).toEqual([ABERTURA, Q("perguntas")]);

    const original = w.c.m.conversas.pendentesDoDono.bind(w.c.m.conversas);
    let leituras = 0;
    const espia = vi.spyOn(w.c.m.conversas, "pendentesDoDono").mockImplementation(async (ctx) => {
      leituras += 1;
      if (leituras === 2) {
        expect(await w.enviar("pular")).toMatchObject({ situacao: "na_fila" });
      }
      return original(ctx);
    });
    let primeiro: string[];
    try {
      primeiro = await falar(w, "pular");
    } finally {
      espia.mockRestore();
    }
    expect(primeiro).toHaveLength(2);
    expect(primeiro[0]).toMatch(/ligar/i);
    expect(primeiro[1]).toBe(primeiro[0]);
    expect(await acoesAbertas(w)).toBe(1);
    expect(w.modelo.pedidos).toHaveLength(0);

    const sim = await falar(w, "sim");
    expect(sim).toHaveLength(2);
    expect(sim[1]).toBe(TEXTO_FIM);
    expect(await ligadaNoBanco(w)).toBe(true);
    expect((await lerEntrevista(w))?.situacao).toBe("concluida");
  });

  it("EL67 'pular' 1 s depois do resumo reenvia o resumo sem o modelo; o 'sim' depois da espera liga (a ação continua aberta)", async () => {
    const w = await ultimoOpcional({ esperaDoResumoDaFilaMs: 1500 });
    expect(await falar(w, "Quero configurar")).toEqual([ABERTURA, Q("perguntas")]);
    const resumo = await falar(w, "pular");
    expect(resumo).toHaveLength(1);
    expect(resumo[0]).toMatch(/ligar/i);

    // Dentro da espera do "sim": o toque duplo não recusa a oferta, e o resumo sai de novo.
    expect(await falar(w, "pular")).toEqual(resumo);
    expect(await acoesAbertas(w)).toBe(1);
    expect(w.modelo.pedidos).toHaveLength(0);

    await esperar(1600);
    const sim = await falar(w, "sim");
    expect(sim).toHaveLength(2);
    expect(sim[1]).toBe(TEXTO_FIM);
    expect(await ligadaNoBanco(w)).toBe(true);
  }, 30_000);

  it("EL68 'não' depois da espera recusa a oferta e segue: sai o fim, sem o modelo (a oferta já foi feita no preparo)", async () => {
    const w = await ultimoOpcional({ esperaDoResumoDaFilaMs: 1500 });
    await falar(w, "Quero configurar");
    expect(await falar(w, "pular")).toHaveLength(1);

    await esperar(1600);
    expect(await falar(w, "não")).toEqual([TEXTO_FIM]);
    expect(await ligadaNoBanco(w)).toBe(false);
    expect(await acoesAbertas(w)).toBe(0);
    expect((await lerEntrevista(w))?.situacao).toBe("concluida");
    expect(w.modelo.pedidos).toHaveLength(0);
  }, 30_000);

  it("EL69 uma pergunta no meio (depois do resumo) invalida o 'sim': o resumo cai e a secretária não liga", async () => {
    const w = await ultimoOpcional({
      esperaDoResumoDaFilaMs: 1500,
      roteiro: [texto("Custa 50 reais."), texto("Certo.")],
    });
    await falar(w, "Quero configurar");
    expect(await falar(w, "pular")).toHaveLength(1);
    expect(await falar(w, "quanto custa?")).toEqual(["Custa 50 reais."]);
    expect(await acoesAbertas(w)).toBe(0);

    await esperar(1600);
    expect(await falar(w, "sim")).toEqual(["Certo."]);
    expect(await ligadaNoBanco(w)).toBe(false);
  }, 30_000);

  it("EL70 'pular' com o resumo já vencido, dentro do turno do toque duplo: vence a ação, avisa e segue a entrevista (sem reenviar o resumo)", async () => {
    const w = await ultimoOpcional({
      antesDoResumo: async (m) => {
        expect(await m.enviar("pular")).toMatchObject({ situacao: "na_fila" });
      },
    });
    await falar(w, "Quero configurar");

    const original = w.c.m.conversas.pendentesDoDono.bind(w.c.m.conversas);
    let leituras = 0;
    const espia = vi.spyOn(w.c.m.conversas, "pendentesDoDono").mockImplementation(async (ctx) => {
      leituras += 1;
      if (leituras === 2) {
        // O resumo passa dos 15 minutos antes de o turno do toque duplo ler a ação.
        const acao = await w.c.m.acoes.acaoDaConversa(ctxDono(await w.conversa()));
        if (acao !== null) {
          await envelhecerAcao(a, w.c.empresa, w.c.conta, acao.id, 16);
        }
      }
      return original(ctx);
    });
    let respostas: string[];
    try {
      respostas = await falar(w, "pular");
    } finally {
      espia.mockRestore();
    }
    expect(respostas).toHaveLength(3);
    expect(respostas[0]).toMatch(/ligar/i);
    expect(respostas[1]).toBe(TEXTO_ACAO_VENCIDA);
    expect(respostas[2]).toBe(TEXTO_FIM);
    expect(await contar(a, w.c.empresa, "acoes_dono", "estado = 'vencida'")).toBe(1);
    expect(await acoesAbertas(w)).toBe(0);
    expect(await ligadaNoBanco(w)).toBe(false);
    expect((await lerEntrevista(w))?.situacao).toBe("concluida");
  });

  it("EL71 comando novo com fila aberta na entrevista: o aviso da fila sai antes da resposta do modelo (N09)", async () => {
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
              { nome: "Escova", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "25" },
            ],
            profissionais: [],
          },
        },
      ]);
    const w = await mundo([preparaAtendente, escova, texto("Custa 25 reais.")], { vazia: true });
    await falar(w, "Quero configurar");
    await falar(w, "Ana, informal");
    await falar(w, "sim");
    expect(await falar(w, "escova 25, e a mesma escova de novo")).toHaveLength(2);
    expect(await acoesAbertas(w)).toBe(1);

    expect(await falar(w, "quanto custa?")).toEqual([TEXTO_FILA_DESCARTADA, "Custa 25 reais."]);
    expect(await acoesAbertas(w)).toBe(0);
  });

  it("EL72 'Quero configurar' com fila e entrevista concluída: o resumo e a fila avisam antes do fim (N10)", async () => {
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
              { nome: "Escova", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "25" },
            ],
            profissionais: [],
          },
        },
      ]);
    const w = await mundo([preparaAtendente, escova], { vazia: true });
    await falar(w, "Quero configurar");
    await falar(w, "Ana, informal");
    await falar(w, "sim");
    expect(await falar(w, "escova 25, e a mesma escova de novo")).toHaveLength(2);
    expect(await acoesAbertas(w)).toBe(1);

    await entrevistaDe().concluir(w.c.empresa, w.c.conta);
    expect(await falar(w, "Quero configurar")).toEqual([
      TEXTO_RESUMO_ANTERIOR_DESCARTADO,
      TEXTO_FILA_DESCARTADA,
      TEXTO_FIM,
    ]);
    expect(await acoesAbertas(w)).toBe(0);
  });

  it.each([
    ["concluída", "concluir", TEXTO_FIM],
    ["no teto", "marcarTeto", textoDoTetoDaEntrevista(LINK)],
  ] as const)(
    "EL73 'Quero configurar' com a entrevista %s e um resumo de ligar aberto: o aviso do descarte sai antes do texto",
    async (_nome, como, texto_) => {
      const w = await mundo([ferramenta("preparar_ligacao", { ligar: true })], { ofertas: 1 });
      expect(await falar(w, "liga a secretária")).toHaveLength(1);
      expect(await acoesAbertas(w)).toBe(1);

      const ent = entrevistaDe();
      if (como === "concluir") {
        await ent.concluir(w.c.empresa, w.c.conta);
      } else {
        await ent.marcarTeto(w.c.empresa, w.c.conta);
      }
      expect(await falar(w, "Quero configurar")).toEqual([
        TEXTO_RESUMO_ANTERIOR_DESCARTADO,
        texto_,
      ]);
      expect(await acoesAbertas(w)).toBe(0);
    },
  );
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

  it("EL45 conversa aberta no normal (sem entrevista), entrevista iniciada, turno na preparação, liga, turno normal: os dois pedidos levam o descarte", async () => {
    const c = await cenaDono(a);
    const ent = entrevistaDe();
    const w = await montarLacoDono(a, [texto("Olá, na preparação."), texto("Tudo bem!")], {
      cena: c,
      entrevista: ent,
      linkDeComecar: LINK,
      esperaDoResumoDaFilaMs: 0,
    });
    // Sem entrevista, a conversa abre no modo normal (o convite, sem o modelo).
    expect(await falar(w, "Quero configurar")).toEqual([textoDoConvite(LINK)]);

    await ent.iniciar(c.empresa, c.conta, RAMO);
    expect(await falar(w, "oi")).toEqual(["Olá, na preparação."]);
    expect(w.modelo.pedidos[0]?.descartarRaciocinioInvalido).toBe(true);

    // A oferta de ligar: "sim" liga (a espera da fila é zero neste teste).
    const aOferta = await falar(w, "Quero configurar");
    expect(aOferta[1]).toBe(TEXTO_OFERTA);
    expect(await falar(w, "sim")).toHaveLength(2);
    expect(await ligadaNoBanco(w)).toBe(true);

    expect(await falar(w, "oi, tudo bem?")).toEqual(["Tudo bem!"]);
    const normal = w.modelo.pedidos.at(-1);
    expect(normal?.ferramentas).toEqual(DEFINICOES_FERRAMENTAS_DONO);
    expect(normal?.descartarRaciocinioInvalido).toBe(true);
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
      `[configuração guiada: ramo barbearia; já pronto: nome, serviços; falta: ${FALTAM_TODOS}; assunto de agora: endereço e pagamento; pergunta de agora: "${Q("contato")}"; como gravar: endereço em preparar_atendente e formas de pagamento em preparar_informacao (acrescentar), as duas na mesma resposta, sem chamar ver_configuracao antes; se a resposta não muda nada, diga ao dono para escrever pular e seguir; ${CLAUSULA_DE_OUTRO_ASSUNTO}]`,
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

describe("EL como gravar na linha da entrevista (correção 2 da PR C)", () => {
  const ENTREVISTA_BARBEARIA: Entrevista = {
    ramo: "barbearia",
    situacao: "em_andamento",
    resolvidos: [],
    ofertasDeLigar: 0,
    tetoEm: null,
    iniciadaPor: "teste",
    iniciadaEm: new Date(0),
  };
  const FOTO_VAZIA: FotoDaConfiguracao = {
    minimo: { nome: false, servico: false, horario: false, profissional: false },
    ligada: false,
    primeiraLigacaoEm: null,
  };
  const COMO_GRAVAR: Readonly<Record<"contato" | "politicas" | "perguntas" | "descontos", string>> =
    {
      contato:
        "como gravar: endereço em preparar_atendente e formas de pagamento em preparar_informacao (acrescentar), as duas na mesma resposta, sem chamar ver_configuracao antes",
      politicas:
        "como gravar: tudo num só preparar_informacao (acrescentar), sem chamar ver_configuracao antes",
      perguntas:
        "como gravar: tudo num só preparar_informacao (acrescentar), sem chamar ver_configuracao antes",
      descontos:
        "como gravar: perguntas em preparar_perguntas_orcamento e desconto em preparar_desconto, as duas na mesma resposta; se precisar dos códigos, chame ver_configuracao sozinha antes",
    };
  const NOMES_CITADOS: Readonly<Record<keyof typeof COMO_GRAVAR, readonly string[]>> = {
    contato: ["preparar_atendente", "preparar_informacao", "ver_configuracao"],
    politicas: ["preparar_informacao", "ver_configuracao"],
    perguntas: ["preparar_informacao", "ver_configuracao"],
    descontos: ["preparar_perguntas_orcamento", "preparar_desconto", "ver_configuracao"],
  };

  it.each(["contato", "politicas", "perguntas", "descontos"] as const)(
    "EL-L1 %s: o como gravar vem logo depois da pergunta de agora, com o texto exato",
    (bloco) => {
      const linha = linhaDaEntrevista(ENTREVISTA_BARBEARIA, FOTO_VAZIA, {
        tipo: "bloco",
        bloco,
      });
      const pergunta = `pergunta de agora: "${perguntaDoBloco(bloco, "barbearia")}"; `;
      expect(linha).toContain(`${pergunta}${COMO_GRAVAR[bloco]}; `);
    },
  );

  it.each(["contato", "politicas", "perguntas", "descontos"] as const)(
    "EL-L2 %s: os nomes citados são os de cada ferramenta, e existem nos conjuntos de ferramentas (nome trocado reprova)",
    (bloco) => {
      const linha = linhaDaEntrevista(ENTREVISTA_BARBEARIA, FOTO_VAZIA, { tipo: "bloco", bloco });
      const citados = linha.match(/\b(?:preparar|ver)_[a-z_]+/g) ?? [];
      expect(citados).toEqual(NOMES_CITADOS[bloco]);
      for (const nome of citados) {
        const existe =
          (NOMES_FERRAMENTAS_PREPARACAO as readonly string[]).includes(nome) ||
          (NOMES_FERRAMENTAS_DONO as readonly string[]).includes(nome);
        expect(existe, nome).toBe(true);
      }
    },
  );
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
    expect(ehSimDoDono(["sim pode desligar"], "ligar_secretaria", DESLIGAR)).toBe(true);
    expect(ehSimDoDono(["sim, pode ligar"], "ligar_secretaria", LIGAR)).toBe(true);
    // "liga" e "ligar" soltos são o pedido, não o sim (um toque duplo não confirma o resumo).
    expect(ehSimDoDono(["liga"], "ligar_secretaria", LIGAR)).toBe(false);
    expect(ehSimDoDono(["ligar"], "ligar_secretaria", LIGAR)).toBe(false);
    expect(ehSimDoDono(["desliga"], "ligar_secretaria", DESLIGAR)).toBe(false);
    expect(ehSimDoDono(["desligar"], "ligar_secretaria", DESLIGAR)).toBe(false);
    expect(ehSimDoDono(["sim desliga"], "ligar_secretaria", DESLIGAR)).toBe(false);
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
    // Correção 3: a segunda é a mesma escova com outra duração (um pedido igual já é `repetido`).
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
              { nome: "Escova", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "25" },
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

// ---------------------------------------------------------------------------------------------
// Pedido repetido na mesma resposta e fila sem aviso falso (correção 2 da PR C, itens 2 e 3).
// ---------------------------------------------------------------------------------------------

describe("EL pedido repetido na mesma resposta (correção 2 da PR C)", () => {
  const PAGAMENTO = "Aceitamos cartão.";
  const endereco = { nome: "preparar_atendente", entrada: { endereco: "Rua X, 10" } };
  const pagamento = (texto_novo = PAGAMENTO) => ({
    nome: "preparar_informacao",
    entrada: { modo: "acrescentar", texto_novo },
  });
  const trechoQueNaoExiste = {
    nome: "preparar_informacao",
    entrada: { modo: "trocar", trecho_atual: "trecho que não existe", texto_novo: PAGAMENTO },
  };
  // A semana que a empresa de teste já tem (todo dia, 9 às 12 e 13 às 18): o pedido igual não muda nada.
  const SEMANA_DO_PADRAO = {
    grupos: [
      {
        dias: ["domingo", "segunda", "terca", "quarta", "quinta", "sexta", "sabado"],
        intervalos: [
          { inicio: "09:00", fim: "12:00" },
          { inicio: "13:00", fim: "18:00" },
        ],
      },
    ],
  };

  it("EL-R1 endereço, pagamento e pagamento de novo (idêntico) na mesma resposta: resumo do endereço, uma só fila e um 'há mais'; o sim grava o pagamento uma vez, sem outro aviso", async () => {
    const w = await mundo([() => ferramentas([endereco, pagamento(), pagamento()])], {
      ofertas: 1,
      esperaDoResumoDaFilaMs: 0,
    });
    expect(await falar(w, "Quero configurar")).toEqual([ABERTURA, Q("contato")]);
    expect(await falar(w, "Rua X, 10, e aceito Pix")).toEqual([
      expect.stringContaining("Rua X"),
      TEXTO_HA_MAIS_PEDIDOS,
    ]);
    expect(await acoesAbertas(w)).toBe(1);

    const depoisDoEndereco = await falar(w, "sim");
    expect(depoisDoEndereco).toEqual([expect.any(String), expect.stringContaining(PAGAMENTO)]);
    expect(await falar(w, "sim")).toEqual([expect.any(String), Q("politicas")]);
    // O texto de informações já traz outras frases; o pagamento aparece uma vez só.
    expect(
      await contar(
        a,
        w.c.empresa,
        "secretaria_config",
        `length(informacoes_negocio) - length(replace(informacoes_negocio, '${PAGAMENTO}', '')) = ${PAGAMENTO.length}`,
      ),
    ).toBe(1);
  });

  it("EL-R2 o pagamento de novo com as chaves em outra ordem é o mesmo pedido: não entra na fila", async () => {
    const reordenado = {
      nome: "preparar_informacao",
      entrada: { texto_novo: PAGAMENTO, modo: "acrescentar" },
    };
    const w = await mundo([() => ferramentas([endereco, pagamento(), reordenado])], {
      ofertas: 1,
      esperaDoResumoDaFilaMs: 0,
    });
    expect(await falar(w, "Quero configurar")).toEqual([ABERTURA, Q("contato")]);
    expect(await falar(w, "Rua X, 10, e aceito Pix")).toEqual([
      expect.stringContaining("Rua X"),
      TEXTO_HA_MAIS_PEDIDOS,
    ]);
    // Uma fila de um pedido: o sim traz o pagamento e não diz que há mais pedidos.
    const depoisDoEndereco = await falar(w, "sim");
    expect(depoisDoEndereco).toEqual([expect.any(String), expect.stringContaining(PAGAMENTO)]);
    expect(depoisDoEndereco).not.toContain(TEXTO_HA_MAIS_PEDIDOS);
  });

  it("EL-R3 a primeira recusada e a segunda idêntica: como hoje, a segunda não é repetida e o aviso de pedido sem resumo sai", async () => {
    const w = await mundo([() => ferramentas([trechoQueNaoExiste, trechoQueNaoExiste, endereco])], {
      ofertas: 1,
      esperaDoResumoDaFilaMs: 0,
    });
    expect(await falar(w, "Quero configurar")).toEqual([ABERTURA, Q("contato")]);
    expect(await falar(w, "Rua X, 10, e o Pix")).toEqual([
      expect.stringContaining("Rua X"),
      TEXTO_PEDIDO_SEM_RESUMO,
    ]);
  });

  it("EL-R4 a fila com um pedido que já está como o dono quer (nada_muda) não avisa de pedido sem resumo", async () => {
    const semanaIgual = { nome: "preparar_semana", entrada: SEMANA_DO_PADRAO };
    const w = await mundo([() => ferramentas([endereco, semanaIgual])], {
      ofertas: 1,
      esperaDoResumoDaFilaMs: 0,
    });
    expect(await falar(w, "Quero configurar")).toEqual([ABERTURA, Q("contato")]);
    expect(await falar(w, "Rua X, 10")).toEqual([
      expect.stringContaining("Rua X"),
      TEXTO_HA_MAIS_PEDIDOS,
    ]);
    const depois = await falar(w, "sim");
    expect(depois).not.toContain(TEXTO_PEDIDO_SEM_RESUMO);
    // Correção 4 (achado 3): a fila que acabou só em nada_muda avisa antes da próxima pergunta.
    expect(depois).toEqual([
      expect.any(String),
      "Esse já é o horário de funcionamento. Nada muda.",
      Q("politicas"),
    ]);
  });

  it("EL-R6 o pagamento na frente e o mesmo pagamento logo depois: um resumo só, sem 'há mais' (o igual é repetido, não fila)", async () => {
    const w = await mundo([() => ferramentas([pagamento(), pagamento()])], {
      ofertas: 1,
      esperaDoResumoDaFilaMs: 0,
    });
    expect(await falar(w, "Quero configurar")).toEqual([ABERTURA, Q("contato")]);
    expect(await falar(w, "aceito Pix e cartão")).toEqual([expect.stringContaining(PAGAMENTO)]);
    expect(await acoesAbertas(w)).toBe(1);
    expect((await acaoAberta(w))?.fila).toEqual(FILA_VAZIA);
    expect(await falar(w, "sim")).toEqual([expect.any(String), Q("politicas")]);
  });

  it("EL-R7 (B1) sem entrevista iniciada, 'Quero configurar' com um resumo aberto: o aviso do descarte sai antes do convite", async () => {
    const c = await cenaDono(a);
    const semIniciar = await montarLacoDono(a, [preparaAtendenteBia], {
      cena: c,
      entrevista: entrevistaDe(),
      linkDeComecar: LINK,
    });
    expect(await falar(semIniciar, "muda a atendente para Bia, formal")).toHaveLength(1);
    expect(await acoesAbertas(semIniciar)).toBe(1);
    expect(await falar(semIniciar, "Quero configurar")).toEqual([
      TEXTO_RESUMO_ANTERIOR_DESCARTADO,
      textoDoConvite(LINK),
    ]);
    expect(await acoesAbertas(semIniciar)).toBe(0);
  });

  it("EL-R5 a fila com outra recusa (trecho que não existe) avisa de pedido sem resumo", async () => {
    const w = await mundo([() => ferramentas([endereco, trechoQueNaoExiste])], {
      ofertas: 1,
      esperaDoResumoDaFilaMs: 0,
    });
    expect(await falar(w, "Quero configurar")).toEqual([ABERTURA, Q("contato")]);
    expect(await falar(w, "Rua X, 10, e troca o Pix")).toEqual([
      expect.stringContaining("Rua X"),
      TEXTO_HA_MAIS_PEDIDOS,
    ]);
    expect(await falar(w, "sim")).toEqual([
      expect.any(String),
      TEXTO_PEDIDO_SEM_RESUMO,
      Q("politicas"),
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// O preço na janela (3.2, revisão 1, achado 5): as mensagens do dono desde a última confirmada,
// as 10 últimas, só na preparação; a fila leva a janela junto.
// ---------------------------------------------------------------------------------------------

describe("EL preço na janela (R18)", () => {
  const preparaCorte40 = () =>
    ferramenta("preparar_servicos_iniciais", {
      servicos: [{ nome: "Corte", duracao_min: 40, tipo: "fixo", valor_escrito_pelo_dono: "50" }],
      profissionais: [],
    });
  /** Até o "sim" do nome: a última ação confirmada é a da atendente; o próximo assunto é o serviço. */
  async function atendenteConfirmada(w: MundoLacoDono): Promise<void> {
    expect(await falar(w, "Quero configurar")).toEqual([ABERTURA, Q("nome")]);
    expect(await falar(w, "Ana, informal")).toHaveLength(1);
    expect((await falar(w, "sim"))[1]).toBe(Q("servicos"));
  }

  it("EL50 'corte 50' no turno 1 (a IA pergunta o tempo) e '40 minutos' no turno 2: aceita 5000 e 40 min, sem (sugestão)", async () => {
    const w = await mundo([preparaAtendente, texto("Quanto tempo leva o corte?"), preparaCorte40], {
      vazia: true,
    });
    await atendenteConfirmada(w);
    expect(await falar(w, "corte 50")).toEqual(["Quanto tempo leva o corte?"]);

    const resumo = await falar(w, "40 minutos");
    expect(resumo[0]).toContain("Corte: 40 min, R$ 50,00.");
    expect(resumo[0]).not.toContain("(sugestão)");
    expect(await acoesAbertas(w)).toBe(1);
    expect((await falar(w, "sim"))[0]).toContain("Corte");
    expect(
      await contar(
        a,
        w.c.empresa,
        "servicos",
        "nome = 'Corte' AND preco_centavos = 5000 AND duracao_min = 40",
      ),
    ).toBe(1);
  });

  it("EL51 o 50 antes da última ação confirmada, e a lista depois dela sem o número: recusa", async () => {
    const w = await mundo(
      [
        texto("Anotei o preço do corte."),
        preparaAtendente,
        preparaCorte40,
        texto("Qual o preço do corte?"),
      ],
      { vazia: true },
    );
    expect(await falar(w, "Quero configurar")).toEqual([ABERTURA, Q("nome")]);
    expect(await falar(w, "corte 50, e a Ana é informal")).toEqual(["Anotei o preço do corte."]);
    expect(await falar(w, "Ana, informal")).toHaveLength(1);
    expect((await falar(w, "sim"))[1]).toBe(Q("servicos"));

    expect(await falar(w, "40 minutos")).toEqual(["Qual o preço do corte?"]);
    expect(await acoesAbertas(w)).toBe(0);
  });

  it("EL52 o 50 só na fala da secretária: recusa", async () => {
    const w = await mundo(
      [
        preparaAtendente,
        texto("Você quer que o corte custe 50 reais?"),
        preparaCorte40,
        texto("Qual o preço do corte?"),
      ],
      { vazia: true },
    );
    await atendenteConfirmada(w);
    expect(await falar(w, "corte")).toEqual(["Você quer que o corte custe 50 reais?"]);

    expect(await falar(w, "40 minutos")).toEqual(["Qual o preço do corte?"]);
    expect(await acoesAbertas(w)).toBe(0);
  });

  it("EL53 onze mensagens do dono: o 50 da 1ª some da janela de 10 e recusa; o da 2ª entra e aceita", async () => {
    const fillers = (n: number) => Array.from({ length: n }, () => texto("Ok."));
    // 1ª mensagem com o 50; 11ª com a duração e o pedido.
    const recusa = await mundo(
      [preparaAtendente, ...fillers(10), preparaCorte40, texto("Qual o preço do corte?")],
      { vazia: true },
    );
    await atendenteConfirmada(recusa);
    expect(await falar(recusa, "corte 50")).toEqual(["Ok."]);
    for (let i = 2; i <= 10; i += 1) {
      expect(await falar(recusa, `oi ${i}`)).toEqual(["Ok."]);
    }
    expect(await falar(recusa, "40 minutos")).toEqual(["Qual o preço do corte?"]);
    expect(await acoesAbertas(recusa)).toBe(0);

    // O 50 na 2ª mensagem: a janela de 10 (2ª a 11ª) o inclui.
    const aceita = await mundo([preparaAtendente, ...fillers(10), preparaCorte40], { vazia: true });
    await atendenteConfirmada(aceita);
    expect(await falar(aceita, "oi 1")).toEqual(["Ok."]);
    expect(await falar(aceita, "corte 50")).toEqual(["Ok."]);
    for (let i = 3; i <= 10; i += 1) {
      expect(await falar(aceita, `oi ${i}`)).toEqual(["Ok."]);
    }
    const resumo = await falar(aceita, "40 minutos");
    expect(resumo[0]).toContain("Corte: 40 min, R$ 50,00.");
    expect(await acoesAbertas(aceita)).toBe(1);
  });

  it("EL54 dois pedidos na fila, o segundo com o preço de uma mensagem anterior: vira resumo depois do primeiro 'sim'", async () => {
    const trio = () =>
      ferramentas([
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
          nome: "preparar_servicos_iniciais",
          entrada: {
            servicos: [
              { nome: "Barba", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "35" },
            ],
            profissionais: [],
          },
        },
      ]);
    // A espera da fila é zero: o "sim" do pedido da fila conta logo depois do resumo.
    const w = await mundo([preparaAtendente, texto("Anotado."), trio], {
      vazia: true,
      esperaDoResumoDaFilaMs: 0,
    });
    await atendenteConfirmada(w);
    expect(await falar(w, "barba 35")).toEqual(["Anotado."]);

    const primeiro = await falar(w, "sobrancelha 15, e a barba também");
    expect(primeiro).toEqual([expect.stringContaining("Sobrancelha"), TEXTO_HA_MAIS_PEDIDOS]);

    const depois = await falar(w, "sim");
    expect(depois).toEqual([
      expect.stringContaining("Serviço novo: Sobrancelha."),
      expect.stringContaining("Barba"),
    ]);
    expect(await acoesAbertas(w)).toBe(1);
    expect((await falar(w, "sim"))[0]).toContain("Serviço novo: Barba.");
    expect(
      await contar(a, w.c.empresa, "servicos", "nome = 'Barba' AND preco_centavos = 3500"),
    ).toBe(1);
  });

  it("EL55 três pedidos na fila: a janela segue com o terceiro depois do sim do segundo", async () => {
    const trio = () =>
      ferramentas([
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
          nome: "preparar_servicos_iniciais",
          entrada: {
            servicos: [
              { nome: "Barba", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "35" },
            ],
            profissionais: [],
          },
        },
        {
          nome: "preparar_servicos_iniciais",
          entrada: {
            servicos: [
              { nome: "Corte", duracao_min: 30, tipo: "fixo", valor_escrito_pelo_dono: "60" },
            ],
            profissionais: [],
          },
        },
      ]);
    const w = await mundo([preparaAtendente, texto("Anotado."), texto("Anotado, de novo."), trio], {
      vazia: true,
      esperaDoResumoDaFilaMs: 0,
    });
    await atendenteConfirmada(w);
    expect(await falar(w, "barba 35")).toEqual(["Anotado."]);
    expect(await falar(w, "corte 60")).toEqual(["Anotado, de novo."]);

    expect(await falar(w, "sobrancelha 15, e os outros")).toEqual([
      expect.stringContaining("Sobrancelha"),
      TEXTO_HA_MAIS_PEDIDOS,
    ]);
    expect(await falar(w, "sim")).toEqual([
      expect.stringContaining("Serviço novo: Sobrancelha."),
      expect.stringContaining("Barba"),
      TEXTO_HA_MAIS_PEDIDOS,
    ]);
    expect(await falar(w, "sim")).toEqual([
      expect.stringContaining("Serviço novo: Barba."),
      expect.stringContaining("Corte"),
    ]);
    expect(await falar(w, "sim")).toEqual([
      expect.stringContaining("Serviço novo: Corte."),
      Q("horarios"),
    ]);
    expect(
      await contar(a, w.c.empresa, "servicos", "nome = 'Corte' AND preco_centavos = 6000"),
    ).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------
// O custo da entrevista no turno do laço (3.5, revisão 1, achado 6): a chamada da entrevista sai
// do teto comum e soma no teto dela, com o valor exato da conta do módulo de preços.
// ---------------------------------------------------------------------------------------------

describe("EL custo da entrevista no turno (M8)", () => {
  const CAMBIO = lerConfigSecretaria({}).cambioCentavosPorDolar;
  const microDe = (uso: UsoModelo): bigint =>
    microcentavosDeNano(custoNanoUsd(MODELO_HAIKU, uso), CAMBIO);
  /** Entrada grande (acima de 100 mil tokens, a faixa mais cara): cerca de 60 milhões de microcentavos. */
  const USO_GRANDE: UsoModelo = { ...USO_ZERO, entrada: 220_000 };

  it("EL56 a chamada feita na entrevista soma, com o valor exato, no custo da entrevista; fora dela, zero", async () => {
    const w = await mundo([texto("Qual o nome da atendente?", { uso: USO_PEQUENO })], {
      vazia: true,
    });
    await falar(w, "Quero configurar");
    expect(await falar(w, "oi")).toEqual(["Qual o nome da atendente?"]);
    const esperado = microDe(USO_PEQUENO);
    expect(esperado).toBeGreaterThan(0n);
    expect(await entrevistaDe().custoDaEntrevista(w.c.empresa)).toBe(esperado);
    expect(await entrevistaDe().custoNaConversa(w.c.empresa, (await w.conversa()).id)).toBe(
      esperado,
    );

    // Sem entrevista iniciada, a mesma chamada não entra no custo da entrevista.
    const c = await cenaDono(a);
    const fora = await montarLacoDono(a, [texto("Olá.", { uso: USO_PEQUENO })], {
      cena: c,
      entrevista: entrevistaDe(),
      linkDeComecar: LINK,
    });
    expect(await falar(fora, "oi")).toEqual(["Olá."]);
    expect(await entrevistaDe().custoDaEntrevista(c.empresa)).toBe(0n);
  });

  it("EL57 duas chamadas na entrevista no mesmo turno: a entrevista não conta no teto comum, então a 2ª chamada não corta", async () => {
    // 1ª chamada: uma ferramenta que falha (nome inválido), com o uso grande; 2ª: o texto.
    const w = await mundo(
      [
        ferramentas(
          [{ nome: "preparar_atendente", entrada: { nome: "x".repeat(200), tom: "informal" } }],
          {
            uso: USO_GRANDE,
          },
        ),
        texto("Pode repetir o nome da atendente?", { uso: USO_PEQUENO }),
      ],
      { vazia: true },
    );
    expect(await falar(w, "Quero configurar")).toEqual([ABERTURA, Q("nome")]);
    expect(await falar(w, "Ana, informal")).toEqual(["Pode repetir o nome da atendente?"]);

    const grande = microDe(USO_GRANDE);
    const total = grande + microDe(USO_PEQUENO);
    expect(grande).toBeGreaterThan(50_000_000n);
    expect(total).toBeLessThan(300_000_000n);
    expect(await entrevistaDe().custoDaEntrevista(w.c.empresa)).toBe(total);
    expect(await ligadaNoBanco(w)).toBe(false);
  });
});

describe("EL custo da entrevista perto do teto comum (M8)", () => {
  it("EL58 a parte comum (49,5 milhões de microcentavos, antes da entrevista) e duas chamadas na entrevista: a 2ª não corta", async () => {
    const CAMBIO = lerConfigSecretaria({}).cambioCentavosPorDolar;
    const microDe = (uso: UsoModelo): bigint =>
      microcentavosDeNano(custoNanoUsd(MODELO_HAIKU, uso), CAMBIO);
    // Comum: 180 mil tokens de entrada, a faixa acima de 100 mil. Entrevista: 20 mil tokens na 1ª chamada.
    const USO_COMUM: UsoModelo = { ...USO_ZERO, entrada: 180_000 };
    const USO_ENTREVISTA: UsoModelo = { ...USO_ZERO, entrada: 20_000 };
    const comum = microDe(USO_COMUM);
    expect(comum).toBeLessThan(50_000_000n);
    expect(comum).toBeGreaterThan(49_000_000n);

    const c = await cenaDono(a);
    const ent = entrevistaDe();
    const w = await montarLacoDono(
      a,
      [
        texto("Olá.", { uso: USO_COMUM }),
        ferramentas(
          [{ nome: "preparar_atendente", entrada: { nome: "x".repeat(200), tom: "informal" } }],
          {
            uso: USO_ENTREVISTA,
          },
        ),
        texto("Pode repetir?", { uso: USO_PEQUENO }),
      ],
      { cena: c, entrevista: ent, linkDeComecar: LINK },
    );
    // Antes de a entrevista começar, a conversa é normal: essa chamada é da parte comum.
    expect(await falar(w, "oi")).toEqual(["Olá."]);
    await ent.iniciar(c.empresa, c.conta, RAMO);

    expect(await falar(w, "oi de novo")).toEqual(["Pode repetir?"]);
    expect(await ent.custoDaEntrevista(c.empresa)).toBe(
      microDe(USO_ENTREVISTA) + microDe(USO_PEQUENO),
    );
  });
});

// ---------------------------------------------------------------------------------------------
// Qual assunto fica resolvido (revisão 1, achado 7)
// ---------------------------------------------------------------------------------------------

describe("EL qual assunto fica resolvido", () => {
  it("EL59 dois 'pular' seguidos: o segundo, escrito antes da pergunta seguinte, repete a pergunta que o dono ainda não viu (não pula um assunto)", async () => {
    const c = await cenaDono(a);
    const ent = entrevistaDe();
    await ent.iniciar(c.empresa, c.conta, RAMO);
    await ent.marcarOferta(c.empresa, c.conta, 0);
    // O segundo "pular" chega enquanto o primeiro turno tem a vez: fica gravado antes da pergunta de politicas.
    const ponte: { w: MundoLacoDono | null; feito: boolean } = { w: null, feito: false };
    const comGancho: EntrevistaConfig = {
      ...ent,
      resolver: async (empresaId, atorId, bloco) => {
        const resolveu = await ent.resolver(empresaId, atorId, bloco);
        if (bloco === "contato" && !ponte.feito && ponte.w !== null) {
          ponte.feito = true;
          expect(await ponte.w.enviar("pular")).toMatchObject({ situacao: "na_fila" });
        }
        return resolveu;
      },
    };
    const w = await montarLacoDono(a, [texto("Não deveria chamar o modelo.")], {
      cena: c,
      entrevista: comGancho,
      linkDeComecar: LINK,
      esperaDoResumoDaFilaMs: 0,
    });
    ponte.w = w;

    expect(await falar(w, "Quero configurar")).toEqual([ABERTURA, Q("contato")]);
    expect(await falar(w, "pular")).toEqual([Q("politicas"), Q("politicas")]);
    expect((await lerEntrevista(w))?.resolvidos).toContain("contato");
    expect((await lerEntrevista(w))?.resolvidos).not.toContain("politicas");
    expect(w.modelo.pedidos).toHaveLength(0);
  });

  it("EL60 a mudança de nome da atendente não resolve a pergunta do endereço (só o endereço resolve o contato)", async () => {
    const w = await mundo([ferramenta("preparar_atendente", { nome: "Bia", tom: "informal" })], {
      ofertas: 1,
      esperaDoResumoDaFilaMs: 0,
    });
    expect(await falar(w, "Quero configurar")).toEqual([ABERTURA, Q("contato")]);
    expect(await falar(w, "Muda o nome da atendente para Bia")).toHaveLength(1);
    // O "sim" confirma a troca de nome, e a pergunta do endereço continua de pé.
    expect(await falar(w, "sim")).toEqual([expect.any(String), Q("contato")]);
    expect((await lerEntrevista(w))?.resolvidos).not.toContain("contato");
  });

  it("EL61 a pergunta mais recente antes do resumo é a que vale: o endereço resolve o contato, mesmo com a pergunta de serviços lá no início", async () => {
    const w = await mundo(
      [
        preparaAtendente,
        preparaServicos,
        preparaSemana,
        preparaEquipe,
        () => ferramenta("preparar_atendente", { endereco: "Rua X, 10" }),
      ],
      { vazia: true, ofertas: 1, esperaDoResumoDaFilaMs: 0 },
    );
    expect(await falar(w, "Quero configurar")).toEqual([ABERTURA, Q("nome")]);
    await falar(w, "Ana, informal");
    expect((await falar(w, "sim"))[1]).toBe(Q("servicos"));
    await falar(w, "corte 50, barba 35, os dois 75 e sobrancelha 15");
    expect((await falar(w, "sim"))[1]).toBe(Q("horarios"));
    await falar(w, "seg a sex 9 às 19 e sáb 9 às 14");
    expect((await falar(w, "sim"))[1]).toBe(Q("equipe"));
    await falar(w, "a Ju faz tudo");
    expect((await falar(w, "sim"))[1]).toBe(Q("contato"));

    expect(await falar(w, "Rua X, 10")).toHaveLength(1);
    // O sim grava o endereço (resolve o contato) e o próximo assunto é a política.
    expect(await falar(w, "sim")).toEqual([expect.any(String), Q("politicas")]);
    expect((await lerEntrevista(w))?.resolvidos).toContain("contato");
  });
});

// ---------------------------------------------------------------------------------------------
// Ramos do "sim" e do "não" (revisão 1, achado 8)
// ---------------------------------------------------------------------------------------------

describe("EL ramos do sim e do não na configuração", () => {
  it("EL62 o 'sim' que falha (o serviço já existe quando o sim chega) ainda segue a entrevista: o aviso e a próxima pergunta", async () => {
    const w = await mundo([preparaAtendente, preparaServicos], {
      vazia: true,
      esperaDoResumoDaFilaMs: 0,
    });
    await falar(w, "Quero configurar");
    await falar(w, "Ana, informal");
    expect((await falar(w, "sim"))[1]).toBe(Q("servicos"));
    expect(await falar(w, "corte 50, barba 35, os dois 75 e sobrancelha 15")).toHaveLength(1);
    // O painel cadastra o Corte antes do sim: o sim não grava (falha), mas a entrevista segue.
    await semearServico(a, w.c.empresa, { nome: "Corte", precoCentavos: 5000 });
    const falhou = await falar(w, "sim");
    expect(falhou).toHaveLength(2);
    expect(falhou[1]).toBe(Q("horarios"));
    expect(await acoesAbertas(w)).toBe(0);
  });

  it("EL63 o pedido da fila é preparado de novo depois do 'sim' de ligar: a ferramenta da preparação não vale mais, e o pedido vai sem resumo", async () => {
    const c = await cenaDono(a);
    let w: MundoLacoDono | undefined;
    // A fila leva a Ju pelo código, como o modelo escreve (o código vem do painel da conversa).
    const duasCoisas = async () =>
      ferramentas([
        { nome: "preparar_ligacao", entrada: { ligar: true } },
        {
          nome: "preparar_servicos_iniciais",
          entrada: {
            servicos: [
              { nome: "Escova", duracao_min: 20, tipo: "fixo", valor_escrito_pelo_dono: "25" },
            ],
            profissionais: [(await w?.cod("profissional", c.profissional)) ?? ""],
          },
        },
      ]);
    w = await montarLacoDono(a, [duasCoisas], {
      cena: c,
      entrevista: entrevistaDe(),
      linkDeComecar: LINK,
      esperaDoResumoDaFilaMs: 0,
    });
    await entrevistaDe().iniciar(c.empresa, c.conta, RAMO);
    await entrevistaDe().marcarOferta(c.empresa, c.conta, 0);
    expect(await falar(w, "liga a secretária e a escova é 25")).toEqual([
      expect.stringContaining("ligar"),
      TEXTO_HA_MAIS_PEDIDOS,
    ]);
    expect(await acoesAbertas(w)).toBe(1);

    const depois = await falar(w, "sim");
    expect(depois).toContain(TEXTO_PEDIDO_SEM_RESUMO);
    expect(depois.join("\n")).not.toContain("Escova");
    expect(await ligadaNoBanco(w)).toBe(true);
    expect(await acoesAbertas(w)).toBe(0);
  });

  it("EL64 'não' no resumo de DESLIGAR não é a recusa da oferta: vai ao modelo, como qualquer outra resposta", async () => {
    const w = await mundo([ferramenta("preparar_ligacao", { ligar: false }), texto("Certo.")], {
      ofertas: 0,
      esperaDoResumoDaFilaMs: 0,
    });
    // A secretária já está ligada (a linha da config nasce com o laço; ligar antes dela não conta).
    await forcarLigadaComoDono(a, w.c.empresa);
    expect(await falar(w, "desliga a secretária")).toHaveLength(1);
    expect(await acoesAbertas(w)).toBe(1);
    expect(await falar(w, "não")).toEqual(["Certo."]);
    expect(w.modelo.pedidos).toHaveLength(2);
    expect(await ligadaNoBanco(w)).toBe(true);
  });

  it("EL65 'não' no resumo de ligar com outro pedido na fila: o aviso da fila sai antes da pergunta seguinte", async () => {
    const c = await cenaDono(a);
    let w: MundoLacoDono | undefined;
    const duasCoisas = async () =>
      ferramentas([
        { nome: "preparar_ligacao", entrada: { ligar: true } },
        {
          nome: "preparar_servicos_iniciais",
          entrada: {
            servicos: [
              { nome: "Escova", duracao_min: 20, tipo: "fixo", valor_escrito_pelo_dono: "25" },
            ],
            profissionais: [(await w?.cod("profissional", c.profissional)) ?? ""],
          },
        },
      ]);
    w = await montarLacoDono(a, [duasCoisas], {
      cena: c,
      entrevista: entrevistaDe(),
      linkDeComecar: LINK,
      esperaDoResumoDaFilaMs: 0,
    });
    await entrevistaDe().iniciar(c.empresa, c.conta, RAMO);
    await entrevistaDe().marcarOferta(c.empresa, c.conta, 0);
    expect(await falar(w, "liga a secretária")).toEqual([
      expect.stringContaining("ligar"),
      TEXTO_HA_MAIS_PEDIDOS,
    ]);
    expect(await acoesAbertas(w)).toBe(1);

    expect(await falar(w, "não")).toEqual([TEXTO_FILA_DESCARTADA, Q("contato")]);
    expect(await acoesAbertas(w)).toBe(0);
  });
});
