import type { ContaId } from "../../src/dominio/conta-id.ts";
import type { EmpresaId } from "../../src/dominio/empresa-id.ts";
import type { Solicitante } from "../../src/dominio/financeiro.ts";
import { servicosDe } from "./financeiro.ts";
import {
  type AmbienteSecretariaWeb,
  abrirAmbienteSecretariaWeb,
  criarFuncionarioA,
  EMAIL_DONO_A,
  EMAIL_FUNCIONARIO_A,
  entrarComo,
  entrarComoAdminAtuando,
  fecharAmbienteSecretariaWeb,
  limparAmbienteSecretariaWeb,
  type MundoWeb,
  montarMundoWeb,
} from "./secretaria-web.ts";
import type { ServidorDeTeste } from "./web.ts";

/**
 * Ajudante dos testes das telas do financeiro (fatia 2.5b-1). Uma só importação para quem escreve
 * teste de tela: sobe o servidor do painel (secretária desligada, sem modelo) sobre o banco de
 * testes, com duas empresas (A: salão com serviço e profissional; B: oficina), o dono de cada uma,
 * e entrega os serviços do financeiro para semear e conferir.
 *
 * Uso típico (um arquivo de teste por tela):
 *
 *   let f: AmbienteFinanceiroWeb;
 *   beforeAll(async () => { f = await abrirAmbienteFinanceiroWeb(); });
 *   afterAll(async () => { await fecharAmbienteFinanceiroWeb(f); });
 *   beforeEach(async () => { await recomecarFinanceiroWeb(f); });
 *
 *   it("...", async () => {
 *     const s = await f.entrarComoDono();                       // navegador do dono da empresa A
 *     await f.fin.lancar(f.quem(), { ... });                    // semeia pelo serviço
 *     const r = await obter(s, "/painel/financeiro");
 *     expect(textoVisivel(r.body)).toContain("Em dezembro");
 *   });
 */

export { postarLogado } from "./acesso.ts";
export {
  auditoriaDe,
  diaDeHoje,
  donoDe,
  lancamentosDe,
  mesDe,
  semearAtendimento,
  semearCategoria,
  semearContaAvulsa,
  semearContaFixa,
  servicosDe,
} from "./financeiro.ts";
export {
  EMAIL_ADMIN,
  EMAIL_DONO_A,
  EMAIL_DONO_B,
  EMAIL_FUNCIONARIO_A,
  type MundoWeb,
} from "./secretaria-web.ts";
export { extrairCsrf, obter, postarForm } from "./web.ts";

export interface AmbienteFinanceiroWeb {
  /** O ambiente da secretária (servidor, banco como dono e como zapat_app). Veja `secretaria-web.ts`. */
  readonly w: AmbienteSecretariaWeb;
  /** Os serviços do financeiro sobre o pool do ambiente (o caminho da aplicação). */
  readonly fin: ReturnType<typeof servicosDe>["fin"];
  readonly cad: ReturnType<typeof servicosDe>["cad"];
  /** As duas empresas e os donos, refeitos a cada `recomecarFinanceiroWeb`. */
  mundo(): MundoWeb;
  /** Empresa A (o salão) e empresa B (a oficina). */
  empresaA(): EmpresaId;
  empresaB(): EmpresaId;
  /**
   * O dono da empresa A como o serviço o recebe, com a conta REAL dele (`autor_id` dos lançamentos
   * feitos pela tela é essa conta). Para semear dado como se a tela tivesse feito.
   */
  quem(): Solicitante;
  /** O dono da empresa B, com a conta real dele. */
  quemB(): Solicitante;
  /** Cenário da empresa A para `semearAtendimento(f.w.db, f.cenario())`. */
  cenario(): { empresa: EmpresaId; servico: string; profissional: string };
  /** Navegador novo, já entrado como dono da empresa A (ou outro e-mail do mundo). */
  entrarComoDono(email?: string): Promise<ServidorDeTeste>;
  /** Navegador novo, entrado como o funcionário da empresa A (a conta é criada na primeira vez). */
  entrarComoFuncionario(): Promise<ServidorDeTeste>;
  /** Navegador novo, entrado como administrador Axiordos atuando na empresa A (ou em `empresa`). */
  entrarComoAdmin(empresa?: EmpresaId): Promise<{ s: ServidorDeTeste; contaId: ContaId }>;
  /** Limpa o banco e remonta as duas empresas e os donos (use `recomecarFinanceiroWeb`). */
  recomecar(): Promise<void>;
}

