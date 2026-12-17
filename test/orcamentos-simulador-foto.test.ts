import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyReply, FastifyRequest } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { lerCorpoMultipart, registrarLeitorMultipart } from "../src/web/multipart.ts";
import { novoNavegador, postarLogado } from "./ajudantes/acesso.ts";
import { texto } from "./ajudantes/modelo-falso.ts";
import { abrirConversaOrc, jpegDe, mensagensDe, pngDe, webpDe } from "./ajudantes/orcamentos.ts";
import {
  type AmbienteOrcWeb,
  abrirAmbienteOrcWeb,
  type CenaOrcWeb,
  comoDonoDaA,
  corpoMultipart,
  fecharAmbienteOrcWeb,
  pedidoComFoto,
  postarMultipart,
  recomecarOrcWeb,
} from "./ajudantes/orcamentos-web.ts";
import { deslocarJanela, lerComoDono, telefoneTeste } from "./ajudantes/secretaria.ts";
import {
  criarFuncionarioA,
  EMAIL_DONO_B,
  EMAIL_FUNCIONARIO_A,
  entrarComo,
  entrarComoAdminAtuando,
} from "./ajudantes/secretaria-web.ts";
import { criarServidorDeTeste, obter, type ServidorDeTeste } from "./ajudantes/web.ts";

/**
 * OC-F. A foto no simulador (fatia 2.1a, PR C): V1 e V2 (o leitor multipart do Node e o
 * encapsulamento do Fastify), CSRF e origem, 413, 415, conteúdo que não é imagem, limite de 5 por
 * conversa, formulário só com orçamentos ligados, a rota de texto de hoje sem mudança, e a foto
 * cifrada que o modelo nunca vê.
 */

let a: AmbienteOrcWeb;
let c: CenaOrcWeb;

beforeAll(async () => {
  a = await abrirAmbienteOrcWeb();
});
afterAll(async () => {
  await fecharAmbienteOrcWeb(a);
});
beforeEach(async () => {
  c = await recomecarOrcWeb(a);
});

const URL_TESTAR = "/painel/secretaria/testar";
const urlFoto = (id: string): string => `${URL_TESTAR}/${id}/foto`;

const arquivoDe = (bytes: Uint8Array, nome = "foto.png", tipo = "image/png") => ({
  campo: "foto",
  nome,
  tipo,
  bytes,
});

// ---------------------------------------------------------------------------------------------
// V1 e V2
// ---------------------------------------------------------------------------------------------

describe("V1. o leitor de formulários do Node lê multipart com arquivo, byte a byte", () => {
  it("lê um PNG com todos os valores de byte, a legenda e o tipo declarado", async () => {
    const todos = new Uint8Array(256 * 8);
    for (let i = 0; i < todos.length; i += 1) {
      todos[i] = i % 256;
    }
    const png = new Uint8Array([...pngDe(16), ...todos]);
    const { corpo, contentType } = corpoMultipart({ texto: "Olá, ação é “assim”", _csrf: "x" }, [
      arquivoDe(png),
    ]);
    const lido = await lerCorpoMultipart(corpo, contentType);
    expect(lido.texto).toBe("Olá, ação é “assim”");
    expect(lido._csrf).toBe("x");
    const foto = lido.foto;
    expect(typeof foto).toBe("object");
    if (typeof foto === "string" || foto === undefined) {
      throw new Error("esperava um arquivo");
    }
    expect(foto.tipoDeclarado).toBe("image/png");
    expect(foto.bytes.length).toBe(png.length);
    expect(Buffer.from(foto.bytes).equals(Buffer.from(png))).toBe(true);
  });

  it("recusa o que não é multipart de verdade, campo repetido, campo demais e arquivo demais", async () => {
    const { corpo, contentType } = corpoMultipart({}, []);
    await expect(
      lerCorpoMultipart(Buffer.from("isto não é multipart"), contentType),
    ).rejects.toMatchObject({
      statusCode: 400,
    });
    await expect(lerCorpoMultipart(corpo, "multipart/form-data")).rejects.toMatchObject({
      statusCode: 400,
    });
    const repetido = corpoMultipart({}, [arquivoDe(pngDe(), "a.png"), arquivoDe(pngDe(), "b.png")]);
    await expect(lerCorpoMultipart(repetido.corpo, repetido.contentType)).rejects.toMatchObject({
      statusCode: 400,
    });
    const dois = corpoMultipart({}, [
      { ...arquivoDe(pngDe()), campo: "foto" },
      { ...arquivoDe(pngDe()), campo: "outra" },
    ]);
    await expect(lerCorpoMultipart(dois.corpo, dois.contentType)).rejects.toMatchObject({
      statusCode: 400,
    });
  });

  it("nomes de campo que mexem no protótipo (__proto__, constructor, prototype) são recusados com 400", async () => {
    for (const nome of ["__proto__", "constructor", "prototype"]) {
      const comTexto = corpoMultipart({ [nome]: "x" }, []);
      await expect(
        lerCorpoMultipart(comTexto.corpo, comTexto.contentType),
        nome,
      ).rejects.toMatchObject({
        statusCode: 400,
      });
      const comArquivo = corpoMultipart({}, [{ ...arquivoDe(pngDe()), campo: nome }]);
      await expect(
        lerCorpoMultipart(comArquivo.corpo, comArquivo.contentType),
        nome,
      ).rejects.toMatchObject({ statusCode: 400 });
    }
    // O corpo lido não tem protótipo: nada herdado aparece como campo.
    const ok = corpoMultipart({ texto: "oi" }, []);
    const lido = await lerCorpoMultipart(ok.corpo, ok.contentType);
    expect(Object.getPrototypeOf(lido)).toBeNull();
    expect((lido as Record<string, unknown>).constructor).toBeUndefined();
  });

  it("um campo de arquivo em branco (nada escolhido) é descartado em silêncio", async () => {
    const { corpo, contentType } = corpoMultipart({ texto: "oi" }, [
      { campo: "foto", nome: "", tipo: "application/octet-stream", bytes: new Uint8Array(0) },
    ]);
    const lido = await lerCorpoMultipart(corpo, contentType);
    expect(Object.keys(lido)).toEqual(["texto"]);
  });
});

