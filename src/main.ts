import { lerConfigPainel } from "./config.ts";
import { plataforma } from "./db/index.ts";
import { criarEnviador } from "./email/index.ts";
import { criarServidor } from "./web/servidor.ts";

const config = lerConfigPainel();
const app = await criarServidor({ config, enviador: criarEnviador(config), plataforma });

async function encerrar(): Promise<void> {
  await app.close();
  process.exit(0);
}
process.on("SIGINT", () => void encerrar());
process.on("SIGTERM", () => void encerrar());

await app.listen({ host: config.host, port: config.porta });
