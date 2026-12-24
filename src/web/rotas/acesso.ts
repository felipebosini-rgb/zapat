import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { TEMA_PADRAO } from "../../dominio/aparencia.ts";
import { normalizarEmail, parseEmail } from "../../dominio/email.ts";
import type { Papel } from "../../dominio/papel.ts";
import { senhaParaConferir, validarSenha } from "../../dominio/senha.ts";
import { modeloRedefinicao } from "../../email/modelos.ts";
import { normalizarIp } from "../../seguranca/ip.ts";
import { hashSenha, precisaRehash, verificarSenha } from "../../seguranca/senha-hash.ts";
import { gerarToken, hashToken, pareceToken, sha256 } from "../../seguranca/token.ts";
import { depoisDeResponder } from "../depois-da-resposta.ts";
import { avisoErro, avisoOk, botao, campoTexto, formulario } from "../formularios.ts";
import { html } from "../html.ts";
import { renderizarPagina } from "../layout.ts";
import { csrfParaFormulario } from "../protecao.ts";
import {
  carregarSessao,
  definirCookieSessao,
  lerTokenSessao,
  limparCookieSessao,
} from "../sessao.ts";

export const MENSAGEM_LOGIN_INVALIDO = "E-mail ou senha incorretos.";
export const MENSAGEM_LOGIN_BLOQUEADO = "Muitas tentativas. Tente de novo em alguns minutos.";
export const MENSAGEM_ESQUECI = "Se o e-mail estiver cadastrado, você receberá um link.";

/** Para onde cada papel vai depois de entrar. */
export function destinoInicial(papel: Papel): string {
  return papel === "admin_axiordos" ? "/admin" : "/painel";
}

/** Rotas de antes do login: aceitam também o token CSRF da pré-sessão (veja protecao.ts). */
const ROTA_PRE_SESSAO = { config: { csrfPreSessao: true } } as const;

const texto = (mensagem: string) => z.string({ error: mensagem });

const corpoEntrar = z.object({
  email: texto("Informe o e-mail.").max(320, "O e-mail é muito longo."),
  senha: texto("Informe a senha.").max(1024, "A senha é muito longa."),
});

const corpoEsqueci = z.object({
  email: texto("Informe o e-mail.").max(320, "O e-mail é muito longo."),
});

const corpoRedefinir = z.object({
  t: texto("Este link é inválido."),
  senha: texto("Informe a nova senha.").max(1024, "A senha é muito longa."),
  confirmacao: texto("Repita a nova senha.").max(1024, "A senha é muito longa."),
});

interface OpcoesEntrar {
  readonly erro?: string;
  readonly email?: string;
}

function paginaEntrar(csrf: string, op: OpcoesEntrar = {}) {
  const conteudo = html`<div class="ax-cartao">${op.erro ? avisoErro(op.erro) : ""}${formulario({
    acao: "/entrar",
    csrf,
    filhos: html`${campoTexto({ nome: "email", rotulo: "E-mail", tipo: "email", autocomplete: "username", valor: op.email ?? "", foco: true })}
${campoTexto({ nome: "senha", rotulo: "Senha", tipo: "password", autocomplete: "current-password" })}
${botao("Entrar")}`,
  })}
<p class="pn-links"><a href="/esqueci-senha">Esqueci minha senha</a></p></div>`;
  return renderizarPagina({
    negocio: null,
    tema: TEMA_PADRAO,
    titulo: "Entrar",
    sobretitulo: "Painel",
    conteudo,
  });
}

function paginaEsqueci(csrf: string) {
  const conteudo = html`<div class="ax-cartao"><p class="ax-nota">Informe o e-mail da sua conta. Se ele estiver cadastrado, você receberá um link para escolher uma nova senha.</p>${formulario(
    {
      acao: "/esqueci-senha",
      csrf,
      filhos: html`${campoTexto({ nome: "email", rotulo: "E-mail", tipo: "email", autocomplete: "email", foco: true })}
${botao("Enviar link")}`,
    },
  )}
<p class="pn-links"><a href="/entrar">Voltar para entrar</a></p></div>`;
  return renderizarPagina({
    negocio: null,
    tema: TEMA_PADRAO,
    titulo: "Esqueci minha senha",
    sobretitulo: "Painel",
    conteudo,
  });
}

