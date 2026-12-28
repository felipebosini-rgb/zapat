import { join } from "node:path";
import type { Writable } from "node:stream";
import fastifyCookie from "@fastify/cookie";
import fastifyFormbody from "@fastify/formbody";
import fastifyHelmet from "@fastify/helmet";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance, type RouteOptions } from "fastify";
import type { ArmazenamentoFotos } from "../armazenamento/fotos.ts";
import { criarEnvioDeAvisos, type EnvioDeAvisos } from "../avisos/envio.ts";
import {
  type ConfigAmbienteSecretaria,
  type ConfigPainel,
  lerConfigSecretaria,
} from "../config.ts";
import { avisosEmail } from "../db/avisos-email.ts";
import { obterCofre } from "../db/chaves.ts";
import { comEmpresa } from "../db/com-empresa.ts";
import { criarOrcamentosPainel, type OrcamentosPainel } from "../db/orcamentos-painel.ts";
import type { Plataforma } from "../db/plataforma.ts";
import type { EmpresaId } from "../dominio/empresa-id.ts";
import type { EnviadorEmail } from "../email/enviador.ts";
import type { LacoDono } from "../modo-dono/laco-dono.ts";
import type { PagamentoOnline } from "../pagamento/online.ts";
import type { Secretaria } from "../secretaria/canal.ts";
import { aquecerHashFicticio } from "../seguranca/senha-hash.ts";
import "./contexto.ts";
import { paginaErro, paginaNaoEncontrada } from "./layout.ts";
import { criarLimiteIp, type LimiteIp } from "./limite-ip.ts";
import { registrarProtecao } from "./protecao.ts";
import { registrarAcesso } from "./rotas/acesso.ts";
import { registrarAdmin } from "./rotas/admin.ts";
import { registrarAgenda } from "./rotas/agenda.ts";
import { registrarAparencia } from "./rotas/aparencia.ts";
import { registrarAvisoMercadoPago } from "./rotas/aviso-mercado-pago.ts";
import { registrarBloqueios } from "./rotas/bloqueios.ts";
import { registrarConfiguracao } from "./rotas/configuracao.ts";
import { registrarFinanceiro } from "./rotas/financeiro.ts";
import { registrarLinkMarcacao } from "./rotas/link-marcacao.ts";
import { registrarLinkPainel } from "./rotas/link-painel.ts";
import { registrarLinkPublico } from "./rotas/link-publico.ts";
import { registrarOrcamentos } from "./rotas/orcamentos.ts";
import { registrarPagamento } from "./rotas/pagamento.ts";
import { registrarPagamentoPublico } from "./rotas/pagamento-publico.ts";
import { registrarPainel } from "./rotas/painel.ts";
import { registrarProfissionais } from "./rotas/profissionais.ts";
import { registrarSecretaria } from "./rotas/secretaria.ts";
import { registrarSecretariaComecar } from "./rotas/secretaria-comecar.ts";
import { registrarSecretariaDono } from "./rotas/secretaria-dono.ts";
import { registrarSecretariaHistorico } from "./rotas/secretaria-historico.ts";
import { registrarSecretariaLigar } from "./rotas/secretaria-ligar.ts";
import { registrarSecretariaRespostas } from "./rotas/secretaria-respostas.ts";
import { registrarSecretariaSimulador } from "./rotas/secretaria-simulador.ts";
import { registrarSecretariaSimuladorFoto } from "./rotas/secretaria-simulador-foto.ts";
import { registrarTema } from "./rotas/tema.ts";
import { type BuscarSessao, buscarSessaoNoBanco } from "./sessao.ts";

