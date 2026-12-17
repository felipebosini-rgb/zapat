import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ErroSecretaria, type SecretariaConversas } from "../src/db/secretaria-conversas.ts";
import {
  type Ambiente,
  abrirAmbiente,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  sp,
} from "./ajudantes/agenda.ts";
import {
  type MundoDoLaco,
  montarMundoDoLaco,
  type OpcoesMundoDoLaco,
  proporEm,
  resultadosDoPedido,
} from "./ajudantes/laco.ts";
import { agendamentosDe, type MundoLink } from "./ajudantes/link-marcacao.ts";
import {
  erroDoModelo,
  ferramenta,
  ferramentas,
  type Passo,
  texto,
  USO_PEQUENO,
  ultimoResultado,
} from "./ajudantes/modelo-falso.ts";
import {
  mundoSecretaria,
  propostasDe,
  type Secretaria,
  secretariaDe,
  semearAgendamentoDaSecretaria,
  telefoneTeste,
} from "./ajudantes/secretaria.ts";

// Correções da revisão de segurança (fatia 1.5a-B): R5 (proposta nunca vista, sim coalescido, id em
// maiúsculas, proposta substituída, remarcar e cancelar no mesmo turno), R2 (recusas iguais) e o
// caminho de exceção do `receber`.

let a: Ambiente;
let s: Secretaria;

