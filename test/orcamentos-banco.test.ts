import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ATOR_LINK_PUBLICO, ATOR_SECRETARIA } from "../src/dominio/atores.ts";
import type { ContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import {
  type Ambiente,
  abrirAmbiente,
  cifradoDeTeste,
  comoDonoAtor,
  erroDe,
  fecharAmbiente,
  limparTudo,
  semearEmpresa,
  semearServico,
} from "./ajudantes/agenda.ts";
import {
  abrirConversaOrc,
  aprovarComoDono,
  auditoriaDe,
  contaDeDono,
  definirRegras,
  mundoOrcamentos,
  orcamentoDoBanco,
  semearPedido,
  semearServicoOrc,
  vencerPrazo,
} from "./ajudantes/orcamentos.ts";
import {
  avisosDe,
  lerComoDono,
  mundoSecretaria,
  type Secretaria,
  secretariaDe,
} from "./ajudantes/secretaria.ts";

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

// ---------------------------------------------------------------------------------------------
// Apoio
// ---------------------------------------------------------------------------------------------

interface Cena {
  readonly empresa: EmpresaId;
  readonly corte: string;
  readonly mechas: string;
  readonly progressiva: string;
  readonly conta: ContaId;
  readonly conv: Awaited<ReturnType<typeof abrirConversaOrc>>;
}

/** Empresa com Corte (fixo, R$ 50,00), Mechas (sob orçamento), Progressiva (a partir de), regras de 10 %. */
async function cena(): Promise<Cena> {
  const m = await mundoOrcamentos(a, await mundoSecretaria(a));
  const conta = await contaDeDono(a, m.empresa);
  const conv = await abrirConversaOrc(s, m.empresa);
  return {
    empresa: m.empresa,
    corte: m.corte,
    mechas: m.mechas,
    progressiva: m.progressiva,
    conta,
    conv,
  };
}

/** UPDATE em orcamentos como o ator dado (como dono do banco: quem barra é o trigger). */
async function mudar(
  empresa: EmpresaId,
  ator: ContaId,
  id: string,
  set: Record<string, unknown>,
): Promise<void> {
  const nomes = Object.keys(set);
  await comoDonoAtor(a.dono, empresa, ator, (c) =>
    c.query(
      `UPDATE public.orcamentos SET ${nomes.map((n, i) => `${n} = $${i + 3}`).join(", ")}
        WHERE empresa_id = $1 AND id = $2`,
      [empresa, id, ...nomes.map((n) => set[n])],
    ),
  );
}

const emDias = (dias: number): Date => new Date(Date.now() + dias * 86_400_000);

async function esperando(c: Cena): Promise<string> {
  return semearPedido(a, c.empresa, c.conv);
}
async function enviado(c: Cena): Promise<string> {
  const id = await esperando(c);
  await aprovarComoDono(a, c.empresa, id, c.conta);
  return id;
}
async function aceito(c: Cena): Promise<string> {
  const id = await enviado(c);
  await mudar(c.empresa, ATOR_SECRETARIA, id, { estado: "aceito" });
  return id;
}
async function recusado(c: Cena): Promise<string> {
  const id = await enviado(c);
  await mudar(c.empresa, ATOR_SECRETARIA, id, { estado: "recusado" });
  return id;
}
async function vencido(c: Cena): Promise<string> {
  const id = await enviado(c);
  await vencerPrazo(a, c.empresa, id);
  await mudar(c.empresa, ATOR_SECRETARIA, id, { estado: "vencido" });
  return id;
}
async function cancelado(c: Cena): Promise<string> {
  const id = await esperando(c);
  await mudar(c.empresa, c.conta, id, { estado: "cancelado", cancelado_por: c.conta });
  return id;
}

/** Desconto pela regra já "enviado", inserido direto como a secretária. */
async function descontoDireto(
  c: Cena,
  o: Partial<{
    servico: string;
    preco: number;
    pct: number;
    valor: number;
    validoAte: Date;
    ator: ContaId;
    aprovadoPor: string | null;
    estado: string;
    tipo: string;
  }> = {},
): Promise<string> {
  const preco = o.preco ?? 5000;
  const pct = o.pct ?? 10;
  const valor = o.valor ?? preco - Math.floor((preco * pct) / 100);
  const r = await comoDonoAtor(a.dono, c.empresa, o.ator ?? ATOR_SECRETARIA, (cx) =>
    cx.query<{ id: string }>(
      `INSERT INTO public.orcamentos
         (empresa_id, conversa_id, telefone_indice, teste, origem, servico_id, tipo_preco,
          preco_tabela_centavos, percentual_pedido, estado, valor_centavos, valido_ate, aprovado_por)
       VALUES ($1, $2, $3, $4, 'desconto', $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
      [
        c.empresa,
        c.conv.id,
        c.conv.telefoneIndice,
        c.conv.teste,
        o.servico ?? c.corte,
        o.tipo ?? "fixo",
        preco,
        pct,
        o.estado ?? "enviado",
        valor,
        o.validoAte ?? emDias(7),
        o.aprovadoPor ?? null,
      ],
    ),
  );
  return r.rows[0]?.id ?? "";
}

/** Insere um orçamento direto (campos livres) e devolve o erro do banco. */
function inserirPedidoComo(
  c: Cena,
  ator: ContaId,
  extra: Record<string, unknown> = {},
): Promise<unknown> {
  const base: Record<string, unknown> = {
    empresa_id: c.empresa,
    conversa_id: c.conv.id,
    telefone_indice: c.conv.telefoneIndice,
    teste: c.conv.teste,
    origem: "pedido",
    descricao: cifradoDeTeste(c.empresa, "orcamentos.descricao", "Pedido"),
    estado: "esperando_dono",
    ...extra,
  };
  const nomes = Object.keys(base);
  return comoDonoAtor(a.dono, c.empresa, ator, (cx) =>
    cx.query(
      `INSERT INTO public.orcamentos (${nomes.join(", ")})
       VALUES (${nomes.map((_, i) => `$${i + 1}`).join(", ")})`,
      nomes.map((n) => base[n]),
    ),
  );
}

const comoApp = <T>(
  empresa: EmpresaId,
  fn: (tx: import("../src/db/com-empresa.ts").Transacao) => Promise<T>,
  ator: ContaId = ATOR_SECRETARIA,
) => a.comEmpresa(empresa, fn, { atorId: ator });

async function recusaCom(p: Promise<unknown>, code: string, trecho: string): Promise<void> {
  const e = await erroDe(p);
  expect(e.code).toBe(code);
  expect(e.message).toContain(trecho);
}

// ---------------------------------------------------------------------------------------------
// OA1. catálogo
// ---------------------------------------------------------------------------------------------

const TABELAS = ["regras_orcamento", "orcamentos", "fotos_orcamento"] as const;

describe("OA1. catálogo: tabelas, privilégios, triggers, colunas e CHECK da fatia 2.1a", () => {
  it("as 3 tabelas novas têm ENABLE + FORCE RLS e só a política isolamento_empresa", async () => {
    const { rows } = await a.dono.query<{
      tabela: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
      politicas: string[];
    }>(
      `SELECT c.relname AS tabela, c.relrowsecurity, c.relforcerowsecurity,
              array(SELECT p.polname::text FROM pg_policy p WHERE p.polrelid = c.oid) AS politicas
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = ANY($1::text[]) ORDER BY 1`,
      [[...TABELAS]],
    );
    expect(rows.map((r) => r.tabela)).toEqual([...TABELAS].sort());
    for (const r of rows) {
      expect(r.relrowsecurity, r.tabela).toBe(true);
      expect(r.relforcerowsecurity, r.tabela).toBe(true);
      expect(r.politicas, r.tabela).toEqual(["isolamento_empresa"]);
    }
  });

  const COLUNAS_ALTERAVEIS: Record<(typeof TABELAS)[number], readonly string[]> = {
    regras_orcamento: ["desconto_maximo_pct", "limite_dono_centavos", "validade_dias"],
    orcamentos: [
      "aprovado_por",
      "cancelado_em",
      "cancelado_por",
      "entregue_conversa_id",
      "entregue_em",
      "enviado_em",
      "estado",
      "motivo_cancelamento",
      "respondido_em",
      "valido_ate",
      "valor_centavos",
    ],
    fotos_orcamento: ["orcamento_id"],
  };

  it("privilégios exatos do app: sem DELETE nem TRUNCATE; UPDATE só nas colunas listadas (R10)", async () => {
    for (const tabela of TABELAS) {
      const priv = async (p: string): Promise<boolean> =>
        (
          await a.dono.query<{ x: boolean }>(
            "SELECT has_table_privilege('zapat_app', $1::regclass, $2) AS x",
            [`public.${tabela}`, p],
          )
        ).rows[0]?.x ?? false;
      expect(await priv("SELECT"), `${tabela} SELECT`).toBe(true);
      expect(await priv("INSERT"), `${tabela} INSERT`).toBe(true);
      expect(await priv("DELETE"), `${tabela} DELETE`).toBe(false);
      expect(await priv("TRUNCATE"), `${tabela} TRUNCATE`).toBe(false);
      expect(await priv("UPDATE"), `${tabela} UPDATE da tabela inteira`).toBe(false);
      const { rows } = await a.dono.query<{ coluna: string }>(
        `SELECT a.attname AS coluna FROM pg_attribute a
          WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
            AND has_column_privilege('zapat_app', a.attrelid, a.attnum, 'UPDATE') ORDER BY 1`,
        [`public.${tabela}`],
      );
      expect(
        rows.map((r) => r.coluna),
        `${tabela} UPDATE por coluna`,
      ).toEqual([...COLUNAS_ALTERAVEIS[tabela]].sort());
    }
  });

  it("triggers exatos de cada tabela, na ordem alfabética em que disparam", async () => {
    const esperado: Record<(typeof TABELAS)[number], readonly string[]> = {
      regras_orcamento: [
        "regras_orcamento_0_exigir_ator",
        "regras_orcamento_1_ator",
        "regras_orcamento_2_atualizado_em",
        "regras_orcamento_auditoria",
      ],
      orcamentos: [
        "orcamentos_0_exigir_ator",
        "orcamentos_1_transicao",
        "orcamentos_2_atualizado_em",
        "orcamentos_auditoria",
      ],
      fotos_orcamento: ["fotos_orcamento_0_exigir_ator", "fotos_orcamento_1_transicao"],
    };
    for (const tabela of TABELAS) {
      const { rows } = await a.dono.query<{ tgname: string }>(
        `SELECT tgname FROM pg_trigger WHERE tgrelid = $1::regclass AND NOT tgisinternal ORDER BY tgname`,
        [`public.${tabela}`],
      );
      expect(
        rows.map((r) => r.tgname),
        tabela,
      ).toEqual([...esperado[tabela]].sort());
    }
  });

  it("as funções de trigger são SECURITY INVOKER, com search_path = pg_catalog e sem EXECUTE para o app", async () => {
    for (const nome of ["orcamentos_transicao", "fotos_orcamento_transicao"]) {
      const { rows } = await a.dono.query<{
        prosecdef: boolean;
        proconfig: string[] | null;
        executa: boolean;
        publico: boolean;
      }>(
        `SELECT p.prosecdef, p.proconfig,
                has_function_privilege('zapat_app', p.oid, 'EXECUTE') AS executa,
                has_function_privilege('public', p.oid, 'EXECUTE') AS publico
           FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'app' AND p.proname = $1`,
        [nome],
      );
      expect(rows, nome).toHaveLength(1);
      expect(rows[0]?.prosecdef, nome).toBe(false);
      expect(rows[0]?.proconfig, nome).toEqual(["search_path=pg_catalog"]);
      expect(rows[0]?.executa, nome).toBe(false);
      expect(rows[0]?.publico, nome).toBe(false);
    }
  });

  it("colunas novas: servicos, conversas, propostas_agendamento e avisos_dono", async () => {
    const col = async (tabela: string, coluna: string) =>
      (
        await a.dono.query<{ tipo: string; nulo: string; padrao: string | null }>(
          `SELECT data_type AS tipo, is_nullable AS nulo, column_default AS padrao
             FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
          [tabela, coluna],
        )
      ).rows[0];
    expect(await col("servicos", "tipo_preco")).toMatchObject({ tipo: "text", nulo: "NO" });
    expect((await col("servicos", "tipo_preco"))?.padrao).toContain("fixo");
    expect(await col("servicos", "desconto_maximo_pct")).toMatchObject({
      tipo: "smallint",
      nulo: "YES",
    });
    expect(await col("servicos", "perguntas_orcamento")).toMatchObject({
      tipo: "ARRAY",
      nulo: "NO",
    });
    expect(await col("conversas", "orcamentos_ligados")).toMatchObject({
      tipo: "boolean",
      nulo: "NO",
    });
    expect((await col("conversas", "orcamentos_ligados"))?.padrao).toBe("false");
    expect(await col("propostas_agendamento", "orcamento_id")).toMatchObject({
      tipo: "uuid",
      nulo: "YES",
    });
    expect(await col("avisos_dono", "orcamento_id")).toMatchObject({ tipo: "uuid", nulo: "YES" });
  });

  it("orcamentos_ligados é congelado: o app não tem UPDATE nessa coluna", async () => {
    const { rows } = await a.dono.query<{ x: boolean }>(
      `SELECT has_column_privilege('zapat_app', 'public.conversas', 'orcamentos_ligados', 'UPDATE') AS x`,
    );
    expect(rows[0]?.x).toBe(false);
  });

  it("os CHECK de avisos_dono mantêm os nomes (a ordem alfabética dos CHECK não muda)", async () => {
    const { rows } = await a.dono.query<{ conname: string }>(
      `SELECT conname FROM pg_constraint
        WHERE conrelid = 'public.avisos_dono'::regclass AND contype = 'c' ORDER BY conname`,
    );
    const nomes = rows.map((r) => r.conname);
    expect(nomes).toContain("avisos_dono_tipo_valido");
    expect(nomes).toContain("avisos_dono_forma_do_tipo");
    expect(nomes).toEqual([...nomes].sort());
  });

  it("nenhuma coluna de dinheiro das tabelas novas é decimal ou ponto flutuante (R13)", async () => {
    const { rows } = await a.dono.query<{ tabela: string; coluna: string; tipo: string }>(
      `SELECT table_name AS tabela, column_name AS coluna, data_type AS tipo
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = ANY($1::text[])
          AND data_type IN ('numeric', 'real', 'double precision', 'money')`,
      [[...TABELAS]],
    );
    expect(rows).toEqual([]);
    const { rows: cent } = await a.dono.query<{ coluna: string; tipo: string }>(
      `SELECT column_name AS coluna, data_type AS tipo FROM information_schema.columns
        WHERE table_schema = 'public' AND column_name LIKE '%\\_centavos'
          AND table_name IN ('orcamentos', 'regras_orcamento')`,
    );
    expect(cent.map((c) => c.coluna).sort()).toEqual([
      "limite_dono_centavos",
      "preco_tabela_centavos",
      "valor_centavos",
    ]);
    for (const c of cent) {
      expect(c.tipo, c.coluna).toBe("integer");
    }
  });

  it("os literais dos atores de sistema na função batem com src/dominio/atores.ts", async () => {
    const { rows } = await a.dono.query<{ prosrc: string }>(
      `SELECT p.prosrc FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'app' AND p.proname = 'orcamentos_transicao'`,
    );
    expect(rows[0]?.prosrc).toContain(ATOR_LINK_PUBLICO);
    expect(rows[0]?.prosrc).toContain(ATOR_SECRETARIA);
  });
});

