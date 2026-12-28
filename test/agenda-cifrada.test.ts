import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  agendaDoDia,
  cancelar,
  detalheAgendamento,
  ErroAgenda,
  lerAgendamento,
  marcar,
  remarcar,
} from "../src/db/agenda.ts";
import { criarCofre } from "../src/db/chaves.ts";
import { criarComEmpresa } from "../src/db/com-empresa.ts";
import { type ContaId, parseContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { provedorDoAmbiente } from "../src/seguranca/chave-mestra.ts";
import {
  type Ambiente,
  abrirAmbiente,
  contaComSenha,
  entrarComSucesso,
  fecharAmbiente,
  limparBanco,
  novoNavegador,
  postarLogado,
} from "./ajudantes/acesso.ts";
import {
  type Ambiente as AmbienteAgenda,
  comoDonoAtor,
  diaDeHoje,
  semearEmpresa,
  semearProfissional,
  semearServico,
  sp,
} from "./ajudantes/agenda.ts";
import { linhasDoCofre } from "./ajudantes/cofre.ts";
import { obter, type ServidorDeTeste } from "./ajudantes/web.ts";

/**
 * Agendamentos cifrados (fatia 1.3c, PR B): K4, K10, K17, K18, K20 e os casos do motivo de
 * cancelamento cifrado. O banco só guarda bytes cifrados; a camada TS cifra e decifra com o cofre.
 */

let a: Ambiente;
let ag: AmbienteAgenda;

beforeAll(async () => {
  a = await abrirAmbiente();
  ag = {
    dono: a.dono,
    pool: a.pool,
    comEmpresa: criarComEmpresa(a.pool),
    ator: parseContaId("0198f6a0-0000-7000-8000-000000000001") as ContaId,
  };
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparBanco(a);
});

const D = "2027-01-05";
const opcoes = { agora: new Date("2027-01-04T15:00:00Z") };

interface Mundo {
  readonly empresa: EmpresaId;
  readonly servico: string;
  readonly profissional: string;
}

async function mundo(nome: string, semCifra = false): Promise<Mundo> {
  const empresa = await semearEmpresa(ag, { nome, semCifra });
  const servico = await semearServico(ag, empresa);
  const profissional = await semearProfissional(ag, empresa, { servicos: [servico] });
  return { empresa, servico, profissional };
}

async function marcarOk(
  m: Mundo,
  hora: string,
  extra: { clienteNome?: string; observacao?: string | null } = {},
): Promise<string> {
  const r = await marcar(
    m.empresa,
    ag.ator,
    {
      profissionalId: m.profissional,
      servicoId: m.servico,
      inicio: sp(D, hora),
      clienteNome: extra.clienteNome ?? "Maria Souza",
      observacao: extra.observacao ?? null,
    },
    opcoes,
  );
  if (!r.ok) {
    throw new Error(`marcar falhou: ${r.motivo}`);
  }
  return r.id;
}

interface BytesDoBanco {
  readonly cliente_nome: Buffer;
  readonly observacao: Buffer | null;
  readonly motivo_cancelamento: Buffer | null;
}

async function bytesDe(empresa: EmpresaId, id: string): Promise<BytesDoBanco> {
  return comoDonoAtor(ag.dono, empresa, ag.ator, async (c) => {
    const r = await c.query<BytesDoBanco>(
      "SELECT cliente_nome, observacao, motivo_cancelamento FROM public.agendamentos WHERE id = $1",
      [id],
    );
    const linha = r.rows[0];
    if (linha === undefined) {
      throw new Error("agendamento não encontrado");
    }
    return linha;
  });
}

/** INSERT direto (dono) com bytes escolhidos. O formato precisa passar nas restrições do banco. */
async function inserirBytes(
  m: Mundo,
  hora: string,
  nome: Buffer,
  observacao: Buffer | null = null,
): Promise<string> {
  const inicio = sp(D, hora);
  return comoDonoAtor(ag.dono, m.empresa, ag.ator, async (c) => {
    const r = await c.query<{ id: string }>(
      `INSERT INTO public.agendamentos
         (empresa_id, profissional_id, servico_id, periodo, cliente_nome, observacao, preco_centavos)
       VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), $6, $7, 5000)
       RETURNING id`,
      [
        m.empresa,
        m.profissional,
        m.servico,
        inicio,
        new Date(inicio.getTime() + 30 * 60_000),
        nome,
        observacao,
      ],
    );
    return r.rows[0]?.id ?? "";
  });
}

/** Bytes que passam nas restrições de formato (0x01 e tamanho), mas não são de nenhuma chave. */
const bytesAleatoriosValidos = (tamanho = 45): Buffer =>
  Buffer.concat([Buffer.from([0x01]), randomBytes(tamanho - 1)]);

async function esperarDadoIlegivel(p: Promise<unknown>): Promise<ErroAgenda> {
  try {
    await p;
  } catch (erro) {
    expect(erro).toBeInstanceOf(ErroAgenda);
    expect((erro as ErroAgenda).codigo).toBe("dado_ilegivel");
    return erro as ErroAgenda;
  }
  throw new Error("esperava ErroAgenda dado_ilegivel");
}

describe("os dados ficam cifrados no banco e voltam decifrados", () => {
  it("marcar e cancelar gravam bytes cifrados (formato 0x01), nunca o texto; as leituras decifram", async () => {
    const m = await mundo("Salão da Ju");
    const id = await marcarOk(m, "10:00", {
      clienteNome: "Joana d'Ávila 🌸",
      observacao: "Alergia a amônia\nTraz a filha",
    });
    expect(await cancelar(m.empresa, ag.ator, id, "Cliente viajou para Floripa", opcoes)).toBe(
      "ok",
    );

    const bytes = await bytesDe(m.empresa, id);
    for (const campo of [bytes.cliente_nome, bytes.observacao, bytes.motivo_cancelamento]) {
      expect(campo?.[0]).toBe(0x01);
    }
    const tudo = Buffer.concat([
      bytes.cliente_nome,
      bytes.observacao ?? Buffer.alloc(0),
      bytes.motivo_cancelamento ?? Buffer.alloc(0),
    ]);
    for (const texto of ["Joana", "Alergia", "Floripa", "Ávila"]) {
      expect(tudo.includes(Buffer.from(texto, "utf8")), texto).toBe(false);
    }

    const lido = await lerAgendamento(m.empresa, id);
    expect(lido).toMatchObject({
      clienteNome: "Joana d'Ávila 🌸",
      observacao: "Alergia a amônia\nTraz a filha",
      motivoCancelamento: "Cliente viajou para Floripa",
      status: "cancelado",
    });
    const detalhe = await detalheAgendamento(m.empresa, id);
    expect(detalhe?.agendamento.motivoCancelamento).toBe("Cliente viajou para Floripa");
    const dia = await agendaDoDia(m.empresa, { dia: D, incluirEncerrados: true });
    expect(dia.agendamentos.map((x) => x.clienteNome)).toEqual(["Joana d'Ávila 🌸"]);

    // A auditoria guarda o hexadecimal do cifrado, nunca o texto.
    const aud = await comoDonoAtor(ag.dono, m.empresa, ag.ator, async (c) => {
      const r = await c.query<{ t: string }>(
        "SELECT (antes::text || depois::text) AS t FROM public.auditoria WHERE tabela = 'agendamentos'",
      );
      return r.rows.map((x) => x.t).join("\n");
    });
    expect(aud).not.toMatch(/Joana|Alergia|Floripa|Ávila/);
    expect(aud).toContain("\\\\x01");
  });

  it("observação e motivo ausentes continuam NULL (nada é cifrado à toa)", async () => {
    const m = await mundo("Salão da Ju");
    const id = await marcarOk(m, "10:00");
    expect(await cancelar(m.empresa, ag.ator, id, null, opcoes)).toBe("ok");
    const bytes = await bytesDe(m.empresa, id);
    expect(bytes.observacao).toBeNull();
    expect(bytes.motivo_cancelamento).toBeNull();
    expect(await lerAgendamento(m.empresa, id)).toMatchObject({
      observacao: null,
      motivoCancelamento: null,
    });
  });
});

describe("K4: dado copiado de outra empresa, de outro campo ou adulterado fica ilegível", () => {
  it("nome de B copiado para uma linha de A: as leituras falham com dado_ilegivel (sem texto na causa)", async () => {
    const a1 = await mundo("Empresa A");
    const b1 = await mundo("Empresa B");
    const idB = await marcarOk(b1, "10:00", { clienteNome: "SEGREDO-NOME-DE-B-77c1" });
    const copiado = (await bytesDe(b1.empresa, idB)).cliente_nome;
    const idA = await inserirBytes(a1, "11:00", copiado);

    const erro = await esperarDadoIlegivel(lerAgendamento(a1.empresa, idA));
    expect(String(erro.message) + String((erro.cause as Error | undefined)?.message)).not.toContain(
      "SEGREDO",
    );
    await esperarDadoIlegivel(detalheAgendamento(a1.empresa, idA));
    await esperarDadoIlegivel(agendaDoDia(a1.empresa, { dia: D }));
    // O de B continua legível, em B.
    expect((await lerAgendamento(b1.empresa, idB))?.clienteNome).toBe("SEGREDO-NOME-DE-B-77c1");
  });

  it("nome gravado no lugar da observação (campo diferente) e bits adulterados também falham", async () => {
    const m = await mundo("Empresa A");
    const id = await marcarOk(m, "10:00", { clienteNome: "Maria", observacao: "Obs" });
    const original = await bytesDe(m.empresa, id);
    const trocado = await inserirBytes(m, "11:00", original.cliente_nome, original.cliente_nome);
    await esperarDadoIlegivel(lerAgendamento(m.empresa, trocado));

    const adulterado = Buffer.from(original.cliente_nome);
    adulterado[adulterado.length - 1] = (adulterado[adulterado.length - 1] ?? 0) ^ 0x01;
    const idAdulterado = await inserirBytes(m, "13:00", adulterado);
    await esperarDadoIlegivel(lerAgendamento(m.empresa, idAdulterado));

    const lixo = await inserirBytes(m, "14:00", bytesAleatoriosValidos());
    await esperarDadoIlegivel(lerAgendamento(m.empresa, lixo));
    // O original, intacto, segue legível.
    expect(await lerAgendamento(m.empresa, id)).toMatchObject({
      clienteNome: "Maria",
      observacao: "Obs",
    });
  });

  it("motivo copiado de outra empresa fica ilegível", async () => {
    const a1 = await mundo("Empresa A");
    const b1 = await mundo("Empresa B");
    const idB = await marcarOk(b1, "10:00");
    await cancelar(b1.empresa, ag.ator, idB, "SEGREDO-MOTIVO-DE-B-31a9", opcoes);
    const motivoB = (await bytesDe(b1.empresa, idB)).motivo_cancelamento;
    expect(motivoB).not.toBeNull();

    const idA = await marcarOk(a1, "10:00");
    // O dono não pode mudar o motivo de quem já cancelou, então a linha de A nasce confirmada e
    // vai a cancelado pelo UPDATE permitido, já com os bytes de B.
    await comoDonoAtor(ag.dono, a1.empresa, ag.ator, (c) =>
      c.query(
        "UPDATE public.agendamentos SET status = 'cancelado', motivo_cancelamento = $2 WHERE id = $1",
        [idA, motivoB],
      ),
    );
    await esperarDadoIlegivel(lerAgendamento(a1.empresa, idA));
    await esperarDadoIlegivel(detalheAgendamento(a1.empresa, idA));
  });
});

describe("K10: o primeiro uso cria a chave mesmo se a marcação for recusada", () => {
  it("primeiro marcar termina 'ocupado'; a chave existe e é a mesma do próximo marcar", async () => {
    const m = await mundo("Empresa Nova", true);
    expect(await linhasDoCofre(ag.dono, m.empresa)).toHaveLength(0);
    // Um agendamento anterior no mesmo horário (bytes de formato válido, sem chave do cofre).
    await inserirBytes(m, "10:00", bytesAleatoriosValidos());

    const primeiro = await marcar(
      m.empresa,
      ag.ator,
      {
        profissionalId: m.profissional,
        servicoId: m.servico,
        inicio: sp(D, "10:00"),
        clienteNome: "Maria",
      },
      opcoes,
    );
    expect(primeiro).toEqual({ ok: false, motivo: "ocupado" });
    const depoisDoPrimeiro = await linhasDoCofre(ag.dono, m.empresa);
    expect(depoisDoPrimeiro).toHaveLength(1);
    expect(depoisDoPrimeiro[0]?.versao).toBe(1);

    const id = await marcarOk(m, "15:00", { clienteNome: "Maria", observacao: "ok" });
    const depoisDoSegundo = await linhasDoCofre(ag.dono, m.empresa);
    expect(depoisDoSegundo).toHaveLength(1);
    expect(
      depoisDoSegundo[0]?.chave_cifrada.equals(
        depoisDoPrimeiro[0]?.chave_cifrada ?? Buffer.alloc(0),
      ),
    ).toBe(true);

    // Um cofre independente (outro cache, mesma chave mestra) decifra o que o marcar gravou: a
    // chave que cifrou é a que ficou no banco.
    const outro = criarCofre({ executor: ag.pool, provedor: provedorDoAmbiente(process.env) });
    const cifrador = await outro.daEmpresa(m.empresa);
    const bytes = await bytesDe(m.empresa, id);
    expect(cifrador.decifrar("agendamentos.cliente_nome", bytes.cliente_nome)).toBe("Maria");
    expect(cifrador.decifrar("agendamentos.observacao", bytes.observacao ?? Buffer.alloc(0))).toBe(
      "ok",
    );
    expect((await linhasDoCofre(ag.dono, m.empresa)).length).toBe(1);
  });
});

describe("K18: remarcar copia os bytes cifrados sem decifrar", () => {
  it("nome e observação do agendamento novo têm bytes idênticos aos do antigo", async () => {
    const m = await mundo("Salão da Ju");
    const id = await marcarOk(m, "10:00", { clienteNome: "Maria Souza", observacao: "Alergia" });
    const r = await remarcar(
      m.empresa,
      ag.ator,
      { agendamentoId: id, novoInicio: sp(D, "16:00") },
      opcoes,
    );
    if (!r.ok) {
      throw new Error(`remarcar falhou: ${r.motivo}`);
    }
    const antigo = await bytesDe(m.empresa, id);
    const novo = await bytesDe(m.empresa, r.id);
    expect(novo.cliente_nome.equals(antigo.cliente_nome)).toBe(true);
    expect(novo.observacao?.equals(antigo.observacao ?? Buffer.alloc(0))).toBe(true);
    expect(novo.motivo_cancelamento).toBeNull();
    expect(await lerAgendamento(m.empresa, r.id)).toMatchObject({
      clienteNome: "Maria Souza",
      observacao: "Alergia",
      remarcadoDeId: id,
    });
  });
});

describe("K20: a migração só roda com agendamentos e auditoria vazios", () => {
  const arquivo = readFileSync(
    new URL("../db/migracoes/20261221000002_agendamentos_cifrados.sql", import.meta.url),
    "utf8",
  );
  const bloco = /DO \$\$[\s\S]*?\$\$;/.exec(arquivo)?.[0] ?? "";
  const semForce = [
    "ALTER TABLE public.agendamentos NO FORCE ROW LEVEL SECURITY",
    "ALTER TABLE public.auditoria NO FORCE ROW LEVEL SECURITY",
  ];

  it("o bloco DO foi encontrado no arquivo e a migração está aplicada (FORCE RLS de volta)", async () => {
    expect(bloco).toContain("agendamentos_com_dados");
    const { rows } = await ag.dono.query<{ relname: string; force: boolean; enable: boolean }>(
      `SELECT relname, relforcerowsecurity AS force, relrowsecurity AS enable FROM pg_class
        WHERE oid IN ('public.agendamentos'::regclass, 'public.auditoria'::regclass)
        ORDER BY relname`,
    );
    expect(rows).toEqual([
      { relname: "agendamentos", force: true, enable: true },
      { relname: "auditoria", force: true, enable: true },
    ]);
  });

  /** Roda o bloco como dono, sem contexto de empresa, e desfaz. Devolve a mensagem de erro ou null. */
  async function rodarBloco(comNoForce: boolean): Promise<string | null> {
    await ag.dono.query("BEGIN");
    try {
      if (comNoForce) {
        for (const comando of semForce) {
          await ag.dono.query(comando);
        }
      }
      await ag.dono.query(bloco);
      return null;
    } catch (erro) {
      return (erro as Error).message;
    } finally {
      await ag.dono.query("ROLLBACK");
    }
  }

  it("tabelas vazias: passa", async () => {
    await mundo("Vazia");
    expect(await rodarBloco(true)).toBeNull();
  });

  it("com um agendamento (de qualquer empresa): recusa com agendamentos_com_dados", async () => {
    const m = await mundo("Com dados");
    await marcarOk(m, "10:00");
    expect(await rodarBloco(true)).toMatch(/^agendamentos_com_dados:/);
  });

  it("controle: sem o NO FORCE o dono, sem contexto, enxerga 0 linhas e a conferência passaria em falso", async () => {
    const m = await mundo("Com dados");
    await marcarOk(m, "10:00");
    expect(await rodarBloco(false)).toBeNull();
  });

  it("só linha de auditoria de agendamentos (sem agendamento): também recusa", async () => {
    const m = await mundo("Só auditoria");
    await comoDonoAtor(ag.dono, m.empresa, ag.ator, (c) =>
      c.query(
        `INSERT INTO public.auditoria (empresa_id, ator_id, tabela, registro_id, acao, depois)
         VALUES ($1, $2, 'agendamentos', uuidv7(), 'inserir', '{}'::jsonb)`,
        [m.empresa, ag.ator],
      ),
    );
    expect(await rodarBloco(true)).toMatch(/^agendamentos_com_dados:/);
  });

  it("auditoria de outra tabela não conta", async () => {
    const m = await mundo("Auditoria de outra tabela");
    const n = await comoDonoAtor(ag.dono, m.empresa, ag.ator, async (c) => {
      const r = await c.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM public.auditoria WHERE tabela <> 'agendamentos'",
      );
      return r.rows[0]?.n ?? 0;
    });
    expect(n).toBeGreaterThan(0);
    expect(await rodarBloco(true)).toBeNull();
  });
});

