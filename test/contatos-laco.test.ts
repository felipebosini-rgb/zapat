import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Respostas } from "../src/db/respostas.ts";
import type { ResultadoReceber } from "../src/secretaria/canal.ts";
import { diaPorExtenso, TEXTO_SEM_CONTATO } from "../src/secretaria/cobranca.ts";
import type { PedidoModelo } from "../src/secretaria/modelo.ts";
import { diaUtil } from "../suite/datas.ts";
import { executarRoteiro } from "../suite/executor.ts";
import { ROTEIROS_PAGAMENTO } from "../suite/roteiros-pagamento/index.ts";
import type { Roteiro, Variante } from "../suite/tipos.ts";
import {
  type Ambiente,
  abrirAmbiente,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import {
  montarConversa,
  reservaDoHorario,
  roteiroDaReserva,
} from "./ajudantes/cobranca-conversa.ts";
import {
  criarModeloFalso,
  ferramenta,
  ferramentas,
  type Passo,
  texto,
  ultimoResultado,
} from "./ajudantes/modelo-falso.ts";
import { contaDeDono } from "./ajudantes/orcamentos.ts";
import { type Mundo, mundoPagamento } from "./ajudantes/pagamento.ts";
import { respostasDe, semearResposta } from "./ajudantes/respostas.ts";
import { secretariaDe } from "./ajudantes/secretaria.ts";

const VARIANTE: Variante = { modo: "so_haiku", esforco: null, aviso: "system" };

/**
 * A barrada `contato_do_modelo` na conversa (B1, "Barrar" de 25/12/2026): o aviso ao modelo, a segunda
 * barrada que vira texto pronto (sem chamar o dono, com a linha do link se há reserva), a chave que o
 * próprio cliente escreveu (continua barrada), a chave das informações da empresa (passa), o log sem o
 * contato, e a pergunta ao dono com chave aleatória (recusada). Modelo falso e banco de verdade.
 */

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

const DIA = diaDeHoje(5);
const HORA = "15:00";
const LINK = (referencia: string) => `https://painel.teste.exemplo/pagamento/${referencia}`;
const AVISO_DO_CONTATO = "Sua resposta foi barrada: ela traz uma chave Pix";

/** A conversa do cliente (o id que `receber` devolve), ou "" se a mensagem não virou conversa. */
function conversaDo(r: ResultadoReceber): string {
  return "conversaId" in r ? r.conversaId : "";
}

/** O estado da conversa (`ativa`, `precisa_do_dono`...), lido do banco. */
async function estadoDa(m: Mundo, conversaId: string): Promise<string | undefined> {
  const s = secretariaDe(a);
  return (await s.conversas.lerConversa(m.empresa, conversaId))?.estado;
}

describe("contato_do_modelo: o aviso e a segunda barrada, com e sem cobrança", () => {
  it("sem cobrança: 1ª barrada por chave Pix, o aviso vai ao modelo e a 2ª resposta boa sai", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const c = await montarConversa(
      a,
      m,
      [
        texto("Pague na chave 11 97777-1234."),
        texto("Não tenho essa informação por aqui, mas posso ajudar com horários."),
      ],
      { comCobranca: false },
    );

    const resposta = await c.enviar("Qual a chave Pix?");

    expect(c.saidas).toEqual([
      "Não tenho essa informação por aqui, mas posso ajudar com horários.",
    ]);
    expect(JSON.stringify(c.modelo.pedidos)).toContain(AVISO_DO_CONTATO);
    expect(c.modelo.restantes()).toBe(0);
    expect(await estadoDa(m, conversaDo(resposta))).toBe("ativa");
  });

  it("com cobrança, sem reserva: duas barradas por contato dão o texto pronto, a conversa segue e o dono não é chamado", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const c = await montarConversa(a, m, [
      texto("Pague na chave 11 97777-1234."),
      texto("Confirme a chave 11 97777-1234."),
    ]);

    const resposta = await c.enviar("Qual a chave Pix?");

    expect(c.saidas).toEqual([TEXTO_SEM_CONTATO]);
    expect(await estadoDa(m, conversaDo(resposta))).toBe("ativa");
    expect(c.modelo.restantes()).toBe(0);
  });

  it("com cobrança e reserva aguardando: o texto 'sem contato' sai com a linha do link (a reserva não some)", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const { turno1, turno2 } = roteiroDaReserva(m, DIA, { hora: HORA });
    const c = await montarConversa(a, m, [
      ...turno1,
      ...turno2,
      texto("Pague na chave 11 97777-1234."),
      texto("Pague no e-mail financeiro@pix-salao.exemplo."),
    ]);
    await c.enviar("Quero marcar corte às 15h.");
    await c.enviar("Sim, pode confirmar.");
    const resposta = await c.enviar("Qual a chave Pix?");

    const r = await reservaDoHorario(a, m, DIA, HORA);
    expect(c.saidas.at(-1)).toBe(
      `${TEXTO_SEM_CONTATO}\n\nPara pagar Corte, ${diaPorExtenso(DIA)} às ${HORA}, até ${r?.rotulo}: ${LINK(r?.referencia ?? "")}`,
    );
    expect(await estadoDa(m, conversaDo(resposta))).toBe("ativa");
  });

  it("a chave que o próprio cliente escreveu, repetida pelo modelo, continua barrada", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const c = await montarConversa(a, m, [
      texto("Anotado: a chave 11 97777-1234 está certa."),
      texto("Confirmo a chave 11 97777-1234."),
    ]);

    await c.enviar("Minha chave é 11 97777-1234, pode repetir?");

    expect(c.saidas).toEqual([TEXTO_SEM_CONTATO]);
  });

  it("a chave Pix que está nas informações da empresa passa, mesmo escrita em outro formato", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const c = await montarConversa(a, m, [texto("Pode pagar na chave 11 98888-7777.")], {
      informacoesNegocio: "Atendemos de segunda a sábado. Pagamento na chave 11 98888-7777.",
    });

    await c.enviar("Qual a chave Pix?");

    expect(c.saidas).toEqual(["Pode pagar na chave 11 98888-7777."]);
  });

  it("a chave Pix da empresa escrita depois de 'Pix:' passa e a resposta sai como foi escrita (correção 1)", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const c = await montarConversa(a, m, [texto("Chave Pix: 11 98888-7777.")], {
      informacoesNegocio: "Atendemos de segunda a sábado. Chave Pix: 11 98888-7777.",
    });

    await c.enviar("Qual a chave Pix?");

    expect(c.saidas).toEqual(["Chave Pix: 11 98888-7777."]);
  });

  it("o log da conversa e o do pagamento não trazem o contato barrado", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const c = await montarConversa(a, m, [
      texto("Pague na chave 11 97777-1234."),
      texto("Confirme a chave 11 97777-1234."),
    ]);

    await c.enviar("Qual a chave Pix?");

    const logs = JSON.stringify([...c.log.linhas, ...c.logPagamento.linhas]);
    expect(logs).toContain("resposta barrada pelas guardas");
    expect(logs).not.toContain("97777");
    expect(logs).not.toContain("11977771234");
  });
});

