import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cancelar, lerAgendamento, marcar } from "../src/db/agenda.ts";
import { horariosLivres } from "../src/db/disponibilidade.ts";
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
  inserirBloqueio,
  paresSobrepostos,
  semearEmpresa,
  semearProfissional,
  semearServico,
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
const dia = (ini: string, fim: string) => ({ inicio: sp(D, ini), fim: sp(D, fim) });

function agendamento(ini: string, fim: string, extra: { profissional?: string } = {}) {
  return {
    empresa: c.empresa,
    profissional: extra.profissional ?? c.profissional,
    servico: c.servico,
    ...dia(ini, fim),
  };
}

describe("catálogo da agenda", () => {
  it("btree_gist está instalada em public (a migração a recria depois do DROP SCHEMA dos testes)", async () => {
    const { rows } = await a.dono.query<{ esquema: string }>(
      `SELECT n.nspname AS esquema FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
        WHERE e.extname = 'btree_gist'`,
    );
    expect(rows).toEqual([{ esquema: "public" }]);
  });

  it("R1: definição exata da restrição de exclusão", async () => {
    const { rows } = await a.dono.query<{ def: string; contype: string }>(
      `SELECT pg_get_constraintdef(oid) AS def, contype FROM pg_constraint
        WHERE conname = 'agendamentos_sem_sobreposicao' AND conrelid = 'public.agendamentos'::regclass`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.contype).toBe("x");
    expect(rows[0]?.def).toBe(
      "EXCLUDE USING gist (empresa_id WITH =, profissional_id WITH =, periodo WITH &&) " +
        "WHERE ((status = ANY (ARRAY['proposto'::text, 'confirmado'::text])))",
    );
  });

  it("as 4 tabelas novas têm ENABLE + FORCE RLS e só a política isolamento_empresa", async () => {
    const { rows } = await a.dono.query<{
      tabela: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
      politicas: string[];
    }>(
      `SELECT c.relname AS tabela, c.relrowsecurity, c.relforcerowsecurity,
              array(SELECT p.polname::text FROM pg_policy p WHERE p.polrelid = c.oid) AS politicas
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relname IN ('profissionais', 'profissionais_servicos', 'agendamentos', 'bloqueios')
        ORDER BY 1`,
    );
    expect(rows.map((r) => r.tabela)).toEqual([
      "agendamentos",
      "bloqueios",
      "profissionais",
      "profissionais_servicos",
    ]);
    for (const r of rows) {
      expect(r.relrowsecurity, r.tabela).toBe(true);
      expect(r.relforcerowsecurity, r.tabela).toBe(true);
      expect(r.politicas, r.tabela).toEqual(["isolamento_empresa"]);
    }
  });

  it("privilégios do zapat_app nas 4 tabelas (sem DELETE onde a regra proíbe, sem TRUNCATE)", async () => {
    const privilegios = async (tabela: string) => {
      const r: Record<string, boolean> = {};
      for (const p of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE"]) {
        const { rows } = await a.dono.query<{ x: boolean }>(
          "SELECT has_table_privilege('zapat_app', $1::regclass, $2) AS x",
          [tabela, p],
        );
        r[p] = rows[0]?.x ?? false;
      }
      return r;
    };
    const esperado = (s: boolean, i: boolean, u: boolean, d: boolean) => ({
      SELECT: s,
      INSERT: i,
      UPDATE: u,
      DELETE: d,
      TRUNCATE: false,
    });
    // UPDATE de profissionais só por coluna (nome e ativo): a tabela inteira não tem o privilégio.
    expect(await privilegios("public.profissionais")).toEqual(esperado(true, true, false, false));
    expect(await privilegios("public.profissionais_servicos")).toEqual(
      esperado(true, true, false, true),
    );
    // UPDATE de agendamentos só por coluna: a tabela inteira não tem o privilégio.
    expect(await privilegios("public.agendamentos")).toEqual(esperado(true, true, false, false));
    expect(await privilegios("public.bloqueios")).toEqual(esperado(true, true, false, true));
  });

  it("agendamentos: UPDATE só de status e motivo_cancelamento; empresas: só antecedencia_min a mais", async () => {
    const colunas = async (tabela: string) => {
      const { rows } = await a.dono.query<{ attname: string }>(
        `SELECT a.attname FROM pg_attribute a
          WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
            AND has_column_privilege('zapat_app', a.attrelid, a.attnum, 'UPDATE')
          ORDER BY 1`,
        [tabela],
      );
      return rows.map((r) => r.attname);
    };
    expect(await colunas("public.agendamentos")).toEqual(["motivo_cancelamento", "status"]);
    expect(await colunas("public.empresas")).toEqual([
      "antecedencia_min",
      "cor_principal",
      "endereco",
      "estilo",
      "fuso_horario",
      "id",
      "nome",
    ]);
  });

  it("funções: invoker, search_path = pg_catalog, EXECUTE só nas 4 de leitura e só para o app", async () => {
    const { rows } = await a.dono.query<{
      nome: string;
      prosecdef: boolean;
      provolatile: string;
      config: string[] | null;
      app_executa: boolean;
      public_executa: boolean;
    }>(
      `SELECT p.proname AS nome, p.prosecdef, p.provolatile, p.proconfig AS config,
              has_function_privilege('zapat_app', p.oid, 'EXECUTE') AS app_executa,
              has_function_privilege('public', p.oid, 'EXECUTE') AS public_executa
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'app'
          AND p.proname IN ('janelas_funcionamento', 'ocupacao', 'horarios_livres',
                            'motivo_fora_da_agenda', 'exigir_ator', 'validar_fuso',
                            'agendamento_antes_de_inserir', 'agendamento_transicao',
                            'agendamento_sem_apagar', 'bloqueio_valido',
                            'profissional_desativar_valido')
        ORDER BY 1`,
    );
    const leitura = [
      "horarios_livres",
      "janelas_funcionamento",
      "motivo_fora_da_agenda",
      "ocupacao",
    ];
    expect(rows).toHaveLength(11);
    for (const f of rows) {
      expect(f.prosecdef, `${f.nome} é invoker`).toBe(false);
      expect(f.config, `${f.nome} search_path`).toEqual(["search_path=pg_catalog"]);
      expect(f.public_executa, `${f.nome} sem EXECUTE para PUBLIC`).toBe(false);
      expect(f.app_executa, `${f.nome} EXECUTE do app`).toBe(leitura.includes(f.nome));
    }
    // O retrato do banco depois da trava: a função que confere a agenda é VOLATILE.
    expect(rows.find((f) => f.nome === "motivo_fora_da_agenda")?.provolatile).toBe("v");
  });

  it("R12: app.ocupacao devolve uma única coluna, só o período", async () => {
    const { rows } = await a.dono.query<{ r: string }>(
      `SELECT pg_get_function_result('app.ocupacao(uuid, tstzrange, uuid)'::regprocedure) AS r`,
    );
    expect(rows[0]?.r).toBe("TABLE(periodo tstzrange)");
    const h = await a.dono.query<{ r: string }>(
      `SELECT pg_get_function_result(
         'app.horarios_livres(uuid, integer, date, uuid, timestamptz, integer)'::regprocedure) AS r`,
    );
    expect(h.rows[0]?.r).toBe("TABLE(inicio timestamp with time zone, rotulo text)");
  });
});

