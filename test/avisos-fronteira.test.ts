import { readdirSync, readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Fatia 2.1c-1 (PR B, AV-F), estático no molde de MP-F: as fronteiras dos módulos de avisos e do
 * histórico. O ator de sistema `…0003` é uma convenção do código (D21): o banco não o conhece, e
 * esta é a proteção.
 */

const ler = (caminho: string): string =>
  readFileSync(new URL(`../${caminho}`, import.meta.url), "utf8");

const semComentarios = (fonte: string): string =>
  fonte.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

function importsDe(fonte: string): string[] {
  return [
    ...fonte.matchAll(/(?:^|\n)\s*(?:import|export)\b[^"';]*?\bfrom\s*"([^"]+)"/g),
    ...fonte.matchAll(/(?:^|\n)\s*import\s*"([^"]+)"/g),
  ].map((m) => m[1] ?? "");
}

function arquivosDe(pasta: string): string[] {
  return readdirSync(new URL(`../${pasta}`, import.meta.url)).flatMap((nome) => {
    const caminho = `${pasta}/${nome}`;
    return statSync(new URL(`../${caminho}`, import.meta.url)).isDirectory()
      ? arquivosDe(caminho)
      : [caminho];
  });
}

const DOMINIO_AVISOS = "src/dominio/avisos.ts";
const FILA = "src/db/avisos-email.ts";
const ENVIO = "src/avisos/envio.ts";
const HISTORICO = "src/web/rotas/secretaria-historico.ts";
const LITERAL = /0000-4000-8000-000000000003|ATOR_AVISOS/;

describe("AV-F. fronteiras de avisos e histórico (PR B)", () => {
  it("dominio/avisos.ts só importa ./*", () => {
    for (const caminho of importsDe(ler(DOMINIO_AVISOS))) {
      expect(caminho.startsWith("./"), `import proibido: ${caminho}`).toBe(true);
    }
  });

  it("db/avisos-email.ts só importa os módulos de 3.3 (sem pg, sem web, sem log)", () => {
    for (const caminho of importsDe(ler(FILA))) {
      const ok =
        caminho === "./com-empresa.ts" ||
        caminho === "./erros-plataforma.ts" ||
        caminho === "./pool.ts" ||
        caminho.startsWith("../dominio/");
      expect(ok, `import proibido: ${caminho}`).toBe(true);
    }
  });

  it("db/avisos-email.ts: todo atorId é ATOR_AVISOS; nada de INSERT, DELETE ou TRUNCATE", () => {
    const fonte = semComentarios(ler(FILA));
    const atores = [...fonte.matchAll(/atorId:\s*([^\s,}]+)/g)].map((m) => m[1]);
    expect(atores.length).toBeGreaterThan(0);
    for (const ator of atores) {
      expect(ator).toBe("ATOR_AVISOS");
    }
    expect(fonte).not.toMatch(/\bINSERT\b/i);
    expect(fonte).not.toMatch(/\bDELETE\b/i);
    expect(fonte).not.toMatch(/\bTRUNCATE\b/i);
  });

  it("db/avisos-email.ts: todo UPDATE é em public.avisos_email; de public.* só cita as três tabelas", () => {
    const fonte = semComentarios(ler(FILA));
    for (const m of fonte.matchAll(/\bUPDATE\s+(?!OF\b)([\w.]+)/g)) {
      expect(m[1]).toBe("public.avisos_email");
    }
    const tabelas = new Set([...fonte.matchAll(/public\.(\w+)/g)].map((m) => m[1]));
    for (const t of tabelas) {
      expect(["avisos_email", "mudancas_config", "empresas"]).toContain(t);
    }
  });

  it("db/avisos-email.ts: sem .message, sem SELECT *, sem log", () => {
    const fonte = semComentarios(ler(FILA));
    expect(fonte).not.toMatch(/\.message\b/);
    expect(fonte).not.toMatch(/SELECT\s+\*/i);
    expect(fonte).not.toMatch(/console\.|\.info\(|\.warn\(|\.error\(/);
  });

  it("o ator e o literal …0003 só aparecem em dominio/atores.ts e db/avisos-email.ts (em src/ e nas migrações)", () => {
    const permitidos = new Set(["src/dominio/atores.ts", FILA]);
    const todos = [...arquivosDe("src"), ...arquivosDe("db/migracoes")];
    for (const caminho of todos) {
      if (permitidos.has(caminho)) {
        continue;
      }
      expect(LITERAL.test(ler(caminho)), `aparece em ${caminho}`).toBe(false);
    }
  });

  it("avisos/envio.ts: sem console, sem err:, sem .message em log; tem unref( e clearTimeout(", () => {
    const fonte = semComentarios(ler(ENVIO));
    expect(fonte).not.toMatch(/console\./);
    expect(fonte).not.toMatch(/\berr:/);
    expect(fonte).not.toMatch(/\.message\b/);
    expect(fonte).toContain("unref(");
    expect(fonte).toContain("clearTimeout(");
    for (const caminho of importsDe(ler(ENVIO))) {
      const ok =
        caminho === "../db/avisos-email.ts" ||
        caminho.startsWith("../dominio/") ||
        caminho.startsWith("../email/");
      expect(ok, `import proibido: ${caminho}`).toBe(true);
    }
  });

  it("web/servidor.ts não inicia o laço; main.ts inicia depois do listen e para antes do close", () => {
    expect(ler("src/web/servidor.ts")).not.toContain(".iniciar(");
    const main = ler("src/main.ts");
    const listen = main.indexOf("app.listen(");
    const iniciar = main.indexOf("app.painel.avisos.iniciar()");
    expect(listen).toBeGreaterThan(-1);
    expect(iniciar).toBeGreaterThan(listen);
    const encerrarInicio = main.indexOf("async function encerrar()");
    // O parar começa antes de app.close, sem esperar; a espera vem depois do close.
    const parar = main.indexOf("const parada = app.painel.avisos.parar();");
    const fechar = main.indexOf("await app.close()");
    const esperarParada = main.indexOf("await parada;");
    expect(parar).toBeGreaterThan(encerrarInicio);
    expect(fechar).toBeGreaterThan(parar);
    expect(esperarParada).toBeGreaterThan(fechar);
  });

  it("web/rotas/secretaria-historico.ts: três rotas com a guarda do configurador; sem avisos_email nem donos_da_empresa; o desfazer só no POST", () => {
    const fonte = semComentarios(ler(HISTORICO));
    expect(fonte.match(/app\.(get|post)</g)?.length).toBe(3);
    expect(fonte.match(/\bguarda,/g)?.length).toBe(3);
    expect(fonte).toContain("exigirConfigurador");
    expect(fonte).not.toContain("avisos_email");
    expect(fonte).not.toContain("donos_da_empresa");
    const chamadasDesfazer = [...fonte.matchAll(/\.desfazer\(/g)].map((m) => m.index ?? -1);
    expect(chamadasDesfazer).toHaveLength(1);
    const post = fonte.indexOf("app.post<");
    expect(chamadasDesfazer[0] ?? -1).toBeGreaterThan(post);
  });

  it("AV-F2. a fila e o envio não tocam a conta do MP: sem mp_conexoes, mp_chaves, cofre, seguranca/ nem decifrar", () => {
    for (const caminho of [FILA, ENVIO]) {
      const fonte = semComentarios(ler(caminho));
      expect(fonte, caminho).not.toMatch(
        /mp_conexoes|mp_chaves|mp-conexoes|seguranca\/|cofre|decifrar/,
      );
    }
  });

  it("AV-F3. dominio/avisos-pagamento.ts só importa zod", () => {
    for (const caminho of importsDe(ler("src/dominio/avisos-pagamento.ts"))) {
      expect(caminho, `import proibido: ${caminho}`).toBe("zod");
    }
  });

  it("AV-F4. em src/, INSERT INTO public.avisos_email só aparece em ligacao-comum, mudancas-config e mp-conexoes", () => {
    const quem = arquivosDe("src")
      .filter((caminho) => /INSERT INTO public\.avisos_email/.test(ler(caminho)))
      .sort();
    expect(quem).toEqual([
      "src/db/ligacao-comum.ts",
      "src/db/mp-conexoes.ts",
      "src/db/mudancas-config.ts",
    ]);
  });
});