// ---------------------------------------------------------------------------------------------
// OA2. isolamento (R2) e chaves estrangeiras compostas
// ---------------------------------------------------------------------------------------------

describe("OA2. isolamento entre empresas (R2)", () => {
  it("a outra empresa não vê orçamentos, fotos nem regras", async () => {
    const c = await cena();
    await esperando(c);
    const outra = await semearEmpresa(a, { nome: "Outra" });
    for (const t of TABELAS) {
      const r = await comoApp(outra, (tx) => tx.query(`SELECT 1 FROM public.${t}`));
      expect(r.rowCount, t).toBe(0);
    }
    const aqui = await comoApp(c.empresa, (tx) => tx.query("SELECT 1 FROM public.orcamentos"));
    expect(aqui.rowCount).toBe(1);
  });

  it("não se grava orçamento de uma empresa sob o contexto de outra (RLS, 42501)", async () => {
    const c = await cena();
    const outra = await semearEmpresa(a, { nome: "Outra" });
    const e = await erroDe(
      comoApp(outra, (tx) =>
        tx.query(
          `INSERT INTO public.orcamentos (empresa_id, conversa_id, telefone_indice, teste, origem, descricao, estado)
           VALUES ($1, $2, $3, true, 'pedido', $4, 'esperando_dono')`,
          [
            c.empresa,
            c.conv.id,
            c.conv.telefoneIndice,
            cifradoDeTeste(c.empresa, "orcamentos.descricao", "x"),
          ],
        ),
      ),
    );
    expect(e.code).toBe("42501");
  });

  it("FK composta: orçamento da empresa B apontando para conversa ou serviço da empresa A dá 23503", async () => {
    const c = await cena();
    const outra = await semearEmpresa(a, { nome: "Outra" });
    const e1 = await erroDe(
      comoApp(outra, (tx) =>
        tx.query(
          `INSERT INTO public.orcamentos (empresa_id, conversa_id, telefone_indice, teste, origem, descricao, estado)
           VALUES ($1, $2, $3, true, 'pedido', $4, 'esperando_dono')`,
          [
            outra,
            c.conv.id,
            c.conv.telefoneIndice,
            cifradoDeTeste(outra, "orcamentos.descricao", "x"),
          ],
        ),
      ),
    );
    expect(e1.code).toBe("23503");
    const e2 = await erroDe(
      comoApp(outra, (tx) =>
        tx.query(
          `INSERT INTO public.orcamentos (empresa_id, conversa_id, telefone_indice, teste, origem, descricao,
                                          estado, servico_id, tipo_preco, preco_tabela_centavos)
           VALUES ($1, $2, $3, true, 'pedido', $4, 'esperando_dono', $5, 'sob_orcamento', 100)`,
          [
            outra,
            c.conv.id,
            c.conv.telefoneIndice,
            cifradoDeTeste(outra, "orcamentos.descricao", "x"),
            c.mechas,
          ],
        ),
      ),
    );
    expect(e2.code).toBe("23503");
  });

  it("FK composta na entrega: não se entrega o valor numa conversa de outra empresa (23503)", async () => {
    const c = await cena();
    const outra = await semearEmpresa(a, { nome: "Outra" });
    const contaB = await contaDeDono(a, outra);
    const convB = await abrirConversaOrc(s, outra);
    const id = await esperando(c);
    const e = await erroDe(
      comoApp(
        c.empresa,
        (tx) =>
          tx.query(
            `UPDATE public.orcamentos SET estado = 'enviado', valor_centavos = 100, aprovado_por = $3,
                    valido_ate = now() + interval '1 day', entregue_conversa_id = $4
              WHERE empresa_id = $1 AND id = $2`,
            [c.empresa, id, c.conta, convB.id],
          ),
        c.conta,
      ),
    );
    expect(e.code).toBe("23503");
    expect(contaB).toBeTruthy();
  });

  it("FK composta nas fotos e nos avisos: ligação a orçamento de outra empresa dá 23503", async () => {
    const c = await cena();
    const outra = await semearEmpresa(a, { nome: "Outra" });
    const convB = await abrirConversaOrc(s, outra);
    const id = await esperando(c);
    const e = await erroDe(
      comoApp(outra, (tx) =>
        tx.query(
          `INSERT INTO public.avisos_dono (empresa_id, tipo, conversa_id, motivo, orcamento_id)
           VALUES ($1, 'orcamento', $2, 'orcamento', $3)`,
          [outra, convB.id, id],
        ),
      ),
    );
    expect(e.code).toBe("23503");
  });
});

