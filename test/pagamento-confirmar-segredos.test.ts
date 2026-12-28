import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type CredencialMp, criarMpConexoes, type MpConexoes } from "../src/db/mp-conexoes.ts";
import { ErroPagamentos } from "../src/db/pagamentos.ts";
import type { ContaId } from "../src/dominio/conta-id.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { rotuloDaConta } from "../src/dominio/pagamento.ts";
import type { ProvedorPagamento } from "../src/pagamento/provedor.ts";
import {
  type Ambiente,
  abrirAmbiente,
  fecharAmbiente,
  limparTudo,
  semearEmpresa,
} from "./ajudantes/agenda.ts";
import {
  cofreDeTeste,
  credencialDeTeste,
  novaConta,
  recuarEspera,
  sessaoDeTeste,
} from "./ajudantes/mercado-pago-banco.ts";
import { donoQuery } from "./ajudantes/pagamento.ts";
import {
  falsoComEscolha,
  iniciarVolta,
  logCapturado,
  mpFalsoDeProducao,
  pagamentoOnlineDeTeste,
  pecasDePagamento,
  textoDoLog,
} from "./ajudantes/pagamento-online.ts";
import { varrerPlataforma } from "./ajudantes/plataforma.ts";

/**
 * Segredos da conta a confirmar (B2a, PR A, etapa 5): nenhum nome, apelido, e-mail, rótulo, código,
 * estado, chave ou verificador aparece no log, no erro, no banco (texto e hexadecimal) nem no schema
 * da plataforma, depois de um cenário com todas as saídas da conta a confirmar. Pela fachada, com o
 * Mercado Pago falso. Sem rede.
 */

let a: Ambiente;

beforeAll(async () => {
  a = await abrirAmbiente();
});
afterAll(async () => {
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
});

const NOME = "Zuleica Xerxes";
const APELIDO = "ZUXERXES77";
const EMAIL = "zuleica.xerxes@segredo.exemplo";
const CAMPOS_DE_LOG = ["empresaId", "codigo", "tarefa", "id"];

/** Como o texto aparece em `bytea` dentro de jsonb e em `::text` (hexadecimal, minúsculo). */
const hex = (s: string): string => Buffer.from(s).toString("hex");

/** O segredo aparece no texto, puro ou em hexadecimal? (a mensagem da falha não mostra o valor) */
function vaza(texto: string, segredo: string): boolean {
  return texto.includes(segredo) || texto.includes(hex(segredo));
}

interface Pessoa {
  readonly conta: ContaId;
  readonly sessao: Buffer;
}

interface Volta {
  readonly estado: string;
  readonly codigo: string;
}

function naoNulo<T>(valor: T | null | undefined): T {
  if (valor === null || valor === undefined) {
    throw new Error("valor nulo onde o teste espera um valor");
  }
  return valor;
}

async function pessoaNova(): Promise<Pessoa> {
  return { conta: await novaConta(a), sessao: sessaoDeTeste() };
}

