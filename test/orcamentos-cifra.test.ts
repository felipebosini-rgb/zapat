import { randomUUID } from "node:crypto";
import { readdir, readFile, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ErroArmazenamento, novoNomeDeArquivo } from "../src/armazenamento/fotos.ts";
import { ErroOrcamentosPainel } from "../src/db/orcamentos-painel.ts";
import { ATOR_SECRETARIA } from "../src/dominio/atores.ts";
import { ErroCifra, exigirBytes, SOBRECARGA_CIFRA } from "../src/seguranca/cifra.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  fecharAmbiente,
  limparTudo,
  prepararCifra,
  semearEmpresa,
} from "./ajudantes/agenda.ts";
import {
  abrirConversaOrc,
  apagarPasta,
  type CenaOrc,
  cenaOrcamentos,
  mensagensDe,
  type Orcamentos,
  orcamentoDoBanco,
  orcamentosDe,
  pngDe,
} from "./ajudantes/orcamentos.ts";
import { ctxDe, type Secretaria, secretariaDe, vezDe } from "./ajudantes/secretaria.ts";

let a: Ambiente;
let s: Secretaria;
let o: Orcamentos;

beforeAll(async () => {
  a = await abrirAmbiente(6);
  s = secretariaDe(a);
  o = await orcamentosDe(a);
});
afterAll(async () => {
  await apagarPasta(o);
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const M = {
  descricao: "SEGREDO-OA22-DESCRICAO-7d41e",
  resposta1: "SEGREDO-OA22-RESPOSTA-UM-b09c2",
  resposta2: "SEGREDO-OA22-RESPOSTA-DOIS-5f8a3",
  motivo: "SEGREDO-OA22-MOTIVO-c71d9",
  mensagem: "SEGREDO-OA22-MENSAGEM-e2a60",
  foto: "SEGREDO-OA22-EXIF-DA-FOTO-93bd1",
} as const;

/** Formas em que um marcador poderia ter vazado: claro, hexadecimal e base64 nos 3 alinhamentos. */
function padroesDe(texto: string): string[] {
  const bytes = Buffer.from(texto, "utf8");
  const saida = [texto, bytes.toString("hex"), bytes.toString("hex").toUpperCase()];
  for (let deslocamento = 0; deslocamento < 3; deslocamento += 1) {
    const b64 = Buffer.concat([Buffer.alloc(deslocamento), bytes])
      .toString("base64")
      .replaceAll("=", "");
    const miolo = b64.slice(Math.ceil((deslocamento * 8) / 6), b64.length - 2);
    if (miolo.length >= 8) {
      saida.push(miolo, miolo.replaceAll("+", "-").replaceAll("/", "_"));
    }
  }
  return saida;
}

const achou = (texto: string, marcadores: readonly string[]): string[] =>
  marcadores.flatMap((m) => padroesDe(m)).filter((p) => texto.includes(p));

/** PNG com um marcador "EXIF" dentro, para provar que o conteúdo da foto também sai cifrado. */
function pngComMarcador(): Uint8Array {
  const base = pngDe(3000, 0x5a);
  base.set(Buffer.from(M.foto, "utf8"), 100);
  return base;
}

async function montarPedidoComFoto(
  c: CenaOrc,
): Promise<{ orcamentoId: string; fotoBytes: Uint8Array }> {
  const fotoBytes = pngComMarcador();
  const f = await o.sec.gravarMensagemComFoto(c.empresa, c.conv.id, M.mensagem, {
    bytes: fotoBytes,
  });
  if (!f.ok) {
    throw new Error(`foto recusada: ${f.motivo}`);
  }
  const r = await o.sec.pedirOrcamento(ctxDe(c.conv), await vezDe(s, c.conv), {
    servicoId: c.mechas,
    descricao: M.descricao,
    respostas: [M.resposta1, M.resposta2],
  });
  if (!r.ok) {
    throw new Error(`pedido recusado: ${r.motivo}`);
  }
  return { orcamentoId: r.orcamentoId, fotoBytes };
}

async function arquivosDe(empresa: string): Promise<string[]> {
  try {
    return await readdir(join(o.pasta, empresa));
  } catch {
    return [];
  }
}

describe("OA22. cifra dos campos de orçamento", () => {
  it("descrição, respostas e motivo são gravados cifrados no formato da casa (0x01 + 33 bytes de sobrecarga)", async () => {
    const c = await cenaOrcamentos(a, s);
    const { orcamentoId } = await montarPedidoComFoto(c);
    await o.painel.naoOrcar(c.empresa, orcamentoId, c.conta, M.motivo);
    const l = await orcamentoDoBanco(a, c.empresa, orcamentoId);
    const cifrador = await prepararCifra(c.empresa);
    for (const [campo, valor, claro] of [
      ["orcamentos.descricao", l.descricao, M.descricao],
      ["orcamentos.motivo_cancelamento", l.motivo_cancelamento, M.motivo],
    ] as const) {
      expect(valor?.[0], campo).toBe(0x01);
      expect(valor?.length, campo).toBe(SOBRECARGA_CIFRA + Buffer.byteLength(claro, "utf8"));
      expect(valor?.includes(Buffer.from(claro)), campo).toBe(false);
      expect(cifrador.decifrar(campo, valor as Buffer)).toBe(claro);
    }
    expect(l.respostas?.[0]).toBe(0x01);
    const lista = JSON.parse(cifrador.decifrar("orcamentos.respostas", l.respostas as Buffer));
    expect(lista.map((x: { resposta: string }) => x.resposta)).toEqual([M.resposta1, M.resposta2]);
  });

  it("varredura total: nenhum marcador em claro, hexadecimal ou base64 em nenhuma tabela nem no disco; e eles existem decifrados", async () => {
    const c = await cenaOrcamentos(a, s);
    const { orcamentoId, fotoBytes } = await montarPedidoComFoto(c);
    await o.painel.aprovarOrcamento(c.empresa, orcamentoId, c.conta, {
      valorCentavos: 35_000,
      validadeDias: 7,
    });
    const outro = await o.sec.pedirOrcamento(ctxDe(c.conv), await vezDe(s, c.conv), {
      descricao: "Outro pedido sem segredo",
      respostas: [],
    });
    if (!outro.ok) {
      throw new Error("pedido recusado");
    }
    await o.painel.naoOrcar(c.empresa, outro.orcamentoId, c.conta, M.motivo);
    const marcadores = Object.values(M);

    const violacoes: string[] = [];
    const lidas = new Map<string, number>();
    await a.dono.query("BEGIN");
    try {
      const { rows: tabelas } = await a.dono.query<{ esquema: string; tabela: string }>(
        `SELECT n.nspname AS esquema, c.relname AS tabela
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
            AND n.nspname NOT LIKE 'pg_%' ORDER BY 1, 2`,
      );
      for (const t of tabelas) {
        await a.dono.query(
          `ALTER TABLE ${`"${t.esquema}"."${t.tabela}"`} NO FORCE ROW LEVEL SECURITY`,
        );
      }
      for (const t of tabelas) {
        const { rows } = await a.dono.query<{ j: string }>(
          `SELECT to_jsonb(t)::text AS j FROM "${t.esquema}"."${t.tabela}" t`,
        );
        lidas.set(`${t.esquema}.${t.tabela}`, rows.length);
        for (const linha of rows) {
          for (const p of achou(linha.j, marcadores)) {
            violacoes.push(`${t.esquema}.${t.tabela}: ${p.slice(0, 20)}`);
          }
        }
      }
    } finally {
      await a.dono.query("ROLLBACK");
    }
    // A varredura leu de verdade as tabelas que importam.
    expect(lidas.get("public.orcamentos")).toBe(2);
    expect(lidas.get("public.fotos_orcamento")).toBe(1);
    expect(lidas.get("public.mensagens")).toBeGreaterThanOrEqual(3);
    expect(lidas.get("public.auditoria") ?? 0).toBeGreaterThan(5);
    expect(lidas.get("public.avisos_dono")).toBe(2);
    expect(violacoes).toEqual([]);

    // O arquivo da foto no disco: cifrado, sem o marcador nem o enchimento do PNG.
    const arquivos = await arquivosDe(c.empresa);
    expect(arquivos).toHaveLength(1);
    const conteudo = await readFile(join(o.pasta, c.empresa, arquivos[0] ?? ""));
    expect(conteudo[0]).toBe(0x01);
    expect(conteudo.length).toBe(SOBRECARGA_CIFRA + fotoBytes.length);
    expect(conteudo.includes(Buffer.from(M.foto))).toBe(false);
    expect(conteudo.includes(Buffer.alloc(64, 0x5a))).toBe(false);
    expect(conteudo.includes(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(false);
    expect(achou(conteudo.toString("latin1"), [M.foto])).toEqual([]);
    expect(achou(conteudo.toString("base64"), [M.foto])).toEqual([]);

    // E os marcadores existem de verdade, decifrados pela camada TS.
    const det = await o.painel.lerOrcamento(c.empresa, orcamentoId);
    expect(det?.descricao).toBe(M.descricao);
    expect(det?.respostas.map((r) => r.resposta)).toEqual([M.resposta1, M.resposta2]);
    expect((await o.painel.lerOrcamento(c.empresa, outro.orcamentoId))?.motivoCancelamento).toBe(
      M.motivo,
    );
    expect((await mensagensDe(a, c.empresa, c.conv.id))[0]?.texto).toBe(M.mensagem);
    const foto = det?.fotos[0];
    const lida = await o.painel.lerFoto(c.empresa, orcamentoId, foto?.id ?? "");
    expect(lida?.tipoMime).toBe("image/png");
    expect(Buffer.compare(lida?.bytes ?? Buffer.alloc(0), Buffer.from(fotoBytes))).toBe(0);
  });

  it("o arquivo da foto tem permissão restrita (0600) e a pasta da empresa também (0700)", async () => {
    const c = await cenaOrcamentos(a, s);
    await montarPedidoComFoto(c);
    const [arquivo] = await arquivosDe(c.empresa);
    const modoArquivo = (await stat(join(o.pasta, c.empresa, arquivo ?? ""))).mode & 0o777;
    const modoPasta = (await stat(join(o.pasta, c.empresa))).mode & 0o777;
    expect(modoArquivo).toBe(0o600);
    expect(modoPasta).toBe(0o700);
  });

  it("chave de outra empresa não decifra: descrição, texto e foto falham na autenticação", async () => {
    const c = await cenaOrcamentos(a, s);
    const { orcamentoId } = await montarPedidoComFoto(c);
    const outra = await semearEmpresa(a, { nome: "Outra" });
    const cifradorB = await prepararCifra(outra);
    const l = await orcamentoDoBanco(a, c.empresa, orcamentoId);
    expect(() => cifradorB.decifrar("orcamentos.descricao", l.descricao as Buffer)).toThrow(
      ErroCifra,
    );
    const [arquivo] = await arquivosDe(c.empresa);
    const cifrada = await readFile(join(o.pasta, c.empresa, arquivo ?? ""));
    expect(() => exigirBytes(cifradorB).decifrarBytes("fotos_orcamento.arquivo", cifrada)).toThrow(
      ErroCifra,
    );
    try {
      exigirBytes(cifradorB).decifrarBytes("fotos_orcamento.arquivo", cifrada);
    } catch (erro) {
      expect(erro).toMatchObject({ codigo: "autenticacao_falhou" });
    }
  });

  it("arquivo da foto de uma empresa posto na pasta de outra: a leitura falha como dado_ilegivel, sem devolver bytes", async () => {
    const c = await cenaOrcamentos(a, s);
    await montarPedidoComFoto(c);
    const outra = await semearEmpresa(a, { nome: "Outra" });
    const convB = await abrirConversaOrc(s, outra);
    const r = await o.sec.gravarMensagemComFoto(outra, convB.id, "foto de B", {
      bytes: pngDe(100, 0x11),
    });
    if (!r.ok) {
      throw new Error("foto recusada");
    }
    const orcB = await o.sec.pedirOrcamento(ctxDe(convB), await vezDe(s, convB), {
      descricao: "x",
      respostas: [],
    });
    if (!orcB.ok) {
      throw new Error("pedido recusado");
    }
    // A foto de B existe e é lida; agora troco o arquivo dela pelo cifrado da empresa A.
    const linhaB = await comoDonoAtor(a.dono, outra, ATOR_SECRETARIA, (cx) =>
      cx.query<{ id: string; arquivo: string }>("SELECT id, arquivo FROM public.fotos_orcamento"),
    );
    const fotoB = linhaB.rows[0];
    expect((await o.painel.lerFoto(outra, orcB.orcamentoId, fotoB?.id ?? ""))?.bytes.length).toBe(
      100,
    );
    const [arquivoA] = await arquivosDe(c.empresa);
    const cifradaA = await readFile(join(o.pasta, c.empresa, arquivoA ?? ""));
    await unlink(join(o.pasta, outra, fotoB?.arquivo ?? ""));
    await o.armazenamento.gravar(outra, fotoB?.arquivo ?? "", cifradaA);
    const erro = (await o.painel
      .lerFoto(outra, orcB.orcamentoId, fotoB?.id ?? "")
      .catch((e: unknown) => e)) as ErroOrcamentosPainel;
    expect(erro).toBeInstanceOf(ErroOrcamentosPainel);
    expect(erro.codigo).toBe("dado_ilegivel");
  });

  it("a foto de um orçamento não se lê pelo orçamento de outro nem pela empresa de outro (R2)", async () => {
    const c = await cenaOrcamentos(a, s);
    const { orcamentoId } = await montarPedidoComFoto(c);
    const det = await o.painel.lerOrcamento(c.empresa, orcamentoId);
    const fotoId = det?.fotos[0]?.id ?? "";
    const outra = await semearEmpresa(a, { nome: "Outra" });
    expect(await o.painel.lerFoto(outra, orcamentoId, fotoId)).toBeNull();
    expect(await o.painel.lerFoto(c.empresa, randomUUID(), fotoId)).toBeNull();
    expect(await o.painel.lerFoto(c.empresa, orcamentoId, randomUUID())).toBeNull();
    expect(await o.painel.lerFoto(c.empresa, "torto", fotoId)).toBeNull();
    expect(await o.painel.lerFoto(c.empresa, orcamentoId, "torto")).toBeNull();
  });

  it("foto com mais de 12 meses: a leitura devolve null mesmo com o arquivo ainda no disco (a regra é do banco)", async () => {
    const c = await cenaOrcamentos(a, s);
    const { orcamentoId } = await montarPedidoComFoto(c);
    const recente = (await o.painel.lerOrcamento(c.empresa, orcamentoId))?.fotos[0];
    expect(recente?.vencida).toBe(false);
    // Uma foto de 13 meses atrás (o CHECK pede expira_em = criado_em + 12 meses, e vale na entrada).
    const cifrador = exigirBytes(await prepararCifra(c.empresa));
    const arquivo = novoNomeDeArquivo();
    await o.armazenamento.gravar(
      c.empresa,
      arquivo,
      cifrador.cifrarBytes("fotos_orcamento.arquivo", pngDe(80)),
    );
    const velha = await comoDonoAtor(a.dono, c.empresa, ATOR_SECRETARIA, async (cx) => {
      const { rows } = await cx.query<{ id: string }>(
        `INSERT INTO public.fotos_orcamento
           (empresa_id, conversa_id, mensagem_seq, orcamento_id, tipo_mime, tamanho_bytes, arquivo,
            criado_em, expira_em)
         VALUES ($1, $2, 1, $3, 'image/png', 80, $4, now() - interval '13 months',
                 now() - interval '13 months' + interval '12 months')
         RETURNING id`,
        [c.empresa, c.conv.id, orcamentoId, arquivo],
      );
      return rows[0]?.id ?? "";
    });
    expect(await o.painel.lerFoto(c.empresa, orcamentoId, velha)).toBeNull();
    const fotos = (await o.painel.lerOrcamento(c.empresa, orcamentoId))?.fotos ?? [];
    expect(fotos.find((f) => f.id === velha)?.vencida).toBe(true);
    expect(fotos.find((f) => f.id === recente?.id)?.vencida).toBe(false);
    expect(
      (await o.painel.lerFoto(c.empresa, orcamentoId, recente?.id ?? ""))?.bytes.length,
    ).toBeGreaterThan(0);
  });
});

describe("OA22b. cifra de bytes (cifrarBytes e decifrarBytes)", () => {
  it("o formato é o do texto: 0x01, versão, nonce, tag; 33 bytes a mais; nonce novo a cada cifra", async () => {
    const c = await cenaOrcamentos(a, s);
    const deTexto = await prepararCifra(c.empresa);
    const cifrador = exigirBytes(deTexto);
    const bytes = Buffer.from([1, 2, 3, 4, 5, 250, 251, 0, 0, 7]);
    const x = cifrador.cifrarBytes("fotos_orcamento.arquivo", bytes);
    const y = cifrador.cifrarBytes("fotos_orcamento.arquivo", bytes);
    expect(x[0]).toBe(0x01);
    expect(x.readUInt32BE(1)).toBe(deTexto.versaoAtual);
    expect(x.length).toBe(bytes.length + SOBRECARGA_CIFRA);
    expect(x.equals(y)).toBe(false);
    expect(cifrador.decifrarBytes("fotos_orcamento.arquivo", x).equals(bytes)).toBe(true);
    expect(cifrador.decifrarBytes("fotos_orcamento.arquivo", y).equals(bytes)).toBe(true);
  });

  it("o campo entra na autenticação: cifrado para um campo não abre em outro", async () => {
    const c = await cenaOrcamentos(a, s);
    const deTexto = await prepararCifra(c.empresa);
    const cifrador = exigirBytes(deTexto);
    const bytes = Buffer.from("conteudo da foto");
    const x = cifrador.cifrarBytes("fotos_orcamento.arquivo", bytes);
    for (const outroCampo of [
      "mensagens.texto",
      "orcamentos.descricao",
      "agendamentos.cliente_nome",
    ] as const) {
      expect(() => cifrador.decifrarBytes(outroCampo, x), outroCampo).toThrow(ErroCifra);
    }
    // E o texto de um campo de orçamento não abre como foto.
    const t = deTexto.cifrar("orcamentos.descricao", "texto");
    expect(() => cifrador.decifrarBytes("fotos_orcamento.arquivo", t)).toThrow(ErroCifra);
  });

  it("vazio, adulterado, truncado e versão desconhecida falham sem devolver nada", async () => {
    const c = await cenaOrcamentos(a, s);
    const cifrador = exigirBytes(await prepararCifra(c.empresa));
    expect(() => cifrador.cifrarBytes("fotos_orcamento.arquivo", new Uint8Array(0))).toThrow(
      ErroCifra,
    );
    const x = cifrador.cifrarBytes("fotos_orcamento.arquivo", Buffer.from("abcdefghij"));
    for (const posicao of [0, 3, 6, 20, x.length - 1]) {
      const ruim = Buffer.from(x);
      ruim[posicao] = (ruim[posicao] ?? 0) ^ 0xff;
      expect(
        () => cifrador.decifrarBytes("fotos_orcamento.arquivo", ruim),
        `byte ${posicao}`,
      ).toThrow(ErroCifra);
    }
    expect(() => cifrador.decifrarBytes("fotos_orcamento.arquivo", x.subarray(0, 20))).toThrow(
      ErroCifra,
    );
    expect(() => cifrador.decifrarBytes("fotos_orcamento.arquivo", new Uint8Array(0))).toThrow(
      ErroCifra,
    );
  });

  it("um cifrador só de texto (sem bytes) é recusado por exigirBytes, nunca cifra pela metade", () => {
    const soTexto = {
      versaoAtual: 1,
      cifrar: () => Buffer.alloc(0),
      decifrar: () => "",
      indiceTelefone: () => Buffer.alloc(32),
    };
    expect(() => exigirBytes(soTexto)).toThrow(ErroCifra);
  });
});

describe("OA22c. armazenamento das fotos", () => {
  it("nunca sobrescreve: gravar duas vezes o mesmo nome é ja_existe e o conteúdo fica o primeiro", async () => {
    const empresa = await semearEmpresa(a, { nome: "Armazém" });
    const nome = novoNomeDeArquivo();
    await o.armazenamento.gravar(empresa, nome, Buffer.from("primeiro"));
    const erro = (await o.armazenamento
      .gravar(empresa, nome, Buffer.from("segundo"))
      .catch((e: unknown) => e)) as ErroArmazenamento;
    expect(erro).toBeInstanceOf(ErroArmazenamento);
    expect(erro.codigo).toBe("ja_existe");
    expect((await o.armazenamento.ler(empresa, nome))?.toString()).toBe("primeiro");
  });

  it("nome que não é UUID v4, com barra, com '..' ou absoluto é recusado em gravar, ler e apagar", async () => {
    const empresa = await semearEmpresa(a, { nome: "Armazém" });
    const ruins = [
      "../fora",
      "../../etc/passwd",
      "/etc/passwd",
      "a/b",
      "foto.png",
      "",
      "..",
      randomUUID().toUpperCase(),
      "00000000-0000-1000-8000-000000000000", // UUID v1
      `${randomUUID()}/..`,
      `${randomUUID()}\u0000`,
    ];
    for (const nome of ruins) {
      for (const operacao of [
        () => o.armazenamento.gravar(empresa, nome, Buffer.from("x")),
        () => o.armazenamento.ler(empresa, nome),
        () => o.armazenamento.apagar(empresa, nome),
      ]) {
        const erro = (await operacao().catch((e: unknown) => e)) as ErroArmazenamento;
        expect(erro, JSON.stringify(nome)).toBeInstanceOf(ErroArmazenamento);
        expect(erro.codigo, JSON.stringify(nome)).toBe("nome_invalido");
      }
    }
    // Nada foi criado fora nem dentro.
    expect(await arquivosDe(empresa)).toEqual([]);
  });

  it("empresa com cara de caminho é recusada", async () => {
    for (const empresa of ["../outra", "/tmp", "x", ""]) {
      const erro = (await o.armazenamento
        .ler(empresa as never, novoNomeDeArquivo())
        .catch((e: unknown) => e)) as ErroArmazenamento;
      expect(erro).toBeInstanceOf(ErroArmazenamento);
      expect(erro.codigo).toBe("nome_invalido");
    }
  });

  it("ler o que não existe é null e apagar o que não existe não é erro", async () => {
    const empresa = await semearEmpresa(a, { nome: "Armazém" });
    expect(await o.armazenamento.ler(empresa, novoNomeDeArquivo())).toBeNull();
    await expect(o.armazenamento.apagar(empresa, novoNomeDeArquivo())).resolves.toBeUndefined();
  });

  it("o erro do armazenamento não leva caminho, nome nem bytes", async () => {
    const empresa = await semearEmpresa(a, { nome: "Armazém" });
    const nome = novoNomeDeArquivo();
    await o.armazenamento.gravar(empresa, nome, Buffer.from("SEGREDO-BYTES"));
    const erro = (await o.armazenamento
      .gravar(empresa, nome, Buffer.from("x"))
      .catch((e: unknown) => e)) as Error;
    const texto = `${erro.message} ${erro.name} ${JSON.stringify(erro)}`;
    expect(texto).not.toContain(nome);
    expect(texto).not.toContain(empresa);
    expect(texto).not.toContain(o.pasta);
    expect(texto).not.toContain("SEGREDO-BYTES");
  });

  it("a foto que não foi gravada no banco (limite de 5) não deixa arquivo órfão no disco", async () => {
    const c = await cenaOrcamentos(a, s);
    for (let i = 1; i <= 5; i += 1) {
      const r = await o.sec.gravarMensagemComFoto(c.empresa, c.conv.id, `foto ${i}`, {
        bytes: pngDe(40 + i),
      });
      expect(r.ok).toBe(true);
    }
    expect(await arquivosDe(c.empresa)).toHaveLength(5);
    const sexta = await o.sec.gravarMensagemComFoto(c.empresa, c.conv.id, "foto 6", {
      bytes: pngDe(60),
    });
    expect(sexta).toEqual({ ok: false, motivo: "limite_fotos" });
    expect(await arquivosDe(c.empresa)).toHaveLength(5);
    const duplicada = await o.sec.gravarMensagemComFoto(
      c.empresa,
      c.conv.id,
      "foto",
      { bytes: pngDe(70) },
      "wamid.A",
    );
    expect(duplicada.ok).toBe(false);
    expect(await arquivosDe(c.empresa)).toHaveLength(5);
  });

  it("cada foto vira um arquivo com nome aleatório que a linha do banco conhece", async () => {
    const c = await cenaOrcamentos(a, s);
    await o.sec.gravarMensagemComFoto(c.empresa, c.conv.id, "um", { bytes: pngDe(50) });
    await o.sec.gravarMensagemComFoto(c.empresa, c.conv.id, "dois", { bytes: pngDe(51) });
    const linhas = await comoDonoAtor(a.dono, c.empresa, ATOR_SECRETARIA, (cx) =>
      cx.query<{ arquivo: string }>("SELECT arquivo FROM public.fotos_orcamento ORDER BY arquivo"),
    );
    expect(linhas.rows.map((r) => r.arquivo)).toEqual([...(await arquivosDe(c.empresa))].sort());
  });
});