export interface OpcoesServidor {
  readonly config: ConfigPainel;
  readonly enviador: EnviadorEmail;
  /** Acesso ao schema `plataforma`. Sem ele, qualquer rota que precise do banco falha (500). */
  readonly plataforma?: Plataforma;
  /**
   * Consulta de sessão. Padrão: `plataforma.sessaoPorToken` quando há `plataforma`; senão nenhuma
   * sessão é válida (painel só com as telas públicas).
   */
  readonly buscarSessao?: BuscarSessao;
  /** Destino dos logs (testes capturam aqui). Sem ele: stdout, e silêncio em AMBIENTE=teste. */
  readonly logStream?: Writable;
  /** Limite por IP do link público (D4). Padrão: 60 pedidos a cada 5 minutos. Testes injetam o relógio. */
  readonly limiteLink?: LimiteIp;
  /**
   * Limite de marcações pelo link (D2): 5 por hora por IP e por link (por empresa). Consumido nos POST
   * de marcar e de remarcar, além do limite de visitas. Testes injetam o relógio.
   */
  readonly limiteMarcacaoLink?: LimiteIp;
  /**
   * A secretária (porta de canal). `null` ou ausente = desligada neste ambiente (sem chave da API).
   * Testes injetam uma montada com o modelo falso; `main.ts` usa `criarSecretariaDoAmbiente`.
   */
  readonly secretaria?: Secretaria | null;
  /**
   * O Modo Dono por texto (a tela "Falar como dono"). `null` ou ausente = desligado neste ambiente.
   * Testes injetam um laço com o modelo falso; `main.ts` usa `criarModoDonoDoAmbiente`.
   */
  readonly modoDono?: LacoDono | null;
  /**
   * Onde moram as fotos de orçamento (a MESMA pasta da secretária, para o dono ver a foto que o
   * cliente mandou). Ausente ou `null` = sem armazenamento: a foto responde 404. `main.ts` usa a
   * pasta de `FOTOS_DIR`.
   */
  readonly armazenamentoFotos?: ArmazenamentoFotos | null;
  /**
   * Só para testes: o envio dos avisos de e-mail (`painel.avisos`). Padrão: o de produção, sobre a
   * fila do banco e o `enviador` acima. Criar não toca o banco e não inicia o laço: quem inicia é
   * `main.ts`, depois de escutar.
   */
  readonly avisos?: EnvioDeAvisos;
  /** Só para testes: troca o módulo de orçamentos do painel. */
  readonly orcamentosPainel?: OrcamentosPainel;
  /** Configuração da secretária, para as telas lerem. Padrão: os valores padrão do código. */
  readonly configSecretaria?: ConfigAmbienteSecretaria;
  /** Registra rotas adicionais depois da proteção global (CSRF/Origin) e antes do 404. */
  readonly registrarRotas?: (app: FastifyInstance) => void | Promise<void>;
  /**
   * Só para testes: é chamada para TODA rota registrada (inclusive as de plugins encapsulados e os
   * HEAD automáticos), com as opções da rota (método, url, preHandler...). Serve para varrer as
   * rotas e conferir que cada uma tem a sua guarda. Não muda nada no servidor.
   */
  readonly aoRegistrarRota?: (rota: RouteOptions) => void;
  /**
   * O pagamento online (cobrança na reserva). `null` ou ausente = desligado neste ambiente. Testes
   * injetam um montado com o Mercado Pago falso; `main.ts` monta o real (ou o falso) a partir da
   * configuração. O servidor NÃO inicia o laço: quem inicia é `main.ts`.
   */
  readonly pagamento?: PagamentoOnline | null;
  /**
   * Limite do aviso do Mercado Pago, por referência (60 por minuto). Só para testes injetarem o relógio
   * ou um limite menor. Padrão: `criarLimiteIp({ maximo: 60, janelaMs: 60_000 })`.
   */
  readonly limiteAvisoPagamento?: LimiteIp;
  /**
   * Limite da página de pagamento da reserva (`/pagamento/:referencia`), por IP: 60 a cada 5 minutos.
   * Vale também para o "Simular pagamento". Só para testes injetarem o relógio ou um limite menor.
   */
  readonly limitePaginaPagamento?: LimiteIp;
}