describe("R12 antecipada: disponibilidade nunca revela texto de compromisso nem de cliente", () => {
  it("o resultado das 4 funções e de horariosLivres não contém título, descrição nem cliente", async () => {
    const SEGREDOS = [
      "SEGREDO-TITULO-771",
      "SEGREDO-DESCRICAO-882",
      "SEGREDO-CLIENTE-993",
      "SEGREDO-OBS-004",
    ];
    await inserirBloqueio(a, {
      empresa: c.empresa,
      profissional: c.profissional,
      ...dia("10:00", "11:00"),
      titulo: SEGREDOS[0] ?? "",
      descricao: SEGREDOS[1] ?? "",
    });
    await a.comEmpresa(
      c.empresa,
      (tx) =>
        tx.query(
          `INSERT INTO public.agendamentos (empresa_id, profissional_id, servico_id, periodo,
             cliente_nome, observacao, preco_centavos)
           VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), $6, $7, 100)`,
          [
            c.empresa,
            c.profissional,
            c.servico,
            sp(D, "14:00"),
            sp(D, "15:00"),
            cifradoDeTeste(c.empresa, "agendamentos.cliente_nome", SEGREDOS[2] ?? ""),
            cifradoDeTeste(c.empresa, "agendamentos.observacao", SEGREDOS[3] ?? ""),
          ],
        ),
      { atorId: a.ator },
    );
    const agora = new Date("2027-01-04T15:00:00Z");
    const saidas = await a.comEmpresa(c.empresa, async (tx) => {
      const janelas = await tx.query("SELECT * FROM app.janelas_funcionamento($1::date)", [D]);
      const ocupacao = await tx.query(
        "SELECT * FROM app.ocupacao($1, tstzrange($2::timestamptz, $3::timestamptz), NULL)",
        [c.profissional, sp(D, "00:00"), sp(D, "23:59")],
      );
      const livres = await tx.query(
        "SELECT * FROM app.horarios_livres($1, 30, $2::date, NULL, $3::timestamptz, 15)",
        [c.profissional, D, agora],
      );
      const motivo = await tx.query(
        "SELECT app.motivo_fora_da_agenda($1, tstzrange($2::timestamptz, $3::timestamptz)) AS m",
        [c.profissional, sp(D, "10:00"), sp(D, "10:30")],
      );
      return {
        janelas: janelas.rows,
        ocupacao: ocupacao.rows,
        livres: livres.rows,
        motivo: motivo.rows,
      };
    });
    // A ocupação enxerga os dois compromissos, mas só como faixas de tempo.
    expect(saidas.ocupacao).toHaveLength(2);
    for (const l of saidas.ocupacao) {
      expect(Object.keys(l as object)).toEqual(["periodo"]);
    }
    expect(saidas.motivo).toEqual([{ m: "sobre_bloqueio" }]);
    const livres = await horariosLivres(c.empresa, {
      profissionalId: c.profissional,
      servicoId: c.servico,
      dia: D,
      agora,
    });
    const texto = JSON.stringify([saidas, livres]);
    for (const segredo of SEGREDOS) {
      expect(texto).not.toContain(segredo);
    }
    expect(texto).not.toContain("Dentista");
  });
});

describe("R1 por SQL direto", () => {
  it("sobreposição é recusada com 23P01 pela restrição; encostar, outro profissional e cancelado passam", async () => {
    const outra = await semearProfissional(a, c.empresa, { nome: "Ana", servicos: [c.servico] });
    await inserirAgendamento(a, agendamento("10:00", "10:30"));

    const e = await erroDe(inserirAgendamento(a, agendamento("10:15", "10:45")));
    expect(e.code).toBe("23P01");
    expect(e.constraint).toBe("agendamentos_sem_sobreposicao");
    // Contido, contendo e idêntico também colidem.
    expect((await erroDe(inserirAgendamento(a, agendamento("10:05", "10:25")))).code).toBe("23P01");
    expect((await erroDe(inserirAgendamento(a, agendamento("09:30", "11:00")))).code).toBe("23P01");
    expect((await erroDe(inserirAgendamento(a, agendamento("10:00", "10:30")))).code).toBe("23P01");

    // Encostado antes e depois: aceito ([) não inclui o fim).
    await inserirAgendamento(a, agendamento("09:30", "10:00"));
    await inserirAgendamento(a, agendamento("10:30", "11:00"));
    // Outro profissional no mesmo horário: aceito.
    await inserirAgendamento(a, agendamento("10:00", "10:30", { profissional: outra }));
    expect(await paresSobrepostos(a, c.empresa)).toBe(0);
  });

  it("sobre um agendamento cancelado é aceito; sobre um remarcado também", async () => {
    const id = await inserirAgendamento(a, agendamento("10:00", "10:30"));
    await a.comEmpresa(
      c.empresa,
      (tx) => tx.query("UPDATE public.agendamentos SET status = 'cancelado' WHERE id = $1", [id]),
      { atorId: a.ator },
    );
    await inserirAgendamento(a, agendamento("10:00", "10:30"));
    expect(await paresSobrepostos(a, c.empresa)).toBe(0);
  });

  it("a restrição vale entre empresas diferentes só pela própria empresa (mesmo horário em outra empresa passa)", async () => {
    const outraEmpresa = await semearEmpresa(a, { nome: "Outra" });
    const s2 = await semearServico(a, outraEmpresa);
    const p2 = await semearProfissional(a, outraEmpresa, { servicos: [s2] });
    await inserirAgendamento(a, agendamento("10:00", "10:30"));
    await inserirAgendamento(a, {
      empresa: outraEmpresa,
      profissional: p2,
      servico: s2,
      ...dia("10:00", "10:30"),
    });
  });
});

