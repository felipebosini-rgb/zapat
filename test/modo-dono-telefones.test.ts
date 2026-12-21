import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { obterCofre } from "../src/db/chaves.ts";
import { criarModoDonoTelefones } from "../src/db/modo-dono-telefones.ts";
import { type Ambiente, abrirAmbiente, fecharAmbiente, limparTudo } from "./ajudantes/agenda.ts";
import {
  autorizarTelefone,
  desligarTelefone,
  lerComoConta,
  type MundoDono,
  mundoDono,
  semearConta,
  telefonePessoal,
} from "./ajudantes/modo-dono.ts";

/** Fatia 2.1b, R16: DA15. Quem escreve é o dono ou um cliente? Decidido pelo número, antes do modelo. */

let a: Ambiente;
let w: MundoDono;
let b: MundoDono;

beforeAll(async () => {
  a = await abrirAmbiente();
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
  w = await mundoDono(a, { nome: "Salão A" });
  b = await mundoDono(a, { nome: "Salão B" });
});

describe("DA15. perfilDoRemetente (R16)", () => {
  it("o telefone autorizado é o dono, com a conta do banco, em qualquer formato do mesmo número", async () => {
    await autorizarTelefone(a, w.empresa, w.conta, telefonePessoal(1));
    const e164 = telefonePessoal(1);
    const nacional = e164.replace("+55", "");
    for (const escrito of [
      e164,
      nacional,
      `(${nacional.slice(0, 2)}) ${nacional.slice(2, 7)}-${nacional.slice(7)}`,
    ]) {
      expect(await w.m.telefones.perfilDoRemetente(w.empresa, escrito), escrito).toEqual({
        perfil: "dono",
        contaId: w.conta,
      });
    }
  });

  it("os dois telefones autorizados valem; o resultado nunca leva o telefone", async () => {
    await autorizarTelefone(a, w.empresa, w.conta, telefonePessoal(1), 1);
    await autorizarTelefone(a, w.empresa, w.conta, telefonePessoal(2), 2);
    for (const n of [1, 2]) {
      const r = await w.m.telefones.perfilDoRemetente(w.empresa, telefonePessoal(n));
      expect(Object.keys(r).sort()).toEqual(["contaId", "perfil"]);
      expect(JSON.stringify(r)).not.toContain(telefonePessoal(n).slice(3));
    }
  });

  it("número desconhecido é cliente", async () => {
    await autorizarTelefone(a, w.empresa, w.conta, telefonePessoal(1));
    expect(await w.m.telefones.perfilDoRemetente(w.empresa, telefonePessoal(9))).toEqual({
      perfil: "cliente",
    });
  });

  it("o texto não muda nada: a pergunta é só do número (quem diz ser o dono continua cliente)", async () => {
    // A função nem recebe texto: o contrato é por tipo. O número desconhecido é cliente, sempre.
    expect(w.m.telefones.perfilDoRemetente.length).toBe(2);
    expect(await w.m.telefones.perfilDoRemetente(w.empresa, "sou o dono")).toEqual({
      perfil: "cliente",
    });
  });

  it("funcionário não cadastra; se a conta mudar de papel depois, a leitura reconfere e vira cliente", async () => {
    const funcionario = await semearConta(a, w.empresa, { papel: "funcionario" });
    await expect(
      autorizarTelefone(a, w.empresa, funcionario, telefonePessoal(3)),
    ).rejects.toMatchObject({
      code: "42501",
    });
    expect(await w.m.telefones.perfilDoRemetente(w.empresa, telefonePessoal(3))).toEqual({
      perfil: "cliente",
    });
    const outra = await semearConta(a, w.empresa);
    await autorizarTelefone(a, w.empresa, outra, telefonePessoal(4));
    expect(await w.m.telefones.perfilDoRemetente(w.empresa, telefonePessoal(4))).toMatchObject({
      perfil: "dono",
    });
    await a.dono.query("UPDATE plataforma.contas SET papel = 'funcionario' WHERE id = $1", [outra]);
    expect(await w.m.telefones.perfilDoRemetente(w.empresa, telefonePessoal(4))).toEqual({
      perfil: "cliente",
    });
  });

  it("conta inativa vira cliente", async () => {
    const outra = await semearConta(a, w.empresa);
    await autorizarTelefone(a, w.empresa, outra, telefonePessoal(4));
    await a.dono.query("UPDATE plataforma.contas SET ativo = false WHERE id = $1", [outra]);
    expect(await w.m.telefones.perfilDoRemetente(w.empresa, telefonePessoal(4))).toEqual({
      perfil: "cliente",
    });
  });

  it("telefone desligado vira cliente", async () => {
    const id = await autorizarTelefone(a, w.empresa, w.conta, telefonePessoal(1));
    await desligarTelefone(a, w.empresa, w.conta, id);
    expect(await w.m.telefones.perfilDoRemetente(w.empresa, telefonePessoal(1))).toEqual({
      perfil: "cliente",
    });
  });

  it("o dono de outra empresa é cliente na empresa A e dono na B", async () => {
    await autorizarTelefone(a, b.empresa, b.conta, telefonePessoal(5));
    expect(await w.m.telefones.perfilDoRemetente(w.empresa, telefonePessoal(5))).toEqual({
      perfil: "cliente",
    });
    expect(await b.m.telefones.perfilDoRemetente(b.empresa, telefonePessoal(5))).toEqual({
      perfil: "dono",
      contaId: b.conta,
    });
  });

  it("telefone de teste do simulador é cliente, mesmo que alguém o cadastre", async () => {
    const teste = "+9990012345678";
    await autorizarTelefone(a, w.empresa, w.conta, teste);
    expect(await w.m.telefones.perfilDoRemetente(w.empresa, teste)).toEqual({ perfil: "cliente" });
  });

  it("telefone inválido, vazio ou que não é texto é cliente", async () => {
    for (const ruim of ["", "   ", "abc", "123", "+", "0".repeat(40)]) {
      expect(await w.m.telefones.perfilDoRemetente(w.empresa, ruim), ruim).toEqual({
        perfil: "cliente",
      });
    }
    expect(await w.m.telefones.perfilDoRemetente(w.empresa, undefined as never)).toEqual({
      perfil: "cliente",
    });
    expect(await w.m.telefones.perfilDoRemetente(w.empresa, null as never)).toEqual({
      perfil: "cliente",
    });
  });

  it("empresa inexistente é cliente", async () => {
    expect(
      await w.m.telefones.perfilDoRemetente(
        "0198f2a0-0000-7000-8000-000000000000" as never,
        telefonePessoal(1),
      ),
    ).toEqual({ perfil: "cliente" });
  });

  it("falha de leitura cai em cliente e só o TIPO do erro vai para o aviso (nunca mensagem nem telefone)", async () => {
    await autorizarTelefone(a, w.empresa, w.conta, telefonePessoal(1));
    const avisos: string[] = [];
    const quebrado = criarModoDonoTelefones({
      comEmpresa: () => Promise.reject(new Error(`falhou com ${telefonePessoal(1)} e segredo`)),
      cofre: obterCofre(),
      aoFalhar: (tipo) => avisos.push(tipo),
    });
    expect(await quebrado.perfilDoRemetente(w.empresa, telefonePessoal(1))).toEqual({
      perfil: "cliente",
    });
    expect(avisos).toEqual(["Error"]);
    const semAviso = criarModoDonoTelefones({
      comEmpresa: () => Promise.reject(new Error("x")),
      cofre: obterCofre(),
    });
    expect(await semAviso.perfilDoRemetente(w.empresa, telefonePessoal(1))).toEqual({
      perfil: "cliente",
    });
  });

  it("falha do cofre também cai em cliente", async () => {
    const cofreQuebrado = {
      daEmpresa: () => Promise.reject(new Error("cofre fora")),
    } as unknown as ReturnType<typeof obterCofre>;
    const m = criarModoDonoTelefones({ comEmpresa: a.comEmpresa, cofre: cofreQuebrado });
    expect(await m.perfilDoRemetente(w.empresa, telefonePessoal(1))).toEqual({ perfil: "cliente" });
  });

  it("só lê: nenhuma linha é gravada na auditoria nem nas tabelas do Modo Dono", async () => {
    await autorizarTelefone(a, w.empresa, w.conta, telefonePessoal(1));
    const antes = await lerComoConta<{ n: number }>(
      a,
      w.empresa,
      w.conta,
      "SELECT count(*)::int AS n FROM public.auditoria",
    );
    for (const n of [1, 2, 3]) {
      await w.m.telefones.perfilDoRemetente(w.empresa, telefonePessoal(n));
    }
    const depois = await lerComoConta<{ n: number }>(
      a,
      w.empresa,
      w.conta,
      "SELECT count(*)::int AS n FROM public.auditoria",
    );
    expect(depois[0]?.n).toBe(antes[0]?.n);
    const conversas = await lerComoConta<{ n: number }>(
      a,
      w.empresa,
      w.conta,
      "SELECT count(*)::int AS n FROM public.conversas_dono",
    );
    expect(conversas[0]?.n).toBe(0);
  });
});