// ---------------------------------------------------------------------------------------------
// OA3. transições do orçamento (R10): cada linha da tabela, permitida e proibida
// ---------------------------------------------------------------------------------------------

describe("OA3. transições: esperando_dono", () => {
  it("esperando para enviado por uma pessoa que se declara aprovadora: grava enviado_em e a entrega", async () => {
    const c = await cena();
    const id = await esperando(c);
    await aprovarComoDono(a, c.empresa, id, c.conta, {
      valor: 35_000,
      dias: 7,
      entregueEm: c.conv.id,
    });
    const l = await orcamentoDoBanco(a, c.empresa, id);
    expect(l.estado).toBe("enviado");
    expect(l.valor_centavos).toBe(35_000);
    expect(l.aprovado_por).toBe(c.conta);
    expect(l.enviado_em).toBeInstanceOf(Date);
    expect(l.entregue_conversa_id).toBe(c.conv.id);
    expect(l.entregue_em).toBeInstanceOf(Date);
    expect(l.valido_ate && l.enviado_em && l.valido_ate > l.enviado_em).toBe(true);
  });

  it("a secretária não aprova (42501 so_uma_pessoa_aprova), nem o link", async () => {
    const c = await cena();
    const id = await esperando(c);
    const set = {
      estado: "enviado",
      valor_centavos: 100,
      valido_ate: emDias(2),
      aprovado_por: c.conta,
    };
    await recusaCom(mudar(c.empresa, ATOR_SECRETARIA, id, set), "42501", "so_uma_pessoa_aprova");
    await recusaCom(
      mudar(c.empresa, ATOR_LINK_PUBLICO, id, set),
      "42501",
      "link_nao_mexe_em_orcamento",
    );
    expect((await orcamentoDoBanco(a, c.empresa, id)).estado).toBe("esperando_dono");
  });

  it("quem aprova assina por si: aprovado_por diferente do ator ou nulo é recusado (42501)", async () => {
    const c = await cena();
    const id = await esperando(c);
    const outra = await contaDeDono(a, c.empresa);
    const set = { estado: "enviado", valor_centavos: 100, valido_ate: emDias(2) };
    await recusaCom(
      mudar(c.empresa, c.conta, id, { ...set, aprovado_por: outra }),
      "42501",
      "aprovado_por_nao_e_o_ator",
    );
    await recusaCom(
      mudar(c.empresa, c.conta, id, { ...set, aprovado_por: null }),
      "42501",
      "aprovado_por_nao_e_o_ator",
    );
  });

  it("validade no passado ou ausente é recusada (23514)", async () => {
    const c = await cena();
    const id = await esperando(c);
    await recusaCom(
      mudar(c.empresa, c.conta, id, {
        estado: "enviado",
        valor_centavos: 100,
        valido_ate: new Date(Date.now() - 60_000),
        aprovado_por: c.conta,
      }),
      "23514",
      "validade_no_passado",
    );
  });

  it("esperando para cancelado só por uma pessoa (não vou orçar)", async () => {
    const c = await cena();
    const id = await esperando(c);
    await recusaCom(
      mudar(c.empresa, ATOR_SECRETARIA, id, {
        estado: "cancelado",
        cancelado_por: ATOR_SECRETARIA,
      }),
      "42501",
      "so_uma_pessoa_cancela",
    );
    await recusaCom(
      mudar(c.empresa, c.conta, id, { estado: "cancelado", cancelado_por: null }),
      "42501",
      "so_uma_pessoa_cancela",
    );
    await mudar(c.empresa, c.conta, id, { estado: "cancelado", cancelado_por: c.conta });
    const l = await orcamentoDoBanco(a, c.empresa, id);
    expect(l.estado).toBe("cancelado");
    expect(l.cancelado_por).toBe(c.conta);
    expect(l.cancelado_em).toBeInstanceOf(Date);
  });

  it("esperando não vira aceito, recusado nem vencido (23514 orcamento_transicao_invalida)", async () => {
    const c = await cena();
    const id = await esperando(c);
    for (const alvo of ["aceito", "recusado", "vencido"]) {
      await recusaCom(
        mudar(c.empresa, ATOR_SECRETARIA, id, { estado: alvo }),
        "23514",
        "orcamento_transicao_invalida",
      );
    }
  });
});

