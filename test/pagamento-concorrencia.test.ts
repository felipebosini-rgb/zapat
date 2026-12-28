import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as ag from "../src/db/agenda.ts";
import { criarBloqueio } from "../src/db/agenda.ts";
import { comCanalDeAuditoria } from "../src/db/canal-auditoria.ts";
import { conexaoLigadaNaTransacao } from "../src/db/cobrancas.ts";
import * as cfg from "../src/db/configuracao.ts";
import { criarMudancasConfig, type MudancasConfig } from "../src/db/mudancas-config.ts";
import { criarPagamentos } from "../src/db/pagamentos.ts";
import { ATOR_LINK_PUBLICO, ATOR_PAGAMENTO } from "../src/dominio/atores.ts";
import type { ItemMudanca } from "../src/dominio/mudancas.ts";
import {
  type Ambiente,
  abrirAmbiente,
  cifradoDeTeste,
  comoDonoAtor,
  diaDeHoje,
  fecharAmbiente,
  limparTudo,
  paresSobrepostos,
  sp,
} from "./ajudantes/agenda.ts";
import { fone, type LinkDeTeste, linkDe, tokenNovo } from "./ajudantes/link-marcacao.ts";
import { semearConta } from "./ajudantes/modo-dono.ts";
import {
  aprovado,
  donoQuery,
  inserirPagamento,
  ligarConexao,
  type Mundo,
  mundoPagamento,
  pagamentosDaCobranca,
  RECEBEDOR_TESTE,
  type Reserva,
  semearReserva,
  statusDoAgendamento,
  vencida,
} from "./ajudantes/pagamento.ts";

/**
 * Concorrência da cobrança na reserva (fatia B1, PR A, etapa 2a): as duas ordens de cada par de
 * operações, forçadas e em paralelo; o horário que o link e o pagamento disputam; o compromisso do
 * dono contra a volta do pagamento; e uma carga misturada. Banco de verdade, conexões de verdade.
 */

// O compromisso pelo caminho real (src/db/agenda.ts) usa o pool padrão: ele precisa de folga.
process.env.DB_POOL_MAX = "30";

let a: Ambiente;
let linkCobra: LinkDeTeste;
let mudancas: MudancasConfig;

beforeAll(async () => {
  a = await abrirAmbiente(16);
  linkCobra = linkDe(a, undefined, true);
  mudancas = criarMudancasConfig({ comEmpresa: a.comEmpresa });
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const pagamentos = () => criarPagamentos({ comEmpresa: a.comEmpresa });
const DIA = diaDeHoje(5);
const MINUTO = 60_000;

/** O instante `min` minutos depois de `d` (sem misturar Date com número). */
const depois = (d: Date, min: number): Date => new Date(d.getTime() + min * MINUTO);

/** Uma reserva vencida e liberada (expirado), no horário de teste. */
async function reservaExpiradaComEndereco(m: Mundo, hora = "10:00"): Promise<Reserva> {
  const r = await semearReserva(a, m, {
    inicio: sp(DIA, hora),
    telefone: fone(1),
    checkout: true,
    ...vencida(),
  });
  expect(await pagamentos().liberar(m.empresa, r.agendamentoId)).toBe("liberado");
  return r;
}

/** Uma reserva paga recém-criada (proposto), vencida ou não conforme o pedido. */
async function reservaProposta(m: Mundo, hora = "10:00"): Promise<Reserva> {
  return semearReserva(a, m, {
    inicio: sp(DIA, hora),
    telefone: fone(1),
    checkout: true,
    ...vencida(),
  });
}

describe("PG16. marcar × resolver atrasado no mesmo horário, 30 repetições", () => {
  it("sempre um só ativo; se o pago perdeu, 1 devolução; nunca par sobreposto", async () => {
    for (let i = 0; i < 30; i += 1) {
      await limparTudo(a);
      const m = await mundoPagamento(a);
      const r = await reservaExpiradaComEndereco(m);
      const [marcou, resolveu] = await Promise.all([
        linkCobra.marcarPeloLink(
          m.empresa,
          {
            servicoId: m.servicoLivre,
            profissionalId: m.profissional,
            inicio: sp(DIA, "10:00"),
            nome: "Outra cliente",
            telefone: fone(2),
          },
          tokenNovo(),
        ),
        pagamentos().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, String(160_000 + i))),
      ]);
      const ativos = (
        await donoQuery<{ n: number }>(
          a,
          "SELECT count(*)::int AS n FROM public.agendamentos WHERE status IN ('proposto', 'confirmado')",
          [],
          m.empresa,
        )
      )[0]?.n;
      expect(ativos, `repetição ${i}`).toBe(1);
      expect(await paresSobrepostos(a, m.empresa), `repetição ${i}`).toBe(0);
      if (marcou.ok) {
        // A marcação entrou primeiro (ou depois do pagamento ter sido recusado pelo horário).
        expect(resolveu, `repetição ${i}`).toEqual({
          efeito: "devolver",
          motivo: "horario_ocupado",
        });
        expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("expirado");
      } else {
        expect(resolveu, `repetição ${i}`).toEqual({ efeito: "confirmado" });
        expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("confirmado");
        expect(await pagamentosDaCobranca(a, m.empresa, r.cobrancaId)).toHaveLength(1);
      }
    }
  }, 240_000);
});