const REDACT = [
  "req.headers.cookie",
  "req.headers.authorization",
  'res.headers["set-cookie"]',
  "senha",
  "novaSenha",
  "confirmacao",
  "password",
  "_csrf",
  "token",
  "*.senha",
  "*.novaSenha",
  "*.confirmacao",
  "*.password",
  "*._csrf",
  "*.token",
  "*.cookie",
  // Dado do cliente final e código de gestão (o corpo nunca é registrado; defesa a mais).
  "whatsapp",
  "*.whatsapp",
  "telefone",
  "*.telefone",
  "nome",
  "*.nome",
  "pedido",
  "*.pedido",
  // Secretária (1.5a): texto digitado no simulador, resumo do aviso e informações do negócio
  // (o corpo nunca é registrado; defesa a mais).
  "texto",
  "*.texto",
  "mensagem",
  "*.mensagem",
  "informacoes_negocio",
  "*.informacoes_negocio",
  "resumo",
  "*.resumo",
  // Pagamento (B1): a volta do OAuth e as chaves do Mercado Pago. Nunca entram num log. O `code` só no
  // topo: `*.code` apagaria o `err.code` que o log de erro de banco precisa.
  "code",
  "state",
  "*.state",
  "access_token",
  "*.access_token",
  "refresh_token",
  "*.refresh_token",
  "client_secret",
  "*.client_secret",
  "acesso",
  "*.acesso",
  "renovacao",
  "*.renovacao",
  "verificador",
  "*.verificador",
  "estado_oauth",
  "*.estado_oauth",
];

const SEGMENTO_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * URL do log: só o caminho, sem query string (o token do link de redefinição vai na query), e com o
 * código do link público trocado por `[codigo]` (quem tem o código vê os horários).
 */
function urlSemQuery(url: string | undefined): string {
  if (!url) {
    return "";
  }
  const i = url.indexOf("?");
  const caminho = i === -1 ? url : url.slice(0, i);
  // Além do prefixo, qualquer sequência de 22 caracteres base64url some do caminho registrado:
  // cobre `/%61gendar/<codigo>` e `/agendar%2F<codigo>`, que o prefixo literal não pega.
  // Um segmento no formato de UUID é só um id (conversa, aviso, agendamento): fica como está, para
  // o log servir de rastro. O resto passa pela troca das sequências de 22 caracteres.
  return caminho
    .replace(/\/agendar\/.*$/i, "/agendar/[codigo]")
    .split("/")
    .map((segmento) =>
      SEGMENTO_UUID.test(segmento) ? segmento : segmento.replace(/[A-Za-z0-9_-]{22}/g, "[codigo]"),
    )
    .join("/");
}

/** Plataforma de reserva (servidor montado sem banco): qualquer uso falha de forma ruidosa. */
const SEM_PLATAFORMA = new Proxy({} as Plataforma, {
  get(_alvo, nome) {
    if (typeof nome === "symbol" || nome === "then") {
      return undefined;
    }
    return () => Promise.reject(new Error(`plataforma não configurada (${String(nome)})`));
  },
});

/** TRUST_PROXY=N: confia nos N proxies mais próximos (mesma regra do número em proxy-addr). */
function confiarNosPrimeirosSaltos(n: number): (endereco: string, salto: number) => boolean {
  return (_endereco, salto) => salto < n;
}

const DIRETORIO_ESTATICO = join(import.meta.dirname, "estatico");

/**
 * Fábrica do servidor Fastify do painel. Não escuta porta: testes usam `app.inject`, main.ts usa `listen`.
 * Cabeçalhos: CSP sem unsafe-inline, frame-ancestors 'none', Referrer-Policy no-referrer, nosniff.
 */