describe("K17: as telas mostram o texto decifrado, nunca bytes nem hexadecimal", () => {
  async function entrar(email: string): Promise<ServidorDeTeste> {
    const s = novoNavegador(a.s);
    await entrarComSucesso(s, email);
    return s;
  }

  it("detalhe, agenda do dia, cancelar e remarcar", async () => {
    const empresa = await semearEmpresa(ag, { nome: "Salão da Ju" });
    const servico = await semearServico(ag, empresa, { nome: "Corte", duracaoMin: 30 });
    const profissional = await semearProfissional(ag, empresa, { nome: "Ju", servicos: [servico] });
    await contaComSenha(a.dono, {
      email: "dono@a.test",
      empresaId: empresa,
      papel: "dono",
      nome: "Dona Ju",
    });
    const s = await entrar("dono@a.test");
    const dia = diaDeHoje(3);
    const nome = "Joana d'Ávila 🌸";
    const obs = "Alergia a amônia <b>forte</b>";
    const motivo = "Viajou para Floripa";

    const novo = await postarLogado(s, "/painel/agenda/novo", {
      profissional,
      servico,
      data: dia,
      inicio: sp(dia, "10:00").toISOString(),
      cliente: nome,
      observacao: obs,
    });
    expect(novo.statusCode).toBe(303);
    const id =
      /\/painel\/agenda\/([0-9a-f-]{36})\?ok=marcado/.exec(String(novo.headers.location))?.[1] ??
      "";
    expect(id).not.toBe("");

    const bytes = await bytesDe(empresa, id);
    const hexNome = bytes.cliente_nome.toString("hex");
    const semBytes = (corpo: string, onde: string) => {
      expect(corpo, onde).not.toMatch(/\\x01|\\\\x01|\\u0001|<Buffer|\[object|\bundefined\b/);
      expect(corpo, onde).not.toContain(hexNome);
      expect(corpo, onde).not.toContain(hexNome.slice(0, 40));
      expect(corpo, onde).not.toContain(bytes.cliente_nome.toString("base64"));
    };

    const detalhe = await obter(s, `/painel/agenda/${id}`);
    expect(detalhe.statusCode).toBe(200);
    expect(detalhe.body).toMatch(/Joana d(&#39;|&#x27;|')Ávila 🌸/);
    expect(detalhe.body).toContain("Alergia a amônia &lt;b&gt;forte&lt;/b&gt;");
    semBytes(detalhe.body, "detalhe");

    const naAgenda = await obter(s, `/painel/agenda?data=${dia}`);
    expect(naAgenda.statusCode).toBe(200);
    expect(naAgenda.body).toMatch(/Joana d(&#39;|&#x27;|')Ávila 🌸/);
    semBytes(naAgenda.body, "dia");

    const confirmar = await obter(s, `/painel/agenda/${id}/cancelar`);
    expect(confirmar.statusCode).toBe(200);
    expect(confirmar.body).toMatch(/Joana d(&#39;|&#x27;|')Ávila 🌸/);
    semBytes(confirmar.body, "cancelar");

    const remarcarTela = await obter(s, `/painel/agenda/${id}/remarcar`);
    expect(remarcarTela.statusCode).toBe(200);
    expect(remarcarTela.body).toMatch(/Joana d(&#39;|&#x27;|')Ávila 🌸/);
    semBytes(remarcarTela.body, "remarcar");

    const cancelado = await postarLogado(s, `/painel/agenda/${id}/cancelar`, {
      motivo,
      visto: "confirmado",
    });
    expect(cancelado.statusCode).toBe(303);
    const depois = await obter(s, `/painel/agenda/${id}`);
    expect(depois.body).toContain(motivo);
    expect(depois.body).toMatch(/Joana d(&#39;|&#x27;|')Ávila 🌸/);
    semBytes(depois.body, "detalhe depois de cancelar");
    const motivoHex = (await bytesDe(empresa, id)).motivo_cancelamento?.toString("hex") ?? "";
    expect(motivoHex).not.toBe("");
    expect(depois.body).not.toContain(motivoHex);
  });
});