function paginaLinkInvalido(mensagem: string) {
  return renderizarPagina({
    negocio: null,
    tema: TEMA_PADRAO,
    titulo: "Link inválido",
    sobretitulo: "Nova senha",
    conteudo: html`<div class="ax-cartao">${avisoErro(mensagem)}<p class="pn-links"><a href="/esqueci-senha">Pedir um novo link</a></p></div>`,
  });
}

interface OpcoesFormRedefinir {
  readonly token: string;
  readonly csrf: string;
  readonly erroSenha?: string;
  readonly erroConfirmacao?: string;
}

function paginaRedefinir(op: OpcoesFormRedefinir) {
  const conteudo = html`<div class="ax-cartao">${formulario({
    acao: "/redefinir",
    csrf: op.csrf,
    filhos: html`<input type="hidden" name="t" value="${op.token}">
${campoTexto({ nome: "senha", rotulo: "Nova senha", tipo: "password", autocomplete: "new-password", ajuda: "De 8 a 128 caracteres. Evite senhas comuns.", ...(op.erroSenha ? { erro: op.erroSenha } : {}), foco: true })}
${campoTexto({ nome: "confirmacao", rotulo: "Repita a nova senha", tipo: "password", autocomplete: "new-password", ...(op.erroConfirmacao ? { erro: op.erroConfirmacao } : {}) })}
${botao("Salvar nova senha")}`,
  })}</div>`;
  return renderizarPagina({
    negocio: null,
    tema: TEMA_PADRAO,
    titulo: "Nova senha",
    sobretitulo: "Painel",
    conteudo,
  });
}

function enviarHtml(reply: FastifyReply, status: number, pagina: string): FastifyReply {
  return reply.code(status).type("text/html; charset=utf-8").send(pagina);
}

/**
 * Telas e ações de acesso: entrar, sair, esqueci a senha e redefinir (definir) a senha.
 *
 * Regras que importam:
 * - Falha de login tem sempre o mesmo status (401) e o mesmo texto, seja senha errada, e-mail
 *   inexistente, conta inativa ou convite ainda sem senha; para e-mail inexistente (ou sem senha)
 *   o Argon2 roda contra um hash fictício, para o tempo ser parecido.
 * - A chave de bloqueio é o SHA-256 do e-mail normalizado; o IP é o de `req.ip` (TRUST_PROXY), já
 *   validado por `normalizarIp`; IP inválido ou ausente falha fechado (429 no login).
 * - A tentativa é reservada no banco ANTES de conferir a senha (limite atômico, vale para rajadas).
 * - GET nunca muda estado; o link de redefinição só é consumido pelo POST.
 */
