import { lerConfigPainel, lerConfigSecretaria } from "./config.ts";
import { plataforma } from "./db/index.ts";
import { criarEnviador } from "./email/index.ts";
import { criarSecretariaDoAmbiente } from "./secretaria/canal.ts";
import { lerProvedorChaveMestra } from "./seguranca/chave-mestra.ts";
import { criarServidor } from "./web/servidor.ts";

const config = lerConfigPainel();
// Sem CHAVE_MESTRA válida o processo não sobe (falha fechada, em qualquer ambiente): sem ela não
// há como cifrar nem decifrar os dados dos clientes. A chave nunca entra em `config`.
lerProvedorChaveMestra(process.env);
// A secretária só existe com ANTHROPIC_API_KEY; sem ela o painel sobe normalmente e o simulador diz
// "A secretária está desligada neste ambiente." No simulador a saída não faz nada (a página lê as
// mensagens gravadas); na 1.4 o WhatsApp liga aqui.
const secretaria = criarSecretariaDoAmbiente({ saida: { entregar: async () => {} } });
const app = await criarServidor({
  config,
  enviador: criarEnviador(config),
  plataforma,
  secretaria,
  configSecretaria: lerConfigSecretaria(process.env),
});

async function encerrar(): Promise<void> {
  await app.close();
  process.exit(0);
}
process.on("SIGINT", () => void encerrar());
process.on("SIGTERM", () => void encerrar());

await app.listen({ host: config.host, port: config.porta });
