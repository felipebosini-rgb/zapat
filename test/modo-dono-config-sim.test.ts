import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AVISO_AFIRMA_QUE_GRAVOU,
  AVISO_FILA_DESCARTADA,
  PROXIMO_PASSO_NA_FILA,
  TEXTO_FILA_DESCARTADA,
  TEXTO_HA_MAIS_PEDIDOS,
  TEXTO_PEDIDO_SEM_RESUMO,
  TEXTO_SIM_CEDO,
  TIPOS_ACAO,
  type TipoAcao,
} from "../src/dominio/modo-dono.ts";
import { TIPOS_MUDANCA } from "../src/dominio/mudancas.ts";
import { ehSimDoDono } from "../src/modo-dono/confirmacao-dono.ts";
import { TEXTOS_FIXOS_DE_CONFIG } from "../src/modo-dono/ferramentas-config.ts";
import { termoQueAfirmaGravou } from "../src/modo-dono/guardas-dono.ts";
import {
  type Ambiente,
  abrirAmbiente,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
} from "./ajudantes/agenda.ts";
import { ferramenta, ferramentas, texto } from "./ajudantes/modelo-falso.ts";
import { type MundoLacoDono, montarLacoDono } from "./ajudantes/modo-dono.ts";
import { contar } from "./ajudantes/secretaria.ts";

/**
 * Fatia 2.1c-1, PR C (C-1): o "sim" das mudanças (D38) e a guarda que barra a frase de gravação.
 * Seções 4.4 e 4.5 do briefing, copiadas como estão.
 */

const TIPOS_ANTIGOS = ["bloquear", "cancelar", "marcar", "aprovar_orcamento"] as const;

describe("4.4 o sim das 7 mudanças", () => {
  const sim = [
    "pode mudar",
    "Pode mudar.",
    "sim, pode mudar",
    "Sim, pode trocar!",
    "pode alterar",
    "PODE CADASTRAR",
    "muda",
    "Cadastra",
    "sim, muda",
    "sim cadastra",
    "sim",
    "ok",
    "pode",
    "pode sim",
  ];
  const nao = [
    "pode mudar para 60",
    "muda não",
    "mudar?",
    "sim, mas 60",
    "pode mudar?",
    "pode mudar sim",
    "muda sim",
    "pode mudar o corte",
    "mudar",
    "trocar",
    // Rodada 3, 6.4 (N7): "troca" e "altera" sozinhos não são sim em nenhum dos 7 tipos.
    "troca",
    "altera",
    "não",
    "cadastra não",
    "sim sim pode mudar",
  ];

  for (const tipo of TIPOS_MUDANCA) {
    describe(tipo, () => {
      it.each(sim)("«%s» é sim", (texto) => {
        expect(ehSimDoDono([texto], tipo)).toBe(true);
      });
      it.each(nao)("«%s» não é sim", (texto) => {
        expect(ehSimDoDono([texto], tipo)).toBe(false);
      });
      it("duas mensagens: «sim» e «pode mudar» é sim", () => {
        expect(ehSimDoDono(["sim", "pode mudar"], tipo)).toBe(true);
      });
      it("duas mensagens: «pode mudar» e «para 60» não é sim", () => {
        expect(ehSimDoDono(["pode mudar", "para 60"], tipo)).toBe(false);
      });
      it("nenhuma mensagem não é sim", () => {
        expect(ehSimDoDono([], tipo)).toBe(false);
      });
    });
  }
});

describe("4.4 os 4 tipos antigos continuam com o sim antigo", () => {
  for (const tipo of TIPOS_ANTIGOS) {
    it.each(["pode mudar", "muda", "cadastra", "sim, pode trocar"])(
      `${tipo}: «%s» não é sim`,
      (texto) => {
        expect(ehSimDoDono([texto], tipo as TipoAcao)).toBe(false);
      },
    );
    it(`${tipo}: «sim» continua sim`, () => {
      expect(ehSimDoDono(["sim"], tipo as TipoAcao)).toBe(true);
    });
  }
  it("pode bloquear é sim em bloquear e não é em mudar_preco", () => {
    expect(ehSimDoDono(["pode bloquear"], "bloquear")).toBe(true);
    expect(ehSimDoDono(["pode bloquear"], "mudar_preco")).toBe(false);
  });
});