describe("OA3. transições: enviado", () => {
  it("enviado para aceito e recusado só pela secretária; pessoa e link são recusados", async () => {
    const c = await cena();
    const id = await enviado(c);
    await recusaCom(
      mudar(c.empresa, c.conta, id, { estado: "aceito" }),
      "42501",
      "so_a_secretaria_responde",
    );
    await recusaCom(
      mudar(c.empresa, c.conta, id, { estado: "recusado" }),
      "42501",
      "so_a_secretaria_responde",
    );
    await recusaCom(
      mudar(c.empresa, ATOR_LINK_PUBLICO, id, { estado: "aceito" }),
      "42501",
      "link_nao_mexe_em_orcamento",
    );
    await mudar(c.empresa, ATOR_SECRETARIA, id, { estado: "aceito" });
    const l = await orcamentoDoBanco(a, c.empresa, id);
    expect(l.estado).toBe("aceito");
    expect(l.respondido_em).toBeInstanceOf(Date);
  });

  it("recusar grava respondido_em; depois o orçamento é final", async () => {
    const c = await cena();
    const id = await recusado(c);
    const l = await orcamentoDoBanco(a, c.empresa, id);
    expect(l.estado).toBe("recusado");
    expect(l.respondido_em).toBeInstanceOf(Date);
  });

  it("aceitar depois do prazo é recusado pelo banco (23514 orcamento_vencido); recusar vale", async () => {
    const c = await cena();
    const id = await enviado(c);
    await vencerPrazo(a, c.empresa, id);
    await recusaCom(
      mudar(c.empresa, ATOR_SECRETARIA, id, { estado: "aceito" }),
      "23514",
      "orcamento_vencido",
    );
    await mudar(c.empresa, ATOR_SECRETARIA, id, { estado: "recusado" });
    expect((await orcamentoDoBanco(a, c.empresa, id)).estado).toBe("recusado");
  });

  it("enviado para vencido: só depois do prazo (23514 orcamento_ainda_valido), por qualquer ator exceto o link", async () => {
    const c = await cena();
    const id = await enviado(c);
    await recusaCom(
      mudar(c.empresa, ATOR_SECRETARIA, id, { estado: "vencido" }),
      "23514",
      "orcamento_ainda_valido",
    );
    await vencerPrazo(a, c.empresa, id);
    await recusaCom(
      mudar(c.empresa, ATOR_LINK_PUBLICO, id, { estado: "vencido" }),
      "42501",
      "link_nao_mexe_em_orcamento",
    );
    await mudar(c.empresa, c.conta, id, { estado: "vencido" });
    expect((await orcamentoDoBanco(a, c.empresa, id)).estado).toBe("vencido");
    const outro = await enviado(c);
    await vencerPrazo(a, c.empresa, outro);
    await mudar(c.empresa, ATOR_SECRETARIA, outro, { estado: "vencido" });
    expect((await orcamentoDoBanco(a, c.empresa, outro)).estado).toBe("vencido");
  });

  it("enviado para cancelado: uma pessoa, assinando por si; a secretária não cancela pedido aprovado", async () => {
    const c = await cena();
    const id = await enviado(c);
    await recusaCom(
      mudar(c.empresa, ATOR_SECRETARIA, id, {
        estado: "cancelado",
        cancelado_por: ATOR_SECRETARIA,
      }),
      "42501",
      "so_uma_pessoa_cancela",
    );
    await recusaCom(
      mudar(c.empresa, c.conta, id, { estado: "cancelado", cancelado_por: ATOR_SECRETARIA }),
      "42501",
      "so_uma_pessoa_cancela",
    );
    await mudar(c.empresa, c.conta, id, { estado: "cancelado", cancelado_por: c.conta });
    expect((await orcamentoDoBanco(a, c.empresa, id)).estado).toBe("cancelado");
  });

  it("a secretária só cancela desconto pela regra, sem motivo, assinando por si (substituição)", async () => {
    const c = await cena();
    const id = await descontoDireto(c);
    await recusaCom(
      mudar(c.empresa, ATOR_SECRETARIA, id, {
        estado: "cancelado",
        cancelado_por: ATOR_SECRETARIA,
        motivo_cancelamento: cifradoDeTeste(c.empresa, "orcamentos.motivo_cancelamento", "x"),
      }),
      "42501",
      "so_uma_pessoa_cancela",
    );
    await mudar(c.empresa, ATOR_SECRETARIA, id, {
      estado: "cancelado",
      cancelado_por: ATOR_SECRETARIA,
    });
    const l = await orcamentoDoBanco(a, c.empresa, id);
    expect(l.estado).toBe("cancelado");
    expect(l.cancelado_por).toBe(ATOR_SECRETARIA);
  });

  it("valor, validade e aprovação não mudam depois de enviado (23514 orcamento_so_muda_ao_enviar)", async () => {
    const c = await cena();
    const id = await enviado(c);
    await recusaCom(
      mudar(c.empresa, ATOR_SECRETARIA, id, { estado: "aceito", valor_centavos: 1 }),
      "23514",
      "orcamento_so_muda_ao_enviar",
    );
    await recusaCom(
      mudar(c.empresa, ATOR_SECRETARIA, id, { estado: "aceito", valido_ate: emDias(30) }),
      "23514",
      "orcamento_so_muda_ao_enviar",
    );
    await recusaCom(
      mudar(c.empresa, c.conta, id, {
        estado: "cancelado",
        cancelado_por: c.conta,
        aprovado_por: null,
      }),
      "23514",
      "orcamento_so_muda_ao_enviar",
    );
  });
});

describe("OA3. transições: aceito e estados finais", () => {
  it("aceito só vai para cancelado, e por uma pessoa", async () => {
    const c = await cena();
    const id = await aceito(c);
    await recusaCom(
      mudar(c.empresa, ATOR_SECRETARIA, id, {
        estado: "cancelado",
        cancelado_por: ATOR_SECRETARIA,
      }),
      "42501",
      "so_uma_pessoa_cancela",
    );
    for (const alvo of ["recusado", "vencido", "enviado", "esperando_dono"]) {
      await recusaCom(
        mudar(c.empresa, ATOR_SECRETARIA, id, { estado: alvo }),
        "23514",
        "orcamento_transicao_invalida",
      );
    }
    await mudar(c.empresa, c.conta, id, { estado: "cancelado", cancelado_por: c.conta });
    expect((await orcamentoDoBanco(a, c.empresa, id)).estado).toBe("cancelado");
  });

  it("recusado, vencido e cancelado são finais para todo ator (23514 orcamento_estado_final)", async () => {
    const c = await cena();
    for (const id of [await recusado(c), await vencido(c), await cancelado(c)]) {
      for (const ator of [c.conta, ATOR_SECRETARIA]) {
        for (const alvo of ["esperando_dono", "enviado", "aceito", "cancelado"]) {
          await recusaCom(
            mudar(c.empresa, ator, id, { estado: alvo }),
            "23514",
            "orcamento_estado_final",
          );
        }
      }
    }
  });

  it("repetir o mesmo estado não é transição (23514 orcamento_sem_transicao)", async () => {
    const c = await cena();
    const e1 = await esperando(c);
    const e2 = await aceito(c);
    await recusaCom(
      mudar(c.empresa, c.conta, e1, { estado: "esperando_dono" }),
      "23514",
      "orcamento_sem_transicao",
    );
    await recusaCom(
      mudar(c.empresa, ATOR_SECRETARIA, e2, { estado: "aceito" }),
      "23514",
      "orcamento_sem_transicao",
    );
  });
});

