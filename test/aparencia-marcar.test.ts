import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { salvarTema } from "../src/db/aparencia.ts";
import { type CorHex, lerCor } from "../src/dominio/aparencia.ts";
import {
  type Ambiente,
  abrirAmbiente,
  fecharAmbiente,
  limparTudo,
  semearEmpresa,
  semearProfissional,
  semearServico,
} from "./ajudantes/agenda.ts";
import { plataformaDe, semearLink } from "./ajudantes/link.ts";
import { type MundoLink, permitirMarcar } from "./ajudantes/link-marcacao.ts";
import { dia, quando, urlMarcar } from "./ajudantes/link-web.ts";
import { criarServidorDeTeste, obter, type ServidorDeTeste } from "./ajudantes/web.ts";

// A1 (PR A): as páginas de MARCAR do link (revisão do horário) saem com o tema da empresa do código.
// Essas páginas passam por `comNegocio` em link-marcacao.ts; o teste pega um tema fixo ali.
let a: Ambiente;
let s: ServidorDeTeste;

beforeAll(async () => {
  a = await abrirAmbiente(6);
  s = await criarServidorDeTeste({ plataforma: plataformaDe(a) });
});
afterAll(async () => {
  await s.fechar();
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
  s.logs.linhas.length = 0;
});

async function mundo(
  nome: string,
  cor: string | null,
  estilo: "firme" | "delicado",
): Promise<MundoLink & { ator: ContaId }> {
  const empresa = await semearEmpresa(a, { nome });
  const servico = await semearServico(a, empresa);
  const profissional = await semearProfissional(a, empresa, { servicos: [servico] });
  const codigo = await semearLink(a.dono, empresa);
  await permitirMarcar(a, empresa);
  await salvarTema(empresa, a.ator, {
    estilo,
    cor: cor === null ? null : (lerCor(cor) as CorHex),
  });
  return { empresa, servico, profissional, codigo, ator: a.ator };
}

const D = dia(3);
const DEZ = () => quando(D, "10:00");

describe("A1.17 revisão de marcar com o tema da empresa do código", () => {
  it("a página de marcar de A sai com o amarelo; a de B (Firme sem cor) não recebe nada de A", async () => {
    const ma = await mundo("Salão da Ju", "#ffd400", "delicado");
    const mb = await mundo("Oficina do Beto", null, "firme");

    const pa = await obter(s, urlMarcar(ma, D, DEZ()));
    expect(pa.statusCode).toBe(200);
    expect(pa.body).toContain('href="/tema/v1/ffd400.css"');
    expect(pa.body).toContain('data-estilo="delicado"');

    const pb = await obter(s, urlMarcar(mb, D, DEZ()));
    expect(pb.statusCode).toBe(200);
    expect(pb.body).toContain('data-estilo="firme"');
    expect(pb.body).not.toContain("ffd400");
    expect(pb.body).not.toContain("/tema/v1/");
  });
});