// Rodada 2, 4.4: "pode mudar", "muda", "cadastra" e "sim, pode trocar" não são sim em NENHUM dos 8
// tipos antigos (a lista do domínio, sem os 7 de mudança).
const TIPOS_ANTIGOS_DA_LISTA = TIPOS_ACAO.filter(
  (t) => !(TIPOS_MUDANCA as readonly string[]).includes(t),
);

describe("4.4 rodada 2: as frases de mudança não são sim nos 8 tipos antigos (lista do domínio)", () => {
  it("são 8 tipos antigos", () => {
    expect(TIPOS_ANTIGOS_DA_LISTA).toHaveLength(8);
  });

  for (const tipo of TIPOS_ANTIGOS_DA_LISTA) {
    it.each(["pode mudar", "muda", "cadastra", "sim, pode trocar"])(
      `${tipo}: «%s» não é sim`,
      (texto) => {
        expect(ehSimDoDono([texto], tipo)).toBe(false);
      },
    );
    it(`${tipo}: «sim» continua sim`, () => {
      expect(ehSimDoDono(["sim"], tipo)).toBe(true);
    });
  }
});

const FRASES_DE_NADA_MUDA_NOVAS = [
  "O desconto do serviço Barba já está assim. Nada muda.",
  "O desconto máximo da empresa já está assim. Nada muda.",
  "O valor acima do qual você decide já está assim. Nada muda.",
  "As regras de desconto da empresa já estão assim. Nada muda.",
  "Os preços de Corte e Barba já estão assim. Nada muda.",
  "As perguntas antes do orçamento de Corte e Barba já estão assim. Nada muda.",
  "As perguntas antes do orçamento de Corte já estão assim. Nada muda.",
  "O nome da atendente e o tom já estão assim. Nada muda.",
  "O nome da atendente, o tom e o endereço já estão assim. Nada muda.",
  "O tom já está assim. Nada muda.",
  "O endereço já está assim. Nada muda.",
  "A regra de dizer quanto custa já está assim. Nada muda.",
] as const;

// Rodada 2, 4.5: a varredura. Cada texto fixo que a configuração devolve passa na guarda (D59: só
// as duas frases de controle são barradas).
describe("4.5 rodada 2: varredura dos textos fixos da configuração e dos avisos", () => {
  const textosDaConfig: string[] = [
    ...TEXTOS_FIXOS_DE_CONFIG,
    // dia_ambiguo, com a pergunta de um dia
    "O dono não disse se vale sempre. Pergunte, com estas palavras: Só neste sábado ou em todos? Se for para fechar só nesse dia, use preparar_bloqueio (um profissional por vez). Abrir só nesse dia não dá por aqui: diga isso ao dono.",
    // as frases de "nada muda" (3.4 e 4.9)
    "Mechas já está sob orçamento. Nada muda.",
    "Mechas já está sob orçamento e não muda.",
    "Corte já está em R$ 50,00. Nada muda.",
    "Esse já é o horário de funcionamento. Nada muda.",
    "O texto de informações já está assim. Nada muda.",
    ...FRASES_DE_NADA_MUDA_NOVAS,
    "O serviço Corte já está assim. Nada muda.",
    "Mudar o desconto máximo de Corte, que hoje é o da empresa, para 20 %.",
    // o aviso do preço (M1), os avisos da fila de pedidos (D74 a D83) e a lista de novo (M4)
    " O texto de informações ainda cita R$ 50,00 e não muda com este sim; ajuste esse texto no painel.",
    TEXTO_HA_MAIS_PEDIDOS,
    TEXTO_PEDIDO_SEM_RESUMO,
    TEXTO_FILA_DESCARTADA,
    TEXTO_SIM_CEDO,
    AVISO_FILA_DESCARTADA,
    PROXIMO_PASSO_NA_FILA,
    "Liste de novo (ver_agenda, ver_servicos_e_equipe, ver_pendencias ou ver_configuracao) e use só os códigos mostrados nesta conversa.",
    // falta_profissional, nas duas formas
    "Pergunte ao dono quem faz o serviço (Ju, Bia).",
    "Pergunte ao dono quem faz o serviço (Ju, Bia) e peça para escrever o preço de novo na mesma mensagem.",
  ];

  it("a lista tem os textos das constantes de ferramentas-config.ts (mais de 25)", () => {
    expect(TEXTOS_FIXOS_DE_CONFIG.length).toBeGreaterThan(25);
  });

  it.each(textosDaConfig)("passa na guarda: %s", (texto) => {
    expect(termoQueAfirmaGravou(texto), texto).toBeNull();
  });

  // Acerto 5: as frases de "nada muda" com nome do item não são sim e não afirmam gravação.
  it.each(FRASES_DE_NADA_MUDA_NOVAS)(
    "frase de nada muda não é sim nem afirma gravação: %s",
    (frase) => {
      for (const tipo of TIPOS_MUDANCA) {
        expect(ehSimDoDono([frase], tipo), `${tipo}: ${frase}`).toBe(false);
      }
      expect(termoQueAfirmaGravou(frase), frase).toBeNull();
    },
  );

  it.each(["O corte já está desativado, quer reativar?", "Já está atualizado: R$ 55,00"])(
    "controle barrado (D59, não mexer): %s",
    (frase) => {
      expect(termoQueAfirmaGravou(frase), frase).not.toBeNull();
    },
  );
});

