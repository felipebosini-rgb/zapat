import type { LightMyRequestResponse } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cancelar } from "../src/db/agenda.ts";
import { ErroPlataforma, type Plataforma } from "../src/db/plataforma.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { criarLimiteIp } from "../src/web/limite-ip.ts";
import {
  type Ambiente,
  abrirAmbiente,
  comoDonoAtor,
  decifradoDeTeste,
  diaDeHoje,
  fecharAmbiente,
  inserirAgendamento,
  inserirBloqueio,
  limparTudo,
  semearEmpresa,
  semearProfissional,
  semearServico,
  sp,
} from "./ajudantes/agenda.ts";
import { plataformaDe, semearLink } from "./ajudantes/link.ts";
import { criarServidorDeTeste, obter, type ServidorDeTeste } from "./ajudantes/web.ts";

/**
 * R12 (o link mostra só livre e indisponível): varredura de marcadores em TODAS as respostas do
 * link (corpo, cabeçalhos e log), e a prova de que compromisso pessoal e agendamento no mesmo
 * horário dão a mesma resposta, byte a byte.
 */

const M = {
  tituloBloqueio: "SEGREDO-TITULO-7f3a",
  descricaoBloqueio: "SEGREDO-DESCRICAO-BLOQUEIO-91c2",
  cliente: "SEGREDO-CLIENTE-b84d",
  observacao: "SEGREDO-OBSERVACAO-33e0",
  motivo: "SEGREDO-MOTIVO-CANCELAMENTO-5a17",
  descricaoServico: "SEGREDO-DESCRICAO-SERVICO-c6f9",
  endereco: "SEGREDO-ENDERECO-RUA-2d8e",
  servicoInativo: "SEGREDO-SERVICO-INATIVO-4b61",
  profissionalInativo: "SEGREDO-PROFISSIONAL-INATIVO-e07a",
  empresaB: "SEGREDO-EMPRESA-B-8f52",
  servicoB: "SEGREDO-SERVICO-B-1a9c",
  profissionalB: "SEGREDO-PROFISSIONAL-B-d435",
  clienteB: "SEGREDO-CLIENTE-B-67be",
  tituloB: "SEGREDO-TITULO-B-0c3d",
} as const;
const MARCADORES: readonly string[] = Object.values(M);

let a: Ambiente;
let plat: Plataforma;
let s: ServidorDeTeste;

beforeAll(async () => {
  a = await abrirAmbiente();
  plat = plataformaDe(a);
  s = await criarServidorDeTeste({
    plataforma: plat,
    limiteLink: criarLimiteIp({ maximo: 1_000_000 }),
  });
});
afterAll(async () => {
  await s.fechar();
  await fecharAmbiente(a);
});
beforeEach(async () => {
  await limparTudo(a);
  s.logs.linhas.length = 0;
});

/** Tudo o que uma resposta mostra a quem a recebe: linha de status, cabeçalhos e corpo. */
function tudoDaResposta(r: LightMyRequestResponse): string {
  return `${r.statusCode}\n${JSON.stringify(r.headers)}\n${r.body}`;
}

/**
 * Nenhum marcador, em nenhuma caixa, no texto. `permitidos` são os que a página mostra de
 * propósito (só o nome, o serviço e o profissional da própria empresa B ao varrer a página dela).
 */
function semMarcadores(texto: string, onde: string, permitidos: readonly string[] = []): void {
  const livres = permitidos.map((p) => p.toLowerCase());
  const achados = (texto.match(/segredo-[a-z0-9-]+/gi) ?? []).filter(
    (x) => !livres.includes(x.toLowerCase()),
  );
  expect(achados, onde).toEqual([]);
  for (const m of MARCADORES) {
    if (!livres.includes(m.toLowerCase())) {
      expect(texto.toLowerCase(), `${onde}: ${m}`).not.toContain(m.toLowerCase());
    }
  }
}

interface Mundo {
  readonly empresa: EmpresaId;
  readonly codigo: string;
  readonly servico: string;
  readonly servicoInativo: string;
  readonly profissional: string;
  readonly profissionalInativo: string;
  readonly empresaB: EmpresaId;
  readonly codigoB: string;
  readonly servicoB: string;
  readonly profissionalB: string;
  readonly dia: string;
}