describe("PG18. cancelar × resolver, nas duas ordens e em paralelo", () => {
  it("cancelou antes: devolução reserva_cancelada", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    expect(await linkCobra.cancelarPeloLink(m.empresa, r.token)).toBe("ok");
    expect(
      await pagamentos().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, "18001")),
    ).toEqual({
      efeito: "devolver",
      motivo: "reserva_cancelada",
    });
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("cancelado");
  });

  it("confirmou antes: cancelar responde 'pago_fale_com_a_empresa'", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
    expect(
      await pagamentos().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, "18002")),
    ).toEqual({
      efeito: "confirmado",
    });
    expect(await linkCobra.cancelarPeloLink(m.empresa, r.token)).toBe("pago_fale_com_a_empresa");
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("confirmado");
  });

  it("20 vezes em paralelo: nunca 'cancelado' com pagamento confirmado", async () => {
    for (let i = 0; i < 20; i += 1) {
      await limparTudo(a);
      const m = await mundoPagamento(a);
      const r = await semearReserva(a, m, { inicio: sp(DIA, "10:00"), telefone: fone(1) });
      const [cancel, resolve] = await Promise.all([
        linkCobra.cancelarPeloLink(m.empresa, r.token),
        pagamentos().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, String(180_100 + i))),
      ]);
      const status = await statusDoAgendamento(a, m.empresa, r.agendamentoId);
      const pagos = await pagamentosDaCobranca(a, m.empresa, r.cobrancaId);
      const confirmou = pagos.some((p) => p.destino === "confirmou");
      expect(status === "cancelado" && confirmou, `repetição ${i}`).toBe(false);
      if (cancel === "ok") {
        expect(resolve, `repetição ${i}`).toEqual({
          efeito: "devolver",
          motivo: "reserva_cancelada",
        });
      } else {
        expect(cancel, `repetição ${i}`).toBe("pago_fale_com_a_empresa");
        expect(resolve, `repetição ${i}`).toEqual({ efeito: "confirmado" });
      }
    }
  }, 240_000);
});

/** Espera até alguma conexão estar presa numa trava: a outra operação já leu e agora vai gravar. */
async function esperarTrava(): Promise<void> {
  for (let i = 0; i < 300; i += 1) {
    const { rows } = await a.dono.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted",
    );
    if ((rows[0]?.n ?? 0) > 0) {
      return;
    }
    await new Promise((x) => setTimeout(x, 10));
  }
  throw new Error("nenhuma operação ficou presa numa trava");
}

