import type { FastifyReply, FastifyRequest } from "fastify";
import "./contexto.ts";

/**
 * Agenda `tarefa` para depois de a resposta HTTP ter sido enviada ao cliente. Erros só vão ao log
 * (sem dado do usuário): quem pediu não pode saber se deu certo, ou o tempo e o corpo da resposta
 * contariam, por exemplo, se um e-mail está cadastrado.
 *
 * A promessa fica registrada em `app.painel.tarefasPosteriores` desde já, para os testes aguardarem.
 */
export function depoisDeResponder(
  req: FastifyRequest,
  reply: FastifyReply,
  tarefa: () => Promise<void>,
): void {
  const { tarefasPosteriores } = req.server.painel;
  const log = req.log;
  const promessa = new Promise<void>((resolver) => {
    let iniciada = false;
    const iniciar = (): void => {
      if (iniciada) {
        return;
      }
      iniciada = true;
      // setImmediate: garante que o envio da resposta terminou antes de qualquer trabalho.
      setImmediate(() => {
        tarefa()
          .catch((erro: unknown) => {
            log.error({ err: erro }, "tarefa posterior à resposta falhou");
          })
          .finally(resolver);
      });
    };
    reply.raw.once("finish", iniciar);
    reply.raw.once("close", iniciar);
  });
  tarefasPosteriores.add(promessa);
  void promessa.finally(() => tarefasPosteriores.delete(promessa));
}