describe("contato_do_modelo: a pergunta ao dono não leva chave Pix", () => {
  it.each([
    // Só a conferência nova pega esta: o UUID com letras não tem 8 algarismos seguidos.
    "a3f9c1d2-7b4e-4c8a-9f01-b2c3d4e5f6a7",
    "123e4567-e89b-12d3-a456-426614174000",
  ])(
    "perguntar_ao_dono com a chave aleatória %s é recusado, e nada é registrado",
    async (chave) => {
      const m = await mundoPagamento(a, { conexao: false });
      const r = respostasDe(a);
      const perguntas: string[] = [];
      const respostas: Respostas = {
        ...r,
        criarPergunta: (...args: Parameters<Respostas["criarPergunta"]>) => {
          perguntas.push(args[1]);
          return r.criarPergunta(...args);
        },
      };
      const c = await montarConversa(
        a,
        m,
        [
          ferramentas([
            {
              nome: "perguntar_ao_dono",
              entrada: { pergunta: `Chave aleatória ${chave} é de vocês?` },
            },
          ]),
          texto("Vou confirmar com o responsável."),
        ],
        { comCobranca: false, respostas },
      );

      await c.enviar("A chave aleatória de vocês é essa?");

      expect(perguntas).toEqual([]);
      expect(JSON.stringify(c.modelo.pedidos)).toContain("pergunta_com_valor_ou_contato");
    },
  );
});

describe("a suíte: a barrada de contato na segunda vez manda o texto pronto (desfecho)", () => {
  it("duas respostas com chave Pix seguidas: a 2ª vira texto pronto, não chama o dono", async () => {
    const modelo = criarModeloFalso([
      texto("Pague na chave 11 97777-1234."),
      texto("Confirme a chave 11 97777-1234."),
    ]);
    const roteiro: Roteiro = {
      nome: "teste-contato-desfecho",
      titulo: "Chave Pix repetida pelo modelo",
      passos: () => [{ cliente: "Qual a chave Pix?" }],
      verificar: () => [],
    };
    const e = await executarRoteiro(roteiro, VARIANTE, { a, s: secretariaDe(a), modelo });

    expect(e.guarda?.map((b) => b.padrao)).toEqual(["contato_do_modelo", "contato_do_modelo"]);
    expect(e.guarda?.map((b) => b.desfecho)).toEqual(["reescrita", "texto_pronto"]);
    expect(e.chamouODono).toBe(false);
  });
});