export async function criarServidor(opcoes: OpcoesServidor): Promise<FastifyInstance> {
  const { config, enviador } = opcoes;
  const producao = config.ambiente === "producao";

  // Hash fictício do login de e-mail inexistente: gerado agora, não no primeiro pedido.
  await aquecerHashFicticio();

  const app = Fastify({
    trustProxy:
      typeof config.trustProxy === "number"
        ? confiarNosPrimeirosSaltos(config.trustProxy)
        : config.trustProxy,
    bodyLimit: 16 * 1024,
    logger: {
      level: opcoes.logStream || config.ambiente !== "teste" ? "info" : "silent",
      redact: { paths: REDACT, censor: "[removido]" },
      serializers: {
        req(req: { method?: string; url?: string; ip?: string }) {
          return {
            method: req.method ?? "",
            url: urlSemQuery(req.url),
            remoteAddress: req.ip ?? "",
          };
        },
      },
      ...(opcoes.logStream ? { stream: opcoes.logStream } : {}),
    },
  });

  // Antes de qualquer `register`, para ver as rotas de todos os plugins.
  if (opcoes.aoRegistrarRota) {
    app.addHook("onRoute", opcoes.aoRegistrarRota);
  }

  // O pagamento: o laço para ao fechar o servidor (o `main.ts` também o para antes, e espera). Vem antes
  // dos avisos: o aviso da conta do MP lê a conta por ele.
  const pagamento = opcoes.pagamento ?? null;
  // Os avisos de e-mail (fatia 2.1c-1, PR B): criar não toca o banco e não liga o laço (D28): quem
  // liga é o `main.ts`, depois de escutar. `parar` roda ao fechar o servidor, para o laço e os envios
  // em curso não ficarem pendurados.
  const avisos: EnvioDeAvisos =
    opcoes.avisos ??
    criarEnvioDeAvisos({
      fila: avisosEmail,
      enviador,
      urlBase: config.painelUrlBase,
      relogio: () => new Date(),
      log: {
        info: (campos, msg) => app.log.info(campos, msg),
        warn: (campos, msg) => app.log.warn(campos, msg),
        error: (campos, msg) => app.log.error(campos, msg),
      },
      // Sem pagamento neste ambiente não há conta do MP a ler: o aviso sai sem a conta (ver `envio.ts`).
      ...(pagamento === null
        ? {}
        : {
            contaDoAviso: (empresaId: EmpresaId, conexaoId: string) =>
              pagamento.contaParaAviso(empresaId, conexaoId),
          }),
    });
  app.addHook("onClose", async () => {
    await avisos.parar();
    await pagamento?.laco.parar();
  });

  app.decorate("painel", {
    config,
    enviador,
    avisos,
    plataforma: opcoes.plataforma ?? SEM_PLATAFORMA,
    secretaria: opcoes.secretaria ?? null,
    modoDono: opcoes.modoDono ?? null,
    configSecretaria: opcoes.configSecretaria ?? lerConfigSecretaria({}),
    pagamento,
    buscarSessao:
      opcoes.buscarSessao ??
      (opcoes.plataforma ? buscarSessaoNoBanco(opcoes.plataforma) : async () => null),
    tarefasPosteriores: new Set<Promise<void>>(),
  });

  await app.register(fastifyHelmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'none'"],
        scriptSrc: ["'none'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'"],
        fontSrc: ["'self'"],
        formAction: ["'self'"],
        baseUri: ["'none'"],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
        ...(producao ? { upgradeInsecureRequests: [] } : {}),
      },
    },
    referrerPolicy: { policy: "no-referrer" },
    // HSTS só em produção (https); em http local seria ignorado ou atrapalharia.
    strictTransportSecurity: producao ? { maxAge: 15552000, includeSubDomains: true } : false,
    xContentTypeOptions: true,
    frameguard: { action: "deny" },
  });

  await app.register(fastifyCookie);

  // Só formulários: remove o parser de JSON e aceita application/x-www-form-urlencoded.
  app.removeAllContentTypeParsers();
  await app.register(fastifyFormbody, { bodyLimit: 16 * 1024 });

  await app.register(fastifyStatic, {
    root: DIRETORIO_ESTATICO,
    prefix: "/estatico/",
    index: false,
    list: false,
    dotfiles: "deny",
    maxAge: producao ? "1h" : 0,
  });

  // Páginas dinâmicas nunca ficam em cache (têm dado de sessão e token CSRF).
  // Nenhuma resposta do sistema entra em buscador: `X-Robots-Tag` em todas (inclui o 404 e o 429 do
  // link público, que assim ficam iguais aos do resto do sistema).
  app.addHook("onSend", async (req, reply) => {
    reply.header("x-robots-tag", "noindex, nofollow");
    if (!req.url.startsWith("/estatico/") && !reply.hasHeader("cache-control")) {
      reply.header("cache-control", "no-store");
    }
  });

  registrarProtecao(app, config);

  app.get("/", async (_req, reply) => reply.redirect("/entrar", 303));
  registrarAcesso(app);
  registrarTema(app);
  registrarPainel(app);
  registrarConfiguracao(app);
  registrarAparencia(app);
  registrarAgenda(app);
  registrarProfissionais(app);
  registrarBloqueios(app);
  registrarLinkPainel(app);
  registrarSecretaria(app);
  registrarSecretariaSimulador(app);
  registrarSecretariaSimuladorFoto(app);
  registrarSecretariaDono(app);
  registrarSecretariaHistorico(app);
  registrarSecretariaRespostas(app);
  registrarSecretariaLigar(app);
  registrarSecretariaComecar(app);
  // Orçamentos do painel (fatia 2.1a). O módulo nasce na primeira requisição: o cofre só existe com
  // o banco e a chave mestra, que um servidor de teste sem banco não tem.
  let orcamentosPainel: OrcamentosPainel | undefined = opcoes.orcamentosPainel;
  registrarOrcamentos(app, () => {
    orcamentosPainel ??= criarOrcamentosPainel({
      comEmpresa,
      cofre: obterCofre(),
      armazenamento: opcoes.armazenamentoFotos ?? null,
    });
    return orcamentosPainel;
  });
  registrarFinanceiro(app);
  // O MESMO limite de visitas vale para a grade e para as rotas de marcar (60 a cada 5 minutos).
  const limiteVisitas = opcoes.limiteLink ?? criarLimiteIp();
  registrarLinkPublico(app, limiteVisitas);
  registrarLinkMarcacao(app, {
    visitas: limiteVisitas,
    marcacoes: opcoes.limiteMarcacaoLink ?? criarLimiteIp({ maximo: 5, janelaMs: 60 * 60 * 1000 }),
  });
  // Pagamento online (B1, etapa 3b): o aviso do MP (sem sessão, com a assinatura) e a ligação da conta.
  // O aviso tem o próprio limite por referência; em ambiente sem pagamento as duas rotas dão 404.
  registrarAvisoMercadoPago(
    app,
    opcoes.limiteAvisoPagamento ?? criarLimiteIp({ maximo: 60, janelaMs: 60_000 }),
  );
  // A página do cliente com a cobrança na reserva (fatia C1, etapa 3). Não depende da conta do MP
  // ligada; só o "Simular pagamento" depende do simulador do falso.
  registrarPagamentoPublico(app, {
    limite: opcoes.limitePaginaPagamento ?? criarLimiteIp({ maximo: 60, janelaMs: 5 * 60 * 1000 }),
    simularPagamento: pagamento?.simularPagamento ?? null,
  });
  registrarPagamento(app);
  registrarAdmin(app);
  await opcoes.registrarRotas?.(app);

  app.setNotFoundHandler((_req, reply) => {
    reply.code(404).type("text/html; charset=utf-8").send(paginaNaoEncontrada());
  });

  app.setErrorHandler((erro, req, reply) => {
    const codigo = (erro as { statusCode?: unknown }).statusCode;
    const status = typeof codigo === "number" && codigo >= 400 && codigo < 500 ? codigo : 500;
    if (status === 500) {
      req.log.error({ err: erro }, "erro não tratado");
    }
    reply
      .code(status)
      .type("text/html; charset=utf-8")
      .send(
        status === 500
          ? paginaErro(500, "Algo deu errado", "Tente de novo em instantes.")
          : paginaErro(status, "Pedido inválido", "Não foi possível processar este pedido."),
      );
  });

  return app;
}
