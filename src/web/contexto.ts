import type { EnvioDeAvisos } from "../avisos/envio.ts";
import type { ConfigAmbienteSecretaria, ConfigPainel } from "../config.ts";
import type { Plataforma } from "../db/plataforma.ts";
import type { EnviadorEmail } from "../email/enviador.ts";
import type { LacoDono } from "../modo-dono/laco-dono.ts";
import type { PagamentoOnline } from "../pagamento/online.ts";
import type { Secretaria } from "../secretaria/canal.ts";
import type { BuscarSessao } from "./sessao.ts";

/** O que as rotas precisam do mundo de fora. Injetado em criarServidor, acessível por `app.painel`. */
export interface ContextoPainel {
  readonly config: ConfigPainel;
  readonly enviador: EnviadorEmail;
  /** Envio dos avisos de e-mail (mudanças de dinheiro, B2a PR C: também a conta do MP). Só `main.ts` chama `iniciar`. */
  readonly avisos: EnvioDeAvisos;
  readonly buscarSessao: BuscarSessao;
  /** Acesso ao schema `plataforma` (login, sessão, redefinição, administração). */
  readonly plataforma: Plataforma;
  /**
   * A secretária pronta (porta de canal). `null` = desligada neste ambiente (sem
   * `ANTHROPIC_API_KEY`): o simulador mostra "A secretária está desligada neste ambiente." e nada
   * chama o modelo. Os testes injetam uma com o modelo falso.
   */
  readonly secretaria: Secretaria | null;
  /** O Modo Dono por texto (a tela "Falar como dono"): `null` = desligado neste ambiente, como sem chave. */
  readonly modoDono: LacoDono | null;
  /** Configuração da secretária (modelo inicial, limite diário do simulador...), só para ler. */
  readonly configSecretaria: ConfigAmbienteSecretaria;
  /**
   * O pagamento online (cobrança na reserva). `null` = desligado neste ambiente: a marcação pelo link
   * recusa serviço pago, e o aviso e a página de ligação dão 404. `main.ts` monta o real (ou o falso);
   * os testes injetam o deles.
   */
  readonly pagamento: PagamentoOnline | null;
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
     * true = a rota pula SÓ a conferência do `_csrf` (preValidation) e mantém a checagem de origem
     * (onRequest). Para os formulários públicos do link (marcar, cancelar e remarcar), que não têm
     * sessão nem cookie: sem credencial ambiente não há o que forjar, mas a origem continua
     * exigida para que um site de fora não use o IP das vítimas contra o limite por IP.
     */
    semTokenCsrf?: boolean;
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