describe("V2. o leitor vale só no plugin encapsulado, e o bodyLimit da rota sobrepõe os 16 KB", () => {
  let s: ServidorDeTeste;

  beforeAll(async () => {
    const eco = async (req: FastifyRequest, reply: FastifyReply) => {
      const corpo = (req.body ?? {}) as Record<string, unknown>;
      const foto = corpo.foto as { bytes?: Uint8Array } | undefined;
      return reply.send({ tamanho: foto?.bytes?.length ?? -1 });
    };
    s = await criarServidorDeTeste({
      registrarRotas: async (app) => {
        app.post("/teste/fora", { config: { semTokenCsrf: true } }, eco);
        await app.register(async (sub) => {
          registrarLeitorMultipart(sub);
          sub.post(
            "/teste/dentro",
            { bodyLimit: 1024 * 1024, config: { semTokenCsrf: true } },
            eco,
          );
        });
      },
    });
  });
  afterAll(async () => {
    await s.fechar();
  });

  const enviar = (url: string, corpo: Buffer, contentType: string) =>
    s.app.inject({
      method: "POST",
      url,
      headers: {
        "content-type": contentType,
        origin: s.config.painelUrlBase,
        "sec-fetch-site": "same-origin",
      },
      payload: corpo,
    });

  it("multipart numa rota de fora do plugin recebe 415 (o servidor só entende formulário comum)", async () => {
    const { corpo, contentType } = corpoMultipart({}, [arquivoDe(pngDe(100))]);
    expect((await enviar("/teste/fora", corpo, contentType)).statusCode).toBe(415);
  });

  it("a mesma coisa na rota do plugin é lida", async () => {
    const { corpo, contentType } = corpoMultipart({}, [arquivoDe(pngDe(100))]);
    const r = await enviar("/teste/dentro", corpo, contentType);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ tamanho: 100 });
  });

  it("o limite global de 16 KB vale fora; dentro vale o da rota (100 KB passam, 2 MB dão 413)", async () => {
    const urlencodedGrande = new URLSearchParams({ x: "a".repeat(100_000) }).toString();
    const fora = await enviar(
      "/teste/fora",
      Buffer.from(urlencodedGrande),
      "application/x-www-form-urlencoded",
    );
    expect(fora.statusCode).toBe(413);
    const medio = corpoMultipart({}, [arquivoDe(pngDe(100_000))]);
    expect((await enviar("/teste/dentro", medio.corpo, medio.contentType)).statusCode).toBe(200);
    const grande = corpoMultipart({}, [arquivoDe(pngDe(2 * 1024 * 1024))]);
    expect((await enviar("/teste/dentro", grande.corpo, grande.contentType)).statusCode).toBe(413);
  });

  it("nas rotas reais do painel, multipart em outra rota (mensagem de texto) continua dando 415", async () => {
    const dono = await comoDonoDaA(a);
    const { corpo, contentType } = corpoMultipart({ texto: "oi" }, [arquivoDe(pngDe())]);
    const r = await postarMultipart(dono, `${URL_TESTAR}/${c.conv.id}/mensagem`, {
      campos: { texto: "oi" },
    });
    expect(r.statusCode).toBe(415);
    expect(corpo.length).toBeGreaterThan(0);
    expect(contentType).toContain("multipart/form-data");
  });
});

