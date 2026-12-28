import { readdirSync, readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Cofre } from "../src/db/chaves.ts";
import type { ComEmpresa } from "../src/db/com-empresa.ts";
import type { Executor } from "../src/db/erros-plataforma.ts";
import { criarPagamentoOnline } from "../src/pagamento/online.ts";
import { configDeTeste, logCapturado, mpFalsoDeProducao } from "./ajudantes/pagamento-online.ts";

/**
 * Fronteira da conta a confirmar (B2a, PR A, etapa 5, e PR B, etapa 2), estático e sem banco. Na PR A
 * só `src/pagamento/online.ts` e `src/pagamento/laco.ts` falavam com as funções novas de
 * `src/db/mp-conexoes.ts`. Na PR B a tela passa a confirmar e descartar, `concluirLigacao` sai (com ele
 * `conexoes.ligar(`, que só os testes usam agora) e o laço recebe `vencerAutorizada` obrigatória.
 *
 * Lê o código de `src/` sem os comentários (de bloco e de linha), como o teste de avisos.
 */

const ler = (caminho: string): string =>
  readFileSync(new URL(`../${caminho}`, import.meta.url), "utf8");

function semComentarios(fonte: string): string {
  return fonte
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\s\/\/.*$/gm, "");
}

function arquivosDe(pasta: string): string[] {
  return readdirSync(new URL(`../${pasta}`, import.meta.url)).flatMap((nome) => {
    const caminho = `${pasta}/${nome}`;
    if (statSync(new URL(`../${caminho}`, import.meta.url)).isDirectory()) {
      return arquivosDe(caminho);
    }
    return nome.endsWith(".ts") ? [caminho] : [];
  });
}

const FONTES = arquivosDe("src").map((caminho) => ({
  caminho,
  fonte: semComentarios(ler(caminho)),
}));

/** Arquivos de `src/` em que o padrão aparece (depois de tirar os comentários). */
function ondeAparece(padrao: RegExp): string[] {
  return FONTES.filter(({ fonte }) => padrao.test(fonte))
    .map(({ caminho }) => caminho)
    .sort();
}

const MP_CONEXOES = "src/db/mp-conexoes.ts";

