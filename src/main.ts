import { lerConfigPainel } from "./config.ts";
import { plataforma } from "./db/index.ts";
import { criarEnviador } from "./email/index.ts";
import { lerProvedorChaveMestra } from "./seguranca/chave-mestra.ts";
import { criarServidor } from "./web/servidor.ts";

const config = lerConfigPainel();
// Sem CHAVE_MESTRA válida o processo não sobe (falha fechada, em qualquer ambiente): sem ela não
// há como cifrar nem decifrar os dados dos clientes. A chave nunca entra em `config`.
lerProvedorChaveMestra(process.env);
const app = await criarServidor({ config, enviador: criarEnviador(config), plataforma });

async function encerrar(): Promise<void> {
  await app.close();
  process.exit(0);
}
process.on("SIGINT", () => void encerrar());
process.on("SIGTERM", () => void encerrar());

await app.listen({ host: config.host, port: config.porta });