// ---------------------------------------------------------------------------------------------
// O envio da foto
// ---------------------------------------------------------------------------------------------

describe("envio da foto: o caminho feliz", () => {
  it.each([
    ["PNG", () => pngDe(500), "image/png"],
    ["JPEG", () => jpegDe(500), "image/jpeg"],
    ["WebP", () => webpDe(500), "image/webp"],
  ] as const)(
    "aceita %s, grava a mensagem '(foto)', a linha da foto e volta para a conversa",
    async (_nome, fazer, tipo) => {
      a.w.usar([texto("Recebi a sua foto. O responsável vai ver.")]);
      const dono = await comoDonoDaA(a);
      const r = await postarMultipart(dono, urlFoto(c.conv.id), {
        arquivos: [arquivoDe(fazer(), "x.bin", "application/octet-stream")],
      });
      expect(r.statusCode).toBe(303);
      expect(r.headers.location).toBe(`${URL_TESTAR}/${c.conv.id}`);
      const msgs = await mensagensDe(a.w.db, c.emp, c.conv.id);
      expect(msgs[0]).toMatchObject({ autor: "cliente", texto: "(foto)" });
      expect(msgs[1]).toMatchObject({
        autor: "secretaria",
        texto: "Recebi a sua foto. O responsável vai ver.",
      });
      const fotos = await lerComoDono<{
        tipo_mime: string;
        mensagem_seq: number;
        orcamento_id: string | null;
      }>(a.w.db, c.emp, "SELECT tipo_mime, mensagem_seq, orcamento_id FROM public.fotos_orcamento");
      expect(fotos).toEqual([{ tipo_mime: tipo, mensagem_seq: 1, orcamento_id: null }]);
    },
  );

  it("o tipo vem do conteúdo, não do nome nem do tipo que o navegador diz", async () => {
    a.w.usar([texto("ok")]);
    const dono = await comoDonoDaA(a);
    const r = await postarMultipart(dono, urlFoto(c.conv.id), {
      arquivos: [arquivoDe(jpegDe(300), "documento.txt", "text/plain")],
    });
    expect(r.statusCode).toBe(303);
    const fotos = await lerComoDono<{ tipo_mime: string }>(
      a.w.db,
      c.emp,
      "SELECT tipo_mime FROM public.fotos_orcamento",
    );
    expect(fotos[0]?.tipo_mime).toBe("image/jpeg");
  });

  it("a legenda vira o texto da mensagem; o modelo recebe só o aviso de que há foto, nunca a imagem", async () => {
    const bytes = pngDe(4000, 0x6b);
    const m = a.w.usar([texto("Anotado.")]);
    const dono = await comoDonoDaA(a);
    const r = await postarMultipart(dono, urlFoto(c.conv.id), {
      campos: { texto: "É assim que quero as mechas" },
      arquivos: [arquivoDe(bytes)],
    });
    expect(r.statusCode).toBe(303);
    const msgs = await mensagensDe(a.w.db, c.emp, c.conv.id);
    expect(msgs[0]?.texto).toBe("É assim que quero as mechas");
    const enviado = JSON.stringify(m.pedidos);
    expect(enviado).toContain("É assim que quero as mechas");
    expect(enviado).toContain("Você não vê fotos");
    expect(enviado).not.toContain(Buffer.from(bytes).toString("base64").slice(0, 200));
    expect(enviado).not.toMatch(/"type":"image"/);
  });

  it("o arquivo vai cifrado para a pasta da empresa: o disco não guarda a foto em claro", async () => {
    a.w.usar([texto("ok")]);
    const bytes = pngDe(3000, 0x5a);
    const dono = await comoDonoDaA(a);
    expect(
      (await postarMultipart(dono, urlFoto(c.conv.id), { arquivos: [arquivoDe(bytes)] }))
        .statusCode,
    ).toBe(303);
    const pasta = join(a.orc.pasta, c.emp);
    const arquivos = await readdir(pasta);
    expect(arquivos).toHaveLength(1);
    const guardado = await readFile(join(pasta, arquivos[0] ?? ""));
    expect(guardado.length).toBeGreaterThan(bytes.length);
    expect(guardado.includes(Buffer.alloc(64, 0x5a))).toBe(false);
    expect(guardado.subarray(0, 8).equals(Buffer.from(bytes.subarray(0, 8)))).toBe(false);
  });

  it("depois do pedido de orçamento, a conversa mostra '(foto)' com o link e a imagem abre", async () => {
    const dono = await comoDonoDaA(a);
    const { orcamentoId, fotoId } = await pedidoComFoto(a, c, pngDe(800, 0x77));
    const pagina = await obter(dono, `${URL_TESTAR}/${c.conv.id}`);
    expect(pagina.statusCode).toBe(200);
    expect(pagina.body).toContain(`href="/painel/orcamentos/${orcamentoId}/fotos/${fotoId}"`);
    expect(pagina.body).toContain("(foto)");
    const img = await obter(dono, `/painel/orcamentos/${orcamentoId}/fotos/${fotoId}`);
    expect(img.statusCode).toBe(200);
    expect(img.headers["content-type"]).toBe("image/png");
    expect(Buffer.from(img.rawPayload).equals(Buffer.from(pngDe(800, 0x77)))).toBe(true);
  });

  it("quem escreve '(foto)' à mão, sem foto, continua vendo a própria mensagem", async () => {
    a.w.usar([texto("ok")]);
    const dono = await comoDonoDaA(a);
    await postarLogado(dono, `${URL_TESTAR}/${c.conv.id}/mensagem`, { texto: "(foto)" });
    const pagina = await obter(dono, `${URL_TESTAR}/${c.conv.id}`);
    expect(pagina.body).toContain("<p>(foto)</p>");
    expect(pagina.body).not.toContain("pn-balao-foto");
  });

  it("a legenda da foto é escapada no balão do simulador (nada de HTML do cliente de teste)", async () => {
    a.w.usar([texto("ok")]);
    const dono = await comoDonoDaA(a);
    const legenda = `<script>alert(1)</script><img src=x onerror="alert(2)">`;
    const r = await postarMultipart(dono, urlFoto(c.conv.id), {
      campos: { texto: legenda },
      arquivos: [arquivoDe(pngDe(300))],
    });
    expect(r.statusCode).toBe(303);
    const pagina = await obter(dono, `${URL_TESTAR}/${c.conv.id}`);
    expect(pagina.body).not.toContain("<script>alert(1)");
    expect(pagina.body).not.toContain("<img src=x");
    expect(pagina.body).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    // O link da foto ligada a um pedido convive com a legenda escapada.
    const { orcamentoId, fotoId } = await pedidoComFoto(a, c, pngDe(801, 0x55));
    const depois = await obter(dono, `${URL_TESTAR}/${c.conv.id}`);
    expect(depois.body).not.toContain("<script>alert(1)");
    expect(depois.body).toContain(`href="/painel/orcamentos/${orcamentoId}/fotos/${fotoId}"`);
  });

  it("a foto que ainda não foi ligada a um pedido aparece como '(foto)' sem link", async () => {
    a.w.usar([texto("ok")]);
    const dono = await comoDonoDaA(a);
    await postarMultipart(dono, urlFoto(c.conv.id), { arquivos: [arquivoDe(pngDe(300))] });
    const pagina = await obter(dono, `${URL_TESTAR}/${c.conv.id}`);
    expect(pagina.body).toContain("(foto)");
    expect(pagina.body).toContain("quando o pedido de orçamento for registrado");
    expect(pagina.body).not.toContain("/fotos/");
  });
});

