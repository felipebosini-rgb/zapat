import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { lerConfigSecretaria } from "../src/config.ts";
import type { EmpresaId } from "../src/dominio/empresa-id.ts";
import { textoDoTeto } from "../src/dominio/modo-dono.ts";
import { microcentavosDeNano } from "../src/dominio/secretaria.ts";
import type { LacoDono } from "../src/modo-dono/laco-dono.ts";
import { custoNanoUsd } from "../src/secretaria/precos.ts";
import {
  AVISO_ADMIN,
  MENSAGEM_RESPONDENDO,
  NOTA_DO_SIM,
  TEXTO_LGPD_DONO,
} from "../src/web/rotas/secretaria-dono.ts";
import { formatarMicrocentavosEmReais, TEXTO_DESLIGADA } from "../src/web/secretaria-comum.ts";
import {
  contaComSenha,
  entrarComSucesso,
  novoNavegador,
  postarLogado,
} from "./ajudantes/acesso.ts";
import { comoDono } from "./ajudantes/banco.ts";
import { texto, USO_PEQUENO } from "./ajudantes/modelo-falso.ts";
import {
  type AmbienteDonoWeb,
  abrirAmbienteDonoWeb,
  fecharAmbienteDonoWeb,
  limparAmbienteDonoWeb,
} from "./ajudantes/modo-dono-web.ts";
import { MODELO_HAIKU } from "./ajudantes/secretaria.ts";
import {
  criarFuncionarioA,
  EMAIL_ADMIN,
  EMAIL_DONO_A,
  EMAIL_DONO_B,
  EMAIL_FUNCIONARIO_A,
  entrarComo,
  entrarComoAdminAtuando,
  type MundoWeb,
  montarMundoWeb,
} from "./ajudantes/secretaria-web.ts";
import { criarServidorDeTeste, obter, postarForm } from "./ajudantes/web.ts";

/**
 * Testes da tela "Falar como dono" (fatia 2.1b, PR C): acesso, mensagem, limites, escape, log,
 * teto visível e a conta da sessão. Só o modelo falso; nenhuma chamada à API real.
 */

const URL_DONO = "/painel/secretaria/dono";
const URL_MENSAGEM = "/painel/secretaria/dono/mensagem";
const URL_TESTAR = "/painel/secretaria/testar";
const CONFIG_OK = {
  nomeAtendente: "Ana",
  tom: "informal" as const,
  informarPrecos: true,
  informacoesNegocio: "Atendemos de segunda a sábado.",
};

let w: AmbienteDonoWeb;
let mundo: MundoWeb;

async function configurar(a: AmbienteDonoWeb, empresa: EmpresaId): Promise<void> {
  const r = await a.s.config.salvarConfigSecretaria(empresa, a.db.ator, CONFIG_OK);
  expect(r.ok).toBe(true);
}