describe("CF. fronteira da conta a confirmar (PR A, etapa 5; PR B, etapa 2)", () => {
  it("CF1. nenhum arquivo de src/web/ importa valor de db/mp-conexoes.ts (import type é permitido)", () => {
    // Sentinela: a regra enxerga o `import type` que a tela já usa hoje.
    const comTipo = FONTES.filter(
      ({ caminho }) =>
        caminho.startsWith("src/web/") &&
        /import\s+type\b[^;]*mp-conexoes\.ts/.test(semComentarios(ler(caminho))),
    );
    expect(comTipo.map((f) => f.caminho)).toEqual(["src/web/rotas/pagamento.ts"]);

    const valores = FONTES.filter(({ caminho, fonte }) => {
      if (!caminho.startsWith("src/web/")) {
        return false;
      }
      // Import, export ... from e import() dinâmico que não são `import type`: contam como valor.
      const importacoes = [
        ...fonte.matchAll(
          /\b(import|export)\s+(type\s+)?([^;]*?)\s*from\s*["']([^"']*mp-conexoes\.ts)["']/g,
        ),
      ];
      const soEfeito = [...fonte.matchAll(/\bimport\s*["']([^"']*mp-conexoes\.ts)["']/g)];
      const dinamico = [...fonte.matchAll(/\bimport\(\s*["']([^"']*mp-conexoes\.ts)["']\s*\)/g)];
      const valor = importacoes.filter((m) => m[2] === undefined);
      return valor.length > 0 || soEfeito.length > 0 || dinamico.length > 0;
    });
    expect(valores.map((f) => f.caminho)).toEqual([]);
  });

  it("CF2. `conexoes.ligar(` não aparece em nenhum arquivo de src/ (ligação sem conferência é só dos testes)", () => {
    const padrao = /\bconexoes\.ligar\(/g;
    const contagens = FONTES.map(({ caminho, fonte }) => ({
      caminho,
      n: [...fonte.matchAll(padrao)].length,
    })).filter((c) => c.n > 0);
    expect(contagens).toEqual([]);
  });

  it("CF3. guardarAutorizada, confirmarAutorizada e descartarAutorizada só aparecem em online.ts (fora de mp-conexoes.ts); vencerAutorizada só em laco.ts", () => {
    for (const nome of ["guardarAutorizada", "confirmarAutorizada", "descartarAutorizada"]) {
      const achados = FONTES.filter(
        ({ caminho, fonte }) =>
          caminho !== MP_CONEXOES && new RegExp(`\\b${nome}\\??\\.?\\(`).test(fonte),
      ).map((f) => f.caminho);
      expect(achados, nome).toEqual(["src/pagamento/online.ts"]);
    }
    // `conexoes.vencerAutorizada(` no laço: sem `?.`, porque a função é obrigatória.
    const vencer = FONTES.filter(
      ({ caminho, fonte }) => caminho !== MP_CONEXOES && /\bvencerAutorizada\(/.test(fonte),
    ).map((f) => f.caminho);
    expect(vencer).toEqual(["src/pagamento/laco.ts"]);
  });

  it("CF4. `mp_autorizacoes` em código de src/ só em mp-conexoes.ts; em cifra.ts, só como nome de campo", () => {
    const achados = ondeAparece(/mp_autorizacoes/);
    expect(achados).toEqual(["src/db/mp-conexoes.ts", "src/seguranca/cifra.ts"]);
    const cifra = FONTES.find((f) => f.caminho === "src/seguranca/cifra.ts");
    const total = [...(cifra?.fonte ?? "").matchAll(/mp_autorizacoes/g)].length;
    const comoCampo = [...(cifra?.fonte ?? "").matchAll(/"mp_autorizacoes\./g)].length;
    expect(comoCampo).toBe(total);
  });

  it("CF5. fora de online.ts, só src/web/rotas/pagamento.ts chama autorizarLigacao, confirmarLigacao, descartarLigacao e .pendencia(, e chama as quatro", () => {
    const chamada = /\.(autorizarLigacao|confirmarLigacao|descartarLigacao|pendencia)\(/;
    const quem = FONTES.filter(
      ({ caminho, fonte }) => caminho !== "src/pagamento/online.ts" && chamada.test(fonte),
    ).map((f) => f.caminho);
    expect(quem).toEqual(["src/web/rotas/pagamento.ts"]);
    const rotas = FONTES.find((f) => f.caminho === "src/web/rotas/pagamento.ts");
    for (const nome of ["autorizarLigacao", "confirmarLigacao", "descartarLigacao", "pendencia"]) {
      expect(rotas?.fonte, nome).toMatch(new RegExp(`\\.${nome}\\(`));
    }
  });

  it("CF6. criarPagamentoOnline montado sobre dependências que lançam ao ser usadas: a fachada não expõe ligar, guardar, confirmar, concluirLigacao nem conexoes", () => {
    // Nenhuma dependência pode ser usada na montagem: se alguma for, o teste falha aqui.
    const morta = (nome: string): never => {
      throw new Error(`dependência usada na montagem: ${nome}`);
    };
    const falsa = <T>(nome: string): T =>
      new Proxy(() => morta(nome), {
        get: () => morta(nome),
        apply: () => morta(nome),
      }) as unknown as T;

    const online = criarPagamentoOnline({
      config: configDeTeste("producao"),
      urlBase: "https://painel.teste.exemplo",
      comEmpresa: falsa<ComEmpresa>("comEmpresa"),
      cofre: falsa<Cofre>("cofre"),
      executor: falsa<Executor>("executor"),
      provedor: mpFalsoDeProducao(),
      relogio: () => new Date(),
      log: logCapturado(),
    });

    const chaves = Object.keys(online);
    for (const proibido of [
      "ligar",
      "guardarAutorizada",
      "confirmarAutorizada",
      "concluirLigacao",
      "conexoes",
    ]) {
      expect(chaves).not.toContain(proibido);
    }
  });

  it("CF7. concluirLigacao não aparece em código de src/ (o comentário que cita o nome não conta)", () => {
    expect(ondeAparece(/\bconcluirLigacao\b/)).toEqual([]);
  });

  it("CF8. em src/, só src/web/rotas/pagamento.ts chama conferirSenhaDeNovo( (fora de senha-de-novo.ts), e a chamada vem antes de confirmarLigacao(", () => {
    const chamadas = ondeAparece(/\bconferirSenhaDeNovo\(/).filter(
      (caminho) => caminho !== "src/web/senha-de-novo.ts",
    );
    expect(chamadas).toEqual(["src/web/rotas/pagamento.ts"]);
    const rotas = FONTES.find((f) => f.caminho === "src/web/rotas/pagamento.ts")?.fonte ?? "";
    const antes = rotas.indexOf("conferirSenhaDeNovo(");
    const depois = rotas.indexOf("confirmarLigacao(");
    expect(antes).toBeGreaterThanOrEqual(0);
    expect(depois).toBeGreaterThan(antes);
  });

  it("AV-F5. em src/web/, contaParaAviso só aparece em servidor.ts (o aviso lê a conta pela montagem, não pela rota)", () => {
    const quem = FONTES.filter((f) => f.caminho.startsWith("src/web/"))
      .filter((f) => f.fonte.includes("contaParaAviso"))
      .map((f) => f.caminho);
    expect(quem).toEqual(["src/web/servidor.ts"]);
  });
});