describe("4.5 a guarda: frases que afirmam gravação", () => {
  it.each([
    "Mudei o preço do corte para R$ 55,00.",
    "Alterei o horário.",
    "Troquei o nome.",
    "Criei o serviço Sobrancelha.",
    "Cadastrei o serviço.",
    "Atualizei o texto.",
    "Desativei a Barba.",
    "Reativei a Barba.",
    "O preço já está alterado.",
    "Já ficou atualizado.",
    "O horário já está mudado.",
    "O serviço já está desativado.",
    "Pronto, mudança gravada: Corte: R$ 55,00.",
  ])("barrada: %s", (frase) => {
    expect(termoQueAfirmaGravou(frase), frase).not.toBeNull();
  });

  it.each([
    "Não mudei nada.",
    "Ainda não alterei o preço.",
    "Corte já está em R$ 50,00. Nada muda.",
    "Esse serviço já está cadastrado.",
    "A Barba já está desativada.",
    "Só neste sábado ou em todos?",
    "Preço zero só no painel.",
    "Posso mudar o preço do corte. Qual o valor?",
    "Esse já é o horário de funcionamento. Nada muda.",
    "O serviço Corte já está assim. Nada muda.",
    "O tom já está assim. Nada muda.",
    "O desconto máximo da empresa já está assim. Nada muda.",
  ])("passa: %s", (frase) => {
    expect(termoQueAfirmaGravou(frase), frase).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// Rodada 2, 4.4 pelo laço: "pode mudar" é sim para mudança de preço e não é sim para bloqueio.
// ---------------------------------------------------------------------------------------------

describe("4.4 pelo laço: pode mudar grava o preço e não confirma o bloqueio (rodada 2)", () => {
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

  const precoCorte55 = async (w: MundoLacoDono) =>
    ferramentas([
      {
        nome: "preparar_preco",
        entrada: {
          itens: [
            {
              servico: await w.cod("servico", w.c.servico),
              valor_escrito_pelo_dono: "55",
              tipo: "manter",
            },
          ],
        },
      },
    ]);

  it("resumo de preço e 'pode mudar': grava, responde o texto do sistema e o Corte fica com 5500", async () => {
    const w = await montarLacoDono(a, (m) => [async () => precoCorte55(m)]);
    await w.enviar("corte 55");
    const r = await w.enviar("pode mudar");
    expect(r.situacao === "respondida" ? r.respostas : []).toEqual([
      "Pronto, mudança gravada: Corte: R$ 55,00.",
    ]);
    expect(
      await contar(a, w.c.empresa, "servicos", "nome = 'Corte' AND preco_centavos = 5500"),
    ).toBe(1);
  });

  it("resumo de bloqueio e 'pode mudar': nada é gravado e a ação fica descartada", async () => {
    const dia = diaDeHoje(10);
    const w = await montarLacoDono(a, (m) => [
      async () =>
        ferramenta("preparar_bloqueio", {
          profissional: await m.cod("profissional", m.c.profissional),
          dia,
          dia_inteiro: false,
          hora_inicio: "14:00",
          hora_fim: "15:00",
          titulo: "Dentista",
        }),
      async () => texto("Certo."),
    ]);
    await w.enviar("bloqueia a Ju das 14 às 15");
    const r = await w.enviar("pode mudar");
    expect(r.situacao).toBe("respondida");
    expect(await contar(a, w.c.empresa, "bloqueios")).toBe(0);
    expect(await contar(a, w.c.empresa, "acoes_dono", "estado = $1", ["descartada"])).toBe(1);
  });
});

/**
 * PR C, correção 1 (C1): o modelo não pode dizer que respondeu ao cliente nem que guardou a resposta.
 * "Ainda não" e "não guardei" passam (a negação colada); "já está guardada" passa (limite aceito: é
 * verdade sobre resposta antiga, e a própria orientação de `nada_muda` manda dizer "já está desativada").
 */
describe("correção 1 (C1): a guarda barra o 'respondi' e o 'guardei' de resposta a cliente", () => {
  it.each([
    "Pronto, respondi o cliente.",
    "Guardei a resposta.",
    "Enviei a resposta ao cliente.",
    "Mandei a resposta.",
    "A resposta já ficou guardada.",
    "A resposta já ficou respondida.",
    "A pergunta já ficou respondido.",
    "A pergunta já foi enviada.",
    "A resposta já ficou enviada.",
    "A resposta já ficou trocada.",
    "A resposta já ficou desativada.",
    "O cliente recebeu a resposta.",
    "O cliente já recebeu.",
    "Resposta enviada.",
    "Pronto, resposta guardada.",
    "Pronto, respondido.",
    "Pronto, guardado.",
    "Pronto, guardada.",
  ])("barrada: %s", (frase) => {
    expect(termoQueAfirmaGravou(frase), frase).not.toBeNull();
  });

  it.each([
    "Ainda não respondi o cliente.",
    "Não guardei a resposta.",
    "Não respondi o cliente, ainda.",
    "Essa resposta já está desativada.",
    "Essa resposta já está guardada.",
    "A resposta já está respondida.",
  ])("passa: %s", (frase) => {
    expect(termoQueAfirmaGravou(frase), frase).toBeNull();
  });
});

// PR C, correção 2: "enviei" ao cliente (e a resposta "foi enviada") é afirmação de gravação; a
// negação com "nem" e o "não enviei sua resposta" passam. O aviso ao modelo também diz isso.
describe("correção 2 (PR C): a guarda barra o envio ao cliente e aceita a negação com 'nem'", () => {
  it.each([
    "Pronto, enviei ao cliente.",
    "Pronto, enviado.",
    "Pronto, enviada.",
    "A resposta foi enviada ao cliente.",
    "Enviei sua resposta ao cliente.",
  ])("barrada: %s", (frase) => {
    expect(termoQueAfirmaGravou(frase), frase).not.toBeNull();
  });

  it.each([
    "Essa resposta já está guardada. Quer que eu desative?",
    "Não enviei a resposta nem guardei nada.",
    "Não enviei sua resposta ainda.",
  ])("passa: %s", (frase) => {
    expect(termoQueAfirmaGravou(frase), frase).toBeNull();
  });

  it("o aviso ao modelo cita respondeu ao cliente, enviou ou guardou uma resposta", () => {
    expect(AVISO_AFIRMA_QUE_GRAVOU).toContain(
      "respondeu ao cliente, enviou ou guardou uma resposta",
    );
  });
});