describe("PG18b. dono cancela o proposto enquanto o pagamento confirma (ordem forçada)", () => {
  it("o cancelar espera a trava já na leitura; o pagamento confirma; o cancelar responde acabou_de_pagar", async () => {
    const m = await mundoPagamento(a);
    const r = await semearReserva(a, m, {
      inicio: sp(DIA, "10:00"),
      telefone: fone(1),
      checkout: true,
    });
    let segurando!: () => void;
    const t1Segura = new Promise<void>((x) => {
      segurando = x;
    });
    let soltar!: () => void;
    const porta = new Promise<void>((x) => {
      soltar = x;
    });
    // O pagamento confirma numa transação que fica aberta: a linha do agendamento está travada.
    const pagamento = a.comEmpresa(
      m.empresa,
      async (tx) => {
        await tx.query("SELECT 1 FROM public.agendamentos WHERE id = $1 FOR UPDATE", [
          r.agendamentoId,
        ]);
        await inserirPagamento(tx, m.empresa, r.cobrancaId, {
          destino: "confirmou",
          valorCentavos: r.valorCentavos,
        });
        await tx.query("UPDATE public.agendamentos SET status = 'confirmado' WHERE id = $1", [
          r.agendamentoId,
        ]);
        segurando();
        await porta;
      },
      { atorId: ATOR_PAGAMENTO },
    );
    await t1Segura;
    // O cancelar espera a trava já na leitura (FOR UPDATE): quando entra, o pagamento confirmou, e a
    // situação vista ("aguardando_pagamento") não bate com a de agora ("pago").
    const cancelar = ag.cancelar(m.empresa, a.ator, r.agendamentoId, null, {
      visto: "aguardando_pagamento",
    });
    await esperarTrava();
    soltar();
    await pagamento;
    expect(await cancelar).toBe("acabou_de_pagar");
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("confirmado");
    const pagos = await pagamentosDaCobranca(a, m.empresa, r.cobrancaId);
    expect(pagos.map((p) => p.destino)).toEqual(["confirmou"]);
    expect(pagos[0]?.devolucao_estado).toBeNull();
  });
});

describe("PG19. liberar × resolver, nas duas ordens e em paralelo", () => {
  it("liberou antes: o pagamento volta a confirmado, 0 devoluções", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaExpiradaComEndereco(m);
    expect(
      await pagamentos().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, "19001")),
    ).toEqual({
      efeito: "confirmado",
    });
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("confirmado");
  });

  it("confirmou antes: liberar não faz nada", async () => {
    const m = await mundoPagamento(a);
    const r = await reservaProposta(m);
    expect(
      await pagamentos().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, "19002")),
    ).toEqual({
      efeito: "confirmado",
    });
    expect(await pagamentos().liberar(m.empresa, r.agendamentoId)).toBe("nada_a_fazer");
    expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId)).toBe("confirmado");
  });

  it("20 vezes em paralelo: sempre termina confirmado, com 0 devoluções", async () => {
    for (let i = 0; i < 20; i += 1) {
      await limparTudo(a);
      const m = await mundoPagamento(a);
      const r = await reservaProposta(m);
      const [libertou, resolveu] = await Promise.all([
        pagamentos().liberar(m.empresa, r.agendamentoId),
        pagamentos().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, String(190_100 + i))),
      ]);
      expect(["liberado", "nada_a_fazer", "ainda_nao"], `repetição ${i}`).toContain(libertou);
      expect(resolveu, `repetição ${i}`).toEqual({ efeito: "confirmado" });
      expect(await statusDoAgendamento(a, m.empresa, r.agendamentoId), `repetição ${i}`).toBe(
        "confirmado",
      );
      const devolucoes = await donoQuery<{ n: number }>(
        a,
        "SELECT count(*)::int AS n FROM public.devolucoes",
        [],
        m.empresa,
      );
      expect(devolucoes[0]?.n, `repetição ${i}`).toBe(0);
    }
  }, 240_000);
});