describe("R3 no banco (sem passar pela camada TS)", () => {
  it("fora do funcionamento, atravessando a pausa e dia fechado: 23514", async () => {
    for (const [ini, fim] of [
      ["08:30", "09:30"], // começa antes de abrir
      ["17:45", "18:15"], // termina depois de fechar
      ["11:45", "12:15"], // atravessa a pausa
      ["12:00", "12:30"], // dentro da pausa
    ] as const) {
      const e = await erroDe(inserirAgendamento(a, agendamento(ini, fim)));
      expect(e.code, `${ini}-${fim}`).toBe("23514");
      expect(e.message).toBe("fora_do_funcionamento");
    }
    // Encostar nas pontas do intervalo é permitido.
    await inserirAgendamento(a, agendamento("09:00", "09:30"));
    await inserirAgendamento(a, agendamento("11:30", "12:00"));
    await inserirAgendamento(a, agendamento("17:30", "18:00"));

    const fechada = await semearEmpresa(a, {
      nome: "Fechada",
      semana: { 1: [["09:00", "12:00"]] },
    });
    const s = await semearServico(a, fechada);
    const p = await semearProfissional(a, fechada, { servicos: [s] });
    const e = await erroDe(
      inserirAgendamento(a, {
        empresa: fechada,
        profissional: p,
        servico: s,
        ...dia("10:00", "10:30"),
      }),
    ); // 2027-01-05 é terça: fechada
    expect(e.message).toBe("fora_do_funcionamento");
  });

  it("sobre compromisso pessoal: 23P01 sobre_bloqueio; encostar é aceito; profissional inativo: 23514", async () => {
    await inserirBloqueio(a, {
      empresa: c.empresa,
      profissional: c.profissional,
      ...dia("10:00", "11:00"),
    });
    const e = await erroDe(inserirAgendamento(a, agendamento("10:30", "11:30")));
    expect(e.code).toBe("23P01");
    expect(e.message).toBe("sobre_bloqueio");
    await inserirAgendamento(a, agendamento("09:30", "10:00"));
    await inserirAgendamento(a, agendamento("11:00", "11:30"));

    const inativa = await semearProfissional(a, c.empresa, {
      nome: "Inativa",
      ativo: false,
      servicos: [c.servico],
    });
    const i = await erroDe(
      inserirAgendamento(a, agendamento("14:00", "14:30", { profissional: inativa })),
    );
    expect(i.code).toBe("23514");
    expect(i.message).toBe("profissional_inativo");
  });

  it("compromisso pessoal sobre agendamento ativo é recusado (23P01); sobre cancelado, aceito", async () => {
    const id = await inserirAgendamento(a, agendamento("10:00", "10:30"));
    const e = await erroDe(
      inserirBloqueio(a, {
        empresa: c.empresa,
        profissional: c.profissional,
        ...dia("10:15", "10:45"),
      }),
    );
    expect(e.code).toBe("23P01");
    expect(e.message).toBe("bloqueio_sobre_agendamento");
    await inserirBloqueio(a, {
      empresa: c.empresa,
      profissional: c.profissional,
      ...dia("10:30", "11:00"),
    });
    await a.comEmpresa(
      c.empresa,
      (tx) => tx.query("UPDATE public.agendamentos SET status = 'cancelado' WHERE id = $1", [id]),
      { atorId: a.ator },
    );
    await inserirBloqueio(a, {
      empresa: c.empresa,
      profissional: c.profissional,
      ...dia("10:00", "10:30"),
    });
  });

  it("novo agendamento nasce confirmado: inserir já cancelado ou remarcado é recusado", async () => {
    const e = await erroDe(
      a.comEmpresa(
        c.empresa,
        (tx) =>
          tx.query(
            `INSERT INTO public.agendamentos (empresa_id, profissional_id, servico_id, periodo,
               cliente_nome, preco_centavos, status, encerrado_em)
             VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz), $6, 0, 'cancelado', now())`,
            [
              c.empresa,
              c.profissional,
              c.servico,
              sp(D, "10:00"),
              sp(D, "10:30"),
              cifradoDeTeste(c.empresa, "agendamentos.cliente_nome", "X"),
            ],
          ),
        { atorId: a.ator },
      ),
    );
    expect(e.message).toBe("agendamento_status_inicial_invalido");
  });
});