/** Linhas de uma tabela da empresa, lidas com a RLS da empresa (o dono do banco também tem RLS). */
async function contar(
  a: AmbienteDonoWeb,
  empresa: EmpresaId,
  tabela: "conversas_dono" | "mensagens_dono",
): Promise<number> {
  return comoDono(a.db.dono, empresa, async (c) => {
    const { rows } = await c.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.${tabela}`,
    );
    return rows[0]?.n ?? -1;
  });
}

beforeAll(async () => {
  w = await abrirAmbienteDonoWeb();
});
afterAll(async () => {
  await fecharAmbienteDonoWeb(w);
});
beforeEach(async () => {
  await limparAmbienteDonoWeb(w);
  mundo = await montarMundoWeb(w);
});

describe("DC-W textos fixos da tela (escritos aqui, para a mudança de texto aparecer no teste)", () => {
  it("os quatro textos são os do plano", () => {
    expect(NOTA_DO_SIM).toBe(
      "As mudanças só são gravadas depois do seu sim. Preço, serviço, equipe, horário, endereço, desconto e textos também mudam por aqui, e dá para ligar ou desligar a secretária: cada mudança fica no histórico do painel e pode ser desfeita lá. Financeiro, lista de clientes e telefones autorizados ficam só no painel.",
    );
    expect(TEXTO_LGPD_DONO).toBe(
      "As mensagens desta conversa são enviadas ao Claude, da Anthropic, nos Estados Unidos, para gerar as respostas. Elas incluem dados da sua agenda e dos seus orçamentos.",
    );
    expect(AVISO_ADMIN).toBe("Você está falando como Administrador Axiordos nesta empresa");
    expect(MENSAGEM_RESPONDENDO).toBe(
      "A secretária ainda está respondendo à mensagem anterior. A sua mensagem foi guardada e será respondida em seguida.",
    );
  });
});

describe("DC-W tela Falar como dono: acesso, mensagem e limites", () => {
  it("DC-W1 funcionário não entra: 403 e sem o formulário", async () => {
    await criarFuncionarioA(w, mundo.empA);
    const f = await entrarComo(w, EMAIL_FUNCIONARIO_A);
    const r = await obter(f, URL_DONO);
    expect(r.statusCode).toBe(403);
    expect(r.body).not.toContain(`action="${URL_MENSAGEM}"`);
  });

  it("DC-W2 funcionário não escreve: 403, nenhum pedido ao modelo e nada gravado", async () => {
    await configurar(w, mundo.empA);
    await criarFuncionarioA(w, mundo.empA);
    const f = await entrarComo(w, EMAIL_FUNCIONARIO_A);
    const r = await postarLogado(f, URL_MENSAGEM, { texto: "oi" });
    expect(r.statusCode).toBe(403);
    expect(w.modelo().pedidos).toHaveLength(0);
    expect(await contar(w, mundo.empA, "conversas_dono")).toBe(0);
  });

  it("DC-W3 administrador sem empresa em atuação é mandado para /admin (GET e POST)", async () => {
    await contaComSenha(w.db.dono, { email: EMAIL_ADMIN, papel: "admin_axiordos", nome: "Admin" });
    const adm = await entrarComo(w, EMAIL_ADMIN);
    const g = await obter(adm, URL_DONO);
    expect(g.statusCode).toBe(303);
    expect(g.headers.location).toBe("/admin");
    const p = await postarLogado(adm, URL_MENSAGEM, { texto: "oi" });
    expect(p.statusCode).toBe(303);
    expect(p.headers.location).toBe("/admin");
  });

  it("DC-W4 sem sessão, o GET manda para /entrar", async () => {
    const anonimo = novoNavegador(w.servidor);
    const r = await obter(anonimo, URL_DONO);
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe("/entrar");
  });

  it("DC-W5 dono sem conversa: o texto da tela aparece, sem aviso de administrador e sem gravar nada", async () => {
    await configurar(w, mundo.empA);
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const r = await obter(dono, URL_DONO);
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain(NOTA_DO_SIM);
    expect(r.body).toContain(TEXTO_LGPD_DONO);
    expect(r.body).toContain("Escreva como faria no WhatsApp");
    expect(r.body).not.toContain(AVISO_ADMIN);
    expect(await contar(w, mundo.empA, "conversas_dono")).toBe(0);
  });

  it("DC-W6 dono escreve e vê a resposta depois do redirecionamento; o modelo recebe 1 pedido", async () => {
    await configurar(w, mundo.empA);
    const dono = await entrarComo(w, EMAIL_DONO_A);
    w.usar([texto("Olá!")]);
    const p = await postarLogado(dono, URL_MENSAGEM, { texto: "oi" });
    expect(p.statusCode).toBe(303);
    expect(p.headers.location).toBe(URL_DONO);
    const g = await obter(dono, URL_DONO);
    expect(g.body).toContain("<p>oi</p>");
    expect(g.body).toContain("<p>Olá!</p>");
    // Quem escreveu: "Você" no balão do dono e o nome da atendente no da secretária.
    expect(g.body).toMatch(
      /<li class="pn-balao dono"><span class="pn-balao-autor">Você<\/span><p>oi<\/p><\/li>/,
    );
    expect(g.body).toMatch(
      /<li class="pn-balao secretaria"><span class="pn-balao-autor">Ana<\/span><p>Olá!<\/p><\/li>/,
    );
    expect(w.modelo().pedidos).toHaveLength(1);
  });

  it("DC-W7 para o dono (sem administrar) o GET não mostra custo nem tokens", async () => {
    await configurar(w, mundo.empA);
    const dono = await entrarComo(w, EMAIL_DONO_A);
    w.usar([texto("Olá!")]);
    await postarLogado(dono, URL_MENSAGEM, { texto: "oi" });
    const g = await obter(dono, URL_DONO);
    expect(g.body).not.toContain("Custo desta conversa");
    expect(g.body).not.toContain("Tokens de entrada");
    expect(g.body).not.toContain("R$");
  });

  it("DC-W8 administrador atuando vê o custo com a conta rodada pelo código", async () => {
    await configurar(w, mundo.empA);
    const adm = await entrarComoAdminAtuando(w, mundo.empA);
    w.usar([texto("Olá!", { uso: USO_PEQUENO })]);
    const p = await postarLogado(adm.s, URL_MENSAGEM, { texto: "oi" });
    expect(p.statusCode).toBe(303);
    const g = await obter(adm.s, URL_DONO);
    const custoEsperado = formatarMicrocentavosEmReais(
      microcentavosDeNano(custoNanoUsd(MODELO_HAIKU, USO_PEQUENO), 550),
    );
    expect(custoEsperado).toBe("R$ 0,0008");
    expect(g.body).toContain(AVISO_ADMIN);
    expect(g.body).toContain("Custo desta conversa (só para a Axiordos)");
    expect(g.body).toContain(MODELO_HAIKU);
    expect(g.body).toContain("Não subiu");
    expect(g.body).toMatch(/Chamadas ao modelo<\/dt><dd class="pn-hora">1<\/dd>/);
    expect(g.body).toMatch(/Tokens de entrada<\/dt><dd class="pn-hora">1000<\/dd>/);
    expect(g.body).toMatch(/Tokens de saída<\/dt><dd class="pn-hora">100<\/dd>/);
    // Cache lido e gravado são os tokens de cache (zero neste uso), e não a entrada.
    expect(g.body).toMatch(/Cache lido<\/dt><dd class="pn-hora">0<\/dd>/);
    expect(g.body).toMatch(/Cache gravado<\/dt><dd class="pn-hora">0<\/dd>/);
    expect(g.body).toContain(custoEsperado);
    expect(g.body).toMatch(/Alerta de custo<\/dt><dd>Não atingido<\/dd>/);
    expect(g.body).toMatch(/Teto de custo<\/dt><dd>Não atingido<\/dd>/);
  });

  it("DC-W9 cada conta tem a sua janela: o administrador não vê a conversa do dono", async () => {
    await configurar(w, mundo.empA);
    const dono = await entrarComo(w, EMAIL_DONO_A);
    w.usar([texto("Olá!")]);
    await postarLogado(dono, URL_MENSAGEM, { texto: "oi" });
    const adm = await entrarComoAdminAtuando(w, mundo.empA);
    const antes = await obter(adm.s, URL_DONO);
    expect(antes.body).not.toContain("<p>oi</p>");
    expect(antes.body).not.toContain("<p>Olá!</p>");
    expect(antes.body).not.toContain("Custo desta conversa");
    w.usar([texto("Tudo bem!")]);
    await postarLogado(adm.s, URL_MENSAGEM, { texto: "tudo bem?" });
    const depois = await obter(adm.s, URL_DONO);
    expect(depois.body).toContain("<p>Tudo bem!</p>");
    expect(depois.body).not.toContain("<p>Olá!</p>");
    const contas = await comoDono(w.db.dono, mundo.empA, async (c) => {
      const { rows } = await c.query<{ conta_id: string }>(
        "SELECT conta_id FROM public.conversas_dono ORDER BY conta_id",
      );
      return rows.map((r) => r.conta_id);
    });
    expect(contas.sort()).toEqual([mundo.contaDonoA, adm.contaId].sort());
  });

  it("DC-W10 o dono de outra empresa não vê a conversa da empresa A", async () => {
    await configurar(w, mundo.empA);
    await configurar(w, mundo.empB);
    const donoA = await entrarComo(w, EMAIL_DONO_A);
    w.usar([texto("Olá!")]);
    await postarLogado(donoA, URL_MENSAGEM, { texto: "oi" });
    const donoB = await entrarComo(w, EMAIL_DONO_B);
    const r = await obter(donoB, URL_DONO);
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toContain("<p>oi</p>");
    expect(r.body).not.toContain("<p>Olá!</p>");
  });

  it("DC-W11 POST sem _csrf: 403, nenhum pedido e nada gravado", async () => {
    await configurar(w, mundo.empA);
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const r = await postarForm(dono, URL_MENSAGEM, { texto: "oi" });
    expect(r.statusCode).toBe(403);
    expect(w.modelo().pedidos).toHaveLength(0);
    expect(await contar(w, mundo.empA, "conversas_dono")).toBe(0);
  });

  it("DC-W12 POST com Origin de outro site: 403 e nenhum pedido", async () => {
    await configurar(w, mundo.empA);
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const r = await postarLogado(
      dono,
      URL_MENSAGEM,
      { texto: "oi" },
      {
        origin: "https://outro-site.example",
      },
    );
    expect(r.statusCode).toBe(403);
    expect(w.modelo().pedidos).toHaveLength(0);
  });

  it("DC-W13 texto vazio ou só com espaços: 400 com a mensagem, sem pedido e sem mensagem gravada", async () => {
    await configurar(w, mundo.empA);
    const dono = await entrarComo(w, EMAIL_DONO_A);
    for (const vazio of ["", "   \n  "]) {
      const r = await postarLogado(dono, URL_MENSAGEM, { texto: vazio });
      expect(r.statusCode).toBe(400);
      expect(r.body).toContain("Escreva uma mensagem.");
    }
    expect(w.modelo().pedidos).toHaveLength(0);
    expect(await contar(w, mundo.empA, "mensagens_dono")).toBe(0);
  });

  it("DC-W14 4.000 letras passam; 4.001 dá 400 com o limite e devolve o texto", async () => {
    await configurar(w, mundo.empA);
    const dono = await entrarComo(w, EMAIL_DONO_A);
    w.usar([texto("ok")]);
    const ok = await postarLogado(dono, URL_MENSAGEM, { texto: "a".repeat(4000) });
    expect(ok.statusCode).toBe(303);
    const muitas = "b".repeat(4001);
    const r = await postarLogado(dono, URL_MENSAGEM, { texto: muitas });
    expect(r.statusCode).toBe(400);
    expect(r.body).toContain(`Use no máximo ${(4000).toLocaleString("pt-BR")} letras.`);
    expect(r.body).toContain(muitas);
    expect(w.modelo().pedidos).toHaveLength(1);
  });

  it("DC-W14b a quebra de linha do formulário conta como uma letra (\\r\\n vira \\n antes de contar)", async () => {
    await configurar(w, mundo.empA);
    const dono = await entrarComo(w, EMAIL_DONO_A);
    w.usar([texto("ok")]);
    // 3.998 letras + \r\n + d = 4.000 depois de normalizar: passa. Sem normalizar, seriam 4.001.
    const passa = await postarLogado(dono, URL_MENSAGEM, {
      texto: `${"c".repeat(3998)}\r\nd`,
    });
    expect(passa.statusCode).toBe(303);
    const nao = await postarLogado(dono, URL_MENSAGEM, {
      texto: `${"c".repeat(3998)}\r\ndd`,
    });
    expect(nao.statusCode).toBe(400);
    expect(nao.body).toContain(`Use no máximo ${(4000).toLocaleString("pt-BR")} letras.`);
    expect(w.modelo().pedidos).toHaveLength(1);
  });

  it("DC-W15 o texto do dono e a resposta do modelo saem escapados", async () => {
    await configurar(w, mundo.empA);
    const dono = await entrarComo(w, EMAIL_DONO_A);
    w.usar([texto("<b>oi</b>")]);
    await postarLogado(dono, URL_MENSAGEM, { texto: '<script>alert(1)</script> & "aspas"' });
    const g = await obter(dono, URL_DONO);
    expect(g.body).toContain("&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;aspas&quot;");
    expect(g.body).toContain("&lt;b&gt;oi&lt;/b&gt;");
    expect(g.body).not.toContain("<script>alert(1)");
    expect(g.body).not.toContain("<b>oi</b>");
  });

  it("DC-W18 empresa sem nome de atendente: GET e POST mandam para a configuração", async () => {
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const g = await obter(dono, URL_DONO);
    expect(g.statusCode).toBe(303);
    expect(g.headers.location).toBe("/painel/secretaria?aviso=configurar");
    const p = await postarLogado(dono, URL_MENSAGEM, { texto: "oi" });
    expect(p.statusCode).toBe(303);
    expect(p.headers.location).toBe("/painel/secretaria?aviso=configurar");
    expect(w.modelo().pedidos).toHaveLength(0);
  });

  it("DC-W19 empresa inativa: 503 com o texto fixo", async () => {
    await configurar(w, mundo.empA);
    await comoDono(w.db.dono, mundo.empA, (c) =>
      c.query("UPDATE public.empresas SET ativo = false WHERE id = $1", [mundo.empA]),
    );
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const r = await postarLogado(dono, URL_MENSAGEM, { texto: "oi" });
    expect(r.statusCode).toBe(503);
    expect(r.body).toContain("O Modo Dono não pode atender esta empresa agora.");
    expect(w.modelo().pedidos).toHaveLength(0);
  });

  it("DC-W22 os links 'Falar como dono' aparecem na configuração e no testar", async () => {
    await configurar(w, mundo.empA);
    const dono = await entrarComo(w, EMAIL_DONO_A);
    const a = await obter(dono, "/painel/secretaria");
    expect(a.body).toContain('href="/painel/secretaria/dono">Falar como dono</a>');
    const b = await obter(dono, URL_TESTAR);
    expect(b.body).toContain('href="/painel/secretaria/dono">Falar como dono</a>');
  });

  it("DC-W23 o texto do dono e a resposta não vão para o log", async () => {
    await configurar(w, mundo.empA);
    const dono = await entrarComo(w, EMAIL_DONO_A);
    w.usar([texto("RESPOSTA_MARCA_QWE")]);
    await postarLogado(dono, URL_MENSAGEM, { texto: "PERGUNTA_MARCA_ZXC" });
    await obter(dono, URL_DONO);
    const tudo = `${w.servidor.logs.texto()}\n${JSON.stringify(w.logsDoDono)}\n${JSON.stringify(w.logsDoLaco)}`;
    expect(tudo).not.toContain("PERGUNTA_MARCA_ZXC");
    expect(tudo).not.toContain("RESPOSTA_MARCA_QWE");
  });

  it("DC-W25 empresa e conta vindas do corpo não valem: a conversa nasce na sessão", async () => {
    await configurar(w, mundo.empA);
    const dono = await entrarComo(w, EMAIL_DONO_A);
    w.usar([texto("Olá!")]);
    await postarLogado(dono, URL_MENSAGEM, {
      texto: "oi",
      empresa_id: mundo.empB,
      conta_id: mundo.contaDonoB,
    });
    const rows = await comoDono(w.db.dono, mundo.empA, async (c) => {
      const r = await c.query<{ empresa_id: string; conta_id: string }>(
        "SELECT empresa_id, conta_id FROM public.conversas_dono",
      );
      return r.rows;
    });
    expect(rows).toEqual([{ empresa_id: mundo.empA, conta_id: mundo.contaDonoA }]);
  });
});

describe("DC-W limite do simulador, desligado e teto (ambientes próprios)", () => {
  it("DC-W16 limite diário de 2 mensagens: a 3ª dá 429 com a contagem", async () => {
    const w2 = await abrirAmbienteDonoWeb({ env: { SECRETARIA_SIMULADOR_POR_DIA: "2" } });
    try {
      await limparAmbienteDonoWeb(w2);
      const m2 = await montarMundoWeb(w2);
      await configurar(w2, m2.empA);
      const dono = await entrarComo(w2, EMAIL_DONO_A);
      w2.usar([texto("ok"), texto("ok")]);
      const um = await postarLogado(dono, URL_MENSAGEM, { texto: "um" });
      const dois = await postarLogado(dono, URL_MENSAGEM, { texto: "dois" });
      const tres = await postarLogado(dono, URL_MENSAGEM, { texto: "limite-marca-QXZ" });
      expect(um.statusCode).toBe(303);
      expect(dois.statusCode).toBe(303);
      expect(tres.statusCode).toBe(429);
      expect(tres.body).toContain("limite de mensagens de teste de hoje (2)");
      // O texto volta para o campo, para o dono não perder o que escreveu.
      expect(tres.body).toContain("limite-marca-QXZ");
      expect(w2.modelo().pedidos).toHaveLength(2);
    } finally {
      await fecharAmbienteDonoWeb(w2);
    }
  });

  it("DC-W17 sem o Modo Dono: GET mostra o texto de desligada; POST volta para a tela sem gravar", async () => {
    const w3 = await abrirAmbienteDonoWeb({ ligado: false });
    try {
      await limparAmbienteDonoWeb(w3);
      const m3 = await montarMundoWeb(w3);
      await configurar(w3, m3.empA);
      const dono = await entrarComo(w3, EMAIL_DONO_A);
      const g = await obter(dono, URL_DONO);
      expect(g.statusCode).toBe(200);
      expect(g.body).toContain(TEXTO_DESLIGADA);
      const p = await postarLogado(dono, URL_MENSAGEM, { texto: "oi" });
      expect(p.statusCode).toBe(303);
      expect(p.headers.location).toBe(URL_DONO);
      expect(await contar(w3, m3.empA, "conversas_dono")).toBe(0);
    } finally {
      await fecharAmbienteDonoWeb(w3);
    }
  });

  it("DC-W20 e DC-W21 laço que responde na fila e recusas: 303, 403, 400 e 409", async () => {
    await configurar(w, mundo.empA);
    const cenarios: Array<{ laco: unknown; status: number; local?: string; texto?: string }> = [
      {
        laco: { receber: async () => ({ situacao: "na_fila", conversaDonoId: "x" }) },
        status: 303,
        local: `${URL_DONO}?msg=respondendo`,
      },
      {
        laco: { receber: async () => ({ situacao: "recusada", motivo: "sem_permissao" }) },
        status: 403,
        texto: "Você não tem permissão para ver esta página.",
      },
      {
        laco: { receber: async () => ({ situacao: "recusada", motivo: "dado_invalido" }) },
        status: 400,
        texto: "Não foi possível enviar esta mensagem.",
      },
      {
        laco: { receber: async () => ({ situacao: "recusada", motivo: "duplicada" }) },
        status: 409,
        texto: "Esta mensagem já foi recebida.",
      },
    ];
    for (const c of cenarios) {
      const s2 = await criarServidorDeTeste({
        plataforma: w.web.plat,
        modoDono: c.laco as LacoDono,
        configSecretaria: lerConfigSecretaria({}),
      });
      try {
        await entrarComSucesso(s2, EMAIL_DONO_A);
        const r = await postarLogado(s2, URL_MENSAGEM, { texto: "oi" });
        expect(r.statusCode).toBe(c.status);
        if (c.local) {
          expect(r.headers.location).toBe(c.local);
          const g = await obter(s2, `${URL_DONO}?msg=<script>`);
          expect(g.body).not.toContain("<script>");
        }
        if (c.texto) {
          expect(r.body).toContain(c.texto);
        }
      } finally {
        await s2.fechar();
      }
    }
    // O aviso de "respondendo" só aparece com ?msg=respondendo.
    const s3 = await criarServidorDeTeste({
      plataforma: w.web.plat,
      modoDono: {
        receber: async () => ({ situacao: "na_fila", conversaDonoId: "x" }),
      } as unknown as LacoDono,
      configSecretaria: lerConfigSecretaria({}),
    });
    try {
      await entrarComSucesso(s3, EMAIL_DONO_A);
      const g = await obter(s3, `${URL_DONO}?msg=respondendo`);
      expect(g.body).toContain(MENSAGEM_RESPONDENDO);
      // Sem ?msg=respondendo o aviso não aparece.
      const semMsg = await obter(s3, URL_DONO);
      expect(semMsg.body).not.toContain(MENSAGEM_RESPONDENDO);
    } finally {
      await s3.fechar();
    }
  });

  it("DC-W24 teto visível: a mensagem do teto aparece para o dono e o quadro marca o teto para o administrador", async () => {
    const env = {
      SECRETARIA_TETO_CENTAVOS: "30",
      SECRETARIA_ALERTA_CENTAVOS: "15",
      SECRETARIA_CAMBIO_CENTAVOS_POR_DOLAR: "2000",
    };
    const w4 = await abrirAmbienteDonoWeb({ env });
    try {
      await limparAmbienteDonoWeb(w4);
      const m4 = await montarMundoWeb(w4);
      await configurar(w4, m4.empA);
      const dono = await entrarComo(w4, EMAIL_DONO_A);
      w4.usar([
        texto("Oi, tudo bem?", {
          uso: { entrada: 0, saida: 31_000, cacheLeitura: 0, cacheEscrita5m: 0, cacheEscrita1h: 0 },
        }),
      ]);
      await postarLogado(dono, URL_MENSAGEM, { texto: "oi" });
      await postarLogado(dono, URL_MENSAGEM, { texto: "e agora?" });
      const fim = await comoDono(w4.db.dono, m4.empA, async (c) => {
        const { rows } = await c.query<{ janela_fim: Date }>(
          "SELECT janela_fim FROM public.conversas_dono WHERE conta_id = $1",
          [m4.contaDonoA],
        );
        return rows[0]?.janela_fim;
      });
      if (fim === undefined) {
        throw new Error("conversa do dono não encontrada");
      }
      const g = await obter(dono, URL_DONO);
      expect(g.body).toContain(textoDoTeto(fim, "America/Sao_Paulo"));
      const adm = await entrarComoAdminAtuando(w4, m4.empA);
      w4.usar([
        texto("Oi de novo.", {
          uso: { entrada: 0, saida: 31_000, cacheLeitura: 0, cacheEscrita5m: 0, cacheEscrita1h: 0 },
        }),
      ]);
      await postarLogado(adm.s, URL_MENSAGEM, { texto: "oi" });
      await postarLogado(adm.s, URL_MENSAGEM, { texto: "e agora?" });
      const ga = await obter(adm.s, URL_DONO);
      expect(ga.body).toMatch(/Teto de custo<\/dt><dd>Atingido em /);
    } finally {
      await fecharAmbienteDonoWeb(w4);
    }
  });
});