describe("PG33. compromisso do dono × confirmação atrasada, em paralelo", () => {
  it("30 vezes: nunca os dois; se o compromisso venceu, 1 devolução", async () => {
    for (let i = 0; i < 30; i += 1) {
      await limparTudo(a);
      const m = await mundoPagamento(a);
      const r = await reservaExpiradaComEndereco(m);
      const [bloqueio, resolveu] = await Promise.all([
        criarBloqueio(m.empresa, a.ator, {
          profissionalId: m.profissional,
          quando: { tipo: "instantes", inicio: sp(DIA, "10:00"), fim: sp(DIA, "10:30") },
          titulo: "Compromisso do dono",
        }),
        pagamentos().resolver(m.empresa, r.cobrancaId, aprovado(r.referencia, String(330_000 + i))),
      ]);
      const status = await statusDoAgendamento(a, m.empresa, r.agendamentoId);
      expect(bloqueio.ok && status === "confirmado", `repetição ${i}`).toBe(false);
      if (bloqueio.ok) {
        expect(resolveu, `repetição ${i}`).toEqual({
          efeito: "devolver",
          motivo: "horario_ocupado",
        });
        expect(status, `repetição ${i}`).toBe("expirado");
      } else {
        expect(resolveu, `repetição ${i}`).toEqual({ efeito: "confirmado" });
        expect(status, `repetição ${i}`).toBe("confirmado");
      }
      expect(await paresSobrepostos(a, m.empresa), `repetição ${i}`).toBe(0);
    }
  }, 240_000);
});