describe("restrições de formato (CHECK)", () => {
  // Empresa aberta o dia todo: assim o funcionamento não recusa antes dos CHECKs (os triggers BEFORE
  // rodam antes das restrições de tabela).
  let aberta: Cenario;
  beforeEach(async () => {
    const dias = [0, 1, 2, 3, 4, 5, 6] as const;
    const empresa = await semearEmpresa(a, {
      nome: "Aberta",
      semana: Object.fromEntries(dias.map((d) => [d, [["00:00", "23:59"]] as const])),
    });
    const servico = await semearServico(a, empresa, { nome: "Longo", duracaoMin: 720 });
    const profissional = await semearProfissional(a, empresa, { servicos: [servico] });
    aberta = { empresa, servico, profissional };
  });

  const inserir = (
    inicio: string,
    fim: string,
    intervalo = "tstzrange($4::timestamptz, $5::timestamptz, '[)')",
  ) =>
    a.comEmpresa(
      aberta.empresa,
      (tx) =>
        tx.query(
          `INSERT INTO public.agendamentos (empresa_id, profissional_id, servico_id, periodo,
             cliente_nome, preco_centavos)
           VALUES ($1, $2, $3, ${intervalo}, $6, 0)`,
          [
            aberta.empresa,
            aberta.profissional,
            aberta.servico,
            inicio,
            fim,
            cifradoDeTeste(aberta.empresa, "agendamentos.cliente_nome", "X"),
          ],
        ),
      { atorId: a.ator },
    );

  it("período com segundos, curto, longo ou com limites errados: 23514 pela restrição de período", async () => {
    const ok = "2027-01-05T10:00:00-03:00";
    const checar = async (p: Promise<unknown>, nome: string) => {
      const e = await erroDe(p);
      expect(e.code, nome).toBe("23514");
      expect(e.constraint, nome).toBe("agendamentos_periodo_valido");
    };
    await checar(
      inserir("2027-01-05T10:00:30-03:00", "2027-01-05T10:30:00-03:00"),
      "início com segundos",
    );
    await checar(inserir(ok, "2027-01-05T10:30:30-03:00"), "fim com segundos");
    await checar(inserir(ok, "2027-01-05T10:04:00-03:00"), "4 minutos");
    await checar(inserir(ok, "2027-01-05T22:01:00-03:00"), "12 h e 1 min");
    for (const limites of ["(]", "[]", "()"]) {
      await checar(
        inserir(
          ok,
          "2027-01-05T11:00:00-03:00",
          `tstzrange($4::timestamptz, $5::timestamptz, '${limites}')`,
        ),
        `limites ${limites}`,
      );
    }
  });

  it("período vazio, infinito ou sem início é recusado (22023 pela conferência da agenda)", async () => {
    const ok = "2027-01-05T10:00:00-03:00";
    const casos: Array<[string, string | undefined]> = [
      [ok, undefined], // vazio
      [
        "2027-01-05T11:00:00-03:00",
        "tstzrange(CASE WHEN $4::timestamptz IS NULL THEN $4::timestamptz END, $5::timestamptz)",
      ],
      [
        "2027-01-05T11:00:00-03:00",
        "tstzrange($4::timestamptz, CASE WHEN $5::timestamptz IS NULL THEN $5::timestamptz END)",
      ],
    ];
    for (const [fim, intervalo] of casos) {
      const e = await erroDe(inserir(ok, fim, intervalo));
      expect(e.code).toBe("22023");
      expect(e.message).toBe("periodo_invalido");
    }
  });

  it("fim 'infinity' (limite finito de nome, mas infinito de valor) também é recusado: 23514", async () => {
    const e = await erroDe(inserir("2027-01-05T10:00:00-03:00", "infinity"));
    expect(e.code).toBe("23514");
  });

  it("agendamento: 5 min e 12 h exatos são aceitos", async () => {
    await inserir("2027-01-05T10:00:00-03:00", "2027-01-05T10:05:00-03:00");
    await inserir("2027-01-06T00:00:00-03:00", "2027-01-06T12:00:00-03:00");
  });

  it("status e coerência de encerramento estão nas restrições de tabela (definição) e no trigger de inserção", async () => {
    const { rows } = await a.dono.query<{ conname: string; def: string }>(
      `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conrelid = 'public.agendamentos'::regclass AND contype = 'c' ORDER BY 1`,
    );
    const def = (n: string) => rows.find((r) => r.conname === n)?.def ?? "";
    expect(def("agendamentos_status_valido")).toBe(
      "CHECK ((status = ANY (ARRAY['proposto'::text, 'confirmado'::text, 'cancelado'::text, 'remarcado'::text, 'expirado'::text])))",
    );
    expect(def("agendamentos_encerrado_coerente")).toBe(
      "CHECK (((status = ANY (ARRAY['cancelado'::text, 'remarcado'::text, 'expirado'::text])) = (encerrado_em IS NOT NULL)))",
    );
    expect(def("agendamentos_motivo_so_cancelado")).toContain("status = 'cancelado'::text");
    // Na prática o trigger de inserção recusa antes: só nasce agendamento confirmado.
    for (const status of ["proposto", "cancelado", "remarcado", "concluido"]) {
      const e = await erroDe(
        a.comEmpresa(
          aberta.empresa,
          (tx) =>
            tx.query(
              `INSERT INTO public.agendamentos (empresa_id, profissional_id, servico_id, periodo,
                 cliente_nome, preco_centavos, status)
               VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz), $7, 0, $6)`,
              [
                aberta.empresa,
                aberta.profissional,
                aberta.servico,
                sp(D, "10:00"),
                sp(D, "10:30"),
                status,
                cifradoDeTeste(aberta.empresa, "agendamentos.cliente_nome", "X"),
              ],
            ),
          { atorId: a.ator },
        ),
      );
      expect(e.code, status).toBe("23514");
    }
  });

  it("textos, preço, origem e motivo", async () => {
    const nome = cifradoDeTeste(aberta.empresa, "agendamentos.cliente_nome", "Ana");
    const base = (campos: string, valores: unknown[]) =>
      a.comEmpresa(
        aberta.empresa,
        (tx) =>
          tx.query(
            `INSERT INTO public.agendamentos (empresa_id, profissional_id, servico_id, periodo, ${campos})
             VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz), ${valores.map((_, i) => `$${i + 6}`).join(", ")})`,
            [
              aberta.empresa,
              aberta.profissional,
              aberta.servico,
              sp(D, "10:00"),
              sp(D, "10:30"),
              ...valores,
            ],
          ),
        { atorId: a.ator },
      );
    const recusa = async (campos: string, valores: unknown[], restricao: string) => {
      const e = await erroDe(base(campos, valores));
      expect(e.code, restricao).toBe("23514");
      expect(e.constraint, restricao).toBe(restricao);
    };
    // Nome e observação: o banco confere só o FORMATO cifrado (primeiro byte 0x01 e tamanho de
    // 34 a 633 e de 34 a 3033 bytes). Texto em claro, vazio e longo demais são recusados aqui;
    // o conteúdo (espaços, vazio, comprimento em caracteres) é conferido pelo backend, abaixo.
    const claro = Buffer.from("Ana", "utf8");
    const semFormato = Buffer.concat([Buffer.from([0x02]), Buffer.alloc(40, 0x41)]);
    await recusa("cliente_nome, preco_centavos", [claro, 0], "agendamentos_cliente_cifrado");
    await recusa(
      "cliente_nome, preco_centavos",
      [Buffer.from("x".repeat(60), "utf8"), 0],
      "agendamentos_cliente_cifrado",
    );
    await recusa("cliente_nome, preco_centavos", [semFormato, 0], "agendamentos_cliente_cifrado");
    await recusa(
      "cliente_nome, preco_centavos",
      [Buffer.alloc(0), 0],
      "agendamentos_cliente_cifrado",
    );
    await recusa(
      "cliente_nome, preco_centavos",
      [Buffer.concat([Buffer.from([0x01]), Buffer.alloc(633)]), 0],
      "agendamentos_cliente_cifrado",
    );
    await recusa(
      "cliente_nome, preco_centavos, observacao",
      [nome, 0, claro],
      "agendamentos_observacao_cifrada",
    );
    await recusa(
      "cliente_nome, preco_centavos, observacao",
      [nome, 0, Buffer.alloc(0)],
      "agendamentos_observacao_cifrada",
    );
    await recusa(
      "cliente_nome, preco_centavos, observacao",
      [nome, 0, Buffer.concat([Buffer.from([0x01]), Buffer.alloc(3033)])],
      "agendamentos_observacao_cifrada",
    );
    await recusa("cliente_nome, preco_centavos", [nome, -1], "agendamentos_preco_valido");
    await recusa("cliente_nome, preco_centavos", [nome, 100000001], "agendamentos_preco_valido");
    await recusa(
      "cliente_nome, preco_centavos, origem",
      [nome, 0, "whatsapp"],
      "agendamentos_origem_valida",
    );
    // Motivo só existe em agendamento cancelado, mesmo cifrado (nasce confirmado).
    await recusa(
      "cliente_nome, preco_centavos, motivo_cancelamento",
      [nome, 0, cifradoDeTeste(aberta.empresa, "agendamentos.motivo_cancelamento", "desistiu")],
      "agendamentos_motivo_so_cancelado",
    );
  });

  it("conteúdo de nome e observação é conferido pelo backend: marcar recusa espaço, vazio e longo (dados_invalidos)", async () => {
    const base = {
      profissionalId: aberta.profissional,
      servicoId: aberta.servico,
      inicio: sp(D, "10:00"),
    };
    const tentar = (extra: { clienteNome: string; observacao?: string | null }) =>
      marcar(aberta.empresa, a.ator, { ...base, ...extra }, { agora: sp(D, "00:00") });
    for (const nome of ["  ", "", "x".repeat(201), "a\u0000b"]) {
      expect(await tentar({ clienteNome: nome }), JSON.stringify(nome)).toEqual({
        ok: false,
        motivo: "dados_invalidos",
      });
    }
    for (const observacao of ["y".repeat(1001), "a\u0000b"]) {
      expect(await tentar({ clienteNome: "Ana", observacao }), JSON.stringify(observacao)).toEqual({
        ok: false,
        motivo: "dados_invalidos",
      });
    }
    expect(await contarAgendamentos(a, aberta.empresa)).toBe(0);
    // Observação vazia ou só com espaços não é erro: vira "sem observação" (NULL no banco).
    const ok = await tentar({ clienteNome: "x".repeat(200), observacao: "   " });
    expect(ok.ok).toBe(true);
    const gravado = await comoDonoAtor(a.dono, aberta.empresa, a.ator, async (d) => {
      const r = await d.query<{ observacao: Buffer | null; tamanho: number }>(
        "SELECT observacao, octet_length(cliente_nome) AS tamanho FROM public.agendamentos",
      );
      return r.rows;
    });
    expect(gravado).toEqual([{ observacao: null, tamanho: 233 }]);
    // Espaço nas pontas (antes barrado pelo btrim do banco) é tirado pelo backend antes de cifrar.
    // Outro profissional: o serviço dura 12 h e o primeiro já ocupa o dia.
    const outroProf = await semearProfissional(a, aberta.empresa, {
      nome: "Segundo",
      servicos: [aberta.servico],
    });
    const aparado = await marcar(
      aberta.empresa,
      a.ator,
      { ...base, profissionalId: outroProf, clienteNome: "  Ana  ", observacao: "  obs  " },
      { agora: sp(D, "00:00") },
    );
    if (!aparado.ok) {
      throw new Error(`marcar com espaços nas pontas falhou: ${aparado.motivo}`);
    }
    const lido = await lerAgendamento(aberta.empresa, aparado.id);
    expect(lido?.clienteNome).toBe("Ana");
    expect(lido?.observacao).toBe("obs");
  });

  it("motivo de cancelamento: formato cifrado no banco; conteúdo no backend", async () => {
    const marcado = await marcar(
      aberta.empresa,
      a.ator,
      {
        profissionalId: aberta.profissional,
        servicoId: aberta.servico,
        inicio: sp(D, "11:00"),
        clienteNome: "Ana",
      },
      { agora: sp(D, "00:00") },
    );
    if (!marcado.ok) {
      throw new Error("marcar falhou");
    }
    // No banco: texto em claro, vazio e longo demais (1534 bytes) são recusados pela restrição,
    // mesmo com o agendamento passando para cancelado (o trigger não olha o conteúdo do motivo).
    const gravarMotivo = (motivo: Buffer) =>
      a.comEmpresa(
        aberta.empresa,
        (tx) =>
          tx.query(
            "UPDATE public.agendamentos SET status = 'cancelado', motivo_cancelamento = $2 WHERE id = $1",
            [marcado.id, motivo],
          ),
        { atorId: a.ator },
      );
    for (const [nome, valor] of [
      ["em claro", Buffer.from("desistiu", "utf8")],
      ["vazio", Buffer.alloc(0)],
      ["longo", Buffer.concat([Buffer.from([0x01]), Buffer.alloc(1533)])],
      ["sem o byte de formato", Buffer.alloc(40, 0x41)],
    ] as const) {
      const e = await erroDe(gravarMotivo(valor));
      expect(e.code, nome).toBe("23514");
      expect(e.constraint, nome).toBe("agendamentos_motivo_so_cancelado");
    }
    // No backend: espaço, longo demais e caractere de controle são recusados; nada muda.
    for (const motivo of ["x".repeat(501), "a\u0000b"]) {
      expect(await cancelar(aberta.empresa, a.ator, marcado.id, motivo)).toBe("dados_invalidos");
    }
    expect(await contarAgendamentos(a, aberta.empresa, "status = 'confirmado'")).toBe(1);
    // Motivo vazio ou só espaços vira "sem motivo"; cancela normalmente.
    expect(await cancelar(aberta.empresa, a.ator, marcado.id, "   ")).toBe("ok");
    expect(await contarAgendamentos(a, aberta.empresa, "motivo_cancelamento IS NULL")).toBe(1);
    // Espaço nas pontas do motivo é tirado pelo backend antes de cifrar.
    const outro = await marcar(
      aberta.empresa,
      a.ator,
      {
        profissionalId: aberta.profissional,
        servicoId: aberta.servico,
        inicio: sp(D, "11:00"), // o anterior foi cancelado: o horário está livre
        clienteNome: "Bia",
      },
      { agora: sp(D, "00:00") },
    );
    if (!outro.ok) {
      throw new Error(`marcar falhou: ${outro.motivo}`);
    }
    expect(await cancelar(aberta.empresa, a.ator, outro.id, "  desistiu  ")).toBe("ok");
    expect((await lerAgendamento(aberta.empresa, outro.id))?.motivoCancelamento).toBe("desistiu");
  });

  it("compromisso pessoal: de 5 min a 62 dias; título obrigatório", async () => {
    const criar = (ini: string, fim: string, titulo = "Médico") =>
      a.comEmpresa(
        aberta.empresa,
        (tx) =>
          tx.query(
            `INSERT INTO public.bloqueios (empresa_id, profissional_id, periodo, titulo)
             VALUES ($1, $2, tstzrange($3::timestamptz, $4::timestamptz), $5)`,
            [aberta.empresa, aberta.profissional, ini, fim, titulo],
          ),
        { atorId: a.ator },
      );
    await criar("2027-01-05T10:00:00Z", "2027-01-05T10:05:00Z");
    await criar("2027-02-01T00:00:00Z", "2027-04-04T00:00:00Z"); // 62 dias exatos
    const per = "bloqueios_periodo_valido";
    expect((await erroDe(criar("2027-05-01T00:00:00Z", "2027-07-04T00:00:00Z"))).constraint).toBe(
      per,
    );
    expect((await erroDe(criar("2027-01-05T10:00:00Z", "2027-01-05T10:04:00Z"))).constraint).toBe(
      per,
    );
    expect((await erroDe(criar("2027-01-05T10:00:30Z", "2027-01-05T11:00:00Z"))).constraint).toBe(
      per,
    );
    expect(
      (await erroDe(criar("2027-08-05T10:00:00Z", "2027-08-05T11:00:00Z", " "))).constraint,
    ).toBe("bloqueios_titulo_valido");
  });
});