/** Sobe o ambiente (uma vez por arquivo, em `beforeAll`). Chame `recomecarFinanceiroWeb` em `beforeEach`. */
export async function abrirAmbienteFinanceiroWeb(): Promise<AmbienteFinanceiroWeb> {
  const w = await abrirAmbienteSecretariaWeb({ ligada: false });
  const { fin, cad } = servicosDe(w.db);
  let mundo: MundoWeb | undefined;
  let funcionarioCriado = false;
  const exigirMundo = (): MundoWeb => {
    if (mundo === undefined) {
      throw new Error("chame recomecarFinanceiroWeb(f) no beforeEach antes de usar o ambiente");
    }
    return mundo;
  };
  const ambiente: AmbienteFinanceiroWeb = {
    w,
    fin,
    cad,
    mundo: exigirMundo,
    empresaA: () => exigirMundo().empA,
    empresaB: () => exigirMundo().empB,
    quem: () => ({
      contaId: exigirMundo().contaDonoA,
      papel: "dono",
      empresaId: exigirMundo().empA,
    }),
    quemB: () => ({
      contaId: exigirMundo().contaDonoB,
      papel: "dono",
      empresaId: exigirMundo().empB,
    }),
    cenario: () => {
      const m = exigirMundo().m;
      return { empresa: m.empresa, servico: m.servico, profissional: m.profissional };
    },
    entrarComoDono: (email = EMAIL_DONO_A) => entrarComo(w, email),
    async entrarComoFuncionario() {
      if (!funcionarioCriado) {
        await criarFuncionarioA(w, exigirMundo().empA);
        funcionarioCriado = true;
      }
      return entrarComo(w, EMAIL_FUNCIONARIO_A);
    },
    entrarComoAdmin: (empresa) => entrarComoAdminAtuando(w, empresa ?? exigirMundo().empA),
    async recomecar() {
      await limparAmbienteSecretariaWeb(w);
      mundo = await montarMundoWeb(w);
      funcionarioCriado = false;
    },
  };
  return ambiente;
}

/** Limpa o banco e remonta as duas empresas e os donos. Chame em `beforeEach`. */
export async function recomecarFinanceiroWeb(f: AmbienteFinanceiroWeb): Promise<void> {
  await f.recomecar();
}

export async function fecharAmbienteFinanceiroWeb(f: AmbienteFinanceiroWeb): Promise<void> {
  await fecharAmbienteSecretariaWeb(f.w);
}

// ---------------------------------------------------------------------------------------------
// Leitura do HTML das telas
// ---------------------------------------------------------------------------------------------

const BLOCOS =
  /<\/?(?:p|div|li|ul|ol|h[1-6]|label|br|tr|td|th|table|thead|tbody|tfoot|section|header|footer|main|nav|form|button|summary|details|legend|fieldset|option|select|dl|dt|dd|textarea|input)\b[^>]*>/gi;

/**
 * O texto que a pessoa lê na página: sem `<head>`, `<script>` e `<style>`, sem tags, com as 5
 * entidades de `escapar` (`&amp; &lt; &gt; &quot; &#39;`) de volta e os espaços recolhidos.
 * Tags de bloco (parágrafo, item, botão...) viram espaço; tags de texto (`span`, `strong`, `s`, `a`)
 * somem sem deixar espaço, então "R$ 80,00" dentro de um `<span>` não se separa da frase.
 */
export function textoVisivel(htmlTexto: string): string {
  const semCabeca = htmlTexto
    .replace(/<head\b[\s\S]*?<\/head>/gi, "")
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");
  return semCabeca
    .replace(BLOCOS, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function desescapar(valor: string): string {
  return valor
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

/** O atributo `value` do primeiro `<input name="nome">` da página (decodificado), ou `null`. */
export function valorDoCampo(htmlTexto: string, nome: string): string | null {
  for (const m of htmlTexto.matchAll(/<input\b[^>]*>/gi)) {
    const tag = m[0];
    if (new RegExp(`\\sname="${nome}"`).test(tag)) {
      const v = /\svalue="([^"]*)"/.exec(tag);
      return v?.[1] === undefined ? "" : desescapar(v[1]);
    }
  }
  return null;
}

/** O `value` do botão de opção marcado (`checked`) do grupo `nome`, ou `null`. */
export function opcaoMarcada(htmlTexto: string, nome: string): string | null {
  for (const m of htmlTexto.matchAll(/<input\b[^>]*type="radio"[^>]*>/gi)) {
    const tag = m[0];
    if (new RegExp(`\\sname="${nome}"`).test(tag) && /\schecked\b/.test(tag)) {
      const v = /\svalue="([^"]*)"/.exec(tag);
      return v?.[1] === undefined ? null : desescapar(v[1]);
    }
  }
  return null;
}

/** Os avisos da página (`ax-aviso ok` e `ax-aviso erro`), com o texto visível de cada um. */
export function avisosDe(htmlTexto: string): { classe: "ok" | "erro" | "alerta"; texto: string }[] {
  const achados: { classe: "ok" | "erro" | "alerta"; texto: string }[] = [];
  for (const m of htmlTexto.matchAll(/<div class="ax-aviso( ok| erro)?"[^>]*>([\s\S]*?)<\/div>/g)) {
    const classe = m[1] === " ok" ? "ok" : m[1] === " erro" ? "erro" : "alerta";
    achados.push({ classe, texto: textoVisivel(m[2] ?? "") });
  }
  return achados;
}

/**
 * Palavras que o dono nunca deve ler (contabilês e código interno). Procura em `texto` já sem tags
 * (`textoVisivel`): minúsculas, sem acentos, sem "cartao de debito/credito". Devolve o que achou
 * (ou `null`). O teste de fechamento (etapa 4) percorre todas as telas com isto.
 */
export function palavraProibidaEm(texto: string): string | null {
  const limpo = texto
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/cartao de debito/g, "")
    .replace(/cartao de credito/g, "");
  const proibidas: readonly RegExp[] = [
    /lancamento/,
    /estorno/,
    /categoria/,
    /debito/,
    /credito/,
    /competencia/,
    /conciliacao/,
    /plano de contas/,
    /\bdre\b/,
    /sem_acesso/,
    /erro_interno/,
    /ja_recebido/,
    /\b[a-z]+_[a-z_]+\b/,
  ];
  for (const p of proibidas) {
    const m = p.exec(limpo);
    if (m !== null) {
      return m[0];
    }
  }
  return null;
}
