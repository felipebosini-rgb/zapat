import type { ConfigPainel } from "../config.ts";
import type { Plataforma } from "../db/plataforma.ts";
import type { EnviadorEmail } from "../email/enviador.ts";
import type { BuscarSessao } from "./sessao.ts";

/** O que as rotas precisam do mundo de fora. Injetado em criarServidor, acessível por `app.painel`. */
export interface ContextoPainel {
  readonly config: ConfigPainel;
  readonly enviador: EnviadorEmail;
  readonly buscarSessao: BuscarSessao;
  /** Acesso ao schema `plataforma` (login, sessão, redefinição, administração). */
  readonly plataforma: Plataforma;
  /**
   * Tarefas que rodam DEPOIS de a resposta HTTP sair (ex.: pedido de redefinição e envio do e-mail,
   * para o tempo da resposta não revelar se o e-mail existe). Os testes aguardam por
   * `aguardarTarefasPosteriores()`; em produção ninguém espera por elas.
   */
  readonly tarefasPosteriores: Set<Promise<void>>;
}

declare module "fastify" {
  interface FastifyInstance {
    painel: ContextoPainel;
  }
  interface FastifyContextConfig {
    /** true = a rota não passa pela checagem global de Origin e CSRF em métodos que mudam estado. */
    semProtecaoCsrf?: boolean;
    /**
     * true = a rota também aceita o token CSRF da pré-sessão (cookie anônimo). Só para as rotas que
     * existem antes do login: /entrar, /esqueci-senha, /redefinir e /sair. As demais só aceitam o
     * token derivado da sessão.
     */
    csrfPreSessao?: boolean;
  }
}

/** Espera terminarem as tarefas posteriores já agendadas (e as que elas agendarem). Para testes. */
export async function aguardarTarefasPosteriores(painel: ContextoPainel): Promise<void> {
  while (painel.tarefasPosteriores.size > 0) {
    await Promise.allSettled([...painel.tarefasPosteriores]);
  }
}