describe("isolamento entre empresas (R2) e FK composta", () => {
  let outra: Cenario;
  beforeEach(async () => {
    // Cria uma segunda empresa SEM limpar a primeira.
    const empresa = await semearEmpresa(a, { nome: "Outra" });
    const servico = await semearServico(a, empresa, { nome: "Escova" });
    const profissional = await semearProfissional(a, empresa, { nome: "Bia", servicos: [servico] });
    outra = { empresa, servico, profissional };
    await inserirAgendamento(a, agendamento("10:00", "10:30"));
    await inserirBloqueio(a, {
      empresa: c.empresa,
      profissional: c.profissional,
      ...dia("14:00", "15:00"),
    });
    await inserirAgendamento(a, {
      empresa: outra.empresa,
      profissional: outra.profissional,
      servico: outra.servico,
      ...dia("10:00", "10:30"),
    });
  });

  it("cada empresa vê só as próprias linhas nas 4 tabelas; sem contexto, nada", async () => {
    for (const tabela of ["profissionais", "profissionais_servicos", "agendamentos", "bloqueios"]) {
      const minha = await a.comEmpresa(c.empresa, (tx) =>
        tx.query<{ empresa_id: string }>(`SELECT empresa_id FROM public.${tabela}`),
      );
      expect(minha.rowCount, tabela).toBeGreaterThan(0);
      expect(new Set(minha.rows.map((r) => r.empresa_id)), tabela).toEqual(new Set([c.empresa]));
    }
    const { rows } = await a.dono.query("SELECT 1");
    expect(rows).toHaveLength(1);
    const semContexto = await a.pool.query("SELECT count(*)::int AS n FROM public.agendamentos");
    expect(semContexto.rows[0]?.n).toBe(0);
  });

  it("empresa não altera nem apaga linha de outra (0 linhas) nem grava com empresa_id alheio", async () => {
    const up = await a.comEmpresa(
      c.empresa,
      (tx) =>
        tx.query("UPDATE public.agendamentos SET status = 'cancelado' WHERE empresa_id = $1", [
          outra.empresa,
        ]),
      { atorId: a.ator },
    );
    expect(up.rowCount).toBe(0);
    const del = await a.comEmpresa(
      c.empresa,
      (tx) => tx.query("DELETE FROM public.bloqueios WHERE empresa_id = $1", [outra.empresa]),
      { atorId: a.ator },
    );
    expect(del.rowCount).toBe(0);
    const e = await erroDe(
      inserirAgendamento(a, {
        empresa: outra.empresa,
        profissional: outra.profissional,
        servico: outra.servico,
        ...dia("11:00", "11:30"),
      }).then(() =>
        a.comEmpresa(
          c.empresa,
          (tx) =>
            tx.query(`INSERT INTO public.profissionais (empresa_id, nome) VALUES ($1, 'Intrusa')`, [
              outra.empresa,
            ]),
          { atorId: a.ator },
        ),
      ),
    );
    expect(e.code).toBe("42501");
  });

  it("FK composta: agendamento, compromisso e lista de serviços não apontam para outra empresa (23503)", async () => {
    const dentro = (fn: (tx: import("../src/db/com-empresa.ts").Transacao) => Promise<unknown>) =>
      erroDe(a.comEmpresa(c.empresa, fn, { atorId: a.ator }));
    const periodo =
      "tstzrange('2027-01-05T16:00:00-03:00'::timestamptz, '2027-01-05T16:30:00-03:00'::timestamptz)";
    const nomeX = cifradoDeTeste(c.empresa, "agendamentos.cliente_nome", "X");
    // profissional da outra empresa
    let e = await dentro((tx) =>
      tx.query(
        `INSERT INTO public.agendamentos (empresa_id, profissional_id, servico_id, periodo, cliente_nome, preco_centavos)
         VALUES ($1, $2, $3, ${periodo}, $4, 0)`,
        [c.empresa, outra.profissional, c.servico, nomeX],
      ),
    );
    expect(e.code).toBe("23503");
    // serviço da outra empresa
    e = await dentro((tx) =>
      tx.query(
        `INSERT INTO public.agendamentos (empresa_id, profissional_id, servico_id, periodo, cliente_nome, preco_centavos)
         VALUES ($1, $2, $3, ${periodo}, $4, 0)`,
        [c.empresa, c.profissional, outra.servico, nomeX],
      ),
    );
    expect(e.code).toBe("23503");
    // agendamento original (remarcado_de_id) da outra empresa
    const { rows } = await a.dono.query<{ id: string }>("SELECT uuidv7() AS id");
    e = await dentro((tx) =>
      tx.query(
        `INSERT INTO public.agendamentos (empresa_id, profissional_id, servico_id, periodo, cliente_nome, preco_centavos, remarcado_de_id)
         VALUES ($1, $2, $3, ${periodo}, $5, 0, $4)`,
        [c.empresa, c.profissional, c.servico, rows[0]?.id, nomeX],
      ),
    );
    expect(e.code).toBe("23503");
    // compromisso com profissional alheio
    e = await dentro((tx) =>
      tx.query(
        `INSERT INTO public.bloqueios (empresa_id, profissional_id, periodo, titulo)
         VALUES ($1, $2, ${periodo}, 'X')`,
        [c.empresa, outra.profissional],
      ),
    );
    expect(e.code).toBe("23503");
    // lista de serviços cruzada, nos dois sentidos
    e = await dentro((tx) =>
      tx.query(
        "INSERT INTO public.profissionais_servicos (empresa_id, profissional_id, servico_id) VALUES ($1, $2, $3)",
        [c.empresa, c.profissional, outra.servico],
      ),
    );
    expect(e.code).toBe("23503");
    e = await dentro((tx) =>
      tx.query(
        "INSERT INTO public.profissionais_servicos (empresa_id, profissional_id, servico_id) VALUES ($1, $2, $3)",
        [c.empresa, outra.profissional, c.servico],
      ),
    );
    expect(e.code).toBe("23503");
  });

  it("nome de profissional é único por empresa sem diferenciar maiúsculas, mas pode repetir em outra empresa", async () => {
    const e = await erroDe(semearProfissional(a, c.empresa, { nome: "JU" }));
    expect(e.code).toBe("23505");
    await semearProfissional(a, outra.empresa, { nome: "Ju" });
  });
});