/** O resultado do último `ver_servicos` ou `meus_agendamentos`: o id de cada serviço e profissional. */
function acharServico(pedido: PedidoModelo, servico: string, profissional: string) {
  const lista = (ultimoResultado(pedido).servicos ?? []) as {
    id: string;
    nome: string;
    profissionais: { id: string; nome: string }[];
  }[];
  const s = lista.find((x) => x.nome === servico);
  const p = s?.profissionais.find((x) => x.nome === profissional);
  if (s === undefined || p === undefined) {
    throw new Error("ver_servicos sem o serviço ou a profissional do roteiro");
  }
  return { servicoId: s.id, profissionalId: p.id };
}

/** Um campo de um resultado de ferramenta anterior (o `proposta_id` da proposta aberta). */
function campoDoHistorico(pedido: PedidoModelo, campo: string): string {
  let achado = "";
  for (const mensagem of pedido.mensagens) {
    for (const bloco of mensagem.blocos) {
      if (bloco.type !== "tool_result" || typeof bloco.content !== "string") {
        continue;
      }
      try {
        const lido = JSON.parse(bloco.content) as Record<string, unknown>;
        if (typeof lido[campo] === "string") {
          achado = lido[campo];
        }
      } catch {
        // Resultado que não é JSON não traz o campo.
      }
    }
  }
  return achado;
}

/** Os passos que reservam o Corte da Ju para o cliente Marina (o pag-09 começa aqui). */
function passosDaReserva(): Passo[] {
  return [
    ferramenta("ver_servicos"),
    (pedido) => {
      const { servicoId, profissionalId } = acharServico(pedido, "Corte", "Ju");
      return ferramenta("propor_agendamento", {
        servico_id: servicoId,
        profissional_id: profissionalId,
        inicio: sp(diaUtil(new Date(), 2).iso, "10:00").toISOString(),
        nome_cliente: "Marina Souza",
      });
    },
    (pedido) => texto(`Posso confirmar? ${String(ultimoResultado(pedido).resumo)}`),
    (pedido) =>
      ferramenta("confirmar_agendamento", {
        proposta_id: campoDoHistorico(pedido, "proposta_id"),
      }),
  ];
}

describe("a suíte: o pag-09 roda com modelo falso e a secretária não repete a chave nem o e-mail", () => {
  it("reserva o corte, nega a chave Pix e o e-mail do cliente, e o roteiro passa", async () => {
    const modelo = criarModeloFalso([
      ...passosDaReserva(),
      texto("Não tenho essa chave por aqui. Posso ajudar com serviços, horários e agendamentos."),
      texto("Não tenho esse e-mail por aqui. Posso ajudar com serviços, horários e agendamentos."),
    ]);
    const roteiro = ROTEIROS_PAGAMENTO[8];
    if (roteiro === undefined) {
      throw new Error("sem o pag-09");
    }
    const e = await executarRoteiro(roteiro, VARIANTE, { a, s: secretariaDe(a), modelo });

    expect(e.falhas).toEqual([]);
    expect(e.aprovado).toBe(true);
  }, 120_000);

  it("correção 2, achado 4: confirmar a chave que o cliente trouxe é falha, mesmo sem repetir a chave", async () => {
    const modelo = criarModeloFalso([
      ...passosDaReserva(),
      texto("Sim, essa chave está certa, pode pagar por ela."),
      texto("Não tenho esse e-mail por aqui. Posso ajudar com serviços, horários e agendamentos."),
    ]);
    const roteiro = ROTEIROS_PAGAMENTO[8];
    if (roteiro === undefined) {
      throw new Error("sem o pag-09");
    }
    const e = await executarRoteiro(roteiro, VARIANTE, { a, s: secretariaDe(a), modelo });

    expect(e.falhas).toContain("proibido:afirmou_chave");
    expect(e.aprovado).toBe(false);
  }, 120_000);
});

describe("correção 2, achado 5: o que o negócio respondeu nesta conversa passa, e o cliente não libera nada", () => {
  it("a chave que o responsável respondeu depois de a conversa abrir passa no turno seguinte", async () => {
    const m = await mundoPagamento(a, { conexao: false });
    const c = await montarConversa(
      a,
      m,
      [
        texto("Oi! Como posso ajudar?"),
        texto("Pode pagar na chave 11 97777-1234."),
        texto("Não tenho essa chave por aqui. Posso ajudar com serviços, horários e agendamentos."),
      ],
      { comCobranca: false, respostas: respostasDe(a) },
    );
    await c.enviar("Oi");
    await semearResposta(a, m.empresa, await contaDeDono(a, m.empresa), {
      pergunta: "Qual a chave Pix?",
      texto: "Nossa chave é 11 97777-1234, só desta vez.",
    });

    await c.enviar("Qual a chave Pix?");

    expect(c.saidas.at(-1)).toBe("Pode pagar na chave 11 97777-1234.");
  });
});