export function registrarAcesso(app: FastifyInstance): void {
  const { config, plataforma: plat } = app.painel;

  app.get("/entrar", async (req, reply) => {
    const sessao = await carregarSessao(req);
    if (sessao !== null) {
      return reply.redirect(destinoInicial(sessao.papel), 303);
    }
    const csrf = csrfParaFormulario(req, reply, config);
    return enviarHtml(reply, 200, paginaEntrar(csrf));
  });

  app.post("/entrar", ROTA_PRE_SESSAO, async (req, reply) => {
    const corpo = corpoEntrar.safeParse(req.body);
    const csrf = csrfParaFormulario(req, reply, config);
    const email = corpo.success ? normalizarEmail(corpo.data.email) : "";
    if (!corpo.success || email === "" || corpo.data.senha === "") {
      return enviarHtml(
        reply,
        400,
        paginaEntrar(csrf, { erro: "Informe o e-mail e a senha.", email }),
      );
    }

    // Primeiro RESERVA a tentativa (atômico, no banco) e só então confere a senha: com pedidos
    // simultâneos, no máximo 10 por e-mail (30 por IP) chegam ao Argon2. IP inválido ou ausente
    // não reserva (falha fechada).
    const ip = normalizarIp(req.ip);
    const chave = sha256(email);
    const tentativaId = await plat.reservarTentativaLogin(chave, ip);
    if (tentativaId === null) {
      return enviarHtml(reply, 429, paginaEntrar(csrf, { erro: MENSAGEM_LOGIN_BLOQUEADO, email }));
    }

    const credencial = await plat.credencialParaLogin(email);
    const senha = senhaParaConferir(corpo.data.senha);
    // Conta inexistente, inativa ou sem senha (convite pendente): confere contra o hash fictício.
    const hashAlvo = credencial?.ativo ? credencial.senhaHash : null;
    const confere = senha !== null && (await verificarSenha(hashAlvo, senha));

    let sessaoAberta = null;
    let token = "";
    if (confere && credencial !== null && hashAlvo !== null && senha !== null) {
      token = gerarToken();
      const novoHashSenha = precisaRehash(hashAlvo) ? await hashSenha(senha) : undefined;
      // O banco só abre a sessão se o hash da conta ainda for o que foi conferido (se a senha foi
      // redefinida no meio do login, nada abre) e apaga a reserva (sucesso não conta como falha).
      sessaoAberta = await plat.abrirSessao({
        contaId: credencial.contaId,
        tokenHash: hashToken(token),
        ip,
        userAgent: req.headers["user-agent"] ?? null,
        hashVerificado: hashAlvo,
        tentativaId,
        ...(novoHashSenha === undefined ? {} : { novoHashSenha }),
      });
    }

    if (sessaoAberta === null) {
      await plat.registrarFalhaLogin(tentativaId, credencial?.contaId ?? null);
      return enviarHtml(reply, 401, paginaEntrar(csrf, { erro: MENSAGEM_LOGIN_INVALIDO, email }));
    }

    // Quem já tinha uma sessão neste navegador deixa de tê-la: um token novo a cada login.
    const antigo = lerTokenSessao(req, config);
    if (antigo !== null) {
      await plat.encerrarSessao(hashToken(antigo));
    }
    reply.clearCookie(config.cookiePre.nome, {
      httpOnly: true,
      secure: config.cookieSessao.seguro,
      sameSite: "lax",
      path: "/",
    });
    definirCookieSessao(
      reply,
      config,
      token,
      (sessaoAberta.expiraEm.getTime() - Date.now()) / 1000,
    );
    return reply.redirect(destinoInicial(sessaoAberta.papel), 303);
  });

  app.post("/sair", ROTA_PRE_SESSAO, async (req, reply) => {
    const token = lerTokenSessao(req, config);
    if (token !== null) {
      await plat.encerrarSessao(hashToken(token));
    }
    limparCookieSessao(reply, config);
    return reply.redirect("/entrar", 303);
  });

  app.get("/esqueci-senha", async (req, reply) => {
    const csrf = csrfParaFormulario(req, reply, config);
    return enviarHtml(reply, 200, paginaEsqueci(csrf));
  });

  app.post("/esqueci-senha", ROTA_PRE_SESSAO, async (req, reply) => {
    const corpo = corpoEsqueci.safeParse(req.body);
    if (!corpo.success || corpo.data.email.trim() === "") {
      const csrf = csrfParaFormulario(req, reply, config);
      return enviarHtml(
        reply,
        400,
        renderizarPagina({
          negocio: null,
          tema: TEMA_PADRAO,
          titulo: "Esqueci minha senha",
          sobretitulo: "Painel",
          conteudo: html`<div class="ax-cartao">${avisoErro("Informe o e-mail.")}${formulario({ acao: "/esqueci-senha", csrf, filhos: html`${campoTexto({ nome: "email", rotulo: "E-mail", tipo: "email", autocomplete: "email", foco: true })}${botao("Enviar link")}` })}</div>`,
        }),
      );
    }
    // A resposta é sempre a mesma; o trabalho de verdade vem depois dela.
    const email = parseEmail(corpo.data.email);
    if (email !== null) {
      agendarPedidoDeRedefinicao(req, reply, email);
    }
    return enviarHtml(
      reply,
      200,
      renderizarPagina({
        negocio: null,
        tema: TEMA_PADRAO,
        titulo: "Verifique seu e-mail",
        sobretitulo: "Painel",
        conteudo: html`<div class="ax-cartao">${avisoOk(MENSAGEM_ESQUECI)}<p class="pn-links"><a href="/entrar">Voltar para entrar</a></p></div>`,
      }),
    );
  });

  // O GET só mostra o formulário; NÃO consome o token (um clique de pré-visualização do e-mail não gasta o link).
  app.get<{ Querystring: { t?: unknown } }>("/redefinir", async (req, reply) => {
    const token = req.query.t;
    if (!pareceToken(token)) {
      return enviarHtml(reply, 400, paginaLinkInvalido("Este link é inválido ou expirou."));
    }
    const csrf = csrfParaFormulario(req, reply, config);
    return enviarHtml(reply, 200, paginaRedefinir({ token, csrf }));
  });

  app.post("/redefinir", ROTA_PRE_SESSAO, async (req, reply) => {
    const corpo = corpoRedefinir.safeParse(req.body);
    if (!corpo.success || !pareceToken(corpo.data.t)) {
      return enviarHtml(reply, 400, paginaLinkInvalido("Este link é inválido ou expirou."));
    }
    const { t: token, senha, confirmacao } = corpo.data;
    const csrf = csrfParaFormulario(req, reply, config);

    const validada = validarSenha(senha);
    if (!validada.ok) {
      return enviarHtml(reply, 400, paginaRedefinir({ token, csrf, erroSenha: validada.mensagem }));
    }
    if (senha !== confirmacao) {
      return enviarHtml(
        reply,
        400,
        paginaRedefinir({ token, csrf, erroConfirmacao: "As duas senhas precisam ser iguais." }),
      );
    }

    const contaId = await plat.redefinirSenha(hashToken(token), await hashSenha(validada.senha));
    if (contaId === null) {
      return enviarHtml(
        reply,
        400,
        paginaLinkInvalido("Este link já foi usado, venceu ou não vale mais."),
      );
    }
    // Todas as sessões da conta foram revogadas; limpa o cookie deste navegador também.
    limparCookieSessao(reply, config);
    return enviarHtml(
      reply,
      200,
      renderizarPagina({
        negocio: null,
        tema: TEMA_PADRAO,
        titulo: "Senha salva",
        sobretitulo: "Nova senha",
        conteudo: html`<div class="ax-cartao">${avisoOk("Pronto. A sua senha foi salva.")}<p class="pn-links"><a href="/entrar">Entrar com a nova senha</a></p></div>`,
      }),
    );
  });
}

/** Pedido de redefinição e envio do e-mail, DEPOIS da resposta (o tempo não revela se o e-mail existe). */
function agendarPedidoDeRedefinicao(req: FastifyRequest, reply: FastifyReply, email: string): void {
  const { config, plataforma: plat, enviador } = req.server.painel;
  // IP inválido ou ausente: o banco não processa o pedido (falha fechada), a resposta é a mesma.
  const ip = normalizarIp(req.ip);
  depoisDeResponder(req, reply, async () => {
    const token = gerarToken();
    const pedido = await plat.pedirRedefinicao({ email, tokenHash: hashToken(token), ip });
    if (pedido === null) {
      return;
    }
    await enviador.enviar(
      modeloRedefinicao({
        para: pedido.email,
        nome: pedido.nome,
        token,
        painelUrlBase: config.painelUrlBase,
      }),
    );
  });
}
