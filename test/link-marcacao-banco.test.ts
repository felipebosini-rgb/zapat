import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { agendaDoDia, cancelar, lerAgendamento, marcar, remarcar } from "../src/db/agenda.ts";
import type { Cofre } from "../src/db/chaves.ts";
import { acharOuCriarCliente, clientePorTelefone } from "../src/db/clientes.ts";
import { diaDeHoje as hojeDaEmpresa } from "../src/db/disponibilidade.ts";

import { criarLinkMarcacao, ErroLinkMarcacao } from "../src/db/link-marcacao.ts";
import { gradeDoDia } from "../src/db/link-publico.ts";
import { contarMarcacoesDoLinkHoje } from "../src/db/link-resumo.ts";
import { ErroSemPermissao, type Plataforma } from "../src/db/plataforma.ts";
import { LIMITE_FUTUROS_LINK_POR_TELEFONE } from "../src/dominio/agenda.ts";
import { ATOR_LINK_PUBLICO } from "../src/dominio/atores.ts";
import { parseContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { gerarCodigoLink } from "../src/seguranca/token.ts";
import {
  type Ambiente,
  abrirAmbiente,
  cifradoDeTeste,
  comoDonoAtor,
  decifradoDeTeste,
  diaDeHoje,
  erroDe,
  fecharAmbiente,
  inserirAgendamento,
  inserirBloqueio,
  limparTudo,
  paresSobrepostos,
  semearEmpresa,
  semearProfissional,
  semearServico,
  sp,
} from "./ajudantes/agenda.ts";
import { maisDias, plataformaDe, semearLink, sessaoDe } from "./ajudantes/link.ts";
import {
  agendamentosDe,
  auditoriaDe,
  clientesDe,
  fone,
  gestoesDe,
  hashDe,
  type LinkDeTeste,
  linkDe,
  type MundoLink,
  mundoLink,
  permitirMarcar,
  semearAgendamentoDoLink,
  tokenNovo,
  validaDesdeDe,
} from "./ajudantes/link-marcacao.ts";

let a: Ambiente;
let plat: Plataforma;
let link: LinkDeTeste;

beforeAll(async () => {
  a = await abrirAmbiente();
  plat = plataformaDe(a);
  link = linkDe(a);
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const NOME = "Maria da Silva";

interface OpcoesMarcar {
  telefone?: string;
  nome?: string;
  token?: string;
  servico?: string;
  profissional?: string;
}

/** Marca pelo link, a partir de um dia "AAAA-MM-DD" e hora local de São Paulo. */
const marcarLink = (m: MundoLink, dia: string, hora: string, o: OpcoesMarcar = {}) =>
  link.marcarPeloLink(
    m.empresa,
    {
      servicoId: o.servico ?? m.servico,
      profissionalId: o.profissional ?? m.profissional,
      inicio: sp(dia, hora),
      nome: o.nome ?? NOME,
      telefone: o.telefone ?? fone(1),
    },
    o.token ?? tokenNovo(),
  );

/** Marca e devolve o token, falhando se a marcação for recusada. */
async function marcarOk(
  m: MundoLink,
  dia: string,
  hora: string,
  o: OpcoesMarcar = {},
): Promise<string> {
  const token = o.token ?? tokenNovo();
  const r = await marcarLink(m, dia, hora, { ...o, token });
  if (!r.ok) {
    throw new Error(`marcação recusada em ${dia} ${hora}`);
  }
  return token;
}

const status = async (m: MundoLink, token: string) =>
  (await link.gestaoPorToken(m.empresa, token, false))?.estado;

const comoLinkTx = <T>(
  empresa: EmpresaId,
  fn: (tx: import("../src/db/com-empresa.ts").Transacao) => Promise<T>,
) => a.comEmpresa(empresa, fn, { atorId: ATOR_LINK_PUBLICO });

// ---------------------------------------------------------------------------------------------
// M1. catálogo
// ---------------------------------------------------------------------------------------------

describe("M1. catálogo: restrições, tabela de gestão e funções de plataforma", () => {
  it("origem aceita 'painel' e 'link', recusa o resto (agendamentos_origem_valida)", async () => {
    const { rows } = await a.dono.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conname = 'agendamentos_origem_valida'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.def).toMatch(/painel/);
    expect(rows[0]?.def).toMatch(/link/);
    expect(rows[0]?.def).not.toMatch(/whatsapp/);

    const m = await mundoLink(a);
    const cliente = await acharOuCriarCliente(m.empresa, a.ator, {
      nome: NOME,
      telefone: fone(1),
    });
    const inserir = (origem: string) =>
      a.comEmpresa(
        m.empresa,
        (tx) =>
          tx.query(
            `INSERT INTO public.agendamentos
               (empresa_id, profissional_id, servico_id, periodo, cliente_nome, preco_centavos,
                origem, cliente_id)
             VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), $6, 0, $7, $8)`,
            [
              m.empresa,
              m.profissional,
              m.servico,
              sp(diaDeHoje(3), "10:00"),
              sp(diaDeHoje(3), "10:30"),
              cifradoDeTeste(m.empresa, "agendamentos.cliente_nome", NOME),
              origem,
              cliente.id,
            ],
          ),
        { atorId: a.ator },
      );
    const e = await erroDe(inserir("whatsapp"));
    expect(e.code).toBe("23514");
    expect(e.constraint).toBe("agendamentos_origem_valida");
  });

  it("cliente_id: FK composta (empresa_id, cliente_id) e link exige cliente", async () => {
    const { rows } = await a.dono.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conname = 'agendamentos_cliente_fk'`,
    );
    expect(rows[0]?.def).toBe(
      "FOREIGN KEY (empresa_id, cliente_id) REFERENCES clientes(empresa_id, id)",
    );
    const tem = await a.dono.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conname = 'agendamentos_link_tem_cliente'`,
    );
    expect(tem.rows[0]?.def).toMatch(/origem <> 'link'/);
    expect(tem.rows[0]?.def).toMatch(/cliente_id IS NOT NULL/);

    const m = await mundoLink(a);
    const e = await erroDe(
      comoLinkTx(m.empresa, (tx) =>
        tx.query(
          `INSERT INTO public.agendamentos
             (empresa_id, profissional_id, servico_id, periodo, cliente_nome, preco_centavos, origem)
           VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), $6, 0, 'link')`,
          [
            m.empresa,
            m.profissional,
            m.servico,
            sp(diaDeHoje(3), "10:00"),
            sp(diaDeHoje(3), "10:30"),
            cifradoDeTeste(m.empresa, "agendamentos.cliente_nome", NOME),
          ],
        ),
      ),
    );
    expect(e.code).toBe("23514");
    expect(e.constraint).toBe("agendamentos_link_tem_cliente");
  });

  it("agendamentos_gestao: RLS + FORCE, só SELECT e INSERT, 32 bytes, UNIQUE e os dois triggers", async () => {
    const t = "public.agendamentos_gestao";
    const rls = await a.dono.query<{ rls: boolean; forca: boolean }>(
      `SELECT relrowsecurity AS rls, relforcerowsecurity AS forca FROM pg_class WHERE oid = $1::regclass`,
      [t],
    );
    expect(rls.rows[0]).toEqual({ rls: true, forca: true });
    const pol = await a.dono.query<{ polname: string }>(
      "SELECT polname FROM pg_policy WHERE polrelid = $1::regclass",
      [t],
    );
    expect(pol.rows.map((r) => r.polname)).toEqual(["isolamento_empresa"]);

    for (const [privilegio, esperado] of [
      ["SELECT", true],
      ["INSERT", true],
      ["UPDATE", false],
      ["DELETE", false],
      ["TRUNCATE", false],
      ["REFERENCES", false],
      ["TRIGGER", false],
    ] as const) {
      const r = await a.dono.query<{ tem: boolean }>(
        "SELECT has_table_privilege('zapat_app', $1, $2) AS tem",
        [t, privilegio],
      );
      expect(r.rows[0]?.tem, privilegio).toBe(esperado);
    }
    const colunas = await a.dono.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'agendamentos_gestao'`,
    );
    for (const { column_name } of colunas.rows) {
      const r = await a.dono.query<{ tem: boolean }>(
        "SELECT has_column_privilege('zapat_app', $1, $2, 'UPDATE') AS tem",
        [t, column_name],
      );
      expect(r.rows[0]?.tem, `UPDATE em ${column_name}`).toBe(false);
    }
    const publico = await a.dono.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM information_schema.role_table_grants
        WHERE table_schema = 'public' AND table_name = 'agendamentos_gestao' AND grantee = 'PUBLIC'`,
    );
    expect(publico.rows[0]?.n).toBe(0);

    const trg = await a.dono.query<{ tgname: string }>(
      `SELECT tgname FROM pg_trigger WHERE tgrelid = $1::regclass AND NOT tgisinternal ORDER BY tgname`,
      [t],
    );
    expect(trg.rows.map((r) => r.tgname)).toEqual([
      "agendamentos_gestao_0_exigir_ator",
      "agendamentos_gestao_valida",
    ]);
    // Sem auditoria de propósito (tabela de credencial, como as sessões).
    expect(trg.rows.some((r) => r.tgname.includes("auditoria"))).toBe(false);

    // 32 bytes e UNIQUE (empresa_id, token_hash), pelo caminho do app.
    const m = await mundoLink(a);
    const s1 = await semearAgendamentoDoLink(a, m, {
      inicio: sp(diaDeHoje(3), "10:00"),
      fim: sp(diaDeHoje(3), "10:30"),
      telefone: fone(1),
    });
    const s2 = await semearAgendamentoDoLink(a, m, {
      inicio: sp(diaDeHoje(3), "11:00"),
      fim: sp(diaDeHoje(3), "11:30"),
      telefone: fone(2),
    });
    const inserirGestao = (id: string, hash: Buffer) =>
      comoLinkTx(m.empresa, (tx) =>
        tx.query(
          "INSERT INTO public.agendamentos_gestao (agendamento_id, empresa_id, token_hash) VALUES ($1, $2, $3)",
          [id, m.empresa, hash],
        ),
      );
    // Um id que já tem gestão bate na chave primária; um hash curto bate no CHECK primeiro.
    const curto = await erroDe(inserirGestao(s1.id, Buffer.alloc(31, 1)));
    expect(curto.constraint).toBe("agendamentos_gestao_hash_tamanho");
    const longo = await erroDe(inserirGestao(s1.id, Buffer.alloc(33, 1)));
    expect(longo.constraint).toBe("agendamentos_gestao_hash_tamanho");
    const repetido = await erroDe(inserirGestao(s2.id, hashDe(s1.token)));
    expect(repetido.code).toBe("23505");
    // O mesmo agendamento não tem duas gestões (chave primária).
    const dois = await erroDe(inserirGestao(s1.id, hashDe(tokenNovo())));
    expect(dois.code).toBe("23505");
  });

  it("permitir_marcar nasce false e NOT NULL; um link semeado não marca até o dono ligar", async () => {
    const col = await a.dono.query<{
      column_default: string;
      is_nullable: string;
      data_type: string;
    }>(
      `SELECT column_default, is_nullable, data_type FROM information_schema.columns
        WHERE table_schema = 'plataforma' AND table_name = 'links_agendamento'
          AND column_name = 'permitir_marcar'`,
    );
    expect(col.rows[0]).toEqual({
      column_default: "false",
      is_nullable: "NO",
      data_type: "boolean",
    });
    const empresa = await semearEmpresa(a);
    const codigo = await semearLink(a.dono, empresa);
    expect(await plat.marcacaoDoLink(codigo)).toBeNull();
    await permitirMarcar(a, empresa);
    expect(await plat.marcacaoDoLink(codigo)).toEqual({
      empresaId: empresa,
      mostrarPrecos: false,
      gestaoValidaDesde: await validaDesdeDe(a, empresa),
    });
  });

  it("gestao_valida_desde nasce com now() e NOT NULL", async () => {
    const col = await a.dono.query<{
      column_default: string;
      is_nullable: string;
      data_type: string;
    }>(
      `SELECT column_default, is_nullable, data_type FROM information_schema.columns
        WHERE table_schema = 'plataforma' AND table_name = 'links_agendamento'
          AND column_name = 'gestao_valida_desde'`,
    );
    expect(col.rows[0]).toEqual({
      column_default: "now()",
      is_nullable: "NO",
      data_type: "timestamp with time zone",
    });
  });

  it("as 3 funções novas de plataforma: definer, dono, search_path fixo, sem PUBLIC e com EXECUTE para o app", async () => {
    const { rows } = await a.dono.query<{
      nome: string;
      dono: string;
      definer: boolean;
      config: string[] | null;
      publico: number;
      app: boolean;
    }>(
      `SELECT p.proname AS nome, pg_get_userbyid(p.proowner) AS dono, p.prosecdef AS definer,
              p.proconfig AS config,
              (SELECT count(*)::int FROM aclexplode(p.proacl) x WHERE x.grantee = 0) AS publico,
              has_function_privilege('zapat_app', p.oid, 'EXECUTE') AS app
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'plataforma'
          AND p.proname IN ('marcacao_do_link', 'permite_marcar_link', 'definir_marcar_link')
        ORDER BY p.proname`,
    );
    expect(rows.map((r) => r.nome)).toEqual([
      "definir_marcar_link",
      "marcacao_do_link",
      "permite_marcar_link",
    ]);
    for (const f of rows) {
      expect(f.dono, f.nome).toBe("zapat_owner");
      expect(f.definer, f.nome).toBe(true);
      expect(f.config, f.nome).toContain("search_path=pg_catalog");
      expect(f.publico, f.nome).toBe(0);
      expect(f.app, f.nome).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// M2. ator de sistema
// ---------------------------------------------------------------------------------------------

describe("M2. ator de sistema: o link só mexe no que é do link, e só ele cria 'pelo link'", () => {
  it("a constante do TypeScript é a do SQL, é um ator válido e não existe em plataforma.contas", async () => {
    expect(ATOR_LINK_PUBLICO).toBe("00000000-0000-4000-8000-000000000001");
    expect(parseContaId(ATOR_LINK_PUBLICO)).toBe(ATOR_LINK_PUBLICO);
    const { rows } = await a.dono.query<{ prosrc: string }>(
      `SELECT p.prosrc FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'app' AND p.proname IN ('agendamento_ator_link', 'agendamento_gestao_valida')`,
    );
    expect(rows).toHaveLength(2);
    for (const f of rows) {
      expect(f.prosrc).toContain(ATOR_LINK_PUBLICO);
    }
    const conta = await a.dono.query("SELECT 1 FROM plataforma.contas WHERE id = $1", [
      ATOR_LINK_PUBLICO,
    ]);
    expect(conta.rowCount).toBe(0);
  });

  it("o ator do link não grava origem 'painel' nem altera agendamento do painel", async () => {
    const m = await mundoLink(a);
    const dia = diaDeHoje(3);
    const doPainel = await inserirAgendamento(a, {
      empresa: m.empresa,
      profissional: m.profissional,
      servico: m.servico,
      inicio: sp(dia, "10:00"),
      fim: sp(dia, "10:30"),
    });
    const inserir = await erroDe(
      comoLinkTx(m.empresa, (tx) =>
        tx.query(
          `INSERT INTO public.agendamentos
             (empresa_id, profissional_id, servico_id, periodo, cliente_nome, preco_centavos)
           VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), $6, 0)`,
          [
            m.empresa,
            m.profissional,
            m.servico,
            sp(dia, "11:00"),
            sp(dia, "11:30"),
            cifradoDeTeste(m.empresa, "agendamentos.cliente_nome", NOME),
          ],
        ),
      ),
    );
    expect(inserir.code).toBe("42501");
    expect(inserir.message).toBe("ator_link_fora_do_link");

    for (const novo of ["cancelado", "remarcado"]) {
      const alterar = await erroDe(
        comoLinkTx(m.empresa, (tx) =>
          tx.query("UPDATE public.agendamentos SET status = $2 WHERE id = $1", [doPainel, novo]),
        ),
      );
      expect(alterar.code, novo).toBe("42501");
      expect(alterar.message, novo).toBe("ator_link_fora_do_link");
    }
    expect((await agendamentosDe(a, m.empresa))[0]?.status).toBe("confirmado");
  });

  it("o painel não fabrica 'pelo link': origem 'link' sem remarcado_de_id é recusada para qualquer conta", async () => {
    const m = await mundoLink(a);
    const cliente = await acharOuCriarCliente(m.empresa, a.ator, { nome: NOME, telefone: fone(1) });
    const e = await erroDe(
      a.comEmpresa(
        m.empresa,
        (tx) =>
          tx.query(
            `INSERT INTO public.agendamentos
               (empresa_id, profissional_id, servico_id, periodo, cliente_nome, preco_centavos,
                origem, cliente_id)
             VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), $6, 0, 'link', $7)`,
            [
              m.empresa,
              m.profissional,
              m.servico,
              sp(diaDeHoje(3), "10:00"),
              sp(diaDeHoje(3), "10:30"),
              cifradoDeTeste(m.empresa, "agendamentos.cliente_nome", NOME),
              cliente.id,
            ],
          ),
        { atorId: a.ator },
      ),
    );
    expect(e.code).toBe("42501");
    expect(e.message).toBe("origem_link_sem_ator_link");
    // Nem o dono do banco fabrica.
    const dono = await erroDe(
      comoDonoAtor(a.dono, m.empresa, a.ator, (c) =>
        c.query(
          `INSERT INTO public.agendamentos
             (empresa_id, profissional_id, servico_id, periodo, cliente_nome, preco_centavos,
              origem, cliente_id)
           VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), $6, 0, 'link', $7)`,
          [
            m.empresa,
            m.profissional,
            m.servico,
            sp(diaDeHoje(3), "10:00"),
            sp(diaDeHoje(3), "10:30"),
            cifradoDeTeste(m.empresa, "agendamentos.cliente_nome", NOME),
            cliente.id,
          ],
        ),
      ),
    );
    expect(dono.message).toBe("origem_link_sem_ator_link");
    expect(await agendamentosDe(a, m.empresa)).toEqual([]);
  });

  it("o painel remarca um agendamento do link (a remarcação passa) e mantém origem e cliente", async () => {
    const m = await mundoLink(a);
    const dia = diaDeHoje(3);
    const token = await marcarOk(m, dia, "10:00");
    const [antes] = await agendamentosDe(a, m.empresa);
    const r = await remarcar(m.empresa, a.ator, {
      agendamentoId: antes?.id ?? "",
      novoInicio: sp(dia, "15:00"),
    });
    expect(r.ok).toBe(true);
    const todos = await agendamentosDe(a, m.empresa);
    expect(todos.map((x) => x.status)).toEqual(["remarcado", "confirmado"]);
    expect(todos[1]).toMatchObject({ origem: "link", cliente_id: antes?.cliente_id });
    expect(await status(m, token)).toBe("remarcado");
  });

  it("remarcação com origem ou cliente trocados é recusada (remarcacao_inconsistente)", async () => {
    const m = await mundoLink(a);
    const dia = diaDeHoje(3);
    await marcarOk(m, dia, "10:00", { telefone: fone(1) });
    const outro = await acharOuCriarCliente(m.empresa, a.ator, {
      nome: "Outra",
      telefone: fone(2),
    });
    const [original] = await agendamentosDe(a, m.empresa);
    // O passo de remarcar que encerra o original (como o link faria).
    await comoLinkTx(m.empresa, (tx) =>
      tx.query("UPDATE public.agendamentos SET status = 'remarcado' WHERE id = $1", [original?.id]),
    );
    const filho = (origem: string, clienteId: string | null, ator: typeof a.ator) =>
      a.comEmpresa(
        m.empresa,
        (tx) =>
          tx.query(
            `INSERT INTO public.agendamentos
               (empresa_id, profissional_id, servico_id, periodo, cliente_nome, preco_centavos,
                origem, cliente_id, remarcado_de_id)
             VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), $6, $7, $8, $9, $10)`,
            [
              m.empresa,
              m.profissional,
              m.servico,
              sp(dia, "15:00"),
              sp(dia, "15:30"),
              original?.cliente_nome,
              original?.preco_centavos,
              origem,
              clienteId,
              original?.id,
            ],
          ),
        { atorId: ator },
      );
    // Origem diferente da do original (painel remarcando como se fosse do painel): inconsistente.
    expect((await erroDe(filho("painel", original?.cliente_id ?? null, a.ator))).message).toBe(
      "remarcacao_inconsistente",
    );
    // Cliente diferente, ou sem cliente: inconsistente (IS DISTINCT FROM).
    expect((await erroDe(filho("link", outro.id, a.ator))).message).toBe(
      "remarcacao_inconsistente",
    );
    expect((await erroDe(filho("link", null, a.ator))).message).toBe("remarcacao_inconsistente");
    // Igual ao original: passa.
    await filho("link", original?.cliente_id ?? null, a.ator);
  });

  it("a gestão só nasce pelo ator do link, de agendamento 'link' e confirmado", async () => {
    const m = await mundoLink(a);
    const dia = diaDeHoje(3);
    const doLink = await semearAgendamentoDoLink(a, m, {
      inicio: sp(dia, "10:00"),
      fim: sp(dia, "10:30"),
      telefone: fone(1),
    });
    const cancelado = await semearAgendamentoDoLink(a, m, {
      inicio: sp(dia, "11:00"),
      fim: sp(dia, "11:30"),
      telefone: fone(2),
      status: "cancelado",
    });
    const doPainel = await inserirAgendamento(a, {
      empresa: m.empresa,
      profissional: m.profissional,
      servico: m.servico,
      inicio: sp(dia, "14:00"),
      fim: sp(dia, "14:30"),
    });
    const gravar = (ator: typeof a.ator, id: string) =>
      a.comEmpresa(
        m.empresa,
        (tx) =>
          tx.query(
            "INSERT INTO public.agendamentos_gestao (agendamento_id, empresa_id, token_hash) VALUES ($1, $2, $3)",
            [id, m.empresa, hashDe(tokenNovo())],
          ),
        { atorId: ator },
      );
    // Uma conta de pessoa: recusado, mesmo para agendamento do link.
    // (O do link já tem gestão; o cancelado e o do painel não.)
    for (const [rotulo, id] of [
      ["agendamento cancelado", cancelado.id],
      ["agendamento do painel", doPainel],
    ] as const) {
      const comLink = await erroDe(gravar(ATOR_LINK_PUBLICO, id));
      expect(comLink.code, rotulo).toBe("23514");
      expect(comLink.message, rotulo).toBe("gestao_invalida");
      const comConta = await erroDe(gravar(a.ator, id));
      expect(comConta.message, rotulo).toBe("gestao_invalida");
    }
    // Conta de pessoa em agendamento do link ainda sem gestão: nova gestão só pelo ator do link.
    const novo = await semearAgendamentoDoLink(a, m, {
      inicio: sp(dia, "15:00"),
      fim: sp(dia, "15:30"),
      telefone: fone(3),
    });
    expect(novo.id).not.toBe(doLink.id);
    expect((await gestoesDe(a, m.empresa)).length).toBe(3);
  });
});

// ---------------------------------------------------------------------------------------------
// M3 e M4. marcação feliz, cliente novo e telefone existente
// ---------------------------------------------------------------------------------------------

describe("M3. marcação feliz com cliente novo", () => {
  it("grava cliente cifrado, agendamento confirmado 'link' com preço do serviço e gestão com o hash", async () => {
    const m = await mundoLink(a);
    const dia = diaDeHoje(3);
    const token = tokenNovo();
    const r = await marcarLink(m, dia, "10:00", { token, telefone: "(11) 91000-0001", nome: NOME });
    expect(r).toEqual({ ok: true, token, repetido: false, pagamento: null });
    expect(Object.keys(r).sort()).toEqual(["ok", "pagamento", "repetido", "token"]);

    const clientes = await clientesDe(a, m.empresa);
    expect(clientes).toHaveLength(1);
    const cliente = clientes[0];
    expect(decifradoDeTeste(m.empresa, "clientes.nome", cliente?.nome as Buffer)).toBe(NOME);
    expect(decifradoDeTeste(m.empresa, "clientes.telefone", cliente?.telefone as Buffer)).toBe(
      "+5511910000001",
    );

    const ags = await agendamentosDe(a, m.empresa);
    expect(ags).toHaveLength(1);
    const ag = ags[0];
    expect(ag).toMatchObject({
      status: "confirmado",
      origem: "link",
      cliente_id: cliente?.id,
      preco_centavos: 5000,
      servico_id: m.servico,
      profissional_id: m.profissional,
      remarcado_de_id: null,
      motivo_cancelamento: null,
    });
    expect(ag?.inicio).toEqual(sp(dia, "10:00"));
    expect(ag?.fim).toEqual(sp(dia, "10:30"));
    expect(
      decifradoDeTeste(m.empresa, "agendamentos.cliente_nome", ag?.cliente_nome as Buffer),
    ).toBe(NOME);

    const gestoes = await gestoesDe(a, m.empresa);
    expect(gestoes).toHaveLength(1);
    expect(gestoes[0]?.agendamento_id).toBe(ag?.id);
    expect(gestoes[0]?.token_hash.equals(hashDe(token))).toBe(true);
    expect(await paresSobrepostos(a, m.empresa)).toBe(0);
  });

  it("a auditoria leva o ator do link; a gestão não é auditada e nenhuma linha leva o token", async () => {
    const m = await mundoLink(a);
    const token = await marcarOk(m, diaDeHoje(3), "10:00");
    const ags = await auditoriaDe(a, m.empresa, "agendamentos");
    expect(ags).toHaveLength(1);
    expect(ags[0]).toMatchObject({ acao: "inserir", ator_id: ATOR_LINK_PUBLICO });
    expect(ags[0]).toMatchObject({ depois: { origem: "link" } });
    const clientes = await auditoriaDe(a, m.empresa, "clientes");
    expect(clientes).toHaveLength(1);
    expect(clientes[0]).toMatchObject({ acao: "inserir", ator_id: ATOR_LINK_PUBLICO });
    expect(await auditoriaDe(a, m.empresa, "agendamentos_gestao")).toEqual([]);
    const tudo = await comoDonoAtor(a.dono, m.empresa, a.ator, async (c) => {
      const { rows } = await c.query<{ j: string }>(
        "SELECT to_jsonb(t)::text AS j FROM public.auditoria t",
      );
      return rows.map((r) => r.j).join("\n");
    });
    expect(tudo).not.toContain(token);
    expect(tudo).not.toContain(hashDe(token).toString("hex"));
  });
});

describe("M4. telefone que já é de um cliente cadastrado", () => {
  it("não muda o cadastro, não duplica o cliente e devolve a mesma forma", async () => {
    const m = await mundoLink(a);
    const dia = diaDeHoje(3);
    const antigo = await acharOuCriarCliente(m.empresa, a.ator, {
      nome: "Nome do Cadastro",
      telefone: "+5511910000001",
    });
    const novo = await marcarLink(m, dia, "10:00", {
      telefone: "(11) 91000-0001",
      nome: "Nome Digitado",
    });
    expect(novo.ok).toBe(true);
    expect(Object.keys(novo).sort()).toEqual(["ok", "pagamento", "repetido", "token"]);
    expect(novo).toMatchObject({ ok: true, repetido: false });

    const clientes = await clientesDe(a, m.empresa);
    expect(clientes).toHaveLength(1);
    expect(clientes[0]?.id).toBe(antigo.id);
    expect(decifradoDeTeste(m.empresa, "clientes.nome", clientes[0]?.nome as Buffer)).toBe(
      "Nome do Cadastro",
    );
    const [ag] = await agendamentosDe(a, m.empresa);
    expect(ag?.cliente_id).toBe(antigo.id);
    expect(
      decifradoDeTeste(m.empresa, "agendamentos.cliente_nome", ag?.cliente_nome as Buffer),
    ).toBe("Nome Digitado");
    expect((await clientePorTelefone(m.empresa, "11910000001"))?.nome).toBe("Nome do Cadastro");
  });
});

// ---------------------------------------------------------------------------------------------
// M5 e M6. R3 e R2: a marcação aceita exatamente o que a grade mostra como livre
// ---------------------------------------------------------------------------------------------

describe("M5. equivalência com a grade pública", () => {
  it("todo candidato 'indisponível' é recusado; o primeiro, o encaixe colado e o último livre são aceitos", async () => {
    const m = await mundoLink(a);
    const dia = diaDeHoje(4);
    await inserirBloqueio(a, {
      empresa: m.empresa,
      profissional: m.profissional,
      inicio: sp(dia, "10:00"),
      fim: sp(dia, "11:00"),
      titulo: "Dentista",
    });
    // 14:00 a 14:50: o fim (14:50) fica fora da grade de 15 em 15, mas é um encaixe colado.
    await inserirAgendamento(a, {
      empresa: m.empresa,
      profissional: m.profissional,
      servico: m.servico,
      inicio: sp(dia, "14:00"),
      fim: sp(dia, "14:50"),
    });

    const grade = await gradeDoDia(m.empresa, {
      servicoId: m.servico,
      profissionalId: m.profissional,
      dia,
    });
    const indisponiveis = grade.filter((h) => !h.livre);
    const livres = grade.filter((h) => h.livre);
    expect(indisponiveis.length).toBeGreaterThan(8);
    expect(livres.length).toBeGreaterThan(8);
    for (const h of indisponiveis) {
      const r = await link.marcarPeloLink(
        m.empresa,
        {
          servicoId: m.servico,
          profissionalId: m.profissional,
          inicio: h.inicio,
          nome: NOME,
          telefone: fone(1),
        },
        tokenNovo(),
      );
      expect(r, `indisponível ${h.rotulo}`).toEqual({ ok: false });
    }
    // Fora da grade mostrada: antes de abrir, na pausa, no fim do expediente e depois de fechar.
    for (const hora of ["08:45", "12:00", "12:15", "17:45", "18:00", "20:00"]) {
      expect(await marcarLink(m, dia, hora), hora).toEqual({ ok: false });
    }
    // Recusar não deixou nada para trás: nem cliente, nem agendamento, nem gestão.
    expect(await clientesDe(a, m.empresa)).toEqual([]);
    expect(await gestoesDe(a, m.empresa)).toEqual([]);

    expect(livres[0]?.rotulo).toBe("09:00");
    expect(livres.some((h) => h.rotulo === "14:50")).toBe(true);
    expect(livres.at(-1)?.rotulo).toBe("17:30");
    let n = 10;
    for (const hora of ["09:00", "14:50", "17:30"]) {
      const r = await marcarLink(m, dia, hora, { telefone: fone(n++) });
      expect(r.ok, hora).toBe(true);
    }
    // E a grade, depois, mostra exatamente esses horários como ocupados.
    const depois = await gradeDoDia(m.empresa, {
      servicoId: m.servico,
      profissionalId: m.profissional,
      dia,
    });
    for (const h of depois.filter((x) => ["09:00", "14:50", "17:30"].includes(x.rotulo))) {
      expect(h.livre, h.rotulo).toBe(false);
    }
    expect(await paresSobrepostos(a, m.empresa)).toBe(0);
  });
});

describe("M6. R3 e R2: limites e ids que não valem", () => {
  it("dia 59 aceita, dia 60 recusa (60 dias do link)", async () => {
    const m = await mundoLink(a);
    expect((await marcarLink(m, diaDeHoje(59), "10:00", { telefone: fone(1) })).ok).toBe(true);
    expect(await marcarLink(m, diaDeHoje(60), "10:00", { telefone: fone(2) })).toEqual({
      ok: false,
    });
    expect(await marcarLink(m, diaDeHoje(61), "10:00", { telefone: fone(3) })).toEqual({
      ok: false,
    });
  });

  it("passado, antecedência e fora da grade (10:07) são recusados; a mesma hora vale sem a antecedência", async () => {
    const m = await mundoLink(a, { antecedenciaMin: 2880 });
    const amanha = diaDeHoje(1);
    expect(await marcarLink(m, diaDeHoje(-1), "10:00")).toEqual({ ok: false });
    // Amanhã às 10:00 está a menos de 48 horas de agora, em qualquer hora do dia.
    expect(await marcarLink(m, amanha, "10:00")).toEqual({ ok: false });
    await a.dono.query("BEGIN");
    try {
      await a.dono.query("SELECT set_config('app.empresa_id', $1, true)", [m.empresa]);
      await a.dono.query("UPDATE public.empresas SET antecedencia_min = 0 WHERE id = $1", [
        m.empresa,
      ]);
      await a.dono.query("COMMIT");
    } catch (e) {
      await a.dono.query("ROLLBACK");
      throw e;
    }
    // Fora da grade de 15 minutos e sem encaixe colado: recusado, ao contrário do painel (G6).
    expect(await marcarLink(m, amanha, "10:07")).toEqual({ ok: false });
    expect((await marcarLink(m, amanha, "10:00")).ok).toBe(true);
  });

  it("serviço inativo, profissional inativo, profissional que não faz o serviço, outra empresa e ids inventados: sempre { ok: false }", async () => {
    const m = await mundoLink(a);
    const dia = diaDeHoje(3);
    const inativo = await semearServico(a, m.empresa, { nome: "Antigo", ativo: false });
    const profInativo = await semearProfissional(a, m.empresa, {
      nome: "Saiu",
      ativo: false,
      servicos: [m.servico],
    });
    const outroServico = await semearServico(a, m.empresa, { nome: "Barba" });
    const outroProf = await semearProfissional(a, m.empresa, {
      nome: "Zé",
      servicos: [outroServico],
    });
    await semearProfissional(a, m.empresa, { nome: "Com inativo", servicos: [inativo] });
    const vizinha = await mundoLink(a, { nome: "Vizinha" });
    const inventado = "019a0000-0000-7000-8000-000000000999";

    const casos: Array<[string, OpcoesMarcar]> = [
      ["serviço inativo", { servico: inativo }],
      ["profissional inativo", { profissional: profInativo }],
      ["profissional que não faz o serviço", { profissional: outroProf }],
      ["serviço da outra empresa", { servico: vizinha.servico }],
      ["profissional da outra empresa", { profissional: vizinha.profissional }],
      ["serviço inventado", { servico: inventado }],
      ["profissional inventado", { profissional: inventado }],
      ["servico fora do formato", { servico: "nao-e-uuid" }],
    ];
    for (const [rotulo, o] of casos) {
      const r = await marcarLink(m, dia, "10:00", o);
      expect(r, rotulo).toEqual({ ok: false });
      expect(Object.keys(r), rotulo).toEqual(["ok"]);
    }
    expect(await agendamentosDe(a, m.empresa)).toEqual([]);
    expect(await agendamentosDe(a, vizinha.empresa)).toEqual([]);
    expect(await clientesDe(a, m.empresa)).toEqual([]);
  });

  it("entrada inválida (nome, telefone, token, instante) é recusada sem gravar nada", async () => {
    const m = await mundoLink(a);
    const dia = diaDeHoje(3);
    const casos: Array<[string, () => ReturnType<typeof marcarLink>]> = [
      ["nome vazio", () => marcarLink(m, dia, "10:00", { nome: "   " })],
      ["nome longo", () => marcarLink(m, dia, "10:00", { nome: "x".repeat(201) })],
      ["nome com controle", () => marcarLink(m, dia, "10:00", { nome: "Ana\u0000" })],
      ["telefone inválido", () => marcarLink(m, dia, "10:00", { telefone: "123" })],
      ["token curto", () => marcarLink(m, dia, "10:00", { token: "curto" })],
      [
        "início com segundos",
        () =>
          link.marcarPeloLink(
            m.empresa,
            {
              servicoId: m.servico,
              profissionalId: m.profissional,
              inicio: new Date(sp(dia, "10:00").getTime() + 5000),
              nome: NOME,
              telefone: fone(1),
            },
            tokenNovo(),
          ),
      ],
    ];
    for (const [rotulo, fazer] of casos) {
      expect(await fazer(), rotulo).toEqual({ ok: false });
    }
    expect(await agendamentosDe(a, m.empresa)).toEqual([]);
    expect(await clientesDe(a, m.empresa)).toEqual([]);
  });

  it("empresa inativa ou inexistente recusa", async () => {
    const m = await mundoLink(a);
    await comoDonoAtor(a.dono, m.empresa, a.ator, (c) =>
      c.query("UPDATE public.empresas SET ativo = false WHERE id = $1", [m.empresa]),
    );
    expect(await marcarLink(m, diaDeHoje(3), "10:00")).toEqual({ ok: false });
    const sumida = await link.marcarPeloLink(
      "019a0000-0000-7000-8000-000000000999" as EmpresaId,
      {
        servicoId: m.servico,
        profissionalId: m.profissional,
        inicio: sp(diaDeHoje(3), "10:00"),
        nome: NOME,
        telefone: fone(1),
      },
      tokenNovo(),
    );
    expect(sumida).toEqual({ ok: false });
  });
});

// ---------------------------------------------------------------------------------------------
// M7. limite de futuros por telefone
// ---------------------------------------------------------------------------------------------

describe("M7. no máximo 2 futuros por telefone, por empresa, pelo link", () => {
  it("a constante vale 2: o terceiro é recusado e o primeiro continua válido", async () => {
    expect(LIMITE_FUTUROS_LINK_POR_TELEFONE).toBe(2);
    const m = await mundoLink(a);
    expect((await marcarLink(m, diaDeHoje(3), "10:00")).ok).toBe(true);
    expect((await marcarLink(m, diaDeHoje(3), "11:00")).ok).toBe(true);
    expect(await marcarLink(m, diaDeHoje(3), "15:00")).toEqual({ ok: false });
    expect(await clientesDe(a, m.empresa)).toHaveLength(1);
    expect((await agendamentosDe(a, m.empresa)).length).toBe(2);
  });

  it("cancelar libera uma vaga", async () => {
    const m = await mundoLink(a);
    const t1 = await marcarOk(m, diaDeHoje(3), "10:00");
    await marcarOk(m, diaDeHoje(3), "11:00");
    expect(await marcarLink(m, diaDeHoje(3), "15:00")).toEqual({ ok: false });
    expect(await link.cancelarPeloLink(m.empresa, t1)).toBe("ok");
    expect((await marcarLink(m, diaDeHoje(3), "15:00")).ok).toBe(true);
  });

  it("agendamento passado, do painel (mesmo cliente) e de outra empresa não contam", async () => {
    const m = await mundoLink(a);
    const outra = await mundoLink(a, { nome: "Outra" });
    // Dois do passado, pelo link, deste telefone.
    for (const hora of ["09:00", "10:00"]) {
      await semearAgendamentoDoLink(a, m, {
        inicio: sp(diaDeHoje(-2), hora),
        fim: sp(diaDeHoje(-2), `${hora.slice(0, 2)}:30`),
        telefone: fone(1),
      });
    }
    // Dois do painel, ligados ao mesmo cliente.
    const cliente = await acharOuCriarCliente(m.empresa, a.ator, { nome: NOME, telefone: fone(1) });
    for (const hora of ["14:00", "15:00"]) {
      await comoDonoAtor(a.dono, m.empresa, a.ator, (c) =>
        c.query(
          `INSERT INTO public.agendamentos
             (empresa_id, profissional_id, servico_id, periodo, cliente_nome, preco_centavos, cliente_id)
           VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), $6, 0, $7)`,
          [
            m.empresa,
            m.profissional,
            m.servico,
            sp(diaDeHoje(5), hora),
            sp(diaDeHoje(5), `${hora.slice(0, 2)}:30`),
            cifradoDeTeste(m.empresa, "agendamentos.cliente_nome", NOME),
            cliente.id,
          ],
        ),
      );
    }
    // Dois futuros do mesmo número na OUTRA empresa.
    expect((await marcarLink(outra, diaDeHoje(3), "10:00")).ok).toBe(true);
    expect((await marcarLink(outra, diaDeHoje(3), "11:00")).ok).toBe(true);
    // Nada disso conta aqui: ainda cabem 2.
    expect((await marcarLink(m, diaDeHoje(3), "10:00")).ok).toBe(true);
    expect((await marcarLink(m, diaDeHoje(3), "11:00")).ok).toBe(true);
    expect(await marcarLink(m, diaDeHoje(3), "15:00")).toEqual({ ok: false });
  });

  it("formatos diferentes do mesmo número contam juntos", async () => {
    const m = await mundoLink(a);
    expect((await marcarLink(m, diaDeHoje(3), "10:00", { telefone: "(11) 91000-0007" })).ok).toBe(
      true,
    );
    expect((await marcarLink(m, diaDeHoje(3), "11:00", { telefone: "11910000007" })).ok).toBe(true);
    expect(await marcarLink(m, diaDeHoje(3), "15:00", { telefone: "+55 11 91000-0007" })).toEqual({
      ok: false,
    });
    expect(await clientesDe(a, m.empresa)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------
// M8. gestaoPorToken
// ---------------------------------------------------------------------------------------------

describe("M8. gestaoPorToken", () => {
  it("os 5 estados, com dia, hora e limite formatados no PostgreSQL", async () => {
    // Antecedência de 48 horas: amanhã às 10:00 já está dentro dela, em qualquer hora do dia.
    const m = await mundoLink(a, { antecedenciaMin: 2880 });
    const longe = diaDeHoje(6);
    const ativo = await marcarOk(m, longe, "10:00", { telefone: fone(1) });
    const lido = await link.gestaoPorToken(m.empresa, ativo, false);
    expect(lido).toEqual({
      estado: "ativo",
      servicoId: m.servico,
      profissionalId: m.profissional,
      servicoNome: "Corte",
      duracaoMin: 30,
      precoCentavos: null,
      profissionalNome: "Ju",
      dia: longe,
      rotulo: "10:00",
      limite: `${maisDias(longe, -2)} 10:00`,
      reservaAte: null,
      checkoutUrl: null,
      pago: false,
      devolucao: null,
      devolucaoMotivo: null,
      reservaDesfeita: false,
      referencia: null,
    });
    expect((await link.gestaoPorToken(m.empresa, ativo, true))?.precoCentavos).toBe(5000);

    const dentro = await semearAgendamentoDoLink(a, m, {
      inicio: sp(diaDeHoje(1), "10:00"),
      fim: sp(diaDeHoje(1), "10:30"),
      telefone: fone(2),
    });
    expect(await status(m, dentro.token)).toBe("so_leitura");

    const passado = await semearAgendamentoDoLink(a, m, {
      inicio: sp(diaDeHoje(-3), "10:00"),
      fim: sp(diaDeHoje(-3), "10:30"),
      telefone: fone(3),
    });
    expect(await status(m, passado.token)).toBe("passado");

    const cancelado = await marcarOk(m, diaDeHoje(7), "10:00", { telefone: fone(4) });
    expect(await link.cancelarPeloLink(m.empresa, cancelado)).toBe("ok");
    expect(await status(m, cancelado)).toBe("cancelado");

    const origem = await marcarOk(m, diaDeHoje(8), "10:00", { telefone: fone(5) });
    const novo = await link.remarcarPeloLink(
      m.empresa,
      origem,
      { profissionalId: m.profissional, inicio: sp(diaDeHoje(8), "15:00") },
      tokenNovo(),
    );
    expect(novo).toMatchObject({ ok: true });
    expect(await status(m, origem)).toBe("remarcado");
  });

  it("token desconhecido, de outra empresa ou fora do formato dá null", async () => {
    const m = await mundoLink(a);
    const outra = await mundoLink(a, { nome: "Outra" });
    const token = await marcarOk(m, diaDeHoje(3), "10:00");
    expect(await link.gestaoPorToken(m.empresa, tokenNovo(), false)).toBeNull();
    expect(await link.gestaoPorToken(outra.empresa, token, false)).toBeNull();
    for (const ruim of ["", "curto", `${token}x`, token.slice(1), "a".repeat(43)]) {
      expect(await link.gestaoPorToken(m.empresa, ruim, false), ruim).toBeNull();
    }
    expect(await link.gestaoPorToken(m.empresa, token, false)).not.toBeNull();
  });

  it("as chaves são exatamente as da lista fechada: nunca nome, telefone nem ids de empresa, agendamento ou cliente", async () => {
    const m = await mundoLink(a);
    const token = await marcarOk(m, diaDeHoje(3), "10:00", {
      nome: "SEGREDO-M8-NOME",
      telefone: "(11) 91000-0042",
    });
    const lido = await link.gestaoPorToken(m.empresa, token, true);
    expect(Object.keys(lido ?? {}).sort()).toEqual(
      [
        "dia",
        "duracaoMin",
        "estado",
        "limite",
        "precoCentavos",
        "profissionalId",
        "profissionalNome",
        "rotulo",
        "servicoId",
        "servicoNome",
        "checkoutUrl",
        "devolucao",
        "devolucaoMotivo",
        "reservaDesfeita",
        "pago",
        "referencia",
        "reservaAte",
      ].sort(),
    );
    const texto = JSON.stringify(lido);
    for (const proibido of [
      "SEGREDO-M8-NOME",
      "91000-0042",
      "910000042",
      m.empresa,
      (await agendamentosDe(a, m.empresa))[0]?.id ?? "?",
      (await clientesDe(a, m.empresa))[0]?.id ?? "?",
    ]) {
      expect(texto).not.toContain(proibido);
    }
  });

  it("o serviço e o profissional vêm do agendamento, mesmo depois de desativados", async () => {
    const m = await mundoLink(a);
    const token = await marcarOk(m, diaDeHoje(3), "10:00");
    await comoDonoAtor(a.dono, m.empresa, a.ator, async (c) => {
      await c.query("UPDATE public.servicos SET ativo = false WHERE id = $1", [m.servico]);
    });
    const lido = await link.gestaoPorToken(m.empresa, token, false);
    expect(lido).toMatchObject({ estado: "ativo", servicoNome: "Corte", profissionalNome: "Ju" });
  });

  it("devolve servicoId e profissionalId do agendamento (para a tela de remarcar montar a grade)", async () => {
    const m = await mundoLink(a);
    const outroProf = await semearProfissional(a, m.empresa, {
      nome: "Bia",
      servicos: [m.servico],
    });
    const token = await marcarOk(m, diaDeHoje(3), "10:00", { profissional: outroProf });
    const lido = await link.gestaoPorToken(m.empresa, token, false);
    expect(lido?.servicoId).toBe(m.servico);
    expect(lido?.profissionalId).toBe(outroProf);
    expect(lido?.profissionalNome).toBe("Bia");
    // Ids de serviço e de profissional não são segredo; nenhum dos dois é o id do agendamento.
    const ag = (await agendamentosDe(a, m.empresa))[0];
    expect(lido?.servicoId).not.toBe(ag?.id);
    expect(lido?.profissionalId).not.toBe(ag?.id);
  });
});

// ---------------------------------------------------------------------------------------------
// M9. cancelarPeloLink
// ---------------------------------------------------------------------------------------------

describe("M9. cancelarPeloLink", () => {
  it("cancela: sem motivo, com o ator do link na auditoria, e o link passa a mostrar 'cancelado'", async () => {
    const m = await mundoLink(a);
    const token = await marcarOk(m, diaDeHoje(3), "10:00");
    expect(await link.cancelarPeloLink(m.empresa, token)).toBe("ok");
    const [ag] = await agendamentosDe(a, m.empresa);
    expect(ag?.status).toBe("cancelado");
    expect(ag?.motivo_cancelamento).toBeNull();
    const audit = await auditoriaDe(a, m.empresa, "agendamentos");
    const ultima = audit.at(-1);
    expect(ultima).toMatchObject({ acao: "alterar", ator_id: ATOR_LINK_PUBLICO });
    expect(ultima).toMatchObject({
      antes: { status: "confirmado" },
      depois: { status: "cancelado" },
    });
    expect(await status(m, token)).toBe("cancelado");
  });

  it("dentro da antecedência: fora_do_prazo e nada muda", async () => {
    const m = await mundoLink(a, { antecedenciaMin: 2880 });
    const dentro = await semearAgendamentoDoLink(a, m, {
      inicio: sp(diaDeHoje(1), "10:00"),
      fim: sp(diaDeHoje(1), "10:30"),
      telefone: fone(1),
    });
    expect(await link.cancelarPeloLink(m.empresa, dentro.token)).toBe("fora_do_prazo");
    expect((await agendamentosDe(a, m.empresa))[0]?.status).toBe("confirmado");
  });

  it("a segunda vez dá ja_alterado; token desconhecido ou fora do formato dá null; cancelado pelo painel também é ja_alterado", async () => {
    const m = await mundoLink(a);
    const token = await marcarOk(m, diaDeHoje(3), "10:00", { telefone: fone(1) });
    expect(await link.cancelarPeloLink(m.empresa, token)).toBe("ok");
    expect(await link.cancelarPeloLink(m.empresa, token)).toBe("ja_alterado");
    expect(await link.cancelarPeloLink(m.empresa, tokenNovo())).toBeNull();
    expect(await link.cancelarPeloLink(m.empresa, "lixo")).toBeNull();

    const outro = await marcarOk(m, diaDeHoje(3), "15:00", { telefone: fone(2) });
    const ag = (await agendamentosDe(a, m.empresa)).find((x) => x.status === "confirmado");
    expect(await cancelar(m.empresa, a.ator, ag?.id ?? "", "pelo painel")).toBe("ok");
    expect(await link.cancelarPeloLink(m.empresa, outro)).toBe("ja_alterado");
  });

  it("não cancela agendamento de outra empresa nem mexe no do painel", async () => {
    const m = await mundoLink(a);
    const outra = await mundoLink(a, { nome: "Outra" });
    const token = await marcarOk(m, diaDeHoje(3), "10:00");
    expect(await link.cancelarPeloLink(outra.empresa, token)).toBeNull();
    expect((await agendamentosDe(a, m.empresa))[0]?.status).toBe("confirmado");
  });
});

// ---------------------------------------------------------------------------------------------
// M10. remarcarPeloLink
// ---------------------------------------------------------------------------------------------

describe("M10. remarcarPeloLink", () => {
  it("remarca: copia os bytes do nome, cliente, origem e o preço original; o antigo vira 'remarcado'", async () => {
    const m = await mundoLink(a);
    const dia = diaDeHoje(3);
    const antigo = await marcarOk(m, dia, "10:00");
    const [original] = await agendamentosDe(a, m.empresa);
    // O dono muda o preço do serviço depois: o agendamento mantém o combinado.
    await comoDonoAtor(a.dono, m.empresa, a.ator, (c) =>
      c.query("UPDATE public.servicos SET preco_centavos = 9900 WHERE id = $1", [m.servico]),
    );
    const novo = tokenNovo();
    const r = await link.remarcarPeloLink(
      m.empresa,
      antigo,
      { profissionalId: m.profissional, inicio: sp(dia, "15:00") },
      novo,
    );
    expect(r).toEqual({ ok: true, token: novo, repetido: false });

    const todos = await agendamentosDe(a, m.empresa);
    expect(todos.map((x) => x.status)).toEqual(["remarcado", "confirmado"]);
    const [velho, atual] = todos;
    expect(atual).toMatchObject({
      origem: "link",
      cliente_id: original?.cliente_id,
      preco_centavos: 5000,
      remarcado_de_id: velho?.id,
      servico_id: m.servico,
    });
    expect(atual?.cliente_nome.equals(original?.cliente_nome as Buffer)).toBe(true);
    expect(atual?.inicio).toEqual(sp(dia, "15:00"));
    expect(atual?.fim).toEqual(sp(dia, "15:30"));

    expect(await status(m, antigo)).toBe("remarcado");
    expect(await status(m, novo)).toBe("ativo");
    const gestoes = await gestoesDe(a, m.empresa);
    expect(gestoes.map((g) => g.token_hash.toString("hex")).sort()).toEqual(
      [hashDe(antigo), hashDe(novo)].map((h) => h.toString("hex")).sort(),
    );
    const audit = await auditoriaDe(a, m.empresa, "agendamentos");
    expect(audit.every((x) => x.ator_id === ATOR_LINK_PUBLICO)).toBe(true);
    expect(await paresSobrepostos(a, m.empresa)).toBe(0);
  });

  it("troca de profissional só para quem faz o serviço; recusa serviço inativo e duração alterada", async () => {
    const m = await mundoLink(a);
    const dia = diaDeHoje(3);
    const outroFaz = await semearProfissional(a, m.empresa, { nome: "Léo", servicos: [m.servico] });
    const naoFaz = await semearProfissional(a, m.empresa, { nome: "Bia" });
    const t1 = await marcarOk(m, dia, "10:00");
    const para = (token: string, profissionalId: string, hora: string) =>
      link.remarcarPeloLink(
        m.empresa,
        token,
        { profissionalId, inicio: sp(dia, hora) },
        tokenNovo(),
      );
    expect(await para(t1, naoFaz, "15:00")).toEqual({ ok: false, motivo: "indisponivel" });
    expect(await para(t1, "019a0000-0000-7000-8000-000000000999", "15:00")).toEqual({
      ok: false,
      motivo: "indisponivel",
    });
    const trocou = await para(t1, outroFaz, "15:00");
    expect(trocou).toMatchObject({ ok: true });
    const atual = (await agendamentosDe(a, m.empresa)).find((x) => x.status === "confirmado");
    expect(atual?.profissional_id).toBe(outroFaz);

    // Serviço desativado: o link não remarca (o agendamento segue válido).
    const t2 = await marcarOk(m, dia, "11:00", { telefone: fone(2) });
    await comoDonoAtor(a.dono, m.empresa, a.ator, (c) =>
      c.query("UPDATE public.servicos SET ativo = false WHERE id = $1", [m.servico]),
    );
    expect(await para(t2, m.profissional, "16:00")).toEqual({ ok: false, motivo: "indisponivel" });
    // Reativado, mas com outra duração: recusado também.
    await comoDonoAtor(a.dono, m.empresa, a.ator, (c) =>
      c.query("UPDATE public.servicos SET ativo = true, duracao_min = 45 WHERE id = $1", [
        m.servico,
      ]),
    );
    expect(await para(t2, m.profissional, "16:00")).toEqual({ ok: false, motivo: "indisponivel" });
    expect(await status(m, t2)).toBe("ativo");
  });

  it("o horário novo segue o mesmo predicado da marcação (compromisso, ocupado, fora do horário, o horário atual)", async () => {
    const m = await mundoLink(a);
    const dia = diaDeHoje(3);
    await inserirBloqueio(a, {
      empresa: m.empresa,
      profissional: m.profissional,
      inicio: sp(dia, "16:00"),
      fim: sp(dia, "17:00"),
      titulo: "Médico",
    });
    await inserirAgendamento(a, {
      empresa: m.empresa,
      profissional: m.profissional,
      servico: m.servico,
      inicio: sp(dia, "14:00"),
      fim: sp(dia, "14:30"),
    });
    const token = await marcarOk(m, dia, "10:00");
    const para = (hora: string, tokenDestino = tokenNovo()) =>
      link.remarcarPeloLink(
        m.empresa,
        token,
        { profissionalId: m.profissional, inicio: sp(dia, hora) },
        tokenDestino,
      );
    // Compromisso pessoal, agendamento do painel, pausa, fora do expediente, fora da grade e o
    // horário atual do próprio cliente (a regra de não usar "ignorar" no link): todos iguais.
    for (const hora of [
      "16:00",
      "16:30",
      "14:00",
      "14:15",
      "12:00",
      "08:00",
      "19:00",
      "15:07",
      "10:00",
      "10:15",
    ]) {
      expect(await para(hora), hora).toEqual({ ok: false, motivo: "indisponivel" });
    }
    expect(await status(m, token)).toBe("ativo");
    expect((await agendamentosDe(a, m.empresa)).length).toBe(2);
    expect(await para("15:00")).toMatchObject({ ok: true });
  });

  it("fora do prazo, já alterado e token desconhecido; remarcar não muda o limite de 2 futuros", async () => {
    const m = await mundoLink(a, { antecedenciaMin: 2880 });
    const dia = diaDeHoje(6);
    const dentro = await semearAgendamentoDoLink(a, m, {
      inicio: sp(diaDeHoje(1), "10:00"),
      fim: sp(diaDeHoje(1), "10:30"),
      telefone: fone(9),
    });
    const destino = { profissionalId: m.profissional, inicio: sp(dia, "15:00") };
    expect(await link.remarcarPeloLink(m.empresa, dentro.token, destino, tokenNovo())).toEqual({
      ok: false,
      motivo: "fora_do_prazo",
    });
    expect(await link.remarcarPeloLink(m.empresa, tokenNovo(), destino, tokenNovo())).toBeNull();
    // Token fora do formato: null, como em cancelar e na gestão (não é "indisponível").
    for (const ruim of ["lixo", "", "a".repeat(43)]) {
      expect(await link.remarcarPeloLink(m.empresa, ruim, destino, tokenNovo()), ruim).toBeNull();
    }
    // O token novo ruim (ou igual ao atual) é problema do pedido, não do token: recusa neutra.
    expect(await link.remarcarPeloLink(m.empresa, dentro.token, destino, "lixo")).toEqual({
      ok: false,
      motivo: "indisponivel",
    });

    const t1 = await marcarOk(m, dia, "10:00", { telefone: fone(1) });
    await marcarOk(m, dia, "11:00", { telefone: fone(1) });
    expect(await link.cancelarPeloLink(m.empresa, t1)).toBe("ok");
    expect(await link.remarcarPeloLink(m.empresa, t1, destino, tokenNovo())).toEqual({
      ok: false,
      motivo: "ja_alterado",
    });
    const t3 = await marcarOk(m, dia, "16:00", { telefone: fone(1) });
    // Tem 2 futuros (11:00 e 16:00): remarcar um não abre vaga, e marcar outro continua recusado.
    expect(
      await link.remarcarPeloLink(
        m.empresa,
        t3,
        { profissionalId: m.profissional, inicio: sp(dia, "17:00") },
        tokenNovo(),
      ),
    ).toMatchObject({ ok: true });
    expect(await marcarLink(m, dia, "09:00", { telefone: fone(1) })).toEqual({ ok: false });
  });
});

// ---------------------------------------------------------------------------------------------
// M11. idempotência
// ---------------------------------------------------------------------------------------------

describe("M11. o mesmo token duas vezes (duplo clique)", () => {
  it("um só agendamento; a segunda devolve repetido: true, também com horário ou dados diferentes", async () => {
    const m = await mundoLink(a);
    const dia = diaDeHoje(3);
    const token = tokenNovo();
    const primeira = await marcarLink(m, dia, "10:00", { token });
    expect(primeira).toEqual({ ok: true, token, repetido: false, pagamento: null });
    const segunda = await marcarLink(m, dia, "10:00", { token });
    expect(segunda).toEqual({ ok: true, token, repetido: true, pagamento: null });
    const terceira = await marcarLink(m, dia, "15:00", { token, telefone: fone(7), nome: "Outro" });
    expect(terceira).toEqual({ ok: true, token, repetido: true, pagamento: null });
    expect(await agendamentosDe(a, m.empresa)).toHaveLength(1);
    expect(await gestoesDe(a, m.empresa)).toHaveLength(1);
    expect(await clientesDe(a, m.empresa)).toHaveLength(1);
  });

  it("remarcar duas vezes com o mesmo token novo: um só agendamento novo e repetido: true", async () => {
    const m = await mundoLink(a);
    const dia = diaDeHoje(3);
    const antigo = await marcarOk(m, dia, "10:00");
    const novo = tokenNovo();
    const destino = { profissionalId: m.profissional, inicio: sp(dia, "15:00") };
    expect(await link.remarcarPeloLink(m.empresa, antigo, destino, novo)).toEqual({
      ok: true,
      token: novo,
      repetido: false,
    });
    expect(await link.remarcarPeloLink(m.empresa, antigo, destino, novo)).toEqual({
      ok: true,
      token: novo,
      repetido: true,
    });
    expect(await agendamentosDe(a, m.empresa)).toHaveLength(2);
    // Um token novo "de outro lugar" não passa por repetido: o antigo já foi remarcado.
    expect(await link.remarcarPeloLink(m.empresa, antigo, destino, tokenNovo())).toEqual({
      ok: false,
      motivo: "ja_alterado",
    });
  });
});

// ---------------------------------------------------------------------------------------------
// M12. painel e link, e a leitura da agenda
// ---------------------------------------------------------------------------------------------

describe("M12. painel × link", () => {
  it("cancelar no painel faz o link mostrar 'cancelado'", async () => {
    const m = await mundoLink(a);
    const token = await marcarOk(m, diaDeHoje(3), "10:00");
    const [ag] = await agendamentosDe(a, m.empresa);
    expect(await cancelar(m.empresa, a.ator, ag?.id ?? "", "ligou avisando")).toBe("ok");
    expect(await status(m, token)).toBe("cancelado");
    // O painel pode cancelar o do link; o link não cancela mais.
    expect(await link.cancelarPeloLink(m.empresa, token)).toBe("ja_alterado");
  });

  it("lerAgendamento e agendaDoDia trazem origem e o WhatsApp decifrado; o do painel tem telefone null", async () => {
    const m = await mundoLink(a);
    const dia = diaDeHoje(3);
    await marcarOk(m, dia, "10:00", { telefone: "(11) 91000-0001", nome: "Pelo Link" });
    const doPainel = await marcar(m.empresa, a.ator, {
      profissionalId: m.profissional,
      servicoId: m.servico,
      inicio: sp(dia, "14:00"),
      clienteNome: "Pelo Painel",
    });
    expect(doPainel.ok).toBe(true);

    const ags = await agendaDoDia(m.empresa, { dia });
    expect(ags.agendamentos).toHaveLength(2);
    const [primeiro, segundo] = ags.agendamentos;
    expect(primeiro).toMatchObject({
      clienteNome: "Pelo Link",
      origem: "link",
      clienteTelefone: "+5511910000001",
    });
    expect(segundo).toMatchObject({
      clienteNome: "Pelo Painel",
      origem: "painel",
      clienteTelefone: null,
    });
    const lido = await lerAgendamento(m.empresa, primeiro?.id ?? "");
    expect(lido).toMatchObject({ origem: "link", clienteTelefone: "+5511910000001" });
  });

  it("telefone do cliente adulterado: dado_ilegivel, nunca texto parcial", async () => {
    const m = await mundoLink(a);
    await marcarOk(m, diaDeHoje(3), "10:00");
    await comoDonoAtor(a.dono, m.empresa, a.ator, (c) =>
      c.query("UPDATE public.clientes SET telefone = nome"),
    );
    const [ag] = await agendamentosDe(a, m.empresa);
    await expect(lerAgendamento(m.empresa, ag?.id ?? "")).rejects.toMatchObject({
      codigo: "dado_ilegivel",
    });
    await expect(agendaDoDia(m.empresa, { dia: diaDeHoje(3) })).rejects.toMatchObject({
      codigo: "dado_ilegivel",
    });
  });
});

// ---------------------------------------------------------------------------------------------
// M13. contagem do dia
// ---------------------------------------------------------------------------------------------

describe("M13. contagem de marcações do link hoje", () => {
  it("usa o dia da empresa: 23:59 de ontem não conta, 00:01 de hoje conta; por fuso", async () => {
    const m = await mundoLink(a);
    const hoje = diaDeHoje(0);
    const ontem = diaDeHoje(-1);
    expect(await hojeDaEmpresa(m.empresa)).toBe(hoje);
    const base = { empresa: m.empresa, servico: m.servico, profissional: m.profissional };
    const futuro = (n: number, hora: string) => ({
      inicio: sp(diaDeHoje(n), hora),
      fim: sp(diaDeHoje(n), `${hora.slice(0, 2)}:30`),
    });
    expect(await contarMarcacoesDoLinkHoje(m.empresa)).toBe(0);
    await semearAgendamentoDoLink(a, base, {
      ...futuro(5, "10:00"),
      telefone: fone(1),
      criadoEm: sp(ontem, "23:59"),
    });
    expect(await contarMarcacoesDoLinkHoje(m.empresa)).toBe(0);
    await semearAgendamentoDoLink(a, base, {
      ...futuro(5, "11:00"),
      telefone: fone(2),
      criadoEm: sp(hoje, "00:01"),
    });
    expect(await contarMarcacoesDoLinkHoje(m.empresa)).toBe(1);

    // Outra empresa, em Manaus (UTC-4): o mesmo instante "00:30 de hoje em São Paulo" é 23:30 de
    // ontem lá, e não conta; "00:30 de hoje em Manaus" conta.
    const manaus = await mundoLink(a, { nome: "Manaus", fuso: "America/Manaus" });
    const hojeManaus = await hojeDaEmpresa(manaus.empresa);
    expect(hojeManaus).not.toBeNull();
    const aqui = {
      empresa: manaus.empresa,
      servico: manaus.servico,
      profissional: manaus.profissional,
    };
    await semearAgendamentoDoLink(a, aqui, {
      ...futuro(5, "10:00"),
      telefone: fone(1),
      criadoEm: new Date(`${maisDias(hojeManaus ?? hoje, -1)}T23:30:00-04:00`),
    });
    expect(await contarMarcacoesDoLinkHoje(manaus.empresa)).toBe(0);
    await semearAgendamentoDoLink(a, aqui, {
      ...futuro(5, "11:00"),
      telefone: fone(2),
      criadoEm: new Date(`${hojeManaus}T00:30:00-04:00`),
    });
    expect(await contarMarcacoesDoLinkHoje(manaus.empresa)).toBe(1);
    // A empresa de São Paulo não viu nada disso (RLS).
    expect(await contarMarcacoesDoLinkHoje(m.empresa)).toBe(1);
  });

  it("conta o cancelado, não conta remarcação nem agendamento do painel; empresa sem nada dá 0", async () => {
    const m = await mundoLink(a);
    const dia = diaDeHoje(3);
    const t1 = await marcarOk(m, dia, "10:00", { telefone: fone(1) });
    const t2 = await marcarOk(m, dia, "11:00", { telefone: fone(2) });
    expect(await contarMarcacoesDoLinkHoje(m.empresa)).toBe(2);
    expect(await link.cancelarPeloLink(m.empresa, t1)).toBe("ok");
    expect(await contarMarcacoesDoLinkHoje(m.empresa)).toBe(2);
    expect(
      await link.remarcarPeloLink(
        m.empresa,
        t2,
        { profissionalId: m.profissional, inicio: sp(dia, "15:00") },
        tokenNovo(),
      ),
    ).toMatchObject({ ok: true });
    expect(await contarMarcacoesDoLinkHoje(m.empresa)).toBe(2);
    await marcar(m.empresa, a.ator, {
      profissionalId: m.profissional,
      servicoId: m.servico,
      inicio: sp(dia, "16:00"),
      clienteNome: "Do painel",
    });
    expect(await contarMarcacoesDoLinkHoje(m.empresa)).toBe(2);
    const vazia = await mundoLink(a, { nome: "Vazia" });
    expect(await contarMarcacoesDoLinkHoje(vazia.empresa)).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
// M14. plataforma
// ---------------------------------------------------------------------------------------------

/** Roda `fn` numa conexão do app, com ou sem contexto de empresa, e devolve o contexto no fim. */
async function contextoDepois(
  antes: EmpresaId | null,
  fn: (c: pg.PoolClient) => Promise<unknown>,
): Promise<string | null> {
  const c = await a.pool.connect();
  try {
    await c.query("BEGIN");
    if (antes !== null) {
      await c.query("SELECT set_config('app.empresa_id', $1, true)", [antes]);
    }
    await fn(c);
    const { rows } = await c.query<{ v: string | null }>(
      "SELECT nullif(current_setting('app.empresa_id', true), '') AS v",
    );
    return rows[0]?.v ?? null;
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    c.release();
  }
}

describe("M14. plataforma: marcacao_do_link, permite_marcar_link e definir_marcar_link", () => {
  it("marcacaoDoLink: só link ativo, com permissão de marcar e empresa ativa; o resto é null", async () => {
    const empresa = await semearEmpresa(a);
    const dono = await sessaoDe(a, plat, "dono@m14.test", "dono", empresa);
    const primeiro = (await plat.gerarLink(dono.hash)).codigo;
    // Link novo: ligado, mas sem permissão de marcar.
    expect(await plat.empresaDoLink(primeiro)).not.toBeNull();
    expect(await plat.marcacaoDoLink(primeiro)).toBeNull();
    expect(await plat.permiteMarcarLink(dono.hash)).toBe(false);

    expect(await plat.definirMarcarLink(dono.hash, true)).toBe(true);
    expect(await plat.marcacaoDoLink(primeiro)).toEqual({
      empresaId: empresa,
      mostrarPrecos: false,
      gestaoValidaDesde: await validaDesdeDe(a, empresa),
    });
    await plat.definirPrecosLink(dono.hash, true);
    expect(await plat.marcacaoDoLink(primeiro)).toEqual({
      empresaId: empresa,
      mostrarPrecos: true,
      gestaoValidaDesde: await validaDesdeDe(a, empresa),
    });

    // Link desligado: null (e a grade também, é o caminho de empresa_do_link).
    await plat.definirLinkAtivo(dono.hash, false);
    expect(await plat.marcacaoDoLink(primeiro)).toBeNull();
    await plat.definirLinkAtivo(dono.hash, true);
    expect(await plat.marcacaoDoLink(primeiro)).not.toBeNull();

    // Gerar endereço novo: o antigo morre, o novo marca (permissão mantida).
    const segundo = (await plat.gerarLink(dono.hash)).codigo;
    expect(segundo).not.toBe(primeiro);
    expect(await plat.marcacaoDoLink(primeiro)).toBeNull();
    expect(await plat.marcacaoDoLink(segundo)).not.toBeNull();
    expect(await plat.permiteMarcarLink(dono.hash)).toBe(true);

    // Desligar "permitir marcar": null, mesmo com o link ativo (a grade segue funcionando).
    expect(await plat.definirMarcarLink(dono.hash, false)).toBe(false);
    expect(await plat.marcacaoDoLink(segundo)).toBeNull();
    expect(await plat.empresaDoLink(segundo)).not.toBeNull();

    // Empresa inativa, código inexistente e fora do formato.
    await plat.definirMarcarLink(dono.hash, true);
    expect(await plat.marcacaoDoLink(segundo)).not.toBeNull();
    await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
      c.query("UPDATE public.empresas SET ativo = false WHERE id = $1", [empresa]),
    );
    expect(await plat.marcacaoDoLink(segundo)).toBeNull();
    expect(await plat.marcacaoDoLink(gerarCodigoLink())).toBeNull();
    expect(await plat.marcacaoDoLink("lixo")).toBeNull();
    // Direto no SQL, sem a barreira de formato do TypeScript: o mesmo null.
    const bruto = await a.pool.query("SELECT * FROM plataforma.marcacao_do_link($1)", ["lixo"]);
    expect(bruto.rows).toEqual([]);
    const nulo = await a.pool.query("SELECT * FROM plataforma.marcacao_do_link(NULL)");
    expect(nulo.rows).toEqual([]);
  });

  it("app.empresa_id é restaurado pelas três funções, com ou sem contexto antes", async () => {
    const x = await semearEmpresa(a);
    const y = await semearEmpresa(a);
    const codigo = await semearLink(a.dono, x);
    await permitirMarcar(a, x);
    const dono = await sessaoDe(a, plat, "dono@ctx.test", "dono", x);
    const chamadas: Array<(c: pg.PoolClient) => Promise<unknown>> = [
      (c) => c.query("SELECT * FROM plataforma.marcacao_do_link($1)", [codigo]),
      (c) => c.query("SELECT * FROM plataforma.marcacao_do_link($1)", [gerarCodigoLink()]),
      (c) => c.query("SELECT plataforma.permite_marcar_link($1)", [dono.hash]),
      (c) => c.query("SELECT plataforma.definir_marcar_link($1, false)", [dono.hash]),
      (c) => c.query("SELECT plataforma.definir_marcar_link($1, false)", [dono.hash]),
      (c) => c.query("SELECT plataforma.definir_marcar_link($1, true)", [dono.hash]),
    ];
    for (const [i, chamada] of chamadas.entries()) {
      expect(await contextoDepois(null, chamada), `sem contexto, chamada ${i}`).toBeNull();
      expect(await contextoDepois(y, chamada), `contexto Y, chamada ${i}`).toBe(y);
    }
  });

  it("dono e administrador atuando mudam; funcionário e sessão inválida recebem 42501; sem link dá null", async () => {
    const empresa = await semearEmpresa(a);
    const dono = await sessaoDe(a, plat, "dono@perm.test", "dono", empresa);
    const funcionario = await sessaoDe(a, plat, "func@perm.test", "funcionario", empresa);
    const admin = await sessaoDe(a, plat, "admin@perm.test", "admin_axiordos");
    // Sem link ainda.
    expect(await plat.permiteMarcarLink(dono.hash)).toBeNull();
    expect(await plat.definirMarcarLink(dono.hash, true)).toBeNull();
    await plat.gerarLink(dono.hash);

    await expect(plat.permiteMarcarLink(funcionario.hash)).rejects.toBeInstanceOf(ErroSemPermissao);
    await expect(plat.definirMarcarLink(funcionario.hash, true)).rejects.toBeInstanceOf(
      ErroSemPermissao,
    );
    await expect(plat.permiteMarcarLink(Buffer.alloc(32, 7))).rejects.toBeInstanceOf(
      ErroSemPermissao,
    );
    // Administrador sem empresa em atuação: também 42501.
    await expect(plat.definirMarcarLink(admin.hash, true)).rejects.toBeInstanceOf(ErroSemPermissao);
    await plat.atuarEmEmpresa(admin.hash, empresa);
    expect(await plat.definirMarcarLink(admin.hash, true)).toBe(true);
    expect(await plat.permiteMarcarLink(dono.hash)).toBe(true);
    expect(await plat.definirMarcarLink(dono.hash, false)).toBe(false);
    expect(await plat.permiteMarcarLink(admin.hash)).toBe(false);
    // O que não é booleano nem chega ao banco; NULL no SQL é dado inválido (22023).
    await expect(
      plat.definirMarcarLink(dono.hash, "sim" as unknown as boolean),
    ).rejects.toBeInstanceOf(TypeError);
    const nulo = await erroDe(
      a.pool.query("SELECT plataforma.definir_marcar_link($1, NULL)", [dono.hash]),
    );
    expect(nulo.code).toBe("22023");
    await expect(
      plat.definirMarcarLink(dono.hash, null as unknown as boolean),
    ).rejects.toBeInstanceOf(TypeError);
  });

  it("a auditoria leva {permitir_marcar} e a conta da sessão, nunca o código; salvar igual não grava", async () => {
    const empresa = await semearEmpresa(a);
    const dono = await sessaoDe(a, plat, "dono@audit.test", "dono", empresa);
    const codigo = (await plat.gerarLink(dono.hash)).codigo;
    const antes = (await auditoriaDe(a, empresa, "links_agendamento")).length;
    await plat.definirMarcarLink(dono.hash, true);
    await plat.definirMarcarLink(dono.hash, true);
    await plat.definirMarcarLink(dono.hash, false);
    await plat.definirMarcarLink(dono.hash, false);
    const linhas = (await auditoriaDe(a, empresa, "links_agendamento")).slice(antes);
    expect(linhas).toHaveLength(2);
    expect(linhas[0]).toEqual({
      ator_id: dono.contaId,
      tabela: "links_agendamento",
      registro_id: empresa,
      acao: "alterar",
      antes: { permitir_marcar: false },
      depois: { permitir_marcar: true },
    });
    expect(linhas[1]).toMatchObject({
      antes: { permitir_marcar: true },
      depois: { permitir_marcar: false },
    });
    expect(JSON.stringify(linhas)).not.toContain(codigo);
  });
});

// ---------------------------------------------------------------------------------------------
// M15. cifra
// ---------------------------------------------------------------------------------------------

describe("M15. nada em claro no banco: nome, telefone e token", () => {
  it("a varredura não acha o nome, o telefone (todas as formas) nem o token, em claro, hexadecimal ou base64", async () => {
    const m = await mundoLink(a);
    const NOME_M15 = "SEGREDO-M15-NOME-7c1e9";
    const token = tokenNovo();
    await marcarOk(m, diaDeHoje(3), "10:00", {
      nome: NOME_M15,
      telefone: "(11) 91234-5678",
      token,
    });
    const novo = tokenNovo();
    await link.remarcarPeloLink(
      m.empresa,
      token,
      { profissionalId: m.profissional, inicio: sp(diaDeHoje(3), "15:00") },
      novo,
    );
    const textos = [NOME_M15, token, novo];
    const fones = [
      "(11) 91234-5678",
      "+5511912345678",
      "5511912345678",
      "11912345678",
      "912345678",
      "11 91234-5678",
      "91234-5678",
    ];
    const bytesToken = [Buffer.from(token, "base64url"), Buffer.from(novo, "base64url")];
    const padroes: string[] = [];
    for (const t of [...textos, ...fones]) {
      const b = Buffer.from(t, "utf8");
      padroes.push(
        t,
        b.toString("hex"),
        b.toString("hex").toUpperCase(),
        b.toString("base64").replace(/=+$/, ""),
      );
    }
    for (const b of bytesToken) {
      padroes.push(b.toString("hex"), b.toString("base64").replace(/=+$/, ""));
    }
    const violacoes: string[] = [];
    let linhasLidas = 0;
    await a.dono.query("BEGIN");
    try {
      const { rows: tabelas } = await a.dono.query<{ esquema: string; tabela: string }>(
        `SELECT n.nspname AS esquema, c.relname AS tabela
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
            AND n.nspname NOT LIKE 'pg_%'`,
      );
      for (const t of tabelas) {
        await a.dono.query(`ALTER TABLE ${t.esquema}.${t.tabela} NO FORCE ROW LEVEL SECURITY`);
      }
      for (const t of tabelas) {
        const { rows } = await a.dono.query<{ j: string }>(
          `SELECT to_jsonb(x)::text AS j FROM ${t.esquema}.${t.tabela} x`,
        );
        linhasLidas += rows.length;
        for (const linha of rows) {
          const baixo = linha.j.toLowerCase();
          for (const p of padroes) {
            if (linha.j.includes(p) || baixo.includes(p.toLowerCase())) {
              violacoes.push(`${t.esquema}.${t.tabela}: ${p}`);
            }
          }
        }
      }
    } finally {
      await a.dono.query("ROLLBACK");
    }
    expect(linhasLidas).toBeGreaterThan(10);
    expect(violacoes).toEqual([]);
    // Controle: o que o banco guarda do token é só o hash (e ele está lá).
    const gestoes = await gestoesDe(a, m.empresa);
    expect(gestoes.some((g) => g.token_hash.equals(hashDe(token)))).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// M16. isolamento
// ---------------------------------------------------------------------------------------------

describe("M16. isolamento de agendamentos_gestao e da FK de cliente", () => {
  it("A não vê a gestão de B, e a gestão de B não aparece pelo token em A", async () => {
    const A = await mundoLink(a, { nome: "A" });
    const B = await mundoLink(a, { nome: "B" });
    const tokenA = await marcarOk(A, diaDeHoje(3), "10:00");
    const tokenB = await marcarOk(B, diaDeHoje(3), "10:00");
    const contar = (empresa: EmpresaId) =>
      a.comEmpresa(empresa, async (tx) => {
        const r = await tx.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM public.agendamentos_gestao",
        );
        return r.rows[0]?.n;
      });
    expect(await contar(A.empresa)).toBe(1);
    expect(await contar(B.empresa)).toBe(1);
    expect(await link.gestaoPorToken(A.empresa, tokenB, false)).toBeNull();
    expect(await link.gestaoPorToken(B.empresa, tokenA, false)).toBeNull();
    expect(await link.cancelarPeloLink(A.empresa, tokenB)).toBeNull();
    // Sem contexto de empresa, a aplicação não vê nada.
    const semContexto = await a.pool.query(
      "SELECT count(*)::int AS n FROM public.agendamentos_gestao",
    );
    expect(semContexto.rows[0]?.n).toBe(0);
  });

  it("a FK composta recusa cliente de outra empresa, e a gestão de outro agendamento", async () => {
    const A = await mundoLink(a, { nome: "A" });
    const B = await mundoLink(a, { nome: "B" });
    const clienteDeB = await acharOuCriarCliente(B.empresa, a.ator, {
      nome: NOME,
      telefone: fone(1),
    });
    const e = await erroDe(
      comoLinkTx(A.empresa, (tx) =>
        tx.query(
          `INSERT INTO public.agendamentos
             (empresa_id, profissional_id, servico_id, periodo, cliente_nome, preco_centavos,
              origem, cliente_id)
           VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), $6, 0, 'link', $7)`,
          [
            A.empresa,
            A.profissional,
            A.servico,
            sp(diaDeHoje(3), "10:00"),
            sp(diaDeHoje(3), "10:30"),
            cifradoDeTeste(A.empresa, "agendamentos.cliente_nome", NOME),
            clienteDeB.id,
          ],
        ),
      ),
    );
    expect(e.code).toBe("23503");
    expect(e.constraint).toBe("agendamentos_cliente_fk");

    const doB = await semearAgendamentoDoLink(a, B, {
      inicio: sp(diaDeHoje(3), "11:00"),
      fim: sp(diaDeHoje(3), "11:30"),
      telefone: fone(2),
    });
    // Na empresa A, apontar para o agendamento de B: a FK composta (empresa_id, agendamento_id) recusa.
    const g = await erroDe(
      comoLinkTx(A.empresa, (tx) =>
        tx.query(
          "INSERT INTO public.agendamentos_gestao (agendamento_id, empresa_id, token_hash) VALUES ($1, $2, $3)",
          [doB.id, A.empresa, hashDe(tokenNovo())],
        ),
      ),
    );
    expect(["23503", "23514"]).toContain(g.code);
  });
});

// ---------------------------------------------------------------------------------------------
// M17. invalidação dos links de gestão (gestao_valida_desde)
// ---------------------------------------------------------------------------------------------

describe("M17. gerar endereço novo, desligar o link ou desligar 'permitir marcar' mata os links de gestão", () => {
  const dia = () => diaDeHoje(6);
  const destino = (m: MundoLink) => ({
    profissionalId: m.profissional,
    inicio: sp(diaDeHoje(7), "15:00"),
  });

  /** Marca com a empresa e a sessão do dono (o painel), e confere que o token funciona agora. */
  async function mundoComToken() {
    const m = await mundoLink(a);
    const dono = await sessaoDe(a, plat, "dono@m17.test", "dono", m.empresa);
    const antigo = await marcarOk(m, dia(), "10:00", { telefone: fone(1) });
    const agora = await plat.marcacaoDoLink(m.codigo);
    expect(agora).not.toBeNull();
    expect(
      await link.gestaoPorToken(m.empresa, antigo, false, agora?.gestaoValidaDesde ?? ""),
    ).toMatchObject({ estado: "ativo" });
    return { m, dono, antigo };
  }

  /** O token está morto nas três operações, e nada foi gravado. */
  async function esperarMorto(m: MundoLink, token: string, desde: string) {
    const antes = await agendamentosDe(a, m.empresa);
    const gestoes = await gestoesDe(a, m.empresa);
    expect(await link.gestaoPorToken(m.empresa, token, false, desde)).toBeNull();
    expect(await link.cancelarPeloLink(m.empresa, token, desde)).toBeNull();
    expect(
      await link.remarcarPeloLink(m.empresa, token, destino(m), tokenNovo(), desde),
    ).toBeNull();
    expect(await agendamentosDe(a, m.empresa)).toEqual(antes);
    expect(await gestoesDe(a, m.empresa)).toEqual(gestoes);
    expect(antes.every((x) => x.status === "confirmado")).toBe(true);
  }

  /** Marca de novo (token novo, criado depois da invalidação) e confere que a gestão funciona. */
  async function esperarNovoVale(m: MundoLink, hora: string, telefone: string) {
    const desde = (await plat.marcacaoDoLink(m.codigo))?.gestaoValidaDesde ?? "";
    expect(desde).not.toBe("");
    const novo = await marcarOk(m, dia(), hora, { telefone });
    expect(await link.gestaoPorToken(m.empresa, novo, false, desde)).toMatchObject({
      estado: "ativo",
    });
    return { novo, desde };
  }

  it("gerar endereço novo: o token antigo morre com o código novo, e o criado depois vale", async () => {
    const { m, dono, antigo } = await mundoComToken();
    const codigoNovo = (await plat.gerarLink(dono.hash)).codigo;
    expect(codigoNovo).not.toBe(m.codigo);
    const novo = await plat.marcacaoDoLink(codigoNovo);
    expect(novo).not.toBeNull();
    await esperarMorto(m, antigo, novo?.gestaoValidaDesde ?? "");

    const m2 = { ...m, codigo: codigoNovo };
    const depois = await esperarNovoVale(m2, "11:00", fone(2));
    // Cancelar pelo token novo funciona; o antigo continua morto.
    expect(await link.cancelarPeloLink(m.empresa, depois.novo, depois.desde)).toBe("ok");
    expect(await link.cancelarPeloLink(m.empresa, antigo, depois.desde)).toBeNull();
  });

  it("desligar o link e religar: o mesmo código volta, mas o token antigo NÃO revive", async () => {
    const { m, dono, antigo } = await mundoComToken();
    await plat.definirLinkAtivo(dono.hash, false);
    expect(await plat.marcacaoDoLink(m.codigo)).toBeNull();
    await plat.definirLinkAtivo(dono.hash, true);
    const religado = await plat.marcacaoDoLink(m.codigo);
    expect(religado?.empresaId).toBe(m.empresa);
    await esperarMorto(m, antigo, religado?.gestaoValidaDesde ?? "");
    await esperarNovoVale(m, "11:00", fone(2));
  });

  it("desligar 'permitir marcar' e religar: o token antigo NÃO revive", async () => {
    const { m, dono, antigo } = await mundoComToken();
    expect(await plat.definirMarcarLink(dono.hash, false)).toBe(false);
    expect(await plat.marcacaoDoLink(m.codigo)).toBeNull();
    expect(await plat.definirMarcarLink(dono.hash, true)).toBe(true);
    const religado = await plat.marcacaoDoLink(m.codigo);
    expect(religado).not.toBeNull();
    await esperarMorto(m, antigo, religado?.gestaoValidaDesde ?? "");
    await esperarNovoVale(m, "11:00", fone(2));
  });

  it("o token criado depois da invalidação também morre na invalidação seguinte (só o posterior vale)", async () => {
    const { m, dono, antigo } = await mundoComToken();
    const codigo2 = (await plat.gerarLink(dono.hash)).codigo;
    const m2 = { ...m, codigo: codigo2 };
    const { novo: t2 } = await esperarNovoVale(m2, "11:00", fone(2));
    await plat.definirLinkAtivo(dono.hash, false);
    await plat.definirLinkAtivo(dono.hash, true);
    const desde = (await plat.marcacaoDoLink(codigo2))?.gestaoValidaDesde ?? "";
    await esperarMorto(m, antigo, desde);
    await esperarMorto(m, t2, desde);
    await esperarNovoVale(m2, "14:00", fone(3));
  });

  it("o que NÃO invalida: preços, salvar o mesmo valor e ligar o que já está ligado", async () => {
    const { m, dono, antigo } = await mundoComToken();
    const antes = await validaDesdeDe(a, m.empresa);
    await plat.definirPrecosLink(dono.hash, true);
    await plat.definirPrecosLink(dono.hash, false);
    await plat.definirLinkAtivo(dono.hash, true);
    await plat.definirMarcarLink(dono.hash, true);
    expect(await validaDesdeDe(a, m.empresa)).toBe(antes);
    const desde = (await plat.marcacaoDoLink(m.codigo))?.gestaoValidaDesde ?? "";
    expect(desde).toBe(antes);
    expect(await link.gestaoPorToken(m.empresa, antigo, false, desde)).toMatchObject({
      estado: "ativo",
    });
    // As três invalidações avançam o instante (e só elas).
    const lido: string[] = [antes];
    await plat.definirMarcarLink(dono.hash, false);
    lido.push(await validaDesdeDe(a, m.empresa));
    await plat.definirMarcarLink(dono.hash, true);
    await plat.definirLinkAtivo(dono.hash, false);
    lido.push(await validaDesdeDe(a, m.empresa));
    await plat.definirLinkAtivo(dono.hash, true);
    await plat.gerarLink(dono.hash);
    lido.push(await validaDesdeDe(a, m.empresa));
    const ordenado = await a.dono.query<{ cresce: boolean }>(
      "SELECT (SELECT bool_and(x < y) FROM unnest($1::timestamptz[], $2::timestamptz[]) AS t(x, y)) AS cresce",
      [lido.slice(0, -1), lido.slice(1)],
    );
    expect(ordenado.rows[0]?.cresce).toBe(true);
  });

  it("a invalidação vale também para uma alteração feita direto no banco (trigger)", async () => {
    const { m, antigo } = await mundoComToken();
    await a.dono.query(
      "UPDATE plataforma.links_agendamento SET ativo = false WHERE empresa_id = $1",
      [m.empresa],
    );
    await a.dono.query(
      "UPDATE plataforma.links_agendamento SET ativo = true WHERE empresa_id = $1",
      [m.empresa],
    );
    const desde = (await plat.marcacaoDoLink(m.codigo))?.gestaoValidaDesde ?? "";
    await esperarMorto(m, antigo, desde);
  });

  it("no mesmo instante a invalidação vence (comparação estrita), com precisão de microssegundo", async () => {
    const m = await mundoLink(a);
    const token = await marcarOk(m, dia(), "10:00", { telefone: fone(1) });
    const t = await comoDonoAtor(a.dono, m.empresa, a.ator, async (c) => {
      const { rows } = await c.query<{ igual: string; antes: string; depois: string }>(
        `SELECT criado_em::text AS igual,
                (criado_em - interval '1 microsecond')::text AS antes,
                (criado_em + interval '1 microsecond')::text AS depois
           FROM public.agendamentos_gestao`,
      );
      return rows[0];
    });
    expect(t).toBeDefined();
    // Invalidação 1 µs ANTES do registro: vale. No MESMO instante ou depois: morto.
    expect(await link.gestaoPorToken(m.empresa, token, false, t?.antes ?? "")).not.toBeNull();
    expect(await link.gestaoPorToken(m.empresa, token, false, t?.igual ?? "")).toBeNull();
    expect(await link.gestaoPorToken(m.empresa, token, false, t?.depois ?? "")).toBeNull();
    expect(await link.cancelarPeloLink(m.empresa, token, t?.igual ?? "")).toBeNull();
    expect(
      await link.remarcarPeloLink(m.empresa, token, destino(m), tokenNovo(), t?.igual ?? ""),
    ).toBeNull();
    expect(await link.cancelarPeloLink(m.empresa, token, t?.antes ?? "")).toBe("ok");
  });

  it("instante ilegível ou vazio: o token não existe (null), sem erro do banco", async () => {
    const m = await mundoLink(a);
    const token = await marcarOk(m, dia(), "10:00", { telefone: fone(1) });
    for (const ruim of ["", "lixo", "2026-13-45", "1; DROP TABLE x", "x".repeat(200)]) {
      expect(await link.gestaoPorToken(m.empresa, token, false, ruim), ruim).toBeNull();
      expect(await link.cancelarPeloLink(m.empresa, token, ruim), ruim).toBeNull();
      expect(
        await link.remarcarPeloLink(m.empresa, token, destino(m), tokenNovo(), ruim),
        ruim,
      ).toBeNull();
    }
    expect((await agendamentosDe(a, m.empresa))[0]?.status).toBe("confirmado");
  });

  it("duplo clique da remarcação depois da invalidação: o token antigo é inexistente, não 'repetido'", async () => {
    const { m, dono, antigo } = await mundoComToken();
    const novo = tokenNovo();
    const desdeAntes = (await plat.marcacaoDoLink(m.codigo))?.gestaoValidaDesde ?? "";
    expect(
      await link.remarcarPeloLink(m.empresa, antigo, destino(m), novo, desdeAntes),
    ).toMatchObject({ ok: true, repetido: false });
    await plat.gerarLink(dono.hash);
    const codigo = (await plat.gerarLink(dono.hash)).codigo;
    const desde = (await plat.marcacaoDoLink(codigo))?.gestaoValidaDesde ?? "";
    expect(await link.remarcarPeloLink(m.empresa, antigo, destino(m), novo, desde)).toBeNull();
    expect(await link.gestaoPorToken(m.empresa, novo, false, desde)).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// M18. entradas absurdas, empresa inativa e falha da cifra
// ---------------------------------------------------------------------------------------------

describe("M18. janela sã do início, empresa inativa e falha da cifra", () => {
  const minuto = (deslocamentoMs: number) =>
    new Date(Math.floor((Date.now() + deslocamentoMs) / 60_000) * 60_000);
  const DIA = 24 * 60 * 60_000;

  const absurdos = (): Date[] => [
    new Date("9999-12-31T12:00:00.000Z"),
    new Date("0001-01-01T00:00:00.000Z"),
    new Date(8.64e15),
    new Date(-8.64e15),
    minuto(63 * DIA),
    minuto(-2 * DIA),
    minuto(400 * DIA),
  ];

  it("recusa o início fora da janela ANTES do banco e do cofre, nas três operações", async () => {
    const explode = () => {
      throw new Error("não devia ir ao banco nem ao cofre");
    };
    const semBanco = criarLinkMarcacao({
      comEmpresa: explode as never,
      cofre: { daEmpresa: explode } as unknown as Cofre,
    });
    const empresa = "00000000-0000-4000-8000-0000000000aa" as EmpresaId;
    const ids = {
      servicoId: "00000000-0000-4000-8000-0000000000bb",
      profissionalId: "00000000-0000-4000-8000-0000000000cc",
    };
    for (const inicio of absurdos()) {
      const rotulo = inicio.toISOString();
      expect(
        await semBanco.marcarPeloLink(
          empresa,
          { ...ids, inicio, nome: NOME, telefone: fone(1) },
          tokenNovo(),
        ),
        rotulo,
      ).toEqual({ ok: false });
      expect(await semBanco.horarioLivreNoLink(empresa, { ...ids, inicio }), rotulo).toBe(false);
      expect(
        await semBanco.remarcarPeloLink(
          empresa,
          tokenNovo(),
          { profissionalId: ids.profissionalId, inicio },
          tokenNovo(),
          "2026-01-01 00:00:00+00",
        ),
        rotulo,
      ).toEqual({ ok: false, motivo: "indisponivel" });
    }
  });

  it("com o banco de verdade: ano absurdo não grava nada (nem cliente) e não vira erro_interno", async () => {
    const m = await mundoLink(a);
    const token = await marcarOk(m, diaDeHoje(3), "10:00", { telefone: fone(1) });
    const clientes = (await clientesDe(a, m.empresa)).length;
    for (const inicio of absurdos()) {
      const rotulo = inicio.toISOString();
      expect(
        await link.marcarPeloLink(
          m.empresa,
          {
            servicoId: m.servico,
            profissionalId: m.profissional,
            inicio,
            nome: NOME,
            telefone: fone(2),
          },
          tokenNovo(),
        ),
        rotulo,
      ).toEqual({ ok: false });
      expect(
        await link.horarioLivreNoLink(m.empresa, {
          servicoId: m.servico,
          profissionalId: m.profissional,
          inicio,
        }),
        rotulo,
      ).toBe(false);
      expect(
        await link.remarcarPeloLink(
          m.empresa,
          token,
          { profissionalId: m.profissional, inicio },
          tokenNovo(),
        ),
        rotulo,
      ).toEqual({ ok: false, motivo: "indisponivel" });
    }
    expect(await clientesDe(a, m.empresa)).toHaveLength(clientes);
    expect(await agendamentosDe(a, m.empresa)).toHaveLength(1);
    expect((await agendamentosDe(a, m.empresa))[0]?.status).toBe("confirmado");
  });

  it("horarioLivreNoLink: empresa inativa não tem horário livre (e volta ao reativar)", async () => {
    const m = await mundoLink(a);
    const consulta = {
      servicoId: m.servico,
      profissionalId: m.profissional,
      inicio: sp(diaDeHoje(3), "10:00"),
    };
    expect(await link.horarioLivreNoLink(m.empresa, consulta)).toBe(true);
    const ativa = (ativo: boolean) =>
      comoDonoAtor(a.dono, m.empresa, a.ator, (c) =>
        c.query("UPDATE public.empresas SET ativo = $2 WHERE id = $1", [m.empresa, ativo]),
      );
    await ativa(false);
    expect(await link.horarioLivreNoLink(m.empresa, consulta)).toBe(false);
    await ativa(true);
    expect(await link.horarioLivreNoLink(m.empresa, consulta)).toBe(true);
  });

  it("falha da cifra (cliente ou nome do agendamento) vira ErroLinkMarcacao('erro_interno'), sem texto em claro", async () => {
    const m = await mundoLink(a);
    for (const falhaNaChamada of [1, 2]) {
      let chamadas = 0;
      const cifradorQuebrado = {
        cifrar: () => {
          chamadas += 1;
          if (chamadas >= falhaNaChamada) {
            throw new Error("falha-da-cifra");
          }
          return Buffer.alloc(40, 1);
        },
        indiceTelefone: () => Buffer.alloc(32, 2),
      };
      const quebrado = linkDe(a, {
        daEmpresa: async () => cifradorQuebrado,
      } as unknown as Cofre);
      const erro = await quebrado
        .marcarPeloLink(
          m.empresa,
          {
            servicoId: m.servico,
            profissionalId: m.profissional,
            inicio: sp(diaDeHoje(3), "10:00"),
            nome: "SEGREDO-M18-NOME",
            telefone: "(11) 91000-0018",
          },
          tokenNovo(),
        )
        .then(
          () => null,
          (e: unknown) => e,
        );
      expect(erro, `falha na chamada ${falhaNaChamada}`).toBeInstanceOf(ErroLinkMarcacao);
      expect((erro as ErroLinkMarcacao).codigo).toBe("erro_interno");
      expect((erro as ErroLinkMarcacao).message).toBe("erro_interno");
      expect(String(erro)).not.toMatch(/SEGREDO-M18|91000-0018|910000018/);
    }
    expect(await agendamentosDe(a, m.empresa)).toHaveLength(0);
    expect(await clientesDe(a, m.empresa)).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------------------------
// M19. cliente_id e origem são imutáveis
// ---------------------------------------------------------------------------------------------

describe("M19. cliente_id e origem não mudam por UPDATE (agendamento_imutavel, até para o dono)", () => {
  it("agendamento do link: trocar o cliente, zerar o cliente ou trocar a origem é recusado", async () => {
    const m = await mundoLink(a);
    await marcarOk(m, diaDeHoje(3), "10:00", { telefone: fone(1) });
    const outro = await acharOuCriarCliente(m.empresa, a.ator, {
      nome: "Outro",
      telefone: fone(2),
    });
    const [ag] = await agendamentosDe(a, m.empresa);
    expect(ag?.origem).toBe("link");
    const mudancas: Record<string, [string, unknown[]]> = {
      "trocar o cliente": ["cliente_id = $2", [outro.id]],
      "zerar o cliente": ["cliente_id = NULL", []],
      "origem para painel": ["origem = 'painel'", []],
    };
    // Como dono (ator comum) e como o próprio ator do link: o trigger recusa nos dois.
    for (const ator of [a.ator, ATOR_LINK_PUBLICO]) {
      for (const [nome, [set, extra]] of Object.entries(mudancas)) {
        const e = await erroDe(
          comoDonoAtor(a.dono, m.empresa, ator, (c) =>
            c.query(`UPDATE public.agendamentos SET ${set} WHERE id = $1`, [ag?.id, ...extra]),
          ),
        );
        expect(e.code, `${nome} (${ator})`).toBe("23514");
        expect(e.message, `${nome} (${ator})`).toBe("agendamento_imutavel");
      }
    }
    const depois = (await agendamentosDe(a, m.empresa))[0];
    expect(depois?.cliente_id).toBe(ag?.cliente_id);
    expect(depois?.origem).toBe("link");
  });

  it("agendamento do painel: atribuir cliente ou mudar a origem para 'link' também é recusado", async () => {
    const m = await mundoLink(a);
    const dia = diaDeHoje(3);
    const doPainel = await inserirAgendamento(a, {
      empresa: m.empresa,
      profissional: m.profissional,
      servico: m.servico,
      inicio: sp(dia, "10:00"),
      fim: sp(dia, "10:30"),
    });
    const cliente = await acharOuCriarCliente(m.empresa, a.ator, {
      nome: "Fulana",
      telefone: fone(3),
    });
    for (const [nome, set, extra] of [
      ["atribuir cliente", "cliente_id = $2", [cliente.id]],
      ["origem para link", "origem = 'link'", []],
    ] as const) {
      const e = await erroDe(
        comoDonoAtor(a.dono, m.empresa, a.ator, (c) =>
          c.query(`UPDATE public.agendamentos SET ${set} WHERE id = $1`, [doPainel, ...extra]),
        ),
      );
      expect(e.message, nome).toBe("agendamento_imutavel");
    }
  });
});