/** Empresa A (a do link) cheia de marcadores, mais a empresa B com os dela. */
async function semearMundo(): Promise<Mundo> {
  const dia = diaDeHoje(3);
  const empresa = await semearEmpresa(a, { nome: "Salão da Ju" });
  await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
    c.query("UPDATE public.empresas SET endereco = $1 WHERE id = $2", [M.endereco, empresa]),
  );
  const servico = await semearServico(a, empresa, { nome: "Corte", duracaoMin: 30 });
  await comoDonoAtor(a.dono, empresa, a.ator, (c) =>
    c.query("UPDATE public.servicos SET descricao = $1 WHERE id = $2", [
      M.descricaoServico,
      servico,
    ]),
  );
  const servicoInativo = await semearServico(a, empresa, { nome: M.servicoInativo, ativo: false });
  const profissional = await semearProfissional(a, empresa, {
    nome: "Ju",
    servicos: [servico, servicoInativo],
  });
  const profissionalInativo = await semearProfissional(a, empresa, {
    nome: M.profissionalInativo,
    ativo: false,
    servicos: [servico],
  });
  // Bloqueio com título e descrição.
  await inserirBloqueio(a, {
    empresa,
    profissional,
    inicio: sp(dia, "14:00"),
    fim: sp(dia, "15:00"),
    titulo: M.tituloBloqueio,
    descricao: M.descricaoBloqueio,
  });
  // Agendamento com cliente e observação.
  await inserirAgendamento(a, {
    empresa,
    profissional,
    servico,
    inicio: sp(dia, "10:00"),
    fim: sp(dia, "10:30"),
    cliente: M.cliente,
    observacao: M.observacao,
  });
  // Agendamento cancelado, com motivo.
  const cancelado = await inserirAgendamento(a, {
    empresa,
    profissional,
    servico,
    inicio: sp(dia, "16:00"),
    fim: sp(dia, "16:30"),
    cliente: M.cliente,
    observacao: M.observacao,
  });
  expect(await cancelar(empresa, a.ator, cancelado, M.motivo)).toBe("ok");
  const codigo = await semearLink(a.dono, empresa);

  const empresaB = await semearEmpresa(a, { nome: M.empresaB });
  await comoDonoAtor(a.dono, empresaB, a.ator, (c) =>
    c.query("UPDATE public.empresas SET endereco = $1 WHERE id = $2", [M.endereco, empresaB]),
  );
  const servicoB = await semearServico(a, empresaB, { nome: M.servicoB });
  const profissionalB = await semearProfissional(a, empresaB, {
    nome: M.profissionalB,
    servicos: [servicoB],
  });
  await inserirAgendamento(a, {
    empresa: empresaB,
    profissional: profissionalB,
    servico: servicoB,
    inicio: sp(dia, "11:00"),
    fim: sp(dia, "11:30"),
    cliente: M.clienteB,
  });
  await inserirBloqueio(a, {
    empresa: empresaB,
    profissional: profissionalB,
    inicio: sp(dia, "15:00"),
    fim: sp(dia, "16:00"),
    titulo: M.tituloB,
  });
  const codigoB = await semearLink(a.dono, empresaB);
  return {
    empresa,
    codigo,
    servico,
    servicoInativo,
    profissional,
    profissionalInativo,
    empresaB,
    codigoB,
    servicoB,
    profissionalB,
    dia,
  };
}

/** Quantos marcadores existem de verdade no banco (a varredura não pode ser vazia por engano). */
async function marcadoresNoBanco(m: Mundo): Promise<Set<string>> {
  const achados = new Set<string>();
  for (const empresa of [m.empresa, m.empresaB]) {
    await comoDonoAtor(a.dono, empresa, a.ator, async (c) => {
      for (const marcador of MARCADORES) {
        const { rowCount } = await c.query(
          `SELECT 1 FROM (
             SELECT endereco AS t FROM public.empresas
             UNION ALL SELECT nome FROM public.empresas
             UNION ALL SELECT descricao FROM public.servicos
             UNION ALL SELECT nome FROM public.servicos
             UNION ALL SELECT nome FROM public.profissionais
             UNION ALL SELECT titulo FROM public.bloqueios
             UNION ALL SELECT descricao FROM public.bloqueios) x
            WHERE x.t = $1 LIMIT 1`,
          [marcador],
        );
        if (rowCount) {
          achados.add(marcador);
        }
      }
      // Cliente, observação e motivo ficam cifrados (bytea): lidos à parte e decifrados.
      const { rows } = await c.query<{
        cliente_nome: Buffer;
        observacao: Buffer | null;
        motivo_cancelamento: Buffer | null;
      }>("SELECT cliente_nome, observacao, motivo_cancelamento FROM public.agendamentos");
      for (const l of rows) {
        const textos = [
          decifradoDeTeste(empresa, "agendamentos.cliente_nome", l.cliente_nome),
          l.observacao === null
            ? null
            : decifradoDeTeste(empresa, "agendamentos.observacao", l.observacao),
          l.motivo_cancelamento === null
            ? null
            : decifradoDeTeste(empresa, "agendamentos.motivo_cancelamento", l.motivo_cancelamento),
        ];
        for (const t of textos) {
          if (t !== null && MARCADORES.includes(t)) {
            achados.add(t);
          }
        }
      }
    });
  }
  return achados;
}

