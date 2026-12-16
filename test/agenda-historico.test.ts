import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  cancelar,
  detalheAgendamento,
  ErroAgenda,
  lerAgendamento,
  marcar,
  remarcar,
} from "../src/db/agenda.ts";
import { parseContaId } from "../src/dominio/conta-id.ts";
import {
  type Ambiente,
  abrirAmbiente,
  type Cenario,
  cenarioBasico,
  cifradoDeTeste,
  comoDonoAtor,
  contarAgendamentos,
  erroDe,
  fecharAmbiente,
  inserirAgendamento,
  paresSobrepostos,
  semearProfissional,
  sp,
} from "./ajudantes/agenda.ts";

let a: Ambiente;
let c: Cenario;

beforeAll(async () => {
  a = await abrirAmbiente();
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  c = await cenarioBasico(a);
});

const D = "2027-01-05";
const AGORA = new Date("2027-01-04T15:00:00Z");
const opcoes = { agora: AGORA };

async function marcarId(inicio: string, profissional = c.profissional): Promise<string> {
  const r = await marcar(
    c.empresa,
    a.ator,
    {
      profissionalId: profissional,
      servicoId: c.servico,
      inicio: sp(D, inicio),
      clienteNome: "Maria",
    },
    opcoes,
  );
  if (!r.ok) {
    throw new Error(`marcar falhou: ${r.motivo}`);
  }
  return r.id;
}

interface LinhaAuditoria {
  acao: string;
  ator_id: string | null;
  registro_id: string;
  antes: string | null;
  depois: string | null;
}

async function auditoriaDeAgendamentos(): Promise<LinhaAuditoria[]> {
  return a.comEmpresa(c.empresa, async (tx) => {
    const r = await tx.query<LinhaAuditoria>(
      `SELECT acao, ator_id, registro_id, antes ->> 'status' AS antes, depois ->> 'status' AS depois
         FROM public.auditoria WHERE tabela = 'agendamentos' ORDER BY id`,
    );
    return r.rows;
  });
}

async function outroAtor() {
  const { rows } = await a.dono.query<{ id: string }>("SELECT uuidv7() AS id");
  return parseContaId(rows[0]?.id);
}