beforeAll(async () => {
  a = await abrirAmbiente(8);
  s = secretariaDe(a);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const AMANHA = () => diaDeHoje(3);
const SEM_CONFIRMACAO = "sem_confirmacao_do_cliente";
const INEXISTENTE = "019a0000-0000-7000-8000-000000000000";

async function montar(
  roteiro: (m: MundoLink) => readonly Passo[],
  o: OpcoesMundoDoLaco = {},
  secretaria: Secretaria = s,
): Promise<MundoDoLaco> {
  const m = o.mundo ?? (await mundoSecretaria(a));
  return montarMundoDoLaco(a, secretaria, roteiro(m), { ...o, mundo: m });
}

/** Passo que pede `confirmar_agendamento` com o id da proposta de índice `i` do banco (padrão: a mais recente). */
const confirmar =
  (m: MundoLink, i = -1, transformar: (id: string) => string = (id) => id): Passo =>
  async () => {
    const id = (await propostasDe(a, m.empresa)).at(i)?.id ?? "";
    return ferramenta("confirmar_agendamento", { proposta_id: transformar(id) });
  };

const propor =
  (m: MundoLink, hora = "10:00", extra: Record<string, unknown> = {}): Passo =>
  () =>
    ferramenta("propor_agendamento", proporEm(m, AMANHA(), hora), extra);

/** O primeiro resultado de ferramenta do último pedido que o modelo recebeu. */
const ultimaRecusa = (w: MundoDoLaco) => {
  const pedido = w.modelo.pedidos.at(-1);
  if (pedido === undefined) {
    throw new Error("o modelo não foi chamado");
  }
  return resultadosDoPedido(pedido)[0];
};

async function liberar(w: MundoDoLaco): Promise<void> {
  const conversa = await w.conversa();
  expect(conversa.estado).toBe("precisa_do_dono");
  expect(await s.conversas.liberarConversa(w.m.empresa, conversa.id, a.ator)).toBe(true);
}

const nadaGravado = async (w: MundoDoLaco) => {
  expect(await agendamentosDe(a, w.m.empresa)).toEqual([]);
  expect((await propostasDe(a, w.m.empresa)).map((p) => p.estado)).toEqual(["aberta"]);
};

// ---------------------------------------------------------------------------------------------
// R5 condição 1: a proposta que o cliente nunca viu não vira "sim" depois de o dono liberar
// ---------------------------------------------------------------------------------------------

describe("R5: a mensagem fixa do sistema não conta como proposta mostrada", () => {
  it("guarda barrada 2x: o dono libera, o cliente diz 'sim' e a confirmação é recusada", async () => {
    const w = await montar((m) => [
      propor(m),
      texto("Faço por R$ 45,00 pra você"),
      texto("Fica 45 reais, combinado?"),
      confirmar(m),
      texto("Ainda preciso do seu sim."),
    ]);
    const r1 = await w.enviar("quero um corte amanhã às 10h");
    expect(r1).toMatchObject({ situacao: "respondida" });
    expect(w.saidas.map((x) => x.texto)).toEqual([
      "Vou chamar o responsável para continuar com você, tá? Ele te responde por aqui em breve.",
    ]);
    expect((await w.conversa()).motivoDono).toBe("nao_sei_responder");
    await liberar(w);
    await w.enviar("sim");
    expect(ultimaRecusa(w)?.erro).toBe(true);
    expect(ultimaRecusa(w)?.conteudo.erro).toBe(SEM_CONFIRMACAO);
    await nadaGravado(w);
  });

  it("estouro de tempo no turno: o mesmo", async () => {
    let w: MundoDoLaco | undefined;
    w = await montar((m) => [
      propor(m),
      () => {
        // O relógio do turno passa dos 150 s antes das ferramentas desta resposta.
        if (w !== undefined) {
          w.relogio.ms += 200_000;
        }
        return ferramenta("ver_servicos");
      },
      confirmar(m),
      texto("Ainda preciso do seu sim."),
    ]);
    await w.enviar("quero um corte amanhã às 10h");
    expect((await w.conversa()).motivoDono).toBe("erro_modelo");
    await liberar(w);
    await w.enviar("sim");
    expect(ultimaRecusa(w)?.conteudo.erro).toBe(SEM_CONFIRMACAO);
    await nadaGravado(w);
  });

  it("erro do modelo (Haiku e depois o Sonnet): o mesmo", async () => {
    const w = await montar((m) => [
      propor(m),
      erroDoModelo("indisponivel"),
      erroDoModelo("indisponivel"),
      confirmar(m),
      texto("Ainda preciso do seu sim."),
    ]);
    await w.enviar("quero um corte amanhã às 10h");
    expect((await w.conversa()).motivoDono).toBe("erro_modelo");
    await liberar(w);
    await w.enviar("sim");
    expect(ultimaRecusa(w)?.conteudo.erro).toBe(SEM_CONFIRMACAO);
    await nadaGravado(w);
  });

  it("teto de custo: depois de liberar a secretária nem chama o modelo, e nada é gravado", async () => {
    const w = await montar(
      (m) => [propor(m, "10:00", { uso: { ...USO_PEQUENO, entrada: 100_000 } }), texto("nunca")],
      { env: { SECRETARIA_TETO_CENTAVOS: "2", SECRETARIA_ALERTA_CENTAVOS: "1" } },
    );
    await w.enviar("quero um corte amanhã às 10h");
    expect((await w.conversa()).motivoDono).toBe("teto_custo");
    await liberar(w);
    await w.enviar("sim");
    expect(w.modelo.pedidos).toHaveLength(1);
    await nadaGravado(w);
  });

  it("um texto da secretária DEPOIS da proposta, mas sem a hora e o dia dela, também não vale", async () => {
    // A proposta nasce no turno 1 (resposta barrada 2x). No turno 2 o modelo responde outra coisa,
    // sem mostrar a proposta: o "sim" do turno 3 não pode confirmar o que ninguém viu.
    const w = await montar((m) => [
      propor(m),
      texto("Faço por R$ 45,00"),
      texto("Fica 45 reais"),
      texto("Claro, posso ajudar com mais alguma coisa?"),
      confirmar(m),
      texto("Preciso de um sim para a proposta."),
    ]);
    await w.enviar("quero um corte amanhã às 10h");
    await liberar(w);
    await w.enviar("obrigado, e vocês abrem sábado?");
    expect((await w.conversa()).estado).toBe("ativa");
    await w.enviar("sim");
    expect(ultimaRecusa(w)?.conteudo.erro).toBe(SEM_CONFIRMACAO);
    await nadaGravado(w);
  });

  it("controle: a proposta mostrada de verdade e um 'sim' na mensagem seguinte confirmam", async () => {
    const w = await montar((m) => [
      propor(m),
      texto("Corte amanhã às 10h, posso confirmar?"),
      confirmar(m),
      texto("Marcado!"),
    ]);
    await w.enviar("quero um corte amanhã às 10h");
    await w.enviar("sim");
    expect(await agendamentosDe(a, w.m.empresa)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------
// R5: lacunas de teste
// ---------------------------------------------------------------------------------------------

describe("R5: mensagens coalescidas, id em maiúsculas, proposta substituída", () => {
  /** Segura a vez, junta "sim" e a mensagem seguinte e deixa o `receber` tratar as duas de uma vez. */
  async function coalescer(w: MundoDoLaco, segunda: string) {
    const conversa = await w.conversa();
    const vez = await s.conversas.pegarVez(w.m.empresa, conversa.id);
    if (vez === null) {
      throw new Error("sem a vez");
    }
    expect(await w.enviar("sim")).toMatchObject({ situacao: "na_fila" });
    await s.conversas.soltarVez(vez);
    return w.enviar(segunda);
  }

  it("'sim' + mensagem que não é um sim: recusa", async () => {
    const w = await montar((m) => [
      propor(m),
      texto("Corte amanhã às 10h, posso confirmar?"),
      confirmar(m),
      texto("Preciso do seu sim."),
    ]);
    await w.enviar("quero um corte amanhã às 10h");
    const r = await coalescer(w, "e vocês aceitam cartão");
    expect(r.situacao).toBe("respondida");
    expect(ultimaRecusa(w)?.conteudo.erro).toBe(SEM_CONFIRMACAO);
    expect(await agendamentosDe(a, w.m.empresa)).toEqual([]);
  });

  it("'sim' + 'sim': aceita (as duas são um sim claro)", async () => {
    const w = await montar((m) => [
      propor(m),
      texto("Corte amanhã às 10h, posso confirmar?"),
      confirmar(m),
      texto("Marcado!"),
    ]);
    await w.enviar("quero um corte amanhã às 10h");
    await coalescer(w, "sim");
    expect(await agendamentosDe(a, w.m.empresa)).toHaveLength(1);
  });

  it("o id da proposta aberta em MAIÚSCULAS funciona como o da aberta (e não pula o 'sim')", async () => {
    const w = await montar((m) => [
      propor(m),
      texto("Corte amanhã às 10h, posso confirmar?"),
      confirmar(m, -1, (id) => id.toUpperCase()),
      texto("Marcado!"),
    ]);
    await w.enviar("quero um corte amanhã às 10h");
    await w.enviar("sim");
    expect(ultimaRecusa(w)).toMatchObject({ erro: false, conteudo: { ok: true } });
    expect(await agendamentosDe(a, w.m.empresa)).toHaveLength(1);
  });

  it("o id em maiúsculas sem um 'sim' claro é recusado do mesmo jeito", async () => {
    const w = await montar((m) => [
      propor(m),
      texto("Corte amanhã às 10h, posso confirmar?"),
      confirmar(m, -1, (id) => id.toUpperCase()),
      texto("Preciso do seu sim."),
    ]);
    await w.enviar("quero um corte amanhã às 10h");
    await w.enviar("quanto custa mesmo");
    expect(ultimaRecusa(w)?.conteudo.erro).toBe(SEM_CONFIRMACAO);
    expect(await agendamentosDe(a, w.m.empresa)).toEqual([]);
  });

  it("confirmar a proposta substituída (P1 depois de P2) é recusado e P2 segue aberta", async () => {
    const w = await montar((m) => [
      propor(m, "10:00"),
      texto("Corte amanhã às 10:00, posso confirmar?"),
      propor(m, "11:00"),
      texto("Então amanhã às 11:00, posso confirmar?"),
      confirmar(m, 0),
      texto("Preciso do seu sim para a proposta nova."),
    ]);
    await w.enviar("quero um corte amanhã às 10h");
    await w.enviar("melhor às 11h");
    await w.enviar("sim");
    const recusa = ultimaRecusa(w);
    expect(recusa?.erro).toBe(true);
    expect(await agendamentosDe(a, w.m.empresa)).toEqual([]);
    expect((await propostasDe(a, w.m.empresa)).map((p) => p.estado)).toEqual([
      "substituida",
      "aberta",
    ]);
  });
});

describe("R5: remarcar e cancelar também exigem a mensagem seguinte", () => {
  const dia = () => AMANHA();

  it("remarcar e confirmar no mesmo turno: recusado, nada muda", async () => {
    const w = await montar((m) => [
      ferramenta("meus_agendamentos"),
      (pedido) => {
        const lista = ultimoResultado(pedido).agendamentos as Array<{ id: string }>;
        return ferramenta("remarcar", {
          agendamento_id: lista[0]?.id ?? "",
          inicio: sp(dia(), "15:00").toISOString(),
        });
      },
      confirmar(m),
      texto("Posso remarcar?"),
    ]);
    await semearAgendamentoDaSecretaria(a, w.m, {
      inicio: sp(dia(), "10:00"),
      fim: sp(dia(), "10:30"),
      telefone: telefoneTeste(1),
    });
    await w.enviar("quero remarcar para as 15h, pode sim");
    expect(ultimaRecusa(w)?.conteudo.erro).toBe(SEM_CONFIRMACAO);
    expect((await agendamentosDe(a, w.m.empresa)).map((x) => x.status)).toEqual(["confirmado"]);
    expect((await propostasDe(a, w.m.empresa)).map((p) => p.estado)).toEqual(["aberta"]);
  });

  it("cancelar e confirmar no mesmo turno: recusado, nada muda", async () => {
    const w = await montar((m) => [
      ferramenta("meus_agendamentos"),
      (pedido) => {
        const lista = ultimoResultado(pedido).agendamentos as Array<{ id: string }>;
        return ferramenta("cancelar", { agendamento_id: lista[0]?.id ?? "" });
      },
      confirmar(m),
      texto("Posso cancelar?"),
    ]);
    await semearAgendamentoDaSecretaria(a, w.m, {
      inicio: sp(dia(), "10:00"),
      fim: sp(dia(), "10:30"),
      telefone: telefoneTeste(1),
    });
    await w.enviar("quero cancelar meu corte, pode cancelar");
    expect(ultimaRecusa(w)?.conteudo.erro).toBe(SEM_CONFIRMACAO);
    expect((await agendamentosDe(a, w.m.empresa)).map((x) => x.status)).toEqual(["confirmado"]);
  });

  it("remarcar: 'ok, qual o endereço' na mensagem seguinte não é um sim", async () => {
    const w = await montar((m) => [
      ferramenta("meus_agendamentos"),
      (pedido) => {
        const lista = ultimoResultado(pedido).agendamentos as Array<{ id: string }>;
        return ferramenta("remarcar", {
          agendamento_id: lista[0]?.id ?? "",
          inicio: sp(dia(), "15:00").toISOString(),
        });
      },
      texto("Remarcar para amanhã às 15:00?"),
      confirmar(m),
      texto("Preciso do seu sim."),
    ]);
    await semearAgendamentoDaSecretaria(a, w.m, {
      inicio: sp(dia(), "10:00"),
      fim: sp(dia(), "10:30"),
      telefone: telefoneTeste(1),
    });
    await w.enviar("quero remarcar para as 15h");
    await w.enviar("ok, qual o endereço");
    expect(ultimaRecusa(w)?.conteudo.erro).toBe(SEM_CONFIRMACAO);
    expect((await agendamentosDe(a, w.m.empresa)).map((x) => x.status)).toEqual(["confirmado"]);
  });
});

// ---------------------------------------------------------------------------------------------
// R2: recusas iguais para "de outra empresa" e "não existe"
// ---------------------------------------------------------------------------------------------

describe("R2: id de outra empresa recebe a MESMA recusa que um id que não existe", () => {
  it("propor_agendamento e ver_horarios: conteúdo e marca de erro idênticos", async () => {
    const outro = await mundoSecretaria(a, { nome: "Salão Vizinho" });
    const m = await mundoSecretaria(a);
    const dia = AMANHA();
    const base = proporEm(m, dia, "10:00");
    const w = await montarMundoDoLaco(
      a,
      s,
      [
        ferramentas([
          // 0 e 1: serviço inexistente x serviço de outra empresa (propor)
          { nome: "propor_agendamento", entrada: { ...base, servico_id: INEXISTENTE } },
          { nome: "propor_agendamento", entrada: { ...base, servico_id: outro.servico } },
          // 2 e 3: profissional inexistente x de outra empresa (propor)
          { nome: "propor_agendamento", entrada: { ...base, profissional_id: INEXISTENTE } },
          { nome: "propor_agendamento", entrada: { ...base, profissional_id: outro.profissional } },
          // 4 e 5: serviço inexistente x de outra empresa (ver_horarios)
          { nome: "ver_horarios", entrada: { servico_id: INEXISTENTE, dia } },
          { nome: "ver_horarios", entrada: { servico_id: outro.servico, dia } },
          // 6 e 7: profissional inexistente x de outra empresa (ver_horarios)
          {
            nome: "ver_horarios",
            entrada: { servico_id: m.servico, dia, profissional_id: INEXISTENTE },
          },
          {
            nome: "ver_horarios",
            entrada: { servico_id: m.servico, dia, profissional_id: outro.profissional },
          },
        ]),
        texto("Não encontrei."),
      ],
      { mundo: m },
    );
    await w.enviar("quero um corte amanhã às 10h");
    const pedido = w.modelo.pedidos[1];
    if (pedido === undefined) {
      throw new Error("sem o segundo pedido");
    }
    const blocos = (pedido.mensagens.at(-1)?.blocos ?? []).filter((b) => b.type === "tool_result");
    expect(blocos).toHaveLength(8);
    const bruto = blocos.map((b) => ({ conteudo: String(b.content), erro: b.is_error === true }));
    for (const [inexistente, deOutra] of [
      [0, 1],
      [2, 3],
      [4, 5],
      [6, 7],
    ] as const) {
      // Igualdade exata, byte a byte: nem o código, nem a orientação, nem o campo de erro diferem.
      expect(bruto[deOutra]).toEqual(bruto[inexistente]);
    }
    // E são recusas de verdade (não resultados vazios iguais por acaso) para serviço e profissional.
    expect(bruto[0]?.erro).toBe(true);
    expect(bruto[2]?.erro).toBe(true);
    expect(bruto[4]?.erro).toBe(true);
    expect(bruto[6]?.erro).toBe(true);
    expect(await propostasDe(a, m.empresa)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// O caminho de exceção do `receber`
// ---------------------------------------------------------------------------------------------

describe("receber: exceção inesperada solta a vez, nunca vaza o conteúdo do erro", () => {
  const canario = () => new ErroSecretaria("erro_interno", { cause: new Error("CANARIO") });

  /** A secretária do banco com alguns métodos trocados. */
  const com = (trocas: Partial<SecretariaConversas>): Secretaria => ({
    ...s,
    conversas: { ...s.conversas, ...trocas },
  });

  async function vezLivre(w: MundoDoLaco): Promise<void> {
    const conversa = await w.conversa();
    const vez = await s.conversas.pegarVez(w.m.empresa, conversa.id);
    expect(vez).not.toBeNull();
    if (vez !== null) {
      await s.conversas.soltarVez(vez);
    }
  }

  function semCanario(w: MundoDoLaco, erro: unknown) {
    expect(erro).toBeInstanceOf(ErroSecretaria);
    expect((erro as Error).message).not.toContain("CANARIO");
    expect(String(erro)).not.toContain("CANARIO");
    expect(JSON.stringify(w.logs)).not.toContain("CANARIO");
    expect(JSON.stringify(w.saidas)).not.toContain("CANARIO");
  }

  const logDaFalha = (w: MundoDoLaco) =>
    w.logs.filter((l) => l.msg === "turno da secretária falhou");

  it("registrarChamada lança: receber rejeita, a vez é solta e o log leva só ids e códigos", async () => {
    const w = await montar(
      () => [texto("Olá!")],
      {},
      com({
        registrarChamada: async () => {
          throw canario();
        },
      }),
    );
    const erro = await w.enviar("oi").catch((e: unknown) => e);
    semCanario(w, erro);
    expect((erro as ErroSecretaria).codigo).toBe("erro_interno");
    expect(logDaFalha(w)).toHaveLength(1);
    expect(Object.keys(logDaFalha(w)[0]?.campos ?? {}).sort()).toEqual([
      "codigo",
      "conversaId",
      "empresaId",
      "tipo",
    ]);
    expect(logDaFalha(w)[0]?.campos).toMatchObject({
      codigo: "erro_interno",
      tipo: "ErroSecretaria",
    });
    await vezLivre(w);
  });

  it("a gravação da resposta (entregar) lança: o mesmo", async () => {
    const w = await montar(
      () => [texto("Olá!")],
      {},
      com({
        gravarMensagemSecretaria: async () => {
          throw canario();
        },
      }),
    );
    const erro = await w.enviar("oi").catch((e: unknown) => e);
    semCanario(w, erro);
    expect(w.saidas).toEqual([]);
    await vezLivre(w);
  });

  it("uma ferramenta que lança NÃO derruba o turno: vira 'erro_interno' para o modelo, sem o conteúdo", async () => {
    let chamadas = 0;
    const w = await montar(
      () => [ferramenta("ver_servicos"), texto("Não consegui consultar.")],
      {},
      {
        ...s,
        agenda: {
          ...s.agenda,
          // Só a primeira consulta (a da ferramenta) falha; a das guardas de saída funciona.
          servicosDaSecretaria: async (ctx) => {
            chamadas += 1;
            if (chamadas === 1) {
              throw canario();
            }
            return s.agenda.servicosDaSecretaria(ctx);
          },
        },
      },
    );
    const r = await w.enviar("quais serviços?");
    expect(r.situacao).toBe("respondida");
    expect(ultimaRecusa(w)).toMatchObject({ erro: true, conteudo: { erro: "erro_interno" } });
    expect(JSON.stringify(w.modelo.pedidos)).not.toContain("CANARIO");
    expect(JSON.stringify(w.logs)).not.toContain("CANARIO");
    const falhas = w.logs.filter((l) => l.msg === "ferramenta falhou");
    expect(falhas).toHaveLength(1);
    expect(falhas[0]?.campos).toEqual({
      ferramenta: "ver_servicos",
      tipo: "ErroSecretaria",
      codigo: "erro_interno",
    });
    await vezLivre(w);
  });

  it("exceção depois do segundo pegarVez (laço externo): a segunda vez também é solta", async () => {
    let soltas = 0;
    let leituras = 0;
    const w = await montar(
      () => [texto("Resposta 1"), texto("nunca")],
      {},
      com({
        // Uma mensagem chega entre a última conferência e a vez solta: o laço externo pega a vez de novo.
        soltarVez: async (vez) => {
          soltas += 1;
          if (soltas === 1) {
            await s.conversas.gravarMensagemCliente(
              vez.empresaId,
              vez.conversaId,
              "e aos sábados?",
            );
          }
          return s.conversas.soltarVez(vez);
        },
        // O segundo turno falha logo no começo.
        lerHistorico: async (empresaId, conversaId) => {
          leituras += 1;
          if (leituras === 2) {
            throw canario();
          }
          return s.conversas.lerHistorico(empresaId, conversaId);
        },
      }),
    );
    const erro = await w.enviar("vocês abrem?").catch((e: unknown) => e);
    semCanario(w, erro);
    expect(leituras).toBe(2);
    expect(soltas).toBe(2);
    expect(w.saidas.map((x) => x.texto)).toEqual(["Resposta 1"]);
    await vezLivre(w);
  });
});

// ---------------------------------------------------------------------------------------------
// O prazo que sobra ao turno vai em cada pedido ao modelo
// ---------------------------------------------------------------------------------------------

describe("turno: cada chamada ao modelo leva o que sobra dos 150 s", () => {
  it("o prazo cai com o relógio do turno e nunca passa dos 150 s", async () => {
    let w: MundoDoLaco | undefined;
    w = await montar(() => [
      () => {
        if (w !== undefined) {
          w.relogio.ms += 40_000;
        }
        return ferramenta("ver_servicos");
      },
      texto("Temos o Corte."),
    ]);
    await w.enviar("quais serviços?");
    expect(w.modelo.pedidos.map((p) => p.prazoMs)).toEqual([150_000, 110_000]);
  });
});