describe("PG35. carga misturada: marcar, cancelar, resolver, liberar, compromisso e troca de conta", () => {
  it("300 rodadas: nenhum erro, nenhum 40P01, nenhum par sobreposto, todo aprovado com destino", async () => {
    const m = await mundoPagamento(a);
    const HORARIOS = [
      "09:00",
      "09:30",
      "10:00",
      "10:30",
      "11:00",
      "11:30",
      "14:00",
      "14:30",
      "15:00",
      "15:30",
      "16:00",
      "16:30",
    ];
    const HORARIOS_PAGO = HORARIOS.filter((h) => h !== "10:00");
    const RODADAS = 300;
    interface Registro {
      readonly token: string;
      readonly cobrancaId: string;
      readonly agendamentoId: string;
      readonly referencia: string;
      readonly recebedor: string;
    }
    // Cobranças que ainda não passaram pelo resolver: cada uma entra uma vez só (a 2ª chamada
    // devolveria `ja_resolvido` ou `devolver`, e a carga deixaria de exercitar o caminho pedido).
    const semResolver: Registro[] = [];
    const erros: unknown[] = [];
    // Quantos efeitos de cada tipo a carga produziu (o teste exige um mínimo de cada um).
    const contagem: Record<string, number> = {};
    const contar = (chave: string): void => {
      contagem[chave] = (contagem[chave] ?? 0) + 1;
    };
    let contaAtual = RECEBEDOR_TESTE;
    let usadas = 0;
    let cancelamentosNoPainel = 0;

    // Mudança de preço por mensagem (criarMudancasConfig): precisa de uma ação do Modo Dono em
    // `executando`, numa conversa da empresa. Tudo isto pelo cliente do dono, antes das rodadas.
    // A conversa e a ação precisam de uma conta de dono de verdade (conta_pode_modo_dono).
    const contaDono = await semearConta(a, m.empresa);
    const conversa = await comoDonoAtor(a.dono, m.empresa, contaDono, async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO public.conversas_dono
           (empresa_id, conta_id, canal, modelo_atual, contexto_empresa, versao_prompt)
         VALUES ($1, $2, 'simulador', 'teste', 'teste', 'teste') RETURNING id`,
        [m.empresa, contaDono],
      );
      return rows[0]?.id ?? "";
    });
    let sequenciaAcao = 0;
    const acaoDeMudanca = (): Promise<string> => {
      sequenciaAcao += 1;
      const seq = sequenciaAcao;
      return comoDonoAtor(a.dono, m.empresa, contaDono, async (c) => {
        await c.query(
          "UPDATE public.acoes_dono SET estado = 'interrompida', resolvida_em = now() WHERE conversa_dono_id = $1 AND estado IN ('aberta', 'executando')",
          [conversa],
        );
        const { rows } = await c.query<{ id: string }>(
          `INSERT INTO public.acoes_dono
             (empresa_id, conversa_dono_id, conta_id, tipo, dados, resumo, seq_resumo)
           VALUES ($1, $2, $3, 'mudar_preco', $4, $5, $6) RETURNING id`,
          [
            m.empresa,
            conversa,
            contaDono,
            cifradoDeTeste(m.empresa, "acoes_dono.dados", "{}"),
            cifradoDeTeste(m.empresa, "acoes_dono.resumo", "Mudança de preço."),
            seq,
          ],
        );
        const id = String(rows[0]?.id);
        await c.query("UPDATE public.acoes_dono SET estado = 'executando' WHERE id = $1", [id]);
        return id;
      });
    };
    // A troca de conta roda em paralelo com o resto da rodada: desliga a ligada e liga uma nova.
    const trocarConta = async (rodada: number): Promise<void> => {
      await a.comEmpresa(
        m.empresa,
        (tx) =>
          tx.query(
            "UPDATE public.mp_conexoes SET estado = 'desligada' WHERE empresa_id = $1 AND estado = 'ligada'",
            [m.empresa],
          ),
        { atorId: a.ator },
      );
      contaAtual = String(1_000_000 + rodada);
      await ligarConexao(a, m.empresa, { mpUsuario: contaAtual });
    };

    const conexaoLigada = async (mundo: Mundo): Promise<string> => {
      const linhas = await donoQuery<{ id: string }>(
        a,
        "SELECT id FROM public.mp_conexoes WHERE estado = 'ligada'",
        [],
        mundo.empresa,
      );
      return linhas[0]?.id ?? mundo.conexao;
    };

    const registrar = async (token: string, cobrancaId: string) => {
      const linhas = await donoQuery<{ agendamento_id: string; referencia: string }>(
        a,
        "SELECT agendamento_id, referencia FROM public.cobrancas WHERE id = $1",
        [cobrancaId],
        m.empresa,
      );
      const l = linhas[0];
      if (l !== undefined) {
        semResolver.push({
          token,
          cobrancaId,
          agendamentoId: l.agendamento_id,
          referencia: l.referencia,
          recebedor: contaAtual,
        });
      }
    };

    // Mudança de preço por mensagem no serviço livre (nenhum pagamento usa). O `antes` é lido do banco
    // dentro da transação e o `depois` alterna com ele: um item que não muda nada é `dado_invalido`.
    // Ator e conta são a mesma pessoa, como no Modo Dono. Só este laço muda o serviço livre: uma
    // recusa por corrida (`ja_alterado`) é aceita e contada; `dado_invalido` é falha do teste.
    const mudancaDePreco = (acao: string): Promise<void> =>
      comCanalDeAuditoria("modo_dono", () =>
        a.comEmpresa(
          m.empresa,
          async (tx) => {
            const { rows } = await tx.query<{ preco_centavos: number }>(
              "SELECT preco_centavos FROM public.servicos WHERE id = $1",
              [m.servicoLivre],
            );
            const antes = rows[0]?.preco_centavos ?? 5000;
            const depois = antes === 5000 ? 6000 : 5000;
            return mudancas.aplicar(tx, {
              empresaId: m.empresa,
              contaId: contaDono,
              acaoId: acao,
              tipo: "mudar_preco",
              itens: [
                {
                  alvo: "servico",
                  id: m.servicoLivre,
                  nome: "Barba",
                  antes: { precoCentavos: antes },
                  depois: { precoCentavos: depois },
                } as ItemMudanca,
              ],
              resumo: "Mudança de preço de teste.",
            });
          },
          { atorId: contaDono },
        ),
      ).then((r) => contar(r.ok ? "mudanca_ok" : `mudanca_${r.motivo}`));

    for (let i = 0; i < RODADAS; i += 1) {
      // Marcação paga: um dia por grupo de 11 rodadas e um horário por rodada, sem o 10:00
      // (horário das semeadas). Senão a mesma vaga se repete e quase tudo vira horário ocupado.
      const diaPago = diaDeHoje(10 + Math.floor(i / HORARIOS_PAGO.length));
      const hora = HORARIOS_PAGO[i % HORARIOS_PAGO.length] ?? "11:00";
      // Um telefone por rodada: o link recusa o terceiro agendamento futuro do mesmo telefone
      // (LIMITE_FUTUROS_LINK_POR_TELEFONE = 2), e com nove telefones a carga esgotava a marcação paga.
      const telefone = fone(1000 + i);
      const tokenDaRodada = tokenNovo();
      const aleatorio = semResolver.shift();
      // Metade das cobranças usadas é paga sem cancelar (confirmado), a outra metade é cancelada antes
      // (devolver). A escolha segue a ordem de uso, não o número da rodada: escolhida pela rodada, 4
      // de cada 5 cobranças caíam no caminho de devolução (medido com 200 rodadas).
      const ordemDeUso = usadas;
      const pagaSemCancelar = ordemDeUso % 2 === 0;
      // Um em cada 6 usos cancela pelo painel antes do pagamento (paga sem cancelar, então é um
      // caminho a mais de `reserva_cancelada`, sem tirar a metade que confirma).
      const cancelaNoPainel = ordemDeUso % 6 === 0;
      if (aleatorio !== undefined) {
        usadas += 1;
      }
      // A cada 5 rodadas, uma reserva vencida num dia só dela: a liberação é então `liberado`
      // (sem isso, uma reserva de 15 minutos nunca libera dentro do teste).
      // A cobrança só nasce com a conta LIGADA: a semente usa a conta ligada agora (a troca de conta
      // desliga a do começo).
      const semente =
        i % 5 === 2
          ? await semearReserva(
              a,
              { ...m, conexao: await conexaoLigada(m) },
              {
                inicio: sp(diaDeHoje(10 + Math.floor(i / 5)), "10:00"),
                telefone: fone(60 + Math.floor(i / 5)),
                ...vencida(),
              },
            )
          : undefined;
      const acaoMsg = await acaoDeMudanca();
      const operacoes: Promise<unknown>[] = [
        linkCobra
          .marcarPeloLink(
            m.empresa,
            {
              servicoId: m.servicoPago,
              profissionalId: m.profissional,
              inicio: sp(diaPago, hora),
              nome: "Carga",
              telefone,
            },
            tokenDaRodada,
          )
          .then(async (r) => {
            if (r.ok && r.pagamento !== null) {
              await registrar(tokenDaRodada, r.pagamento.cobrancaId);
            }
            contar(r.ok ? `marcou_${r.repetido ? "repetido" : "novo"}` : "marcou_recusa");
            return r;
          }),
        linkCobra.marcarPeloLink(
          m.empresa,
          {
            servicoId: m.servicoLivre,
            profissionalId: m.profissional,
            inicio: sp(DIA, HORARIOS[(i * 7) % HORARIOS.length] ?? "11:00"),
            nome: "Carga livre",
            telefone: fone(20 + (i % 9)),
          },
          tokenNovo(),
        ),
        criarBloqueio(m.empresa, a.ator, {
          profissionalId: m.profissional,
          quando: {
            tipo: "instantes",
            inicio: sp(DIA, HORARIOS[(i * 3) % HORARIOS.length] ?? "12:00"),
            fim: depois(sp(DIA, HORARIOS[(i * 3) % HORARIOS.length] ?? "12:00"), 30),
          },
          titulo: "Carga",
        }),
      ];
      if (semente !== undefined) {
        operacoes.push(
          pagamentos()
            .liberar(m.empresa, semente.agendamentoId)
            .then((r) => contar(r)),
        );
      }
      // Caminhos que faltavam na carga (D3): troca de conta, remarcar pelo link e pelo painel,
      // cancelar pelo painel, desativar e reativar o profissional, o preço pelo painel e por mensagem.
      if (i % 25 === 12) {
        operacoes.push(trocarConta(i));
      }
      operacoes.push(
        ag
          .desativarProfissional(m.empresa, a.ator, m.profissional)
          .then(() => ag.reativarProfissional(m.empresa, a.ator, m.profissional)),
        cfg.alterarServico(m.empresa, a.ator, m.servicoPago, {
          nome: i % 2 === 0 ? "Corte" : "Corte rápido",
          descricao: null,
          duracaoMin: 30,
          precoCentavos: 8000,
        }),
        mudancaDePreco(acaoMsg),
      );
      if (aleatorio !== undefined) {
        operacoes.push(
          linkCobra
            .remarcarPeloLink(
              m.empresa,
              aleatorio.token,
              {
                profissionalId: m.profissional,
                inicio: sp(diaPago, HORARIOS_PAGO[(i * 5) % HORARIOS_PAGO.length] ?? "11:00"),
              },
              tokenNovo(),
            )
            .then((r) =>
              contar(
                r?.ok ? "remarcou_link_ok" : `remarcou_link_${r === null ? "sem_token" : r.motivo}`,
              ),
            ),
          ag
            .remarcar(m.empresa, a.ator, {
              agendamentoId: aleatorio.agendamentoId,
              novoInicio: sp(diaPago, HORARIOS_PAGO[(i * 7) % HORARIOS_PAGO.length] ?? "11:30"),
              profissionalId: m.profissional,
            })
            .then((r) => contar(r.ok ? "remarcou_painel_ok" : `remarcou_painel_${r.motivo}`)),
        );
        if (cancelaNoPainel) {
          // A situação vista alterna a cada cancelamento: "aguardando_pagamento" (passa se ainda não
          // pagou) e "pago" (só passa se o pagamento já chegou). O resultado vai para a contagem.
          const visto = cancelamentosNoPainel % 2 === 0 ? "aguardando_pagamento" : "pago";
          cancelamentosNoPainel += 1;
          operacoes.push(
            ag
              .cancelar(m.empresa, a.ator, aleatorio.agendamentoId, null, { visto })
              .then((r) => contar(`cancelou_painel_${r}`)),
          );
        }
      }
      if (aleatorio !== undefined) {
        const resolver = () =>
          pagamentos()
            .resolver(
              m.empresa,
              aleatorio.cobrancaId,
              aprovado(aleatorio.referencia, String(900_000 + i), 8000, {
                recebedor: aleatorio.recebedor,
              }),
            )
            .then((r) => contar(r.efeito));
        // Paga sem cancelar (efeito `confirmado`) ou cancela primeiro e só depois chega o pagamento
        // (efeito `devolver`). A ordem é fixa, não depende de corrida.
        operacoes.push(
          pagaSemCancelar
            ? resolver()
            : linkCobra.cancelarPeloLink(m.empresa, aleatorio.token).then(() => resolver()),
        );
        operacoes.push(
          pagamentos()
            .liberar(m.empresa, aleatorio.agendamentoId)
            .then((r) => contar(r)),
        );
      }
      const resultados = await Promise.allSettled(operacoes);
      for (const r of resultados) {
        if (r.status === "rejected") {
          erros.push(r.reason);
        }
      }
    }

    // Código e mensagem do erro, para o teste dizer qual regra recusou a operação.
    const codigos = erros.map((e) =>
      typeof e === "object" && e !== null && "code" in e
        ? `${String((e as { code: unknown }).code)} ${String((e as { message?: unknown }).message ?? "")}`
        : "sem_codigo",
    );
    expect(codigos, "erros inesperados").toEqual([]);
    // A carga tem de exercitar os três caminhos: confirmar, devolver e liberar. Medido em 300 rodadas:
    // 85 a 88 confirmados; exigidos 20.
    expect(contagem.confirmado ?? 0, JSON.stringify(contagem)).toBeGreaterThanOrEqual(20);
    expect(contagem.devolver ?? 0, JSON.stringify(contagem)).toBeGreaterThanOrEqual(10);
    expect(contagem.liberado ?? 0, JSON.stringify(contagem)).toBeGreaterThanOrEqual(10);
    // Mudança de preço por mensagem: tem de valer (nada de `dado_invalido`, que mostraria um item que
    // não muda), e as remarcações pelo link e pelo painel também têm de acontecer.
    expect(contagem.mudanca_ok ?? 0, JSON.stringify(contagem)).toBeGreaterThanOrEqual(20);
    expect(contagem.mudanca_dado_invalido ?? 0, JSON.stringify(contagem)).toBe(0);
    expect(contagem.remarcou_link_ok ?? 0, JSON.stringify(contagem)).toBeGreaterThanOrEqual(2);
    expect(contagem.remarcou_painel_ok ?? 0, JSON.stringify(contagem)).toBeGreaterThanOrEqual(2);
    expect(contagem.cancelou_painel_ok ?? 0, JSON.stringify(contagem)).toBeGreaterThanOrEqual(1);
    expect(await paresSobrepostos(a, m.empresa)).toBe(0);
    const pendentes = await donoQuery<{ n: number }>(
      a,
      "SELECT count(*)::int AS n FROM public.pagamentos WHERE situacao = 'approved' AND destino = 'nenhum'",
      [],
      m.empresa,
    );
    expect(pendentes[0]?.n).toBe(0);
    const semPagamento = await donoQuery<{ n: number }>(
      a,
      `SELECT count(*)::int AS n
         FROM public.agendamentos ag
         JOIN public.cobrancas c ON c.agendamento_id = ag.id
        WHERE ag.status IN ('confirmado', 'remarcado')
          AND NOT EXISTS (SELECT 1 FROM public.pagamentos p
                           WHERE p.cobranca_id = c.id AND p.destino = 'confirmou')`,
      [],
      m.empresa,
    );
    expect(semPagamento[0]?.n).toBe(0);
  }, 600_000);
});

describe("L2. a conta não sai de ligada enquanto a marcação grava a cobrança (FOR SHARE)", () => {
  it("com a marcação com a conta travada, desligar a conta espera; quando a marcação sai, desliga", async () => {
    const m = await mundoPagamento(a);
    let travou!: () => void;
    const conexaoTravada = new Promise<void>((x) => {
      travou = x;
    });
    let soltar!: () => void;
    const porta = new Promise<void>((x) => {
      soltar = x;
    });
    // A marcação do link pega a conta ligada (o trecho que a marcação de serviço pago faz) e segura.
    const marcacao = a.comEmpresa(
      m.empresa,
      async (tx) => {
        expect(await conexaoLigadaNaTransacao(tx, m.empresa, "producao")).toBe(m.conexao);
        travou();
        await porta;
      },
      { atorId: ATOR_LINK_PUBLICO },
    );
    await conexaoTravada;
    const desligar = a.comEmpresa(
      m.empresa,
      (tx) =>
        tx.query(
          "UPDATE public.mp_conexoes SET estado = 'encerrando', apagar_chave_em = now() + interval '30 days' WHERE id = $1",
          [m.conexao],
        ),
      { atorId: a.ator },
    );
    try {
      // A espera tem de existir: a conta não sai de ligada com a marcação aberta.
      await esperarTrava();
    } finally {
      soltar();
      await marcacao;
      await desligar;
    }
    const estado = await donoQuery<{ estado: string }>(
      a,
      "SELECT estado FROM public.mp_conexoes WHERE id = $1",
      [m.conexao],
      m.empresa,
    );
    expect(estado[0]?.estado).toBe("encerrando");
  });
});