describe("A19. nenhum segredo sai pelo log, pelo erro, pelo banco nem pela plataforma", () => {
  it("A19. um cenário de cada saída da conta a confirmar; depois, varredura de todas as superfícies", async () => {
    const mp = mpFalsoDeProducao();
    const escolha = falsoComEscolha(mp);
    /** Tudo que é segredo neste cenário: nome, apelido, e-mail, rótulos, códigos, estados, chaves, verificadores. */
    const segredos = new Set<string>([NOME, APELIDO, EMAIL]);
    // Os rótulos das contas com nome, ou só com apelido. O da conta confirmada passa de 33 bytes: o
    // CHECK de `mp_conexoes.rotulo` pede de 34 a 4096 bytes, e um texto menor não chegaria à varredura.
    const dadosDasContas = [
      { nome: NOME, apelido: APELIDO, email: EMAIL },
      { nome: NOME, apelido: null, email: EMAIL },
      { nome: NOME, apelido: null, email: null },
      { nome: null, apelido: APELIDO, email: EMAIL },
    ];
    for (const dados of dadosDasContas) {
      const rotulo = rotuloDaConta(dados);
      if (rotulo !== null) {
        segredos.add(rotulo);
      }
    }

    // O provedor que o teste vê: guarda o que o MP devolve (a chave não fica no controle do falso).
    const provedor: ProvedorPagamento = {
      ...escolha.provedor,
      async trocarCodigo(p, sinal) {
        segredos.add(p.codigo);
        segredos.add(p.verificador);
        const credencial = await escolha.provedor.trocarCodigo(p, sinal);
        segredos.add(credencial.acesso);
        segredos.add(credencial.renovacao);
        return credencial;
      },
    };
    const log = logCapturado();
    const online = pagamentoOnlineDeTeste(a, provedor, log);
    const cofre = cofreDeTeste(a);
    const mpDireto: MpConexoes = criarMpConexoes({ comEmpresa: a.comEmpresa, cofre });
    const e: EmpresaId = await semearEmpresa(a);

    const iniciar = async (p: Pessoa, mpUsuario: string): Promise<Volta> => {
      const volta = await iniciarVolta(online, escolha, e, {
        conta: p.conta,
        sessao: p.sessao,
        mpUsuario,
      });
      segredos.add(volta.estado);
      segredos.add(volta.codigo);
      return volta;
    };
    const autorizar = (p: Pessoa, volta: Volta): Promise<string> =>
      online.autorizarLigacao(e, {
        contaId: p.conta,
        sessaoHash: p.sessao,
        estado: volta.estado,
        codigo: volta.codigo,
      });
    const pedidoDe = async (p: Pessoa): Promise<string> =>
      naoNulo(await online.pendencia(e, { contaId: p.conta, sessaoHash: p.sessao })).pedido;
    const confirmar = (p: Pessoa, pedido: string) =>
      online.confirmarLigacao(e, { contaId: p.conta, sessaoHash: p.sessao, pedido });
    const descartar = (p: Pessoa, pedido: string) =>
      online.descartarLigacao(e, { contaId: p.conta, sessaoHash: p.sessao, pedido });
    const linhaDe = async (pedido: string) =>
      naoNulo(
        (
          await donoQuery<{ desfecho: string | null; com_chave: boolean }>(
            a,
            "SELECT desfecho, acesso IS NOT NULL AS com_chave FROM public.mp_autorizacoes WHERE id = $1",
            [pedido],
            e,
          )
        )[0],
      );

    // 1. Autorizar com nome, apelido e e-mail (a espera da Ana).
    mp.controle.definirConta("111", { nome: NOME, apelido: APELIDO, email: EMAIL });
    const ana = await pessoaNova();
    expect(await autorizar(ana, await iniciar(ana, "111"))).toBe("autorizada");
    const pedidoAna = await pedidoDe(ana);

    // 2. Substituir: a Bia (conta com nome) troca a espera da Ana.
    mp.controle.definirConta("222", { nome: NOME, email: EMAIL });
    const bia = await pessoaNova();
    const voltaBia = await iniciar(bia, "222");
    expect(await autorizar(bia, voltaBia)).toBe("autorizada");
    expect((await linhaDe(pedidoAna)).com_chave).toBe(false);

    // 3. Volta repetida com a espera viva: autorizada de novo, sem trocar o código.
    expect(await autorizar(bia, voltaBia)).toBe("autorizada");

    // 4. Confirmar, e confirmar de novo.
    const pedidoBia = await pedidoDe(bia);
    expect(await confirmar(bia, pedidoBia)).toBe("ligada");
    expect(await confirmar(bia, pedidoBia)).toBe("ja_confirmada");

    // 5. Nome indisponível: a Caio segue sem rótulo.
    mp.controle.falhaDaConta = "sem_rede";
    const caio = await pessoaNova();
    expect(await autorizar(caio, await iniciar(caio, "333"))).toBe("autorizada");
    mp.controle.falhaDaConta = null;
    const pedidoCaio = await pedidoDe(caio);

    // 6. Conta diferente: o MP informa outro número; nada é guardado e a espera da Caio segue.
    mp.controle.outroIdDaConta = "999";
    mp.controle.definirConta("444", { nome: NOME });
    const dani = await pessoaNova();
    expect(await autorizar(dani, await iniciar(dani, "444"))).toBe("falhou");
    mp.controle.outroIdDaConta = null;
    expect((await linhaDe(pedidoCaio)).com_chave).toBe(true);

    // 7. Troca recusada: o código não confere com o desafio.
    const edu = await pessoaNova();
    const voltaRecusada = await iniciar(edu, "555");
    expect(await autorizar(edu, { ...voltaRecusada, codigo: "falso-codigo-inexistente" })).toBe(
      "falhou",
    );

    // 8. Confirmar vencida: o prazo da Caio acaba antes.
    await recuarEspera(a, e, pedidoCaio, 960);
    expect(await confirmar(caio, pedidoCaio)).toBe("expirada");

    // 9. Descartar a espera da Dani (a volta dela, de novo, com a conta certa).
    mp.controle.definirConta("444", { nome: NOME });
    expect(await autorizar(dani, await iniciar(dani, "444"))).toBe("autorizada");
    const pedidoDani = await pedidoDe(dani);
    expect(await descartar(dani, pedidoDani)).toBe(true);

    // 10. Vencer pelo laço: a espera da Edu, com nome só pelo apelido e e-mail.
    mp.controle.definirConta("555", { apelido: APELIDO, email: EMAIL });
    expect(await autorizar(edu, await iniciar(edu, "555"))).toBe("autorizada");
    const pedidoEdu = await pedidoDe(edu);
    await recuarEspera(a, e, pedidoEdu, 960);
    const pecas = pecasDePagamento(a, provedor, log);
    expect(await pecas.laco.rodadaLiberar()).toBe(0);
    expect(await linhaDe(pedidoEdu)).toEqual({ desfecho: "vencida", com_chave: false });

    // 11. Ligar direto (concluirLigacao): a conta 666 vira a ligada, pelo caminho de hoje.
    mp.controle.definirConta("666", { nome: NOME });
    const fabio = await pessoaNova();
    const voltaFabio = await iniciar(fabio, "666");
    expect(
      await online.concluirLigacao(e, {
        contaId: fabio.conta,
        sessaoHash: fabio.sessao,
        estado: voltaFabio.estado,
        codigo: voltaFabio.codigo,
      }),
    ).toBe("ligada");

    // 12. Erro de banco provocado: a validade não cabe em integer. O erro é guardado para a varredura.
    const gil = await pessoaNova();
    const { estado: estadoGil } = await mpDireto.iniciarAutorizacao(e, {
      contaId: gil.conta,
      sessaoHash: gil.sessao,
    });
    await mpDireto.consumirAutorizacao(e, {
      contaId: gil.conta,
      sessaoHash: gil.sessao,
      estado: estadoGil,
    });
    segredos.add(estadoGil);
    const credencialGil: CredencialMp = credencialDeTeste({
      mpUsuario: "777",
      expiraEmSegundos: 3_000_000_000,
    });
    segredos.add(credencialGil.acesso);
    segredos.add(credencialGil.renovacao);
    const erro = await mpDireto
      .guardarAutorizada(e, {
        contaId: gil.conta,
        sessaoHash: gil.sessao,
        estado: estadoGil,
        credencial: credencialGil,
        rotulo: NOME,
      })
      .then(
        () => null,
        (falha: unknown) => falha,
      );

    // Pré-condições: o cenário passou por cada saída e a varredura tem o que olhar.
    expect(log.linhas.some((l) => l.campos.codigo === "conta_diferente")).toBe(true);
    expect(erro).toBeInstanceOf(ErroPagamentos);
    expect((erro as ErroPagamentos).codigo).toBe("erro_interno");
    const comRotulo = await donoQuery<{ n: number }>(
      a,
      "SELECT count(*)::int AS n FROM public.mp_conexoes WHERE empresa_id = $1 AND rotulo IS NOT NULL",
      [e],
      e,
    );
    expect(naoNulo(comRotulo[0]).n).toBeGreaterThan(0);
    expect(segredos.size).toBeGreaterThan(20);

    // 1. O log: texto puro, nenhum campo fora dos quatro permitidos.
    const texto = textoDoLog(log.linhas);
    expect(/falso-(acesso|renovacao|codigo)/.test(texto)).toBe(false);
    for (const linha of log.linhas) {
      expect(Object.keys(linha.campos).every((campo) => CAMPOS_DE_LOG.includes(campo))).toBe(true);
    }
    for (const segredo of segredos) {
      expect(vaza(texto, segredo)).toBe(false);
    }

    // 2. O erro: a mensagem e o JSON, sem segredo.
    const textoDoErro = `${String(erro)}${JSON.stringify(erro)}`;
    for (const segredo of segredos) {
      expect(vaza(textoDoErro, segredo)).toBe(false);
    }

    // 3. A auditoria da empresa (antes e depois). Com o rótulo gravado, ela tem o que mostrar.
    const auditoria = await donoQuery<{
      tabela: string;
      antes: string | null;
      depois: string | null;
    }>(
      a,
      "SELECT tabela, antes::text AS antes, depois::text AS depois FROM public.auditoria WHERE empresa_id = $1",
      [e],
      e,
    );
    expect(auditoria.some((l) => l.tabela === "mp_conexoes")).toBe(true);
    expect(auditoria.filter((l) => l.tabela === "mp_autorizacoes")).toEqual([]);
    const textoDaAuditoria = auditoria.map((l) => `${l.antes ?? ""}\n${l.depois ?? ""}`).join("\n");
    for (const segredo of segredos) {
      expect(vaza(textoDaAuditoria, segredo)).toBe(false);
    }

    // 4. O schema da plataforma inteiro.
    for (const segredo of segredos) {
      expect(await varrerPlataforma(a.dono, segredo)).toEqual([]);
    }

    // 5. As tabelas da conta a confirmar e da conexão, como jsonb (texto e hexadecimal).
    const linhasAutorizacao = await donoQuery<{ t: string }>(
      a,
      "SELECT to_jsonb(m)::text AS t FROM public.mp_autorizacoes m WHERE empresa_id = $1",
      [e],
      e,
    );
    const linhasConexao = await donoQuery<{ t: string }>(
      a,
      "SELECT to_jsonb(m)::text AS t FROM public.mp_conexoes m WHERE empresa_id = $1",
      [e],
      e,
    );
    const textoDasTabelas = [...linhasAutorizacao, ...linhasConexao].map((l) => l.t).join("\n");
    for (const segredo of segredos) {
      expect(vaza(textoDasTabelas, segredo)).toBe(false);
    }
    // Nenhuma espera do cenário fica com chave no fim.
    expect(
      await donoQuery<{ n: number }>(
        a,
        "SELECT count(*)::int AS n FROM public.mp_autorizacoes WHERE empresa_id = $1 AND acesso IS NOT NULL",
        [e],
        e,
      ),
    ).toEqual([{ n: 0 }]);
  });
});