describe("envio da foto: o que é recusado", () => {
  it("sem _csrf: 403 e nada é gravado", async () => {
    const dono = await comoDonoDaA(a);
    const r = await postarMultipart(dono, urlFoto(c.conv.id), {
      csrf: false,
      arquivos: [arquivoDe(pngDe())],
    });
    expect(r.statusCode).toBe(403);
    expect(await mensagensDe(a.w.db, c.emp, c.conv.id)).toEqual([]);
  });

  it("_csrf errado e origem de outro site: 403", async () => {
    const dono = await comoDonoDaA(a);
    const errado = await postarMultipart(dono, urlFoto(c.conv.id), {
      csrf: "token-errado",
      arquivos: [arquivoDe(pngDe())],
    });
    expect(errado.statusCode).toBe(403);
    const fora = await postarMultipart(dono, urlFoto(c.conv.id), {
      origin: "https://mau.exemplo",
      arquivos: [arquivoDe(pngDe())],
    });
    expect(fora.statusCode).toBe(403);
    const cruzado = await postarMultipart(dono, urlFoto(c.conv.id), {
      secFetchSite: "cross-site",
      arquivos: [arquivoDe(pngDe())],
    });
    expect(cruzado.statusCode).toBe(403);
    expect(await mensagensDe(a.w.db, c.emp, c.conv.id)).toEqual([]);
  });

  it("corpo de mais de 6 MB: 413 antes de ler tudo", async () => {
    const dono = await comoDonoDaA(a);
    const r = await postarMultipart(dono, urlFoto(c.conv.id), {
      arquivos: [arquivoDe(pngDe(6 * 1024 * 1024 + 1024))],
    });
    expect(r.statusCode).toBe(413);
    expect(r.body).toContain("5 MB");
    expect(await mensagensDe(a.w.db, c.emp, c.conv.id)).toEqual([]);
  });

  it("foto entre 5 MB e 6 MB (cabe no corpo, passa do limite da foto): 413", async () => {
    const dono = await comoDonoDaA(a);
    const r = await postarMultipart(dono, urlFoto(c.conv.id), {
      arquivos: [arquivoDe(pngDe(5 * 1024 * 1024 + 100))],
    });
    expect(r.statusCode).toBe(413);
    expect(await mensagensDe(a.w.db, c.emp, c.conv.id)).toEqual([]);
  });

  it("arquivo que não é imagem (nem com nome .png e tipo image/png): 415", async () => {
    const dono = await comoDonoDaA(a);
    const html = Buffer.from("<html><script>alert(1)</script></html>");
    const r = await postarMultipart(dono, urlFoto(c.conv.id), {
      arquivos: [arquivoDe(html, "foto.png", "image/png")],
    });
    expect(r.statusCode).toBe(415);
    expect(r.body).toContain("JPEG, PNG ou WebP");
    // GIF e outros formatos de imagem também não entram.
    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 2, 3, 4, 5]);
    expect(
      (
        await postarMultipart(dono, urlFoto(c.conv.id), {
          arquivos: [arquivoDe(gif, "a.gif", "image/gif")],
        })
      ).statusCode,
    ).toBe(415);
    expect(await mensagensDe(a.w.db, c.emp, c.conv.id)).toEqual([]);
  });

  it("outro tipo de corpo (JSON) na rota da foto: 415", async () => {
    const dono = await comoDonoDaA(a);
    const r = await dono.app.inject({
      method: "POST",
      url: urlFoto(c.conv.id),
      headers: {
        "content-type": "application/json",
        cookie: dono.cookies.cabecalho() ?? "",
        origin: dono.config.painelUrlBase,
        "sec-fetch-site": "same-origin",
      },
      payload: "{}",
    });
    expect(r.statusCode).toBe(415);
  });

  it("formulário comum (urlencoded) na rota da foto: 415, mesmo com corpo grande; nas outras rotas segue valendo", async () => {
    const dono = await comoDonoDaA(a);
    const enviarUrlencoded = (corpo: string) =>
      dono.app.inject({
        method: "POST",
        url: urlFoto(c.conv.id),
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          cookie: dono.cookies.cabecalho() ?? "",
          origin: dono.config.painelUrlBase,
          "sec-fetch-site": "same-origin",
        },
        payload: corpo,
      });
    expect((await enviarUrlencoded("texto=oi")).statusCode).toBe(415);
    // 5 MB de urlencoded: antes da correção o leitor herdado do servidor lia tudo (o teto da rota é 6 MB).
    expect((await enviarUrlencoded(`texto=${"a".repeat(5 * 1024 * 1024)}`)).statusCode).toBe(415);
    a.w.usar([texto("Olá!")]);
    const outra = await postarLogado(dono, `${URL_TESTAR}/${c.conv.id}/mensagem`, { texto: "Oi" });
    expect(outra.statusCode).toBe(303);
    expect(await mensagensDe(a.w.db, c.emp, c.conv.id)).toHaveLength(2);
  });

  it("sem arquivo, arquivo vazio ou dois arquivos: 400", async () => {
    const dono = await comoDonoDaA(a);
    expect(
      (await postarMultipart(dono, urlFoto(c.conv.id), { campos: { texto: "oi" } })).statusCode,
    ).toBe(400);
    expect(
      (
        await postarMultipart(dono, urlFoto(c.conv.id), {
          arquivos: [arquivoDe(new Uint8Array(0))],
        })
      ).statusCode,
    ).toBe(400);
    const dois = await postarMultipart(dono, urlFoto(c.conv.id), {
      arquivos: [arquivoDe(pngDe(), "a.png"), { ...arquivoDe(pngDe(), "b.png"), campo: "outra" }],
    });
    expect(dois.statusCode).toBe(400);
    expect(await mensagensDe(a.w.db, c.emp, c.conv.id)).toEqual([]);
  });

  it("legenda grande demais: 400", async () => {
    const dono = await comoDonoDaA(a);
    const r = await postarMultipart(dono, urlFoto(c.conv.id), {
      campos: { texto: "a".repeat(4001) },
      arquivos: [arquivoDe(pngDe())],
    });
    expect(r.statusCode).toBe(400);
  });

  it("até 5 fotos por conversa: a sexta recebe 409 e nada é gravado", async () => {
    a.w.usar(Array.from({ length: 5 }, () => texto("ok")));
    const dono = await comoDonoDaA(a);
    for (let i = 0; i < 5; i += 1) {
      const r = await postarMultipart(dono, urlFoto(c.conv.id), {
        arquivos: [arquivoDe(pngDe(200 + i))],
      });
      expect(r.statusCode).toBe(303);
    }
    const sexta = await postarMultipart(dono, urlFoto(c.conv.id), {
      arquivos: [arquivoDe(pngDe(999))],
    });
    expect(sexta.statusCode).toBe(409);
    expect(sexta.body).toContain("até 5 fotos");
    const n = await lerComoDono<{ n: number }>(
      a.w.db,
      c.emp,
      "SELECT count(*)::int AS n FROM public.fotos_orcamento",
    );
    expect(n[0]?.n).toBe(5);
  });

  it("corrida pela última vaga: com 4 fotos, dois envios juntos gravam exatamente 5 e quem perde recebe o aviso do limite", async () => {
    for (let i = 0; i < 4; i += 1) {
      const g = await a.orc.sec.gravarMensagemComFoto(c.emp, c.conv.id, "(foto)", {
        bytes: pngDe(300 + i),
      });
      expect(g.ok).toBe(true);
    }
    a.w.usar([texto("Recebi."), texto("Recebi de novo.")]);
    const dono = await comoDonoDaA(a);
    const [um, dois] = await Promise.all([
      postarMultipart(dono, urlFoto(c.conv.id), { arquivos: [arquivoDe(pngDe(700))] }),
      postarMultipart(dono, urlFoto(c.conv.id), { arquivos: [arquivoDe(pngDe(701))] }),
    ]);
    const codigos = [um.statusCode, dois.statusCode].sort();
    expect(codigos).not.toContain(500);
    const n = await lerComoDono<{ n: number }>(
      a.w.db,
      c.emp,
      "SELECT count(*)::int AS n FROM public.fotos_orcamento",
    );
    expect(n[0]?.n).toBe(5);
    const perdedoras = [um, dois].filter((r) => r.statusCode !== 303);
    expect(perdedoras).toHaveLength(1);
    expect(perdedoras[0]?.statusCode).toBe(409);
    expect(perdedoras[0]?.body).toContain("até 5 fotos");
    expect(perdedoras[0]?.body).not.toContain("Não foi possível enviar esta foto");
  });

  it("conversa que terminou: 409", async () => {
    const dono = await comoDonoDaA(a);
    await deslocarJanela(a.w.db, c.emp, c.conv.id, 25);
    const r = await postarMultipart(dono, urlFoto(c.conv.id), { arquivos: [arquivoDe(pngDe())] });
    expect(r.statusCode).toBe(409);
    expect(await mensagensDe(a.w.db, c.emp, c.conv.id)).toEqual([]);
  });
});

