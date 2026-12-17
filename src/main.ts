import type { FastifyBaseLogger } from "fastify";
import { lerConfigPainel, lerConfigSecretaria } from "./config.ts";
import { plataforma } from "./db/index.ts";
import { criarEnviador } from "./email/index.ts";
import { criarSecretariaDoAmbiente } from "./secretaria/canal.ts";
import type { LogSecretaria } from "./secretaria/laco.ts";
import { lerProvedorChaveMestra } from "./seguranca/chave-mestra.ts";
import { criarServidor } from "./web/servidor.ts";

const config = lerConfigPainel();
// Sem CHAVE_MESTRA válida o processo não sobe (falha fechada, em qualquer ambiente): sem ela não
// há como cifrar nem decifrar os dados dos clientes. A chave nunca entra em `config`.
lerProvedorChaveMestra(process.env);
// A secretária só existe com ANTHROPIC_API_KEY; sem ela o painel sobe normalmente e o simulador diz
// "A secretária está desligada neste ambiente." No simulador a saída não faz nada (a página lê as
// mensagens gravadas); na 1.4 o WhatsApp liga aqui.
// O log da secretária usa o logger do servidor (pino, com o REDACT), criado logo depois; o laço só
// registra ids, códigos e números, nunca texto de conversa.
let logDoServidor: FastifyBaseLogger | null = null;
const logSecretaria: LogSecretaria = {
  info: (campos, msg) => logDoServidor?.info(campos, msg),
  warn: (campos, msg) => logDoServidor?.warn(campos, msg),
  error: (campos, msg) => logDoServidor?.error(campos, msg),
};
const secretaria = criarSecretariaDoAmbiente({
  saida: { entregar: async () => {} },
  log: logSecretaria,
});
const app = await criarServidor({
  config,
  enviador: criarEnviador(config),
  plataforma,
  secretaria,
  configSecretaria: lerConfigSecretaria(process.env),
});

logDoServidor = app.log;

async function encerrar(): Promise<void> {
  await app.close();
  process.exit(0);
}
process.on("SIGINT", () => void encerrar());
process.on("SIGTERM", () => void encerrar());

await app.listen({ host: config.host, port: config.porta });