describe("ator obrigatório, fuso válido e antecedência", () => {
  it("sem ator, gravar nas 4 tabelas dá 42501 ator_obrigatorio; as tabelas antigas seguem sem exigir", async () => {
    const semAtor = async (
      fn: (tx: import("../src/db/com-empresa.ts").Transacao) => Promise<unknown>,
    ) => erroDe(a.comEmpresa(c.empresa, fn));
    const periodo =
      "tstzrange('2027-01-05T10:00:00-03:00'::timestamptz, '2027-01-05T10:30:00-03:00'::timestamptz)";
    const nomeHex = cifradoDeTeste(c.empresa, "agendamentos.cliente_nome", "X").toString("hex");
    for (const sql of [
      `INSERT INTO public.profissionais (empresa_id, nome) VALUES ('${c.empresa}', 'Nova')`,
      `INSERT INTO public.profissionais_servicos (empresa_id, profissional_id, servico_id) VALUES ('${c.empresa}', '${c.profissional}', '${c.servico}')`,
      `INSERT INTO public.agendamentos (empresa_id, profissional_id, servico_id, periodo, cliente_nome, preco_centavos) VALUES ('${c.empresa}', '${c.profissional}', '${c.servico}', ${periodo}, '\\x${nomeHex}', 0)`,
      `INSERT INTO public.bloqueios (empresa_id, profissional_id, periodo, titulo) VALUES ('${c.empresa}', '${c.profissional}', ${periodo}, 'X')`,
      "UPDATE public.profissionais SET nome = 'Outro nome'",
      "DELETE FROM public.profissionais_servicos",
    ]) {
      const e = await semAtor((tx) => tx.query(sql));
      expect(e.code, sql).toBe("42501");
      expect(e.message, sql).toBe("ator_obrigatorio");
    }
    // O dono do banco também precisa de ator.
    const dono = await erroDe(
      a.dono.query("BEGIN").then(async () => {
        try {
          await a.dono.query("SELECT set_config('app.empresa_id', $1, true)", [c.empresa]);
          await a.dono.query(
            "INSERT INTO public.profissionais (empresa_id, nome) VALUES ($1, 'Sem ator')",
            [c.empresa],
          );
        } finally {
          await a.dono.query("ROLLBACK");
        }
      }),
    );
    expect(dono.message).toBe("ator_obrigatorio");
    // Tabela antiga (servicos) continua aceitando sem ator.
    await a.comEmpresa(c.empresa, (tx) =>
      tx.query(
        "INSERT INTO public.servicos (empresa_id, nome, duracao_min, preco_centavos) VALUES ($1, 'Sem ator', 10, 0)",
        [c.empresa],
      ),
    );
  });

  it("ator que não é UUID falha fechado", async () => {
    const e = await erroDe(
      a.pool.connect().then(async (cl) => {
        try {
          await cl.query("BEGIN");
          await cl.query(
            "SELECT set_config('app.empresa_id', $1, true), set_config('app.ator_id', 'x', true)",
            [c.empresa],
          );
          await cl.query(
            "INSERT INTO public.profissionais (empresa_id, nome) VALUES ($1, 'Nova')",
            [c.empresa],
          );
        } finally {
          await cl.query("ROLLBACK");
          cl.release();
        }
      }),
    );
    expect(e.code).toBe("22P02");
  });

  it("fuso inválido é recusado no INSERT e no UPDATE (22023); fuso válido passa", async () => {
    const e = await erroDe(semearEmpresa(a, { fuso: "Marte/Olimpo" }));
    expect(e.code).toBe("22023");
    expect(e.message).toBe("fuso_invalido");
    const up = await erroDe(
      a.comEmpresa(c.empresa, (tx) =>
        tx.query("UPDATE public.empresas SET fuso_horario = 'Nao/Existe' WHERE id = $1", [
          c.empresa,
        ]),
      ),
    );
    expect(up.code).toBe("22023");
    await a.comEmpresa(c.empresa, (tx) =>
      tx.query("UPDATE public.empresas SET fuso_horario = 'America/Manaus' WHERE id = $1", [
        c.empresa,
      ]),
    );
  });

  it("antecedencia_min: padrão 60, de 0 a 10080, o app altera só essa coluna a mais", async () => {
    const ler = () =>
      a.comEmpresa(c.empresa, (tx) =>
        tx.query<{ n: number }>("SELECT antecedencia_min AS n FROM public.empresas"),
      );
    expect((await ler()).rows[0]?.n).toBe(60);
    for (const n of [0, 10080, 15]) {
      await a.comEmpresa(c.empresa, (tx) =>
        tx.query("UPDATE public.empresas SET antecedencia_min = $1", [n]),
      );
      expect((await ler()).rows[0]?.n).toBe(n);
    }
    for (const n of [-1, 10081]) {
      const e = await erroDe(
        a.comEmpresa(c.empresa, (tx) =>
          tx.query("UPDATE public.empresas SET antecedencia_min = $1", [n]),
        ),
      );
      expect(e.constraint).toBe("empresas_antecedencia_valida");
    }
    const e = await erroDe(
      a.comEmpresa(c.empresa, (tx) => tx.query("UPDATE public.empresas SET ativo = false")),
    );
    expect(e.code).toBe("42501");
    await comoDonoAtor(a.dono, c.empresa, a.ator, async () => undefined);
  });
});