describe("envio da foto: quem pode e de quem é a conversa", () => {
  it("funcionário 403; sem sessão 303 para /entrar (a sessão é conferida antes do corpo e do CSRF)", async () => {
    await criarFuncionarioA(a.w, c.emp);
    const func = await entrarComo(a.w, EMAIL_FUNCIONARIO_A);
    const r = await postarMultipart(func, urlFoto(c.conv.id), { arquivos: [arquivoDe(pngDe())] });
    expect(r.statusCode).toBe(403);
    const anonimo = novoNavegador(a.w.servidor);
    const sem = await postarMultipart(anonimo, urlFoto(c.conv.id), {
      csrf: "x",
      arquivos: [arquivoDe(pngDe())],
    });
    expect(sem.statusCode).toBe(303);
    expect(sem.headers.location).toBe("/entrar");
    expect(await mensagensDe(a.w.db, c.emp, c.conv.id)).toEqual([]);
  });

  it("anônimo com corpo de quase 6 MB recebe 303 sem ler o corpo; com mais de 6 MB também (nada de 413)", async () => {
    const anonimo = novoNavegador(a.w.servidor);
    const quase = await postarMultipart(anonimo, urlFoto(c.conv.id), {
      csrf: "x",
      arquivos: [arquivoDe(pngDe(6 * 1024 * 1024 - 2048))],
    });
    expect(quase.statusCode).toBe(303);
    expect(quase.headers.location).toBe("/entrar");
    const alem = await postarMultipart(anonimo, urlFoto(c.conv.id), {
      csrf: "x",
      arquivos: [arquivoDe(pngDe(6 * 1024 * 1024 + 4096))],
    });
    expect(alem.statusCode).toBe(303);
    expect(await mensagensDe(a.w.db, c.emp, c.conv.id)).toEqual([]);
  });

  it("cookie de sessão inválido: 303 antes do corpo; funcionário com corpo grande: 403, não 413", async () => {
    const lixo = await novoNavegador(a.w.servidor).app.inject({
      method: "POST",
      url: urlFoto(c.conv.id),
      headers: {
        "content-type": "multipart/form-data; boundary=x",
        cookie: `${a.w.servidor.config.cookieSessao.nome}=${"a".repeat(43)}`,
        origin: a.w.servidor.config.painelUrlBase,
        "sec-fetch-site": "same-origin",
      },
      payload: Buffer.alloc(6 * 1024 * 1024 + 4096, 0x61),
    });
    expect(lixo.statusCode).toBe(303);
    await criarFuncionarioA(a.w, c.emp);
    const func = await entrarComo(a.w, EMAIL_FUNCIONARIO_A);
    const grande = await postarMultipart(func, urlFoto(c.conv.id), {
      arquivos: [arquivoDe(pngDe(6 * 1024 * 1024 + 4096))],
    });
    expect(grande.statusCode).toBe(403);
  });

  it("administrador sem empresa em atuação vai para /admin; atuando, envia a foto", async () => {
    a.w.usar([texto("ok")]);
    const { s: admin } = await entrarComoAdminAtuando(a.w, c.emp);
    const r = await postarMultipart(admin, urlFoto(c.conv.id), { arquivos: [arquivoDe(pngDe())] });
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(`${URL_TESTAR}/${c.conv.id}`);
  });

  it("conversa de outra empresa e conversa que não é do simulador: 404", async () => {
    const dono = await comoDonoDaA(a);
    const outra = await postarMultipart(dono, urlFoto(c.convB.id), {
      arquivos: [arquivoDe(pngDe())],
    });
    expect(outra.statusCode).toBe(404);
    const dono2 = await entrarComo(a.w, EMAIL_DONO_B);
    expect(
      (await postarMultipart(dono2, urlFoto(c.conv.id), { arquivos: [arquivoDe(pngDe())] }))
        .statusCode,
    ).toBe(404);
    expect(
      (await postarMultipart(dono, urlFoto("nao-e-um-uuid"), { arquivos: [arquivoDe(pngDe())] }))
        .statusCode,
    ).toBe(404);
    expect(await mensagensDe(a.w.db, c.empB, c.convB.id)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// O formulário e a nova conversa
// ---------------------------------------------------------------------------------------------

describe("formulário só com orçamentos ligados; nova conversa passa orcamentosLigados", () => {
  it("a conversa de teste da empresa com orçamentos tem o formulário multipart; sem JavaScript", async () => {
    const dono = await comoDonoDaA(a);
    const r = await obter(dono, `${URL_TESTAR}/${c.conv.id}`);
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain(`action="${URL_TESTAR}/${c.conv.id}/foto"`);
    expect(r.body).toContain('enctype="multipart/form-data"');
    expect(r.body).toContain('type="file"');
    expect(r.body).toContain('name="foto"');
    expect(r.body).toContain('name="_csrf"');
    expect(r.body).not.toContain("<script");
  });

  it("a rota 'nova conversa' congela orcamentosLigados: verdadeiro com orçamentos, falso sem", async () => {
    const dono = await comoDonoDaA(a);
    const nova = await postarLogado(dono, `${URL_TESTAR}/nova`, {});
    expect(nova.statusCode).toBe(303);
    const id = String(nova.headers.location).split("/").pop() ?? "";
    const linha = await lerComoDono<{ orcamentos_ligados: boolean }>(
      a.w.db,
      c.emp,
      "SELECT orcamentos_ligados FROM public.conversas WHERE id = $1",
      [id],
    );
    expect(linha[0]?.orcamentos_ligados).toBe(true);
    expect((await obter(dono, String(nova.headers.location))).body).toContain(
      'enctype="multipart/form-data"',
    );

    // A oficina deixa de ter serviço sob orçamento: sem orçamentos configurados.
    await lerComoDono(
      a.w.db,
      c.empB,
      "UPDATE public.servicos SET tipo_preco = 'fixo' WHERE id = $1",
      [c.servicoB],
    );
    const donoB = await entrarComo(a.w, EMAIL_DONO_B);
    const novaB = await postarLogado(donoB, `${URL_TESTAR}/nova`, {});
    expect(novaB.statusCode).toBe(303);
    const idB = String(novaB.headers.location).split("/").pop() ?? "";
    const linhaB = await lerComoDono<{ orcamentos_ligados: boolean }>(
      a.w.db,
      c.empB,
      "SELECT orcamentos_ligados FROM public.conversas WHERE id = $1",
      [idB],
    );
    expect(linhaB[0]?.orcamentos_ligados).toBe(false);
    const paginaB = await obter(donoB, String(novaB.headers.location));
    expect(paginaB.body).not.toContain('enctype="multipart/form-data"');
    expect(paginaB.body).not.toContain("/foto");
  });

  it("conversa aberta sem orçamentos ligados recusa a foto (409), sem gravar nada", async () => {
    const desligada = await abrirConversaOrc(a.w.s, c.emp, {
      ligados: false,
      telefone: telefoneTeste(7),
    });
    const dono = await comoDonoDaA(a);
    const pagina = await obter(dono, `${URL_TESTAR}/${desligada.id}`);
    expect(pagina.statusCode).toBe(200);
    expect(pagina.body).not.toContain('enctype="multipart/form-data"');
    const r = await postarMultipart(dono, urlFoto(desligada.id), {
      arquivos: [arquivoDe(pngDe())],
    });
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain("não recebe fotos");
    expect(await mensagensDe(a.w.db, c.emp, desligada.id)).toEqual([]);
  });

  it("a rota de texto de hoje não mudou: urlencoded continua funcionando", async () => {
    a.w.usar([texto("Olá! Como posso ajudar?")]);
    const dono = await comoDonoDaA(a);
    const r = await postarLogado(dono, `${URL_TESTAR}/${c.conv.id}/mensagem`, { texto: "Oi" });
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe(`${URL_TESTAR}/${c.conv.id}`);
    const msgs = await mensagensDe(a.w.db, c.emp, c.conv.id);
    expect(msgs.map((m) => m.texto)).toEqual(["Oi", "Olá! Como posso ajudar?"]);
  });
});

describe("a foto e o log", () => {
  it("nome do arquivo, legenda e bytes nunca vão para o log", async () => {
    a.w.usar([texto("Resposta sigilosa da secretária 7741")]);
    const dono = await comoDonoDaA(a);
    const marca = "LEGENDA-SIGILOSA-3318";
    const r = await postarMultipart(dono, urlFoto(c.conv.id), {
      campos: { texto: marca },
      arquivos: [arquivoDe(pngDe(500), "MARIA-SILVA-nome-do-arquivo.png")],
    });
    expect(r.statusCode).toBe(303);
    const log = a.w.servidor.logs.texto() + JSON.stringify(a.w.logsDoLaco);
    expect(log.length).toBeGreaterThan(50);
    for (const proibido of [marca, "MARIA-SILVA", "Resposta sigilosa", "iVBOR"]) {
      expect(log).not.toContain(proibido);
    }
  });
});