/** Todos os endereços do link de A: base, serviços, profissionais, semanas, 60 dias e parâmetros ruins. */
function enderecosDe(m: Mundo, codigo: string, servico: string, profissional: string): string[] {
  const base = `/agendar/${codigo}`;
  const escolha = `servico=${servico}&profissional=${profissional}`;
  const enderecos = [
    base,
    `${base}?servico=${servico}`,
    `${base}?${escolha}`,
    `${base}?servico=${m.servicoInativo}`,
    `${base}?servico=${m.servicoB}`,
    `${base}?servico=${servico}&profissional=${m.profissionalInativo}`,
    `${base}?servico=${servico}&profissional=${m.profissionalB}`,
    `${base}?servico=${m.servicoB}&profissional=${m.profissionalB}&dia=${m.dia}`,
    `${base}?${escolha}&dia=2020-01-01`,
    `${base}?${escolha}&dia=lixo&semana=abc`,
    `${base}?${escolha}&semana=99`,
    `${base}?${escolha}&semana=-1`,
    `${base}?${escolha}&ignorar=${servico}&agora=2020-01-01T00:00:00Z&passo=1&duracao=5`,
    `${base}?${escolha}&dia=${m.dia}&ignorar=00000000-0000-7000-8000-000000000000`,
    `${base}?servico=${servico}&servico=${m.servicoB}`,
    `${base}?x=${"A".repeat(2000)}`,
    `${base}?servico=%00%0d%0a&dia=%27%22%3Cscript%3E`,
    // 404: código que não existe, malformado, com caminho a mais.
    "/agendar/AAAAAAAAAAAAAAAAAAAAAA",
    "/agendar/curto",
    `${base}/x`,
    "/agendar/",
  ];
  for (let n = 0; n <= 8; n++) {
    enderecos.push(`${base}?${escolha}&semana=${n}`);
  }
  for (let i = 0; i < 61; i++) {
    enderecos.push(`${base}?${escolha}&dia=${diaDeHoje(i)}`);
  }
  return enderecos;
}