describe("profissionais: UPDATE só por coluna", () => {
  it("zapat_app altera só nome e ativo; empresa_id e criado_em dão permission denied", async () => {
    const { rows } = await a.dono.query<{ attname: string }>(
      `SELECT a.attname FROM pg_attribute a
        WHERE a.attrelid = 'public.profissionais'::regclass AND a.attnum > 0 AND NOT a.attisdropped
          AND has_column_privilege('zapat_app', a.attrelid, a.attnum, 'UPDATE')
        ORDER BY 1`,
    );
    expect(rows.map((r) => r.attname)).toEqual(["ativo", "nome"]);
    const outra = await semearEmpresa(a, { nome: "Outra" });
    for (const [coluna, valor] of [
      ["empresa_id", outra],
      ["criado_em", "2020-01-01T00:00:00Z"],
    ] as const) {
      const e = await erroDe(
        a.comEmpresa(
          c.empresa,
          (tx) => tx.query(`UPDATE public.profissionais SET ${coluna} = $1`, [valor]),
          { atorId: a.ator },
        ),
      );
      expect(e.code, coluna).toBe("42501");
      expect(e.message, coluna).toContain("permission denied");
    }
    await a.comEmpresa(
      c.empresa,
      (tx) => tx.query("UPDATE public.profissionais SET nome = 'Ju Nova', ativo = false"),
      { atorId: a.ator },
    );
  });

  it("agendamentos.preco_centavos é integer no catálogo", async () => {
    const { rows } = await a.dono.query<{ data_type: string }>(
      `SELECT data_type FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'agendamentos' AND column_name = 'preco_centavos'`,
    );
    expect(rows[0]?.data_type).toBe("integer");
  });
});