describe("OA3. o resto da linha é imutável e nada se apaga (R10)", () => {
  it("o dono do banco não consegue mudar descrição, serviço, telefone, origem nem preço de tabela (trigger)", async () => {
    const c = await cena();
    const id = await esperando(c);
    const mudancas: Array<[string, unknown]> = [
      ["descricao", cifradoDeTeste(c.empresa, "orcamentos.descricao", "Outra coisa")],
      ["servico_id", c.mechas],
      ["tipo_preco", "fixo"],
      ["preco_tabela_centavos", 1],
      ["origem", "desconto"],
      ["teste", !c.conv.teste],
      ["telefone_indice", Buffer.alloc(32, 7)],
      ["criado_em", new Date(0)],
    ];
    for (const [coluna, valor] of mudancas) {
      const e = await erroDe(
        mudar(c.empresa, c.conta, id, {
          estado: "cancelado",
          cancelado_por: c.conta,
          [coluna]: valor,
        }),
      );
      // Ou o trigger (imutável), ou um CHECK que vê a linha inconsistente: nunca passa.
      expect(["23514"], coluna).toContain(e.code);
    }
    expect((await orcamentoDoBanco(a, c.empresa, id)).estado).toBe("esperando_dono");
  });

  it("o app não tem UPDATE nas colunas imutáveis (42501), mesmo como pessoa", async () => {
    const c = await cena();
    const id = await esperando(c);
    for (const coluna of [
      "descricao",
      "servico_id",
      "telefone_indice",
      "origem",
      "preco_tabela_centavos",
      "conversa_id",
      "teste",
    ]) {
      const e = await erroDe(
        comoApp(
          c.empresa,
          (tx) =>
            tx.query(`UPDATE public.orcamentos SET ${coluna} = ${coluna} WHERE id = $1`, [id]),
          c.conta,
        ),
      );
      expect(e.code, coluna).toBe("42501");
    }
  });

  it("DELETE é recusado para o app (42501) e para o dono do banco (trigger orcamento_nao_se_apaga)", async () => {
    const c = await cena();
    const id = await esperando(c);
    const doApp = await erroDe(
      comoApp(
        c.empresa,
        (tx) => tx.query("DELETE FROM public.orcamentos WHERE id = $1", [id]),
        c.conta,
      ),
    );
    expect(doApp.code).toBe("42501");
    await recusaCom(
      comoDonoAtor(a.dono, c.empresa, c.conta, (cx) =>
        cx.query("DELETE FROM public.orcamentos WHERE id = $1", [id]),
      ),
      "42501",
      "orcamento_nao_se_apaga",
    );
    expect((await orcamentoDoBanco(a, c.empresa, id)).id).toBe(id);
  });

  it("TRUNCATE é recusado para o app", async () => {
    const c = await cena();
    await esperando(c);
    const e = await erroDe(
      comoApp(c.empresa, (tx) => tx.query("TRUNCATE public.orcamentos"), c.conta),
    );
    expect(e.code).toBe("42501");
  });

  it("atualizado_em anda a cada transição", async () => {
    const c = await cena();
    const id = await esperando(c);
    const r1 = await lerComoDono<{ atualizado_em: Date; criado_em: Date }>(
      a,
      c.empresa,
      "SELECT atualizado_em, criado_em FROM public.orcamentos WHERE id = $1",
      [id],
    );
    await aprovarComoDono(a, c.empresa, id, c.conta);
    const r2 = await lerComoDono<{ atualizado_em: Date }>(
      a,
      c.empresa,
      "SELECT atualizado_em FROM public.orcamentos WHERE id = $1",
      [id],
    );
    expect((r2[0]?.atualizado_em ?? new Date(0)) > (r1[0]?.atualizado_em ?? new Date())).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// OA4. atores: quem insere o quê (R4, R18)
// ---------------------------------------------------------------------------------------------

describe("OA4. atores e inserção de orçamentos", () => {
  it("sem ator definido, nenhuma gravação passa (42501 ator_obrigatorio)", async () => {
    const c = await cena();
    await a.dono.query("BEGIN");
    try {
      await a.dono.query("SELECT set_config('app.empresa_id', $1, true)", [c.empresa]);
      const e = await erroDe(
        a.dono.query(
          `INSERT INTO public.orcamentos (empresa_id, conversa_id, telefone_indice, teste, origem, descricao, estado)
           VALUES ($1, $2, $3, true, 'pedido', $4, 'esperando_dono')`,
          [
            c.empresa,
            c.conv.id,
            c.conv.telefoneIndice,
            cifradoDeTeste(c.empresa, "orcamentos.descricao", "x"),
          ],
        ),
      );
      expect(e.code).toBe("42501");
      expect(e.message).toContain("ator_obrigatorio");
    } finally {
      await a.dono.query("ROLLBACK");
    }
  });

  it("só a secretária cria orçamento: pessoa e link são recusados (42501)", async () => {
    const c = await cena();
    await recusaCom(inserirPedidoComo(c, c.conta), "42501", "orcamento_nasce_pela_secretaria");
    await recusaCom(inserirPedidoComo(c, ATOR_LINK_PUBLICO), "42501", "link_nao_mexe_em_orcamento");
    await inserirPedidoComo(c, ATOR_SECRETARIA);
  });

  it("nasce limpo: sem entrega, resposta nem cancelamento (23514)", async () => {
    const c = await cena();
    await recusaCom(
      inserirPedidoComo(c, ATOR_SECRETARIA, { respondido_em: new Date() }),
      "23514",
      "orcamento_nasce_limpo",
    );
    await recusaCom(
      inserirPedidoComo(c, ATOR_SECRETARIA, { cancelado_em: new Date(), cancelado_por: c.conta }),
      "23514",
      "orcamento_nasce_limpo",
    );
  });

  it("pedido (origem 'pedido') nunca nasce enviado nem aceito (23514)", async () => {
    const c = await cena();
    for (const estado of ["enviado", "aceito", "recusado", "vencido", "cancelado"]) {
      const e = await erroDe(
        inserirPedidoComo(c, ATOR_SECRETARIA, {
          estado,
          valor_centavos: 100,
          valido_ate: emDias(2),
          enviado_em: new Date(Date.now() - 1000),
        }),
      );
      expect(e.code, estado).toBe("23514");
    }
  });

  it("desconto pela regra nasce enviado quando está dentro da regra (valor, validade e enviado_em)", async () => {
    const c = await cena();
    const id = await descontoDireto(c, { preco: 5000, pct: 10 });
    const l = await orcamentoDoBanco(a, c.empresa, id);
    expect(l.estado).toBe("enviado");
    expect(l.valor_centavos).toBe(4500);
    expect(l.aprovado_por).toBeNull();
    expect(l.enviado_em).toBeInstanceOf(Date);
  });

  it("desconto acima do máximo da empresa, do serviço ou com valor acima do limite é recusado (23514 desconto_fora_da_regra)", async () => {
    const c = await cena();
    await recusaCom(descontoDireto(c, { pct: 11 }), "23514", "desconto_fora_da_regra");
    // O limite do dono é R$ 300,00: um serviço de R$ 400,00 com 10 % (R$ 360,00) passa do limite.
    const caro = await semearServicoOrc(a, c.empresa, { nome: "Caro", precoCentavos: 40_000 });
    await recusaCom(
      descontoDireto(c, { servico: caro, preco: 40_000, pct: 10 }),
      "23514",
      "desconto_fora_da_regra",
    );
    // O máximo do serviço (5 %) vale mais que o da empresa (10 %).
    const barato = await semearServicoOrc(a, c.empresa, {
      nome: "Barato",
      precoCentavos: 10_000,
      descontoMaximoPct: 5,
    });
    await recusaCom(
      descontoDireto(c, { servico: barato, preco: 10_000, pct: 6 }),
      "23514",
      "desconto_fora_da_regra",
    );
    await descontoDireto(c, { servico: barato, preco: 10_000, pct: 5 });
  });

  it("desconto com preço de tabela desatualizado, serviço desativado, a partir de ou sob orçamento é recusado", async () => {
    const c = await cena();
    await recusaCom(descontoDireto(c, { preco: 4000 }), "23514", "desconto_fora_da_regra");
    await recusaCom(
      descontoDireto(c, { servico: c.progressiva, preco: 18_000, tipo: "a_partir_de" }),
      "23514",
      "desconto_fora_da_regra",
    );
    await recusaCom(
      descontoDireto(c, { servico: c.mechas, preco: 123_400, tipo: "sob_orcamento" }),
      "23514",
      "desconto_fora_da_regra",
    );
    await comoDonoAtor(a.dono, c.empresa, c.conta, (cx) =>
      cx.query("UPDATE public.servicos SET ativo = false WHERE id = $1", [c.corte]),
    );
    await recusaCom(descontoDireto(c), "23514", "desconto_fora_da_regra");
  });

  it("desconto pela regra com validade no passado, aprovado_por preenchido ou sem regra da empresa é recusado", async () => {
    const c = await cena();
    await recusaCom(
      descontoDireto(c, { validoAte: new Date(Date.now() - 60_000) }),
      "23514",
      "desconto_fora_da_regra",
    );
    await recusaCom(
      descontoDireto(c, { aprovadoPor: c.conta }),
      "23514",
      "orcamento_nasce_esperando_dono",
    );
    // Sem linha em regras_orcamento o máximo é 0 %: nenhum desconto passa.
    await comoDonoAtor(a.dono, c.empresa, c.conta, (cx) =>
      cx.query("DELETE FROM public.regras_orcamento"),
    );
    await recusaCom(descontoDireto(c, { pct: 1 }), "23514", "desconto_fora_da_regra");
  });

  it("o valor do desconto tem de ser preço menos o piso do percentual (CHECK orcamentos_desconto_coerente)", async () => {
    const c = await cena();
    const e = await erroDe(descontoDireto(c, { preco: 5000, pct: 10, valor: 4400 }));
    expect(e.code).toBe("23514");
    expect(e.constraint).toBe("orcamentos_desconto_coerente");
    const sem = await erroDe(descontoDireto(c, { preco: 5000, pct: 10, valor: 4501 }));
    expect(sem.constraint).toBe("orcamentos_desconto_coerente");
  });
});

// ---------------------------------------------------------------------------------------------
// OA5. dinheiro (R13)
// ---------------------------------------------------------------------------------------------

describe("OA5. dinheiro em centavos inteiros (R13)", () => {
  it("o valor aprovado vai de 0 a R$ 1.000.000,00; fora disso o CHECK recusa", async () => {
    const c = await cena();
    const id = await esperando(c);
    for (const valor of [-1, 100_000_001]) {
      const e = await erroDe(
        mudar(c.empresa, c.conta, id, {
          estado: "enviado",
          valor_centavos: valor,
          valido_ate: emDias(2),
          aprovado_por: c.conta,
        }),
      );
      expect(e.code).toBe("23514");
      expect(e.constraint).toBe("orcamentos_valor_valido");
    }
    await aprovarComoDono(a, c.empresa, id, c.conta, { valor: 100_000_000 });
    expect((await orcamentoDoBanco(a, c.empresa, id)).valor_centavos).toBe(100_000_000);
  });

  it("R$ 1.000.000,00 com 99 % de desconto: inteiro de 64 bits, valor 1.000.000, sem estouro", async () => {
    const c = await cena();
    await definirRegras(a, c.empresa, { desconto: 100, limite: null });
    const gigante = await semearServicoOrc(a, c.empresa, {
      nome: "Gigante",
      precoCentavos: 100_000_000,
    });
    const id = await descontoDireto(c, { servico: gigante, preco: 100_000_000, pct: 99 });
    expect((await orcamentoDoBanco(a, c.empresa, id)).valor_centavos).toBe(1_000_000);
    const id2 = await descontoDireto(c, {
      servico: gigante,
      preco: 100_000_000,
      pct: 99,
      estado: "enviado",
    }).catch(() => "");
    // Um segundo desconto valendo para o mesmo cliente e serviço bate no índice único.
    expect(id2).toBe("");
  });

  // Fatia 2.1c-1 (MP-Z3): o desconto de 100 % pela regra que zera o preço não é gravado pelo banco.
  it("MP-Z3 o INSERT direto com valor 0 pela regra é recusado (orcamentos_valor_valido_regra_positivo)", async () => {
    const c = await cena();
    await definirRegras(a, c.empresa, { desconto: 100, limite: null });
    const gigante = await semearServicoOrc(a, c.empresa, {
      nome: "Gigante",
      precoCentavos: 100_000_000,
    });
    const erro = await erroDe(
      descontoDireto(c, { servico: gigante, preco: 100_000_000, pct: 100 }),
    );
    expect(erro).toMatchObject({
      code: "23514",
      constraint: "orcamentos_valor_valido_regra_positivo",
    });
  });

  it("MP-Z3 valor 1 pela regra (preço 1, 99 %) passa", async () => {
    const c = await cena();
    await definirRegras(a, c.empresa, { desconto: 100, limite: null });
    const um = await semearServicoOrc(a, c.empresa, { nome: "Um centavo", precoCentavos: 1 });
    const id = await descontoDireto(c, { servico: um, preco: 1, pct: 99 });
    expect((await orcamentoDoBanco(a, c.empresa, id)).valor_centavos).toBe(1);
  });

  it("MP-Z3 aprovar com valor 0 (aprovado_por preenchido) é recusado pelo CHECK antigo", async () => {
    const c = await cena();
    const zero = await semearPedido(a, c.empresa, c.conv, { servicoId: c.mechas });
    const erro = await erroDe(aprovarComoDono(a, c.empresa, zero, c.conta, { valor: 0 }));
    expect(erro).toMatchObject({
      code: "23514",
      constraint: "orcamentos_valor_valido_aprovado_positivo",
    });
  });

  it("49,99 com 7 %: o piso dá 4650, e valor 4649 ou 4651 é recusado", async () => {
    const c = await cena();
    await definirRegras(a, c.empresa, { desconto: 10, limite: null });
    const s4999 = await semearServicoOrc(a, c.empresa, { nome: "Quebrado", precoCentavos: 4999 });
    await descontoDireto(c, { servico: s4999, preco: 4999, pct: 7, valor: 4650 });
    for (const errado of [4649, 4651]) {
      const e = await erroDe(
        descontoDireto(c, { servico: s4999, preco: 4999, pct: 7, valor: errado }),
      );
      expect(e.constraint, String(errado)).toBe("orcamentos_desconto_coerente");
    }
  });

  it("um desconto valendo por cliente e serviço: o segundo bate no índice único (23505)", async () => {
    const c = await cena();
    await descontoDireto(c);
    const e = await erroDe(descontoDireto(c, { pct: 5 }));
    expect(e.code).toBe("23505");
    expect(e.constraint).toBe("orcamentos_um_desconto_valendo_idx");
  });

  it("o preço de tabela e o percentual pedido ficam dentro dos limites (CHECK)", async () => {
    const c = await cena();
    const e1 = await erroDe(descontoDireto(c, { pct: 0, valor: 5000 }));
    expect(e1.code).toBe("23514");
    const e2 = await erroDe(descontoDireto(c, { pct: 101, valor: 0 }));
    expect(e2.code).toBe("23514");
  });
});

// ---------------------------------------------------------------------------------------------
// OA6. avisos do dono (tipo novo)
// ---------------------------------------------------------------------------------------------

async function inserirAviso(c: Cena, colunas: Record<string, unknown>): Promise<string> {
  const base = { empresa_id: c.empresa, ...colunas };
  const nomes = Object.keys(base);
  const r = await comoDonoAtor(a.dono, c.empresa, ATOR_SECRETARIA, (cx) =>
    cx.query<{ id: string }>(
      `INSERT INTO public.avisos_dono (${nomes.join(", ")})
       VALUES (${nomes.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
      nomes.map((n) => (base as Record<string, unknown>)[n]),
    ),
  );
  return r.rows[0]?.id ?? "";
}

describe("OA6. avisos do dono: tipo 'orcamento'", () => {
  it("aceita o aviso completo: conversa, orçamento e motivo 'orcamento' ou 'desconto'", async () => {
    const c = await cena();
    const id = await esperando(c);
    await inserirAviso(c, {
      tipo: "orcamento",
      conversa_id: c.conv.id,
      orcamento_id: id,
      motivo: "orcamento",
    });
    const id2 = await esperando(c);
    await inserirAviso(c, {
      tipo: "orcamento",
      conversa_id: c.conv.id,
      orcamento_id: id2,
      motivo: "desconto",
    });
    expect((await avisosDe(a, c.empresa)).filter((x) => x.tipo === "orcamento")).toHaveLength(2);
  });

  it("recusa a forma errada (CHECK avisos_dono_forma_do_tipo)", async () => {
    const c = await cena();
    const id = await esperando(c);
    const casos: Array<Record<string, unknown>> = [
      { tipo: "orcamento", conversa_id: c.conv.id, motivo: "orcamento" }, // sem orcamento_id
      { tipo: "orcamento", orcamento_id: id, motivo: "orcamento" }, // sem conversa
      { tipo: "orcamento", conversa_id: c.conv.id, orcamento_id: id }, // sem motivo
      { tipo: "orcamento", conversa_id: c.conv.id, orcamento_id: id, motivo: "reclamacao" },
      {
        tipo: "orcamento",
        conversa_id: c.conv.id,
        orcamento_id: id,
        motivo: "orcamento",
        referencia_mes: "2026-12-01",
      },
      {
        tipo: "orcamento",
        conversa_id: c.conv.id,
        orcamento_id: id,
        motivo: "orcamento",
        resumo: cifradoDeTeste(c.empresa, "avisos_dono.resumo", "resumo"),
      },
      { tipo: "precisa_do_dono", conversa_id: c.conv.id, motivo: "outro", orcamento_id: id },
      { tipo: "cota_80", referencia_mes: "2026-12-01", orcamento_id: id },
    ];
    for (const [i, caso] of casos.entries()) {
      const e = await erroDe(inserirAviso(c, caso));
      expect(e.code, `caso ${i}`).toBe("23514");
      expect(e.constraint, `caso ${i}`).toBe("avisos_dono_forma_do_tipo");
    }
  });

  it("um aviso por orçamento (índice único avisos_dono_um_por_orcamento_idx)", async () => {
    const c = await cena();
    const id = await esperando(c);
    await inserirAviso(c, {
      tipo: "orcamento",
      conversa_id: c.conv.id,
      orcamento_id: id,
      motivo: "orcamento",
    });
    const e = await erroDe(
      inserirAviso(c, {
        tipo: "orcamento",
        conversa_id: c.conv.id,
        orcamento_id: id,
        motivo: "desconto",
      }),
    );
    expect(e.code).toBe("23505");
    expect(e.constraint).toBe("avisos_dono_um_por_orcamento_idx");
  });

  it("precisa_do_dono e as cotas seguem como antes: um aberto por conversa, um por mês", async () => {
    const c = await cena();
    const id = await esperando(c);
    await inserirAviso(c, {
      tipo: "orcamento",
      conversa_id: c.conv.id,
      orcamento_id: id,
      motivo: "orcamento",
    });
    // O aviso de orçamento NÃO ocupa a vaga do "precisa do dono" da mesma conversa.
    await inserirAviso(c, {
      tipo: "precisa_do_dono",
      conversa_id: c.conv.id,
      motivo: "reclamacao",
    });
    const e = await erroDe(
      inserirAviso(c, { tipo: "precisa_do_dono", conversa_id: c.conv.id, motivo: "outro" }),
    );
    expect(e.code).toBe("23505");
    await inserirAviso(c, { tipo: "cota_80", referencia_mes: "2026-12-01" });
    const dup = await erroDe(inserirAviso(c, { tipo: "cota_80", referencia_mes: "2026-12-01" }));
    expect(dup.code).toBe("23505");
    // Dois orçamentos na mesma conversa convivem.
    const id2 = await esperando(c);
    await inserirAviso(c, {
      tipo: "orcamento",
      conversa_id: c.conv.id,
      orcamento_id: id2,
      motivo: "orcamento",
    });
  });

  it("liberarConversa resolve só o aviso 'precisa do dono'; o aviso do orçamento continua aberto", async () => {
    const c = await cena();
    const id = await esperando(c);
    const avisoOrc = await inserirAviso(c, {
      tipo: "orcamento",
      conversa_id: c.conv.id,
      orcamento_id: id,
      motivo: "orcamento",
    });
    const avisoPrec = await inserirAviso(c, {
      tipo: "precisa_do_dono",
      conversa_id: c.conv.id,
      motivo: "reclamacao",
    });
    await s.conversas.liberarConversa(c.empresa, c.conv.id, c.conta);
    const avisos = await avisosDe(a, c.empresa);
    const orc = avisos.find((x) => x.id === avisoOrc);
    const prec = avisos.find((x) => x.id === avisoPrec);
    expect(orc?.resolvido_em).toBeNull();
    expect(prec?.resolvido_por).toBe(c.conta);
  });

  it("o aviso do orçamento é resolvido uma vez; a resolução deixa o ator na auditoria", async () => {
    const c = await cena();
    const id = await esperando(c);
    const aviso = await inserirAviso(c, {
      tipo: "orcamento",
      conversa_id: c.conv.id,
      orcamento_id: id,
      motivo: "orcamento",
    });
    await comoDonoAtor(a.dono, c.empresa, c.conta, (cx) =>
      cx.query("UPDATE public.avisos_dono SET resolvido_por = $2 WHERE id = $1", [aviso, c.conta]),
    );
    const trilha = await auditoriaDe(a, c.empresa, "avisos_dono", aviso);
    expect(trilha.map((t) => t.acao)).toEqual(["inserir", "alterar"]);
    expect(trilha[1]?.ator_id).toBe(c.conta);
    const e = await erroDe(
      comoDonoAtor(a.dono, c.empresa, c.conta, (cx) =>
        cx.query("UPDATE public.avisos_dono SET resolvido_por = $2 WHERE id = $1", [
          aviso,
          c.conta,
        ]),
      ),
    );
    expect(e.message).toContain("aviso_ja_resolvido");
  });
});

// ---------------------------------------------------------------------------------------------
// OA7. fotos
// ---------------------------------------------------------------------------------------------

async function mensagemSeq(c: Cena, conversaId = c.conv.id): Promise<number> {
  const r = await s.conversas.gravarMensagemCliente(c.empresa, conversaId, "oi, segue a foto");
  if (!r.ok) {
    throw new Error("mensagem recusada");
  }
  return r.seq;
}

async function inserirFoto(c: Cena, extra: Record<string, unknown> = {}): Promise<string> {
  const seq = typeof extra.mensagem_seq === "number" ? extra.mensagem_seq : await mensagemSeq(c);
  const base: Record<string, unknown> = {
    empresa_id: c.empresa,
    conversa_id: c.conv.id,
    mensagem_seq: seq,
    tipo_mime: "image/png",
    tamanho_bytes: 1234,
    arquivo: randomUUID(),
    ...extra,
  };
  const nomes = Object.keys(base);
  const r = await comoDonoAtor(a.dono, c.empresa, ATOR_SECRETARIA, (cx) =>
    cx.query<{ id: string }>(
      `INSERT INTO public.fotos_orcamento (${nomes.join(", ")})
       VALUES (${nomes.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
      nomes.map((n) => base[n]),
    ),
  );
  return r.rows[0]?.id ?? "";
}

function ligarFoto(
  c: Cena,
  foto: string,
  orcamento: string | null,
  ator: ContaId = ATOR_SECRETARIA,
): Promise<unknown> {
  return comoDonoAtor(a.dono, c.empresa, ator, (cx) =>
    cx.query("UPDATE public.fotos_orcamento SET orcamento_id = $2 WHERE id = $1", [
      foto,
      orcamento,
    ]),
  );
}

describe("OA7. fotos do orçamento", () => {
  it("a foto nasce com 12 meses de validade e sem orçamento", async () => {
    const c = await cena();
    const id = await inserirFoto(c);
    const r = await lerComoDono<{ meses: number; orcamento_id: string | null }>(
      a,
      c.empresa,
      `SELECT (expira_em = criado_em + interval '12 months')::int AS meses, orcamento_id
         FROM public.fotos_orcamento WHERE id = $1`,
      [id],
    );
    expect(r[0]?.meses).toBe(1);
    expect(r[0]?.orcamento_id).toBeNull();
  });

  it("a foto aponta para uma mensagem que existe (FK composta 23503)", async () => {
    const c = await cena();
    const e = await erroDe(inserirFoto(c, { mensagem_seq: 999 }));
    expect(e.code).toBe("23503");
  });

  it("tipo, tamanho, nome do arquivo e validade são conferidos pelo banco", async () => {
    const c = await cena();
    const casos: Array<[Record<string, unknown>, string]> = [
      [{ tipo_mime: "image/gif" }, "fotos_orcamento_tipo_valido"],
      [{ tipo_mime: "application/pdf" }, "fotos_orcamento_tipo_valido"],
      [{ tamanho_bytes: 0 }, "fotos_orcamento_tamanho_valido"],
      [{ tamanho_bytes: 5_242_881 }, "fotos_orcamento_tamanho_valido"],
      [{ arquivo: "../../etc/passwd" }, "fotos_orcamento_arquivo_valido"],
      [{ arquivo: "foto.png" }, "fotos_orcamento_arquivo_valido"],
      [{ arquivo: randomUUID().toUpperCase() }, "fotos_orcamento_arquivo_valido"],
      [
        { expira_em: new Date(Date.now() + 365 * 86_400_000 * 5) },
        "fotos_orcamento_validade_12_meses",
      ],
    ];
    for (const [extra, constraint] of casos) {
      const e = await erroDe(inserirFoto(c, extra));
      expect(e.constraint, JSON.stringify(extra)).toBe(constraint);
    }
    await inserirFoto(c, { tamanho_bytes: 5_242_880, tipo_mime: "image/webp" });
  });

  it("o nome do arquivo é único (23505)", async () => {
    const c = await cena();
    const arquivo = randomUUID();
    await inserirFoto(c, { arquivo });
    const e = await erroDe(inserirFoto(c, { arquivo }));
    expect(e.code).toBe("23505");
  });

  it("o orçamento é ligado uma vez só: depois, mudar ou soltar é recusado (23514)", async () => {
    const c = await cena();
    const o1 = await esperando(c);
    const o2 = await esperando(c);
    const foto = await inserirFoto(c);
    await ligarFoto(c, foto, o1);
    await recusaCom(ligarFoto(c, foto, o2), "23514", "foto_ja_ligada");
    await recusaCom(ligarFoto(c, foto, null), "23514", "foto_ja_ligada");
    const solta = await inserirFoto(c);
    await recusaCom(ligarFoto(c, solta, null), "23514", "foto_sem_ligacao");
  });

  it("nenhuma outra coluna da foto muda, nem para o dono do banco (foto_imutavel)", async () => {
    const c = await cena();
    const o1 = await esperando(c);
    const foto = await inserirFoto(c);
    await recusaCom(
      comoDonoAtor(a.dono, c.empresa, ATOR_SECRETARIA, (cx) =>
        cx.query(
          "UPDATE public.fotos_orcamento SET orcamento_id = $2, tamanho_bytes = 1 WHERE id = $1",
          [foto, o1],
        ),
      ),
      "23514",
      "foto_imutavel",
    );
  });

  it("a foto nunca se apaga: DELETE do app (42501) e do dono (foto_nao_se_apaga)", async () => {
    const c = await cena();
    const foto = await inserirFoto(c);
    const doApp = await erroDe(
      comoApp(c.empresa, (tx) =>
        tx.query("DELETE FROM public.fotos_orcamento WHERE id = $1", [foto]),
      ),
    );
    expect(doApp.code).toBe("42501");
    await recusaCom(
      comoDonoAtor(a.dono, c.empresa, c.conta, (cx) =>
        cx.query("DELETE FROM public.fotos_orcamento WHERE id = $1", [foto]),
      ),
      "42501",
      "foto_nao_se_apaga",
    );
  });

  it("a foto não liga a orçamento de outra empresa (FK composta 23503)", async () => {
    const c = await cena();
    const outra = await semearEmpresa(a, { nome: "Outra" });
    const convB = await abrirConversaOrc(s, outra);
    const orcB = await semearPedido(a, outra, convB);
    const foto = await inserirFoto(c);
    const e = await erroDe(ligarFoto(c, foto, orcB));
    expect(e.code).toBe("23503");
  });
});

// ---------------------------------------------------------------------------------------------
// OA8. serviços e regras da empresa
// ---------------------------------------------------------------------------------------------

describe("OA8. serviços: tipo de preço, desconto do serviço e perguntas", () => {
  it("serviço novo é fixo, sem desconto próprio e sem perguntas", async () => {
    const m = await mundoSecretaria(a);
    const r = await lerComoDono<{
      tipo_preco: string;
      desconto_maximo_pct: number | null;
      perguntas_orcamento: string[];
    }>(
      a,
      m.empresa,
      "SELECT tipo_preco, desconto_maximo_pct, perguntas_orcamento FROM public.servicos WHERE id = $1",
      [m.servico],
    );
    expect(r[0]).toEqual({
      tipo_preco: "fixo",
      desconto_maximo_pct: null,
      perguntas_orcamento: [],
    });
  });

  it("o CHECK recusa tipo inválido, desconto fora de 0 a 100 e perguntas mal formadas", async () => {
    const m = await mundoSecretaria(a);
    const alterar = (set: string, v: unknown) =>
      comoDonoAtor(a.dono, m.empresa, a.ator, (cx) =>
        cx.query(`UPDATE public.servicos SET ${set} WHERE id = $2`, [v, m.servico]),
      );
    const casos: Array<[string, unknown, string]> = [
      ["tipo_preco = $1", "gratis", "servicos_tipo_preco_valido"],
      ["desconto_maximo_pct = $1", -1, "servicos_desconto_maximo_valido"],
      ["desconto_maximo_pct = $1", 101, "servicos_desconto_maximo_valido"],
      [
        "perguntas_orcamento = $1::text[]",
        ["a", "b", "c", "d", "e", "f"],
        "servicos_perguntas_orcamento_forma",
      ],
      ["perguntas_orcamento = $1::text[]", ["a", null], "servicos_perguntas_orcamento_forma"],
      [
        "perguntas_orcamento = $1::text[]",
        ["x".repeat(1000), "y".repeat(1000), "z".repeat(1001)],
        "servicos_perguntas_orcamento_forma",
      ],
    ];
    for (const [set, v, constraint] of casos) {
      const e = await erroDe(alterar(set, v));
      expect(e.constraint, set + String(v)).toBe(constraint);
    }
    await alterar("desconto_maximo_pct = $1", 0);
    await alterar("desconto_maximo_pct = $1", 100);
    await alterar("perguntas_orcamento = $1::text[]", ["a", "b", "c", "d", "e"]);
  });

  it("a mudança do serviço fica na auditoria com o ator da sessão", async () => {
    const m = await mundoSecretaria(a);
    const conta = await contaDeDono(a, m.empresa);
    await comoDonoAtor(a.dono, m.empresa, conta, (cx) =>
      cx.query("UPDATE public.servicos SET tipo_preco = 'a_partir_de' WHERE id = $1", [m.servico]),
    );
    const trilha = await auditoriaDe(a, m.empresa, "servicos", m.servico);
    const ultima = trilha[trilha.length - 1];
    expect(ultima?.acao).toBe("alterar");
    expect(ultima?.ator_id).toBe(conta);
    expect(ultima?.depois?.tipo_preco).toBe("a_partir_de");
    expect(ultima?.antes?.tipo_preco).toBe("fixo");
  });
});

describe("OA8. regras_orcamento", () => {
  it("o CHECK recusa desconto, limite e validade fora da faixa", async () => {
    const m = await mundoSecretaria(a);
    const gravar = (d: number, l: number | null, v: number) =>
      definirRegras(a, m.empresa, { desconto: d, limite: l, validade: v });
    expect((await erroDe(gravar(101, null, 7))).constraint).toBe(
      "regras_orcamento_desconto_valido",
    );
    expect((await erroDe(gravar(-1, null, 7))).constraint).toBe("regras_orcamento_desconto_valido");
    expect((await erroDe(gravar(10, -1, 7))).constraint).toBe("regras_orcamento_limite_valido");
    expect((await erroDe(gravar(10, 100_000_001, 7))).constraint).toBe(
      "regras_orcamento_limite_valido",
    );
    expect((await erroDe(gravar(10, null, 0))).constraint).toBe("regras_orcamento_validade_valida");
    expect((await erroDe(gravar(10, null, 91))).constraint).toBe(
      "regras_orcamento_validade_valida",
    );
    await gravar(100, 100_000_000, 90);
  });

  it("a secretária não grava nem muda as regras (42501), a pessoa sim", async () => {
    const c = await cena();
    await recusaCom(
      comoApp(
        c.empresa,
        (tx) => tx.query("UPDATE public.regras_orcamento SET desconto_maximo_pct = 90"),
        ATOR_SECRETARIA,
      ),
      "42501",
      "secretaria_nao_configura_a_si",
    );
    await comoApp(
      c.empresa,
      (tx) => tx.query("UPDATE public.regras_orcamento SET desconto_maximo_pct = 20"),
      c.conta,
    );
    const r = await lerComoDono<{ desconto_maximo_pct: number }>(
      a,
      c.empresa,
      "SELECT desconto_maximo_pct FROM public.regras_orcamento",
    );
    expect(r[0]?.desconto_maximo_pct).toBe(20);
  });

  it("a mudança das regras fica na auditoria com a conta que a fez", async () => {
    const c = await cena();
    await comoApp(
      c.empresa,
      (tx) => tx.query("UPDATE public.regras_orcamento SET limite_dono_centavos = 12345"),
      c.conta,
    );
    const trilha = await auditoriaDe(a, c.empresa, "regras_orcamento");
    const ultima = trilha[trilha.length - 1];
    expect(ultima?.acao).toBe("alterar");
    expect(ultima?.ator_id).toBe(c.conta);
    expect(ultima?.depois?.limite_dono_centavos).toBe(12345);
    expect(ultima?.antes?.limite_dono_centavos).toBe(30_000);
  });

  it("a auditoria dos orçamentos leva o ator certo em cada passo e não deixa a descrição em claro", async () => {
    const c = await cena();
    const id = await esperando(c);
    await aprovarComoDono(a, c.empresa, id, c.conta);
    await mudar(c.empresa, ATOR_SECRETARIA, id, { estado: "aceito" });
    await mudar(c.empresa, c.conta, id, { estado: "cancelado", cancelado_por: c.conta });
    const trilha = await auditoriaDe(a, c.empresa, "orcamentos", id);
    expect(trilha.map((t) => [t.acao, t.ator_id])).toEqual([
      ["inserir", ATOR_SECRETARIA],
      ["alterar", c.conta],
      ["alterar", ATOR_SECRETARIA],
      ["alterar", c.conta],
    ]);
    expect(JSON.stringify(trilha)).not.toContain("Quero um orçamento");
  });

  it("serviço criado direto sem as colunas novas continua válido (compatibilidade)", async () => {
    const empresa = await semearEmpresa(a, { nome: "Compat" });
    const servico = await semearServico(a, empresa, { nome: "Escova" });
    const r = await lerComoDono<{ tipo_preco: string }>(
      a,
      empresa,
      "SELECT tipo_preco FROM public.servicos WHERE id = $1",
      [servico],
    );
    expect(r[0]?.tipo_preco).toBe("fixo");
  });
});