describe("R12. varredura de marcadores no link", () => {
  it("controle: a varredura enxerga um marcador, em qualquer caixa e em qualquer parte", () => {
    expect(() => semMarcadores("<p>SEGREDO-TITULO-7f3a</p>", "controle")).toThrow();
    expect(() => semMarcadores('{"x-teste":"segredo-titulo-7f3a"}', "controle")).toThrow();
    expect(() => semMarcadores("segredo-qualquer-coisa-123", "controle")).toThrow();
    expect(() => semMarcadores("<p>Salão da Ju</p>", "controle")).not.toThrow();
    expect(() => semMarcadores(`<p>${M.empresaB}</p>`, "controle", [M.empresaB])).not.toThrow();
  });

  it("os marcadores existem no banco (a varredura não é vazia)", async () => {
    const m = await semearMundo();
    const achados = await marcadoresNoBanco(m);
    expect([...achados].sort()).toEqual([...MARCADORES].sort());
  });

  it("nenhuma resposta do link (200, 404, 429, 500), em corpo, cabeçalho ou log, traz marcador", async () => {
    const m = await semearMundo();
    let respostas = 0;
    const varrer = async (
      codigo: string,
      servico: string,
      profissional: string,
      permitidos: readonly string[] = [],
    ) => {
      const todos = enderecosDe(m, codigo, servico, profissional);
      // Em grupos de 6 pedidos ao mesmo tempo: a grade do dia leva cerca de meio segundo no banco.
      for (let i = 0; i < todos.length; i += 6) {
        await Promise.all(
          todos.slice(i, i + 6).map(async (endereco) => {
            const r = await obter(s, endereco);
            semMarcadores(tudoDaResposta(r), endereco, permitidos);
            respostas++;
          }),
        );
      }
    };
    await varrer(m.codigo, m.servico, m.profissional);

    // A página de A mostra o que deve (o nome do negócio e o serviço): a varredura vê página de verdade.
    const pagina = await obter(
      s,
      `/agendar/${m.codigo}?servico=${m.servico}&profissional=${m.profissional}&dia=${m.dia}`,
    );
    expect(pagina.statusCode).toBe(200);
    expect(pagina.body).toContain("Salão da Ju");
    expect(pagina.body).toContain("Corte");
    expect(pagina.body).toContain("indisponível");

    // O mesmo vale do outro lado: a página de B não traz os marcadores de A. Os únicos marcadores
    // que ela mostra são o nome, o serviço e o profissional da própria B (nome visível de B).
    await varrer(m.codigoB, m.servicoB, m.profissionalB, [M.empresaB, M.servicoB, M.profissionalB]);

    // 429: servidor com limite de 1 pedido.
    const limitado = await criarServidorDeTeste({
      plataforma: plat,
      limiteLink: criarLimiteIp({ maximo: 1 }),
    });
    try {
      const ok = await obter(limitado, `/agendar/${m.codigo}`);
      expect(ok.statusCode).toBe(200);
      const bloqueada = await obter(limitado, `/agendar/${m.codigo}?servico=${m.servico}`);
      expect(bloqueada.statusCode).toBe(429);
      expect(bloqueada.headers["retry-after"]).toBeDefined();
      semMarcadores(tudoDaResposta(bloqueada), "429");
      semMarcadores(limitado.logs.texto(), "log do 429");
      respostas++;
    } finally {
      await limitado.fechar();
    }

    // 500 provocado: a plataforma falha com uma mensagem cheia de marcadores (como um erro do
    // banco com DETAIL). A página é genérica e o log leva só o tipo do erro.
    const quebrada = new Proxy(plat, {
      get(alvo, nome, receptor) {
        if (nome === "empresaDoLink") {
          return async () => {
            const erro = new ErroPlataforma(
              `falhou: ${MARCADORES.join(" ")} Key (cliente_nome)=(${M.cliente})`,
            ) as ErroPlataforma & { code: string; detail: string };
            erro.code = "XX000";
            erro.detail = MARCADORES.join(" ");
            throw erro;
          };
        }
        return Reflect.get(alvo, nome, receptor) as unknown;
      },
    });
    const comErro = await criarServidorDeTeste({
      plataforma: quebrada,
      limiteLink: criarLimiteIp({ maximo: 1_000_000 }),
    });
    try {
      const r = await obter(comErro, `/agendar/${m.codigo}?servico=${m.servico}`);
      expect(r.statusCode).toBe(500);
      expect(r.body).toContain("Algo deu errado");
      semMarcadores(tudoDaResposta(r), "500");
      const log = comErro.logs.texto();
      expect(log).toContain("erro no link público");
      expect(log).toContain("XX000");
      semMarcadores(log, "log do 500");
      expect(log).not.toContain(m.codigo);
      respostas++;
    } finally {
      await comErro.fechar();
    }

    // Quantidade de respostas varridas (21 + 9 + 61 por empresa, mais 429 e 500).
    expect(respostas).toBeGreaterThan(150);
    // O log do servidor principal também não tem marcador (nem o código).
    semMarcadores(s.logs.texto(), "log");
    expect(s.logs.texto()).not.toContain(m.codigo);
  }, 180_000);

  it("a página de A nunca traz endereço, descrição, cliente, título nem motivo, nem o nome de B", async () => {
    const m = await semearMundo();
    const pagina = await obter(
      s,
      `/agendar/${m.codigo}?servico=${m.servico}&profissional=${m.profissional}&dia=${m.dia}`,
    );
    for (const proibido of [
      M.endereco,
      M.descricaoServico,
      M.cliente,
      M.observacao,
      M.motivo,
      M.tituloBloqueio,
      M.descricaoBloqueio,
      M.empresaB,
      M.profissionalB,
      M.servicoInativo,
      M.profissionalInativo,
    ]) {
      expect(tudoDaResposta(pagina)).not.toContain(proibido);
    }
    // A grade só diz livre ou indisponível, sem distinguir o motivo.
    const estados = [...pagina.body.matchAll(/pn-pub-estado">([^<]+)</g)].map((x) => x[1]);
    expect(new Set(estados)).toEqual(new Set(["livre", "indisponível"]));
  });

  it("agendamento cancelado libera o horário e não deixa rastro do motivo", async () => {
    const m = await semearMundo();
    const pagina = await obter(
      s,
      `/agendar/${m.codigo}?servico=${m.servico}&profissional=${m.profissional}&dia=${m.dia}`,
    );
    expect(pagina.body).toMatch(/pn-pub-h livre"><span class="pn-hora">16:00</);
    semMarcadores(tudoDaResposta(pagina), "cancelado");
  });
});

describe("R12. compromisso pessoal e agendamento no mesmo horário: resposta idêntica", () => {
  it("troca o bloqueio por um agendamento no mesmo horário e a resposta é a mesma, byte a byte", async () => {
    const empresa = await semearEmpresa(a, { nome: "Salão da Ju" });
    const servico = await semearServico(a, empresa, { nome: "Corte", duracaoMin: 30 });
    const profissional = await semearProfissional(a, empresa, { nome: "Ju", servicos: [servico] });
    const codigo = await semearLink(a.dono, empresa);
    const dia = diaDeHoje(3);
    const enderecos = [
      `/agendar/${codigo}?servico=${servico}&profissional=${profissional}&dia=${dia}`,
      `/agendar/${codigo}?servico=${servico}&profissional=${profissional}`,
      `/agendar/${codigo}`,
    ];
    const ler = async () => {
      const saida: ReturnType<typeof comparavel>[] = [];
      for (const e of enderecos) {
        saida.push(comparavel(await obter(s, e)));
      }
      return saida;
    };

    const idBloqueio = await inserirBloqueio(a, {
      empresa,
      profissional,
      inicio: sp(dia, "10:00"),
      fim: sp(dia, "11:00"),
      titulo: "Dentista",
      descricao: "Consulta",
    });
    const comBloqueio = await ler();
    expect(comBloqueio[0]?.corpo).toMatch(/pn-pub-h indisponivel"><span class="pn-hora">10:00</);

    await a.comEmpresa(
      empresa,
      (tx) => tx.query("DELETE FROM public.bloqueios WHERE id = $1", [idBloqueio]),
      { atorId: a.ator },
    );
    expect((await ler())[0]?.corpo).toMatch(/pn-pub-h livre"><span class="pn-hora">10:00</);

    await inserirAgendamento(a, {
      empresa,
      profissional,
      servico,
      inicio: sp(dia, "10:00"),
      fim: sp(dia, "11:00"),
      cliente: "Fulana de Tal",
      observacao: "Alergia a amônia",
    });
    const comAgendamento = await ler();
    expect(comAgendamento).toEqual(comBloqueio);
    // Byte a byte: o corpo é o mesmo texto, com o mesmo tamanho.
    for (const [i, x] of comAgendamento.entries()) {
      expect(Buffer.from(x.corpo).equals(Buffer.from(comBloqueio[i]?.corpo ?? ""))).toBe(true);
    }
  });

  it("compromisso de dia inteiro, agendamento e pausa: a grade só tem livre e indisponível", async () => {
    const empresa = await semearEmpresa(a);
    const servico = await semearServico(a, empresa, { duracaoMin: 30 });
    const profissional = await semearProfissional(a, empresa, { servicos: [servico] });
    const codigo = await semearLink(a.dono, empresa);
    const dia = diaDeHoje(4);
    await inserirBloqueio(a, {
      empresa,
      profissional,
      inicio: sp(dia, "00:00"),
      fim: sp(diaDeHoje(5), "00:00"),
      titulo: "Folga",
    });
    const r = await obter(
      s,
      `/agendar/${codigo}?servico=${servico}&profissional=${profissional}&dia=${dia}`,
    );
    const estados = [...r.body.matchAll(/pn-pub-estado">([^<]+)</g)].map((x) => x[1]);
    expect(estados.length).toBeGreaterThan(0);
    expect(new Set(estados)).toEqual(new Set(["indisponível"]));
  });
});

function comparavel(r: LightMyRequestResponse) {
  const { date: _data, ...cabecalhos } = r.headers;
  return { status: r.statusCode, cabecalhos, corpo: r.body };
}