describe("R10: nada se apaga", () => {
  it("zapat_app não tem DELETE nem TRUNCATE em agendamentos (nem em compromissos de agendamento)", async () => {
    await marcarId("10:00");
    await expect(
      a.comEmpresa(c.empresa, (tx) => tx.query("DELETE FROM public.agendamentos"), {
        atorId: a.ator,
      }),
    ).rejects.toThrow(/permission denied/);
    await expect(a.pool.query("TRUNCATE public.agendamentos")).rejects.toThrow(/permission denied/);
    expect(await contarAgendamentos(a, c.empresa)).toBe(1);
  });

  it("nem o dono do banco apaga: o trigger recusa (42501) em qualquer status", async () => {
    const id = await marcarId("10:00");
    const e = await erroDe(
      comoDonoAtor(a.dono, c.empresa, a.ator, (d) =>
        d.query("DELETE FROM public.agendamentos WHERE id = $1", [id]),
      ),
    );
    expect(e.code).toBe("42501");
    expect(e.message).toBe("agendamento_nao_apagavel");
    await cancelar(c.empresa, a.ator, id, null, opcoes);
    const e2 = await erroDe(
      comoDonoAtor(a.dono, c.empresa, a.ator, (d) => d.query("DELETE FROM public.agendamentos")),
    );
    expect(e2.message).toBe("agendamento_nao_apagavel");
    expect(await contarAgendamentos(a, c.empresa)).toBe(1);
  });

  it("não existe caminho de apagar agendamento no código (nenhum DELETE/TRUNCATE em src)", () => {
    const arquivos: string[] = [];
    const andar = (dir: string) => {
      for (const nome of readdirSync(dir)) {
        const caminho = join(dir, nome);
        if (statSync(caminho).isDirectory()) {
          andar(caminho);
        } else if (caminho.endsWith(".ts")) {
          arquivos.push(caminho);
        }
      }
    };
    andar(join(import.meta.dirname, "..", "src"));
    expect(arquivos.length).toBeGreaterThan(10);
    for (const arquivo of arquivos) {
      const texto = readFileSync(arquivo, "utf8");
      expect(texto, arquivo).not.toMatch(/DELETE\s+FROM\s+(public\.)?agendamentos/i);
      expect(texto, arquivo).not.toMatch(/TRUNCATE[^;`"']*agendamentos/i);
    }
  });
});

describe("R10: UPDATE só em status e motivo, e só de ativo para encerrado", () => {
  it("o app não tem privilégio de UPDATE nas outras colunas (permission denied)", async () => {
    const id = await marcarId("10:00");
    for (const coluna of [
      "periodo",
      "cliente_nome",
      "preco_centavos",
      "profissional_id",
      "servico_id",
      "observacao",
      "encerrado_em",
      "remarcado_de_id",
    ]) {
      const e = await erroDe(
        a.comEmpresa(
          c.empresa,
          (tx) =>
            tx.query(`UPDATE public.agendamentos SET ${coluna} = ${coluna} WHERE id = $1`, [id]),
          { atorId: a.ator },
        ),
      );
      expect(e.code, coluna).toBe("42501");
      expect(e.message, coluna).toMatch(/permission denied/);
    }
  });

  it("o dono do banco também não muda as outras colunas: o trigger recusa com agendamento_imutavel", async () => {
    const id = await marcarId("10:00");
    const mudancas: Record<string, string> = {
      cliente_nome: "cliente_nome = 'Outra pessoa'",
      preco_centavos: "preco_centavos = 1",
      observacao: "observacao = 'trocada'",
      periodo:
        "periodo = tstzrange(lower(periodo) + interval '1 hour', upper(periodo) + interval '1 hour')",
      servico_id: `servico_id = '${c.servico}'::uuid, cliente_nome = 'Troca junto'`,
      criado_em: "criado_em = criado_em + interval '1 day'",
    };
    for (const [nome, set] of Object.entries(mudancas)) {
      const e = await erroDe(
        comoDonoAtor(a.dono, c.empresa, a.ator, (d) =>
          d.query(`UPDATE public.agendamentos SET ${set} WHERE id = $1`, [id]),
        ),
      );
      expect(e.code, nome).toBe("23514");
      expect(e.message, nome).toBe("agendamento_imutavel");
    }
    const depois = await lerAgendamento(c.empresa, id);
    expect(depois).toMatchObject({ clienteNome: "Maria", precoCentavos: 5000, observacao: null });
  });

  it("transições inválidas são recusadas, inclusive para o dono do banco", async () => {
    const cancelado = await marcarId("09:00");
    const remarcado = await marcarId("10:00");
    const ativo = await marcarId("11:00");
    await cancelar(c.empresa, a.ator, cancelado, "desistiu", opcoes);
    await a.comEmpresa(
      c.empresa,
      (tx) =>
        tx.query("UPDATE public.agendamentos SET status = 'remarcado' WHERE id = $1", [remarcado]),
      { atorId: a.ator },
    );
    const tentativas: Array<[string, string, string]> = [
      [cancelado, "confirmado", "cancelado volta a confirmado"],
      [cancelado, "remarcado", "cancelado vira remarcado"],
      [remarcado, "confirmado", "remarcado volta a confirmado"],
      [remarcado, "cancelado", "remarcado vira cancelado"],
      [ativo, "confirmado", "confirmado para confirmado"],
      [ativo, "proposto", "status fora da lista"],
      [ativo, "concluido", "status que não existe nesta fatia"],
    ];
    for (const [id, status, nome] of tentativas) {
      const comoApp = await erroDe(
        a.comEmpresa(
          c.empresa,
          (tx) =>
            tx.query("UPDATE public.agendamentos SET status = $2 WHERE id = $1", [id, status]),
          { atorId: a.ator },
        ),
      );
      expect(comoApp.code, `app: ${nome}`).toBe("23514");
      const comoDono = await erroDe(
        comoDonoAtor(a.dono, c.empresa, a.ator, (d) =>
          d.query("UPDATE public.agendamentos SET status = $2 WHERE id = $1", [id, status]),
        ),
      );
      expect(comoDono.code, `dono: ${nome}`).toBe("23514");
    }
    // Motivo de cancelamento em quem não está cancelado, ou troca de motivo depois de cancelar.
    const m = await erroDe(
      a.comEmpresa(
        c.empresa,
        (tx) =>
          tx.query(
            "UPDATE public.agendamentos SET motivo_cancelamento = 'mudei de ideia' WHERE id = $1",
            [cancelado],
          ),
        { atorId: a.ator },
      ),
    );
    expect(m.message).toBe("agendamento_imutavel");
    expect((await lerAgendamento(c.empresa, cancelado))?.motivoCancelamento).toBe("desistiu");
    expect((await lerAgendamento(c.empresa, ativo))?.status).toBe("confirmado");
  });

  it("encerrado_em é preenchido pelo trigger na transição (o app nem pode escrevê-lo)", async () => {
    const id = await marcarId("10:00");
    expect((await lerAgendamento(c.empresa, id))?.encerradoEm).toBeNull();
    expect(await cancelar(c.empresa, a.ator, id, "viajou", opcoes)).toBe("ok");
    const depois = await lerAgendamento(c.empresa, id);
    expect(depois?.status).toBe("cancelado");
    expect(depois?.motivoCancelamento).toBe("viajou");
    expect(depois?.encerradoEm).toBeInstanceOf(Date);
  });
});

describe("R10: cancelar mantém a linha e deixa auditoria com o ator", () => {
  it("cancelar: a linha fica, o horário volta a ficar livre e a auditoria nomeia quem fez", async () => {
    const quemMarcou = a.ator;
    const quemCancelou = await outroAtor();
    const id = await marcarId("10:00");
    expect(await cancelar(c.empresa, quemCancelou, id, "  cliente avisou  ", opcoes)).toBe("ok");
    const ag = await lerAgendamento(c.empresa, id);
    expect(ag).toMatchObject({
      status: "cancelado",
      motivoCancelamento: "cliente avisou",
      clienteNome: "Maria",
      precoCentavos: 5000,
    });
    const auditoria = await auditoriaDeAgendamentos();
    expect(auditoria).toEqual([
      { acao: "inserir", ator_id: quemMarcou, registro_id: id, antes: null, depois: "confirmado" },
      {
        acao: "alterar",
        ator_id: quemCancelou,
        registro_id: id,
        antes: "confirmado",
        depois: "cancelado",
      },
    ]);
    // O horário voltou, e dá para marcar de novo no mesmo lugar.
    expect((await marcarId("10:00")).length).toBeGreaterThan(10);
    const detalhe = await detalheAgendamento(c.empresa, id);
    expect(
      detalhe?.historico.map((h) => [h.acao, h.atorId, h.statusAntes, h.statusDepois]),
    ).toEqual([
      ["inserir", quemMarcou, null, "confirmado"],
      ["alterar", quemCancelou, "confirmado", "cancelado"],
    ]);
  });

  it("cancelar de novo, cancelar remarcado, o que já começou e motivo longo demais", async () => {
    const id = await marcarId("10:00");
    expect(await cancelar(c.empresa, a.ator, id, null, opcoes)).toBe("ok");
    expect(await cancelar(c.empresa, a.ator, id, null, opcoes)).toBe("ja_alterado");
    expect(
      await cancelar(c.empresa, a.ator, "0190f3d1-0000-7000-8000-000000000000", null, opcoes),
    ).toBe("nao_encontrado");
    expect(await cancelar(c.empresa, a.ator, "xx", null, opcoes)).toBe("nao_encontrado");
    const outro = await marcarId("11:00");
    expect(await cancelar(c.empresa, a.ator, outro, "x".repeat(501), opcoes)).toBe(
      "dados_invalidos",
    );
    // Já começou (agora = 11:30 do próprio dia) ou já terminou: não cancela.
    expect(await cancelar(c.empresa, a.ator, outro, null, { agora: sp(D, "11:30") })).toBe(
      "ja_comecou",
    );
    expect(await cancelar(c.empresa, a.ator, outro, null, { agora: sp(D, "11:00") })).toBe(
      "ja_comecou",
    );
    expect((await lerAgendamento(c.empresa, outro))?.status).toBe("confirmado");
  });

  it("sem ator a mudança é recusada com 42501, mesmo com o resto certo", async () => {
    const id = await marcarId("10:00");
    const e = await erroDe(
      a.comEmpresa(c.empresa, (tx) =>
        tx.query("UPDATE public.agendamentos SET status = 'cancelado' WHERE id = $1", [id]),
      ),
    );
    expect(e.code).toBe("42501");
    expect(e.message).toBe("ator_obrigatorio");
    expect((await lerAgendamento(c.empresa, id))?.status).toBe("confirmado");
  });
});

describe("R10: remarcar encerra a linha antiga e cria outra ligada a ela", () => {
  it("liga a nova à antiga, mantém serviço, cliente, duração e o preço ORIGINAL", async () => {
    const quemRemarcou = await outroAtor();
    const id = await marcarId("10:00");
    // O preço e a duração do serviço mudam depois de marcar: o agendamento mantém o combinado.
    await a.comEmpresa(
      c.empresa,
      (tx) => tx.query("UPDATE public.servicos SET preco_centavos = 9900, duracao_min = 60"),
      { atorId: a.ator },
    );
    const r = await remarcar(
      c.empresa,
      quemRemarcou,
      { agendamentoId: id, novoInicio: sp(D, "15:00") },
      opcoes,
    );
    if (!r.ok) {
      throw new Error(`remarcar falhou: ${r.motivo}`);
    }
    expect(r.anteriorId).toBe(id);
    const velho = await lerAgendamento(c.empresa, id);
    const novo = await lerAgendamento(c.empresa, r.id);
    expect(velho).toMatchObject({ status: "remarcado", precoCentavos: 5000 });
    expect(velho?.encerradoEm).toBeInstanceOf(Date);
    expect(novo).toMatchObject({
      status: "confirmado",
      remarcadoDeId: id,
      precoCentavos: 5000,
      clienteNome: "Maria",
      servicoId: c.servico,
      profissionalId: c.profissional,
    });
    expect(novo?.inicio.toISOString()).toBe(sp(D, "15:00").toISOString());
    expect((novo?.fim.getTime() ?? 0) - (novo?.inicio.getTime() ?? 0)).toBe(30 * 60_000); // 30 min, não 60
    // Detalhe e histórico dos dois lados da cadeia.
    expect((await detalheAgendamento(c.empresa, id))?.remarcadoParaId).toBe(r.id);
    expect((await detalheAgendamento(c.empresa, r.id))?.remarcadoDeId).toBe(id);
    expect(await auditoriaDeAgendamentos()).toEqual([
      { acao: "inserir", ator_id: a.ator, registro_id: id, antes: null, depois: "confirmado" },
      {
        acao: "alterar",
        ator_id: quemRemarcou,
        registro_id: id,
        antes: "confirmado",
        depois: "remarcado",
      },
      {
        acao: "inserir",
        ator_id: quemRemarcou,
        registro_id: r.id,
        antes: null,
        depois: "confirmado",
      },
    ]);
    expect(await paresSobrepostos(a, c.empresa)).toBe(0);
  });

  it("pode remarcar para um horário que sobrepõe o próprio horário antigo; pode trocar o profissional", async () => {
    const ana = await semearProfissional(a, c.empresa, { nome: "Ana", servicos: [c.servico] });
    const id = await marcarId("10:00");
    const r1 = await remarcar(
      c.empresa,
      a.ator,
      { agendamentoId: id, novoInicio: sp(D, "10:15") },
      opcoes,
    );
    expect(r1.ok).toBe(true);
    if (!r1.ok) {
      return;
    }
    const r2 = await remarcar(
      c.empresa,
      a.ator,
      { agendamentoId: r1.id, novoInicio: sp(D, "10:15"), profissionalId: ana },
      opcoes,
    );
    expect(r2.ok).toBe(true);
    if (!r2.ok) {
      return;
    }
    expect(await lerAgendamento(c.empresa, r2.id)).toMatchObject({
      profissionalId: ana,
      remarcadoDeId: r1.id,
    });
    expect(await contarAgendamentos(a, c.empresa)).toBe(3);
    expect(await contarAgendamentos(a, c.empresa, "status = 'confirmado'")).toBe(1);
  });

  it("recusas deixam tudo como estava (nada de agendamento antigo encerrado sem o novo)", async () => {
    const ana = await semearProfissional(a, c.empresa, { nome: "Ana", servicos: [] });
    const id = await marcarId("10:00");
    await marcarId("14:00");
    const casos: Array<[Date, string | undefined, string]> = [
      [sp(D, "14:00"), undefined, "ocupado"],
      [sp(D, "12:00"), undefined, "fora_do_funcionamento"],
      [sp("2027-01-04", "09:00"), undefined, "no_passado"],
      [sp("2027-01-04", "12:30"), undefined, "antecedencia"],
      [sp("2027-12-05", "10:00"), undefined, "alem_do_horizonte"],
      [sp(D, "11:00"), ana, "profissional_nao_faz_servico"],
    ];
    for (const [inicio, prof, esperado] of casos) {
      const r = await remarcar(
        c.empresa,
        a.ator,
        {
          agendamentoId: id,
          novoInicio: inicio,
          ...(prof === undefined ? {} : { profissionalId: prof }),
        },
        opcoes,
      );
      expect(r, esperado).toEqual({ ok: false, motivo: esperado });
    }
    expect((await lerAgendamento(c.empresa, id))?.status).toBe("confirmado");
    expect(await contarAgendamentos(a, c.empresa)).toBe(2);
  });

  it("só remarca o que está confirmado e ainda não começou", async () => {
    const id = await marcarId("10:00");
    expect(
      await remarcar(
        c.empresa,
        a.ator,
        { agendamentoId: id, novoInicio: sp(D, "16:00") },
        { agora: sp(D, "10:00") },
      ),
    ).toEqual({
      ok: false,
      motivo: "ja_comecou",
    });
    expect(await cancelar(c.empresa, a.ator, id, null, opcoes)).toBe("ok");
    expect(
      await remarcar(c.empresa, a.ator, { agendamentoId: id, novoInicio: sp(D, "16:00") }, opcoes),
    ).toEqual({
      ok: false,
      motivo: "ja_alterado",
    });
    expect(
      await remarcar(
        c.empresa,
        a.ator,
        { agendamentoId: "0190f3d1-0000-7000-8000-000000000000", novoInicio: sp(D, "16:00") },
        opcoes,
      ),
    ).toEqual({ ok: false, motivo: "nao_encontrado" });
  });

  it("remarcar o mesmo agendamento duas vezes: a segunda dá ja_alterado, e a cadeia fica linear", async () => {
    const id = await marcarId("10:00");
    const primeira = await remarcar(
      c.empresa,
      a.ator,
      { agendamentoId: id, novoInicio: sp(D, "16:00") },
      opcoes,
    );
    expect(primeira.ok).toBe(true);
    expect(
      await remarcar(c.empresa, a.ator, { agendamentoId: id, novoInicio: sp(D, "16:30") }, opcoes),
    ).toEqual({
      ok: false,
      motivo: "ja_alterado",
    });
  });

  it("o banco recusa remarcação forjada: origem que não está remarcada, dois filhos, dados trocados", async () => {
    const ativo = await marcarId("10:00");
    const remarcado = await marcarId("11:00");
    await a.comEmpresa(
      c.empresa,
      (tx) =>
        tx.query("UPDATE public.agendamentos SET status = 'remarcado' WHERE id = $1", [remarcado]),
      { atorId: a.ator },
    );
    // Sem `cliente`, o filho copia os bytes cifrados do nome da origem (como `remarcar` faz); com
    // `cliente`, grava outro nome cifrado (nonce novo, bytes diferentes: o trigger recusa).
    const nomeDe = async (origem: string, cliente: string | undefined): Promise<Buffer> => {
      if (cliente !== undefined) {
        return cifradoDeTeste(c.empresa, "agendamentos.cliente_nome", cliente);
      }
      return comoDonoAtor(a.dono, c.empresa, a.ator, async (d) => {
        const r = await d.query<{ cliente_nome: Buffer }>(
          "SELECT cliente_nome FROM public.agendamentos WHERE id = $1",
          [origem],
        );
        return r.rows[0]?.cliente_nome ?? Buffer.alloc(0);
      });
    };
    const filho = async (
      origem: string,
      ini: string,
      extra: { preco?: number; cliente?: string; fim?: string } = {},
    ) => {
      const nome = await nomeDe(origem, extra.cliente);
      return a.comEmpresa(
        c.empresa,
        (tx) =>
          tx.query(
            `INSERT INTO public.agendamentos (empresa_id, profissional_id, servico_id, periodo,
               cliente_nome, preco_centavos, remarcado_de_id)
             VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz), $6, $7, $8)`,
            [
              c.empresa,
              c.profissional,
              c.servico,
              sp(D, ini),
              sp(D, extra.fim ?? addMin(ini, 30)),
              nome,
              extra.preco ?? 5000,
              origem,
            ],
          ),
        { atorId: a.ator },
      );
    };
    const addMin = (hora: string, m: number) => {
      const t = Number(hora.slice(0, 2)) * 60 + Number(hora.slice(3)) + m;
      return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
    };
    expect((await erroDe(filho(ativo, "15:00"))).message).toBe("remarcacao_origem_invalida");
    expect((await erroDe(filho(remarcado, "15:00", { preco: 1 }))).message).toBe(
      "remarcacao_inconsistente",
    );
    expect((await erroDe(filho(remarcado, "15:00", { cliente: "Outra" }))).message).toBe(
      "remarcacao_inconsistente",
    );
    expect((await erroDe(filho(remarcado, "15:00", { fim: "16:00" }))).message).toBe(
      "remarcacao_inconsistente",
    );
    await filho(remarcado, "15:00");
    const dois = await erroDe(filho(remarcado, "16:00"));
    expect(dois.code).toBe("23505"); // UNIQUE (empresa_id, remarcado_de_id)
  });
});

describe("R10: sem ator, nada grava", () => {
  it("inserir agendamento sem ator: 42501", async () => {
    const e = await erroDe(
      a.comEmpresa(c.empresa, (tx) =>
        tx.query(
          `INSERT INTO public.agendamentos (empresa_id, profissional_id, servico_id, periodo, cliente_nome, preco_centavos)
           VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz), $6, 0)`,
          [
            c.empresa,
            c.profissional,
            c.servico,
            sp(D, "10:00"),
            sp(D, "10:30"),
            cifradoDeTeste(c.empresa, "agendamentos.cliente_nome", "X"),
          ],
        ),
      ),
    );
    expect(e.code).toBe("42501");
    expect(e.message).toBe("ator_obrigatorio");
    expect(await contarAgendamentos(a, c.empresa)).toBe(0);
  });

  it("a camada TS sempre leva o ator: marcar e cancelar deixam o ator na auditoria", async () => {
    await inserirAgendamento(a, {
      empresa: c.empresa,
      profissional: c.profissional,
      servico: c.servico,
      inicio: sp(D, "16:00"),
      fim: sp(D, "16:30"),
    });
    const id = await marcarId("10:00");
    await cancelar(c.empresa, a.ator, id, null, opcoes);
    for (const linha of await auditoriaDeAgendamentos()) {
      expect(linha.ator_id).toBe(a.ator);
    }
  });
});

describe("garantias que não dependem do código atual", () => {
  it("uma coluna nova em agendamentos já nasce protegida (agendamento_imutavel, até para o dono)", async () => {
    const id = await marcarId("10:00");
    // Transação manual (nunca COMMIT): o ALTER TABLE é desfeito sempre, mesmo se o teste falhar.
    await a.dono.query("BEGIN");
    try {
      await a.dono.query(
        "SELECT set_config('app.empresa_id', $1, true), set_config('app.ator_id', $2, true)",
        [c.empresa, a.ator],
      );
      await a.dono.query("ALTER TABLE public.agendamentos ADD COLUMN x int");
      const e = await erroDe(
        a.dono.query("UPDATE public.agendamentos SET x = 1 WHERE id = $1", [id]),
      );
      expect(e.code).toBe("23514");
      expect(e.message).toBe("agendamento_imutavel");
    } finally {
      await a.dono.query("ROLLBACK");
    }
    const { rows } = await a.dono.query(
      `SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'agendamentos' AND column_name = 'x'`,
    );
    expect(rows).toHaveLength(0);
  });

  it("relógio injetado ({ agora }) é recusado com AMBIENTE=producao e aceito fora dela", async () => {
    const dados = {
      profissionalId: c.profissional,
      servicoId: c.servico,
      inicio: sp(D, "10:00"),
      clienteNome: "Maria",
    };
    const anterior = process.env.AMBIENTE;
    process.env.AMBIENTE = "producao";
    try {
      const e = await marcar(c.empresa, a.ator, dados, opcoes).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(ErroAgenda);
      expect((e as ErroAgenda).codigo).toBe("relogio_injetado_em_producao");
      expect(await contarAgendamentos(a, c.empresa)).toBe(0);
    } finally {
      if (anterior === undefined) {
        delete process.env.AMBIENTE;
      } else {
        process.env.AMBIENTE = anterior;
      }
    }
    expect((await marcar(c.empresa, a.ator, dados, opcoes)).ok).toBe(true);
  });
});
